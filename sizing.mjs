// Position size (owner, 24 Dec 2026). Runs after the judge approved a trade and the gate accepted it.
// 1. The sizing agent (sonnet) estimates three chances for the trade by the close: target first, stop first, or neither
//    (most day trades end at the close without touching either: 25 of the 30 replayed blocked trades did).
// 2. After 20 closed trades the estimates are blended with the real rates (more real weight as trades add up).
// 3. Code works out the edge per $1 risked, after fees and slippage (owner, 24 Dec: with the third outcome):
//      edge = P(target) × win R + P(neither) × average R of trades that end at the close − P(stop) × loss R
//    win R = (reward − costs) ÷ risk, loss R = (risk + costs) ÷ risk, "neither" R = the average result of past setups
//    that ended at the close, minus the costs. Costs = fee on both sides + slippage on both sides, per share.
// 4. The edge picks the size: ≤ 0 skip · up to 0.2 → 10-20% · 0.2-0.5 → 20-35% · above 0.5 → 35-50% of the account.
//    Never above 50%, never above the free cash (sizeFor), never above 30% until 20 closed trades.
//    A trade that passed only because of the lowered judge bar: at most 10% until 20 of them have closed, then the
//    owner reviews them (the cap stays until he decides).
// The 10% risk setting stays a ceiling: a stop-out never loses more than 10% of the account (sizeFor).
import { RULES } from "./rules.mjs";
import { parseJson } from "./agents.mjs";
import { AiLimitError } from "./ai.mjs";

const r2 = (x) => Math.round(x * 100) / 100, r3 = (x) => Math.round(x * 1000) / 1000;
const S = () => ({ earlyCapPct: 30, earlyTrades: 20, blendAfter: 20, failPct: 10, lowBarCapPct: 10, lowBarReview: 20, minNeither: 20, ...(RULES.sizing || {}) });
const isShort = (x) => String(x?.side ?? "").toLowerCase() === "short";

export const closedTrades = (w) => (w?.log || []).filter((x) => x.type === "sell");
export const lowBarClosed = (w) => closedTrades(w).filter((x) => x.lowBar).length;
// the highest size allowed now: 50%, or 30% until 20 closed trades; 10% for a lowered-bar trade (until reviewed)
export function capPct(w, lowBar = false) {
  const s = S(), n = closedTrades(w).length;
  const c = Math.min(RULES.maxPositionPct ?? 50, n < s.earlyTrades ? s.earlyCapPct : Infinity);
  return lowBar ? Math.min(c, s.lowBarCapPct) : c;
}

// Reward and risk per share, and the costs per share (fee on both sides + slippage on both sides), as R of the risk.
export function netRR(o) {
  const short = isShort(o), entry = o.entry;
  const reward = short ? entry - o.target : o.target - entry, risk = short ? o.stop - entry : entry - o.stop;
  if (!(reward > 0 && risk > 0)) return null;
  const cost = 2 * (RULES.feePerShare ?? 0.01) + 2 * entry * (RULES.slippagePct ?? 0) / 100;
  return { reward, risk, cost: r3(cost), costR: r3(cost / risk), winR: r2((reward - cost) / risk), lossR: r2((risk + cost) / risk), rr: r2(reward / risk) };
}
// edge per $1 risked, three outcomes. q = { t, s } (neither = 1 − t − s); flatR = the raw average R of "neither" (before costs)
export function edgeOf(q, nr, flatR = 0) {
  const n = Math.max(0, 1 - q.t - q.s);
  return r3(q.t * nr.winR + n * (flatR - nr.costR) - q.s * nr.lossR);
}

// edge → % of the account (straight line inside each band)
export function pctForEdge(ev) {
  if (!(ev > 0)) return 0;
  if (ev <= 0.2) return r2(10 + (ev / 0.2) * 10);
  if (ev <= 0.5) return r2(20 + ((ev - 0.2) / 0.3) * 15);
  return r2(35 + Math.min(1, (ev - 0.5) / 0.5) * 15);
}

