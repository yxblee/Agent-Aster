import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { budgetStatus, currentMonthCashflow, goalsReport } from "../lib/finance";
import { latestMarketSnapshot } from "../lib/market";
import { tenantFromCtx } from "../lib/tenant";
import { dateKeyInZone, nextOccurrence, timezoneFromProfile } from "../lib/time";
import { weatherForCity } from "../lib/weather";
import { clean, parseJsonValue } from "../lib/tooling";

async function safe<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export default defineTool({
  description: "Compose the morning brief as JSON: weather, tasks, reminders, important dates, catch-ups, markets, triggered watches, pending approvals, and connection status.",
  inputSchema: z.object({ date: z.string().describe("YYYY-MM-DD").optional(), mark_delivered: z.boolean().default(false) }),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    const profileRows = await sql.unsafe("select data from profile where tenant=$1", [tenant]);
    const profile = parseJsonValue(profileRows[0]?.data) ?? {};
    const timezone = timezoneFromProfile(profile);
    const day = input.date ?? dateKeyInZone(new Date(), timezone);
    const [tasks, dueReminders, upcoming, catchups, triggeredWatches, approvals, market, weather, watchlistRows, budgetRows, goals, cashflow, birthdayRows] = await Promise.all([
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
      budgetStatus(sql, tenant, timezone),
      goalsReport(sql, tenant, timezone),
      currentMonthCashflow(sql, tenant, timezone),
      sql.unsafe("select id,name,birthday from contacts where tenant=$1 and birthday is not null limit 100", [tenant]),
    ]);
    const movers = typeof market === "object" && market && "quotes" in market
      ? Object.fromEntries(watchlistRows.map((row) => [row.symbol, (market as any).quotes?.[row.symbol]]).filter(([, value]) => value))
      : {};
    const now = new Date();
    const todayKey = dateKeyInZone(now, timezone);
    const limitKey = dateKeyInZone(new Date(new Date(`${todayKey}T00:00:00Z`).getTime() + 30 * 86_400_000), "UTC");
    const birthdays = birthdayRows.map((contact) => ({
      ...contact,
      next_occurrence: nextOccurrence(contact.birthday, timezone),
    })).filter((contact) => contact.next_occurrence && contact.next_occurrence <= limitKey).slice(0, 10);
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
        current_month_cashflow: cashflow,
        budget_status: budgetRows,
        budgets_over_80_percent: budgetRows.filter((row) => Number(row.percent_used) >= 80),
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
