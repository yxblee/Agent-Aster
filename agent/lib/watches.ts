import { fetchPageText, quote } from "./market";
import { num } from "./db/index";

export async function evaluateWatch(sql: any, watch: Record<string, any>) {
  let value: string | null = null;
  let triggered = false;
  if (watch.kind === "price") {
    const result = await quote(watch.symbol);
    if (watch.condition === "above") {
      value = String(result.price);
      triggered = result.price > num(watch.threshold);
    } else if (watch.condition === "below") {
      value = String(result.price);
      triggered = result.price < num(watch.threshold);
    } else if (watch.condition === "change_pct") {
      value = result.changePercent === null ? null : String(result.changePercent);
      triggered = result.changePercent !== null && Math.abs(result.changePercent) >= num(watch.threshold);
    } else {
      throw new Error(`Price watch does not support condition ${watch.condition}`);
    }
  } else {
    const text = await fetchPageText(watch.url);
    const needle = watch.text ?? "";
    value = text.slice(0, 500);
    if (watch.condition === "contains") triggered = text.includes(needle);
    else if (watch.condition === "not_contains") triggered = !text.includes(needle);
    else throw new Error(`Page watch does not support condition ${watch.condition}`);
  }
  const rows = await sql.unsafe(
    `update watches set last_value=$3, last_checked_at=now(),
       triggered_at=case when $4 and triggered_at is null then now() else triggered_at end,
       status=case when $4 then 'triggered' else status end
     where tenant=$1 and id=$2 returning *`,
    [watch.tenant, watch.id, value, triggered],
  );
  return { watch: rows[0], triggered };
}

export async function evaluateActiveWatches(sql: any, tenant?: string) {
  const rows = tenant
    ? await sql.unsafe("select * from watches where tenant=$1 and status='active'", [tenant])
    : await sql.unsafe("select * from watches where status='active'");
  const results = [];
  for (const watch of rows) {
    try {
      results.push(await evaluateWatch(sql, watch));
    } catch (error) {
      results.push({ watch: { id: watch.id, tenant: watch.tenant }, triggered: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
