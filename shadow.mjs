// Shadow trades: every idea the system looked at but did not take is played out on the day's 5-minute bars
// with its own plan, so the learning gets many more graded examples than real trades alone.
// Simulated results are always kept apart from real trades (e.shadow, never e.outcome).
// The same simulator compares two exit styles on real and shadow trades:
//   plan = stop and target as planned, sold at the close if neither is hit
//   be1R = the same, but once the price has reached +1R the stop moves to the entry (from the next bar)
import { RULES } from "./rules.mjs";
const r2 = (x) => Math.round(x * 100) / 100;
export const SHADOW = { maxSymbols: 30, stopAtr: 0.75, rr: 2 };

// side "short" plans are mirrored: stop > entry > target. Ideas without a side are long (old journal entries).
const isShort = (p) => String(p?.side ?? "").toLowerCase() === "short";
const valid = (p) => p && [p.entry, p.stop, p.target].every(Number.isFinite) && (isShort(p) ? p.stop > p.entry && p.entry > p.target : p.stop < p.entry && p.entry < p.target);

// Walks the bars after fromTs. The stop is checked before the target in the same bar (the cautious choice).
export function simulate(plan, bars, fromTs, { be1R = false } = {}) {
  if (!valid(plan)) return null;
  const after = (bars || []).filter((b) => b.t > fromTs);
  if (!after.length) return { result: "flat", r: 0 };
  if (isShort(plan)) { // mirrored: the stop is above, the target below
    const risk = plan.stop - plan.entry;
    let stop = plan.stop, moved = false;
    for (const b of after) {
      if (b.h >= stop) return moved ? { result: "breakeven", r: 0 } : { result: "stop", r: -1 };
      if (b.l <= plan.target) return { result: "target", r: r2((plan.entry - plan.target) / risk) };
      if (be1R && !moved && b.l <= plan.entry - risk) { stop = plan.entry; moved = true; }
    }
    return { result: "flat", r: r2((plan.entry - after.at(-1).c) / risk) };
  }
  const risk = plan.entry - plan.stop;
  let stop = plan.stop, moved = false;
  for (const b of after) {
    if (b.l <= stop) return moved ? { result: "breakeven", r: 0 } : { result: "stop", r: -1 };
    if (b.h >= plan.target) return { result: "target", r: r2((plan.target - plan.entry) / risk) };
    if (be1R && !moved && b.h >= plan.entry + risk) { stop = plan.entry; moved = true; } // applies from the next bar
  }
  return { result: "flat", r: r2((after.at(-1).c - plan.entry) / risk) };
}

// The plan an idea would have traded with: the judge's (if it said BUY), else an agent's LONG levels, else a standard plan.
// A short idea: the judge's SHORT levels, else an agent's SHORT levels, else the mirrored standard plan (stop 0.75 ATR above, target 2R below).
export function planFor(e) {
  const j = e.detail?.judge, short = isShort(e), side = short ? { side: "short" } : {};
  if (j && j.action === (short ? "SHORT" : "BUY") && valid({ ...j, ...side })) return { entry: j.entry, stop: j.stop, target: j.target, from: "judge", ...side };
  const a = Object.values(e.detail?.answers || {}).find((x) => x && x.action === (short ? "SHORT" : "LONG") && valid({ ...x, ...side }));
  if (a) return { entry: a.entry, stop: a.stop, target: a.target, from: "agent", ...side };
  if (e.price > 0 && e.atr > 0) return short
    ? { entry: r2(e.price), stop: r2(e.price + SHADOW.stopAtr * e.atr), target: r2(e.price - SHADOW.stopAtr * SHADOW.rr * e.atr), from: "standard", side: "short" }
    : { entry: r2(e.price), stop: r2(e.price - SHADOW.stopAtr * e.atr), target: r2(e.price + SHADOW.stopAtr * SHADOW.rr * e.atr), from: "standard" };
  return null;
}

// Symbols that need bars at the close: today's ideas not traded and not graded yet, and today's real trades.
export function shadowSymbols(j, w, date) {
  const ideas = j.entries.filter((e) => e.date === date && !e.traded && !e.shadow && planFor(e)).map((e) => e.symbol);
  const traded = w.log.filter((x) => x.type === "buy" && x.date === date).map((x) => x.symbol);
  return [...new Set([...traded, ...ideas])].slice(0, SHADOW.maxSymbols);
}

// Fills like a real order: at the price when the idea was judged, unless that price had already run more than
// maxChasePct above the planned entry (the real order is cancelled then) or was at/below the stop.
export function fillAt(plan, price) {
  if (!(price > 0)) return plan.entry;
  if (isShort(plan)) { // mirrored: a short sale is cancelled if the price already fell > maxChasePct below the plan, or is at/above the stop
    if (price < plan.entry * (1 - RULES.maxChasePct / 100) || price >= plan.stop) return null;
    return r2(Math.max(price, plan.entry * (1 - RULES.maxChasePct / 100)));
  }
  if (price > plan.entry * (1 + RULES.maxChasePct / 100) || price <= plan.stop) return null;
  return r2(Math.min(price, plan.entry * (1 + RULES.maxChasePct / 100)));
}

// At the close: grades today's ideas (e.shadow) and replays today's real trades with both exit styles (e.exitSim).
export function gradeShadows(j, w, date, barsBy) {
  let ideas = 0, trades = 0;
  for (const e of j.entries) {
    if (e.date !== date || e.traded || e.shadow) continue;
    const plan0 = planFor(e);
    if (!plan0 || !barsBy[e.symbol]) continue;
    const fill = fillAt(plan0, e.price);
    if (fill == null) { e.shadow = { ...(isShort(plan0) ? { side: "short" } : {}), plan: plan0.from, entry: plan0.entry, stop: plan0.stop, target: plan0.target, result: "nofill", r: null, rBE: null }; ideas++; continue; } // would not have been bought
    const plan = { ...plan0, entry: fill };
    const a = simulate(plan, barsBy[e.symbol], e.ts), b = simulate(plan, barsBy[e.symbol], e.ts, { be1R: true });
    if (!a || !b) continue;
    e.shadow = { ...(isShort(plan0) ? { side: "short" } : {}), plan: plan0.from, entry: plan.entry, stop: plan.stop, target: plan.target, result: a.result, r: a.r, rBE: b.r };
    ideas++;
  }
  for (const buy of w.log.filter((x) => x.type === "buy" && x.date === date && x.jid)) {
    const e = j.entries.find((x) => x.id === buy.jid);
    const bars = barsBy[buy.symbol];
    if (!e || e.exitSim || !bars || !Number.isFinite(buy.ts)) continue;
    const plan = { entry: buy.price, stop: buy.stop, target: buy.target, ...(isShort(buy) ? { side: "short" } : {}) };
    if (!valid(plan)) continue;
    e.exitSim = { r: simulate(plan, bars, buy.ts).r, rBE: simulate(plan, bars, buy.ts, { be1R: true }).r };
    trades++;
  }
  return { ideas, trades };
}

// Text for the close report.
export function shadowLines(j, date) {
  const s = j.entries.filter((e) => e.date === date && e.shadow && Number.isFinite(e.shadow.r));
  if (!s.length) return [];
  const won = s.filter((e) => e.shadow.r > 0).length, lost = s.filter((e) => e.shadow.r < 0).length;
  const avg = r2(s.reduce((t, e) => t + e.shadow.r, 0) / s.length);
  return [`👥 Shadow trades (ideas not taken, simulated): ${s.length} · would have won ${won}, lost ${lost} · average ${avg >= 0 ? "+" : ""}${avg}R (information for learning, not real)`];
}
