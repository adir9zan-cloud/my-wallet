// The trade journal: every decision the system makes, with the numbers it saw and what happened next.
// Traded ideas get a result in R (multiples of the risk taken). Skipped ideas get what the price did
// 60 minutes later and at the close, so the system can also learn from the trades it did not take.
import fs from "node:fs";
import { toMin } from "./schedule.mjs";

const FILE = "journal.json";
const MAX = 1500;      // newest skipped ideas kept
const MAX_TRADES = 5000; // closed and open trades kept (the lessons are built from these)
const r2 = (x) => Math.round(x * 100) / 100;

// A damaged file never stops trading: unreadable entries are dropped, the rest is kept.
export const loadJournal = (file = FILE) => {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(j?.entries)) return { ...j, entries: j.entries.filter((e) => e && typeof e === "object" && typeof e.id === "string" && typeof e.symbol === "string") };
  } catch {}
  return { entries: [] };
};
// Skipped ideas are many and only matter for a few weeks; trades are few and are what the system learns from.
// Nothing is ever deleted: what leaves journal.json is appended to history/journal-YYYY-MM.jsonl (one entry per line).
export const HISTORY = "history";
export function trimJournal(j, archiveDir = HISTORY) {
  const keepT = new Set(j.entries.filter((e) => e.traded).slice(-MAX_TRADES));
  const keepS = new Set(j.entries.filter((e) => !e.traded).slice(-MAX));
  const out = j.entries.filter((e) => !keepT.has(e) && !keepS.has(e));
  if (out.length && archiveDir) {
    fs.mkdirSync(archiveDir, { recursive: true });
    const byMonth = {};
    for (const e of out) (byMonth[String(e.date || "unknown").slice(0, 7)] ||= []).push(JSON.stringify(e));
    for (const [m, lines] of Object.entries(byMonth)) fs.appendFileSync(`${archiveDir}/journal-${m}.jsonl`, lines.join("\n") + "\n");
  }
  j.entries = j.entries.filter((e) => keepT.has(e) || keepS.has(e));
  j.archived = (j.archived || 0) + out.length;
  return j;
}
export const saveJournal = (j, file = FILE, archiveDir = HISTORY) => { trimJournal(j, archiveDir); fs.writeFileSync(file, JSON.stringify(j)); };
// Every run, whatever its mode, is written down too: when, what it did, the full report.
export function logRun(rec, archiveDir = HISTORY) {
  try {
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.appendFileSync(`${archiveDir}/runs-${String(rec.date).slice(0, 7)}.jsonl`, JSON.stringify({ ...rec, text: String(rec.text || "").slice(0, 12000) }) + "\n");
  } catch (e) { console.log(`run log: ${e.message}`); }
}
// One "below trend" line per stock per day is enough: the same stock is checked every 10 minutes.
export const seenToday = (j, symbol, date, action) => j.entries.some((e) => e.date === date && e.symbol === symbol && e.action === action);

// Part of the trading day, by New York minute.
export function bandOf(min) {
  if (min <= toMin("11:00")) return "open";
  if (min <= toMin("12:00")) return "late-morning";
  if (min <= toMin("14:30")) return "midday";
  return "late";
}

// side: long | short (old entries without it are long; decided by the trend filter before the agents)
// action: NO_TREND (old name: BELOW_TREND) | MARKET_VETO (above trend, stopped by the market veto) | PASS (agents or judge said no) | BLOCKED (judge said BUY, the gate said no) | PROPOSED | TRADE
export function addEntry(j, e) {
  const base = `${e.date}~${e.symbol}~${Math.floor(e.ts).toString(36)}`;
  let id = base;
  for (let n = 2; j.entries.some((x) => x.id === id); n++) id = `${base}~${n}`; // ids must be unique (results are linked by id)
  j.entries.push({ id, ...e, traded: e.action === "TRADE", outcome: null, follow: null });
  return id;
}
// One idea per stock per day for simulated results: the system holds a stock at most once at a time, so the same stock
// judged in several scans is one possible trade, not several. Real trades always count as they happened.
export function onePerDay(entries) {
  const realDays = new Set(entries.filter((e) => e.traded).map((e) => `${e.date}|${e.symbol}`)), seen = new Set(), out = [];
  for (const e of entries) {
    const k = `${e.date}|${e.symbol}`;
    if (e.traded) { out.push(e); continue; }
    if (realDays.has(k) || seen.has(k)) continue;
    seen.add(k); out.push(e);
  }
  return out;
}
export const findEntry = (j, id) => (id ? j.entries.find((x) => x.id === id) : null);

