// Owner's plan of 24 Dec 2026: sizing agent, lowered judge bar (switch), deposit, 100 stocks, 90-minute log, new settings.
import test from "node:test";
import assert from "node:assert";
import { RULES } from "./rules.mjs";
import { toMin } from "./schedule.mjs";
import { freshState } from "./state.mjs";
import { makeAsk, AiLimitError } from "./ai.mjs";
import { clean, applyInputs, header, OPTIONS } from "./settings.mjs";
import { fresh, tryOrder, sizeFor, fillPending, sellAtClose, needConf, tradeLimit, applyDeposits, propose } from "./wallet.mjs";
import { runScan, proposalText } from "./day.mjs";
import { defaultLearning } from "./learn.mjs";
import { calibrationLines, pctForEdge, netRR, edgeOf, decideSize, capPct, blendInfo, runSizing, calibration, sizingPrompt, baseRates, readQ } from "./sizing.mjs";
import { timeRule, timeRuleForTrades, timeRuleSummary, timeRuleLines } from "./timerule.mjs";
import { blockReason, weeklyExtras, group } from "./report.mjs";

Object.assign(RULES, {
  groups: [], earnings: {}, startingCash: 100000, maxPositionPct: 50, sizing: { earlyCapPct: 30, earlyTrades: 20, blendAfter: 20, failPct: 10 },
  maxOpen: 6, screenMin: 5, screenTop: 2, trendChecks: 4, minAgree: 2, deposits: [],
  minConfidence: 7, minRR: 2, feePerShare: 0.01, feeMin: 2.5, slippagePct: 0.05, maxChasePct: 0.5, flatAtClose: true, riskPct: 10,
  maxTradesPerDay: 0, dailyLossPct: 50, shorts: { maxOpen: 3, ssrPct: 10 }, shortsOn: true, confidenceRelief: false,
  marketException: { on: true, minVsSpyPct: 3, minConfidence: 8 },
  liquidity: { minAvgVolume: 1500000, minPrice: 10 }, midday: { screenMin: 7, minConfidence: 8 },
});
const D = "2026-12-04";
const at = (hm) => ({ date: D, hm, min: toMin(hm), weekday: "Fri" });
const buy = { action: "BUY", confidence: 7, entry: 100, stop: 98, target: 104, independent: 2, reason: "x", agents: ["momentum"] };
const stk = (o = {}) => ({ symbol: "AAA", price: 100, prevClose: 99, atr: 2, sector: "Tech", ...o });
const withTrades = (w, n, wins) => { for (let i = 0; i < n; i++) w.log.push({ type: "sell", date: "2026-12-01", symbol: "Z", pnl: i < wins ? 10 : -10, r: i < wins ? 1 : -1, rNet: i < wins ? 0.9 : -1.1 }); return w; };

