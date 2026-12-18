// Data from Yahoo Finance, plus the plain arithmetic: averages, volume, screen score, stock profile.
export const BASE = "https://query1.finance.yahoo.com";

export async function getJson(url, { fetcher = fetch, timeoutMs = 20000 } = {}) {
  const res = await fetcher(url, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(timeoutMs) }); // a hung request never stalls a run
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

export function toBars(chart) {
  const r = chart.chart.result[0];
  const q = r.indicators.quote[0];
  const bars = [];
  (r.timestamp || []).forEach((t, i) => {
    // a bar with any price missing is skipped (a null low would look like a crash through the stop)
    if (q.close[i] > 0 && q.open[i] > 0 && q.high[i] > 0 && q.low[i] > 0) {
      bars.push({ t, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume[i] || 0 });
    }
  });
  return { bars, off: r.meta.gmtoffset || 0 };
}
export const fetchBars = async (symbol, range, interval) =>
  toBars(await getJson(`${BASE}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`));
// Pre-market view of one stock: one request, 5-minute bars with extended hours.
// Regular session = 09:30-16:00 exchange time. Bars before 09:30 today are the pre-market.
export function premarketFromBars(bars, off) {
  const sec = (t) => (((t + off) % 86400) + 86400) % 86400;
  const regular = (t) => sec(t) >= 34200 && sec(t) < 57600;
  if (!bars.length) throw new Error("no bars");
  const today = ymd(bars.at(-1).t, off);
  const past = {};
  for (const b of bars) if (ymd(b.t, off) < today && regular(b.t)) (past[ymd(b.t, off)] ||= []).push(b);
  const days = Object.keys(past).sort();
  if (days.length < 5) throw new Error("not enough history");
  const prevClose = past[days.at(-1)].at(-1).c;
  const vols = days.slice(-20).map((d) => past[d].reduce((s, b) => s + b.v, 0));
  const pm = bars.filter((b) => ymd(b.t, off) === today && sec(b.t) < 34200);
  const price = pm.length ? pm.at(-1).c : prevClose;
  return {
    price: r2(price), prevClose: r2(prevClose),
    gapPct: r2((price / prevClose - 1) * 100),
    pmVolume: pm.reduce((s, b) => s + b.v, 0),
    avgVolume20: Math.round(avg(vols)),
  };
}
export const fetchPremarket = async (symbol) => {
  const c = toBars(await getJson(`${BASE}/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=5m&includePrePost=true`));
  return premarketFromBars(c.bars, c.off);
};

