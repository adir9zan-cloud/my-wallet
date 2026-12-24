import test from "node:test";
import assert from "node:assert";
import { buildSnapshot } from "./snapshot.mjs";
import { RULES } from "./rules.mjs";
import { toMin } from "./schedule.mjs";
import { freshState } from "./state.mjs";
import { makeAsk } from "./ai.mjs";
import { fresh } from "./wallet.mjs";
import { runScan, runClose, runApprove, applySettings } from "./day.mjs";
import { loadJournal, addEntry, bandOf, recordExits, updateFollowUps } from "./journal.mjs";
import { LEARN, defaultLearning, buildLessons, proposeChange, runLearning, undoLast, cleanParams, lessonsForJudge } from "./learn.mjs";
import { runPipeline, methodPrompt, judgePrompt } from "./agents.mjs";


Object.assign(RULES, { confidenceRelief: false, // these tests check the 7 / 8 bar (the lowered bar is tested in plan24.test.mjs)
  groups: [], earnings: {}, startingCash: 10000, maxPositionPct: 20, maxOpen: 6, screenMin: 5, screenTop: 2, minAgree: 2,
  minConfidence: 7, minRR: 2, feePerShare: 0.01, feeMin: 2.5, slippagePct: 0.05, maxChasePct: 0.5, flatAtClose: true,
  liquidity: { minAvgVolume: 1500000, minPrice: 10 }, midday: { screenMin: 7, minConfidence: 8 },
});
const D = "2026-12-04";
const at = (hm) => ({ date: D, hm, min: toMin(hm), weekday: "Fri" });
const Q = (symbol, price, open, prevClose, volume, avgVolume, time = 1000) => ({ symbol, price, open, prevClose, volume, avgVolume, time });
const NOW = 1_796_000_000;
const ds = (prevClose) => ({ prevClose, prevHigh: prevClose * 1.01, prevLow: prevClose * 0.99, sma50: prevClose * 0.97, sma200: prevClose * 0.9, atr: 2, high52: prevClose * 1.2, low52: prevClose * 0.7, avgVolume20: 2e6, closes31: Array(31).fill(prevClose) });
function world({ hotOk = true, aiFail = false, trend = {} } = {}) {
  const quotes = {
    SPY: Q("SPY", 700, 698, 699, 3e7, 5e7, NOW - 60), QQQ: Q("QQQ", 600, 598, 599, 2e7, 4e7, NOW - 60),
    AAA: Q("AAA", 100, 98, 96, 3e6, 2e6, NOW - 60), BBB: Q("BBB", 50, 50, 50, 5e5, 2e6, NOW - 60),
    HOT: Q("HOT", 41, 40, 38, 8e6, 2e6, NOW - 60),
  };
  const calls = { quotes: 0, facts: [], daily: 0 };
  const data = {
    quotes: async () => { calls.quotes++; if (!hotOk) throw new Error("HTTP 401"); return { quotes, calls: 3 }; },
    daily: async (sym) => { calls.daily++; return ds(quotes[sym].prevClose); },
    facts: async (sym) => {
      calls.facts.push(sym); const q = quotes[sym], d = ds(q.prevClose);
      return { symbol: sym, price: q.price, open: q.open, atr: 2, movePct: (q.price / q.open - 1) * 100, gapPct: (q.open / q.prevClose - 1) * 100,
        relVol: q.volume / q.avgVolume, prevHigh: d.prevHigh, prevLow: d.prevLow, sma50: d.sma50, profile: { atrPct: 2 }, headlines: [], time: q.time };
    },
    bars5m: async () => [],
    trend: async (sym) => { calls.trend = (calls.trend || 0) + 1; const q = quotes[sym]; return trend[sym] ?? { ema20: q.price * 0.99, vwap: q.price * 0.985, intra: null }; },
    lastPrice: async (sym) => ({ price: quotes[sym].price, time: NOW }),
  };
  const asked = [];
  const prompts = [];
  const base = async (p, model) => {
    asked.push(model); prompts.push(p);
    if (aiFail && asked.length >= 3) throw new Error("usage limit reached");
    if (p.includes("market-context")) return '{"stance":"SUPPORTS_LONG","reason":"ok"}';
    if (p.includes("You are the judge")) return JSON.stringify({ action: "BUY", confidence: 8, entry: 100, stop: 98.5, target: 103.5, independent: 2, reason: "טוב" });
    if (p.includes("You are the bear")) return "bear";
    if (p.includes('"symbol":"AAA"') && (p.includes("momentum and trend") || p.includes("unusual volume"))) return JSON.stringify({ action: "LONG", confidence: 8, evidence: ["e"], entry: 100, stop: 98.5, target: 103.5, invalidation: "x" });
    return '{"action":"NONE","confidence":0}';
  };
  return { quotes, calls, data, base, asked, prompts };
}
function ctxFor(wd, { auto = false, hm = "10:02", state = freshState(D), w = fresh(), settings } = {}) {
  const { ask, ctl } = makeAsk(state, wd.base);
  return {
    w, state, settings: settings ?? { auto, risk: 0.5, loss: 2, trades: 5 }, now: at(hm), half: false, date: D, nowSec: NOW, ask, ctl,
    data: wd.data, universe: [{ symbol: "AAA" }, { symbol: "BBB" }, { symbol: "HOT" }], sectors: { AAA: "Tech", BBB: "Energy", HOT: "Health" },
    cache: { date: D, stats: {} }, methods: ["momentum", "levels", "news", "strength", "breakout", "volume"],
    today: { symbols: ["SPY", "AAA", "BBB"], source: "sp500" },
    expiries: {}, // tests never read the real expiries.json
  };
}

// a fake journal of closed trades
let seq = 0;
function trade(j, { r, conf = 8, band = "open", date = "2026-12-01", votes = ["momentum", "volume"], ema = 0.6, screen = 7, hot = false }) {
  const id = addEntry(j, { date, ts: NOW + seq++, symbol: "X" + seq, action: "TRADE", judgeConf: conf, judgeAction: "BUY", band, votes, emaDistPct: ema, screen, hot, price: 100, market: "SUPPORTS_LONG" });
  const e = j.entries.find((x) => x.id === id); e.outcome = { date, r, pnl: r * 50 };
  return e;
}
const many = (j, n, o) => { for (let i = 0; i < n; i++) trade(j, typeof o === "function" ? o(i) : o); };

test("learning: time bands of the NY day", () => {
  assert.deepEqual(["09:45", "11:00", "11:40", "13:00", "14:45"].map((t) => bandOf(toMin(t))), ["open", "open", "late-morning", "midday", "late"]);
});

test("learning: no lessons, weights or changes before 20 closed trades (luck is not skill)", () => {
  const j = { entries: [] }; many(j, 19, { r: -1, band: "midday" });
  const b = buildLessons(j);
  assert.equal(b.lines.length, 1); assert.match(b.lines[0], /All trades: 19/); // only the overall line
  assert.deepEqual(b.weights, {});
  assert.equal(proposeChange(j, defaultLearning().params, "2026-12-05"), null);
});

test("learning: lessons per group, agent records and weights clamped 0.5-1.5", () => {
  const j = { entries: [] };
  many(j, 20, (i) => ({ r: i % 2 ? 2 : -1, votes: ["momentum", "volume"] }));   // momentum: avg +0.5R
  many(j, 20, { r: -1, votes: ["news", "levels"] });                            // news: avg -1R
  const b = buildLessons(j);
  assert.ok(b.lines.some((l) => /Time of day open: 40 trades/.test(l)));
  assert.equal(b.weights.momentum.long, 1.5); assert.equal(b.weights.news.long, 0.5);
  assert.match(b.records.momentum, /20 of your LONG votes became trades: 50% wins, average \+0.5R/);
});

test("learning: weighted votes, a 1.5 agent plus a 0.5 agent still reach 2, two 0.5 agents do not", async () => {
  const stock = { symbol: "AAA", price: 100 };
  const ask = (yes) => async (p, model) => {
    if (p.includes("You are the judge")) return JSON.stringify({ action: "BUY", confidence: 8, entry: 100, stop: 98, target: 104, independent: 2, reason: "x" });
    if (p.includes("You are the bear")) return "bear";
    return yes.some((n) => p.includes(n)) ? JSON.stringify({ action: "LONG", confidence: 8, evidence: ["e"], entry: 100, stop: 98, target: 104, invalidation: "x" }) : '{"action":"NONE","confidence":0}';
  };
  const methods = ["momentum", "news"];
  const prompts = methods.map((m) => methodPrompt(m, stock));
  const tag = (m) => prompts[methods.indexOf(m)].split("\n")[0];
  const yes = [tag("momentum"), tag("news")];
  const low = await runPipeline(stock, {}, ask(yes), methods, { weights: { momentum: 0.5, news: 0.5 } });
  assert.equal(low.decision.action, "PASS"); assert.equal(low.support, 1);
  const ok = await runPipeline(stock, {}, ask(yes), methods, { weights: { momentum: 1.5, news: 0.5 } });
  assert.equal(ok.decision.action, "BUY"); assert.equal(ok.support, 2);
});

test("learning: track records reach the agents and the judge, marked as computed by code", () => {
  const s = { symbol: "AAA", price: 100 };
  assert.match(methodPrompt("momentum", s, "20 of your LONG votes became trades"), /YOUR TRACK RECORD \(from past simulated trades, computed by code\): 20 of your/);
  assert.doesNotMatch(methodPrompt("momentum", s), /TRACK RECORD/);
  assert.match(judgePrompt(s, [], "b", {}, "All trades: 30"), /WHAT HAS WORKED SO FAR[\s\S]*not a rule\):\nAll trades: 30/);
  const L = { ...defaultLearning(), startedAt: "2026-01-01" }; L.lessons = Array.from({ length: 15 }, (_, i) => `l${i}`);
  assert.equal(lessonsForJudge(L).split("\n").length, 14);
});

test("learning: a losing part of the day is skipped first; at most 2 parts", () => {
  const j = { entries: [] };
  many(j, 20, { r: -0.5, band: "midday" }); many(j, 20, { r: 0.5, band: "open" });
  const c = proposeChange(j, defaultLearning().params, "2026-12-05");
  assert.deepEqual([c.param, c.to], ["avoidBands", ["midday"]]);
  assert.equal(proposeChange(j, { ...defaultLearning().params, avoidBands: ["late", "late-morning"] }, "2026-12-05")?.param ?? null, null);
});

test("learning: stricter judge confidence when trades at the minimum lose and higher confidence wins", () => {
  const j = { entries: [] };
  many(j, 20, { r: -0.4, conf: 7 }); many(j, 10, { r: 0.8, conf: 9 });
  const c = proposeChange(j, defaultLearning().params, "2026-12-05");
  assert.deepEqual([c.param, c.from, c.to], ["minConfidence", 7, 8]);
});

test("learning: settings stay inside fixed bounds whatever is in learning.json", () => {
  const p = cleanParams({ minConfidence: 3, screenMin: 99, trendMarginPct: 5, avoidBands: ["open", "midday", "late", "bogus"] });
  assert.deepEqual(p, { minConfidence: 7, screenMin: 8, trendMarginPct: 1, avoidBands: ["open", "midday"], be1R: false, minConfBy: {} });
  assert.deepEqual(cleanParams({ minConfidence: 7, minConfBy: { weak: 8, strong: 6, mixed: 12, bogus: 9 } }).minConfBy, { weak: 8 }, "a market-type bar is only ever stricter, and inside the bounds");
  assert.equal(cleanParams({ be1R: "yes" }).be1R, false); assert.equal(cleanParams({ be1R: true }).be1R, true); // only a real true turns it on
});

