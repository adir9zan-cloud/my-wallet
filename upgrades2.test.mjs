import test from "node:test";
import assert from "node:assert/strict";
import { RULES } from "./rules.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance, perfLines } from "./perf.mjs";
import { saveBars, barsReader, replay, whatIfTable, whatIfLines } from "./replay.mjs";
import { regimeOf, addEntry as addRaw } from "./journal.mjs";
// like the real code: the entry is added first, its result is attached later (by id)
const addEntry = (j, o) => { const id = addRaw(j, o); const e = j.entries.find((x) => x.id === id); if (o.outcome) e.outcome = o.outcome; if (o.traded) e.traded = true; return id; };
import { buildLessons, proposeChange, cleanParams, DEFAULT_PARAMS, runLearning, defaultLearning } from "./learn.mjs";
import { takeWatch, reconcileRequests } from "./owner.mjs";
import { handleMessage } from "./chat.mjs";
import { DEFAULTS } from "./settings.mjs";

// ---------- performance ----------
test("performance: return vs SPY, max drawdown, best/worst day, week, streaks", () => {
  const w = { equityLog: [
    { date: "d1", equity: 10000, spy: 700 }, { date: "d2", equity: 10100, spy: 707 }, { date: "d3", equity: 9898, spy: 700 },
    { date: "d4", equity: 9950, spy: 693 }, { date: "d5", equity: 10200, spy: 700 }, { date: "d6", equity: 10150, spy: 714 }, { date: "d7", equity: 10300, spy: 721 }],
    log: [{ type: "sell", pnl: 10 }, { type: "sell", pnl: 5 }, { type: "sell", pnl: -3 }, { type: "sell", pnl: 8 }, { type: "sell", pnl: 9 }, { type: "sell", pnl: 2 }] };
  const p = performance(w, 10000);
  assert.deepEqual([p.totalPct, p.totalUsd, p.spyPct, p.days], [3, 300, 3, 7]);
  assert.equal(p.maxDDPct, -2); assert.deepEqual([p.maxDDFrom, p.maxDDTo], ["d2", "d3"]);
  assert.deepEqual([p.best.usd, p.best.date, p.worst.usd, p.worst.date], [250, "d5", -202, "d3"]);
  assert.equal(p.weekPct, 1.98); assert.equal(p.weekSpyPct, 1.98, "vs the close 5 trading days ago (d2)");
  assert.deepEqual([p.upDays, p.downDays], [4, 2]);
  assert.deepEqual([p.streak, p.longestWins, p.longestLosses, p.trades], [3, 3, 1, 6]);
  const L = perfLines(p);
  assert.match(L[0], /Since the start: \+3% \(\+300\$\) · SPY \+3% · 7 trading days \(4 up, 2 down\)/);
  assert.match(L[2], /Max drawdown: -2% \(to d3\) · best day \+250\$ \(d5\) · worst day -202\$ \(d3\)/);
  assert.match(L[3], /3 wins in a row · longest: 3 wins, 1 losses/);
  assert.equal(performance({ equityLog: [] }, 10000), null); assert.deepEqual(perfLines(null), []);
});

