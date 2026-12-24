import test from "node:test";
import assert from "node:assert";
import { RULES } from "./rules.mjs";
import { fresh, tryOrder, fillPending, checkExit, sellAtClose, stats, fee, equity } from "./wallet.mjs";
import { ymd, atr, corr, relVolume, analyze, screen } from "./data.mjs";
import { parseJson, validVote, runPipeline } from "./agents.mjs";
import { scanDay } from "./agent.mjs";

// The tests use their own fixed rules, so changing yours never breaks them.
Object.assign(RULES, { confidenceRelief: false, // these tests check the 7 / 8 bar (the lowered bar is tested in plan24.test.mjs)
  groups: [["NVDA", "AMD"]], earnings: { NVDA: "2027-02-24" }, startingCash: 10000, riskPct: 1, maxPositionPct: 25,
  maxOpen: 3, maxTradesPerDay: 3, dailyLossPct: 3, flatAtClose: true, screenMin: 5, screenTop: 2,
  minAgree: 2, minConfidence: 7, minRR: 2, feePerShare: 0.01, feeMin: 2.5, slippagePct: 0.05, maxChasePct: 0.5,
});
const D = "2026-12-03";
const stock = (symbol = "AAA", price = 100) => ({ symbol, price, atr: 2 });
const good = { action: "BUY", confidence: 8, entry: 100, stop: 97, target: 106, independent: 2, agents: ["momentum", "volume"], reason: "x" };

// ---------- the gate ----------
test("a PASS, low confidence or a broken confidence places nothing", () => {
  const w = fresh();
  assert.match(tryOrder(w, stock(), { ...good, action: "PASS" }, D), /PASS/);
  assert.match(tryOrder(w, stock(), { ...good, confidence: 3 }, D), /blocked/);
  assert.match(tryOrder(w, stock(), { ...good, confidence: "very sure" }, D), /blocked/);
  assert.deepEqual(w.pending, {});
});
test("bad levels, low reward/risk, thin evidence and a far entry are blocked", () => {
  const w = fresh();
  assert.match(tryOrder(w, stock(), { ...good, stop: 101 }, D), /bad entry/);
  assert.match(tryOrder(w, stock(), { ...good, target: 103 }, D), /reward\/risk/);
  assert.match(tryOrder(w, stock(), { ...good, independent: 1 }, D), /independent/);
  assert.match(tryOrder(w, stock(), { ...good, entry: 102, stop: 99, target: 108 }, D), /far from/);
  assert.match(tryOrder(w, stock(), { ...good, stop: 99.9 }, D), /stop distance/);
  assert.deepEqual(w.pending, {});
});
test("a valid decision creates a waiting order, not a purchase", () => {
  const w = fresh();
  assert.match(tryOrder(w, stock(), good, D), /ORDER/);
  assert.equal(w.cash, 10000);
  assert.ok(w.pending.AAA);
  assert.match(tryOrder(w, stock(), good, D), /already/);
});
test("earnings day and the day before are blocked", () => {
  const w = fresh();
  const n = { ...stock("NVDA") };
  assert.match(tryOrder(w, n, good, "2027-02-24"), /earnings/);
  assert.match(tryOrder(w, n, good, "2027-02-23"), /earnings/);
  assert.match(tryOrder(w, n, good, "2027-02-22"), /ORDER/);
});
test("one stock per group, a limit on open positions, trades per day and daily loss", () => {
  let w = fresh();
  tryOrder(w, stock("NVDA"), good, D);
  assert.match(tryOrder(w, stock("AMD"), good, D), /same group/);
  w = fresh();
  for (const s of ["A", "B", "C"]) tryOrder(w, stock(s), good, D);
  assert.match(tryOrder(w, stock("E"), good, D), /too many|daily trade limit/);
  w = fresh();
  w.log.push({ date: D, type: "sell", symbol: "Z", pnl: -400 });
  assert.match(tryOrder(w, stock(), good, D), /daily loss/);
});