test("learning: one change a week, 2-week trial, undone automatically when results get worse", () => {
  const j = { entries: [] }, L = { ...defaultLearning(), startedAt: "2026-01-01" };
  many(j, 20, { r: -0.4, conf: 7, date: "2026-11-20" }); many(j, 10, { r: 0.8, conf: 9, date: "2026-11-20" });
  const w1 = runLearning(j, L, "2026-12-05", { allowChange: true });
  assert.equal(L.params.minConfidence, 8); assert.match(w1.messages[0], /🧠 Learned: judge confidence 7 → judge confidence 8/);
  assert.equal(runLearning(j, L, "2026-12-12", { allowChange: true }).messages.length, 0); // on trial: nothing new
  assert.equal(runLearning(j, L, "2026-12-06", { allowChange: false }).messages.length, 0); // daily run never changes
  many(j, 6, { r: -1, conf: 9, date: "2026-12-15" });                                       // worse after the change
  const w3 = runLearning(j, L, "2026-12-19", { allowChange: true });
  assert.equal(L.params.minConfidence, 7); assert.match(w3.messages[0], /🧠 Undone: judge confidence 8 → back to judge confidence 7/);
  assert.ok(L.history.some((h) => h.type === "undone"));
  assert.equal(w3.messages.length, 1);                                            // no new change in the same run
  runLearning(j, L, "2026-12-26", { allowChange: true }); assert.equal(L.params.minConfidence, 7); // not retried for 4 weeks
});

test("learning: a change that held is kept; the trial waits for at least 5 new trades", () => {
  const j = { entries: [] }, L = defaultLearning();
  many(j, 20, { r: -0.4, conf: 7, date: "2026-11-20" }); many(j, 10, { r: 0.8, conf: 9, date: "2026-11-20" });
  runLearning(j, L, "2026-12-05", { allowChange: true });
  assert.equal(runLearning(j, L, "2026-12-19", { allowChange: true }).messages.length, 0); assert.ok(L.trial); // no new trades yet
  many(j, 5, { r: 1, conf: 9, date: "2026-12-20" });
  const m = runLearning(j, L, "2026-12-21", { allowChange: true }).messages;
  assert.match(m[0], /🧠 Kept/); assert.equal(L.params.minConfidence, 8);
});

test("learning: Undo from the app reverses the newest change", () => {
  const L = defaultLearning();
  assert.match(undoLast(L, "2026-12-05"), /no learned change/);
  L.params.trendMarginPct = 0.25; L.trial = { param: "trendMarginPct" };
  L.history.push({ date: "2026-12-05", type: "changed", param: "trendMarginPct", from: 0, to: 0.25 });
  assert.match(undoLast(L, "2026-12-06"), /Undone by you: 0.25% past the trend lines → 0% past the trend lines/);
  assert.equal(L.params.trendMarginPct, 0); assert.equal(L.trial, null);
});

test("learning: too few trades relaxes a stricter learned setting back toward the default", () => {
  const j = { entries: [] };
  addEntry(j, { date: "2026-12-03", ts: NOW, symbol: "Z", action: "PASS", price: 10 });
  const c = proposeChange(j, { ...defaultLearning().params, minConfidence: 9 }, "2026-12-05");
  assert.deepEqual([c.param, c.to], ["minConfidence", 8]);
});

test("journal: a scan records every decision with its numbers; an auto trade gets its result in R at the close", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  await runScan(ctx);
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA");
  assert.equal(e.action, "TRADE"); assert.equal(e.judgeConf, 8); assert.deepEqual(e.votes.sort(), ["momentum", "volume"]);
  assert.equal(e.band, "open"); assert.ok(Number.isFinite(e.emaDistPct) && Number.isFinite(e.rvol));
  assert.equal(ctx.w.positions.AAA.jid, e.id);
  const p = ctx.w.positions.AAA; wd.quotes.AAA.price = p.entry + (p.entry - p.initStop); // +1R at the close
  const c = await runClose({ ...ctx, nowSec: NOW + 600 });
  assert.ok(e.outcome && Math.abs(e.outcome.r - 1) < 0.15, JSON.stringify(e.outcome));
  assert.ok(c.lines.some((l) => /🧠 Journal: \d+ decisions today · 1 closed trades · \d+ agent votes graded\. Learning starts after 30 real trades \(1 of 30\)\./.test(l)), c.lines.join("\n"));
  assert.ok(ctx.journal.entries.filter((x) => !x.traded).every((x) => x.follow?.done || x.date !== D || !wd.quotes[x.symbol]));
});

test("journal: a proposal becomes a trade only when approved; below-trend stocks are recorded too", async () => {
  // shorts off: a stock below trend is not a short candidate, so it is recorded as NO_TREND (the old BELOW_TREND)
  const wd = world({ trend: { HOT: { ema20: 1e6, vwap: 1e6, intra: null } } }); const ctx = ctxFor(wd, { settings: { auto: false, risk: 0.5, loss: 2, trades: 5, shorts: false } }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  await runScan(ctx);
  assert.equal(ctx.journal.entries.find((x) => x.symbol === "HOT").action, "NO_TREND");
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA");
  assert.equal(e.action, "PROPOSED"); assert.equal(e.traded, false);
  await runApprove({ ...ctx, nowSec: NOW + 120 }, `b1:ap|${ctx.w.proposals.AAA.id}`);
  assert.equal(e.action, "TRADE"); assert.equal(e.traded, true);
});

test("journal: skipped ideas get their move 60 minutes later", () => {
  const j = { entries: [] };
  addEntry(j, { date: D, ts: NOW, symbol: "BBB", action: "PASS", price: 50 });
  updateFollowUps(j, { BBB: { price: 51 } }, NOW + 30 * 60); assert.equal(j.entries[0].follow.ret60, undefined);
  updateFollowUps(j, { BBB: { price: 51 } }, NOW + 60 * 60); assert.equal(j.entries[0].follow.ret60, 2);
});

test("learned settings: a stricter confidence and a trend margin change what the scan does", async () => {
  const wd = world({ trend: { AAA: { ema20: 99.8, vwap: 99.7, intra: null } } }); const ctx = ctxFor(wd, { auto: true });
  ctx.journal = { entries: [] }; ctx.learning = defaultLearning(); ctx.learning.params.trendMarginPct = 0.5;
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /AAA: no clear trend .*needs ±0.5%/.test(l)), r.lines.join("\n")); assert.ok(!ctx.w.positions.AAA);
  const wd2 = world(); const c2 = ctxFor(wd2, { auto: true }); c2.journal = { entries: [] }; c2.learning = defaultLearning(); c2.learning.params.minConfidence = 9;
  await runScan(c2);
  assert.ok(!c2.w.positions.AAA); assert.equal(c2.journal.entries.find((x) => x.symbol === "AAA").action, "BLOCKED");
});

test("learned settings: an avoided part of the day places no entries and calls no AI", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning(); ctx.learning.params.avoidBands = ["open"];
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /🧠 No new entries: the system learned that open scans lose money/.test(l)));
  assert.equal(wd.asked.length, 0); assert.deepEqual(ctx.w.positions, {});
});

test("learned settings never touch your risk settings or the 20% cap", () => {
  applySettings({ risk: 0.25, loss: 1, trades: 3 }, false, { minConfidence: 9, screenMin: 8 });
  assert.deepEqual([RULES.riskPct, RULES.dailyLossPct, RULES.maxTradesPerDay, RULES.maxPositionPct, RULES.minConfidence, RULES.screenMin], [0.25, 1, 3, 20, 9, 8]);
  applySettings({ risk: 0.5, loss: 2, trades: 5 }, true, { minConfidence: 7, screenMin: 5 });
  assert.deepEqual([RULES.minConfidence, RULES.screenMin], [8, 7]); // midday stays stricter
  applySettings({ risk: 0.5, loss: 2, trades: 5 });
});

// ---------- fixes from the code review ----------
import { trimJournal, trackRange } from "./journal.mjs";

test("review fix: the journal never throws away trades, only old skipped ideas", () => {
  const j = { entries: [] };
  const t = trade(j, { r: 1 });
  for (let i = 0; i < 1600; i++) addEntry(j, { date: D, ts: NOW + 1e4 + i, symbol: "S" + i, action: "BELOW_TREND" });
  trimJournal(j, null); // no archive folder in a test
  assert.ok(j.entries.includes(t)); assert.equal(j.entries.filter((e) => !e.traded).length, 1500);
});

test("review fix: a stock below trend is written down once a day, a reused verdict is not written again", async () => {
  const wd = world({ trend: { HOT: { ema20: 50, vwap: 50, intra: null } } }); const ctx = ctxFor(wd); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  ctx.settings.trades = 10;
  await runScan(ctx);
  delete ctx.w.proposals.AAA; // expired, say
  wd.base = wd.base; await runScan({ ...ctx, nowSec: NOW + 600, ask: makeAsk(ctx.state, async () => '{"action":"NONE"}').ask });
  assert.equal(ctx.journal.entries.filter((e) => e.symbol === "HOT").length, 1);
  // the AAA verdict from 10 minutes ago was reused: it made a new proposal, which is a new entry; nothing else was duplicated
  assert.equal(ctx.journal.entries.filter((e) => e.symbol === "AAA" && e.action !== "PROPOSED").length, 0);
});

test("review fix: a rejected proposal is not proposed again for 30 minutes", async () => {
  const wd = world(); const ctx = ctxFor(wd); ctx.journal = { entries: [] };
  await runScan(ctx);
  await runApprove({ ...ctx, nowSec: NOW + 60 }, `b1:rj|${ctx.w.proposals.AAA.id}`);
  const r = await runScan({ ...ctx, nowSec: NOW + 600 });
  assert.ok(!ctx.w.proposals.AAA, r.lines.join("\n"));
  assert.ok(r.lines.some((l) => /AAA: PASS \(verdict from the last 30 min\)\nrejected by you/.test(l)), r.lines.join("\n"));
});

test("review fix: a change that stopped almost all trading is undone after 6 weeks", () => {
  const j = { entries: [] }, L = defaultLearning();
  many(j, 20, { r: -0.4, conf: 7, date: "2026-11-20" }); many(j, 10, { r: 0.8, conf: 9, date: "2026-11-20" });
  runLearning(j, L, "2026-12-05", { allowChange: true }); assert.equal(L.params.minConfidence, 8);
  assert.equal(runLearning(j, L, "2026-12-26", { allowChange: true }).messages.length, 0); // 3 weeks, no trades: keep waiting
  const m = runLearning(j, L, "2027-01-16", { allowChange: true }).messages;              // 6 weeks
  assert.match(m[0], /Only 0 trades in 6 weeks/); assert.equal(L.params.minConfidence, 7); assert.equal(L.trial, null);
});

test("review fix: Undo in the app skips a change the system already undid", () => {
  const j = { entries: [] }, L = defaultLearning();
  many(j, 20, { r: -0.4, conf: 7, date: "2026-11-20" }); many(j, 10, { r: 0.8, conf: 9, date: "2026-11-20" });
  runLearning(j, L, "2026-12-05", { allowChange: true });
  many(j, 6, { r: -1, conf: 9, date: "2026-12-15" });
  runLearning(j, L, "2026-12-19", { allowChange: true }); // undone automatically
  assert.match(undoLast(L, "2026-12-20"), /no learned change to undo/);
});

test("review fix: the best and worst price stop at the bar where the position was sold", () => {
  const p = { entry: 100, stop: 98, target: 104, checkedTs: 0 };
  trackRange(p, [{ t: 1, h: 101, l: 99 }, { t: 2, h: 100, l: 97.5 }, { t: 3, h: 110, l: 99 }]);
  assert.deepEqual([p.hi, p.lo], [101, 97.5]); // the 110 after the stop-out is not counted
});

test("review fix: missing numbers are not counted as low scores when the system tunes itself", () => {
  const j = { entries: [] };
  many(j, 25, { r: -1, screen: null, ema: null }); many(j, 12, { r: 1, screen: 9, ema: 2 });
  const c = proposeChange(j, { ...defaultLearning().params, avoidBands: ["late", "late-morning"] }, "2026-12-05"); // time-of-day rule out of the way
  assert.ok(!c || !["screenMin", "trendMarginPct"].includes(c.param), JSON.stringify(c));
});

// ---------- second review ----------
import { splitText } from "./telegram.mjs";
import { decideProposal, expireProposals } from "./wallet.mjs";

test("review 2: the 10 minutes start when the proposal is sent, not when the scan started", async () => {
  const wd = world(); const ctx = ctxFor(wd); ctx.clock = () => NOW + 240; // AI took 4 minutes
  await runScan(ctx);
  assert.equal(ctx.w.proposals.AAA.created, NOW + 240);
});

