import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { latestMarketSnapshot } from "../lib/market";
import { tenantFromCtx } from "../lib/tenant";
import { dateKeyInZone, ownerTimezone } from "../lib/time";
import { weatherForCity } from "../lib/weather";
import { clean } from "../lib/tooling";

async function safe<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export default defineTool({
  description: "Compose the morning brief as JSON: weather, tasks, reminders, important dates, catch-ups, markets, triggered watches, pending approvals, and connection status.",
  inputSchema: z.object({ date: z.string().optional(), mark_delivered: z.boolean().default(false) }),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    const profileRows = await sql.unsafe("select data from profile where tenant=$1", [tenant]);
    const profile = profileRows[0]?.data ?? {};
    const timezone = profile.timezone ?? ownerTimezone();
    const day = input.date ?? dateKeyInZone(new Date(), timezone);
    const [tasks, dueReminders, upcoming, catchups, triggeredWatches, approvals, market, weather, watchlistRows, budgetStatus, goalRows, cashflowRows, birthdayRows] = await Promise.all([
      sql.unsafe("select * from notes where tenant=$1 and kind='task' and status='open' order by priority desc nulls last, due_at asc nulls last limit 3", [tenant]),
      sql.unsafe("select * from reminders where tenant=$1 and status='pending' and (due_at at time zone $2)::date <= $3::date order by due_at asc limit 10", [tenant, timezone, day]),
      sql.unsafe(
        `select * from reminders where tenant=$1 and status='pending' and kind in ('renewal','bill','deadline','important_date')
         and due_at >= now() and due_at <= now() + lead_days * interval '1 day' order by due_at asc limit 10`,
        [tenant],
      ),
      sql.unsafe(
        `select * from contacts where tenant=$1 and contact_every_days is not null
         and coalesce(last_contacted_at, '-infinity'::timestamptz) + contact_every_days * interval '1 day' < now()
         order by coalesce(last_contacted_at, '-infinity'::timestamptz) asc limit 3`,
        [tenant],
      ),
      sql.unsafe("select * from watches where tenant=$1 and status='triggered' order by triggered_at desc limit 10", [tenant]),
      sql.unsafe("select * from actions where tenant=$1 and status='pending' order by created_at asc limit 10", [tenant]),
      safe(() => latestMarketSnapshot(30)),
      safe(async () => {
        if (!profile.home_city) return { connected: false, message: "profile.home_city is not set" };
        return weatherForCity(profile.home_city);
      }),
      sql.unsafe("select symbol from watchlist where tenant=$1 union select symbol from holdings where tenant=$1", [tenant]),
      sql.unsafe(
        `with spent as (
           select category, -sum(amount)::numeric as spent from transactions
           where tenant=$1 and amount < 0 and occurred_on >= date_trunc('month', (now() at time zone $2)::date)::date
             and occurred_on < (date_trunc('month', (now() at time zone $2)::date)::date + interval '1 month')::date
           group by category
         )
         select b.category, b.monthly_limit::numeric, coalesce(s.spent,0)::numeric as spent,
           (b.monthly_limit - coalesce(s.spent,0))::numeric as remaining,
           case when b.monthly_limit > 0 then (coalesce(s.spent,0) / b.monthly_limit * 100)::numeric else 0 end as percent_used
         from budgets b left join spent s on s.category=b.category where b.tenant=$1 order by percent_used desc`,
        [tenant, timezone],
      ),
      sql.unsafe("select * from savings_goals where tenant=$1 order by due_on nulls last, name limit 10", [tenant]),
      sql.unsafe(
        `select coalesce((sum(amount) filter (where amount > 0)),0)::numeric as income,
           coalesce(-(sum(amount) filter (where amount < 0)),0)::numeric as outflow,
           coalesce(sum(amount),0)::numeric as net
         from transactions where tenant=$1 and occurred_on >= date_trunc('month', (now() at time zone $2)::date)::date
           and occurred_on < (date_trunc('month', (now() at time zone $2)::date)::date + interval '1 month')::date`,
        [tenant, timezone],
      ),
      sql.unsafe("select id,name,birthday from contacts where tenant=$1 and birthday is not null limit 100", [tenant]),
    ]);
    const movers = typeof market === "object" && market && "quotes" in market
      ? Object.fromEntries(watchlistRows.map((row) => [row.symbol, (market as any).quotes?.[row.symbol]]).filter(([, value]) => value))
      : {};
    const now = new Date();
    const inThirtyDays = new Date(now.getTime() + 30 * 86_400_000);
    const birthdays = birthdayRows.map((contact) => {
      const birthday = new Date(String(contact.birthday));
      const next = new Date(Date.UTC(now.getUTCFullYear(), birthday.getUTCMonth(), birthday.getUTCDate()));
      if (next < new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))) next.setUTCFullYear(next.getUTCFullYear() + 1);
      return { ...contact, next_occurrence: next.toISOString().slice(0, 10) };
    }).filter((contact) => new Date(`${contact.next_occurrence}T00:00:00Z`) <= inThirtyDays).slice(0, 10);
    const goals = goalRows.map((goal) => {
      const target = Number(goal.target);
      const current = Number(goal.current);
      let required_monthly: number | null = null;
      if (goal.due_on) {
        const nowKey = dateKeyInZone(now, timezone);
        const dueText = goal.due_on instanceof Date ? goal.due_on.toISOString().slice(0, 10) : String(goal.due_on).slice(0, 10);
        const [nowYear, nowMonth] = nowKey.split("-").map(Number);
        const [dueYear, dueMonth] = dueText.split("-").map(Number);
        const months = Math.max(1, (dueYear - nowYear) * 12 + dueMonth - nowMonth + 1);
        required_monthly = Math.max(0, target - current) / months;
      }
      return { ...goal, progress_percent: target ? (current / target) * 100 : 0, required_monthly };
    });
    if (input.mark_delivered) {
      await sql.unsafe("insert into briefs(tenant,day) values ($1,$2) on conflict(tenant,day) do nothing", [tenant, day]);
    }
    return clean({
      date: day,
      timezone,
      weather,
      top_tasks: tasks,
      reminders_due_today_or_overdue: dueReminders,
      upcoming_important_dates_and_renewals: upcoming,
      catchup_suggestions: catchups,
      market_summary: market,
      watchlist_and_holdings_movers: movers,
      finance: {
        current_month_cashflow: cashflowRows[0] ?? { income: 0, outflow: 0, net: 0 },
        budget_status: budgetStatus,
        budgets_over_80_percent: budgetStatus.filter((row) => Number(row.percent_used) >= 80),
        savings_goals: goals,
      },
      relationships: {
        due_reminders: dueReminders.filter((row) => row.kind === "follow_up"),
        upcoming_important_dates: upcoming,
        birthdays_next_30_days: birthdays,
        catchup_suggestions: catchups,
      },
      triggered_watches: triggeredWatches,
      pending_approvals: approvals,
      calendar: { connected: false },
      email: { connected: false },
    });
  },
});