// ---------- fills, exits, costs ----------
test("the fill is sized by risk, never above the cap, and costs a fee", () => {
  const w = fresh();
  tryOrder(w, stock(), good, D);
  assert.match(fillPending(w, "AAA", 100, D, 1000), /BOUGHT/);
  const p = w.positions.AAA;
  assert.ok(p.qty * (p.entry - p.stop) <= 100 + 1e-9, "risk above 1%");
  assert.ok(p.qty * p.entry <= 2500, "position above the cap");
  assert.equal(p.buyFee, fee(p.qty, p.entry));
  assert.ok(w.cash < 10000 - p.qty * p.entry);
});
test("a waiting order is cancelled when the price ran away or fell under the stop", () => {
  let w = fresh();
  tryOrder(w, stock(), good, D);
  assert.match(fillPending(w, "AAA", 101, D, 1), /cancelled/);
  assert.deepEqual(w.positions, {});
  w = fresh();
  tryOrder(w, stock(), good, D);
  assert.match(fillPending(w, "AAA", 96, D, 1), /cancelled/);
});
function held() {
  const w = fresh();
  tryOrder(w, stock(), good, D);
  fillPending(w, "AAA", 100, D, 1000);
  return w;
}
test("the stop sells at the stop, the target sells at the target, the old bars are skipped", () => {
  let w = held();
  assert.equal(checkExit(w, "AAA", [{ t: 900, o: 90, h: 91, l: 80, c: 85 }], D), null);
  assert.equal(checkExit(w, "AAA", [{ t: 1100, o: 100, h: 101, l: 99, c: 100 }], D), null);
  assert.match(checkExit(w, "AAA", [{ t: 1200, o: 99, h: 100, l: 96, c: 97 }], D), /\(stop\)/);
  assert.ok(w.log.at(-1).pnl < 0);
  w = held();
  assert.match(checkExit(w, "AAA", [{ t: 1100, o: 101, h: 107, l: 101, c: 106 }], D), /\(target\)/);
  assert.ok(w.log.at(-1).pnl > 0);
});
test("a bar that touches both the stop and the target counts as the stop", () => {
  const w = held();
  assert.match(checkExit(w, "AAA", [{ t: 1100, o: 100, h: 107, l: 96, c: 100 }], D), /\(stop\)/);
});
test("a gap under the stop sells at the open, not at the stop", () => {
  const w = held();
  checkExit(w, "AAA", [{ t: 1100, o: 90, h: 91, l: 89, c: 90 }], D);
  assert.ok(w.log.at(-1).price < 90);
});
test("selling at the close, equity and the stats", () => {
  const w = held();
  assert.match(sellAtClose(w, "AAA", 102, D), /\(close\)/);
  assert.equal(sellAtClose(w, "AAA", 102, D), null);
  w.log.push({ date: D, type: "sell", symbol: "B", pnl: -10, fee: 5, agents: ["levels"] });
  const s = stats(w);
  assert.equal(s.trades, 2);
  assert.ok(s.byAgent.momentum && s.byAgent.levels);
  assert.equal(equity(w, {}), w.cash);
});

// ---------- the data arithmetic and the screen ----------
const day = (d, n, vol) => Array.from({ length: n }, (_, i) => ({ t: Date.parse(d + "T14:30:00Z") / 1000 + i * 300, o: 100, h: 101, l: 99, c: 100, v: vol }));
test("ymd, atr and corr", () => {
  assert.equal(ymd(Date.parse("2026-12-03T23:30:00Z") / 1000, 3600), "2026-12-04");
  assert.equal(atr([{ h: 10, l: 8, c: 9 }, { h: 11, l: 9, c: 10 }]), 2);
  assert.ok(Math.abs(corr([1, 2, 4, 7, 11], [2, 4, 8, 14, 22]) - 1) < 1e-9);
  assert.ok(corr([100, 110, 100, 110, 100], [100, 90, 100, 90, 100]) < -0.9);
});
test("relative volume compares the same number of bars", () => {
  const intra = [...day("2026-12-01", 78, 1000), ...day("2026-12-02", 78, 1000), ...day("2026-12-03", 10, 2000)];
  assert.equal(relVolume(intra, "2026-12-03", 0), 2);
  assert.equal(relVolume(day("2026-12-03", 10, 5), "2026-12-03", 0), null);
});
function market(over = {}) {
  const daily = Array.from({ length: 260 }, (_, i) => ({ t: Date.parse("2026-01-01T00:00:00Z") / 1000 + i * 86400, o: 100, h: 102, l: 98, c: 100, v: 1e6 }));
  const intra = [...day("2026-12-01", 78, 1000), ...day("2026-12-02", 78, 1000), ...day("2026-12-03", 10, 2500)];
  const s = analyze("AAA", daily, intra, 0, ["Some headline"], null, Date.parse("2026-12-03T15:00:00Z") / 1000);
  return Object.assign(s, over);
}
test("analyze builds the facts and hides the raw bars from the agents", () => {
  const s = market();
  assert.equal(s.symbol, "AAA");
  assert.equal(s.relVol, 2.5);
  assert.ok(!JSON.stringify(s).includes('"bars"'));
  assert.ok(s.bars.length === 10 && s.closes.length > 200);
  assert.throws(() => analyze("X", [], [], 0, [], null), /not enough history/);
});
test("the screen scores a busy stock high and a quiet one low", () => {
  const busy = screen(market({ relVol: 2.4, gapPct: 2.5, movePct: 1.5, price: 101, prevHigh: 101, atr: 2, profile: { atrPct: 2 } }));
  const quiet = screen(market({ relVol: 0.8, gapPct: 0.1, movePct: 0.05, price: 150, prevHigh: 101, prevLow: 98, sma50: 100, atr: 2, profile: { atrPct: 2 } }));
  assert.ok(busy.score >= 8, `busy ${busy.score}`);
  assert.ok(quiet.score <= 1, `quiet ${quiet.score}`);
});