test("review 2: an approval tapped in time counts even if its run started late (waited behind a scan)", async () => {
  const wd = world(); const ctx = ctxFor(wd);
  await runScan(ctx);
  const id = ctx.w.proposals.AAA.id;
  const late = await runApprove({ ...ctx, nowSec: NOW + 780 }, `b1:ap|${id}|${NOW + 480}`); // tapped at 8 min, run at 13 min
  assert.ok(ctx.w.positions.AAA, late.lines.join("\n"));
});

test("review 2: a tap after 10 minutes is still too late; an old-style id without a tap time still works", () => {
  const mk = () => ({ cash: 10000, positions: {}, pending: {}, log: [], proposals: { AAA: { id: "AAA~1", entry: 100, stop: 98, target: 104, created: 1000, price: 100, qty: 5 } } });
  assert.match(decideProposal(mk(), "AAA~1", "approve", 100, 1800, D, { tapSec: 1700 }).text, /after 10 minutes/);
  assert.ok(decideProposal(mk(), "AAA~1", "approve", 100, 1300, D, {}).ok);
  // a tap time from the future or from before the proposal is ignored (the run time is used)
  assert.match(decideProposal(mk(), "AAA~1", "approve", 100, 1800, D, { tapSec: 5000 }).text, /after 10 minutes/);
});

test("review 2: a scan keeps a proposal 5 extra minutes so a queued approval still finds it", () => {
  const w = { proposals: { AAA: { id: "AAA~1", created: 1000 } } };
  assert.equal(expireProposals(w, 1000 + 700, 300).length, 0);
  assert.equal(expireProposals(w, 1000 + 900, 300).length, 1);
});

test("review 2: long Telegram messages are split at line breaks, nothing is cut off", () => {
  const lines = Array.from({ length: 300 }, (_, i) => `line ${i} ` + "x".repeat(30));
  const parts = splitText(lines.join("\n"));
  assert.ok(parts.length >= 3 && parts.every((p) => p.length <= 3900));
  assert.equal(parts.join("\n"), lines.join("\n"));
  const long = "y".repeat(9000); assert.equal(splitText(long).join(""), long);
  assert.deepEqual(splitText("short"), ["short"]);
});

// ---------- third review (found by running the real program end to end) ----------
test("review 3: journal ids are unique even for two entries in the same second", () => {
  const j = { entries: [] };
  const a = addEntry(j, { date: D, ts: NOW, symbol: "AAA", action: "BLOCKED" });
  const b = addEntry(j, { date: D, ts: NOW, symbol: "AAA", action: "PROPOSED" });
  assert.notEqual(a, b);
});

test("review 3: a trade sold by its stop keeps its best and worst price; equity is measured from the starting cash", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  await runScan(ctx);
  const p = ctx.w.positions.AAA;
  wd.data.bars5m = async () => [{ t: p.checkedTs + 300, o: p.entry, h: p.entry + 0.5, l: p.entry - 0.1, c: p.entry }, { t: p.checkedTs + 600, o: p.entry, h: p.entry, l: p.stop - 0.1, c: p.stop - 0.1 }];
  const c = await runClose({ ...ctx, nowSec: NOW + 900 });
  const e = ctx.journal.entries.find((x) => x.traded);
  assert.equal(e.outcome.why, "stop"); assert.ok(e.outcome.mfeR > 0 && e.outcome.maeR < -1, JSON.stringify(e.outcome));
  const eq = Number(c.lines.find((l) => l.startsWith("Equity")).match(/\(([-\d.]+)%/)[1]);
  assert.ok(eq < 0, c.lines.join("\n")); // the loss shows on day one (it used to say 0.00%)
  assert.ok(!c.lines.includes("No trades closed today."));
});

// ---------- fourth review (failure paths) ----------
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadLearning } from "./learn.mjs";
const tmp = (name) => path.join(os.tmpdir(), name); // works on Windows and Linux

test("review 4: damaged journal.json / learning.json never stop trading", () => {
  fs.writeFileSync(tmp("bad-l.json"), '{"params":{"minConfidence":"x","avoidBands":"open"},"history":null,"weights":[1,2],"lessons":"oops","trial":{"param":"bogus"},"records":5}');
  const L = loadLearning(tmp("bad-l.json"));
  assert.deepEqual([L.params.minConfidence, L.params.avoidBands, L.lessons, L.history, L.trial, L.records], [7, [], [], [], null, {}]);
  assert.equal(lessonsForJudge(L), "");
  fs.writeFileSync(tmp("bad-j.json"), '{"entries":[null,{"x":1},5,{"id":"a","symbol":"AAA","date":"2026-12-04"}]}');
  assert.equal(loadJournal(tmp("bad-j.json")).entries.length, 1);
});

test("review 4: one usage-limit event counts once even when parallel calls fail together", async () => {
  const s = freshState(D); const { ask } = makeAsk(s, async () => { throw new Error("usage limit reached"); });
  await Promise.allSettled([ask("a"), ask("b"), ask("c")]);
  assert.equal(s.aiLimitHits, 1);
});

test("review 4: without the morning run, the daily loss limit still counts a drop that already happened", async () => {
  const wd = world(); const w = fresh();
  w.positions.BBB = { qty: 40, entry: 50, stop: 40, initStop: 40, target: 60, date: D, agents: [], buyFee: 2.5, checkedTs: NOW - 600, sector: "Energy" };
  w.cash = 10000 - 2000 - 2.5; wd.quotes.BBB.price = 45;
  const ctx = ctxFor(wd, { auto: true, w, settings: { auto: true, risk: 1, loss: 1, trades: 5 } });
  const r = await runScan(ctx);
  assert.ok(ctx.state.halted, r.lines.join("\n")); assert.equal(ctx.settings.auto, false); assert.ok(!ctx.w.positions.AAA);
});

// ---------- learning v2 ----------
import { weightFor } from "./learn.mjs";
import { logRun } from "./journal.mjs";

