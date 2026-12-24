// Position size (owner, 24 Dec 2026). Runs after the judge approved a trade and the gate accepted it.
// 1. The sizing agent (sonnet) estimates the chance that the trade reaches its target before its stop.
// 2. After 20 closed trades that estimate is blended with the real win rate (more real weight as trades add up).
// 3. Code works out the edge per $1 risked, after fees and slippage: p × (reward ÷ risk) − (1 − p).
// 4. The edge picks the size: ≤ 0 skip · up to 0.2 → 10-20% · 0.2-0.5 → 20-35% · above 0.5 → 35-50% of the account.
//    Never above 50%, never above the free cash (sizeFor), never above 30% until 20 closed trades.
// The 10% risk setting stays a ceiling: a stop-out never loses more than 10% of the account (sizeFor).
import { RULES } from "./rules.mjs";
import { parseJson } from "./agents.mjs";
import { AiLimitError } from "./ai.mjs";

const r2 = (x) => Math.round(x * 100) / 100, r3 = (x) => Math.round(x * 1000) / 1000;
const S = () => ({ earlyCapPct: 30, earlyTrades: 20, blendAfter: 20, failPct: 10, ...(RULES.sizing || {}) });
const isShort = (x) => String(x?.side ?? "").toLowerCase() === "short";

export const closedTrades = (w) => (w?.log || []).filter((x) => x.type === "sell");
// the highest size allowed now: 50%, or 30% until 20 closed trades
export function capPct(w) {
  const s = S(), n = closedTrades(w).length;
  return Math.min(RULES.maxPositionPct ?? 50, n < s.earlyTrades ? s.earlyCapPct : Infinity);
}

// Reward and risk per share after costs: the fee on both sides (per share) and the slippage on the entry.
// cost is added to the risk and taken from the reward, so the edge is "after fees".
export function netRR(o) {
  const short = isShort(o), entry = o.entry;
  const reward = short ? entry - o.target : o.target - entry, risk = short ? o.stop - entry : entry - o.stop;
  const cost = 2 * (RULES.feePerShare ?? 0.01) + entry * (RULES.slippagePct ?? 0) / 100;
  if (!(reward > 0 && risk > 0)) return null;
  return { reward, risk, cost: r3(cost), rr: r2((reward - cost) / (risk + cost)) };
}
// edge per $1 risked
export const edgeOf = (p, rr) => r3(p * rr - (1 - p));

// edge → % of the account (straight line inside each band)
export function pctForEdge(ev) {
  if (!(ev > 0)) return 0;
  if (ev <= 0.2) return r2(10 + (ev / 0.2) * 10);
  if (ev <= 0.5) return r2(20 + ((ev - 0.2) / 0.3) * 15);
  return r2(35 + Math.min(1, (ev - 0.5) / 0.5) * 15);
}

// The real win rate (after fees) and how much it counts: nothing before 20 closed trades, then n ÷ (n + 20)
// (half at 20 trades, about 70% at 50, 83% at 100).
export function blendInfo(w) {
  const t = closedTrades(w), n = t.length, s = S();
  if (n < s.blendAfter) return { n, real: null, weight: 0 };
  return { n, real: r3(t.filter((x) => x.pnl > 0).length / n), weight: r3(n / (n + s.blendAfter)) };
}
export function blendP(pAi, w) {
  const b = blendInfo(w);
  if (!Number.isFinite(pAi)) return { p: null, ...b };
  return { p: b.real == null ? pAi : r3(b.weight * b.real + (1 - b.weight) * pAi), ...b };
}

// The whole decision, without the AI: pAi (0-1) or null if the agent failed.
export function decideSize(order, pAi, w) {
  const nr = netRR(order), cap = capPct(w);
  if (!nr) return { skip: true, why: "bad entry, stop or target", pAi, pct: 0, cap };
  if (!Number.isFinite(pAi)) { // the agent failed: the smallest size, never a skip of a trade the judge approved
    const pct = Math.min(S().failPct, cap);
    return { skip: false, failed: true, pAi: null, p: null, rr: nr.rr, ev: null, pct, cap, why: `sizing agent gave no answer, smallest size ${pct}%` };
  }
  const b = blendP(pAi, w), ev = edgeOf(b.p, nr.rr), want = pctForEdge(ev);
  if (!(ev > 0)) return { skip: true, pAi, p: b.p, real: b.real, weight: b.weight, rr: nr.rr, ev, pct: 0, cap, why: `no edge: ${Math.round(b.p * 100)}% × ${nr.rr}R − ${Math.round((1 - b.p) * 100)}% = ${ev}` };
  const pct = Math.min(want, cap);
  return { skip: false, pAi, p: b.p, real: b.real, weight: b.weight, rr: nr.rr, ev, want, pct, cap,
    why: `win chance ${Math.round(b.p * 100)}%${b.real != null ? ` (AI ${Math.round(pAi * 100)}% blended with real ${Math.round(b.real * 100)}%)` : ""} · ${nr.rr}R after fees · edge ${ev} → ${want}%${pct < want ? `, capped at ${pct}%` : ""}` };
}

