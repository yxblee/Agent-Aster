import { defineSchedule } from "eve/schedules";
import { db } from "../lib/db/index";
import { refreshMarketSnapshot } from "../lib/market";
import { evaluateActiveWatches } from "../lib/watches";

export default defineSchedule({
  cron: "*/30 * * * *",
  async run() {
    if (!process.env.DATABASE_URL) {
      console.warn("heartbeat skipped: DATABASE_URL is not set");
      return;
    }
    try {
      await refreshMarketSnapshot();
      const sql = await db();
      const results = await evaluateActiveWatches(sql);
      console.log(`heartbeat complete: refreshed market snapshot, checked ${results.length} watches`);
    } catch (error) {
      console.error("heartbeat failed", error);
    }
  },
});