// Runs fn over items, `limit` at a time, retrying each item with a growing pause.
// Never throws: returns [{item, value}] or [{item, error}] in the same order as items.
export async function pool(items, limit, fn, { retries = 2, baseMs = 400, gapMs = 0 } = {}) {
  const out = new Array(items.length);
  let next = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function worker() {
    while (next < items.length) {
      const i = next++;
      let err;
      for (let k = 0; k <= retries; k++) {
        try { out[i] = { item: items[i], value: await fn(items[i]) }; err = null; break; }
        catch (e) { err = e; if (k < retries) await sleep(baseMs * 2 ** k); }
      }
      if (err) out[i] = { item: items[i], error: err.message };
      if (gapMs) await sleep(gapMs);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function fetchHeadlines(symbol) {
  const j = await getJson(`${BASE}/v1/finance/search?q=${encodeURIComponent(symbol)}&newsCount=5&quotesCount=0`);
  return (j.news || []).map((n) => n.title);
}

const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const r2 = (x) => Math.round(x * 100) / 100;
export const ymd = (t, off) => new Date((t + off) * 1000).toISOString().slice(0, 10);

export function atr(daily, n = 14) {
  const trs = [];
  for (let i = 1; i < daily.length; i++) {
    const b = daily[i], p = daily[i - 1];
    trs.push(Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c)));
  }
  return avg(trs.slice(-n));
}

// Correlation of daily returns between two lists of closes (aligned at the end).
export function corr(a, b) {
  const rets = (c) => c.slice(1).map((x, i) => x / c[i] - 1);
  const x = rets(a), y = rets(b), n = Math.min(x.length, y.length);
  const xs = x.slice(-n), ys = y.slice(-n), mx = avg(xs), my = avg(ys);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}

// Volume so far today divided by the average volume of the same number of bars on the last 10 days.
export function relVolume(intra, today, off) {
  const byDay = {};
  for (const b of intra) (byDay[ymd(b.t, off)] ||= []).push(b);
  const now = byDay[today] || [];
  const n = now.length;
  if (!n) return null;
  const past = Object.keys(byDay).filter((d) => d < today).sort().slice(-10)
    .map((d) => byDay[d]).filter((bars) => bars.length >= n);
  if (!past.length) return null;
  const base = avg(past.map((bars) => bars.slice(0, n).reduce((s, b) => s + b.v, 0)));
  const cur = now.reduce((s, b) => s + b.v, 0);
  return base > 0 ? r2(cur / base) : null;
}

// Builds the facts object the agents see. daily = 1y of daily bars, intra = 5-minute bars.
export function analyze(symbol, daily, intra, off, headlines, spyCloses, nowTs = Date.now() / 1000) {
  const today = ymd(intra.length ? intra.at(-1).t : nowTs, off);
  const prevDays = daily.filter((b) => ymd(b.t, off) < today);
  if (prevDays.length < 200) throw new Error(`${symbol}: not enough history`);
  const prev = prevDays.at(-1);
  const closes = prevDays.map((b) => b.c);
  const tb = intra.filter((b) => ymd(b.t, off) === today);
  const price = tb.length ? tb.at(-1).c : prev.c;
  const open = tb.length ? tb[0].o : prev.c;
  const a = atr(prevDays);
  const s = {
    symbol, date: today, time: tb.length ? tb.at(-1).t : null,
    price: r2(price), open: r2(open), prevClose: r2(prev.c), prevHigh: r2(prev.h), prevLow: r2(prev.l),
    gapPct: r2((open / prev.c - 1) * 100), movePct: r2((price / open - 1) * 100),
    relVol: relVolume(intra, today, off),
    sma50: r2(avg(closes.slice(-50))), sma200: r2(avg(closes.slice(-200))), atr: r2(a),
    headlines,
  };
  const year = prevDays.slice(-252);
  s.profile = {
    atrPct: r2((a / price) * 100),
    avgVolume20: Math.round(avg(prevDays.slice(-20).map((b) => b.v))),
    high52: r2(Math.max(...year.map((b) => b.h))),
    low52: r2(Math.min(...year.map((b) => b.l))),
    aboveSma200Pct: r2((price / s.sma200 - 1) * 100),
    corrSpy30: spyCloses ? r2(corr(closes.slice(-31), spyCloses.slice(-31))) : null,
  };
  // Opening range = the first six 5-minute bars (30 minutes). Used by the breakout agent.
  s.barsSinceOpen = tb.length;
  s.orHigh = tb.length >= 6 ? r2(Math.max(...tb.slice(0, 6).map((b) => b.h))) : null;
  s.orLow = tb.length >= 6 ? r2(Math.min(...tb.slice(0, 6).map((b) => b.l))) : null;
  s.orBreak = s.orHigh == null ? null : price > s.orHigh ? "above" : price < s.orLow ? "below" : "inside";
  s.vsSpyPct = null; // filled by addRelative
  // Not shown to the agents (JSON skips non-enumerable fields), used by the code.
  Object.defineProperty(s, "bars", { value: tb, enumerable: false });
  Object.defineProperty(s, "closes", { value: closes, enumerable: false });
  return s;
}

// Move since the open minus SPY's move since the open. Needs SPY in the same set.
export function addRelative(stocks) {
  const spy = stocks.SPY;
  for (const s of Object.values(stocks)) {
    s.vsSpyPct = spy && s.symbol !== "SPY" && spy.time ? r2(s.movePct - spy.movePct) : null;
  }
  return stocks;
}

// Score 0-10 from four plain measures. No AI.
export function screen(s) {
  let score = 0;
  const why = [];
  const add = (pts, text) => { if (pts) { score += pts; why.push(text); } };
  if (s.relVol != null) add(s.relVol >= 2 ? 3 : s.relVol >= 1.5 ? 2 : s.relVol >= 1.2 ? 1 : 0, `volume x${s.relVol}`);
  const gap = Math.abs(s.gapPct);
  add(gap >= 2 ? 3 : gap >= 1 ? 2 : gap >= 0.5 ? 1 : 0, `gap ${s.gapPct}%`);
  const near = Math.min(...[s.prevHigh, s.prevLow, s.sma50].map((L) => Math.abs(s.price - L) / s.atr));
  add(near <= 0.3 ? 2 : near <= 0.6 ? 1 : 0, "near a level");
  const move = Math.abs(s.movePct) / s.profile.atrPct;
  add(move >= 0.5 ? 2 : move >= 0.3 ? 1 : 0, `move ${s.movePct}%`);
  return { score, why };
}

// ---------- batch snapshot, cached daily statistics, quick prices ----------
export const UA = { "user-agent": "Mozilla/5.0" };

// Chart meta only (used for the market calendar).
export async function fetchMeta(symbol) {
  const j = await getJson(`${BASE}/v8/finance/chart/${symbol}?range=1d&interval=5m`);
  return j.chart.result[0].meta;
}
// Latest price of one stock, for approving a proposal.
export async function fetchLastPrice(symbol) {
  const m = (await getJson(`${BASE}/v8/finance/chart/${symbol}?range=1d&interval=1m`)).chart.result[0].meta;
  return { price: m.regularMarketPrice, time: m.regularMarketTime };
}

// Yahoo's batch quote needs a cookie and a "crumb" first.
export async function yahooSession(fetcher, signal) {
  const r = await fetcher("https://fc.yahoo.com", { headers: UA, redirect: "manual", signal });
  const cookies = (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get("set-cookie") || ""]).map((c) => c.split(";")[0]).filter(Boolean);
  if (!cookies.length) throw new Error("no cookie from Yahoo");
  const cookie = cookies.join("; ");
  const c = await fetcher(`${BASE}/v1/test/getcrumb`, { headers: { ...UA, cookie }, signal });
  const crumb = (await c.text()).trim();
  if (!c.ok || !crumb || crumb.includes("<") || crumb.length > 40) throw new Error(`no crumb from Yahoo (HTTP ${c.status})`);
  return { cookie, crumb };
}
export function toQuote(q) {
  return {
    symbol: q.symbol, price: q.regularMarketPrice, open: q.regularMarketOpen, prevClose: q.regularMarketPreviousClose,
    volume: q.regularMarketVolume, avgVolume: q.averageDailyVolume10Day || q.averageDailyVolume3Month, time: q.regularMarketTime,
    earnTs: q.earningsTimestamp, earnStart: q.earningsTimestampStart, earnEnd: q.earningsTimestampEnd, // report dates (earnings.mjs)
  };
}
// One snapshot for many symbols, about 150 per request. Throws if it fails or takes longer than timeoutMs.
export async function fetchQuotes(symbols, { fetcher = fetch, chunk = 150, timeoutMs = 20000, sess = null } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let calls = sess ? 0 : 2; // a session from earlier in this run is reused (cookie + crumb)
  sess ||= await yahooSession(fetcher, signal);
  const out = {};
  for (let i = 0; i < symbols.length; i += chunk) {
    const list = symbols.slice(i, i + chunk).join(",");
    const res = await fetcher(`${BASE}/v7/finance/quote?symbols=${encodeURIComponent(list)}&crumb=${encodeURIComponent(sess.crumb)}`, { headers: { ...UA, cookie: sess.cookie }, signal });
    calls++;
    if (!res.ok) throw new Error(`HTTP ${res.status} from the batch quote`);
    const j = await res.json();
    for (const q of j?.quoteResponse?.result || []) if (q?.symbol) out[q.symbol] = toQuote(q);
  }
  if (Object.keys(out).length < symbols.length * 0.5) throw new Error(`batch quote returned only ${Object.keys(out).length} of ${symbols.length}`);
  return { quotes: out, calls, sess };
}