// ---------- the formula and the bands ----------
test("sizing: edge bands → size (straight line inside each band, 50% at most)", () => {
  assert.deepEqual([0, -0.1, 0.1, 0.2, 0.35, 0.5, 0.75, 1, 2].map(pctForEdge), [0, 0, 15, 20, 27.5, 35, 42.5, 50, 50]);
});
test("sizing: costs per share = fee both sides + slippage both sides; win, loss and costs in R", () => {
  const n = netRR({ entry: 100, stop: 98, target: 104 }); // cost 0.02 + 2 × 0.05 = 0.12 per share
  assert.equal(n.cost, 0.12); assert.equal(n.costR, 0.06); assert.equal(n.winR, 1.94); assert.equal(n.lossR, 1.06); assert.equal(n.rr, 2);
  assert.deepEqual(netRR({ entry: 100, stop: 102, target: 96, side: "short" }), n, "mirrored for a short");
  assert.equal(netRR({ entry: 100, stop: 101, target: 104 }), null, "a long with the stop above is invalid");
});
test("edge with three outcomes: target × win R + neither × (its average R − costs) − stop × loss R", () => {
  const n = netRR({ entry: 100, stop: 98, target: 104 });
  // the owner's case: 25 of 30 ended with neither
  assert.equal(edgeOf({ t: 0.1, s: 0.15 }, n, 0), Math.round((0.1 * 1.94 + 0.75 * -0.06 - 0.15 * 1.06) * 1000) / 1000);
  assert.equal(edgeOf({ t: 0.1, s: 0.15 }, n, 0.1), Math.round((0.1 * 1.94 + 0.75 * 0.04 - 0.15 * 1.06) * 1000) / 1000, "a positive average for 'neither' helps");
  assert.ok(edgeOf({ t: 0.4, s: 0.6 }, n) < edgeOf({ t: 0.4, s: 0.2 }, n), "the same target chance with fewer stops is better");
});
test("sizing: no edge → skip; capped at 30% before 20 closed trades, 50% after; a failed agent → 10%", () => {
  const w = fresh();
  assert.equal(decideSize(buy, { t: 0.1, s: 0.4 }, w).skip, true);
  const d = decideSize(buy, { t: 0.55, s: 0.15 }, w); // edge 1.067 - 0.018 - 0.159 = 0.89 → 46.7%
  assert.equal(d.skip, false); assert.ok(d.want > 45 && d.want < 48, String(d.want)); assert.equal(d.pct, 30); assert.equal(capPct(w), 30);
  withTrades(w, 20, 12);
  assert.equal(capPct(w), 50);
  const f = decideSize(buy, null, w); assert.equal(f.failed, true); assert.equal(f.pct, 10); assert.equal(f.skip, false);
});
test("sizing: a lowered-bar trade is at most 10%, even after 20 lowered-bar trades (until the owner reviews)", () => {
  const w = withTrades(fresh(), 20, 12);
  assert.equal(decideSize({ ...buy, lowBar: true }, { t: 0.55, s: 0.15 }, w).pct, 10);
  for (let i = 0; i < 20; i++) w.log.push({ type: "sell", date: D, pnl: 1, lowBar: true, exit: "close" });
  assert.equal(decideSize({ ...buy, lowBar: true }, { t: 0.55, s: 0.15 }, w).pct, 10);
  assert.equal(decideSize(buy, { t: 0.55, s: 0.15 }, w).pct > 10, true, "other trades are not affected");
});
test("sizing: the AI's chances are blended with the real target / stop rates from 20 closed trades (half and half at 20)", () => {
  const w = fresh();
  for (let i = 0; i < 19; i++) w.log.push({ type: "sell", date: D, pnl: 1, exit: i < 2 ? "target" : i < 6 ? "stop" : "close", r: 0 });
  assert.equal(blendInfo(w).weight, 0); assert.deepEqual(decideSize(buy, { t: 0.5, s: 0.2 }, w).q, { t: 0.5, s: 0.2 });
  w.log.push({ type: "sell", date: D, pnl: 1, exit: "close", r: 0 }); // 20 trades: target 10%, stop 20%
  const b = blendInfo(w); assert.equal(b.weight, 0.5); assert.deepEqual(b.real, { t: 0.1, s: 0.2 });
  assert.deepEqual(decideSize(buy, { t: 0.5, s: 0.2 }, w).q, { t: 0.3, s: 0.2 });
});
test("base rates and the 'neither' average come from past setups (judge's ideas once there are 20, else all)", () => {
  const e = (i, judge, result, r) => ({ date: D, symbol: "S" + i, judgeAction: judge ? "BUY" : "PASS", shadow: { result, r } });
  const j = { entries: [] };
  for (let i = 0; i < 30; i++) j.entries.push(e(i, false, i < 3 ? "target" : i < 9 ? "stop" : "flat", i < 3 ? 2 : i < 9 ? -1 : 0.1));
  let b = baseRates(j, fresh());
  assert.equal(b.n, 30); assert.equal(b.from, "all setups"); assert.deepEqual([b.t, b.s, b.neither], [0.1, 0.2, 0.7]); assert.equal(b.flatR, 0.1);
  j.entries.push(e(0, false, "flat", 5)); // the same stock and day again: counted once
  assert.equal(baseRates(j, fresh()).n, 30);
  for (let i = 0; i < 20; i++) j.entries.push(e(100 + i, true, "flat", -0.2));
  b = baseRates(j, fresh()); assert.equal(b.from, "judge"); assert.equal(b.flatR, -0.2); assert.equal(b.neither, 1);
  const few = { entries: j.entries.slice(0, 10) }; assert.equal(baseRates(few, fresh()).flatR, 0, "under 20 'neither' results: 0");
});
test("sizing: the size decides the shares; never above the cash; the 10% risk setting stays a ceiling", () => {
  const w = fresh(); w.cash = 100000;
  assert.equal(sizeFor(w, 100, 98, 30), 300);   // 30% of 100,000 at $100
  assert.equal(sizeFor(w, 100, 98, 80), 500);   // never above 50%
  RULES.riskPct = 0.25; assert.equal(sizeFor(w, 100, 98, 30), 125, "a small risk setting binds first"); RULES.riskPct = 10;
  w.cash = 5000; assert.ok(sizeFor(w, 100, 98, 30) * 100 <= 5000, "never above the free cash");
  assert.equal(sizeFor(fresh(), 100, 98), Math.floor((100000 * 0.3) / 100), "no size given: the highest allowed now (30%)");
});
test("sizing agent: three chances parsed (scaled down if over 1), failure → smallest size, a limit error stops the scan, reuse makes no call", async () => {
  const w = fresh(); let calls = 0;
  const r = await runSizing(stk(), buy, null, w, async (p, m) => { calls++; assert.equal(m, "sonnet"); assert.match(p, /Three outcomes/); assert.match(p, /closed at 12:50/); return '{"target":0.8,"stop":0.4,"why":"strong"}'; }, null, { closeAt: "12:50" });
  assert.deepEqual(r.qAi, { t: 0.667, s: 0.333 }); assert.equal(r.agentWhy, "strong");
  assert.equal(readQ({ target: 1.2, stop: 0 }), null); assert.deepEqual(readQ({ target: 0.99, stop: 0 }), { t: 0.95, s: 0 });
  const f = await runSizing(stk(), buy, null, w, async () => "nonsense"); assert.equal(f.failed, true); assert.equal(f.pct, 10);
  await assert.rejects(runSizing(stk(), buy, null, w, async () => { throw new AiLimitError("limit"); }), AiLimitError);
  const again = await runSizing(stk(), buy, null, w, async () => { calls++; return "{}"; }, { q: { t: 0.5, s: 0.2 } });
  assert.equal(again.reused, true); assert.equal(calls, 1);
  const s = await runSizing(stk({ side: "short" }), { ...buy, action: "SHORT", stop: 102, target: 96 }, null, w, async () => '{"target":0.5,"stop":0.2}');
  assert.equal(s.skip, false, "a short is measured on its own side");
  const pr = sizingPrompt(stk(), buy, { answers: { momentum: { action: "LONG", confidence: 8, why: "up" } } }, w, { base: { n: 40, from: "judge", t: 0.1, s: 0.2, neither: 0.7 } });
  assert.match(pr, /momentum: LONG 8\/10/); assert.match(pr, /target first 10%, stop first 20%, neither by the close 70%/);
});

