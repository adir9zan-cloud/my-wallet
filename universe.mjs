// The S&P 500 universe: sector map, liquidity filter, pre-market score, shortlist, and a safe check of the picker's answer.
import fs from "node:fs";
import { RULES } from "./rules.mjs";

export function loadUniverse(file = new URL("./sp500.json", import.meta.url)) {
  const list = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(list) || !list.length) throw new Error("sp500.json is empty");
  return list;
}

export const sectorMap = (universe) => {
  const m = { SPY: "ETF", QQQ: "ETF" };
  for (const u of universe) m[u.symbol] = u.sector;
  return m;
};

export const isLiquid = (p) => p.avgVolume20 >= RULES.liquidity.minAvgVolume && p.price >= RULES.liquidity.minPrice;

// 0-10 from the size of the gap and from how much volume traded before the open. No AI.
export function premarketScore(p) {
  const gap = Math.abs(p.gapPct);
  const g = gap >= 3 ? 5 : gap >= 2 ? 4 : gap >= 1 ? 3 : gap >= 0.5 ? 1 : 0;
  const r = p.avgVolume20 > 0 ? p.pmVolume / p.avgVolume20 : 0;
  const v = r >= 0.1 ? 5 : r >= 0.05 ? 4 : r >= 0.03 ? 3 : r >= 0.015 ? 2 : r >= 0.005 ? 1 : 0;
  return g + v;
}

// items: [{symbol, name, sector, price, gapPct, pmVolume, avgVolume20}]
export function buildShortlist(items, size = RULES.pick.shortlist) {
  return items.filter(isLiquid)
    .map((p) => ({ ...p, score: premarketScore(p) }))
    .sort((a, b) => b.score - a.score || b.pmVolume - a.pmVolume)
    .slice(0, size);
}

// The picker may only choose from the shortlist, once each, within the sector cap. If it chose too few, the code fills from its own ranking.
export function validatePicks(picks, shortlist, { size, maxPerSector } = RULES.pick) {
  const bySym = Object.fromEntries(shortlist.map((s) => [s.symbol, s]));
  const chosen = [], reasons = {}, perSector = {};
  const take = (sym, reason) => {
    const s = bySym[sym];
    if (!s || chosen.includes(sym) || chosen.length >= size) return;
    if ((perSector[s.sector] || 0) >= maxPerSector) return;
    chosen.push(sym); perSector[s.sector] = (perSector[s.sector] || 0) + 1; reasons[sym] = reason;
  };
  for (const p of picks) take(p.symbol, p.reason);
  const fromAi = chosen.length;
  for (const s of shortlist) take(s.symbol, "filled by code ranking");
  return { symbols: chosen, reasons, fromAi };
}

// ---------- hot movers: the most active S&P 500 stocks right now, scored by plain code (no AI) ----------
// Relative volume (adjusted for how much of the session has passed), move up since the open (long only), and the gap.
// absMove: score the move from the open by its size in either direction (S&P 500 stocks, which can also be shorted)
export function hotScore(q, minutesSinceOpen, absMove = false) {
  if (!(q && q.price > 0 && q.open > 0 && q.prevClose > 0 && q.avgVolume > 0 && q.volume >= 0)) return null;
  const frac = Math.min(1, Math.max(0.05, minutesSinceOpen / 390));
  const rvol = q.volume / (q.avgVolume * frac);
  const move = (q.price / q.open - 1) * 100, gap = (q.open / q.prevClose - 1) * 100;
  const g = Math.abs(gap), m = absMove ? Math.abs(move) : move;
  const score = (rvol >= 3 ? 4 : rvol >= 2 ? 3 : rvol >= 1.5 ? 2 : rvol >= 1.2 ? 1 : 0)
    + (m >= 3 ? 4 : m >= 2 ? 3 : m >= 1 ? 2 : m >= 0.5 ? 1 : 0)
    + (g >= 3 ? 2 : g >= 1.5 ? 1 : 0);
  const r = (x) => Math.round(x * 100) / 100;
  return { score, rvol: r(rvol), move: r(move), gap: r(gap) };
}
// Top n liquid movers that are not already in today's list (and are not the index ETFs).
// Market breadth from the S&P 500 snapshot (no extra requests): how many stocks are up today and since the open.
export function breadthOf(quotes, symbols) {
  const qs = symbols.map((s) => quotes?.[s]).filter((q) => q && q.price > 0 && q.prevClose > 0 && q.open > 0 && q.symbol !== "SPY" && q.symbol !== "QQQ");
  if (qs.length < 50) return null; // too few prices to say anything
  const pct = (n) => Math.round((n / qs.length) * 100), r2 = (x) => Math.round(x * 100) / 100;
  const chg = qs.map((q) => (q.price / q.prevClose - 1) * 100).sort((a, b) => a - b);
  return { stocks: qs.length, upTodayPct: pct(qs.filter((q) => q.price > q.prevClose).length), upSinceOpenPct: pct(qs.filter((q) => q.price > q.open).length),
    medianChangePct: r2(chg[Math.floor(chg.length / 2)]), downMoreThan2Pct: pct(chg.filter((x) => x < -2).length), upMoreThan2Pct: pct(chg.filter((x) => x > 2).length) };
}
export const breadthText = (b) => b ? `Breadth: ${b.upTodayPct}% of S&P stocks up today, ${b.upSinceOpenPct}% up since the open, median ${b.medianChangePct >= 0 ? "+" : ""}${b.medianChangePct}%` : "";

// absSet: symbols (the S&P 500) whose move from the open counts in either direction; others count only when rising
export function pickHotMovers(quotes, exclude, minutesSinceOpen, n = 3, absSet = null) {
  const skip = new Set([...exclude, "SPY", "QQQ"]);
  return Object.values(quotes)
    .filter((q) => !skip.has(q.symbol) && q.price >= RULES.liquidity.minPrice && q.avgVolume >= RULES.liquidity.minAvgVolume)
    .map((q) => ({ symbol: q.symbol, ...hotScore(q, minutesSinceOpen, !!absSet?.has(q.symbol)) }))
    .filter((h) => Number.isFinite(h.score) && h.score > 0)
    .sort((a, b) => b.score - a.score || b.rvol - a.rvol)
    .slice(0, n);
}
