import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { addRecurrence, timezoneFromProfile, toUtcIso } from "../lib/time";
import { clean } from "../lib/tooling";

const kind = z.enum(["reminder", "follow_up", "renewal", "bill", "deadline", "important_date"]);
const recurrence = z.enum(["none", "daily", "weekly", "monthly", "yearly"]);
const writable = {
  kind: kind.optional(),
  title: z.string().optional(),
  details: z.string().nullable().optional(),
  due_at: z.string().describe("ISO timestamp with Z/offset, or tenant-local YYYY-MM-DDTHH:mm[:ss]; date-only YYYY-MM-DD means 09:00 local").optional(),
  lead_days: z.coerce.number().int().min(0).optional(),
  recurrence: recurrence.optional(),
  contact_id: z.string().nullable().optional(),
  amount: z.coerce.number().nullable().optional(),
  condition: z.string().nullable().optional(),
};

async function checkContact(sql: any, tenant: string, contactId?: string | null) {
  if (!contactId) return;
  const rows = await sql.unsafe("select id from contacts where tenant=$1 and id=$2", [tenant, contactId]);
  if (!rows[0]) throw new Error("Contact not found for this tenant");
}

export default defineTool({
  description: "Manage reminders, follow-ups, bills, renewals, deadlines, and important dates. Supports lead days, conditions, recurrence, snooze, and completion.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("add"), kind, title: z.string(), details: z.string().optional(), due_at: z.string().describe("ISO timestamp with Z/offset, or tenant-local YYYY-MM-DDTHH:mm[:ss]; date-only YYYY-MM-DD means 09:00 local"), lead_days: z.coerce.number().int().min(0).default(0), recurrence: recurrence.default("none"), contact_id: z.string().optional(), amount: z.coerce.number().optional(), condition: z.string().optional() }),
    z.object({ action: z.literal("update"), id: z.string(), ...writable }),
    z.object({ action: z.literal("complete"), id: z.string() }),
    z.object({ action: z.literal("snooze"), id: z.string(), minutes: z.coerce.number().int().min(1).default(1440) }),
    z.object({ action: z.literal("cancel"), id: z.string() }),
    z.object({ action: z.literal("list"), status: z.enum(["pending", "done", "cancelled"]).optional(), kind: kind.optional(), start: z.string().optional(), end: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }),
  ]),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    const profileRows = await sql.unsafe("select data from profile where tenant=$1", [tenant]);
    const timezone = timezoneFromProfile(profileRows[0]?.data);
    if (input.action === "add") {
      await checkContact(sql, tenant, input.contact_id);
      const rows = await sql.unsafe(
        `insert into reminders(tenant,kind,title,details,due_at,lead_days,recurrence,contact_id,amount,condition)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
        [tenant, input.kind, input.title, input.details ?? null, toUtcIso(input.due_at, timezone), input.lead_days, input.recurrence, input.contact_id ?? null, input.amount ?? null, input.condition ?? null],
      );
      return clean({ reminder: rows[0] });
    }
    if (input.action === "update") {
      const current = await sql.unsafe("select * from reminders where tenant=$1 and id=$2", [tenant, input.id]);
      if (!current[0]) throw new Error("Reminder not found");
      const patch = Object.fromEntries(Object.entries(input).filter(([key, value]) => !["action", "id"].includes(key) && value !== undefined));
      if (typeof patch.due_at === "string") patch.due_at = toUtcIso(patch.due_at, timezone);
      const row = { ...current[0], ...patch };
      await checkContact(sql, tenant, row.contact_id);
      const rows = await sql.unsafe(
        `update reminders set kind=$3,title=$4,details=$5,due_at=$6,lead_days=$7,recurrence=$8,contact_id=$9,amount=$10,condition=$11
         where tenant=$1 and id=$2 returning *`,
        [tenant, input.id, row.kind, row.title, row.details, row.due_at, row.lead_days, row.recurrence, row.contact_id, row.amount, row.condition],
      );
      return clean({ reminder: rows[0] });
    }
    if (input.action === "complete") {
      const current = await sql.unsafe("select * from reminders where tenant=$1 and id=$2", [tenant, input.id]);
      if (!current[0]) throw new Error("Reminder not found");
      let rows;
      if (current[0].recurrence && current[0].recurrence !== "none") {
        let due = new Date(current[0].due_at);
        const now = new Date();
        do due = addRecurrence(due, current[0].recurrence);
        while (due <= now);
        rows = await sql.unsafe("update reminders set due_at=$3, status='pending', surfaced_at=null where tenant=$1 and id=$2 returning *", [tenant, input.id, due.toISOString()]);
      } else {
        rows = await sql.unsafe("update reminders set status='done' where tenant=$1 and id=$2 returning *", [tenant, input.id]);
      }
      return clean({ reminder: rows[0], rolled_forward: current[0].recurrence !== "none" });
    }
    if (input.action === "snooze") {
      const rows = await sql.unsafe("update reminders set due_at=now() + ($3::text || ' minutes')::interval, status='pending', surfaced_at=null where tenant=$1 and id=$2 returning *", [tenant, input.id, String(input.minutes)]);
      if (!rows[0]) throw new Error("Reminder not found");
      return clean({ reminder: rows[0] });
    }
    if (input.action === "cancel") {
      const rows = await sql.unsafe("update reminders set status='cancelled' where tenant=$1 and id=$2 returning *", [tenant, input.id]);
      if (!rows[0]) throw new Error("Reminder not found");
      return clean({ reminder: rows[0] });
    }
    const rows = await sql.unsafe(
      `select r.*, c.name as contact_name from reminders r left join contacts c on c.id=r.contact_id and c.tenant=r.tenant
       where r.tenant=$1
       and ($2::text is null or r.status=$2)
       and ($3::text is null or r.kind=$3)
       and ($4::timestamptz is null or r.due_at >= $4::timestamptz)
       and ($5::timestamptz is null or r.due_at <= $5::timestamptz)
       order by r.due_at asc limit $6`,
      [tenant, input.status ?? null, input.kind ?? null, input.start ?? null, input.end ?? null, input.limit],
    );
    return clean({ reminders: rows });
  },
});
