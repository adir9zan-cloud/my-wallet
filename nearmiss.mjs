// Near misses: the ideas rejected closest to passing, and what they would have done by the close.
// For information only: nothing here changes a threshold, and learning never reads it.
// Kept in wallet.json (w.near), so the app reads it with the wallet: the latest items, plus all-time totals per check.
const r2 = (x) => Math.round(x * 100) / 100;
export const NEAR = {
  perScan: 5,       // at most this many new near misses per scan
  keep: 150,        // items kept in the file (totals keep counting after old items drop out)
  trendPct: 0.3,    // below trend by at most this much (%)
  stopAtr: 0.75,    // standard plan when there is no plan from the agents: stop 0.75 ATR below the price,
  rr: 2,            //   target 2R above it
};
export const STAGES = { screen: "Screen score", trend: "Trend filter", agents: "Agents agreeing", judge: "Judge confidence", gate: "Gate rule" };

// side "short": mirrored (stop 0.75 ATR above the price, target 2R below)
export const standardPlan = (price, atr, side = "long") => (price > 0 && atr > 0 ? (side === "short"
  ? { entry: r2(price), stop: r2(price + NEAR.stopAtr * atr), target: r2(price - NEAR.stopAtr * NEAR.rr * atr), from: "standard", side: "short" }
  : { entry: r2(price), stop: r2(price - NEAR.stopAtr * atr), target: r2(price + NEAR.stopAtr * NEAR.rr * atr), from: "standard" }) : null);
const isShort = (p) => p?.side === "short";
const validPlan = (p) => p && [p.entry, p.stop, p.target].every(Number.isFinite) && (isShort(p) ? p.stop > p.entry && p.entry > p.target : p.stop < p.entry && p.entry < p.target);

const store = (w) => (w.near ||= { items: [], totals: {} });
// Adds one near miss; the first one per symbol per day counts (later scans would only repeat it). Returns true if added.
export function addNearMiss(w, x, counter) {
  const n = store(w);
  if (counter && counter.n >= NEAR.perScan) return false;
  if (!validPlan(x.plan) || n.items.some((i) => i.date === x.date && i.symbol === x.symbol)) return false;
  n.items.push({ date: x.date, ts: x.ts, symbol: x.symbol, src: x.src || "morning", stage: x.stage, check: x.check,
    entry: x.plan.entry, stop: x.plan.stop, target: x.plan.target, plan: x.plan.from, status: "open", side: isShort(x.plan) ? "short" : "long" });
  if (n.items.length > NEAR.keep) n.items.splice(0, n.items.length - NEAR.keep);
  if (counter) counter.n++;
  return true;
}

// At the close: walks the 5-minute bars after each near miss of today. The stop is checked before the target
// in the same bar (the cautious choice, as for real trades). Not hit by the close = the result at the last price.
export function gradeNearMisses(w, date, barsBy) {
  const n = store(w), done = [];
  for (const i of n.items) {
    if (i.status !== "open") continue;
    if (i.date !== date) { i.status = "expired"; continue; } // a close run that failed: that day's bars are gone
    if (!barsBy[i.symbol]) { i.status = "nodata"; continue; } // its bars could not be loaded: not counted
    const bars = barsBy[i.symbol].filter((b) => b.t > i.ts);
    const k = isShort(i) ? -1 : 1, risk = k * (i.entry - i.stop);
    let res = bars.length ? null : { result: "flat", r: 0, at: i.ts };
    for (const b of bars) {
      if (k > 0 ? b.l <= i.stop : b.h >= i.stop) { res = { result: "stop", r: -1, at: b.t }; break; }
      if (k > 0 ? b.h >= i.target : b.l <= i.target) { res = { result: "target", r: r2((k * (i.target - i.entry)) / risk), at: b.t }; break; }
    }
    if (!res) { const last = bars.at(-1); res = { result: "flat", r: r2((k * (last.c - i.entry)) / risk), at: last.t }; }
    Object.assign(i, { status: "done", ...res });
    const t = (n.totals[i.stage] ||= { n: 0, won: 0, lost: 0, sumR: 0 });
    t.n++; if (i.r > 0) t.won++; else if (i.r < 0) t.lost++; t.sumR = r2(t.sumR + i.r);
    done.push(i);
  }
  return done;
}

// Text lines: today's results and the running summary.
export function nearLines(w, date) {
  const n = w.near;
  if (!n) return [];
  const today = n.items.filter((i) => i.date === date && i.status === "done");
  const out = [];
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  if (today.length) {
    const won = today.filter((i) => i.r > 0).length, lost = today.filter((i) => i.r < 0).length;
    out.push(`🎯 Near misses today: ${today.length} · would have won ${won}, lost ${lost} · average ${signedR(avg(today.map((i) => i.r)))}`);
    out.push(...today.slice(0, 8).map((i) => `- ${isShort(i) ? "🔻" : ""}${i.symbol}${i.src === "global" ? "🌐" : i.src === "hot" ? "🔥" : ""}: ${i.check} → ${i.result === "target" ? "hit target" : i.result === "stop" ? "hit stop" : "neither"} ${signedR(i.r)}`));
    if (today.length > 8) out.push(`- +${today.length - 8} more in the app (Trades tab)`);
  }
  const all = Object.values(n.totals).reduce((a, t) => ({ n: a.n + t.n, won: a.won + t.won, lost: a.lost + t.lost, sumR: a.sumR + t.sumR }), { n: 0, won: 0, lost: 0, sumR: 0 });
  if (all.n) out.push(`All near misses so far: ${all.n} · would have won ${pct(all.won, all.n)}% / lost ${pct(all.lost, all.n)}% · average ${signedR(all.sumR / all.n)} (information only, thresholds unchanged)`);
  return out;
}
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const signedR = (x) => `${x >= 0 ? "+" : ""}${r2(x)}R`;