// ---------- the judge bar ----------
test("judge bar: 7 / 8 (midday, against) now; with the switch on 6 / 7 and such trades are marked lowBar", () => {
  assert.equal(needConf(false), 7); assert.equal(needConf(true), 8);
  let w = fresh();
  assert.match(tryOrder(w, stk(), { ...buy, confidence: 6 }, D), /blocked, confidence 6/);
  RULES.confidenceRelief = true;
  assert.equal(needConf(false), 6); assert.equal(needConf(true), 7);
  assert.match(tryOrder(w, stk(), { ...buy, confidence: 6 }, D), /ORDER/); assert.equal(w.pending.AAA.lowBar, true);
  w = fresh(); tryOrder(w, stk(), { ...buy, confidence: 7 }, D); assert.equal(w.pending.AAA.lowBar, undefined, "7 passed the old bar too");
  w = fresh(); assert.match(tryOrder(w, stk({ againstMarket: true }), { ...buy, confidence: 6 }, D), /market against, needs 7/);
  w = fresh(); tryOrder(w, stk({ againstMarket: true }), { ...buy, confidence: 7 }, D); assert.equal(w.pending.AAA.lowBar, true);
  assert.match(tryOrder(fresh(), stk(), { ...buy, confidence: 5 }, D), /blocked, confidence 5/, "5 never passes");
  RULES.confidenceRelief = false;
});
test("the mark and the size travel from the order to the position and the closed trade (R after fees too)", () => {
  const w = fresh(); RULES.confidenceRelief = true;
  tryOrder(w, stk(), { ...buy, confidence: 6 }, D);
  Object.assign(w.pending.AAA, { sizePct: 20, prob: { t: 0.4, s: 0.2, ev: 0.2, pct: 20 } });
  fillPending(w, "AAA", 100, D, 100);
  const p = w.positions.AAA; assert.equal(p.sizePct, 20); assert.equal(p.lowBar, true); assert.equal(p.prob.t, 0.4);
  assert.equal(p.qty, Math.floor(20000 / 100.05));
  sellAtClose(w, "AAA", 102, D, 200);
  const s = w.log.at(-1); assert.equal(s.lowBar, true); assert.equal(s.prob.t, 0.4); assert.equal(s.sizePct, 20); assert.equal(s.confidence, 6);
  assert.equal(s.rNet, Math.round((s.pnl / ((s.entry - s.initStop) * s.qty)) * 100) / 100);
  RULES.confidenceRelief = false;
});