// ---------- what past setups did (from the journal: shadow trades and real trades) ----------
// Each setup once per stock, day and side; the judge's BUY/SHORT ideas when there are at least 20, else every setup.
// Returns the base rates (target / stop / neither) and the raw average R of those that ended with neither.
const outcomeOf = (r) => (r === "target" ? "t" : r === "stop" ? "s" : r === "flat" || r === "close" || r === "breakeven" ? "n" : null);
export function baseRates(j, w) {
  const real = closedTrades(w), realKey = new Set(real.map((x) => `${x.date}${x.symbol}`));
  const judged = new Map(), other = new Map(); // one per stock, day and side; a real trade replaces that stock's shadow that day
  for (const e of j?.entries || []) {
    const sh = e.shadow;
    if (!sh || !Number.isFinite(sh.r) || !outcomeOf(sh.result) || realKey.has(`${e.date}${e.symbol}`)) continue;
    const k = `${e.date}${e.symbol}${isShort(e) ? "S" : "L"}`, isJ = e.judgeAction === "BUY" || e.judgeAction === "SHORT";
    const m = isJ ? judged : other;
    if (!m.has(k)) m.set(k, { o: outcomeOf(sh.result), r: sh.r });
  }
  const mine = [...judged.values(), ...real.filter((x) => Number.isFinite(x.r)).map((x) => ({ o: x.exit === "target" ? "t" : x.exit === "stop" ? "s" : "n", r: x.r }))];
  const enough = mine.length >= S().minNeither;
  const use = enough ? mine : [...mine, ...[...other.entries()].filter(([k]) => !judged.has(k)).map(([, v]) => v)];
  const n = use.length, c = (k) => use.filter((x) => x.o === k);
  const flat = c("n");
  return { n, from: enough ? "judge" : "all setups", t: n ? r3(c("t").length / n) : null, s: n ? r3(c("s").length / n) : null,
    neither: n ? r3(flat.length / n) : null, flatR: flat.length >= S().minNeither ? r2(flat.reduce((a, x) => a + x.r, 0) / flat.length) : 0, flatN: flat.length };
}

// The real rates of closed trades and how much they count: nothing before 20, then n ÷ (n + 20) (half at 20).
export function blendInfo(w) {
  const t = closedTrades(w), n = t.length, s = S();
  if (n < s.blendAfter) return { n, real: null, weight: 0 };
  const k = (f) => r3(t.filter(f).length / n);
  return { n, real: { t: k((x) => x.exit === "target"), s: k((x) => x.exit === "stop") }, weight: r3(n / (n + s.blendAfter)) };
}
export function blendQ(q, w) {
  const b = blendInfo(w);
  if (!q) return { q: null, ...b };
  if (!b.real) return { q, ...b };
  return { q: { t: r3(b.weight * b.real.t + (1 - b.weight) * q.t), s: r3(b.weight * b.real.s + (1 - b.weight) * q.s) }, ...b };
}

