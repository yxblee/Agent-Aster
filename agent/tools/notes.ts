import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { clean, jsonInput } from "../lib/tooling";

const kind = z.enum(["note", "task", "link", "idea", "receipt"]);
const status = z.enum(["open", "done", "archived"]);
const fields = {
  kind: kind.optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  url: z.string().optional(),
  tags: jsonInput(z.array(z.string())).optional(),
  due_at: z.string().optional(),
  priority: z.coerce.number().int().optional(),
  status: status.optional(),
};

export default defineTool({
  description: "Capture and manage notes, tasks, links, ideas, and receipts.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("add"), kind, title: z.string().optional(), body: z.string().optional(), url: z.string().optional(), tags: jsonInput(z.array(z.string())).optional(), due_at: z.string().optional(), priority: z.coerce.number().int().optional() }),
    z.object({ action: z.literal("update"), id: z.string(), ...fields }),
    z.object({ action: z.literal("complete"), id: z.string() }),
    z.object({ action: z.literal("delete"), id: z.string() }),
    z.object({ action: z.literal("list"), kind: kind.optional(), status: status.optional(), tag: z.string().optional(), due_before: z.string().optional(), due_after: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }),
  ]),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    if (input.action === "add") {
      const rows = await sql.unsafe(
        `insert into notes(tenant, kind, title, body, url, tags, due_at, priority)
         values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
        [tenant, input.kind, input.title ?? null, input.body ?? null, input.url ?? null, input.tags ?? [], input.due_at ?? null, input.priority ?? null],
      );
      return clean({ note: rows[0] });
    }
    if (input.action === "update") {
      const current = await sql.unsafe("select * from notes where tenant=$1 and id=$2", [tenant, input.id]);
      if (!current[0]) throw new Error("Note not found");
      const row = { ...current[0], ...Object.fromEntries(Object.entries(input).filter(([key, value]) => key !== "action" && key !== "id" && value !== undefined)) };
      const rows = await sql.unsafe(
        `update notes set kind=$3,title=$4,body=$5,url=$6,tags=$7,due_at=$8,priority=$9,status=$10,updated_at=now()
         where tenant=$1 and id=$2 returning *`,
        [tenant, input.id, row.kind, row.title, row.body, row.url, row.tags, row.due_at, row.priority, row.status],
      );
      return clean({ note: rows[0] });
    }
    if (input.action === "complete") {
      const rows = await sql.unsafe("update notes set status='done', updated_at=now() where tenant=$1 and id=$2 returning *", [tenant, input.id]);
      if (!rows[0]) throw new Error("Note not found");
      return clean({ note: rows[0] });
    }
    if (input.action === "delete") {
      const rows = await sql.unsafe("delete from notes where tenant=$1 and id=$2 returning id", [tenant, input.id]);
      if (!rows[0]) throw new Error("Note not found");
      return { deleted: true, id: input.id };
    }
    const rows = await sql.unsafe(
      `select * from notes where tenant=$1
       and ($2::text is null or kind=$2)
       and ($3::text is null or status=$3)
       and ($4::text is null or $4 = any(tags))
       and ($5::timestamptz is null or due_at >= $5::timestamptz)
       and ($6::timestamptz is null or due_at <= $6::timestamptz)
       order by coalesce(due_at, created_at) asc nulls last, priority desc nulls last limit $7`,
      [tenant, input.kind ?? null, input.status ?? null, input.tag ?? null, input.due_after ?? null, input.due_before ?? null, input.limit],
    );
    return clean({ notes: rows });
  },
});