// ---------- settings ----------
test("settings: risk 10%, daily loss 50% and trades 'no limit' (0) are allowed; the header shows ∞", () => {
  assert.ok(OPTIONS.risk.includes(10) && OPTIONS.loss.includes(50) && OPTIONS.trades.includes(0));
  const s = applyInputs(clean({}), { risk: "10", loss: "50", trades: "0" });
  assert.deepEqual([s.risk, s.loss, s.trades], [10, 50, 0]);
  assert.match(header(s, 7), /trades 7\/∞/);
  assert.throws(() => applyInputs(s, { risk: "20" }), /not one of/);
  assert.equal(tradeLimit(0), Infinity); assert.equal(tradeLimit(5), 5);
  const w = fresh(); RULES.maxTradesPerDay = 0;
  for (const sym of ["A1", "A2", "A3", "A4", "A5", "A6"]) { w.log.push({ type: "buy", date: D, symbol: sym }); }
  assert.match(tryOrder(w, stk(), buy, D), /ORDER/, "no daily trade limit");
});

// ---------- the deposit ----------
test("deposit: applied once, cash +90,000, older equity rows move up (original kept), day start too", () => {
  const w = fresh(); w.cash = 10002.85; w.equityLog = [{ date: "2026-12-01", equity: 10000, spy: 1 }, { date: "2026-12-02", equity: 10011.95, spy: 1 }];
  const st = { dayStartEquity: 10002.85, mark: { equity: 10002.85 } };
  const list = [{ id: "d1", amount: 90000, note: "test" }];
  const l = applyDeposits(w, D, st, list);
  assert.equal(l.length, 1); assert.equal(w.cash, 100002.85);
  assert.deepEqual(w.equityLog.map((r) => [r.equity, r.before]), [[100000, 10000], [100011.95, 10011.95]]);
  assert.equal(st.dayStartEquity, 100002.85); assert.equal(st.mark.equity, 100002.85);
  assert.deepEqual(applyDeposits(w, D, st, list), [], "never twice"); assert.equal(w.cash, 100002.85);
  assert.equal(w.deposits[0].id, "d1");
});
test("deposit: the real rules list holds exactly one deposit of 90,000 and the start is 100,000", async () => {
  const { RULES: R0 } = await import(`./rules.mjs?fresh=${Date.now()}`);
  assert.equal(R0.startingCash, 100000); assert.equal(R0.deposits.length, 1); assert.equal(R0.deposits[0].amount, 90000);
  assert.equal(R0.screenTop, 3); assert.equal(R0.pick.size, 100); assert.equal(R0.timeRule.live, false); assert.equal(R0.confidenceRelief, true, "owner, 24 Dec: on (paper only)"); assert.equal(R0.sizing.lowBarCapPct, 10);
});

// ---------- the 90-minute rule (logged only) ----------
const T0 = Date.UTC(2026, 11, 22, 15, 0) / 1000; // entry at 10:00 New York
const bars = (rows) => rows.map(([m, o, h, l, c]) => ({ t: T0 + m * 60, o, h, l, c }));
const trade = { entry: 100, initStop: 98, target: 104, openTs: T0 };
test("90-minute rule: no stop or target by 90 min and under halfway → closed at that price; the next hour is recorded", () => {
  const b = bars([[5, 100, 100.5, 99.5, 100.2], [85, 100.5, 101, 100.2, 100.8], [90, 100.8, 102, 100.5, 101.8], [120, 101.8, 104.2, 101.5, 104]]);
  const t = timeRule(trade, b);
  assert.equal(t.at90, "exit"); assert.equal(t.price, 100.8); assert.equal(t.progress, 0.2); assert.equal(t.ruleR, 0.4);
  assert.equal(t.follow.hit, "target"); assert.equal(t.follow.endR, 2); assert.equal(t.follow.bestR, 2.1);
});
test("90-minute rule: halfway or more → kept with the stop at the entry; later stop at entry = breakeven, or the target", () => {
  const keep = bars([[5, 100, 101, 99.8, 101], [85, 101.5, 102.3, 101.4, 102.2], [100, 102, 102.1, 99.9, 100], [150, 100, 100, 99, 99]]);
  const t = timeRule(trade, keep);
  assert.equal(t.at90, "keep"); assert.equal(t.progress, 0.55); assert.equal(t.ruleEnd, "breakeven"); assert.equal(t.ruleR, 0);
  const win = bars([[85, 101.5, 102.3, 101.4, 102.2], [100, 102, 104.5, 101.9, 104.4]]);
  const u = timeRule(trade, win); assert.equal(u.ruleEnd, "target"); assert.equal(u.ruleR, 2);
});
test("90-minute rule: a stop or target before 90 min → not used; mirrored for shorts", () => {
  assert.equal(timeRule(trade, bars([[30, 100, 100, 97.9, 98]])).at90, "done");
  const s = timeRule({ entry: 100, initStop: 102, target: 96, openTs: T0, side: "short" }, bars([[85, 99.5, 99.6, 98.9, 99]]));
  assert.equal(s.at90, "exit"); assert.equal(s.progress, 0.25); assert.equal(s.ruleR, 0.5);
});
test("90-minute rule: the close stores it on today's closed trades; the summary compares with what really happened", () => {
  const w = fresh();
  w.log.push({ type: "sell", date: D, symbol: "AAA", entry: 100, initStop: 98, target: 104, openTs: T0, r: 1.5, pnl: 30 });
  assert.equal(timeRuleForTrades(w, D, { AAA: bars([[85, 100.5, 101, 100.2, 100.8], [100, 101, 103.1, 101, 103]]) }), 1);
  const s = timeRuleSummary(w.log); assert.equal(s.exit, 1); assert.equal(s.ruleR, 0.4); assert.equal(s.actualR, 1.5);
  assert.ok(timeRuleLines(w.log).some((l) => /would have been closed at 90 min/.test(l)));
  assert.equal(timeRuleForTrades(w, D, { AAA: [] }), 0, "never twice");
});