// The whole decision, without the AI. qAi = { t, s } or null if the agent failed. base = baseRates(...) (for flatR).
export function decideSize(order, qAi, w, base = null) {
  const nr = netRR(order), lowBar = !!order.lowBar, cap = capPct(w, lowBar), flatR = base?.flatR ?? 0;
  const lb = lowBar ? { lowBarCap: true } : {};
  if (!nr) return { skip: true, why: "bad entry, stop or target", qAi, pct: 0, cap, ...lb };
  if (!qAi) { // the agent failed: the smallest size, never a skip of a trade the judge approved
    const pct = Math.min(S().failPct, cap);
    return { skip: false, failed: true, qAi: null, q: null, rr: nr.rr, ev: null, pct, cap, ...lb, why: `sizing agent gave no answer, smallest size ${pct}%` };
  }
  const b = blendQ(qAi, w), q = b.q, ev = edgeOf(q, nr, flatR), want = pctForEdge(ev), nn = r3(Math.max(0, 1 - q.t - q.s));
  const parts = `target ${Math.round(q.t * 100)}% × ${nr.winR}R · neither ${Math.round(nn * 100)}% × ${r2(flatR - nr.costR)}R · stop ${Math.round(q.s * 100)}% × −${nr.lossR}R`;
  const base1 = { qAi, q, real: b.real, weight: b.weight, rr: nr.rr, winR: nr.winR, lossR: nr.lossR, flatR, costR: nr.costR, ev, cap, ...lb };
  if (!(ev > 0)) return { skip: true, ...base1, pct: 0, why: `no edge: ${parts} = ${ev}` };
  const pct = Math.min(want, cap);
  return { skip: false, ...base1, want, pct,
    why: `${parts} = edge ${ev}${b.real ? ` (AI blended with real rates, real weight ${Math.round(b.weight * 100)}%)` : ""} → ${want}%${pct < want ? `, capped at ${pct}%${lowBar ? " (lowered bar)" : ""}` : ""}` };
}

// What the agent sees: the trade, the votes, the news, volatility, open positions and past results.
export function pastResults(w) {
  const t = closedTrades(w);
  if (!t.length) return "No closed trades yet.";
  const k = (f) => t.filter(f).length;
  const cal = t.filter((x) => Number.isFinite(x.prob?.t)).slice(-10).map((x) => `${x.symbol} said target ${Math.round(x.prob.t * 100)}% / stop ${Math.round(x.prob.s * 100)}% → ${x.exit}`);
  return `${t.length} closed trades: target ${k((x) => x.exit === "target")}, stop ${k((x) => x.exit === "stop")}, neither (closed at the close or at breakeven) ${k((x) => x.exit !== "target" && x.exit !== "stop")}; ${k((x) => x.pnl > 0)} made money` +
    (cal.length ? `\nYour last estimates: ${cal.join("; ")}` : "");
}
export function sizingPrompt(stock, decision, detail, w, { base = null, closeAt = "15:50" } = {}) {
  const short = isShort(stock);
  const votes = Object.entries(detail?.answers || {}).map(([a, x]) => x?.failed || !x ? `${a}: no answer` : `${a}: ${x.action ?? "?"} ${x.confidence ?? "?"}/10 (${String(x.why ?? "").slice(0, 120)})`);
  const open = Object.entries(w.positions || {}).map(([s, p]) => `${s} ${isShort(p) ? "short" : "long"} ${p.sector ?? ""} ${p.last && p.entry ? `${r2(((p.last / p.entry) - 1) * 100 * (isShort(p) ? -1 : 1))}%` : ""}`);
  const nr = netRR(decision);
  return `You estimate how one approved day trade will end. Output only JSON.
Trade: ${short ? "SHORT" : "LONG"} ${stock.symbol} (${stock.sector ?? "?"}) at ${decision.entry}, stop ${decision.stop}, target ${decision.target} (reward/risk ${nr ? nr.rr : "?"}). Whatever happens, it is closed at ${closeAt} New York time today.
Judge: confidence ${decision.confidence}/10. ${String(decision.reason ?? "").slice(0, 300)}
Agents: ${votes.join(" · ") || "-"}
The bear case: ${String(detail?.bear ?? "-").slice(0, 300)}
Volatility: ATR ${stock.atr ?? "?"} (${stock.atr && stock.price ? r2((stock.atr / stock.price) * 100) : "?"}% of the price) · today ${stock.movePct ?? "?"}% from the open · relative volume ${stock.relVol ?? "?"}
News: ${(stock.news || []).slice(0, 4).map((n) => (typeof n === "string" ? n : n?.title)).filter(Boolean).join(" | ") || "none"}
Open positions: ${open.join(", ") || "none"}
Past results of this wallet: ${pastResults(w)}
${base?.n ? `Base rates of ${base.n} past setups of this system (${base.from}), computed by code: target first ${Math.round(base.t * 100)}%, stop first ${Math.round(base.s * 100)}%, neither by the close ${Math.round(base.neither * 100)}%.\n` : ""}Three outcomes, which add up to 1: "target" = the target is reached before the stop; "stop" = the stop is hit first; the rest = neither by the close.
Be calibrated, not hopeful: start from the base rates and move away from them only for a clear reason in the data above.
Answer: {"target": 0-0.95, "stop": 0-0.95, "why": "one sentence"}`;
}

