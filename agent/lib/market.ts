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
  source: "yahoo" | "nasdaq" | "coinbase";
  proxy?: string;
  changeLabel?: string;
};

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const QUOTE_TTL_MS = 5 * 60_000;
const YAHOO_COOLDOWN_MS = 10 * 60_000;
const quoteCache = new Map<string, { quote: Quote; expires: number }>();
let yahooCooldownUntil = 0;

class HttpError extends Error {
  constructor(public status: number, host: string) {
    super(`HTTP ${status} from ${host}`);
  }
}

async function fetchText(url: string, timeoutMs = 8000): Promise<string> {
  const response = await fetch(url, {
    headers: { "user-agent": UA, accept: "*/*" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new HttpError(response.status, new URL(url).host);
  return response.text();
}

function parseMoney(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return Number.NaN;
  return Number(value.replace(/[$,%\s]/g, "").replace(/,/g, ""));
}

function cached(symbol: string): Quote | null {
  const entry = quoteCache.get(symbol);
  if (!entry) return null;
  if (entry.expires <= Date.now()) {
    quoteCache.delete(symbol);
    return null;
  }
  return entry.quote;
}

function cache(quote: Quote): Quote {
  quoteCache.set(quote.symbol, { quote, expires: Date.now() + QUOTE_TTL_MS });
  return quote;
}

async function yahooQuote(symbol: string): Promise<Quote> {
  if (Date.now() < yahooCooldownUntil) throw new Error(`Yahoo cooling down after HTTP 429 until ${new Date(yahooCooldownUntil).toISOString()}`);
  let text: string;
  try {
    text = await fetchText(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`);
  } catch (error) {
    if (error instanceof HttpError && error.status === 429) yahooCooldownUntil = Date.now() + YAHOO_COOLDOWN_MS;
    throw error;
  }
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

function nasdaqCandidate(symbol: string): { symbol: string; assetClasses: string[]; proxy?: string } | null {
  const upper = symbol.toUpperCase();
  if (upper === "^IXIC") return { symbol: "COMP", assetClasses: ["index"] };
  if (upper === "^GSPC") return { symbol: "SPY", assetClasses: ["etf"], proxy: "SPY" };
  if (upper === "^DJI") return { symbol: "DIA", assetClasses: ["etf"], proxy: "DIA" };
  if (upper === "^RUT") return { symbol: "IWM", assetClasses: ["etf"], proxy: "IWM" };
  if (/^[A-Z][A-Z0-9.-]{0,9}$/.test(upper) && !upper.includes("=") && !upper.startsWith("^") && !upper.endsWith("-USD")) {
    return { symbol: upper, assetClasses: ["stocks", "etf"] };
  }
  return null;
}

async function nasdaqQuote(symbol: string): Promise<Quote> {
  const candidate = nasdaqCandidate(symbol);
  if (!candidate) throw new Error(`No Nasdaq fallback for ${symbol}`);
  let data: any = null;
  let lastError: unknown = null;
  for (const assetclass of candidate.assetClasses) {
    try {
      const text = await fetchText(`https://api.nasdaq.com/api/quote/${encodeURIComponent(candidate.symbol)}/info?assetclass=${assetclass}`);
      data = JSON.parse(text)?.data;
      if (data?.primaryData) break;
    } catch (error) {
      lastError = error;
    }
  }
  const primary = data?.primaryData;
  const price = parseMoney(primary?.lastSalePrice);
  if (!primary || !Number.isFinite(price) || !price) throw lastError instanceof Error ? lastError : new Error(`No Nasdaq quote for ${symbol}`);
  const change = parseMoney(primary?.netChange);
  const changePercent = parseMoney(primary?.percentageChange);
  return {
    symbol,
    price,
    change: Number.isFinite(change) ? change : null,
    changePercent: Number.isFinite(changePercent) ? changePercent : null,
    currency: "USD",
    asOf: primary?.lastTradeTimestamp ? new Date(primary.lastTradeTimestamp).toISOString() : undefined,
    source: "nasdaq",
    ...(candidate.proxy ? { proxy: candidate.proxy } : {}),
  };
}

async function coinbaseQuote(symbol: string): Promise<Quote> {
  const match = /^([A-Z0-9]+)-USD$/i.exec(symbol);
  if (!match) throw new Error(`No Coinbase fallback for ${symbol}`);
  const product = `${match[1].toUpperCase()}-USD`;
  const text = await fetchText(`https://api.exchange.coinbase.com/products/${encodeURIComponent(product)}/stats`);
  const data = JSON.parse(text);
  const last = num(data?.last);
  const open = num(data?.open);
  if (!last) throw new Error(`No Coinbase quote for ${symbol}`);
  return {
    symbol,
    price: last,
    change: open ? last - open : null,
    changePercent: open ? ((last - open) / open) * 100 : null,
    currency: "USD",
    asOf: new Date().toISOString(),
    source: "coinbase",
    changeLabel: "24h",
  };
}

function fallbackQuote(symbol: string): Promise<Quote> {
  if (/^[A-Z0-9]+-USD$/i.test(symbol)) return coinbaseQuote(symbol);
  return nasdaqQuote(symbol);
}

export async function quote(symbolInput: string): Promise<Quote> {
  const symbol = symbolInput.trim().toUpperCase();
  const hit = cached(symbol);
  if (hit) return hit;
  try {
    return cache(await yahooQuote(symbol));
  } catch (yahooError) {
    try {
      return cache(await fallbackQuote(symbol));
    } catch (fallbackError) {
      if (yahooError instanceof Error && fallbackError instanceof Error) {
        throw new Error(`${yahooError.message}; fallback: ${fallbackError.message}`);
      }
      throw fallbackError;
    }
  }
}

export async function quotes(symbols: string[]): Promise<Record<string, Quote | { error: string }>> {
  const unique = [...new Set(symbols.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))];
  const result: Record<string, Quote | { error: string }> = {};
  let index = 0;
  async function worker() {
    while (index < unique.length) {
      const symbol = unique[index++];
      try {
        result[symbol] = await quote(symbol);
      } catch (error) {
        result[symbol] = { error: error instanceof Error ? error.message : String(error) };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, unique.length) }, worker));
  return result;
}

export async function refreshMarketSnapshot(symbols = SNAPSHOT_SYMBOLS) {
  const data = {
    taken_at: new Date().toISOString(),
    quotes: await quotes(symbols),
  };
  const sql = await db();
  await sql.unsafe("insert into market_snapshots(data) values ($1::jsonb)", [data]);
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
