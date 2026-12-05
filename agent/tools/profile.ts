import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { clean } from "../lib/tooling";

export default defineTool({
  description: "Get or update the caller's profile: name, timezone, home city, base currency, brief preferences, and free-form preferences.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("get") }),
    z.object({ action: z.literal("update"), data: z.record(z.string(), z.any()) }),
  ]),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    if (input.action === "update") {
      if (typeof input.data.timezone === "string") {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: input.data.timezone });
        } catch {
          throw new Error(`Invalid IANA timezone: ${input.data.timezone}`);
        }
      }
      const rows = await sql.unsafe(
        `insert into profile(tenant, data) values ($1, $2::jsonb)
         on conflict(tenant) do update set data = profile.data || $2::jsonb
         returning data`,
        [tenant, JSON.stringify(input.data)],
      );
      return clean({ profile: rows[0]?.data ?? {} });
    }
    const rows = await sql.unsafe("select data from profile where tenant = $1", [tenant]);
    return clean({ profile: rows[0]?.data ?? {} });
  },
});