// Daily numbers that do not change during the day. Computed once per symbol per day and cached.
export function dailyStats(daily, today, off) {
  const prevDays = daily.filter((b) => ymd(b.t, off) < today);
  if (prevDays.length < 200) throw new Error("not enough history");
  const prev = prevDays.at(-1), closes = prevDays.map((b) => b.c), year = prevDays.slice(-252);
  return {
    prevClose: r2(prev.c), prevHigh: r2(prev.h), prevLow: r2(prev.l),
    sma50: r2(avg(closes.slice(-50))), sma200: r2(avg(closes.slice(-200))), atr: r2(atr(prevDays)),
    high52: r2(Math.max(...year.map((b) => b.h))), low52: r2(Math.min(...year.map((b) => b.l))),
    avgVolume20: Math.round(avg(prevDays.slice(-20).map((b) => b.v))), closes31: closes.slice(-31).map(r2),
  };
}
export async function fetchDailyStats(symbol, today) {
  const d = await fetchBars(symbol, "1y", "1d");
  return dailyStats(d.bars, today, d.off);
}

// A light stock for the screen, built from the snapshot plus cached daily stats. No per-stock request.
// Relative volume = volume so far / (average daily volume x share of the session that has passed).
export function lightStock(symbol, q, ds, minutesSinceOpen) {
  const frac = Math.min(1, Math.max(0.05, minutesSinceOpen / 390));
  const price = q.price, open = q.open > 0 ? q.open : ds.prevClose;
  const s = {
    symbol, date: null, time: q.time ?? null, light: true,
    price: r2(price), open: r2(open), prevClose: r2(q.prevClose || ds.prevClose), prevHigh: ds.prevHigh, prevLow: ds.prevLow,
    gapPct: r2((open / (q.prevClose || ds.prevClose) - 1) * 100), movePct: r2((price / open - 1) * 100),
    relVol: q.avgVolume > 0 && q.volume >= 0 ? r2(q.volume / (q.avgVolume * frac)) : null,
    sma50: ds.sma50, sma200: ds.sma200, atr: ds.atr,
    // yesterday's move, for the short-sale restriction (Rule 201)
    prevChgPct: Array.isArray(ds.closes31) && ds.closes31.length >= 2 && ds.closes31.at(-2) > 0 ? r2((ds.closes31.at(-1) / ds.closes31.at(-2) - 1) * 100) : null,
  };
  s.profile = { atrPct: r2((ds.atr / price) * 100), avgVolume20: ds.avgVolume20, high52: ds.high52, low52: ds.low52, aboveSma200Pct: r2((price / ds.sma200 - 1) * 100) };
  return s;
}

