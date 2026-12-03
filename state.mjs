// What the system remembers during one New York trading day: finished slots, AI calls,
// the 30-minute memory of agent verdicts, the market view, and whether the daily loss limit stopped trading.
import fs from "node:fs";

const FILE = "state.json";
export const freshState = (date) => ({
  date, slotsDone: [], aiCalls: 0, aiLimitHits: 0, market: null, memory: {}, dayStartEquity: null, halted: false,
});
export function loadState(date, file = FILE) {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8"));
    if (s && s.date === date) return { ...freshState(date), ...s };
  } catch {}
  return freshState(date);
}
export const saveState = (s, file = FILE) => fs.writeFileSync(file, JSON.stringify(s, null, 2));

export const MEMORY_SEC = 30 * 60;
// Reuse an agent verdict if it is under 30 minutes old and the price moved less than half a normal day (0.5 ATR).
export function recall(state, symbol, price, atr, nowSec) {
  const m = state.memory?.[symbol];
  if (!m || nowSec - m.ts >= MEMORY_SEC) return null;
  if (!(atr > 0) || Math.abs(price - m.price) >= 0.5 * atr) return null;
  return m.decision;
}
export function remember(state, symbol, price, decision, nowSec) {
  state.memory ||= {};
  state.memory[symbol] = { ts: nowSec, price, decision };
}
export const marketFresh = (state, nowSec) => state.market && nowSec - state.market.ts < MEMORY_SEC ? state.market : null;
