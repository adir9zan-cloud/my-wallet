// Learning starts only after 30 REAL closed trades (the owner's rule, 7 Dec 2026).
// Before that: everything is computed and shown as "suggested, not applied", but nothing is used.
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addEntry } from "./journal.mjs";
import { LEARN, defaultLearning, runLearning, weightFor, lessonsForJudge, recordsForAgents, learningOn, notAppliedNote, loadLearning, saveLearning, undoLast } from "./learn.mjs";
import { reviewTuning, defaultTuning } from "./tuning.mjs";
import { stats } from "./wallet.mjs";
import { RULES } from "./rules.mjs";
RULES.confidenceRelief = false; // these tests use the 7 bar (the lowered bar is tested in plan24.test.mjs)

let seq = 0;
function trade(j, { r, conf = 8, band = "open", date = "2026-12-01", votes = ["momentum", "volume"] }) {
  const id = addEntry(j, { date, ts: 1e9 + seq++, symbol: "X" + seq, action: "TRADE", judgeConf: conf, judgeAction: "BUY", band, votes, emaDistPct: 0.6, screen: 7, price: 100, market: "SUPPORTS_LONG" });
  j.entries.find((x) => x.id === id).outcome = { date, r, pnl: r * 50 };
}
const many = (j, n, o) => { for (let i = 0; i < n; i++) trade(j, o); };
function shadowIdea(j, r, date = "2026-12-01") {
  const id = addEntry(j, { date, ts: 1e9 + seq++, symbol: "S" + seq, action: "PASS", judgeConf: 6, judgeAction: "PASS", band: "open", votes: ["momentum", "volume"], price: 100 });
  j.entries.find((x) => x.id === id).shadow = { r, rBE: r, filled: true };
}

test("gate: the rule is 30 real closed trades", () => {
  assert.equal(LEARN.startAfterTrades, 30);
});

test("gate: before 30 real trades the weekly run suggests a change but applies nothing, and says so", () => {
  const j = { entries: [] }, L = defaultLearning();
  many(j, 20, { r: -0.5, band: "midday", date: "2026-11-25" }); many(j, 5, { r: 0.5, band: "open", date: "2026-11-25" });
  const before = JSON.stringify(L.params);
  const out = runLearning(j, L, "2026-12-05", { allowChange: true });
  assert.equal(learningOn(L), false);
  assert.equal(JSON.stringify(L.params), before, "no setting changed");
  assert.equal(L.trial, null); assert.equal(L.lastChange, null);
  assert.equal(L.history.length, 0, "nothing in the change history");
  assert.deepEqual(out.messages, [], "no 🧠 Learned message");
  assert.equal(L.suggested.param, "avoidBands", "but the change it would make is kept for the reports and the app");
  assert.deepEqual(L.suggested.to, ["midday"]);
  assert.equal(notAppliedNote(L), "suggested, not applied (25 of 30 trades)");
  assert.equal(undoLast(L, "2026-12-06"), "There is no learned change to undo.");
});

test("gate: before 30 real trades every vote weight is 1, and no lesson or track record reaches a prompt", () => {
  const L = { ...defaultLearning(), trades: 12, weights: { momentum: 1.4, volume: 0.6 }, ctxWeights: { momentum: { "time:open": 0.5 } }, lessons: ["Judge confidence 9: 12 trades"], records: { momentum: "12 of your LONG votes became trades" } };
  assert.equal(weightFor(L, "momentum", { band: "open" }), 1);
  assert.equal(weightFor(L, "volume"), 1);
  assert.equal(lessonsForJudge(L), "");
  assert.equal(recordsForAgents(L), undefined);
  L.startedAt = "2026-12-20"; // once started, the same numbers are used
  assert.equal(weightFor(L, "momentum", { band: "open" }), 0.5);
  assert.equal(weightFor(L, "volume"), 0.6);
  assert.ok(lessonsForJudge(L).includes("Judge confidence 9"));
  assert.ok(recordsForAgents(L).momentum);
  assert.equal(notAppliedNote(L), "");
});

test("gate: grading, lessons and weights are still computed before the start (to be shown)", () => {
  const j = { entries: [] }, L = defaultLearning();
  many(j, 20, { r: 0.6, band: "open", votes: ["momentum", "volume"] }); many(j, 5, { r: -1, band: "midday", votes: ["news", "levels"] });
  runLearning(j, L, "2026-12-05", { allowChange: false });
  assert.equal(L.trades, 25);
  assert.ok(L.lessons.length > 0, "lessons computed");
  assert.equal(L.weights.momentum.long, 1.5, "suggested weight computed");
  assert.equal(weightFor(L, "momentum"), 1, "but not used");
});

test("gate: shadow trades never count toward the 30", () => {
  const j = { entries: [] }, L = defaultLearning();
  many(j, 29, { r: 0.2 });
  for (let i = 0; i < 80; i++) shadowIdea(j, 1);
  runLearning(j, L, "2026-12-05", { allowChange: true });
  assert.equal(learningOn(L), false);
  assert.equal(L.trades, 29);
  assert.equal(notAppliedNote(L), "suggested, not applied (29 of 30 trades)");
});

