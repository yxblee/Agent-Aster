import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { timezoneFromProfile, toUtcIso } from "../lib/time";
import { clean, jsonInput } from "../lib/tooling";

const writable = {
  name: z.string().optional(),
  emails: jsonInput(z.array(z.string())).optional(),
  phones: jsonInput(z.array(z.string())).optional(),
  company: z.string().optional(),
  title: z.string().optional(),
  how_met: z.string().optional(),
  notes: z.string().optional(),
  tags: jsonInput(z.array(z.string())).optional(),
  birthday: z.string().describe("YYYY-MM-DD").nullable().optional(),
  last_contacted_at: z.string().describe("ISO timestamp with Z/offset, or tenant-local YYYY-MM-DDTHH:mm[:ss]; date-only YYYY-MM-DD means 09:00 local").nullable().optional(),
  contact_every_days: z.coerce.number().int().nullable().optional(),
};

export default defineTool({
  description: "Manage CRM contacts. Add, update, get with recent interactions and upcoming reminders, delete, or list; due_for_catchup finds contacts whose cadence elapsed.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("add"), name: z.string(), emails: jsonInput(z.array(z.string())).optional(), phones: jsonInput(z.array(z.string())).optional(), company: z.string().optional(), title: z.string().optional(), how_met: z.string().optional(), notes: z.string().optional(), tags: jsonInput(z.array(z.string())).optional(), birthday: z.string().describe("YYYY-MM-DD").optional(), last_contacted_at: z.string().describe("ISO timestamp with Z/offset, or tenant-local YYYY-MM-DDTHH:mm[:ss]; date-only YYYY-MM-DD means 09:00 local").optional(), contact_every_days: z.coerce.number().int().optional() }),
    z.object({ action: z.literal("update"), id: z.string(), ...writable }),
    z.object({ action: z.literal("get"), id: z.string() }),
    z.object({ action: z.literal("delete"), id: z.string() }),
    z.object({ action: z.literal("list"), tag: z.string().optional(), due_for_catchup: z.boolean().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }),
  ]),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    const profileRows = await sql.unsafe("select data from profile where tenant=$1", [tenant]);
    const timezone = timezoneFromProfile(profileRows[0]?.data);
    if (input.action === "add") {
      const rows = await sql.unsafe(
        `insert into contacts(tenant,name,emails,phones,company,title,how_met,notes,tags,birthday,last_contacted_at,contact_every_days)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
        [tenant, input.name, input.emails ?? [], input.phones ?? [], input.company ?? null, input.title ?? null, input.how_met ?? null, input.notes ?? null, input.tags ?? [], input.birthday ?? null, input.last_contacted_at ? toUtcIso(input.last_contacted_at, timezone) : null, input.contact_every_days ?? null],
      );
      return clean({ contact: rows[0] });
    }
    if (input.action === "update") {
      const current = await sql.unsafe("select * from contacts where tenant=$1 and id=$2", [tenant, input.id]);
      if (!current[0]) throw new Error("Contact not found");
      const patch = Object.fromEntries(Object.entries(input).filter(([key, value]) => !["action", "id"].includes(key) && value !== undefined));
      if (typeof patch.last_contacted_at === "string") patch.last_contacted_at = toUtcIso(patch.last_contacted_at, timezone);
      const row = { ...current[0], ...patch };
      const rows = await sql.unsafe(
        `update contacts set name=$3,emails=$4,phones=$5,company=$6,title=$7,how_met=$8,notes=$9,tags=$10,birthday=$11,last_contacted_at=$12,contact_every_days=$13
         where tenant=$1 and id=$2 returning *`,
        [tenant, input.id, row.name, row.emails, row.phones, row.company, row.title, row.how_met, row.notes, row.tags, row.birthday, row.last_contacted_at, row.contact_every_days],
      );
      return clean({ contact: rows[0] });
    }
    if (input.action === "get") {
      const contacts = await sql.unsafe("select * from contacts where tenant=$1 and id=$2", [tenant, input.id]);
      if (!contacts[0]) throw new Error("Contact not found");
      const interactions = await sql.unsafe("select * from interactions where tenant=$1 and contact_id=$2 order by occurred_at desc limit 10", [tenant, input.id]);
      const reminders = await sql.unsafe("select * from reminders where tenant=$1 and contact_id=$2 and status='pending' order by due_at asc limit 10", [tenant, input.id]);
      return clean({ contact: contacts[0], recent_interactions: interactions, upcoming_reminders: reminders });
    }
    if (input.action === "delete") {
      const rows = await sql.unsafe("delete from contacts where tenant=$1 and id=$2 returning id", [tenant, input.id]);
      if (!rows[0]) throw new Error("Contact not found");
      return { deleted: true, id: input.id };
    }
    const rows = await sql.unsafe(
      `select * from contacts where tenant=$1
       and ($2::text is null or $2 = any(tags))
       and ($3::boolean is not true or (contact_every_days is not null and coalesce(last_contacted_at, '-infinity'::timestamptz) + contact_every_days * interval '1 day' < now()))
       order by coalesce(last_contacted_at, '-infinity'::timestamptz) asc, name limit $4`,
      [tenant, input.tag ?? null, input.due_for_catchup ?? null, input.limit],
    );
    return clean({ contacts: rows });
  },
});