// ---------- replay ----------
const bar = (t, o, h, l, c) => ({ t, o, h, l, c });
function hist() {
  const j = { entries: [] }, w = { log: [] };
  const add = (o) => addEntry(j, { date: "2026-12-01", ts: 100, symbol: "X", price: 100, ...o });
  // real trade at confidence 8: won +2R; with stop-to-entry it would have been 0
  const tid = add({ symbol: "A", action: "TRADE", judgeAction: "BUY", judgeConf: 8, traded: true, outcome: { r: 2, date: "2026-12-01" }, exitSim: { r: 2, rBE: 0 } });
  w.log.push({ type: "buy", symbol: "A", jid: tid, price: 100, stop: 98, target: 104, ts: 100 });
  add({ symbol: "B", action: "BLOCKED", gate: "B: blocked, confidence 6", judgeAction: "BUY", judgeConf: 6, shadow: { entry: 50, stop: 49, target: 52, r: 2, rBE: 2 } });
  add({ symbol: "C", action: "BLOCKED", gate: "C: blocked, reward/risk 1.2", judgeAction: "BUY", judgeConf: 9, shadow: { entry: 10, stop: 9, target: 11, r: 1, rBE: 1 } });
  add({ symbol: "D", action: "PROPOSED", judgeAction: "BUY", judgeConf: 7, against: true, shadow: { entry: 20, stop: 19, target: 22, r: -1, rBE: -1 } });
  add({ symbol: "E", action: "PASS", judgeAction: "PASS", judgeConf: 4, shadow: { entry: 30, stop: 29, target: 32, r: 2, rBE: 2 } });
  return { j, w };
}
const bars = (date, sym) => ({ A: [bar(200, 100, 103.1, 99, 103)], D: [bar(200, 20, 21.6, 19.5, 21.5)] })[sym] || null;
test("replay: which ideas a setting would have traded, and their real or simulated results", () => {
  const { j, w } = hist(), ctx = { w, bars, today: "2026-12-05" };
  const now = replay(j, { minConfidence: 7 }, ctx);
  assert.deepEqual([now.n, now.totalR, now.winRate], [2, 1, 50], "A (real +2R) and D (proposal, -1R); C was blocked by another rule, E was a PASS");
  assert.deepEqual([replay(j, { minConfidence: 6 }, ctx).n, replay(j, { minConfidence: 6 }, ctx).totalR], [3, 3], "a lower bar adds B");
  assert.equal(replay(j, { minConfidence: 8 }, ctx).totalR, 2);
  assert.equal(replay(j, { minConfidence: 7, be1R: true }, ctx).totalR, -1, "A would have been stopped at entry");
  assert.equal(replay(j, { minConfidence: 7, veto: false }, ctx).n, 1, "no against-the-market trades: D drops out");
  assert.equal(replay(j, { minConfidence: 7, riskPct: 1, startCash: 10000 }, ctx).usd, 100, "1R at 1% of $10,000 = $100");
  const t = replay(j, { minConfidence: 7, targetR: 1.5 }, ctx); // re-played on the saved prices
  assert.deepEqual([t.n, t.totalR], [2, 3], "A hits 103 (1.5R) and D hits 21.5 (1.5R)");
  assert.equal(replay(j, { minConfidence: 7, targetR: 1.5 }, { ...ctx, bars: () => null }).skipped, 2, "no saved prices: not guessed");
  assert.equal(replay(j, { minConfidence: 7, days: 2 }, ctx).n, 0, "older than the window");
});
test("replay: the what-if table and its lines", () => {
  const { j, w } = hist();
  RULES.confidenceRelief = false; // this table is checked at the 7 bar ("Now"); with the lowered bar "Now" is 6
  const t = whatIfTable(j, { params: { ...DEFAULT_PARAMS }, settings: { ...DEFAULTS }, w, bars, today: "2026-12-05" });
  RULES.confidenceRelief = true;
  assert.equal(whatIfTable(j, { params: { ...DEFAULT_PARAMS }, settings: { ...DEFAULTS }, w, bars, today: "2026-12-05" }).rows[1].label, "Judge needs 7");
  RULES.confidenceRelief = false;
  assert.deepEqual(t.rows.map((r) => r.label), ["Now", "Judge needs 6", "Judge needs 8", "Judge needs 9", "Stop to entry at +1R", "Target 0.75R", "Target 1R", "Target 1.5R", "Target 3R", "No ⚡ against-market trades", "Longs only", "Shorts only"]);
  assert.equal(t.rows.at(-2).n, t.rows[0].n, "no shorts yet: longs only = now"); assert.equal(t.rows.at(-1).n, 0);
  assert.equal(t.rows[0].usd, 50, "1R at the default 0.5% risk of $10,000 = $50");
  const L = whatIfLines(t);
  assert.match(L[0], /What-if, last 30 days \(real \+ simulated trades; information only, no setting changes\)/);
  assert.match(L[1], /- Now: 2 trades, 50% wins, average \+0\.5R, total \+1R \(\+50\$\)/);
});
test("replay: prices are saved compactly and kept 90 days", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bars-"));
  fs.writeFileSync(path.join(dir, "bars-2026-08-01.json"), "{}"); fs.writeFileSync(path.join(dir, "bars-2026-11-01.json"), "{}");
  assert.equal(saveBars("2026-12-05", { A: [bar(1, 1.234, 2, 1, 1.5)], B: [] }, dir), 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "bars-2026-12-05.json"), "utf8")), { A: [[1, 1.23, 2, 1, 1.5]] });
  assert.ok(!fs.existsSync(path.join(dir, "bars-2026-08-01.json")), "older than 90 days: removed");
  assert.ok(fs.existsSync(path.join(dir, "bars-2026-11-01.json")));
  const rd = barsReader(dir);
  assert.deepEqual(rd("2026-12-05", "A"), [{ t: 1, o: 1.23, h: 2, l: 1, c: 1.5 }]); assert.equal(rd("2026-12-05", "Z"), null); assert.equal(rd("2020-01-01", "A"), null);
  assert.equal(saveBars("2026-12-06", {}, dir), 0);
});
test("replay: the chat can ask for a custom replay; values are kept in range", async () => {
  let asked;
  const st = { prompts: [] }, answers = [{ reply: "checking", need: { replay: { minConfidence: 12, targetR: 2.5, days: 500, be1R: "yes" } } }, { reply: "With 9 it would have been 3 trades.", proposal: null }];
  const io = { ask: async (p) => { st.prompts.push(p); return JSON.stringify(answers.shift()); }, data: () => "", settings: () => ({ ...DEFAULTS }), ideas: () => ({ ideas: [] }), requests: () => ({ watch: [], code: [] }),
    replay: (o) => { asked = o; return { opts: o, result: { n: 3, winRate: 67, avgR: 0.5, totalR: 1.5, usd: 7.5, skipped: 0 }, now: { n: 5, avgR: 0.1, totalR: 0.5 } }; } };
  const m = await handleMessage({ messages: [], pending: null }, "what if the judge needed 12?", io);
  assert.equal(m.text, "With 9 it would have been 3 trades.");
  assert.deepEqual(asked, { minConfidence: 9, targetR: 2.5, days: 90 }, "clamped to 9 and 90 days; a non-boolean be1R is ignored");
  assert.match(st.prompts[1], /REPLAY .* → 3 trades, 67% wins, average 0\.5R, total 1\.5R \(7\.5\$\), 0 ideas without data · NOW \(same days\): 5 trades/);
});