// ---------- the reports ----------
test("calibration: estimated target / stop chances against what really happened", () => {
  const w = fresh();
  for (const [t, sp, exit, pnl] of [[0.3, 0.2, "target", 10], [0.3, 0.2, "close", -1], [0.25, 0.3, "stop", -10], [0.6, 0.1, "target", 10]]) w.log.push({ type: "sell", date: D, pnl, exit, prob: { t, s: sp } });
  const c = calibration(w); assert.equal(c.n, 4);
  assert.deepEqual(c.rows.map((r) => [r.n, r.gotT, r.gotS]), [[3, 0.33, 0.33], [1, 1, 0]]);
  assert.match(calibrationLines(w).join("\n"), /said target 20%-35%: 3 trades · target said 28%, got 33% · stop said 23%, got 33%/);
});
test("weekly extras: lowered-bar trades apart, R after fees, sizes, blocks by reason", () => {
  const w = fresh();
  w.log.push({ type: "sell", date: D, pnl: 20, rNet: 1.2, lowBar: true, sizePct: 25 }, { type: "sell", date: D, pnl: -10, rNet: -1.05, sizePct: 30 });
  const j = { entries: [{ date: D, action: "BLOCKED", gate: "AAA: blocked, confidence 6" }, { date: D, action: "BLOCKED", gate: "BBB: blocked, sizing: no edge" }, { date: D, action: "BLOCKED", gate: "CCC: blocked, sector Tech already has 1 open" }] };
  const l = weeklyExtras(w, j, "2026-12-01").join("\n");
  assert.match(l, /lowered judge bar \(max 10% size\): this week 1 trades, 100% won, \+1\.2R after fees/);
  assert.match(l, /R after fees: this week 2 trades, 50% won, \+0\.15R/);
  assert.match(l, /average 27\.5% of the account/);
  assert.match(l, /judge confidence 1 · sizing: no edge 1 · 1 per sector 1/);
  assert.equal(blockReason("X: order cancelled, not enough cash"), "cash");
  assert.equal(blockReason("X: blocked, AI limit reached before sizing"), "AI limit", "review 6: was counted as 'no edge'");
  assert.deepEqual(group([]), { n: 0, winRate: null, rNet: 0, withR: 0 });
});