test("v2: nothing is deleted, old skipped ideas move to the monthly archive", () => {
  const dir = tmp("hist-" + Date.now()); const j = { entries: [] };
  for (let i = 0; i < 1510; i++) addEntry(j, { date: "2026-12-04", ts: NOW + i, symbol: "S" + i, action: "BELOW_TREND" });
  trimJournal(j, dir);
  const arch = fs.readFileSync(path.join(dir, "journal-2026-12.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(arch.length, 10); assert.equal(arch[0].symbol, "S0"); assert.equal(j.archived, 10);
  logRun({ date: "2026-12-04", ny: "10:00", mode: "scan", text: "report" }, dir);
  assert.match(fs.readFileSync(path.join(dir, "runs-2026-12.jsonl"), "utf8"), /"mode":"scan".*"text":"report"/);
});

test("v2: every decision keeps its full detail: each agent's answer, the bear, the judge, the rules and numbers used", async () => {
  const wd = world(); const ctx = ctxFor(wd); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  await runScan(ctx);
  const d = ctx.journal.entries.find((e) => e.symbol === "AAA").detail;
  assert.equal(Object.keys(d.answers).length, 6); assert.equal(d.answers.momentum.action, "LONG"); assert.equal(d.answers.news.action, "NONE");
  assert.equal(d.bear, "bear"); assert.equal(d.judge.confidence, 8); assert.equal(d.market.stance, "SUPPORTS_LONG");
  assert.equal(d.rules.minConfidence, 7); assert.ok(Number.isFinite(d.facts.ema20) && Number.isFinite(d.facts.atr));
});

test("v2: agent pairs that work together, and weights per market view and time of day", () => {
  const j = { entries: [] };
  many(j, 20, { r: 1.2, votes: ["momentum", "volume"], band: "open" });
  many(j, 20, { r: -0.8, votes: ["momentum", "news"], band: "midday" });
  const b = buildLessons(j);
  assert.equal(b.combos[0].agents, "momentum + volume"); assert.equal(b.combos.at(-1).agents, "momentum + news");
  assert.ok(b.lines.some((l) => /Agents together momentum \+ volume: 20 trades/.test(l)));
  assert.equal(b.ctxWeights.momentum["time:open"], 1.5); assert.equal(b.ctxWeights.momentum["time:midday"], 0.5);
  const L = { ...defaultLearning(), ...b, startedAt: "2026-01-01" };
  assert.equal(weightFor(L, "momentum", { band: "open" }), 1.5);
  assert.equal(weightFor(L, "momentum", { band: "midday" }), 0.5);
  assert.equal(weightFor(L, "momentum", { band: "late" }), L.weights.momentum.long); // no record in this context: overall
  assert.equal(weightFor(L, "breakout", {}), 1);                                 // unknown agent: neutral
});

test("v2: every vote is graded by what the price did, so agents learn long before 20 trades (with a smaller effect)", () => {
  const j = { entries: [] };
  for (let i = 0; i < 40; i++) {
    addEntry(j, { date: D, ts: NOW + i, symbol: "G" + i, action: "PASS", price: 100, votes: ["breakout"] }); j.entries.at(-1).follow = { retClose: 2, done: true };
    addEntry(j, { date: D, ts: NOW + 100 + i, symbol: "B" + i, action: "PASS", price: 100, votes: ["levels"] }); j.entries.at(-1).follow = { retClose: -2, done: true };
  }
  const b = buildLessons(j);
  assert.equal(b.graded, 80); assert.deepEqual(b.votes.breakout, { n: 40, hit: 100, avgRet: 2 });
  assert.equal(b.weights.breakout.long, 1.25); assert.equal(b.weights.levels.long, 0.75); // capped at +-0.25 from votes alone
  assert.match(b.records.breakout, /of 40 LONG calls that were not traded, the price rose more than 0.5% by the close 100% of the time/);
});

test("v2: the scan uses the weight for today's market view and time of day", async () => {
  const wd = world(); const ctx = ctxFor(wd); ctx.journal = { entries: [] };
  ctx.learning = { ...defaultLearning(), startedAt: "2026-01-01", ctxWeights: { momentum: { "time:open": 0.5 }, volume: { "time:open": 0.5 } } }; // both weak in the morning
  const r = await runScan(ctx);
  assert.ok(!ctx.w.proposals?.AAA, r.lines.join("\n")); // 0.5 + 0.5 < 2 agents needed
  assert.equal(ctx.journal.entries.find((e) => e.symbol === "AAA").detail.support, 1);
});

// ---------- DATA.md ----------

test("DATA.md: one file with settings, wallet, learning, decisions with agent votes, trades", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  await runScan(ctx);
  const md = buildSnapshot({ w: ctx.w, settings: ctx.settings, state: ctx.state, journal: ctx.journal, learning: ctx.learning, date: D, now: "10:02", startCash: 10000, historyDir: tmp("no-history") }); // never the real history/
  for (const s of ["## Settings", "Auto-trade ON", "## Wallet", "## Open positions (1)", "- AAA:", "## Learning", "AAA TRADE · judge BUY 8", "agents: momentum LONG 8", "## Last trades", "BUY AAA"]) assert.ok(md.includes(s), s);
  assert.doesNotMatch(md, /NaN|undefined/);
});

// ---------- watchdog and key expiry ----------
import { overdueSlots, overdueText, expiryWarnings } from "./watchdog.mjs";
test("watchdog: a slot 25+ minutes overdue is reported once; weekends, holidays and done slots are not", () => {
  const now = (date, hm, weekday = "Fri") => ({ date, hm, min: toMin(hm), weekday });
  const st = { date: "2026-12-04", slotsDone: ["premarket", "scan-09:40", "scan-09:50", "scan-10:00", "scan-10:10", "scan-10:20"] };
  assert.deepEqual(overdueSlots(now("2026-12-04", "10:50"), st).map((s) => s.id), []);                  // 10:30 is only 20 min late
  assert.deepEqual(overdueSlots(now("2026-12-04", "10:56"), st).map((s) => s.id), ["scan-10:30"]);
  assert.deepEqual(overdueSlots(now("2026-12-04", "10:56"), st, new Set(["scan-10:30"])), []);          // reported once
  assert.deepEqual(overdueSlots(now("2026-12-04", "09:30"), { date: "2026-12-03", slotsDone: ["premarket"] }).map((s) => s.id), ["premarket"]); // yesterday's state
  assert.deepEqual(overdueSlots(now("2026-12-05", "12:00", "Sat"), null), []);
  assert.deepEqual(overdueSlots(now("2026-12-25", "12:00"), null), []);                                 // Christmas
  assert.ok(overdueSlots(now("2026-12-24", "13:20"), { date: "2026-12-24", slotsDone: [] }).some((s) => s.id === "close" && s.t === "12:50")); // half day
  assert.match(overdueText([{ id: "scan-10:30", mode: "scan", t: "10:30" }], "L"), /Missed: scan 10:30 NY did not run/);
});
test("keys: warnings 14 days ahead, and after expiry", () => {
  const e = { "cron token": "2027-01-02", "claude": "2027-12-01" };
  assert.deepEqual(expiryWarnings(e, "2026-12-04"), []);
  assert.match(expiryWarnings(e, "2026-12-25")[0], /cron token expires in 8 days \(2027-01-02\)/);
  assert.match(expiryWarnings(e, "2027-01-03")[0], /⛔ cron token EXPIRED/);
});

// ---------- app notifications ----------
import { notesFromRun, cleanSub, sendPush, encrypt, newKeys } from "./push.mjs";
import crypto from "node:crypto";
test("push: buys, sells, new proposals and the loss limit become notifications; nothing else does", () => {
  const before = { log: [{ type: "buy", symbol: "OLD" }], positions: {}, proposals: { KEEP: { id: "K~1" } } };
  const after = { log: [...before.log, { type: "buy", symbol: "AAA", qty: 19, price: 100.25 }, { type: "sell", symbol: "BBB", qty: 5, price: 50, pnl: -12.5, why: "stop" }],
    positions: { AAA: { stop: 99.6, target: 101.5 } }, proposals: { KEEP: { id: "K~1" }, CCC: { id: "C~2", qty: 3, entry: 40, stop: 39, target: 42 } } };
  const n = notesFromRun(before, after, { halted: true });
  assert.deepEqual(n.map((x) => x.title), ["🟢 Bought AAA", "❌ Sold BBB (stop)", "🟡 Trade proposal: CCC", "🛑 Daily loss limit reached"]);
  assert.match(n[0].body, /19 shares at \$100.25 · stop 99.6 · target 101.5/);
  assert.deepEqual(notesFromRun(after, after, {}), []); // a run that changed nothing sends nothing
});
test("push: only real https notification addresses with both keys are accepted", () => {
  const p = crypto.createECDH("prime256v1"); p.generateKeys();
  const ok = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: p.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") }, extra: "x" };
  assert.deepEqual(Object.keys(cleanSub(ok)), ["endpoint", "keys"]);
  for (const bad of [{ ...ok, endpoint: "http://x/y" }, { ...ok, endpoint: "javascript:alert(1)" }, { ...ok, keys: { p256dh: "short", auth: ok.keys.auth } }, null]) assert.throws(() => cleanSub(bad));
});
test("push: sends a signed, encrypted message; a phone that dropped its address is reported; no key = nothing sent", async () => {
  const p = crypto.createECDH("prime256v1"); p.generateKeys(); const k = newKeys();
  const sub = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: p.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") } };
  const calls = [];
  const fetcher = async (url, o) => { calls.push(o); return { ok: true, status: 201 }; };
  const r = await sendPush({ title: "t", body: "b" }, { subs: [sub], publicKey: k.publicKey, privateKey: k.privateKey, fetcher });
  assert.equal(r.sent, 1); assert.equal(calls[0].headers["Content-Encoding"], "aes128gcm"); assert.match(calls[0].headers.Authorization, /^vapid t=.+, k=/);
  assert.ok(calls[0].body.length > 86);
  const g = await sendPush({ title: "t" }, { subs: [sub], publicKey: k.publicKey, privateKey: k.privateKey, fetcher: async () => ({ ok: false, status: 410 }) });
  assert.deepEqual(g.gone, [sub.endpoint]);
  assert.equal((await sendPush({ title: "t" }, { subs: [sub], publicKey: k.publicKey, privateKey: "", fetcher })).skipped, true);
});

// ---------- problem notifications ----------
import { detectIssues, dueIssues } from "./issues.mjs";
test("issues: each kind of problem is recognized from the run", () => {
  const keys = (t, o) => detectIssues(t, o).map((i) => i.key);
  assert.deepEqual(keys("all fine", { mode: "scan", slot: "scan-10:00" }), []);
  assert.deepEqual(keys("", { aiHit: true }), ["ai-limit"]);
  assert.deepEqual(keys("AAA: exit check FAILED, HTTP 500"), ["exits"]);
  assert.deepEqual(keys("A: FAILED, x\nB: FAILED, x\nC: trend check FAILED (x)"), ["yahoo-data"]);
  assert.deepEqual(keys("SPY: FAILED, HTTP 404"), ["yahoo-data"]);
  assert.deepEqual(keys("Data: snapshot failed (no crumb from Yahoo (HTTP 401)) · x", { mode: "scan" }), ["yahoo-snapshot"]);
  assert.deepEqual(keys("No fresh market data (market closed or data delayed)", { mode: "scan", slot: "scan-10:00" }), ["data-stale"]);
  assert.deepEqual(keys("No fresh market data (market closed or data delayed)", { mode: "scan", slot: "manual" }), []); // a manual scan at night is fine
  assert.deepEqual(keys("S&P 500 pick failed (only 3 of 500 stocks loaded). Using the fixed list today."), ["ai-errors"]);
  assert.deepEqual(keys("", { telegramErrors: ["Telegram sendMessage: Unauthorized"], pushErrors: ["HTTP 500"], expiry: ["⚠️ x expires in 3 days"] }), ["telegram", "push", "keys"]);
});
test("issues: the same kind of problem is reported at most once every 3 hours", () => {
  const st = {}, i = [{ key: "ai-limit" }, { key: "telegram" }];
  assert.equal(dueIssues(st, i, 1000).length, 2);
  assert.equal(dueIssues(st, i, 1000 + 3600).length, 0);
  assert.equal(dueIssues(st, [{ key: "exits" }], 1000 + 3600).length, 1); // a new kind still goes out
  assert.equal(dueIssues(st, i, 1000 + 3 * 3600).length, 2);
});

// ---------- 🌐 market-wide premarket movers ----------
import { qualifies, pickGlobal, findPremarketMovers, screenerBody, GLOBAL, reasonFor } from "./global.mjs";
import { bySource } from "./learn.mjs";
const T0 = 1796383000;
const gq = (o = {}) => ({ symbol: "XYZ", quoteType: "EQUITY", exchange: "NMS", preMarketChangePercent: 6.2, preMarketPrice: 42, preMarketTime: T0 - 60,
  averageDailyVolume3Month: 3e6, marketCap: 8e9, firstTradeDateMilliseconds: (T0 - 900 * 86400) * 1000, ...o });
test("🌐 every rule: gap +3% to +15%, price, volume, market cap, NYSE/NASDAQ, no ETFs, fresh price, a year of history", () => {
  assert.equal(qualifies(gq(), T0).ok, true);
  const why = (o) => qualifies(gq(o), T0).why;
  assert.match(why({ preMarketChangePercent: 2.9 }), /outside 3-15/);
  assert.match(why({ preMarketChangePercent: 15.1 }), /outside 3-15/);   // big news spikes are left out
  assert.match(why({ preMarketChangePercent: -6 }), /outside/);          // down-gappers too (the system only buys)
  assert.equal(qualifies(gq({ preMarketChangePercent: 3 }), T0).ok, true); assert.equal(qualifies(gq({ preMarketChangePercent: 15 }), T0).ok, true);
  assert.match(why({ preMarketPrice: 9.99 }), /price/);
  assert.match(why({ averageDailyVolume3Month: 9e5, averageDailyVolume10Day: 0 }), /average volume/);
  assert.match(why({ marketCap: 1.9e9 }), /market cap/);
  assert.match(why({ exchange: "PNK" }), /exchange/); assert.match(why({ exchange: "ASE" }), /exchange/);
  assert.match(why({ quoteType: "ETF" }), /not a stock/);
  assert.match(why({ preMarketTime: T0 - 4 * 3600 }), /old/);
  assert.match(why({ firstTradeDateMilliseconds: (T0 - 100 * 86400) * 1000 }), /less than a year/);
  assert.match(why({ preMarketChangePercent: undefined }), /no premarket price/);
});
test("🌐 the pick: at most 5, biggest gaps first, yesterday's stay if they still qualify, today's S&P list excluded", () => {
  const qs = [["A", 4], ["B", 14], ["C", 9], ["D", 3.5], ["E", 12], ["F", 7], ["G", 20], ["SPYX", 10]].map(([s, g]) => gq({ symbol: s, preMarketChangePercent: g }));
  const p = pickGlobal(qs, { exclude: ["SPYX"], previous: ["A"], nowSec: T0 });
  assert.deepEqual(p.map((x) => x.q.symbol), ["A", "B", "E", "C", "F"]); // A stays (kept), then by gap; G (20%) and SPYX out
  assert.equal(p[0].kept, true);
});
test("🌐 finding them: the screener first; if it fails, the most liquid stocks one by one; every stock re-checked here", async () => {
  const sessFetch = (screener) => async (url, o = {}) => {
    if (url.includes("fc.yahoo.com")) { const h = new Headers(); h.append("set-cookie", "A3=x"); return { ok: false, status: 404, headers: h, text: async () => "" }; }
    if (url.includes("getcrumb")) return { ok: true, status: 200, text: async () => "crumb" };
    if (url.includes("/v7/finance/quote")) return { ok: true, status: 200, json: async () => ({ quoteResponse: { result: [gq({ symbol: "OLD", preMarketChangePercent: 5 })] } }) };
    if (url.includes("/v1/finance/screener")) return screener(JSON.parse(o.body), url);
  };
  const seen = [];
  const okA = sessFetch((body, url) => { seen.push(body.sortField); assert.match(url, /crumb=crumb/);
    return { ok: true, json: async () => ({ finance: { result: [{ quotes: [gq({ symbol: "UP", preMarketChangePercent: 8 }), gq({ symbol: "ETF1", quoteType: "ETF", preMarketChangePercent: 9 }), gq({ symbol: "SPIKE", preMarketChangePercent: 40 })] }] } }) }; });
  const a = await findPremarketMovers({ fetcher: okA, previous: ["OLD"], nowSec: T0 });
  assert.equal(a.way, "A"); assert.deepEqual(a.picks.map((x) => x.q.symbol), ["OLD", "UP"]); assert.deepEqual(seen, ["full_day_change_percent"]);
  const failA = sessFetch((body) => body.sortField === "full_day_change_percent" ? { ok: false, status: 400 }
    : { ok: true, json: async () => ({ finance: { result: [{ quotes: body.offset === 0 ? [gq({ symbol: "LIQ", preMarketChangePercent: 4 })] : [] }] } }) });
  const b = await findPremarketMovers({ fetcher: failA, nowSec: T0 });
  assert.equal(b.way, "B"); assert.deepEqual(b.picks.map((x) => x.q.symbol), ["LIQ"]); assert.match(b.note, /way A failed \(screener HTTP 400\)/);
  const body = screenerBody("full_day_change_percent");
  assert.ok(JSON.stringify(body.query).includes('"exchange","NYQ"') && JSON.stringify(body.query).includes("intradaymarketcap"));
});
test("🌐 reason in the brief: gap and earnings if just reported or today", () => {
  assert.equal(reasonFor(gq({ earningsTimestamp: T0 - 10 * 3600 }), 6.2, T0, "Beats estimates"), "premarket +6.2% · earnings just reported · Beats estimates");
  assert.equal(reasonFor(gq({ earningsTimestamp: T0 - 30 * 86400 }), 6.2, T0, ""), "premarket +6.2%");
});
test("🌐 in the scans: marked in the report, recorded with its own source, and reported separately", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  ctx.today = { ...ctx.today, global: ["AAA"] };
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /AAA🌐/.test(l)), r.lines.join("\n"));
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA");
  assert.equal(e.global, true); assert.equal(e.source, "🌐 market-wide");
  e.outcome = { date: D, r: 1.5 };
  assert.deepEqual(bySource(ctx.journal), ["morning list: no trades", "🌐 market-wide: 1 trade, 100% wins, average +1.5R", "🔥 hot movers: no trades"]);
});