// ---------- trend filter: EMA20 on 5-minute bars and today's VWAP (plain code, no AI) ----------
export function ema(values, n) {
  if (values.length < n) return null;
  const k = 2 / (n + 1);
  let e = avg(values.slice(0, n));
  for (let i = n; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return r2(e);
}
// EMA20 over the latest 5-minute closes (early in the day this includes yesterday's last bars),
// VWAP over today's bars only: sum(typical price x volume) / sum(volume).
export function trendFrom(intra, off) {
  if (!intra?.length) return { ema20: null, vwap: null };
  const today = ymd(intra.at(-1).t, off);
  const tb = intra.filter((b) => ymd(b.t, off) === today);
  const vol = tb.reduce((s, b) => s + (b.v || 0), 0);
  const pv = tb.reduce((s, b) => s + ((b.h + b.l + b.c) / 3) * (b.v || 0), 0);
  return { ema20: ema(intra.slice(-200).map((b) => b.c), 20), vwap: vol > 0 ? r2(pv / vol) : null };
}
// mirrored for a short candidate: price below both EMA20 and VWAP, by the same margin
export const belowTrend = (price, t, marginPct = 0) => t.ema20 != null && t.vwap != null && price < t.ema20 * (1 - marginPct / 100) && price < t.vwap * (1 - marginPct / 100);
export const aboveTrend = (price, t, marginPct = 0) => t.ema20 != null && t.vwap != null && price > t.ema20 * (1 + marginPct / 100) && price > t.vwap * (1 + marginPct / 100);