// ---------- the agents (with a fake Claude) ----------
test("parseJson finds the JSON inside text, and validVote rejects broken votes", () => {
  assert.deepEqual(parseJson('Sure!\n{"a":1}\nbye'), { a: 1 });
  assert.throws(() => parseJson("no json"));
  assert.equal(validVote({ action: "LONG", confidence: "9", entry: 1, stop: 1, target: 1 }), false);
  assert.equal(validVote({ action: "LONG", confidence: 9, entry: 100, stop: 97, target: 106 }), true);
});
const vote = (c = 8) => JSON.stringify({ action: "LONG", confidence: c, evidence: ["x"], entry: 100, stop: 97, target: 106, invalidation: "y" });
const judgeJson = JSON.stringify({ action: "BUY", confidence: 8, entry: 100, stop: 97, target: 106, independent: 2, reason: "טוב" });
function fake(votes) {
  const calls = [];
  const ask = async (p, model) => {
    calls.push(model);
    if (p.includes("You are the judge")) return judgeJson;
    if (p.includes("You are the bear")) return "the bear says no";
    if (p.includes("market-context")) return '{"stance":"SUPPORTS_LONG","reason":"ok"}';
    const name = ["momentum", "levels", "news", "strength", "breakout", "volume"].find((n) => p.includes({ momentum: "momentum and trend", levels: "price levels", news: "catalysts", strength: "relative strength", breakout: "opening range", volume: "unusual volume" }[n]));
    return votes[name] ?? '{"action":"NONE","confidence":0}';
  };
  return { ask, calls };
}
test("with fewer than two votes the bear and the judge are never called", async () => {
  const { ask, calls } = fake({ momentum: vote() });
  const r = await runPipeline(market(), { stance: "NEUTRAL", reason: "" }, ask);
  assert.equal(r.decision.action, "PASS");
  assert.equal(calls.length, 6);
});
test("with two votes the bear and the judge are called, and the voters are recorded", async () => {
  const { ask, calls } = fake({ momentum: vote(), volume: vote(7) });
  const r = await runPipeline(market(), { stance: "NEUTRAL", reason: "" }, ask);
  assert.equal(r.decision.action, "BUY");
  assert.deepEqual(r.decision.agents, ["momentum", "volume"]);
  assert.equal(calls.length, 8);
  assert.equal(calls.at(-1), "opus");
});
test("if every method agent fails, the stock is reported as failed", async () => {
  await assert.rejects(runPipeline(market(), { stance: "NEUTRAL" }, async () => "garbage"), /all method agents failed/);
});
test("a full scan: a busy stock goes to the agents and becomes a waiting order", async () => {
  const w = fresh();
  const busy = market({ relVol: 2.4, gapPct: 2.5, movePct: 1.5, price: 100, prevHigh: 100, atr: 2, profile: { atrPct: 2 } });
  const quiet = Object.assign(market({ relVol: 0.5, gapPct: 0, movePct: 0, price: 150 }), { symbol: "BBB" });
  const { ask } = fake({ momentum: vote(), volume: vote() });
  const lines = await scanDay(w, { AAA: busy, BBB: quiet, SPY: Object.assign(market(), { symbol: "SPY" }) }, ask, D);
  assert.ok(w.pending.AAA, lines.join("\n"));
  assert.ok(!w.pending.BBB);
});
test("a market veto stops all new buys, and a quiet day calls no agent at all", async () => {
  let w = fresh();
  const busy = market({ relVol: 2.4, gapPct: 2.5, movePct: 1.5, price: 100, prevHigh: 100, atr: 2, profile: { atrPct: 2 } });
  const veto = async (p) => (p.includes("market-context") ? '{"stance":"AGAINST_LONG","reason":"selloff"}' : "{}");
  const lines = await scanDay(w, { AAA: busy, SPY: Object.assign(market(), { symbol: "SPY" }) }, veto, D);
  assert.match(lines.join("\n"), /veto/);
  assert.deepEqual(w.pending, {});
  w = fresh();
  let called = 0;
  const quiet = market({ relVol: 0.5, gapPct: 0, movePct: 0, price: 150 });
  await scanDay(w, { AAA: quiet }, async () => { called++; return "{}"; }, D);
  assert.equal(called, 0);
});
