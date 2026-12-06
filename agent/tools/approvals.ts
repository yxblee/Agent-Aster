import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { clean, jsonInput, parseJsonValue } from "../lib/tooling";

async function executeAction(sql: any, tenant: string, kind: string, payload: any) {
  if (["send_email", "calendar_event", "external_message"].includes(kind)) {
    return { executed: false, reason: "integration not connected" };
  }
  if (kind === "create_reminder") {
    const rows = await sql.unsafe(
      `insert into reminders(tenant,kind,title,details,due_at,lead_days,recurrence,contact_id,amount,condition)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [tenant, payload.kind ?? "reminder", payload.title, payload.details ?? null, payload.due_at, payload.lead_days ?? 0, payload.recurrence ?? "none", payload.contact_id ?? null, payload.amount ?? null, payload.condition ?? null],
    );
    return { executed: true, reminder: rows[0] };
  }
  if (kind === "add_note") {
    const rows = await sql.unsafe(
      "insert into notes(tenant,kind,title,body,url,tags,due_at,priority) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *",
      [tenant, payload.kind ?? "note", payload.title ?? null, payload.body ?? null, payload.url ?? null, payload.tags ?? [], payload.due_at ?? null, payload.priority ?? null],
    );
    return { executed: true, note: rows[0] };
  }
  return { executed: false, reason: `no executor for action kind ${kind}` };
}

export default defineTool({
  description: "Propose consequential actions for text-based Y/N approval, resolve approvals, and list pending approvals across channels.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("propose"), kind: z.string(), summary: z.string(), payload: jsonInput(z.record(z.string(), z.any())).default({}) }),
    z.object({ action: z.literal("resolve"), id: z.string(), decision: z.enum(["approve", "decline"]) }),
    z.object({ action: z.literal("list") }),
  ]),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    if (input.action === "propose") {
      const rows = await sql.unsafe(
        "insert into actions(tenant,kind,summary,payload) values ($1,$2,$3,$4::jsonb) returning *",
        [tenant, input.kind, input.summary, JSON.stringify(input.payload)],
      );
      return clean({
        approval: rows[0],
        id: rows[0].id,
        question: `${input.summary} Reply Y/N.`,
      });
    }
    if (input.action === "list") {
      const rows = await sql.unsafe("select * from actions where tenant=$1 and status='pending' order by created_at asc", [tenant]);
      return clean({ approvals: rows });
    }
    const current = await sql.unsafe("select * from actions where tenant=$1 and id=$2", [tenant, input.id]);
    if (!current[0]) throw new Error("Approval not found");
    if (current[0].status !== "pending") return clean({ approval: current[0], already_resolved: true });
    if (input.decision === "decline") {
      const rows = await sql.unsafe("update actions set status='declined', resolved_at=now() where tenant=$1 and id=$2 returning *", [tenant, input.id]);
      return clean({ approval: rows[0] });
    }
    await sql.unsafe("update actions set status='approved', resolved_at=now() where tenant=$1 and id=$2", [tenant, input.id]);
    try {
      const result = await executeAction(sql, tenant, current[0].kind, parseJsonValue(current[0].payload));
      const status = result.executed ? "executed" : "approved";
      const rows = await sql.unsafe("update actions set status=$3, result=$4::jsonb where tenant=$1 and id=$2 returning *", [tenant, input.id, status, JSON.stringify(result)]);
      return clean({ approval: rows[0], result });
    } catch (error) {
      const result = { executed: false, error: error instanceof Error ? error.message : String(error) };
      const rows = await sql.unsafe("update actions set status='failed', result=$3::jsonb where tenant=$1 and id=$2 returning *", [tenant, input.id, JSON.stringify(result)]);
      return clean({ approval: rows[0], result });
    }
  },
});