test("gate: the 30th real trade starts learning by itself, with a Telegram message, and it stays on", () => {
  const j = { entries: [] }, L = defaultLearning();
  many(j, 29, { r: 0.2 });
  assert.deepEqual(runLearning(j, L, "2026-12-20", { allowChange: false }).messages, []);
  many(j, 1, { r: 0.2, date: "2026-12-21" });
  const out = runLearning(j, L, "2026-12-21", { allowChange: false }); // the daily close
  assert.equal(L.startedAt, "2026-12-21");
  assert.equal(out.messages.length, 1);
  assert.match(out.messages[0], /🧠 Learning started: 30 real closed trades/);
  assert.match(out.messages[0], /Never changed by learning: your risk settings, the 30% position cap, paper-only, stop-losses/);
  assert.equal(L.history.at(-1).type, "started");
  assert.deepEqual(runLearning(j, L, "2026-12-22", { allowChange: false }).messages, [], "announced once");
  j.entries.splice(0, 10); // even if old entries leave the journal later
  runLearning(j, L, "2026-12-23", { allowChange: false });
  assert.equal(learningOn(L), true, "once started it stays on");
});

test("gate: after the start the existing rules apply: one change, on trial, undo works", () => {
  const j = { entries: [] }, L = defaultLearning();
  many(j, 20, { r: -0.4, conf: 7, date: "2026-11-20" }); many(j, 10, { r: 0.8, conf: 9, date: "2026-11-20" });
  const out = runLearning(j, L, "2026-12-05", { allowChange: true }); // starts and may change in the same weekly run
  assert.equal(L.startedAt, "2026-12-05");
  assert.equal(L.params.minConfidence, 8);
  assert.equal(L.trial.param, "minConfidence");
  assert.equal(L.suggested, null);
  assert.ok(out.messages.some((m) => m.startsWith("🧠 Learning started")));
  assert.ok(out.messages.some((m) => m.startsWith("🧠 Learned")));
  assert.match(undoLast(L, "2026-12-06"), /Undone by you/);
  assert.equal(L.params.minConfidence, 7);
});

test("gate: learning.json keeps the start date and the suggestion", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "g30-")), "learning.json");
  const L = { ...defaultLearning(), startedAt: "2026-12-21", suggested: { param: "screenMin", from: 5, to: 6, why: "x", date: "2026-12-19" } };
  saveLearning(L, f);
  const back = loadLearning(f);
  assert.equal(back.startedAt, "2026-12-21");
  assert.equal(back.suggested.param, "screenMin");
  fs.writeFileSync(f, JSON.stringify({ startedAt: 5, suggested: "bad" }));
  const bad = loadLearning(f);
  assert.equal(bad.startedAt, null); assert.equal(bad.suggested, null); assert.equal(learningOn(bad), false);
});

test("gate: before the start the biweekly review only suggests: no strikes, no removal, no return", () => {
  const t0 = defaultTuning();
  t0.methods.news = { status: "active", strikes: 2, removedReviews: 0 };
  t0.methods.levels = { status: "removed", strikes: 0, removedReviews: 1 };
  t0.lastReview = "2026-11-20";
  const w = { log: Array.from({ length: 5 }, (_, i) => ({ type: "sell", date: "2026-11-25", symbol: "Q" + i, pnl: -20, fee: 2.5, agents: ["news", "momentum"] })) };
  const applied = reviewTuning(t0, w, "2026-12-05", { reviewStocks: false, apply: true });
  assert.equal(applied.tuning.methods.news.status, "removed", "with learning on, news would be removed");
  assert.equal(applied.tuning.methods.levels.status, "probation");
  const r = reviewTuning(t0, w, "2026-12-05", { reviewStocks: false, apply: false });
  assert.deepEqual(r.changes, []);
  assert.ok(r.suggested.some((c) => c.includes("news")), "the removal is shown as a suggestion");
  assert.deepEqual(r.tuning.methods, t0.methods, "no agent status or strike changed");
  assert.equal(r.tuning.lastReview, "2026-12-05", "the next review is in two weeks as usual");
  assert.deepEqual(r.tuning.reviews.at(-1).suggested, r.suggested);
});

test("weekly R: stats give results in R as well as in dollars", () => {
  const w = { log: [
    { type: "sell", date: "2026-12-04", pnl: -9.1, r: -0.08, fee: 2.5 },
    { type: "sell", date: "2026-12-08", pnl: 140, r: 2, fee: 2.5 },
    { type: "sell", date: "2026-12-08", pnl: -80, r: -1, fee: 2.5 },
  ] };
  const s = stats(w);
  assert.equal(s.rTrades, 3); assert.equal(s.rTotal, 0.92); assert.equal(s.rAvg, 0.31);
  assert.equal(stats(w, "2026-12-08").rTotal, 1);
  assert.equal(stats({ log: [] }).rAvg, null);
});