// ---------- live value of open positions and the "Today" numbers ----------
import { equity, openPnl, markPositions, checkExit, tryOrder } from "./wallet.mjs";
const r2t = (x) => Math.round(x * 100) / 100;
test("live value: a scan saves each position's price and time; value, open P&L and R use it", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  ctx.state.dayStartEquity = 10000;
  await runScan(ctx);
  const p = ctx.w.positions.AAA;
  assert.ok(p && p.last === p.entry && Number.isFinite(p.lastTs), "a new position starts at its buy price");
  const risk = p.entry - p.initStop;
  wd.quotes.AAA.price = r2t(p.entry + risk); wd.quotes.AAA.time = NOW + 540; // +1R
  const r = await runScan({ ...ctx, nowSec: NOW + 600 });
  assert.equal(p.last, wd.quotes.AAA.price); assert.equal(p.lastTs, NOW + 540);
  const o = openPnl(p);
  assert.ok(Math.abs(o.r - 1) < 0.02, JSON.stringify(o));
  assert.equal(o.usd, r2t((p.last - p.entry) * p.qty - p.buyFee));
  assert.equal(equity(ctx.w), r2t(ctx.w.cash + p.qty * p.last));
  assert.ok(r.lines.some((l) => /^Open: AAA \+[\d.]+\$ \(\+1(\.0\d?)?R\)/.test(l)), r.lines.join("\n"));
  const m = ctx.state.mark;
  assert.equal(m.equity, equity(ctx.w)); assert.equal(m.dayPct, r2t(((m.equity - 10000) / 10000) * 100));
});
test("live value: a missing price keeps the last saved one, never the buy price", () => {
  const w = fresh(); w.cash = 9000; w.positions.X = { qty: 10, entry: 100, initStop: 95, stop: 95, buyFee: 2.5, last: 104, lastTs: 5 };
  assert.equal(equity(w, {}), 10040);
  markPositions(w, { X: { price: NaN } }, 9); assert.equal(w.positions.X.last, 104); assert.equal(w.positions.X.lastTs, 5);
  markPositions(w, { X: { price: 101, time: 7 } }, 9); assert.deepEqual([w.positions.X.last, w.positions.X.lastTs], [101, 7]);
  assert.deepEqual(openPnl(w.positions.X), { usd: 7.5, r: 0.2 });
  assert.deepEqual(openPnl({ qty: 1, entry: 10, stop: 10, initStop: 10 }), { usd: 0, r: null }); // no risk: R unknown, never a crash
});
test("today: the daily loss limit uses the same live value the app shows", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  ctx.state.dayStartEquity = 10000;
  ctx.w.cash = 5000; ctx.w.positions.AAA = { qty: 50, entry: 100, stop: 90, initStop: 90, target: 120, buyFee: 2.5, checkedTs: NOW, date: D, sector: "Tech", last: 100, lastTs: NOW - 600 };
  wd.quotes.AAA.price = 95.5; // 50 x -4.5 = -225, plus 2.5 fee spent = -2.25% of the day start
  const r = await runScan(ctx);
  assert.equal(ctx.state.halted, true); assert.equal(ctx.state.mark.dayPct, -2.25);
  assert.ok(r.lines.some((l) => /🛑 Daily loss limit: down 2\.25%/.test(l)), r.lines.join("\n"));
});

// ---------- one row per trade: the sell row carries the whole trade ----------
test("trade rows: the sell row has entry, first stop, R, time held, exit and source", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  ctx.today.global = ["AAA"]; // as if AAA were a 🌐 pick this morning
  await runScan(ctx);
  const p = ctx.w.positions.AAA, buy = ctx.w.log.find((x) => x.type === "buy");
  assert.deepEqual([p.src, buy.src, buy.ts, buy.jid], ["global", "global", p.openTs, p.jid]);
  const risk = p.entry - p.initStop;
  wd.quotes.AAA.price = r2t(p.entry + 0.5 * risk); wd.quotes.AAA.time = NOW + 3600;
  await runClose({ ...ctx, nowSec: NOW + 3700 });
  const s = ctx.w.log.find((x) => x.type === "sell");
  assert.equal(s.exit, "close"); assert.equal(s.src, "global"); assert.equal(s.entry, p.entry); assert.equal(s.initStop, p.initStop);
  assert.equal(s.ts, NOW + 3600); assert.equal(s.heldMin, Math.round((NOW + 3600 - p.openTs) / 60));
  assert.ok(Math.abs(s.r - 0.5) < 0.05, String(s.r)); assert.equal(s.jid, p.jid);
});
test("trade rows: a stop hit after the stop was moved to the entry is a breakeven exit", () => {
  const w = fresh(); w.cash = 9000;
  w.positions.X = { qty: 10, entry: 100, stop: 100, initStop: 96, target: 110, buyFee: 2.5, checkedTs: 0, openTs: 0, src: "hot" };
  checkExit(w, "X", [{ t: 600, o: 100.5, h: 101, l: 99.9, c: 100 }], D);
  const s = w.log.at(-1);
  assert.deepEqual([s.exit, s.why, s.src, s.heldMin], ["breakeven", "stop", "hot", 10]);
  assert.ok(Math.abs(s.r) < 0.02);
  w.positions.Y = { qty: 10, entry: 100, stop: 96, initStop: 96, target: 110, buyFee: 2.5, checkedTs: 0 };
  checkExit(w, "Y", [{ t: 60, o: 99, h: 99, l: 95, c: 95 }], D);
  assert.deepEqual([w.log.at(-1).exit, w.log.at(-1).src, w.log.at(-1).heldMin], ["stop", "morning", null]); // an old position without a start time
});

// ---------- earnings: no new position before a report (dates from Yahoo's quote) ----------
import { earningsInfo, earningsSoon, earningsText, nySec, nextSession } from "./earnings.mjs";
const FRI = "2026-12-04", NOW_FRI = nySec(FRI, "07:11");
const yq = (ts, start = ts, end = start) => ({ earnTs: ts, earnStart: start, earnEnd: end });
test("earnings: real Yahoo answers from this morning", () => {
  // AAPL: reported Nov 2, next Jan 28 · LULU: Tue Dec 8 after the close · DOCU: reported yesterday after the close, next in March
  assert.equal(earningsSoon(earningsInfo(yq(1793653200, 1801170000)), NOW_FRI, FRI), null);
  assert.equal(earningsSoon(earningsInfo(yq(1796763600)), NOW_FRI, FRI), null);
  const docu = earningsInfo(yq(1796331600, 1805227200));
  assert.deepEqual(docu, { last: 1796331600, next: 1805227200 });
  assert.equal(earningsSoon(docu, NOW_FRI, FRI), null);
  assert.match(earningsText(docu, NOW_FRI), /just reported 12-03 16:00; next report 2027-03-16 after the close/);
  assert.equal(earningsInfo({}), null);
});
test("earnings: tonight, before the next open (over a weekend and a holiday) are skipped; after the next open is fine", () => {
  const at = (d, hm) => earningsInfo(yq(nySec(d, hm)));
  const t10 = nySec(FRI, "10:00");
  assert.equal(earningsSoon(at(FRI, "16:05"), t10, FRI), "reports tonight after the close");
  assert.equal(earningsSoon(at(FRI, "11:00"), t10, FRI), "reports today at 11:00");
  assert.equal(earningsSoon(at(FRI, "08:30"), t10, FRI), null); // already happened this morning
  assert.equal(earningsSoon(at("2026-12-07", "08:30"), t10, FRI), "reports 12-07 before the open"); // Monday before the open
  assert.equal(earningsSoon(at("2026-12-07", "16:00"), t10, FRI), null);
  assert.equal(nextSession("2026-12-24"), "2026-12-28"); // Christmas and the weekend skipped
  assert.equal(earningsSoon(at("2026-12-28", "07:00"), nySec("2026-12-24", "10:00"), "2026-12-24"), "reports 12-28 before the open");
});
test("earnings: a date without a time: today is allowed only if the last report is today; next session is skipped", () => {
  const t10 = nySec(FRI, "10:00"), midnight = nySec(FRI, "00:00");
  assert.equal(earningsSoon(earningsInfo(yq(midnight)), t10, FRI), "reports today, time not given");
  // Yahoo already moved on to the next report: today's (date-only) report was the last one -> it happened
  assert.equal(earningsSoon(earningsInfo(yq(midnight, nySec("2027-03-05", "00:00"))), t10, FRI), null);
  assert.equal(earningsSoon(earningsInfo(yq(nySec("2026-12-07", "00:00"))), t10, FRI), "reports 12-07, time not given (may be before the open)");
  assert.equal(earningsSoon(earningsInfo(yq(nySec("2026-12-08", "00:00"))), t10, FRI), null);
});
test("earnings: the scan skips such a stock before any AI call, says why, and the gate blocks it too", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  Object.assign(wd.quotes.AAA, yq(nySec(D, "16:10"))); // after today's close (the test clock is earlier than that)
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /📅 Earnings soon, skipped: AAA \(reports tonight after the close\)/.test(l)), r.lines.join("\n"));
  assert.ok(!ctx.w.positions.AAA); assert.ok(!wd.prompts.some((p) => p.includes('"symbol":"AAA"')));
  assert.match(tryOrder(fresh(), { symbol: "X", price: 100, atr: 2, earnSoon: "reports tonight after the close" }, { action: "BUY", confidence: 9, entry: 100, stop: 98, target: 105, independent: 2 }, D), /blocked, earnings soon \(reports tonight/);
});
test("earnings: a Yahoo date replaces the backup list; the backup still works when Yahoo has none", () => {
  const v = { action: "BUY", confidence: 9, entry: 100, stop: 98, target: 105, independent: 2 };
  RULES.earnings.ZZZ = D;
  assert.match(tryOrder(fresh(), { symbol: "ZZZ", price: 100, atr: 2 }, v, D), /blocked, earnings$/);
  assert.match(tryOrder(fresh(), { symbol: "ZZZ", price: 100, atr: 2, earn: { last: 1, next: 2e9 }, earnSoon: null }, v, D), /ORDER/);
  delete RULES.earnings.ZZZ;
});
test("🌐 earnings: already reported (the gap's reason) is picked; reporting tonight is skipped and listed", () => {
  const T = nySec(FRI, "07:30");
  const base = (sym, e) => gq({ symbol: sym, preMarketTime: T - 60, earningsTimestamp: e[0], earningsTimestampStart: e[1], earningsTimestampEnd: e[1] });
  const skipped = [];
  const picks = pickGlobal([base("DONE", [nySec(FRI, "06:45"), nySec("2027-03-04", "06:45")]), base("TONITE", [nySec(FRI, "16:10"), nySec(FRI, "16:10")])], { nowSec: T, skipped });
  assert.deepEqual(picks.map((p) => p.q.symbol), ["DONE"]);
  assert.deepEqual(skipped.map((x) => [x.symbol, x.why]), [["TONITE", "reports tonight after the close"]]);
  assert.match(reasonFor(picks[0].q, picks[0].gap, T, ""), /earnings just reported/);
});

