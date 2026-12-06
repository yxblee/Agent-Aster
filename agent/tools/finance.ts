import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { tenantFromCtx } from "../lib/tenant";
import { clean, jsonInput } from "../lib/tooling";

const accountType = z.enum(["checking", "savings", "credit", "brokerage", "retirement", "cash", "loan", "other"]);
const transactionInput = z.object({
  occurred_on: z.string().describe("YYYY-MM-DD"),
  amount: z.coerce.number().describe("negative = money out (spending), positive = money in (income/refund)"),
  currency: z.string().default("USD"),
  merchant: z.string().optional(),
  category: z.string().optional(),
  account_id: z.string().optional(),
  note: z.string().optional(),
});

function normalizeCategory(value: unknown): string | null {
  const category = typeof value === "string" ? value.trim().toLowerCase() : "";
  return category || null;
}

async function checkAccount(sql: any, tenant: string, accountId?: string | null) {
  if (!accountId) return;
  const rows = await sql.unsafe("select id from accounts where tenant=$1 and id=$2", [tenant, accountId]);
  if (!rows[0]) throw new Error("Account not found for this tenant");
}

export default defineTool({
  description: "Write personal finance data: transactions, accounts, budgets, savings goals, holdings, and watchlist symbols.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("add_transactions"), transactions: jsonInput(z.array(transactionInput).min(1).max(100)) }),
    z.object({ action: z.literal("update_transaction"), id: z.string(), occurred_on: z.string().describe("YYYY-MM-DD").optional(), amount: z.coerce.number().describe("negative = money out (spending), positive = money in (income/refund)").optional(), currency: z.string().optional(), merchant: z.string().optional(), category: z.string().optional(), account_id: z.string().nullable().optional(), note: z.string().optional() }),
    z.object({ action: z.literal("delete_transaction"), id: z.string() }),
    z.object({ action: z.literal("upsert_account"), id: z.string().optional(), name: z.string(), type: accountType, institution: z.string().optional(), balance: z.coerce.number().describe("for credit/loan: amount owed as a positive number"), currency: z.string().default("USD") }),
    z.object({ action: z.literal("set_budget"), category: z.string(), monthly_limit: z.coerce.number() }),
    z.object({ action: z.literal("upsert_goal"), id: z.string().optional(), name: z.string(), target: z.coerce.number(), current: z.coerce.number().default(0), due_on: z.string().describe("YYYY-MM-DD").optional() }),
    z.object({ action: z.literal("upsert_holding"), id: z.string().optional(), account_id: z.string().optional(), symbol: z.string(), quantity: z.coerce.number(), cost_basis_per_unit: z.coerce.number(), currency: z.string().default("USD") }),
    z.object({ action: z.literal("delete_holding"), id: z.string() }),
    z.object({ action: z.literal("watchlist_add"), symbol: z.string() }),
    z.object({ action: z.literal("watchlist_remove"), symbol: z.string() }),
  ]),
  async execute(input, ctx) {
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    if (input.action === "add_transactions") {
      for (const transaction of input.transactions) await checkAccount(sql, tenant, transaction.account_id);
      const inserted = [];
      for (const transaction of input.transactions) {
        const rows = await sql.unsafe(
          `insert into transactions(tenant, occurred_on, amount, currency, merchant, category, account_id, note)
           values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
          [tenant, transaction.occurred_on, transaction.amount, transaction.currency, transaction.merchant ?? null, normalizeCategory(transaction.category), transaction.account_id ?? null, transaction.note ?? null],
        );
        inserted.push(rows[0]);
      }
      return clean({ transactions: inserted, count: inserted.length });
    }
    if (input.action === "update_transaction") {
      const current = await sql.unsafe("select * from transactions where tenant=$1 and id=$2", [tenant, input.id]);
      if (!current[0]) throw new Error("Transaction not found");
      const patch = Object.fromEntries(Object.entries(input).filter(([key, value]) => !["action", "id"].includes(key) && value !== undefined));
      const row = { ...current[0], ...patch };
      await checkAccount(sql, tenant, row.account_id);
      const rows = await sql.unsafe(
        `update transactions set occurred_on=$3,amount=$4,currency=$5,merchant=$6,category=$7,account_id=$8,note=$9
         where tenant=$1 and id=$2 returning *`,
        [tenant, input.id, row.occurred_on instanceof Date ? row.occurred_on.toISOString().slice(0, 10) : row.occurred_on, row.amount, row.currency, row.merchant, normalizeCategory(row.category), row.account_id, row.note],
      );
      return clean({ transaction: rows[0] });
    }
    if (input.action === "delete_transaction") {
      const rows = await sql.unsafe("delete from transactions where tenant=$1 and id=$2 returning id", [tenant, input.id]);
      if (!rows[0]) throw new Error("Transaction not found");
      return { deleted: true, id: input.id };
    }
    if (input.action === "upsert_account") {
      const rows = input.id
        ? await sql.unsafe("update accounts set name=$3,type=$4,institution=$5,balance=$6,currency=$7,updated_at=now() where tenant=$1 and id=$2 returning *", [tenant, input.id, input.name, input.type, input.institution ?? null, input.balance, input.currency])
        : await sql.unsafe("insert into accounts(tenant,name,type,institution,balance,currency) values ($1,$2,$3,$4,$5,$6) returning *", [tenant, input.name, input.type, input.institution ?? null, input.balance, input.currency]);
      if (!rows[0]) throw new Error("Account not found");
      return clean({ account: rows[0] });
    }
    if (input.action === "set_budget") {
      const category = normalizeCategory(input.category);
      if (!category) throw new Error("Budget category is required");
      const rows = await sql.unsafe(
        `insert into budgets(tenant, category, monthly_limit) values ($1,$2,$3)
         on conflict(tenant,category) do update set monthly_limit=$3 returning *`,
        [tenant, category, input.monthly_limit],
      );
      return clean({ budget: rows[0] });
    }
    if (input.action === "upsert_goal") {
      const rows = input.id
        ? await sql.unsafe("update savings_goals set name=$3,target=$4,current=$5,due_on=$6 where tenant=$1 and id=$2 returning *", [tenant, input.id, input.name, input.target, input.current, input.due_on ?? null])
        : await sql.unsafe("insert into savings_goals(tenant,name,target,current,due_on) values ($1,$2,$3,$4,$5) returning *", [tenant, input.name, input.target, input.current, input.due_on ?? null]);
      if (!rows[0]) throw new Error("Savings goal not found");
      return clean({ goal: rows[0] });
    }
    if (input.action === "upsert_holding") {
      await checkAccount(sql, tenant, input.account_id);
      const rows = input.id
        ? await sql.unsafe("update holdings set account_id=$3,symbol=$4,quantity=$5,cost_basis_per_unit=$6,currency=$7 where tenant=$1 and id=$2 returning *", [tenant, input.id, input.account_id ?? null, input.symbol.toUpperCase(), input.quantity, input.cost_basis_per_unit, input.currency])
        : await sql.unsafe("insert into holdings(tenant,account_id,symbol,quantity,cost_basis_per_unit,currency) values ($1,$2,$3,$4,$5,$6) returning *", [tenant, input.account_id ?? null, input.symbol.toUpperCase(), input.quantity, input.cost_basis_per_unit, input.currency]);
      if (!rows[0]) throw new Error("Holding not found");
      return clean({ holding: rows[0] });
    }
    if (input.action === "delete_holding") {
      const rows = await sql.unsafe("delete from holdings where tenant=$1 and id=$2 returning id", [tenant, input.id]);
      if (!rows[0]) throw new Error("Holding not found");
      return { deleted: true, id: input.id };
    }
    if (input.action === "watchlist_add") {
      await sql.unsafe("insert into watchlist(tenant,symbol) values ($1,$2) on conflict do nothing", [tenant, input.symbol.toUpperCase()]);
      return { added: true, symbol: input.symbol.toUpperCase() };
    }
    await sql.unsafe("delete from watchlist where tenant=$1 and symbol=$2", [tenant, input.symbol.toUpperCase()]);
    return { removed: true, symbol: input.symbol.toUpperCase() };
  },
});
