// 🌐 Market-wide premarket movers: up to 5 stocks from the whole US market that are moving up strongly before the open.
// Found with Yahoo's screener; every stock is then checked here against the rules below, so a screener that
// misbehaves can never let a wrong stock in. Yahoo gives no premarket volume, so liquidity (average daily volume
// and market cap) stands in for it; real volume is checked by the scans after the open.
import { BASE, UA, yahooSession, toQuote } from "./data.mjs";
import { earningsInfo, earningsSoon } from "./earnings.mjs";

export const GLOBAL = {
  max: 5, minGap: 3, maxGap: 15,           // premarket move, %: bigger gaps are usually news spikes, too volatile
  minPrice: 10, minAvgVolume: 1e6, minCap: 2e9,
  exchanges: ["NMS", "NGM", "NCM", "NYQ"], // NASDAQ (3 tiers) and NYSE only: no OTC, no NYSE American, no ETF venues
  freshSec: 3 * 3600,                       // the premarket price must be recent
  minHistoryDays: 300,                      // the system's indicators need about a year of history
};
const r2 = (x) => Math.round(x * 100) / 100;

// Does this Yahoo quote qualify? Returns { ok, gap, price, why }.
export function qualifies(q, nowSec, g = GLOBAL) {
  const no = (why) => ({ ok: false, why });
  if (!q || typeof q.symbol !== "string") return no("no quote");
  if (q.quoteType !== "EQUITY") return no(`not a stock (${q.quoteType})`);
  if (!g.exchanges.includes(q.exchange)) return no(`exchange ${q.exchange}`);
  const gap = q.preMarketChangePercent, price = q.preMarketPrice;
  if (!Number.isFinite(gap) || !Number.isFinite(price)) return no("no premarket price");
  if (!(nowSec - (q.preMarketTime || 0) <= g.freshSec)) return no("premarket price is old");
  if (gap < g.minGap || gap > g.maxGap) return no(`gap ${r2(gap)}% outside ${g.minGap}-${g.maxGap}%`);
  if (price < g.minPrice) return no(`price $${price}`);
  const vol = q.averageDailyVolume3Month || q.averageDailyVolume10Day || 0;
  if (vol < g.minAvgVolume) return no(`average volume ${vol}`);
  if (!(q.marketCap >= g.minCap)) return no(`market cap ${q.marketCap}`);
  if (!(q.firstTradeDateMilliseconds && nowSec * 1000 - q.firstTradeDateMilliseconds >= g.minHistoryDays * 864e5)) return no("listed less than a year");
  // already reported (often the reason for the gap) is fine; reporting before the next open is not
  const soon = earningsSoon(earningsInfo(q), nowSec);
  if (soon) return { ok: false, why: `earnings soon: ${soon}`, earnings: soon, gap: r2(gap) };
  return { ok: true, gap: r2(gap), price };
}

// Short reason for the morning brief: gap size, earnings if they were just reported or are today.
export function reasonFor(q, gap, nowSec, headline) {
  const parts = [`premarket +${gap}%`];
  const info = earningsInfo(q), e = info && (Number.isFinite(info.last) ? info.last : info.next); // after a report Yahoo already shows the next one
  if (Number.isFinite(e) && e >= nowSec - 40 * 3600 && e <= nowSec + 16 * 3600) parts.push(e <= nowSec ? "earnings just reported" : "earnings today");
  if (headline) parts.push(String(headline).slice(0, 90));
  return parts.join(" · ");
}

// The pick: yesterday's 🌐 stocks stay if they still qualify; the rest are the biggest qualifying gaps.
// skipped (optional array) collects the stocks that qualified except for earnings coming before the next open.
export function pickGlobal(quotes, { exclude = [], previous = [], nowSec, g = GLOBAL, skipped = null } = {}) {
  const seen = new Set(exclude), ok = [];
  for (const q of quotes) {
    if (!q?.symbol || seen.has(q.symbol)) continue;
    seen.add(q.symbol);
    const v = qualifies(q, nowSec, g);
    if (v.ok) ok.push({ q, gap: v.gap, kept: previous.includes(q.symbol) });
    else if (v.earnings && skipped) skipped.push({ symbol: q.symbol, gap: v.gap, why: v.earnings });
  }
  ok.sort((a, b) => (b.kept - a.kept) || (b.gap - a.gap));
  return ok.slice(0, g.max);
}

