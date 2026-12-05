import { defineTool } from "eve/tools";
import { z } from "zod";
import { db, num } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { quotes } from "../lib/market";
import { dateKeyInZone } from "../lib/time";
import { clean, numerize } from "../lib/tooling";

export default defineTool({
  description: "Read-only personal finance analysis: spending, budget status, cashflow, net worth, savings goals, portfolio valuation, and recurring subscription detection.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("spending"), start: z.string().optional(), end: z.string().optional(), group_by: z.enum(["category", "merchant", "month", "account"]).default("category"), top: z.number().int().min(1).max(100).default(10) }),
    z.object({ action: z.literal("budget_status") }),
    z.object({ action: z.literal("cashflow"), start: z.string().optional(), end: z.string().optional() }),
    z.object({ action: z.literal("net_worth") }),
    z.object({ action: z.literal("goals") }),
    z.object({ action: z.literal("portfolio") }),
    z.object({ action: z.literal("recurring") }),
  ]),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    const profileRows = await sql.unsafe("select data from profile where tenant=$1", [tenant]);
    const timezone = profileRows[0]?.data?.timezone ?? process.env.OWNER_TIMEZONE ?? "UTC";
    if (input.action === "spending") {
      const groupSql = {
        category: "coalesce(category, 'uncategorized')",
        merchant: "coalesce(merchant, 'unknown')",
        month: "to_char(occurred_on, 'YYYY-MM')",
        account: "coalesce(a.name, 'unassigned')",
      }[input.group_by];
      const todayKey = dateKeyInZone(new Date(), timezone);
      const start = input.start ?? `${todayKey.slice(0, 7)}-01`;
      const end = input.end ?? todayKey;
      const rows = await sql.unsafe(
        `select ${groupSql} as key, -sum(amount)::numeric as total, count(*)::int as transaction_count, min(t.currency) as currency
         from transactions t left join accounts a on a.id=t.account_id and a.tenant=t.tenant
         where t.tenant=$1 and t.amount < 0
           and occurred_on >= $2::date and occurred_on <= $3::date
         group by key order by total desc limit $4`,
        [tenant, start, end, input.top],
      );
      const totals = await sql.unsafe(
        `select coalesce(-sum(amount),0)::numeric as total, count(*)::int as transaction_count, min(currency) as currency
         from transactions where tenant=$1 and amount < 0 and occurred_on >= $2::date and occurred_on <= $3::date`,
        [tenant, start, end],
      );
      return clean({ group_by: input.group_by, start, end, ...numerize(totals, ["total"])[0], rows: numerize(rows, ["total"]) });
    }
    if (input.action === "budget_status") {
      const rows = await sql.unsafe(
        `with spent as (
           select category, -sum(amount)::numeric as spent from transactions
           where tenant=$1 and amount < 0 and occurred_on >= date_trunc('month', (now() at time zone $2)::date)::date
             and occurred_on < (date_trunc('month', (now() at time zone $2)::date)::date + interval '1 month')::date
           group by category
         )
         select b.category, b.monthly_limit::numeric, coalesce(s.spent,0)::numeric as spent,
           (b.monthly_limit - coalesce(s.spent,0))::numeric as remaining,
           case when b.monthly_limit > 0 then (coalesce(s.spent,0) / b.monthly_limit * 100)::numeric else 0 end as percent_used
         from budgets b left join spent s on s.category=b.category
         where b.tenant=$1 order by percent_used desc`,
        [tenant, timezone],
      );
      return clean({ rows: numerize(rows, ["monthly_limit", "spent", "remaining", "percent_used"]) });
    }
    if (input.action === "cashflow") {
      const rows = await sql.unsafe(
        `select to_char(date_trunc('month', occurred_on), 'YYYY-MM') as month,
           coalesce((sum(amount) filter (where amount > 0)),0)::numeric as income,
           coalesce(-(sum(amount) filter (where amount < 0)),0)::numeric as outflow,
           coalesce(sum(amount),0)::numeric as net,
           case when coalesce((sum(amount) filter (where amount > 0)),0) > 0
             then (coalesce(sum(amount),0) / (sum(amount) filter (where amount > 0)) * 100)::numeric else 0 end as savings_rate_percent,
           min(currency) as currency
         from transactions where tenant=$1
           and ($2::date is null or occurred_on >= $2::date)
           and ($3::date is null or occurred_on <= $3::date)
         group by 1 order by 1`,
        [tenant, input.start ?? null, input.end ?? null],
      );
      return clean({ rows: numerize(rows, ["income", "outflow", "net", "savings_rate_percent"]) });
    }
    if (input.action === "net_worth") {
      const rows = await sql.unsafe(
        `select type, currency, sum(balance)::numeric as gross_balance,
           sum(case when type in ('credit','loan') then -balance else balance end)::numeric as net_contribution,
           count(*)::int as account_count
         from accounts where tenant=$1 group by type, currency order by type, currency`,
        [tenant],
      );
      const totals = await sql.unsafe(
        `select currency, sum(case when type in ('credit','loan') then -balance else balance end)::numeric as net_worth
         from accounts where tenant=$1 group by currency`,
        [tenant],
      );
      return clean({
        by_type: numerize(rows, ["gross_balance", "net_contribution"]),
        totals: numerize(totals, ["net_worth"]),
      });
    }
    if (input.action === "goals") {
      const rows = numerize(await sql.unsafe("select * from savings_goals where tenant=$1 order by due_on nulls last, name", [tenant]), ["target", "current"]);
      return clean({
        goals: rows.map((row) => {
          const target = num(row.target);
          const current = num(row.current);
          let required_monthly: number | null = null;
          if (row.due_on) {
            const nowKey = dateKeyInZone(new Date(), timezone);
            const dueText = row.due_on instanceof Date ? row.due_on.toISOString().slice(0, 10) : String(row.due_on).slice(0, 10);
            const [nowYear, nowMonth] = nowKey.split("-").map(Number);
            const [dueYear, dueMonth] = dueText.split("-").map(Number);
            const months = Math.max(1, (dueYear - nowYear) * 12 + dueMonth - nowMonth + 1);
            required_monthly = Math.max(0, target - current) / months;
          }
          return { ...row, progress_percent: target ? (current / target) * 100 : 0, required_monthly };
        }),
      });
    }
    if (input.action === "portfolio") {
      const holdings = numerize(await sql.unsafe("select * from holdings where tenant=$1 order by symbol", [tenant]), ["quantity", "cost_basis_per_unit"]);
      const quoteMap = await quotes(holdings.map((row) => row.symbol));
      let total = 0;
      const valued = holdings.map((row) => {
        const quote = quoteMap[row.symbol];
        const price = "price" in quote ? quote.price : null;
        const quantity = num(row.quantity);
        const cost = num(row.cost_basis_per_unit);
        const value = price === null ? null : quantity * price;
        if (value !== null) total += value;
        return {
          ...row,
          quote,
          market_value: value,
          day_change_percent: "changePercent" in quote ? quote.changePercent : null,
          unrealized_pl: price === null ? null : quantity * (price - cost),
          unrealized_pl_percent: price === null || !cost ? null : ((price - cost) / cost) * 100,
        };
      });
      return clean({ holdings: valued.map((row) => ({ ...row, allocation_percent: row.market_value && total ? (row.market_value / total) * 100 : 0 })), total_value: total });
    }
    const rows = await sql.unsafe(
      `with monthly as (
         select merchant, date_trunc('month', occurred_on) as month,
           extract(year from date_trunc('month', occurred_on))::int * 12 + extract(month from date_trunc('month', occurred_on))::int as month_index,
           -sum(amount)::numeric as amount, count(*)::int as transaction_count, min(currency) as currency
         from transactions where tenant=$1 and amount < 0 and merchant is not null and occurred_on >= now() - interval '18 months'
         group by merchant, date_trunc('month', occurred_on)
       ), stats as (
         select merchant, count(*)::int as months, max(month_index) - min(month_index) + 1 as span_months,
           avg(amount)::numeric as average_amount, min(amount)::numeric as min_amount,
           max(amount)::numeric as max_amount, min(currency) as currency
         from monthly group by merchant
       )
       select *, case when average_amount > 0 then ((max_amount-min_amount)/average_amount*100)::numeric else 100 end as amount_variation_percent
       from stats
       where months >= 2 and span_months = months
         and max_amount-min_amount <= greatest(1, average_amount * 0.1)
       order by average_amount desc`,
      [tenant],
    );
    const recurring = numerize(rows, ["average_amount", "min_amount", "max_amount", "amount_variation_percent"]);
    const monthly_totals_by_currency = recurring.reduce<Record<string, number>>((totals, row) => {
      const currency = row.currency ?? "unknown";
      totals[currency] = (totals[currency] ?? 0) + num(row.average_amount);
      return totals;
    }, {});
    return clean({ recurring, monthly_totals_by_currency });
  },
});