// ---------- the scan ----------
const NOW = 1_796_000_000;
const Q = (symbol, price, open, prevClose, volume, avgVolume, time) => ({ symbol, price, open, prevClose, volume, avgVolume, time });
const ds = (prevClose) => ({ prevClose, prevHigh: prevClose * 1.01, prevLow: prevClose * 0.99, sma50: prevClose * 1.03, sma200: prevClose * 1.1, atr: 2, high52: prevClose * 1.2, low52: prevClose * 0.7, avgVolume20: 2e6, closes31: Array(31).fill(prevClose) });
function world({ stance = "AGAINST_LONG", trend = {}, quotes: extra = {} } = {}) {
  const quotes = {
    SPY: Q("SPY", 690, 698, 699, 3e7, 5e7, NOW - 60), QQQ: Q("QQQ", 590, 598, 599, 2e7, 4e7, NOW - 60),
    AAA: Q("AAA", 100, 102, 104, 3e6, 2e6, NOW - 60), BBB: Q("BBB", 50, 50, 50, 5e5, 2e6, NOW - 60), ...extra,
  };
  const data = {
    quotes: async () => ({ quotes, calls: 3 }),
    daily: async (sym) => ds(quotes[sym].prevClose),
    facts: async (sym) => { const q = quotes[sym], d = ds(q.prevClose);
      return { symbol: sym, price: q.price, open: q.open, prevClose: q.prevClose, atr: 2, movePct: (q.price / q.open - 1) * 100, gapPct: (q.open / q.prevClose - 1) * 100,
        relVol: q.volume / q.avgVolume, prevHigh: d.prevHigh, prevLow: d.prevLow, sma50: d.sma50, profile: { atrPct: 2 }, headlines: [], time: q.time }; },
    bars5m: async () => [],
    trend: async (sym) => trend[sym] ?? { ema20: quotes[sym].price * 1.01, vwap: quotes[sym].price * 1.015, intra: null }, // below both: short side
    lastPrice: async (sym) => ({ price: quotes[sym].price, time: NOW }),
  };
  const prompts = [];
  let sizeAnswer = '{"target":0.55,"stop":0.15,"why":"good"}';
  const base = async (p) => {
    prompts.push(p);
    if (p.includes("market-context")) return JSON.stringify({ stance, reason: "x" });
    if (p.includes("You are the judge")) return JSON.stringify(p.includes("SHORT trade") ? { action: "SHORT", confidence: 8, entry: 100, stop: 101.5, target: 97, independent: 2, reason: "חלש" } : { action: "BUY", confidence: 8, entry: 100, stop: 98.5, target: 103.5, independent: 2, reason: "x" });
    if (p.includes("You are the critic") || p.includes("You are the bear")) return "against";
    if (p.includes('"symbol":"AAA"') && (p.includes("momentum and trend") || p.includes("unusual volume")))
      return JSON.stringify(p.includes('"side":"SHORT"') ? { action: "SHORT", confidence: 8, evidence: ["e"], entry: 100, stop: 101.5, target: 97 } : { action: "LONG", confidence: 8, evidence: ["e"], entry: 100, stop: 98.5, target: 103.5 });
    if (p.includes("how one approved day trade will end")) return sizeAnswer;
    return '{"action":"NONE","confidence":0}';
  };
  return { quotes, data, base, prompts, setSize: (x) => { sizeAnswer = x; } };
}
function ctxFor(wd, { auto = true, shorts = true, hm = "10:02", universe = ["AAA", "BBB"] } = {}) {
  const state = freshState(D);
  const { ask, ctl } = makeAsk(state, wd.base);
  return { w: fresh(), state, settings: { auto, risk: 0.5, loss: 2, trades: 5, shorts }, now: at(hm), half: false, date: D, nowSec: NOW, ask, ctl,
    data: wd.data, universe: universe.map((symbol) => ({ symbol })), sectors: { AAA: "Tech", BBB: "Energy" }, cache: { date: D, stats: {} },
    methods: ["momentum", "levels", "news", "strength", "breakout", "volume"], today: { symbols: ["SPY", "AAA", "BBB"], source: "sp500" }, expiries: {}, journal: { entries: [] }, learning: defaultLearning() };
}

function ctx24(wd, { auto = true } = {}) {
  const state = freshState(D);
  const { ask, ctl } = makeAsk(state, wd.base);
  const w = fresh();
  return { w, state, settings: { auto, risk: 10, loss: 50, trades: 0, shorts: true }, now: at("10:02"), half: false, date: D, nowSec: NOW, ask, ctl,
    data: wd.data, universe: [{ symbol: "AAA" }, { symbol: "BBB" }], sectors: { AAA: "Tech", BBB: "Energy" }, cache: { date: D, stats: {} },
    methods: ["momentum", "levels", "news", "strength", "breakout", "volume"], today: { symbols: ["SPY", "AAA", "BBB"], source: "sp500" }, expiries: {}, journal: { entries: [] }, learning: defaultLearning() };
}
test("scan: the judge approves → the sizing agent sizes the trade (30% now), and the journal keeps the estimate", async () => {
  const wd = world(); const ctx = ctx24(wd);
  const r = await runScan(ctx);
  const p = ctx.w.positions.AAA;
  assert.ok(p, r.lines.join("\n"));
  assert.equal(p.sizePct, 30); assert.equal(p.prob.tAi, 0.55); assert.equal(p.prob.sAi, 0.15);
  assert.ok(p.qty * p.entry <= 30000 + 1 && p.qty * p.entry > 29000, String(p.qty * p.entry));
  assert.ok(wd.prompts.some((x) => x.includes("how one approved day trade will end")));
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA" && x.action === "TRADE");
  assert.equal(e.sizing.tAi, 0.55); assert.equal(e.sizing.pct, 30);
  assert.ok(r.lines.some((l) => /size 30%/.test(l)));
});
test("scan: no edge → no trade, recorded as BLOCKED 'sizing: no edge'", async () => {
  const wd = world(); wd.setSize('{"target":0.1,"stop":0.5,"why":"weak"}'); const ctx = ctx24(wd);
  const r = await runScan(ctx);
  assert.ok(!ctx.w.positions.AAA && !ctx.w.pending.AAA, r.lines.join("\n"));
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA");
  assert.equal(e.action, "BLOCKED"); assert.match(e.gate, /sizing: no edge/); assert.equal(e.sizing.skip, true);
});
test("scan: Auto-trade OFF → the proposal shows the size and the win chance", async () => {
  const wd = world(); const ctx = ctx24(wd, { auto: false });
  const r = await runScan(ctx);
  const a = r.alerts.find((x) => x.proposal);
  assert.ok(a, r.lines.join("\n"));
  assert.match(a.text, /Size 30% of the account · target 55% \/ stop 15% \/ neither 30%/);
  assert.equal(ctx.w.proposals.AAA.sizePct, 30);
});