// ---------- near misses: information only ----------
import { addNearMiss, gradeNearMisses, nearLines, standardPlan, NEAR } from "./nearmiss.mjs";
test("near misses: one point short of the screen is saved with a standard plan and graded at the close (target hit)", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning(); ctx.learning.params.screenMin = 6;
  const r = await runScan(ctx);
  const i = ctx.w.near.items.find((x) => x.symbol === "BBB");
  assert.ok(i, JSON.stringify(ctx.w.near)); assert.equal(i.stage, "screen"); assert.equal(i.check, "screen score 5 (needs 6)");
  assert.deepEqual([i.entry, i.stop, i.target, i.plan], [50, 48.5, 53, "standard"]); // ATR 2: stop 0.75 ATR, target 2R
  assert.ok(r.lines.some((l) => /🎯 Near misses: BBB \(screen score 5 \(needs 6\)\)/.test(l)), r.lines.join("\n"));
  assert.ok(!ctx.w.near.items.some((x) => x.symbol === "SPY"));
  await runScan({ ...ctx, nowSec: NOW + 600 }); // the next scan does not repeat it
  assert.equal(ctx.w.near.items.filter((x) => x.symbol === "BBB").length, 1);
  const before = JSON.stringify(ctx.learning.params);
  wd.data.bars5m = async (sym) => sym === "BBB" ? [{ t: i.ts + 300, o: 50, h: 51, l: 49.8, c: 50.5 }, { t: i.ts + 600, o: 50.5, h: 53.2, l: 50.4, c: 53 }] : [];
  const c = await runClose({ ...ctx, nowSec: NOW + 3600 });
  assert.deepEqual([i.status, i.result, i.r], ["done", "target", 2]);
  assert.ok(c.lines.some((l) => /🎯 Near misses today: 1 · would have won 1, lost 0 · average \+2R/.test(l)), c.lines.join("\n"));
  assert.ok(c.lines.some((l) => /- BBB: screen score 5 \(needs 6\) → hit target \+2R/.test(l)));
  assert.ok(c.lines.some((l) => /All near misses so far: 1 · would have won 100% \/ lost 0% .*thresholds unchanged/.test(l)));
  assert.equal(JSON.stringify(ctx.learning.params), before, "near misses never change what was learned");
});
test("near misses: judge confidence one point short keeps the judge's plan; a far miss is not saved", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning(); ctx.learning.params.minConfidence = 9;
  await runScan(ctx);
  const i = ctx.w.near.items.find((x) => x.symbol === "AAA");
  assert.deepEqual([i.stage, i.check, i.entry, i.stop, i.target, i.plan], ["judge", "judge confidence 8 (needs 9)", 100, 98.5, 103.5, "judge"]);
  const wd2 = world(); const c2 = ctxFor(wd2, { auto: true }); c2.journal = { entries: [] }; c2.learning = defaultLearning(); c2.learning.params.minConfidence = 9;
  wd2.base = async (p, m) => p.includes("You are the judge") ? JSON.stringify({ action: "BUY", confidence: 6, entry: 100, stop: 98.5, target: 103.5, independent: 2, reason: "x" }) : wd.base(p, m);
  const c2b = ctxFor(wd2, { auto: true }); c2b.journal = { entries: [] }; c2b.learning = c2.learning;
  await runScan(c2b);
  assert.ok(!(c2b.w.near?.items || []).some((x) => x.symbol === "AAA" && x.stage === "judge"), "6 vs 9 is not a near miss");
});
test("near misses: one agent short uses that agent's levels", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  const base = wd.base;
  wd.base = async (p, m) => (p.includes('"symbol":"HOT"') && p.includes("momentum and trend")) ? JSON.stringify({ action: "LONG", confidence: 7, evidence: ["e"], entry: 41, stop: 40, target: 43, invalidation: "x" }) : base(p, m);
  const c = ctxFor(wd, { auto: true }); c.journal = { entries: [] }; c.learning = ctx.learning;
  await runScan(c);
  const i = c.w.near.items.find((x) => x.symbol === "HOT");
  assert.ok(i, JSON.stringify(c.w.near)); assert.equal(i.stage, "agents"); assert.match(i.check, /agents for it 1 \(needs 2\)/);
  assert.deepEqual([i.entry, i.stop, i.target, i.plan, i.src], [41, 40, 43, "agent", "hot"]);
});
test("near misses: stop is checked first in a bar; flat by the close; no data; old days expire; at most 5 per scan", () => {
  const w = fresh(), D2 = "2026-12-04", plan = { entry: 100, stop: 98, target: 104, from: "standard" };
  const cnt = { n: 0 };
  for (const s of ["A", "B", "C", "D", "E", "F"]) addNearMiss(w, { date: D2, ts: 100, symbol: s, stage: "screen", check: "x", plan }, cnt);
  assert.equal(w.near.items.length, NEAR.perScan);
  addNearMiss(w, { date: "2026-12-03", ts: 1, symbol: "OLD", stage: "screen", check: "x", plan });
  assert.equal(addNearMiss(w, { date: D2, ts: 1, symbol: "A", stage: "judge", check: "y", plan }), false, "one per symbol per day");
  assert.equal(addNearMiss(w, { date: D2, ts: 1, symbol: "Z", stage: "judge", check: "y", plan: { entry: 100, stop: 101, target: 104 } }), false, "a broken plan is not saved");
  gradeNearMisses(w, D2, { A: [{ t: 200, o: 100, h: 104.5, l: 97.5, c: 100 }], B: [{ t: 200, o: 100, h: 101, l: 99, c: 101 }], C: [{ t: 50, o: 1, h: 1, l: 1, c: 1 }], D: [{ t: 200, o: 100, h: 104, l: 99, c: 104 }] });
  const by = Object.fromEntries(w.near.items.map((i) => [i.symbol, i]));
  assert.deepEqual([by.A.result, by.A.r], ["stop", -1]); // both in one bar: the stop counts
  assert.deepEqual([by.B.result, by.B.r], ["flat", 0.5]);
  assert.deepEqual([by.C.result, by.C.r], ["flat", 0]); // no bar after it
  assert.deepEqual([by.D.result, by.D.r], ["target", 2]);
  assert.equal(by.E.status, "nodata"); assert.equal(by.OLD.status, "expired");
  assert.deepEqual(w.near.totals.screen, { n: 4, won: 2, lost: 1, sumR: 1.5 });
  assert.match(nearLines(w, D2).at(-1), /All near misses so far: 4 · would have won 50% \/ lost 25% · average \+0.38R/);
  assert.equal(standardPlan(0, 2), null);
});

// ---------- full review fixes ----------
import { proposalText } from "./day.mjs";
import { toGics, fetchSector } from "./global.mjs";
test("review: the 🎯 line is in the report even when the market veto stops the scan, and appears once", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning(); ctx.learning.params.screenMin = 6;
  ctx.state.market = { stance: "AGAINST_LONG", reason: "weak", ts: NOW };
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /Market veto/.test(l)), r.lines.join("\n"));
  assert.equal(r.lines.filter((l) => /🎯 Near misses: BBB/.test(l)).length, 1, r.lines.join("\n"));
  const ctx2 = ctxFor(world(), { auto: true }); ctx2.journal = { entries: [] }; ctx2.learning = defaultLearning(); ctx2.learning.params.screenMin = 6;
  const r2 = await runScan(ctx2); // the normal path still shows it exactly once
  assert.equal(r2.lines.filter((l) => /🎯 Near misses/.test(l)).length, 1, r2.lines.join("\n"));
});
test("review: a 🌐 proposal says it is a market-wide mover", () => {
  const p = { entry: 10, stop: 9.5, target: 11, qty: 10, reason: "r", global: true };
  assert.match(proposalText("XYZ", p), /🌐 market-wide/);
  assert.doesNotMatch(proposalText("XYZ", { ...p, global: false }), /🌐/);
});
test("review: 🌐 sectors use the S&P names, so the one-per-sector rule sees them", async () => {
  assert.equal(toGics("Technology"), "Information Technology"); assert.equal(toGics("Healthcare"), "Health Care");
  assert.equal(toGics("Financial Services"), "Financials"); assert.equal(toGics("Consumer Cyclical"), "Consumer Discretionary");
  assert.equal(toGics("Consumer Defensive"), "Consumer Staples"); assert.equal(toGics("Basic Materials"), "Materials");
  assert.equal(toGics("Energy"), "Energy"); assert.equal(toGics(""), null); assert.equal(toGics(undefined), null);
  const fetcher = async (url) => ({ ok: true, json: async () => ({ quoteSummary: { result: [{ assetProfile: { sector: url.includes("DOCU") ? "Technology" : undefined } }] } }) });
  assert.equal(await fetchSector("DOCU", { fetcher, sess: { crumb: "c", cookie: "k" } }), "Information Technology");
  assert.equal(await fetchSector("ZZZ", { fetcher, sess: { crumb: "c", cookie: "k" } }), null);
  await assert.rejects(fetchSector("X", { fetcher: async () => ({ ok: false, status: 404 }), sess: { crumb: "c", cookie: "k" } }), /sector HTTP 404/);
});
import { tg } from "./telegram.mjs";
test("review: Telegram retries a network blip and a 429, but not a refusal", async () => {
  const sleep = async () => {};
  let n = 0;
  const flaky = async () => { n++; if (n === 1) throw new TypeError("fetch failed"); if (n === 2) return { status: 429, json: async () => ({ ok: false, error_code: 429, description: "Too Many Requests: retry after 1", parameters: { retry_after: 1 } }) }; return { status: 200, json: async () => ({ ok: true, result: { message_id: 5 } }) }; };
  assert.deepEqual(await tg("sendMessage", { text: "x" }, { fetcher: flaky, sleep }), { message_id: 5 }); assert.equal(n, 3);
  let m = 0;
  const refused = async () => { m++; return { status: 400, json: async () => ({ ok: false, error_code: 400, description: "Bad Request: chat not found" }) }; };
  await assert.rejects(tg("sendMessage", { text: "x" }, { fetcher: refused, sleep }), /chat not found/); assert.equal(m, 1);
  const down = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(tg("sendMessage", {}, { fetcher: down, sleep }), /Telegram sendMessage: fetch failed/);
});

// ---------- every agent's vote and reason, kept with the deal ----------
import { compactVotes, votesLine } from "./day.mjs";

test("votes: a proposal carries all six agents (for and against, with reasons), the bear and the judge; they follow the trade", async () => {
  const wd = world(); const base = wd.base;
  wd.base = async (p, m) => {
    const r = await base(p, m);
    if (p.includes('"symbol":"AAA"') && p.includes('"action":"LONG" or "NONE"')) { const o = JSON.parse(r); o.why = o.action === "LONG" ? "מגמה חזקה" : "אין סיבה"; return JSON.stringify(o); }
    return r;
  };
  const ctx = ctxFor(wd); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  const r = await runScan(ctx);
  const v = ctx.w.proposals.AAA.votes;
  assert.ok(v, r.lines.join("\n"));
  assert.equal(Object.keys(v.agents).length, 6);
  assert.deepEqual(Object.entries(v.agents).filter(([, x]) => x.vote).map(([a]) => a).sort(), ["momentum", "volume"]);
  assert.equal(v.agents.momentum.why, "מגמה חזקה"); assert.equal(v.agents.news.why, "אין סיבה"); assert.equal(v.agents.news.vote, false);
  assert.equal(v.bear, "bear"); assert.deepEqual([v.judge.action, v.judge.confidence], ["BUY", 8]); assert.equal(v.needed, RULES.minAgree);
  const tgText = r.alerts.find((a) => a.proposal === "AAA").text;
  assert.match(tgText, /For \(2\/6\): momentum, volume · Against: /); assert.match(tgText, /reason: in the app/);
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA"); assert.equal(e.detail.answers.news.why, "אין סיבה");
  await runApprove({ ...ctx, nowSec: NOW + 60 }, `b1:ap|${ctx.w.proposals.AAA.id}|${NOW + 30}`);
  assert.equal(ctx.w.positions.AAA.votes.agents.momentum.why, "מגמה חזקה");
  assert.equal(ctx.w.log.find((x) => x.type === "buy" && x.symbol === "AAA").votes.judge.confidence, 8);
  const md = buildSnapshot({ w: ctx.w, settings: ctx.settings, state: ctx.state, journal: ctx.journal, learning: ctx.learning, date: D, now: "10:05", startCash: 10000, historyDir: "/nonexistent" });
  assert.match(md, /- news: אין סיבה/);
});
test("votes: a verdict reused from the last 30 minutes still has its votes; an auto trade keeps them", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  await runScan(ctx);
  assert.equal(Object.keys(ctx.w.positions.AAA.votes.agents).length, 6);
  assert.ok(ctx.state.memory.AAA.decision.votes.agents.momentum.vote);
});
test("votes: compact form and the Telegram line handle failed agents and missing data", () => {
  assert.equal(compactVotes(null), null); assert.equal(votesLine(null), "");
  const v = compactVotes({ answers: { a: { action: "LONG", vote: true, confidence: 8, why: "x", evidence: ["1", "2", "3", "4"] }, b: { failed: true }, c: { action: "NONE", confidence: 2 } }, support: 1, bear: null, judge: null }, 2);
  assert.deepEqual(v.agents.a.evidence, ["1", "2", "3"]); assert.equal(v.agents.c.vote, false); assert.equal(v.judge, null);
  assert.equal(votesLine(v), "For (1/3): a · Against: c · No answer: b");
});

