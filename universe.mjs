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