// ---------- the close never leaves a position open because of one data failure ----------
test("close: SPY fails twice → positions are still closed at their own prices (found by the simulator)", async () => {
  const { runClose } = await import("./day.mjs");
  const wd = world(); const ctx = ctx24(wd);
  ctx.now = at("15:50"); ctx.nowSec = NOW;
  ctx.w.positions.AAA = { side: "long", qty: 10, entry: 100, stop: 98, initStop: 98, target: 104, date: D, buyFee: 2.5, checkedTs: NOW - 3600, last: 100, lastTs: NOW - 3600, openTs: NOW - 3600, src: "morning" };
  ctx.w.cash -= 1002.5;
  let calls = 0;
  const q0 = wd.data.quotes;
  wd.data.quotes = async (syms) => { calls++; const r = await q0(syms); const quotes = { ...r.quotes }; delete quotes.SPY; return { ...r, quotes }; };
  wd.data.facts = async () => { throw new Error("HTTP 500"); }; // SPY's own download fails too
  const r = await runClose(ctx);
  assert.equal(calls, 2, "tried twice");
  assert.ok(!r.noData, r.lines.join("\n"));
  assert.ok(!ctx.w.positions.AAA, r.lines.join("\n"));
  assert.ok(r.lines.some((l) => /SPY price missing at the close/.test(l)));
});
test("close: no price at all → the position stays, and an alert says so (never silently)", async () => {
  const { runClose } = await import("./day.mjs");
  const wd = world(); const ctx = ctx24(wd);
  ctx.now = at("15:50");
  ctx.w.positions.AAA = { side: "long", qty: 10, entry: 100, stop: 98, initStop: 98, target: 104, date: D, buyFee: 2.5, checkedTs: NOW, last: 100, lastTs: NOW, openTs: NOW, src: "morning" };
  wd.data.quotes = async () => { throw new Error("down"); };
  wd.data.facts = async () => { throw new Error("down"); };
  const r = await runClose(ctx);
  assert.equal(r.noData, true); assert.ok(ctx.w.positions.AAA);
  assert.ok(r.alerts.some((a) => /positions still open: AAA/.test(a.text)), JSON.stringify(r.alerts));
});

// ---------- half days (24 Dec: the market closes at 13:00) ----------
test("half day: 24 Dec is a half day (backup list); entries stop at 12:00, management 12:30, close 12:50", async () => {
  const { sessionFromMeta, daySlots, scanRules } = await import("./schedule.mjs");
  assert.deepEqual(sessionFromMeta("2026-12-24", null), { open: true, half: true, source: "backup list" });
  const meta = { currentTradingPeriod: { regular: { start: Date.UTC(2026, 11, 24, 14, 30) / 1000, end: Date.UTC(2026, 11, 24, 18, 0) / 1000 } } };
  assert.equal(sessionFromMeta("2026-12-24", meta).half, true, "the exchange's own session times say 13:00");
  const s = daySlots(true);
  assert.equal(s.find((x) => x.mode === "close").t, "12:50"); assert.equal(s.find((x) => x.mode === "manage").t, "12:30");
  assert.ok(!s.some((x) => x.mode === "scan" && x.t > "12:00"));
  assert.equal(scanRules(at("12:00"), true).entries, true); assert.equal(scanRules(at("12:10"), true).entries, false);
});
test("half day: the 90-minute log ends at 12:50, not 15:50", () => {
  const t0 = Date.UTC(2026, 11, 24, 16, 30) / 1000; // 11:30 NY
  const b = [[85, 100.5, 101, 100.2, 100.8], [100, 100.8, 101, 100.5, 100.9]].map(([m, o, h, l, c]) => ({ t: t0 + m * 60, o, h, l, c }));
  assert.equal(timeRule({ entry: 100, initStop: 98, target: 104, openTs: t0 }, b).at90, "exit", "a normal day: checked at 13:00");
  assert.equal(timeRule({ entry: 100, initStop: 98, target: 104, openTs: t0 }, b, { endHm: "12:50" }).at90, "done", "a half day: the close at 12:50 comes first");
});

