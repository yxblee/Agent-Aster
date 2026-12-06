import { defineTool } from "eve/tools";
import { z } from "zod";
import { db, num } from "../lib/db/index";
import { budgetStatus, goalsReport } from "../lib/finance";
import { tenantFromCtx } from "../lib/tenant";
import { quotes } from "../lib/market";
import { dateKeyInZone, timezoneFromProfile } from "../lib/time";
import { clean, numerize } from "../lib/tooling";

export default defineTool({
  description: "Read-only personal finance analysis: spending, budget status, cashflow, net worth, savings goals, portfolio valuation, and recurring subscription detection.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({
      action: z.literal("spending"),
      start: z.string().describe("YYYY-MM-DD").optional(),
      end: z.string().describe("YYYY-MM-DD").optional(),
      group_by: z.enum(["category", "merchant", "month", "account"]).default("category"),
      top: z.coerce.number().int().min(1).max(100).default(10),
    }),
    z.object({ action: z.literal("budget_status") }),
    z.object({
      action: z.literal("cashflow"),
      start: z.string().describe("YYYY-MM-DD").optional(),
      end: z.string().describe("YYYY-MM-DD").optional(),
    }),
    z.object({ action: z.literal("net_worth") }),
    z.object({ action: z.literal("goals") }),
    z.object({ action: z.literal("portfolio") }),
    z.object({ action: z.literal("recurring") }),
  ]),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    const profileRows = await sql.unsafe("select data from profile where tenant=$1", [tenant]);
    const timezone = timezoneFromProfile(profileRows[0]?.data);
    if (input.action === "spending") {
      const groupSql = {
        category: "lower(coalesce(t.category, 'uncategorized'))",
        merchant: "coalesce(t.merchant, 'unknown')",
        month: "to_char(t.occurred_on, 'YYYY-MM')",
        account: "coalesce(a.name, 'unassigned')",
      }[input.group_by];
      const todayKey = dateKeyInZone(new Date(), timezone);
      const start = input.start ?? `${todayKey.slice(0, 7)}-01`;
      const end = input.end ?? todayKey;
      const rows = await sql.unsafe(
        `select ${groupSql} as key, t.currency, -sum(t.amount)::numeric as total, count(*)::int as transaction_count
         from transactions t left join accounts a on a.id=t.account_id and a.tenant=t.tenant
         where t.tenant=$1 and t.amount < 0
           and t.occurred_on >= $2::date and t.occurred_on <= $3::date
         group by key, t.currency order by total desc limit $4`,
        [tenant, start, end, input.top],
      );
      const totals = await sql.unsafe(
        `select currency, coalesce(-sum(amount),0)::numeric as total, count(*)::int as transaction_count
         from transactions where tenant=$1 and amount < 0 and occurred_on >= $2::date and occurred_on <= $3::date
         group by currency order by total desc`,
        [tenant, start, end],
      );
      return clean({ group_by: input.group_by, start, end, totals: numerize(totals, ["total"]), rows: numerize(rows, ["total"]) });
    }
    if (input.action === "budget_status") {
      return clean({ rows: await budgetStatus(sql, tenant, timezone) });
    }
    if (input.action === "cashflow") {
      const rows = await sql.unsafe(
        `select to_char(date_trunc('month', occurred_on), 'YYYY-MM') as month, currency,
           coalesce((sum(amount) filter (where amount > 0)),0)::numeric as income,
           coalesce(-(sum(amount) filter (where amount < 0)),0)::numeric as outflow,
           coalesce(sum(amount),0)::numeric as net,
           case when coalesce((sum(amount) filter (where amount > 0)),0) > 0
             then (coalesce(sum(amount),0) / (sum(amount) filter (where amount > 0)) * 100)::numeric else 0 end as savings_rate_percent
         from transactions where tenant=$1
           and ($2::date is null or occurred_on >= $2::date)
           and ($3::date is null or occurred_on <= $3::date)
         group by 1, currency order by 1, currency`,
        [tenant, input.start ?? null, input.end ?? null],
      );
      return clean({ rows: numerize(rows, ["income", "outflow", "net", "savings_rate_percent"]) });
    }
    if (input.action === "net_worth") {
      const rows = await sql.unsafe(
        `select type, currency, sum(balance)::numeric as gross_balance,
           sum(case when type in ('credit','loan') then -abs(balance) else balance end)::numeric as net_contribution,
           count(*)::int as account_count
         from accounts where tenant=$1 group by type, currency order by type, currency`,
        [tenant],
      );
      const totals = await sql.unsafe(
        `select currency, sum(case when type in ('credit','loan') then -abs(balance) else balance end)::numeric as net_worth
         from accounts where tenant=$1 group by currency`,
        [tenant],
      );
      return clean({
        by_type: numerize(rows, ["gross_balance", "net_contribution"]),
        totals: numerize(totals, ["net_worth"]),
      });
    }
    if (input.action === "goals") {
      return clean({ goals: await goalsReport(sql, tenant, timezone) });
    }
    if (input.action === "portfolio") {
      const holdings = numerize(await sql.unsafe("select * from holdings where tenant=$1 order by symbol", [tenant]), ["quantity", "cost_basis_per_unit"]);
      const quoteMap = await quotes(holdings.map((row) => row.symbol));
      const totals: Record<string, number> = {};
      const valued = holdings.map((row) => {
        const quote = quoteMap[row.symbol];
        const validQuote = quote && !("error" in quote) ? quote : null;
        const price = validQuote?.price ?? null;
        const quantity = num(row.quantity);
        const cost = num(row.cost_basis_per_unit);
        const value = price === null ? null : quantity * price;
        const valueCurrency = validQuote?.currency ?? row.currency ?? "unknown";
        if (value !== null) totals[valueCurrency] = (totals[valueCurrency] ?? 0) + value;
        return {
          ...row,
          quote: quote ?? { error: "quote unavailable" },
          quote_error: quote && "error" in quote ? quote.error : null,
          market_value: value,
          value_currency: valueCurrency,
          day_change_percent: validQuote?.changePercent ?? null,
          unrealized_pl: price === null ? null : quantity * (price - cost),
          unrealized_pl_percent: price === null || !cost ? null : ((price - cost) / cost) * 100,
        };
      });
      return clean({
        holdings: valued.map((row) => ({
          ...row,
          allocation_percent: row.market_value && totals[row.value_currency] ? (row.market_value / totals[row.value_currency]) * 100 : 0,
        })),
        total_value_by_currency: totals,
      });
    }
    const rows = await sql.unsafe(
      `with monthly as (
         select merchant, currency, date_trunc('month', occurred_on) as month,
           extract(year from date_trunc('month', occurred_on))::int * 12 + extract(month from date_trunc('month', occurred_on))::int as month_index,
           -sum(amount)::numeric as amount, count(*)::int as transaction_count,
           max(occurred_on) as last_charged_on
         from transactions where tenant=$1 and amount < 0 and merchant is not null and occurred_on >= now() - interval '18 months'
         group by merchant, currency, date_trunc('month', occurred_on)
       ), stats as (
         select merchant, currency, count(*)::int as months, max(month_index) - min(month_index) + 1 as span_months,
           avg(amount)::numeric as average_amount, min(amount)::numeric as min_amount,
           max(amount)::numeric as max_amount,
           max(last_charged_on) as last_charged_on
         from monthly group by merchant, currency
       )
       select *, case when average_amount > 0 then ((max_amount-min_amount)/average_amount*100)::numeric else 100 end as amount_variation_percent
       from stats
       where months >= 2 and span_months = months
         and max_amount-min_amount <= greatest(1, average_amount * 0.1)
       order by average_amount desc`,
      [tenant],
    );
    const recurring = numerize(rows, ["average_amount", "min_amount", "max_amount", "amount_variation_percent"]).map((row): Record<string, any> => {
      const lastCharged = row.last_charged_on ? new Date(String(row.last_charged_on)).getTime() : Number.NaN;
      const active = Number.isFinite(lastCharged) && Date.now() - lastCharged <= 45 * 86_400_000;
      return { ...row, active };
    });
    const monthly_totals_by_currency = recurring.reduce<Record<string, number>>((totals, row) => {
      if (!row.active) return totals;
      const currency = row.currency ?? "unknown";
      totals[currency] = (totals[currency] ?? 0) + num(row.average_amount);
      return totals;
    }, {});
    return clean({ recurring, monthly_totals_by_currency });
  },
});