// ---------- market veto with the relative-strength exception ----------
const against = (wd, opts = {}) => { const ctx = ctxFor(wd, opts); ctx.journal = { entries: [] }; ctx.learning = defaultLearning(); ctx.state.market = { stance: "AGAINST_LONG", reason: "weak", ts: NOW }; return ctx; };
test("veto: on an AGAINST_LONG day ordinary stocks are stopped and recorded (no agents called)", async () => {
  const wd = world(); const ctx = against(wd); // AAA +2.04% from open, SPY +0.29%: beats SPY by 1.76% only
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /Market veto: no new buys \(no stock beats SPY by 3%\+ since the open\)/.test(l)), r.lines.join("\n"));
  assert.equal(wd.prompts.filter((p) => p.includes('"action":"LONG" or "NONE"')).length, 0, "method agents not called");
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA" && x.action === "MARKET_VETO");
  assert.ok(e, JSON.stringify(ctx.journal.entries)); assert.match(e.gate, /market against longs, \+1\.75% vs SPY \(needs \+3%\)/); assert.equal(e.market, "AGAINST_LONG");
  await runScan({ ...ctx, nowSec: NOW + 600 }); // recorded once a day
  assert.equal(ctx.journal.entries.filter((x) => x.symbol === "AAA" && x.action === "MARKET_VETO").length, 1);
});
test("veto: a stock beating SPY by 3%+ still goes to the agents; the judge is told; the trade is tagged against the market", async () => {
  const wd = world(); wd.quotes.AAA.open = 96; // +4.17% from open vs SPY +0.29% -> +3.88%
  const ctx = against(wd, { auto: true });
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /Market veto, except strong stocks: AAA \+3\.88% vs SPY \(judge needs 8\)/.test(l)), r.lines.join("\n"));
  const judge = wd.prompts.find((p) => p.includes("You are the judge"));
  assert.match(judge, /MARKET: AGAINST_LONG/); assert.match(judge, /beats SPY by 3\.88% since the open/);
  const p = ctx.w.positions.AAA; assert.ok(p, r.lines.join("\n")); assert.equal(p.against, true);
  assert.equal(ctx.w.log.find((x) => x.type === "buy").against, true);
  assert.ok(r.lines.some((l) => /⚡ BOUGHT/.test(l)));
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA" && x.action === "TRADE"); assert.equal(e.against, true);
  wd.quotes.AAA.price = p.entry + 1;
  await runClose({ ...ctx, nowSec: NOW + 3600 });
  const sell = ctx.w.log.find((x) => x.type === "sell"); assert.equal(sell.against, true);
  assert.ok(bySource(ctx.journal).some((l) => /⚡ against the market \(any source\): 1 trade/.test(l)), bySource(ctx.journal).join("\n"));
});
test("veto: against the market the judge needs 8; a 7 is blocked and saved as a judge near miss", async () => {
  const wd = world(); wd.quotes.AAA.open = 96;
  const base = wd.base; wd.base = async (p, m) => p.includes("You are the judge") ? JSON.stringify({ action: "BUY", confidence: 7, entry: 100, stop: 98.5, target: 103.5, independent: 2, reason: "x" }) : base(p, m);
  const ctx = against(wd, { auto: true });
  const r = await runScan(ctx);
  assert.ok(!ctx.w.positions.AAA);
  assert.ok(r.lines.some((l) => /AAA: blocked, confidence 7 \(market against, needs 8\)/.test(l)), r.lines.join("\n"));
  assert.ok(ctx.w.near.items.some((i) => i.symbol === "AAA" && i.stage === "judge" && /needs 8, market against/.test(i.check)));
});
test("veto: a proposal says it is against the market; with the exception off nothing passes", async () => {
  const wd = world(); wd.quotes.AAA.open = 96;
  const ctx = against(wd);
  const r = await runScan(ctx);
  assert.equal(ctx.w.proposals.AAA.against, true);
  assert.match(r.alerts.find((a) => a.proposal === "AAA").text, /⚡ against the market: the market is weak today, this stock beats SPY by 3\.88%/);
  const old = RULES.marketException.on;
  try {
    const wd2 = world(); wd2.quotes.AAA.open = 96; const c2 = against(wd2); c2.settings = { ...c2.settings, vetoException: false }; // switched off from the chat
    const r2 = await runScan(c2);
    assert.ok(r2.lines.some((l) => /^Market veto: no new buys\.$/.test(l)), r2.lines.join("\n")); assert.ok(!c2.w.proposals?.AAA);
  } finally { RULES.marketException.on = old; }
  // a normal day: no tag
  const wd3 = world(); wd3.quotes.AAA.open = 96; const c3 = ctxFor(wd3, { auto: true }); await runScan(c3);
  assert.ok(c3.w.positions.AAA && !c3.w.positions.AAA.against);
});

// ---------- review 3 ----------
test("review 3: an approved proposal is sized with your risk setting, the same shares as the proposal said", async () => {
  const wd = world(); const ctx = ctxFor(wd, { settings: { auto: false, risk: 0.25, loss: 3, trades: 5 } });
  await runScan(ctx);
  const p = ctx.w.proposals.AAA, shown = p.qty;
  assert.ok(shown < 20, `risk 0.25% must decide the size, not the 20% cap (${shown})`);
  RULES.riskPct = 0.5; // what a fresh approval run starts with (the default in rules.mjs)
  await runApprove({ ...ctx, nowSec: NOW + 60 }, `b1:ap|${p.id}|${NOW + 30}`);
  assert.equal(ctx.w.positions.AAA.qty, shown, `proposal said ${shown}, bought ${ctx.w.positions.AAA?.qty}`);
});
import { toBars, getJson } from "./data.mjs";
test("review 3: a Yahoo bar with a missing high or low is skipped (it would look like a stop hit); requests have a timeout", async () => {
  const chart = { chart: { result: [{ meta: { gmtoffset: 0 }, timestamp: [1, 2, 3], indicators: { quote: [{ open: [10, 10, 10], high: [11, null, 11], low: [9, 9, null], close: [10, 10, 10], volume: [1, 1, 1] }] } }] } };
  assert.deepEqual(toBars(chart).bars.map((b) => b.t), [1]);
  let sig;
  await getJson("https://x.test/a", { fetcher: async (u, o) => { sig = o.signal; return { ok: true, json: async () => ({}) }; } });
  assert.ok(sig instanceof AbortSignal);
});

// ---------- upgrades: shadow trades, exit style, NONE grading, breadth ----------
import { simulate, planFor, gradeShadows, shadowLines } from "./shadow.mjs";
import { breadthOf } from "./universe.mjs";
import { marketPrompt } from "./agents.mjs";
import { fillPending } from "./wallet.mjs";
const bar = (t, o, h, l, c) => ({ t, o, h, l, c });
test("shadow: the simulator checks the stop first, and 'stop to entry at +1R' turns a later stop-out into breakeven", () => {
  const plan = { entry: 100, stop: 98, target: 104 };
  assert.deepEqual(simulate(plan, [bar(1, 100, 104.5, 97.5, 101)], 0), { result: "stop", r: -1 });   // both in one bar: stop
  assert.deepEqual(simulate(plan, [bar(1, 100, 104.2, 99, 104)], 0), { result: "target", r: 2 });
  const path = [bar(1, 100, 102.1, 99.5, 102), bar(2, 102, 102.5, 97.9, 98)];                    // +1R, then down through the stop
  assert.deepEqual(simulate(plan, path, 0), { result: "stop", r: -1 });
  assert.deepEqual(simulate(plan, path, 0, { be1R: true }), { result: "breakeven", r: 0 });
  assert.deepEqual(simulate(plan, [bar(1, 100, 101, 99, 101)], 0), { result: "flat", r: 0.5 });
  assert.deepEqual(simulate(plan, [bar(1, 100, 101, 99, 101)], 5), { result: "flat", r: 0 });     // no bars after the idea
  assert.equal(simulate({ entry: 100, stop: 101, target: 104 }, path, 0), null);
});
test("shadow: the plan is the judge's BUY, else an agent's LONG levels, else a standard plan from price and ATR", () => {
  const ans = { momentum: { action: "LONG", entry: 50, stop: 49, target: 53 } };
  assert.equal(planFor({ detail: { judge: { action: "BUY", entry: 10, stop: 9, target: 12 }, answers: ans } }).from, "judge");
  assert.equal(planFor({ detail: { judge: { action: "PASS" }, answers: ans } }).from, "agent");
  assert.deepEqual(planFor({ price: 100, atr: 2 }), { entry: 100, stop: 98.5, target: 103, from: "standard" });
  assert.equal(planFor({ price: 100 }), null);
});
test("shadow: the close grades today's ideas not taken and replays real trades both ways; lessons label them simulated", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  await runScan(ctx); // AAA bought, HOT/BBB recorded as ideas
  const idea = ctx.journal.entries.find((e) => !e.traded && e.atr > 0);
  assert.ok(idea, JSON.stringify(ctx.journal.entries.map((e) => [e.symbol, e.action, e.atr])));
  const p = ctx.w.positions.AAA;
  wd.data.bars5m = async (sym) => [bar(NOW + 300, 100, 200, 99.9, 150)]; // everything hits its target
  const c = await runClose({ ...ctx, nowSec: NOW + 3600 });
  assert.equal(idea.shadow.result, "target", JSON.stringify(idea.shadow)); assert.ok(idea.shadow.r > 0);
  assert.ok(c.lines.some((l) => /👥 Shadow trades \(ideas not taken, simulated\): \d+ · would have won \d+/.test(l)), c.lines.join("\n"));
  const te = ctx.journal.entries.find((e) => e.traded); assert.ok(te.exitSim, JSON.stringify(te)); assert.ok(!te.shadow, "real trades never get a shadow");
  assert.ok(p);
});
test("exit style: enough real + shadow trades where 'stop to entry at +1R' wins turn it on (on trial); a position then uses it", () => {
  const j = { entries: [] }, L = { ...defaultLearning(), startedAt: "2026-01-01" };
  for (let i = 0; i < 30; i++) addEntry(j, { date: "2026-11-20", ts: NOW + i, symbol: `S${i}`, action: "PASS", price: 10, shadow: { r: i % 2 ? -1 : 0.5, rBE: i % 2 ? 0 : 0.5 } });
  const m = runLearning(j, L, "2026-12-05", { allowChange: true }).messages;
  assert.equal(L.params.be1R, true, JSON.stringify(m)); assert.match(m[0], /exits as planned → stop to entry at \+1R/);
  assert.ok(L.lessons.some((l) => /Shadow trades \(simulated: ideas not taken\): 30 trades/.test(l)), L.lessons.join("\n"));
  assert.ok(L.lessons.some((l) => /Exits \(30 real \+ simulated trades\): as planned average -0\.25R, stop to entry at \+1R average \+0\.25R/.test(l)), L.lessons.join("\n"));
  applySettings({ risk: 0.5, loss: 2, trades: 5 }, false, L.params);
  const w = fresh(); w.pending.X = { entry: 100, stop: 98, target: 104, date: D };
  fillPending(w, "X", 100, D, 1000);
  assert.equal(w.positions.X.be1R, true);
  checkExit(w, "X", [bar(1300, 100, 102.2, 99.8, 102)], D);
  assert.equal(w.positions.X.stop, w.positions.X.entry, "stop moved to the entry after +1R");
  assert.match(checkExit(w, "X", [bar(1600, 101, 101.5, 99, 99.5)], D), /SOLD X/);
  assert.equal(w.log.at(-1).exit, "breakeven");
  applySettings({ risk: 0.5, loss: 2, trades: 5 }, false, null); // back to the default for the other tests
});
test("agents: NONE answers are graded too; an agent that wrongly says no often loses vote weight", () => {
  const j = { entries: [] };
  for (let i = 0; i < 40; i++) {
    const won = i % 2 === 0; // half the stocks win
    addEntry(j, { date: "2026-11-20", ts: NOW + i, symbol: `S${i}`, action: "PASS", price: 10, shadow: { r: won ? 1 : -1, rBE: 0 },
      detail: { answers: { cautious: { action: "NONE", confidence: 2 }, sharp: { action: won ? "LONG" : "NONE", vote: won, confidence: won ? 8 : 2 }, broken: { failed: true } } } });
  }
  const b = buildLessons(j);
  assert.deepEqual([b.calls.cautious.noneN, b.calls.cautious.noneMissedPct, b.calls.cautious.longN], [40, 50, 0]);
  assert.deepEqual([b.calls.sharp.longPct, b.calls.sharp.noneMissedPct, b.calls.sharp.acc], [100, 0, 100]);
  assert.equal(b.weights.sharp.long, 1.25); assert.equal(b.weights.cautious, undefined, "never said LONG: not enough to judge its weight");
  assert.ok(!b.calls.broken, "a failed answer is not graded");
  assert.match(b.records.sharp, /when you said NONE, the stock still won 0% of 20 times; when you said LONG it won 100% of 20/);
});
test("breadth: counted from the snapshot and given to the market agent", () => {
  const q = {}; for (let i = 0; i < 60; i++) q[`S${i}`] = { symbol: `S${i}`, price: i < 45 ? 103 : 97, open: 100, prevClose: 100 };
  const b = breadthOf(q, Object.keys(q));
  assert.deepEqual([b.stocks, b.upTodayPct, b.upSinceOpenPct, b.medianChangePct, b.upMoreThan2Pct, b.downMoreThan2Pct], [60, 75, 75, 3, 75, 25]);
  assert.equal(breadthOf(q, ["S1", "S2"]), null);
  assert.match(marketPrompt([{ symbol: "SPY" }], b), /BREADTH \(all S&P 500 stocks right now, computed by code\): \{"stocks":60,"upTodayPct":75/);
  assert.doesNotMatch(marketPrompt([{ symbol: "SPY" }], null), /BREADTH/);
});
import { fetchIntradayMovers } from "./global.mjs";
test("hot movers: stocks moving across the whole market join the S&P snapshot; marked 🔥🌐, sector looked up once", async () => {
  const wd = world(); let secCalls = 0;
  wd.data.intraday = async () => ({ calls: 1, quotes: { WIDE: Q("WIDE", 60, 50, 49, 2e7, 3e6, NOW - 60), AAA: wd.quotes.AAA } });
  wd.data.sector = async () => { secCalls++; return "Information Technology"; };
  const dly = wd.data.daily; wd.data.daily = async (sym) => sym === "WIDE" ? ds(49) : dly(sym);
  const ctx = ctxFor(wd); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /🔥 Hot movers: .*WIDE🌐 \(volume/.test(l)), r.lines.join("\n"));
  assert.ok(r.lines.some((l) => /\+ 1 market-wide movers/.test(l)), "AAA is in the S&P 500, so only WIDE counts");
  assert.equal(ctx.sectors.WIDE, "Information Technology"); assert.equal(ctx.cache.sectors.WIDE, "Information Technology");
  await runScan({ ...ctx, nowSec: NOW + 600 }); assert.equal(secCalls, 1, "sector looked up once a day");
  const e = ctx.journal.entries.find((x) => x.symbol === "WIDE"); if (e) assert.equal(e.wide, true);
});
test("hot movers: if the market-wide list fails, the S&P 500 alone is used and the report says so", async () => {
  const wd = world(); wd.data.intraday = async () => { throw new Error("screener HTTP 500"); };
  const ctx = ctxFor(wd); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /market-wide hot list failed \(screener HTTP 500\), S&P 500 only/.test(l)), r.lines.join("\n"));
  assert.ok(r.lines.some((l) => /🔥 Hot movers: HOT/.test(l)));
});
test("hot movers: the screener rows are filtered (no ETF, no OTC, price, size, volume)", async () => {
  const row = (o) => ({ symbol: "X", quoteType: "EQUITY", exchange: "NMS", regularMarketPrice: 30, marketCap: 5e9, regularMarketOpen: 29, regularMarketPreviousClose: 28, averageDailyVolume3Month: 2e6, regularMarketVolume: 1e6, ...o });
  const rows = [row({ symbol: "OK1" }), row({ symbol: "ETF1", quoteType: "ETF" }), row({ symbol: "OTC1", exchange: "PNK" }), row({ symbol: "CHEAP", regularMarketPrice: 5 }),
    row({ symbol: "SMALL", marketCap: 1e9 }), row({ symbol: "THIN", averageDailyVolume3Month: 2e5 })];
  const fetcher = async (url) => ({ ok: true, json: async () => ({ finance: { result: [{ quotes: rows }] } }) });
  const r = await fetchIntradayMovers({ fetcher, sess: { crumb: "c", cookie: "k" } });
  assert.deepEqual(Object.keys(r.quotes), ["OK1"]); assert.equal(r.calls, 1, "the run's Yahoo login is reused");
  assert.deepEqual([r.quotes.OK1.price, r.quotes.OK1.open, r.quotes.OK1.prevClose], [30, 29, 28]);
});