// Reads the agent's answer: both chances 0-1; if they add up to more than 1 they are scaled down. Anything else: null.
export function readQ(o) {
  let t = Number(o?.target), s = Number(o?.stop);
  if (!Number.isFinite(t) || !Number.isFinite(s) || t < 0 || s < 0 || t > 1 || s > 1) return null;
  if (t + s > 1) { const k = t + s; t /= k; s /= k; }
  return { t: r3(Math.min(0.95, t)), s: r3(Math.min(0.95, s)) };
}

// Calls the agent; returns decideSize's result plus the agent's reason. A usage-limit error goes up to the scan.
// known: an estimate from the last 30 minutes for the same verdict (reused like the verdict itself, no new AI call)
export async function runSizing(stock, decision0, detail, w, ask, known = null, opts = {}) {
  const decision = { ...decision0, side: isShort(stock) ? "short" : "long" }; // the judge's levels, on the stock's side
  if (known && (known.q || known.failed)) return { ...decideSize(decision, known.q ?? null, w, opts.base), agentWhy: known.why ?? "", reused: true };
  let q = null, why = "";
  try {
    const o = parseJson(await ask(sizingPrompt(stock, decision, detail, w, opts), "sonnet"));
    q = readQ(o); if (q) why = String(o.why ?? "").slice(0, 200);
  } catch (e) { if (e instanceof AiLimitError) throw e; }
  return { ...decideSize(decision, q, w, opts.base), agentWhy: why };
}

// ---------- the check: were the estimates right? ----------
// Real closed trades with an estimate, grouped by the estimated chance of reaching the target.
export function calibration(w, since = "0000-00-00") {
  const t = closedTrades(w).filter((x) => x.date >= since && Number.isFinite(x.prob?.t));
  const bins = [[0, 0.2], [0.2, 0.35], [0.35, 0.5], [0.5, 1.01]];
  const avg = (g, f) => r2(g.reduce((s, x) => s + f(x), 0) / g.length);
  return { n: t.length, rows: bins.map(([a, b]) => {
    const g = t.filter((x) => x.prob.t >= a && x.prob.t < b);
    if (!g.length) return null;
    return { from: a, to: Math.min(b, 1), n: g.length, saidT: avg(g, (x) => x.prob.t), saidS: avg(g, (x) => x.prob.s),
      gotT: avg(g, (x) => (x.exit === "target" ? 1 : 0)), gotS: avg(g, (x) => (x.exit === "stop" ? 1 : 0)), won: avg(g, (x) => (x.pnl > 0 ? 1 : 0)) };
  }).filter(Boolean) };
}
const pc = (x) => `${Math.round(x * 100)}%`;
export function calibrationLines(w, since) {
  const c = calibration(w, since);
  if (!c.n) return ["🎲 Estimates (target / stop / neither): no closed trade with an estimate yet."];
  return [`🎲 Estimates vs real results (${c.n} trades${c.n < 20 ? ", too few to judge" : ""}):`,
    ...c.rows.map((r) => `  said target ${pc(r.from)}-${pc(r.to)}: ${r.n} trades · target said ${pc(r.saidT)}, got ${pc(r.gotT)} · stop said ${pc(r.saidS)}, got ${pc(r.gotS)} · made money ${pc(r.won)}`)];
}