// ---------- the Claude usage limit never stops exits ----------
test("AI limit: a scan still sells at the stop (exits come before any AI call) and places nothing new", async () => {
  const wd = world(); const ctx = ctx24(wd);
  const { ask, ctl } = makeAsk(ctx.state, async () => { throw new Error("usage limit reached"); });
  Object.assign(ctx, { ask, ctl });
  ctx.w.positions.BBB = { side: "long", qty: 10, entry: 52, stop: 51, initStop: 51, target: 55, date: D, buyFee: 2.5, checkedTs: NOW - 900, last: 52, lastTs: NOW - 900, openTs: NOW - 900, src: "morning" };
  ctx.w.cash -= 522.5;
  wd.data.bars5m = async (sym) => (sym === "BBB" ? [{ t: NOW - 300, o: 51.5, h: 51.6, l: 50.8, c: 50.9 }] : []);
  const r = await runScan(ctx);
  assert.ok(!ctx.w.positions.BBB, r.lines.join("\n"));
  assert.equal(ctx.w.log.at(-1).exit, "stop");
  assert.ok(r.lines.some((l) => /AI limit reached, scan skipped/.test(l)), r.lines.join("\n"));
  assert.ok(!ctx.w.positions.AAA && !Object.keys(ctx.w.pending).length);
});
test("AI limit: the close sells everything without asking the AI", async () => {
  const { runClose } = await import("./day.mjs");
  const wd = world(); const ctx = ctx24(wd);
  let asked = 0;
  const { ask, ctl } = makeAsk(ctx.state, async () => { asked++; throw new Error("usage limit reached"); });
  Object.assign(ctx, { ask, ctl, now: at("15:50") });
  ctx.w.positions.AAA = { side: "long", qty: 10, entry: 100, stop: 98, initStop: 98, target: 104, date: D, buyFee: 2.5, checkedTs: NOW, last: 100, lastTs: NOW, openTs: NOW, src: "morning" };
  const r = await runClose(ctx);
  assert.ok(!ctx.w.positions.AAA, r.lines.join("\n")); assert.equal(asked, 0);
});
test("deposit: the real wallet file (no deposits list yet) gets the deposit once; a brand-new wallet already has it", async () => {
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const { load, startCashOf } = await import("./wallet.mjs");
  const keep = RULES.deposits; RULES.deposits = [{ id: "dep-x", amount: 90000 }];
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "w-")), "wallet.json");
  fs.writeFileSync(f, JSON.stringify({ cash: 10002.85, positions: {}, pending: {}, log: [], equityLog: [{ date: "2026-12-23", equity: 10002.85, spy: 1 }] }));
  const w = load(f);
  assert.deepEqual(w.deposits, []); assert.equal(startCashOf(w), 10000, "before the deposit: the start is still 10,000 (no fake loss)");
  assert.equal(applyDeposits(w, D).length, 1); assert.equal(w.cash, 100002.85); assert.equal(startCashOf(w), 100000, "after: 100,000 (no fake profit)");
  assert.equal(w.equityLog[0].equity, 100002.85);
  const n = fresh(); assert.equal(applyDeposits(n, D).length, 0, "a new wallet starts with 100,000 and gets no second 90,000");
  RULES.deposits = keep;
});

// ---------- review 6 ----------
test("review 6: learning judges trades at the bar really used (6 with the lowered bar) and shows it as 6", async () => {
  const { proposeChange, DEFAULT_PARAMS } = await import("./learn.mjs");
  const mk = (c, r, i) => ({ id: "e" + i, date: D, symbol: "S" + i, judgeConf: c, judgeAction: "BUY", traded: true, outcome: { r, date: D }, band: "open" });
  const entries = [...Array.from({ length: 20 }, (_, i) => mk(6, -1, i)), ...Array.from({ length: 20 }, (_, i) => mk(8, 1, 100 + i))];
  RULES.confidenceRelief = true;
  const c = proposeChange({ entries }, { ...DEFAULT_PARAMS }, D);
  assert.ok(c && c.param === "minConfidence" && c.to === 8, JSON.stringify(c));
  assert.match(c.why, /trades at confidence 6 lose/);
  RULES.confidenceRelief = false;
  const c2 = proposeChange({ entries }, { ...DEFAULT_PARAMS }, D);
  assert.ok(!c2 || !/trades at confidence 6 lose/.test(c2.why), "with the 7 bar, 6s are not 'trades at the bar'");
});
