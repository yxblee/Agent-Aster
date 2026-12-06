import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { clean } from "../lib/tooling";

const types = ["notes", "contacts", "interactions", "transactions", "reminders"] as const;

export default defineTool({
  description: "Search personal recall across notes, contacts, interactions, transactions, and reminders; returns ranked typed hits with source, id, snippet, and date.",
  inputSchema: z.object({
    query: z.string().min(1),
    sources: z.array(z.enum(types)).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  }),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    const wanted = new Set(input.sources ?? types);
    const pattern = `%${input.query}%`;
    const searches: Promise<Record<string, any>[]>[] = [];
    if (wanted.has("notes")) searches.push(sql.unsafe(
      `select id, kind, coalesce(title, body, url, '') as snippet, coalesce(due_at, created_at) as date,
        ts_rank(search_text, websearch_to_tsquery('english', $2)) as rank
       from notes where tenant=$1 and (search_text @@ websearch_to_tsquery('english', $2)
       or coalesce(title,'') ilike $3 or coalesce(body,'') ilike $3 or coalesce(url,'') ilike $3)
       order by rank desc, date desc limit $4`,
      [tenant, input.query, pattern, input.limit],
    ).then((rows) => rows.map((row) => ({ ...row, source: "notes" }))));
    if (wanted.has("contacts")) searches.push(sql.unsafe(
      `select id, name as kind, how_met, concat_ws(' — ', name, company, notes) as snippet, coalesce(last_contacted_at, now()) as date, 0.5 as rank
       from contacts where tenant=$1 and (name ilike $2 or company ilike $2 or notes ilike $2 or how_met ilike $2 or array_to_string(emails, ' ') ilike $2)
       limit $3`,
      [tenant, pattern, input.limit],
    ).then((rows) => rows.map((row) => ({ ...row, source: "contacts" }))));
    if (wanted.has("interactions")) searches.push(sql.unsafe(
      `select i.id, i.contact_id, c.name as contact_name, i.kind, concat_ws(' — ', c.name, i.summary) as snippet, i.occurred_at as date, 0.5 as rank
       from interactions i join contacts c on c.id=i.contact_id and c.tenant=i.tenant
       where i.tenant=$1 and (i.summary ilike $2 or c.name ilike $2) order by i.occurred_at desc limit $3`,
      [tenant, pattern, input.limit],
    ).then((rows) => rows.map((row) => ({ ...row, source: "interactions" }))));
    if (wanted.has("transactions")) searches.push(sql.unsafe(
      `select id, coalesce(category,'transaction') as kind, concat_ws(' — ', merchant, category, note, amount::text) as snippet, occurred_on::timestamptz as date, 0.5 as rank
       from transactions where tenant=$1 and (merchant ilike $2 or category ilike $2 or note ilike $2)
       order by occurred_on desc limit $3`,
      [tenant, pattern, input.limit],
    ).then((rows) => rows.map((row) => ({ ...row, source: "transactions" }))));
    if (wanted.has("reminders")) searches.push(sql.unsafe(
      `select id, kind, concat_ws(' — ', title, details) as snippet, due_at as date, 0.5 as rank
       from reminders where tenant=$1 and (title ilike $2 or details ilike $2) order by due_at desc limit $3`,
      [tenant, pattern, input.limit],
    ).then((rows) => rows.map((row) => ({ ...row, source: "reminders" }))));
    const hits = (await Promise.all(searches)).flat()
      .sort((a, b) => Number(b.rank) - Number(a.rank) || new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, input.limit)
      .map(({ rank, ...hit }) => hit);
    return clean({ hits });
  },
});
