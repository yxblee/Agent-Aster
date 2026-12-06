import { num } from "./db/index";
import { dateKeyInZone } from "./time";
import { numerize } from "./tooling";

export async function budgetStatus(sql: any, tenant: string, timezone: string) {
  const rows = await sql.unsafe(
    `with spent as (
       select lower(category) as category, currency, -sum(amount)::numeric as spent from transactions
       where tenant=$1 and amount < 0 and occurred_on >= date_trunc('month', (now() at time zone $2)::date)::date
         and occurred_on < (date_trunc('month', (now() at time zone $2)::date)::date + interval '1 month')::date
       group by lower(category), currency
     )
     select b.category, b.monthly_limit::numeric, coalesce(sum(s.spent),0)::numeric as spent,
       (b.monthly_limit - coalesce(sum(s.spent),0))::numeric as remaining,
       case when b.monthly_limit > 0 then (coalesce(sum(s.spent),0) / b.monthly_limit * 100)::numeric else 0 end as percent_used,
       coalesce(jsonb_agg(distinct s.currency) filter (where s.currency is not null), '[]'::jsonb) as currencies
     from budgets b left join spent s on s.category=lower(b.category)
     where b.tenant=$1
     group by b.category, b.monthly_limit
     order by percent_used desc`,
    [tenant, timezone],
  );
  return numerize(rows, ["monthly_limit", "spent", "remaining", "percent_used"]);
}

export async function goalsReport(sql: any, tenant: string, timezone: string) {
  const rows = numerize(await sql.unsafe("select * from savings_goals where tenant=$1 order by due_on nulls last, name", [tenant]), ["target", "current"]);
  return rows.map((row) => {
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
  });
}

export async function currentMonthCashflow(sql: any, tenant: string, timezone: string) {
  const rows = await sql.unsafe(
    `select currency,
       coalesce((sum(amount) filter (where amount > 0)),0)::numeric as income,
       coalesce(-(sum(amount) filter (where amount < 0)),0)::numeric as outflow,
       coalesce(sum(amount),0)::numeric as net
     from transactions where tenant=$1 and occurred_on >= date_trunc('month', (now() at time zone $2)::date)::date
       and occurred_on < (date_trunc('month', (now() at time zone $2)::date)::date + interval '1 month')::date
     group by currency order by currency`,
    [tenant, timezone],
  );
  return numerize(rows, ["income", "outflow", "net"]);
}
