import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { evaluateActiveWatches, evaluateWatch } from "../lib/watches";
import { tenantFromCtx } from "../lib/tenant";
import { clean } from "../lib/tooling";

export default defineTool({
  description: "Manage price and web-page watches. Price watches trigger above/below thresholds or percent moves; page watches test whether text is present.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("add"), kind: z.enum(["price", "page"]), symbol: z.string().optional(), url: z.string().optional(), condition: z.enum(["above", "below", "change_pct", "contains", "not_contains"]), threshold: z.coerce.number().optional(), text: z.string().optional() }),
    z.object({ action: z.literal("list"), status: z.enum(["active", "triggered", "cancelled"]).optional() }),
    z.object({ action: z.literal("cancel"), id: z.string() }),
    z.object({ action: z.literal("check_now"), id: z.string().optional() }),
  ]),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    if (input.action === "add") {
      if (input.kind === "price" && (!input.symbol || !["above", "below", "change_pct"].includes(input.condition) || input.threshold === undefined)) {
        throw new Error("Price watches require symbol, a price condition, and threshold");
      }
      if (input.kind === "page" && (!input.url || !["contains", "not_contains"].includes(input.condition) || !input.text)) {
        throw new Error("Page watches require url, a text condition, and text");
      }
      const rows = await sql.unsafe(
        `insert into watches(tenant,kind,symbol,url,condition,threshold,text) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
        [tenant, input.kind, input.symbol?.toUpperCase() ?? null, input.url ?? null, input.condition, input.threshold ?? null, input.text ?? null],
      );
      return clean({ watch: rows[0] });
    }
    if (input.action === "list") {
      const rows = await sql.unsafe("select * from watches where tenant=$1 and ($2::text is null or status=$2) order by last_checked_at desc nulls last, id", [tenant, input.status ?? null]);
      return clean({ watches: rows });
    }
    if (input.action === "cancel") {
      const rows = await sql.unsafe("update watches set status='cancelled' where tenant=$1 and id=$2 returning *", [tenant, input.id]);
      if (!rows[0]) throw new Error("Watch not found");
      return clean({ watch: rows[0] });
    }
    if (input.id) {
      const rows = await sql.unsafe("select * from watches where tenant=$1 and id=$2", [tenant, input.id]);
      if (!rows[0]) throw new Error("Watch not found");
      return clean(await evaluateWatch(sql, rows[0]));
    }
    return clean({ results: await evaluateActiveWatches(sql, tenant) });
  },
});