// Yahoo screener request body. Filters use fields Yahoo documents for equities.
export function screenerBody(sortField, { size = 250, offset = 0, g = GLOBAL } = {}) {
  return {
    size, offset, sortField, sortType: "DESC", quoteType: "EQUITY", userId: "", userIdType: "guid",
    query: { operator: "AND", operands: [
      { operator: "eq", operands: ["region", "us"] },
      { operator: "gte", operands: ["intradaymarketcap", g.minCap] },
      { operator: "gt", operands: ["avgdailyvol3m", g.minAvgVolume] },
      { operator: "gte", operands: ["intradayprice", g.minPrice * 0.8] }, // yesterday's price; the premarket price is checked locally
      { operator: "or", operands: g.exchanges.map((x) => ({ operator: "eq", operands: ["exchange", x] })) },
    ] },
  };
}
export async function fetchScreener(body, { fetcher = fetch, sess } = {}) {
  const signal = AbortSignal.timeout(20000);
  sess ||= await yahooSession(fetcher, signal);
  const r = await fetcher(`${BASE}/v1/finance/screener?crumb=${encodeURIComponent(sess.crumb)}&lang=en-US&region=US&formatted=false`,
    { method: "POST", headers: { ...UA, cookie: sess.cookie, "content-type": "application/json" }, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error(`screener HTTP ${r.status}`);
  const j = await r.json();
  if (j?.finance?.error) throw new Error(`screener: ${j.finance.error.description || j.finance.error.code}`);
  const quotes = j?.finance?.result?.[0]?.quotes;
  if (!Array.isArray(quotes)) throw new Error("screener returned no list");
  return quotes;
}

// Yahoo sector names → the S&P 500 (GICS) names used in sp500.json, so the one-per-sector rule sees 🌐 stocks too.
export const GICS = { Technology: "Information Technology", Healthcare: "Health Care", "Financial Services": "Financials",
  "Consumer Cyclical": "Consumer Discretionary", "Consumer Defensive": "Consumer Staples", "Basic Materials": "Materials" };
export const toGics = (x) => (typeof x === "string" && x.trim() ? GICS[x.trim()] ?? x.trim() : null);
// One request per stock (quoteSummary assetProfile). null if Yahoo has no sector.
export async function fetchSector(symbol, { fetcher = fetch, sess } = {}) {
  sess ||= await yahooSession(fetcher, AbortSignal.timeout(20000));
  const r = await fetcher(`${BASE}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=assetProfile&crumb=${encodeURIComponent(sess.crumb)}`,
    { headers: { ...UA, cookie: sess.cookie }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`sector HTTP ${r.status}`);
  return toGics((await r.json())?.quoteSummary?.result?.[0]?.assetProfile?.sector);
}

// Intraday: stocks across the whole US market moving today (regular session), for the 🔥 hot movers.
// One screener request sorted by today's % change; the same filters as the 🌐 morning list (price, volume, size,
// NYSE/NASDAQ only, no ETF, no OTC). Returns { quotes (in the batch-quote shape), calls, sess }.
export async function fetchIntradayMovers({ fetcher = fetch, sess = null, g = GLOBAL } = {}) {
  let calls = 0;
  if (!sess) { sess = await yahooSession(fetcher, AbortSignal.timeout(20000)); calls += 2; }
  const rows = await fetchScreener(screenerBody("percentchange", { size: 100, g }), { fetcher, sess }); calls++;
  const quotes = {};
  for (const q of rows) {
    if (!q || typeof q.symbol !== "string" || (q.quoteType && q.quoteType !== "EQUITY")) continue;
    if (!g.exchanges.includes(q.exchange) || !(q.regularMarketPrice >= g.minPrice) || !((q.marketCap ?? 0) >= g.minCap)) continue;
    const t = toQuote(q);
    if (!(t.avgVolume >= g.minAvgVolume) || !(t.open > 0) || !(t.prevClose > 0)) continue;
    quotes[q.symbol] = t;
  }
  return { quotes, calls, sess };
}

// Finds the 🌐 stocks. Way A: the screener sorted by today's premarket change. Way B (if A fails or finds nothing):
// the 500 most liquid stocks, checked one by one. Returns { picks, way, calls, note }.
export async function findPremarketMovers({ fetcher = fetch, exclude = [], previous = [], nowSec = Math.floor(Date.now() / 1000), g = GLOBAL } = {}) {
  const sess = await yahooSession(fetcher, AbortSignal.timeout(20000));
  let calls = 2, way = "A", note = "", aFailed = false;
  let quotes = [];
  // yesterday's 🌐 stocks are always checked directly, so one that still qualifies can stay
  if (previous.length) {
    try {
      const r = await fetcher(`${BASE}/v7/finance/quote?symbols=${encodeURIComponent(previous.join(","))}&crumb=${encodeURIComponent(sess.crumb)}`, { headers: { ...UA, cookie: sess.cookie }, signal: AbortSignal.timeout(20000) });
      calls++;
      if (r.ok) quotes.push(...((await r.json())?.quoteResponse?.result || []));
    } catch {}
  }
  try {
    quotes.push(...(await fetchScreener(screenerBody("full_day_change_percent", { g }), { fetcher, sess }))); calls++;
  } catch (e) { note = `way A failed (${e.message})`; calls++; aFailed = true; }
  let skipped = [];
  let picks = pickGlobal(quotes, { exclude, previous, nowSec, g, skipped });
  if (aFailed || !picks.length) { // the screener failed or found nothing: check the most liquid stocks one by one
    way = "B";
    for (const offset of [0, 250]) {
      try { quotes.push(...(await fetchScreener(screenerBody("avgdailyvol3m", { offset, g }), { fetcher, sess }))); calls++; }
      catch (e) { note += `${note ? "; " : ""}way B failed (${e.message})`; calls++; break; }
    }
    skipped = [];
    picks = pickGlobal(quotes, { exclude, previous, nowSec, g, skipped });
  }
  // the sector of each pick (Yahoo's screener rows don't carry it), so the sector limit applies to 🌐 stocks as well
  for (const p of picks) {
    if (p.q.sector) { p.q.sector = toGics(p.q.sector); continue; }
    try { p.q.sector = await fetchSector(p.q.symbol, { fetcher, sess }); } catch { p.q.sector = null; }
    calls++;
  }
  return { picks, way, calls, note, checked: quotes.length, earningsSkipped: skipped };
}
