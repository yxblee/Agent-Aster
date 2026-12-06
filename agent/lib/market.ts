import { db, num } from "./db/index";
import { parseJsonValue } from "./tooling";

export const SNAPSHOT_SYMBOLS = ["^GSPC", "^IXIC", "^DJI", "^RUT", "^VIX", "^TNX", "DX-Y.NYB", "GC=F", "CL=F", "BTC-USD", "ETH-USD"];

export type Quote = {
  symbol: string;
  price: number;
  change: number | null;
  changePercent: number | null;
  currency?: string;
  asOf?: string;
  source: "yahoo" | "stooq";
};

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

async function fetchText(url: string, timeoutMs = 8000): Promise<string> {
  const response = await fetch(url, {
    headers: { "user-agent": UA, accept: "*/*" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  return response.text();
}

function stooqSymbol(symbol: string): string {
  const upper = symbol.toUpperCase();
  const map: Record<string, string> = {
    "^GSPC": "^spx",
    "^IXIC": "^ndq",
    "^DJI": "^dji",
    "^RUT": "^rut",
    "^VIX": "^vix",
    "^TNX": "10usy.b",
    "DX-Y.NYB": "dx.f",
    "GC=F": "xauusd",
    "CL=F": "cl.f",
  };
  return map[upper] ?? symbol.toLowerCase();
}

async function yahooQuote(symbol: string): Promise<Quote> {
  const text = await fetchText(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`);
  const payload = JSON.parse(text);
  const result = payload.chart?.result?.[0];
  const meta = result?.meta;
  const price = num(meta?.regularMarketPrice);
  if (!result || !price) throw new Error(`No Yahoo quote for ${symbol}`);
  const closes = (result?.indicators?.quote?.[0]?.close ?? []).filter((value: unknown) => typeof value === "number" && Number.isFinite(value));
  const previous = closes.length >= 2 ? closes[closes.length - 2] : num(meta?.previousClose ?? meta?.chartPreviousClose);
  const change = previous ? price - previous : null;
  return {
    symbol,
    price,
    change,
    changePercent: change !== null && previous ? (change / previous) * 100 : null,
    currency: meta?.currency,
    asOf: meta?.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : undefined,
    source: "yahoo",
  };
}

async function stooqQuote(symbol: string): Promise<Quote> {
  const mapped = stooqSymbol(symbol);
  const text = await fetchText(`https://stooq.com/q/l/?s=${encodeURIComponent(mapped)}&f=sd2t2ohlcv&h&e=csv`);
  const [header, line] = text.trim().split(/\r?\n/);
  if (!header || !line || line.includes("N/D")) throw new Error(`No Stooq quote for ${symbol}`);
  const columns = line.split(",");
  const price = Number(columns[6]);
  const open = Number(columns[3]);
  if (!Number.isFinite(price) || price === 0) throw new Error(`No Stooq price for ${symbol}`);
  const change = Number.isFinite(open) && open ? price - open : null;
  return {
    symbol,
    price,
    change,
    changePercent: change !== null && open ? (change / open) * 100 : null,
    asOf: columns[1] && columns[2] ? new Date(`${columns[1]}T${columns[2]}Z`).toISOString() : undefined,
    source: "stooq",
  };
}

export async function quote(symbol: string): Promise<Quote> {
  try {
    return await yahooQuote(symbol);
  } catch {
    return stooqQuote(symbol);
  }
}

export async function quotes(symbols: string[]): Promise<Record<string, Quote | { error: string }>> {
  const entries = await Promise.all(
    [...new Set(symbols.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))].map(async (symbol) => {
      try {
        return [symbol, await quote(symbol)] as const;
      } catch (error) {
        return [symbol, { error: error instanceof Error ? error.message : String(error) }] as const;
      }
    }),
  );
  return Object.fromEntries(entries);
}

export async function refreshMarketSnapshot(symbols = SNAPSHOT_SYMBOLS) {
  const data = {
    taken_at: new Date().toISOString(),
    quotes: await quotes(symbols),
  };
  const sql = await db();
  await sql.unsafe("insert into market_snapshots(data) values ($1::jsonb)", [JSON.stringify(data)]);
  return data;
}

export async function latestMarketSnapshot(maxAgeMinutes = 30, extraSymbols: string[] = []) {
  const sql = await db();
  const rows = await sql.unsafe("select taken_at, data from market_snapshots order by taken_at desc limit 1");
  const row = rows[0];
  const ageMs = row ? Date.now() - new Date(row.taken_at).getTime() : Infinity;
  if (!row || ageMs > maxAgeMinutes * 60_000) {
    try {
      return await refreshMarketSnapshot([...SNAPSHOT_SYMBOLS, ...extraSymbols]);
    } catch (error) {
      if (row) return parseJsonValue(row.data);
      throw error;
    }
  }
  const data = parseJsonValue(row.data);
  const missing = extraSymbols.filter((symbol) => !data?.quotes?.[symbol]);
  if (!missing.length) return data;
  return {
    ...data,
    quotes: { ...(data?.quotes ?? {}), ...(await quotes(missing)) },
  };
}

export async function fetchPageText(url: string, maxChars = 200_000): Promise<string> {
  const text = await fetchText(url, 10_000);
  return text.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, maxChars);
}
