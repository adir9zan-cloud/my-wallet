// The 90-minute rule (owner, 24 Dec 2026), LOGGED ONLY for now: no trade is closed by it (RULES.timeRule.live = false).
// At 90 minutes after the entry, a trade that hit neither its stop nor its target would be closed at that price,
// unless it is at least halfway to its target: then it would stay open with the stop moved to the entry (target unchanged).
// Everything is still closed before the close, as now. For each trade, the close also records what the price did in the
// hour after the 90-minute mark, so the weekly report can say whether 90 minutes looks too short or too long.
// Uses the day's 5-minute bars (the same bars the stops are checked on). R here is the price move only, before fees.
import { RULES } from "./rules.mjs";

const r2 = (x) => Math.round(x * 100) / 100;
const isShort = (x) => String(x?.side ?? "").toLowerCase() === "short";
const T = () => ({ minutes: 90, halfway: 0.5, followMin: 60, ...(RULES.timeRule || {}) });

// When the trading day ends for this rule: the close run, 10 minutes before the real close (15:50, or 12:50 on a
// half day such as 24 December), from any bar's timestamp
function dayEnd(ts, endHm = "15:50") {
  const ny = new Date(new Date(ts * 1000).toLocaleString("en-US", { timeZone: "America/New_York" }));
  const off = new Date(ts * 1000).getTime() - ny.getTime(); // New York offset in ms
  const [H, M] = endHm.split(":").map(Number);
  ny.setHours(H, M, 0, 0);
  return Math.floor((ny.getTime() + off) / 1000);
}

// walk bars from a stop/target plan: first touch wins, the stop first in a bar touching both (cautious, like checkExit)
function walk(bars, { entry, stop, target, short }) {
  for (const b of bars) {
    if (short ? b.h >= stop : b.l <= stop) return { hit: "stop", px: stop, t: b.t };
    if (short ? b.l <= target : b.h >= target) return { hit: "target", px: target, t: b.t };
  }
  return null;
}

// trade: { entry, stop (first stop), target, side, openTs } · bars: the day's 5-minute bars [{t,o,h,l,c}]
export function timeRule(trade, bars, opts = {}) {
  const o = { ...T(), ...opts }, short = isShort(trade);
  const { entry, target } = trade, stop = trade.initStop ?? trade.stop, k = short ? -1 : 1;
  const risk = k * (entry - stop);
  if (!(risk > 0) || !(k * (target - entry) > 0) || !Number.isFinite(trade.openTs) || !bars?.length) return null;
  const R = (px) => r2((k * (px - entry)) / risk);
  const end = dayEnd(trade.openTs, o.endHm), mark = trade.openTs + o.minutes * 60;
  const day = bars.filter((b) => b.t > trade.openTs && b.t < end);
  const first = day.filter((b) => b.t + 300 <= mark); // bars that ended by the 90-minute mark
  const plan = { entry, stop, target, short };
  const early = walk(first, plan);
  if (early) return { at90: "done", hit: early.hit, note: `${early.hit} reached before ${o.minutes} minutes` };
  if (mark >= end) return { at90: "done", hit: "close", note: `entered too late for a ${o.minutes}-minute check` };
  const last = first.at(-1);
  if (!last) return null;
  const px = last.c, progress = r2((k * (px - entry)) / (k * (target - entry)));
  const later = day.filter((b) => b.t + 300 > mark);
  // what the price did in the next hour (against the ORIGINAL stop and target)
  const hour = later.filter((b) => b.t < mark + o.followMin * 60);
  const follow = hour.length ? {
    endR: R(hour.at(-1).c), bestR: R(short ? Math.min(...hour.map((b) => b.l)) : Math.max(...hour.map((b) => b.h))),
    worstR: R(short ? Math.max(...hour.map((b) => b.h)) : Math.min(...hour.map((b) => b.l))), hit: walk(hour, plan)?.hit ?? null } : null;
  if (progress >= o.halfway) { // kept: stop to the entry, the target unchanged, closed at the close if neither is hit
    const x = walk(later, { ...plan, stop: entry });
    const closePx = later.at(-1)?.c ?? px;
    return { at90: "keep", price: px, priceR: R(px), progress, ruleR: x ? (x.hit === "stop" ? 0 : R(target)) : R(closePx), ruleEnd: x ? (x.hit === "stop" ? "breakeven" : "target") : "close", follow };
  }
  return { at90: "exit", price: px, priceR: R(px), progress, ruleR: R(px), ruleEnd: "time", follow };
}

// At the close: the rule for every trade closed today (the sell row gets "time90"). Returns how many were checked.
export function timeRuleForTrades(w, date, barsBy, { half = false } = {}) {
  let n = 0;
  for (const s of (w.log || []).filter((x) => x.type === "sell" && x.date === date && !x.time90)) {
    const bars = barsBy?.[s.symbol];
    if (!bars) continue;
    const t = timeRule({ entry: s.entry, initStop: s.initStop, target: s.target, side: s.side, openTs: s.openTs }, bars, { endHm: half ? "12:50" : "15:50" });
    if (!t) continue;
    s.time90 = { ...t, actualR: s.r ?? null };
    n++;
  }
  return n;
}

// Summary over a set of closed trades (the close report: today; the weekly report: the week and since the start)
export function timeRuleSummary(sells) {
  const t = sells.filter((x) => x.time90);
  const ex = t.filter((x) => x.time90.at90 === "exit"), kp = t.filter((x) => x.time90.at90 === "keep"), dn = t.filter((x) => x.time90.at90 === "done");
  const sum = (a, f) => r2(a.reduce((s, x) => s + (f(x) ?? 0), 0));
  const used = [...ex, ...kp];
  const after = ex.filter((x) => x.time90.follow);
  return { n: t.length, exit: ex.length, keep: kp.length, done: dn.length,
    ruleR: sum(used, (x) => x.time90.ruleR), actualR: sum(used, (x) => x.time90.actualR),
    laterTarget: after.filter((x) => x.time90.follow.hit === "target").length, laterStop: after.filter((x) => x.time90.follow.hit === "stop").length,
    afterN: after.length, afterEndR: sum(after, (x) => x.time90.follow.endR - x.time90.priceR) };
}
export function timeRuleLines(sells, label = "") {
  const s = timeRuleSummary(sells);
  if (!s.n) return [];
  const sg = (x) => `${x >= 0 ? "+" : ""}${x}R`;
  const out = [`⏱️ 90-minute rule${label}, logged only (not used): ${s.n} trades · ${s.done} ended before 90 min · ${s.exit} would have been closed at 90 min · ${s.keep} kept (halfway, stop to entry)`];
  if (s.exit + s.keep) out.push(`  on those ${s.exit + s.keep}: with the rule ${sg(s.ruleR)} vs actual ${sg(s.actualR)} (before fees)`);
  if (s.afterN) {
    out.push(`  after a 90-min exit, in the next hour: ${s.laterTarget} reached the target, ${s.laterStop} hit the stop, the price moved ${sg(s.afterEndR)} in total`);
    if (s.afterN >= 10) out.push(s.laterTarget > s.laterStop * 1.5 ? "  → 90 minutes looks too SHORT (many exits would have reached the target later)"
      : s.laterStop > s.laterTarget * 1.5 ? "  → 90 minutes looks about right or even long (many exits would have hit the stop later)" : "  → no clear sign yet");
  }
  return out;
}