// ---------- market type ----------
test("market type: from breadth when known, else the market agent's view", () => {
  assert.deepEqual([regimeOf(30, "SUPPORTS_LONG"), regimeOf(50), regimeOf(75, "AGAINST_LONG")], ["weak", "mixed", "strong"]);
  assert.deepEqual([regimeOf(null, "AGAINST_LONG"), regimeOf(undefined, "NEUTRAL"), regimeOf(null, "SUPPORTS_LONG"), regimeOf(null, null)], ["weak", "mixed", "strong", null]);
});
function regimeHistory(atR, aboveR, g = "weak", conf = 7) {
  const j = { entries: [] };
  for (let i = 0; i < 20; i++) addEntry(j, { date: "2026-11-20", ts: i, symbol: `A${i}`, action: "BLOCKED", regime: g, judgeAction: "BUY", judgeConf: conf, shadow: { r: atR, rBE: atR } });
  for (let i = 0; i < 8; i++) addEntry(j, { date: "2026-11-20", ts: i, symbol: `B${i}`, action: "PROPOSED", regime: g, judgeAction: "BUY", judgeConf: conf + 1, shadow: { r: aboveR, rBE: aboveR } });
  return j;
}
test("market type: the judge's bar rises on a market type where its BUYs at the bar lose; only after 20 examples", () => {
  const p = cleanParams({});
  const c = proposeChange(regimeHistory(-0.5, 0.8), p, "2026-12-05");
  assert.deepEqual([c.param, c.from, c.to], ["minConfBy", {}, { weak: 8 }]); assert.match(c.why, /on weak-breadth days the judge's 7s lose \(20 real \+ simulated, average -0\.5R\)/);
  const few = regimeHistory(-0.5, 0.8); few.entries.splice(0, 1);
  assert.notEqual(proposeChange(few, p, "2026-12-05")?.param, "minConfBy", "19 examples are not enough");
  assert.notEqual(proposeChange(regimeHistory(0.2, 0.8), p, "2026-12-05")?.param, "minConfBy", "they don't lose: no change");
});
test("market type: a raised bar comes back down when the blocked ideas would have won", () => {
  const j = { entries: [] };
  for (let i = 0; i < 20; i++) addEntry(j, { date: "2026-11-20", ts: i, symbol: `A${i}`, action: "BLOCKED", regime: "weak", judgeAction: "BUY", judgeConf: 7, shadow: { r: 1, rBE: 1 } });
  const c = proposeChange(j, cleanParams({ minConfBy: { weak: 8 } }), "2026-12-05");
  assert.deepEqual([c.param, c.from, c.to], ["minConfBy", { weak: 8 }, {}]);
});
test("market type: the weekly learning puts it on trial; lessons show results by market type", () => {
  const j = regimeHistory(-0.5, 0.8), L = { ...defaultLearning(), startedAt: "2026-01-01" };
  for (let i = 0; i < 20; i++) addEntry(j, { date: "2026-11-21", ts: i, symbol: `T${i}`, action: "TRADE", regime: "strong", traded: true, judgeAction: "BUY", judgeConf: 9, outcome: { r: 1, date: "2026-11-21" } });
  const m = runLearning(j, L, "2026-12-05", { allowChange: true }).messages;
  assert.deepEqual(L.params.minConfBy, { weak: 8 }, JSON.stringify(m)); assert.equal(L.trial.param, "minConfBy");
  assert.match(m.join("\n"), /the same bar on every market type → judge 8 on weak-breadth days/);
  assert.ok(L.lessons.some((l) => /On strong-breadth days \(real\): 20 trades/.test(l)), L.lessons.join("\n"));
  assert.ok(L.lessons.some((l) => /On weak-breadth days \(simulated\): 28 trades/.test(l)));
});

// ---------- stock requests are used once, even though only the chat saves requests.json ----------
test("requests: a stock used on an earlier morning is not added again (its id is in watchlist.json)", () => {
  const r = { watch: [{ id: "w1", symbol: "NVDA", status: "waiting" }, { id: "w2", symbol: "AAPL", status: "waiting" }], code: [] };
  const got = takeWatch(r, "2026-12-08", [], new Set(["w1"]));
  assert.deepEqual(got.map((x) => x.symbol), ["AAPL"], "NVDA was used on an earlier morning");
  const r2 = reconcileRequests({ watch: [{ id: "w1", status: "waiting" }, { id: "w3", status: "waiting" }], code: [] }, { takenRequests: ["w1"] });
  assert.deepEqual(r2.watch.map((x) => x.status), ["added", "waiting"]);
  assert.deepEqual(reconcileRequests({ watch: [{ id: "w1", status: "waiting" }], code: [] }, null).watch[0].status, "waiting");
});

// ---------- review 5 ----------
import { onePerDay } from "./journal.mjs";
import { fitData } from "./chat.mjs";
test("review 5: the same stock judged in several scans is one possible trade, not several (replay and lessons)", () => {
  const j = { entries: [] };
  for (const ts of [1, 2, 3]) addEntry(j, { date: "2026-12-04", ts, symbol: "VEEV", action: "BLOCKED", gate: "VEEV: blocked, confidence 6", judgeAction: "BUY", judgeConf: 6, shadow: { r: 2, rBE: 2 } });
  addEntry(j, { date: "2026-12-05", ts: 4, symbol: "VEEV", action: "BLOCKED", gate: "VEEV: blocked, confidence 6", judgeAction: "BUY", judgeConf: 6, shadow: { r: -1, rBE: -1 } });
  const r = replay(j, { minConfidence: 6 }, { today: "2026-12-06" });
  assert.deepEqual([r.n, r.totalR], [2, 1], "one VEEV idea per day: +2R on the 4th, -1R on the 5th");
  const k = addEntry(j, { date: "2026-12-05", ts: 5, symbol: "VEEV", action: "TRADE", traded: true, judgeAction: "BUY", judgeConf: 8, outcome: { r: 1, date: "2026-12-05" } });
  assert.deepEqual(onePerDay(j.entries.filter((e) => e.date === "2026-12-05")).map((e) => e.id), [k], "a real trade that day replaces the simulated idea");
});
test("review 5: a long DATA.md keeps its summary and the newest reports for the chat", () => {
  const s = "SUMMARY " + "x".repeat(200) + " NEWEST";
  assert.equal(fitData(s, 1000), s);
  const cut = fitData(s, 100);
  assert.ok(cut.startsWith("SUMMARY") && cut.endsWith("NEWEST") && cut.includes("older part of today's reports left out"), cut);
});