// What the agent sees: the trade, the votes, the news, volatility, open positions and past results.
export function pastResults(w) {
  const t = closedTrades(w);
  if (!t.length) return "No closed trades yet.";
  const wins = t.filter((x) => x.pnl > 0).length, rs = t.filter((x) => Number.isFinite(x.r));
  const side = (k) => { const g = t.filter((x) => (isShort(x) ? "short" : "long") === k); return g.length ? `${k}s ${g.length} (${g.filter((x) => x.pnl > 0).length} won)` : null; };
  const cal = t.filter((x) => Number.isFinite(x.prob?.p)).slice(-10).map((x) => `${x.symbol} said ${Math.round(x.prob.p * 100)}% → ${x.pnl > 0 ? "won" : "lost"}`);
  return `${t.length} closed trades, ${wins} won (${Math.round((wins / t.length) * 100)}%), average ${rs.length ? r2(rs.reduce((a, x) => a + x.r, 0) / rs.length) : "?"}R; ${[side("long"), side("short")].filter(Boolean).join(", ")}` +
    (cal.length ? `\nYour last estimates: ${cal.join("; ")}` : "");
}
export function sizingPrompt(stock, decision, detail, w) {
  const short = isShort(stock);
  const votes = Object.entries(detail?.answers || {}).map(([a, x]) => x?.failed || !x ? `${a}: no answer` : `${a}: ${x.action ?? "?"} ${x.confidence ?? "?"}/10 (${String(x.why ?? "").slice(0, 120)})`);
  const open = Object.entries(w.positions || {}).map(([s, p]) => `${s} ${isShort(p) ? "short" : "long"} ${p.sector ?? ""} ${p.last && p.entry ? `${r2(((p.last / p.entry) - 1) * 100 * (isShort(p) ? -1 : 1))}%` : ""}`);
  const nr = netRR(decision);
  return `You estimate the probability that one approved day trade wins. Output only JSON.
Trade: ${short ? "SHORT" : "LONG"} ${stock.symbol} (${stock.sector ?? "?"}) at ${decision.entry}, stop ${decision.stop}, target ${decision.target} (reward/risk ${nr ? r2(nr.reward / nr.risk) : "?"}). It is closed at the latest at 15:50 New York time today.
Judge: confidence ${decision.confidence}/10. ${String(decision.reason ?? "").slice(0, 300)}
Agents: ${votes.join(" · ") || "-"}
The bear case: ${String(detail?.bear ?? "-").slice(0, 300)}
Volatility: ATR ${stock.atr ?? "?"} (${stock.atr && stock.price ? r2((stock.atr / stock.price) * 100) : "?"}% of the price) · today ${stock.movePct ?? "?"}% from the open · relative volume ${stock.relVol ?? "?"}
News: ${(stock.news || []).slice(0, 4).map((n) => (typeof n === "string" ? n : n?.title)).filter(Boolean).join(" | ") || "none"}
Open positions: ${open.join(", ") || "none"}
Past results of this wallet: ${pastResults(w)}
"Win" = the target is reached before the stop. A trade that ends at the close counts as a win only if it closed in profit.
Be calibrated, not hopeful: most day trades with a far target do not reach it. Many approved trades should be between 0.30 and 0.55.
Answer: {"p": 0.05-0.95, "why": "one sentence"}`;
}

// Calls the agent; returns decideSize's result plus the agent's reason. A usage-limit error goes up to the scan.
// known: an estimate from the last 30 minutes for the same verdict (reused like the verdict itself, no new AI call)
export async function runSizing(stock, decision0, detail, w, ask, known = null) {
  const decision = { ...decision0, side: isShort(stock) ? "short" : "long" }; // the judge's levels, on the stock's side
  let pAi = null, why = "";
  if (known && (Number.isFinite(known.pAi) || known.failed)) return { ...decideSize(decision, Number.isFinite(known.pAi) ? known.pAi : null, w), agentWhy: known.why ?? "", reused: true };
  try {
    const o = parseJson(await ask(sizingPrompt(stock, decision, detail, w), "sonnet"));
    const p = Number(o?.p);
    if (Number.isFinite(p) && p >= 0.01 && p <= 0.99) { pAi = r3(Math.min(0.95, Math.max(0.05, p))); why = String(o.why ?? "").slice(0, 200); }
  } catch (e) { if (e instanceof AiLimitError) throw e; }
  return { ...decideSize(decision, pAi, w), agentWhy: why };
}

// ---------- the check: were the estimates right? ----------
// Real closed trades with an estimate, grouped by the estimate. "won" = closed with a profit after fees.
export function calibration(w, since = "0000-00-00") {
  const t = closedTrades(w).filter((x) => x.date >= since && x.prob && Number.isFinite(x.prob.p ?? x.prob.pAi));
  const bins = [[0, 0.4], [0.4, 0.5], [0.5, 0.6], [0.6, 0.7], [0.7, 1.01]];
  return { n: t.length, rows: bins.map(([a, b]) => {
    const g = t.filter((x) => { const p = x.prob.p ?? x.prob.pAi; return p >= a && p < b; });
    if (!g.length) return null;
    const said = r2(g.reduce((s, x) => s + (x.prob.p ?? x.prob.pAi), 0) / g.length), won = r2(g.filter((x) => x.pnl > 0).length / g.length);
    return { from: a, to: Math.min(b, 1), n: g.length, said, won };
  }).filter(Boolean) };
}
export function calibrationLines(w, since) {
  const c = calibration(w, since);
  if (!c.n) return ["🎲 Win-chance estimates: no closed trade with an estimate yet."];
  return [`🎲 Win-chance estimates vs real results (${c.n} trades${c.n < 20 ? ", too few to judge" : ""}):`,
    ...c.rows.map((r) => `  said ${Math.round(r.from * 100)}-${Math.round(r.to * 100)}% (avg ${Math.round(r.said * 100)}%): ${r.n} trades, won ${Math.round(r.won * 100)}%`)];
}
