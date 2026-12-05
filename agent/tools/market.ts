import { defineTool } from "eve/tools";
import { z } from "zod";
import { db } from "../lib/db/index";
import { latestMarketSnapshot, quotes } from "../lib/market";
import { tenantFromCtx } from "../lib/tenant";
import { clean } from "../lib/tooling";

export default defineTool({
  description: "Get live market quotes or a market summary with major indices, rates, crypto, watchlist, and holdings movers.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("quotes"), symbols: z.array(z.string()).min(1).max(30) }),
    z.object({ action: z.literal("summary") }),
  ]),
  async execute(input, ctx) {
    if (input.action === "quotes") return clean({ quotes: await quotes(input.symbols) });
    const tenant = tenantFromCtx(ctx);
    const sql = await db();
    const rows = await sql.unsafe(
      `select symbol from watchlist where tenant=$1
       union select symbol from holdings where tenant=$1`,
      [tenant],
    );
    const symbols = rows.map((row) => row.symbol);
    const snapshot = await latestMarketSnapshot(30, symbols);
    const movers = Object.fromEntries(symbols.map((symbol) => [symbol, snapshot.quotes?.[symbol]]).filter(([, value]) => value));
    return clean({ snapshot, watchlist_and_holdings_movers: movers });
  },
});