// ---------- review 4 ----------
import { fillAt } from "./shadow.mjs";
test("review 4: a shadow trade fills like a real order (at the price; not at all if the price ran past the plan)", () => {
  const plan = { entry: 100, stop: 98, target: 104 };
  assert.equal(fillAt(plan, 99.5), 99.5); assert.equal(fillAt(plan, 100.4), 100.4);
  assert.equal(fillAt(plan, 101), null, "more than 0.5% above the planned entry: the real order is cancelled");
  assert.equal(fillAt(plan, 97.5), null, "at or below the stop");
  const j = { entries: [] }, w = fresh();
  addEntry(j, { date: D, ts: 100, symbol: "RUN", action: "BLOCKED", price: 103, detail: { judge: { action: "BUY", entry: 100, stop: 98, target: 104 } } });
  addEntry(j, { date: D, ts: 100, symbol: "LOW", action: "BLOCKED", price: 99, detail: { judge: { action: "BUY", entry: 100, stop: 98, target: 104 } } });
  gradeShadows(j, w, D, { RUN: [bar(200, 103, 105, 102, 104)], LOW: [bar(200, 99, 104.1, 98.5, 104)] });
  assert.equal(j.entries[0].shadow.result, "nofill"); assert.equal(j.entries[0].shadow.r, null);
  assert.deepEqual([j.entries[1].shadow.entry, j.entries[1].shadow.result, j.entries[1].shadow.r], [99, "target", 5]); // risk 1 from the fill at 99
  assert.equal(shadowLines(j, D)[0].includes(": 1 ·"), true, "a trade that would not have filled is not counted");
});
test("review 4: a young stock (under a year of history) is skipped quietly, not reported as a Yahoo failure", async () => {
  const wd = world(); const dly = wd.data.daily; wd.data.daily = async (sym) => { if (sym === "BBB") throw new Error("not enough history"); return dly(sym); };
  const ctx = ctxFor(wd); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /^BBB: skipped, less than a year of price history$/.test(l)), r.lines.join("\n"));
  assert.ok(!r.lines.some((l) => /^BBB: FAILED/.test(l)));
});
test("review 4: no market-wide screener request when the scan cannot buy anything (daily trade limit reached)", async () => {
  const wd = world(); let asked = 0; wd.data.intraday = async () => { asked++; return { calls: 1, quotes: {} }; };
  const ctx = ctxFor(wd, { settings: { auto: false, risk: 0.5, loss: 2, trades: 3 } });
  for (let i = 0; i < 3; i++) ctx.w.log.push({ date: D, type: "buy", symbol: `X${i}`, qty: 1, price: 10, fee: 0 });
  await runScan(ctx); assert.equal(asked, 0);
  const c2 = ctxFor(world()); c2.data.intraday = async () => { asked++; return { calls: 1, quotes: {} }; }; await runScan(c2); assert.equal(asked, 1);
});
test("review 4: an unreadable AI answer is reported as an AI problem, not as Yahoo failing", async () => {
  const wd = world(); const base = wd.base; wd.base = async (p, m) => p.includes("You are the judge") ? "sorry, no idea" : base(p, m);
  const ctx = ctxFor(wd); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /^AAA: AI answer unreadable, /.test(l)), r.lines.join("\n"));
  const text = "A: AI answer unreadable, no JSON\nB: AI answer unreadable, no JSON\nC: AI answer unreadable, no JSON";
  const keys = detectIssues(text).map((i) => i.key);
  assert.ok(keys.includes("ai-errors") && !keys.includes("yahoo-data"), keys.join(","));
});

// ---------- the owner's chat: ideas and requests in trading ----------
test("owner: the judge sees your ideas; a decision that follows one is tagged and counted in the weekly review", async () => {
  const wd = world(); const base = wd.base;
  wd.base = async (p, m) => {
    if (p.includes("You are the judge")) { assert.match(p, /THE OWNER'S IDEAS[^\n]*\n\[i1\] prefer strong trends/); return JSON.stringify({ action: "BUY", confidence: 8, entry: 100, stop: 98.5, target: 103.5, independent: 2, reason: "x", idea: "i1" }); }
    return base(p, m);
  };
  const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning(); ctx.ideas = [{ id: "i1", text: "prefer strong trends" }];
  await runScan(ctx);
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA" && x.action === "TRADE"); assert.equal(e.idea, "i1");
  wd.quotes.AAA.price = ctx.w.positions.AAA.entry + 1; await runClose({ ...ctx, nowSec: NOW + 3600 });
  assert.ok(bySource(ctx.journal).some((l) => /💡 following your ideas: 1 trade/.test(l)), bySource(ctx.journal).join("\n"));
  const wd2 = world(); const b2 = wd2.base; wd2.base = async (p, m) => p.includes("You are the judge") ? JSON.stringify({ action: "BUY", confidence: 8, entry: 100, stop: 98.5, target: 103.5, independent: 2, reason: "x", idea: "made-up" }) : b2(p, m);
  const c2 = ctxFor(wd2, { auto: true }); c2.journal = { entries: [] }; c2.learning = defaultLearning(); c2.ideas = [{ id: "i1", text: "t" }];
  await runScan(c2); assert.equal(c2.journal.entries.find((x) => x.action === "TRADE").idea, undefined, "an id that is not one of your ideas is ignored");
});
test("owner: a stock you asked for is marked 👤 in the scan report", async () => {
  const wd = world(); const ctx = ctxFor(wd); ctx.today = { ...ctx.today, requested: ["BBB"] };
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /BBB👤/.test(l)), r.lines.join("\n"));
});

// ---------- market type and replays in a real scan / close ----------
test("market type: a learned stricter bar for today's market type applies to the scan (and the entry records its type)", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  ctx.state.market = { stance: "NEUTRAL", reason: "flat", ts: NOW }; ctx.learning.params.minConfBy = { mixed: 9 };
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /Market type mixed: the judge needs 9 today/.test(l)), r.lines.join("\n"));
  assert.ok(!ctx.w.positions.AAA, "the judge's 8 is not enough on this market type");
  assert.equal(ctx.journal.entries.find((e) => e.symbol === "AAA").regime, "mixed");
  const c2 = ctxFor(world(), { auto: true }); c2.journal = { entries: [] }; c2.learning = defaultLearning(); c2.state.market = { stance: "NEUTRAL", reason: "flat", ts: NOW };
  c2.learning.params.minConfBy = { weak: 9 }; await runScan(c2); assert.ok(c2.w.positions.AAA, "a bar for another market type changes nothing today");
});
test("replay: the close saves the day's prices and refreshes the what-if table", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true }); ctx.journal = { entries: [] }; ctx.learning = defaultLearning();
  await runScan(ctx);
  let saved = null; ctx.saveBars = (d, b) => { saved = { d, syms: Object.keys(b) }; };
  wd.data.bars5m = async () => [{ t: NOW + 300, o: 100, h: 104, l: 99.5, c: 103 }];
  await runClose({ ...ctx, nowSec: NOW + 3600 });
  assert.equal(saved.d, D); assert.ok(saved.syms.includes("AAA"), JSON.stringify(saved));
  assert.equal(ctx.learning.whatIf.rows[0].label, "Now"); assert.equal(ctx.learning.whatIf.date, D);
});