// Numbers that describe the idea when it was judged. These are what the lessons are grouped by.
// Market type when the decision was made: from breadth (share of S&P 500 stocks up today) if known, else the market agent's view.
export const regimeOf = (breadthUp, stance) => Number.isFinite(breadthUp) ? (breadthUp < 40 ? "weak" : breadthUp > 60 ? "strong" : "mixed")
  : stance === "AGAINST_LONG" ? "weak" : stance === "SUPPORTS_LONG" ? "strong" : stance === "NEUTRAL" ? "mixed" : null;
export function features({ s, trend, score, hot, global, wide, market, band, slot, against, side }) {
  const pct = (a, b) => (Number.isFinite(a) && b > 0 ? r2((a / b - 1) * 100) : null);
  return {
    side: String(side ?? s.side ?? "long").toLowerCase() === "short" ? "short" : "long", // old entries without it are long
    price: s.price, sector: s.sector ?? null, hot: !!hot, global: !!global, source: sourceOf({ hot, global }), band, slot: slot ?? null, screen: score ?? null,
    rvol: s.relVol ?? null, gap: s.gapPct ?? null, move: s.movePct ?? null,
    emaDistPct: trend ? pct(s.price, trend.ema20) : null, vwapDistPct: trend ? pct(s.price, trend.vwap) : null,
    market: market?.stance ?? null, breadthUp: market?.breadth?.upTodayPct ?? null, regime: regimeOf(market?.breadth?.upTodayPct, market?.stance), atr: s.atr ?? null, ...(wide ? { wide: true } : {}), ...(against ? { against: true } : {}),
  };
}

// Where the idea came from: the S&P 500 morning list, 🌐 market-wide premarket movers, or 🔥 intraday hot movers.
export const sourceOf = (e) => (e.global ? "🌐 market-wide" : e.hot ? "🔥 hot movers" : "morning list");

// Keep the best and worst price an open position reached (for the "how far did it go" numbers).
export function trackRange(p, bars) {
  for (const b of bars || []) {
    if (b.t <= (p.checkedTs ?? 0)) continue;
    p.hi = Math.max(p.hi ?? p.entry, b.h);
    p.lo = Math.min(p.lo ?? p.entry, b.l);
    if (p.side === "short" ? b.h >= p.stop || b.l <= p.target : b.l <= p.stop || b.h >= p.target) break; // the position is sold on this bar; later bars do not count
  }
}

// After exits: every position that was open before and is gone now gets its result in the journal.
export function recordExits(j, w, before, date) {
  const closed = [];
  for (const [sym, p] of Object.entries(before)) {
    if (w.positions[sym]) continue;
    const sell = [...w.log].reverse().find((x) => x.type === "sell" && x.symbol === sym);
    const e = findEntry(j, p.jid);
    if (!e || !sell || e.outcome) continue;
    // a short is mirrored: its risk is above the entry, its best price is the lowest one
    const k = p.side === "short" ? -1 : 1, risk = k * (p.entry - (p.initStop ?? p.stop));
    const best = k > 0 ? p.hi : p.lo, worst = k > 0 ? p.lo : p.hi;
    e.outcome = {
      date, pnl: sell.pnl, why: sell.why, exit: sell.price,
      r: risk > 0 ? r2((k * (sell.price - p.entry)) / risk) : 0,
      mfeR: risk > 0 && best != null ? r2((k * (best - p.entry)) / risk) : null,
      maeR: risk > 0 && worst != null ? r2((k * (worst - p.entry)) / risk) : null,
    };
    closed.push(e);
  }
  return closed;
}

// What skipped ideas did afterwards: about 60 minutes later, and at the close of the same day.
export function updateFollowUps(j, quotes, nowSec, { close = false, date = null } = {}) {
  if (!quotes) return 0;
  let n = 0;
  for (const e of j.entries) {
    if (e.traded || !(e.price > 0) || e.follow?.done) continue;
    const q = quotes[e.symbol];
    if (!q || !(q.price > 0)) continue;
    const age = nowSec - e.ts;
    e.follow ||= {};
    if (e.follow.ret60 == null && age >= 55 * 60 && age <= 120 * 60) { e.follow.ret60 = r2((q.price / e.price - 1) * 100); n++; }
    if (close && e.date === date) { e.follow.retClose = r2((q.price / e.price - 1) * 100); e.follow.done = true; n++; }
  }
  return n;
}
