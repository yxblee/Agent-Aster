import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { timezoneFromProfile, toUtcIso } from "../lib/time";
import { clean, jsonInput } from "../lib/tooling";

export default defineTool({
  description: "Record a meeting, call, message, email, or note with a contact; updates last_contacted_at and can create a linked follow-up reminder.",
  inputSchema: z.object({
    contact_id: z.string(),
    kind: z.enum(["meeting", "call", "message", "email", "note"]),
    summary: z.string().min(1),
    occurred_at: z.string().describe("ISO timestamp with Z/offset, or tenant-local YYYY-MM-DDTHH:mm[:ss]; date-only YYYY-MM-DD means 09:00 local").optional(),
    follow_up: jsonInput(z.union([
      z.object({ in_days: z.coerce.number().int().min(1), title: z.string(), condition: z.string().optional() }),
      z.object({ due_at: z.string().describe("ISO timestamp with Z/offset, or tenant-local YYYY-MM-DDTHH:mm[:ss]; date-only YYYY-MM-DD means 09:00 local"), title: z.string(), condition: z.string().optional() }),
    ])).optional(),
  }),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    const profileRows = await sql.unsafe("select data from profile where tenant=$1", [tenant]);
    const timezone = timezoneFromProfile(profileRows[0]?.data);
    const contacts = await sql.unsafe("select id from contacts where tenant=$1 and id=$2", [tenant, input.contact_id]);
    if (!contacts[0]) throw new Error("Contact not found");
    const occurredAt = input.occurred_at ? toUtcIso(input.occurred_at, timezone) : new Date().toISOString();
    const inserted = await sql.unsafe(
      "insert into interactions(tenant,contact_id,occurred_at,kind,summary) values ($1,$2,$3,$4,$5) returning *",
      [tenant, input.contact_id, occurredAt, input.kind, input.summary],
    );
    await sql.unsafe(
      "update contacts set last_contacted_at=greatest(coalesce(last_contacted_at, '-infinity'::timestamptz), $3::timestamptz) where tenant=$1 and id=$2",
      [tenant, input.contact_id, occurredAt],
    );
    let reminder = null;
    if (input.follow_up) {
      const dueAt = "due_at" in input.follow_up
        ? toUtcIso(input.follow_up.due_at, timezone)
        : new Date(new Date(occurredAt).getTime() + input.follow_up.in_days * 86_400_000).toISOString();
      const rows = await sql.unsafe(
        "insert into reminders(tenant,kind,title,due_at,contact_id,condition) values ($1,'follow_up',$2,$3,$4,$5) returning *",
        [tenant, input.follow_up.title, dueAt, input.contact_id, input.follow_up.condition ?? null],
      );
      reminder = rows[0];
    }
    return clean({ interaction: inserted[0], follow_up: reminder });
  },
});
