import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RULES } from "./rules.mjs";
import { fresh, tryOrder, fillPending, stats } from "./wallet.mjs";
import { analyze, addRelative, premarketFromBars, pool } from "./data.mjs";
import { METHODS, runPipeline, runSelector, selectorPrompt } from "./agents.mjs";
import { premarketScore, buildShortlist, validatePicks, loadUniverse, sectorMap } from "./universe.mjs";
import { parseConstituents } from "./update-universe.mjs";
import { defaultTuning, loadTuning, saveTuning, activeMethods, dueForReview, reviewTuning , offSidesOf } from "./tuning.mjs";
import { scanDay, morningPick, symbolsForToday, loadEarnings, staleEarnings } from "./agent.mjs";

Object.assign(RULES, { confidenceRelief: false, // these tests check the 7 / 8 bar (the lowered bar is tested in plan24.test.mjs)
  universe: "sp500", symbols: ["SPY", "AAA", "BBB", "CCC"], reserve: ["RR1", "RR2"], groups: [],
  earnings: {}, startingCash: 10000, riskPct: 1, maxPositionPct: 25, maxOpen: 3, maxTradesPerDay: 3, dailyLossPct: 3,
  maxOpenPerSector: 1, minAgree: 2, minConfidence: 7, minRR: 2, feePerShare: 0.01, feeMin: 2.5, slippagePct: 0.05, maxChasePct: 0.5,
  screenMin: 5, screenTop: 2, liquidity: { minAvgVolume: 1500000, minPrice: 10 }, pick: { shortlist: 4, size: 3, maxPerSector: 2 },
  tuning: { everyDays: 13, strikesToRemove: 3, probationReviews: 2, minTradesMethod: 5, minTradesStock: 4, minActiveMethods: 3 },
});
const D = "2026-12-03";

// ---------- sector rule ----------
const good = { action: "BUY", confidence: 8, entry: 100, stop: 97, target: 106, independent: 2, agents: ["momentum", "volume"], reason: "x" };
const st = (symbol, sector) => ({ symbol, sector, price: 100, atr: 2 });
test("sector rule: a second order in the same sector is blocked, another sector and ETFs are fine", () => {
  const w = fresh();
  assert.match(tryOrder(w, st("A1", "Energy"), good, D), /ORDER/);
  assert.match(tryOrder(w, st("A2", "Energy"), good, D), /blocked, sector Energy/);
  assert.match(tryOrder(w, st("A3", "Financials"), good, D), /ORDER/);
  const w2 = fresh();
  assert.match(tryOrder(w2, st("SPY", "ETF"), good, D), /ORDER/);
  assert.match(tryOrder(w2, st("QQQ", "ETF"), good, D), /ORDER/);
});
test("sector is carried from order to position and an open position also counts", () => {
  const w = fresh();
  tryOrder(w, st("A1", "Energy"), good, D);
  fillPending(w, "A1", 100, D, 1);
  assert.equal(w.positions.A1.sector, "Energy");
  assert.match(tryOrder(w, st("A2", "Energy"), good, D), /blocked, sector/);
});
test("stats also reports results per symbol", () => {
  const w = fresh();
  w.log.push({ type: "sell", symbol: "A1", pnl: 10, date: D, agents: ["momentum"] }, { type: "sell", symbol: "A1", pnl: -4, date: D, agents: ["momentum"] });
  assert.deepEqual(stats(w).bySymbol.A1, { trades: 2, net: 6 });
});

// ---------- data additions ----------
const bar = (t, o, h, l, c, v = 1000) => ({ t, o, h, l, c, v });
test("opening range: break above is detected only after the range is complete; vsSpy compares with SPY", () => {
  const day = 1700000000 - (1700000000 % 86400);
  const daily = Array.from({ length: 260 }, (_, i) => bar(day - (260 - i) * 86400, 100, 101, 99, 100));
  const flat = Array.from({ length: 6 }, (_, i) => bar(day + 52200 + i * 300, 100, 101, 99, 100));
  const early = analyze("AAA", daily, flat.slice(0, 4), 0, [], null, day + 53000);
  assert.equal(early.orBreak, null);
  const up = analyze("AAA", daily, [...flat, bar(day + 52200 + 6 * 300, 101, 104, 101, 103)], 0, [], null, day + 55000);
  assert.equal(up.orHigh, 101); assert.equal(up.orLow, 99); assert.equal(up.orBreak, "above"); assert.equal(up.barsSinceOpen, 7);
  const spy = analyze("SPY", daily, [...flat, bar(day + 52200 + 6 * 300, 100, 100.5, 100, 100.2)], 0, [], null, day + 55000);
  const set = addRelative({ SPY: spy, AAA: up });
  assert.ok(set.AAA.vsSpyPct > 1);
  assert.equal(set.SPY.vsSpyPct, null);
});
test("premarketFromBars: gap, pre-market volume and 20-day average from regular hours only", () => {
  const bars = [];
  const base = 1700006400 - (1700006400 % 86400); // a UTC midnight
  for (let d = 10; d >= 1; d--) {
    const day = base - d * 86400;
    bars.push(bar(day + 40000, 50, 50, 50, 50, 99999)); // 11:06, regular
    bars.push(bar(day + 3600, 50, 50, 50, 50, 99999));  // 01:00, extended, must not count
    bars.push(bar(day + 57000, 100, 100, 100, 100, 1000)); // 15:50, regular, last close = 100
  }
  bars.push(bar(base + 30000, 102, 103, 102, 103, 500), bar(base + 30300, 103, 104, 103, 104, 700));
  const p = premarketFromBars(bars, 0);
  assert.equal(p.prevClose, 100); assert.equal(p.price, 104); assert.equal(p.gapPct, 4); assert.equal(p.pmVolume, 1200);
  assert.equal(p.avgVolume20, 100999);
  assert.throws(() => premarketFromBars([], 0), /no bars/);
});
test("pool: retries a flaky item, reports a dead one, keeps the order, never throws", async () => {
  let n = 0;
  const r = await pool([1, 2, 3], 2, async (x) => { if (x === 2 && n++ < 1) throw new Error("429"); if (x === 3) throw new Error("dead"); return x * 10; }, { baseMs: 1 });
  assert.equal(r[0].value, 10); assert.equal(r[1].value, 20); assert.match(r[2].error, /dead/);
});

// ---------- universe ----------
test("premarket score, liquidity filter and shortlist order", () => {
  const p = (symbol, gapPct, pmVolume, avgVolume20 = 2e6, price = 50, sector = "Energy") => ({ symbol, gapPct, pmVolume, avgVolume20, price, sector });
  assert.equal(premarketScore(p("X", 3.5, 300000)), 10);
  assert.equal(premarketScore(p("X", 0, 0)), 0);
  assert.equal(premarketScore(p("X", -2.5, 0)), 4); // a gap down counts as activity
  const list = buildShortlist([p("LOW", 5, 9e5, 1e6), p("PENNY", 5, 9e5, 2e6, 5), p("A", 1, 20000), p("B", 3, 200000), p("C", 2.5, 60000)], 2);
  assert.deepEqual(list.map((x) => x.symbol), ["B", "C"]);
});
test("validatePicks: only the shortlist, no duplicates, sector cap, size, filled by code if the agent chose too few", () => {
  const sl = [["A", "E"], ["B", "E"], ["C", "E"], ["D", "F"], ["G", "H"]].map(([symbol, sector]) => ({ symbol, sector }));
  const v = validatePicks([{ symbol: "ZZZ" }, { symbol: "A" }, { symbol: "A" }, { symbol: "B" }, { symbol: "C" }], sl, { size: 3, maxPerSector: 2 });
  assert.deepEqual(v.symbols, ["A", "B", "D"]);
  assert.equal(v.fromAi, 2);
  assert.equal(validatePicks([], sl, { size: 10, maxPerSector: 2 }).symbols.length, 4); // only 4 fit: sector E capped at 2
});
test("sp500.json is complete: 11 sectors, SPY and QQQ mapped as ETF", () => {
  const u = loadUniverse();
  assert.ok(u.length >= 480);
  assert.equal(new Set(u.map((x) => x.sector)).size, 11);
  assert.equal(new Set(u.map((x) => x.symbol)).size, u.length);
  assert.equal(sectorMap(u).SPY, "ETF");
  assert.equal(sectorMap(u)["BRK-B"], "Financials");
});
test("parseConstituents handles quotes, commas and dots in tickers", () => {
  const csv = 'Symbol,Security,GICS Sector,GICS Sub-Industry\nBRK.B,"Berkshire Hathaway, Class B",Financials,x\nAAPL,Apple Inc.,Information Technology,y\n';
  assert.deepEqual(parseConstituents(csv), [
    { symbol: "BRK-B", name: "Berkshire Hathaway, Class B", sector: "Financials" },
    { symbol: "AAPL", name: "Apple Inc.", sector: "Information Technology" },
  ]);
  assert.throws(() => parseConstituents("a,b\n1,2"), /columns/);
});

// ---------- new method agents and the selector ----------
const market = (o = {}) => ({ symbol: "AAA", price: 100, atr: 2, headlines: [], ...o });
const vote = (c = 8) => JSON.stringify({ action: "LONG", confidence: c, evidence: ["e"], entry: 100, stop: 97, target: 106, invalidation: "x" });
const names = { momentum: "momentum and trend", levels: "price levels", news: "catalysts", strength: "relative strength", breakout: "opening range", volume: "unusual volume" };
function fake(votes) {
  const calls = [];
  const ask = async (p, model) => {
    calls.push(model);
    if (p.includes("You are the judge")) return JSON.stringify({ action: "BUY", confidence: 8, entry: 100, stop: 97, target: 106, independent: 2, reason: "טוב" });
    if (p.includes("You are the bear")) return "bear";
    const n = Object.keys(names).find((k) => p.includes(names[k]));
    return votes[n] ?? '{"action":"NONE","confidence":0}';
  };
  return { ask, calls };
}
test("the two new methods exist, are distinct, and can carry the vote", async () => {
  assert.ok(METHODS.strength && METHODS.breakout);
  const { ask } = fake({ strength: vote(), breakout: vote(7) });
  const r = await runPipeline(market(), { stance: "NEUTRAL", reason: "" }, ask);
  assert.deepEqual(r.decision.agents, ["strength", "breakout"]);
});
test("runPipeline with a methods list calls only those agents", async () => {
  const { ask, calls } = fake({ momentum: vote() });
  await runPipeline(market(), { stance: "NEUTRAL" }, ask, ["momentum", "levels", "news"]);
  assert.equal(calls.length, 3);
  await assert.rejects(runPipeline(market(), { stance: "NEUTRAL" }, ask, ["nonsense"]), /no method agents/);
});
test("selector: parses the answer, drops junk entries, upper-cases symbols", async () => {
  const ask = async () => 'text {"picks":[{"symbol":"aapl","reason":"r"},{"nope":1},"x",{"symbol":"MSFT"}],"brief":"בוקר"} end';
  const r = await runSelector([], D, ask);
  assert.deepEqual(r.picks, [{ symbol: "AAPL", reason: "r" }, { symbol: "MSFT", reason: "" }]);
  assert.equal(r.brief, "בוקר");
  assert.match(selectorPrompt([{ symbol: "AAPL" }], D), /at most 2 from the same sector/);
});

// ---------- morning pick and the fallback ----------
const u30 = Array.from({ length: 30 }, (_, i) => ({ symbol: `S${i}`, name: `S${i}`, sector: ["E", "F", "H"][i % 3] }));
const pm = (sym) => { const i = +sym.slice(1); return { price: 50, prevClose: 49, gapPct: i % 5, pmVolume: 100000 * (i % 4), avgVolume20: 2e6 }; };
test("morningPick: 100 stocks picked by code (best pre-market score), no AI call", async () => {
  const ask = async () => { throw new Error("no AI call expected"); };
  const r = await morningPick(D, ask, { universe: u30, premarket: async (s) => pm(s), headlines: async () => { throw new Error("no headlines needed"); } });
  assert.ok(r.symbols.length >= 1 && r.symbols.length <= 100);
  assert.match(r.source, /picked by code/);
  assert.ok(r.symbols.every((s) => /pre-market score/.test(r.reasons[s])));
});
test("morningPick: when Yahoo fails for too many stocks it throws, so the caller uses the fixed list", async () => {
  await assert.rejects(morningPick(D, async () => "{}", { universe: u30, premarket: async () => { throw new Error("429"); }, headlines: async () => [] }), /loaded/);
});
test("symbolsForToday: today's watchlist, otherwise the fixed list", () => {
  const t = defaultTuning();
  assert.deepEqual(symbolsForToday(t, { date: D, symbols: ["X", "Y"] }, D).symbols, ["X", "Y"]);
  const old = symbolsForToday(t, { date: "2026-12-02", symbols: ["X"] }, D);
  assert.deepEqual(old.symbols, RULES.symbols); assert.match(old.source, /fallback/);
  assert.deepEqual(symbolsForToday(t, null, D, "fixed").symbols, RULES.symbols);
});
test("scanDay with tradable: a stock outside the list is never sent to the agents", async () => {
  const w = fresh();
  const s = (symbol) => Object.assign(market({ relVol: 2.4, gapPct: 2.5, movePct: 1.5, prevHigh: 100, profile: { atrPct: 2 } }), { symbol });
  const { ask } = fake({ momentum: vote(), volume: vote() });
  await scanDay(w, { AAA: s("AAA"), BBB: s("BBB"), SPY: s("SPY") }, ask, D, { tradable: ["BBB"] });
  assert.ok(w.pending.BBB && !w.pending.AAA);
});

// ---------- tuning ----------
const sell = (symbol, pnl, agents, date = "2026-12-01") => ({ type: "sell", symbol, pnl, agents, date });
const wallet = (...rows) => ({ ...fresh(), log: rows });
const many = (agent, pnl, n, symbol = "AAA", date = "2026-12-01") => Array.from({ length: n }, () => sell(symbol, pnl, [agent], date));
test("tuning: a bad method gets strikes and is removed only on the third bad review in a row", () => {
  let t = defaultTuning();
  const w = wallet(...many("news", -5, 6));
  for (const [i, d] of ["2026-12-01", "2026-12-15"].entries()) {
    const r = reviewTuning(t, w, d, { reviewStocks: false }); t = r.tuning;
    assert.equal(t.methods.news.strikes, i + 1); assert.equal(t.methods.news.status, "active"); assert.deepEqual(r.changes, []);
    w.log = many("news", -5, 6, "AAA", new Date(Date.parse(d) + 2 * 864e5).toISOString().slice(0, 10));
  }
  const r = reviewTuning(t, w, "2026-12-29", { reviewStocks: false });
  assert.equal(r.tuning.methods.news.status, "removed");
  assert.deepEqual(offSidesOf(r.tuning).news, ["long"]); // its long side is out; it is asked only for shorts now
  assert.match(r.changes[0], /news/);
});
test("tuning: a method that works is never touched, the weakest-but-positive is kept, a good review resets strikes", () => {
  let t = defaultTuning(); t.methods.news.strikes = 2;
  const w = wallet(...many("news", 0.5, 6), ...many("volume", 40, 6), ...many("levels", -1, 3));
  const r = reviewTuning(t, w, "2026-12-15", { reviewStocks: false });
  assert.equal(r.tuning.methods.news.strikes, 0);
  assert.equal(r.tuning.methods.news.status, "active");
  assert.equal(r.tuning.methods.levels.strikes, 0); // too few trades: no verdict
  assert.deepEqual(r.changes, []);
});
test("tuning: not enough trades neither punishes nor resets", () => {
  const t = defaultTuning(); t.methods.news.strikes = 2;
  const r = reviewTuning(t, wallet(...many("news", -9, 4)), "2026-12-15", { reviewStocks: false });
  assert.equal(r.tuning.methods.news.strikes, 2);
});
test("tuning: removal stops at minActiveMethods, and a removed method returns on probation, then is removed by one bad review", () => {
  let t = defaultTuning();
  for (const m of ["news", "levels", "momentum"]) t.methods[m].strikes = 2; // 6 methods, three may go
  const w = wallet(...many("news", -5, 6), ...many("levels", -9, 6), ...many("momentum", -7, 6));
  let r = reviewTuning(t, w, "2026-12-15", { reviewStocks: false });
  assert.equal(r.changes.length, 1); assert.equal(r.tuning.methods.levels.status, "removed"); // the worst of the eligible, one per review
  t = r.tuning;
  t.methods.news.status = "removed"; t.methods.volume.status = "removed"; // now only 3 left would remain: levels, news, volume are out
  const w2 = wallet(...many("momentum", -7, 6, "AAA", "2026-12-20"));
  r = reviewTuning({ ...t, methods: { ...t.methods, momentum: { status: "active", strikes: 2, removedReviews: 0 } } }, w2, "2026-12-29", { reviewStocks: false });
  assert.equal(r.tuning.methods.momentum.status, "active"); // protected: only 3 active (momentum, strength, breakout)
  assert.ok(r.verdicts.some((v) => /candidate|מועמדת/.test(v)));
  // probation
  let p = defaultTuning(); p.methods.news = { status: "removed", strikes: 0, removedReviews: 0 };
  p = reviewTuning(p, fresh(), "2026-12-15", { reviewStocks: false }).tuning;
  assert.equal(p.methods.news.status, "removed");
  p = reviewTuning(p, fresh(), "2026-12-29", { reviewStocks: false }).tuning;
  assert.equal(p.methods.news.status, "probation");
  p = reviewTuning(p, wallet(...many("news", -3, 6, "AAA", "2027-01-05")), "2027-01-12", { reviewStocks: false }).tuning;
  assert.equal(p.methods.news.status, "removed");
  let q = defaultTuning(); q.methods.news = { status: "probation", strikes: 0, removedReviews: 2 };
  q = reviewTuning(q, wallet(...many("news", 8, 6)), "2026-12-15", { reviewStocks: false }).tuning;
  assert.equal(q.methods.news.status, "active");
});
test("tuning: stocks are replaced from the reserve after three bad reviews, SPY is protected, the removed stock can come back", () => {
  let t = defaultTuning();
  const bad = (sym, date) => Array.from({ length: 4 }, () => sell(sym, -6, ["momentum"], date));
  for (const d of ["2026-12-15", "2026-12-29", "2027-01-12"]) t = reviewTuning(t, wallet(...bad("AAA", d), ...bad("SPY", d)), d, { reviewStocks: true }).tuning;
  assert.ok(!t.symbols.includes("AAA")); assert.ok(t.symbols.includes("RR1")); assert.ok(t.symbols.includes("SPY"));
  assert.deepEqual(t.reserve, ["RR2", "AAA"]);
  // RR1 turns bad too: the next reserve in line is RR2, then later AAA gets its turn again
  for (const d of ["2027-01-26", "2027-02-09", "2027-02-23"]) t = reviewTuning(t, wallet(...bad("RR1", d)), d, { reviewStocks: true }).tuning;
  assert.ok(!t.symbols.includes("RR1") && t.symbols.includes("RR2"));
  assert.deepEqual(t.reserve, ["AAA", "RR1"]);
});
test("tuning: stock review is skipped in sp500 mode, and a stock that earns is never replaced", () => {
  const w = wallet(...Array.from({ length: 6 }, () => sell("AAA", -6, ["momentum"])));
  const t = defaultTuning(); t.stockStrikes.AAA = 5;
  assert.ok(reviewTuning(t, w, "2026-12-15", { reviewStocks: false }).tuning.symbols.includes("AAA"));
  const r = reviewTuning(t, wallet(...Array.from({ length: 6 }, () => sell("AAA", 6, ["momentum"]))), "2026-12-15", { reviewStocks: true });
  assert.ok(r.tuning.symbols.includes("AAA")); assert.equal(r.tuning.stockStrikes.AAA, 0);
});
test("tuning: due every 13 days, load/save round-trip, damaged file falls back to defaults, new methods are added", () => {
  const t = defaultTuning();
  assert.ok(dueForReview(t, D));
  t.lastReview = "2026-12-03";
  assert.ok(!dueForReview(t, "2026-12-10")); assert.ok(dueForReview(t, "2026-12-16"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tun-"));
  const f = path.join(dir, "t.json");
  saveTuning(t, f); assert.deepEqual(loadTuning(f), t);
  fs.writeFileSync(f, "{broken"); assert.deepEqual(loadTuning(f), defaultTuning());
  fs.writeFileSync(f, JSON.stringify({ methods: { news: { status: "removed" } }, symbols: ["AAA"] }));
  const l = loadTuning(f);
  assert.equal(l.methods.news.status, "removed"); assert.equal(l.methods.breakout.status, "active");
  assert.equal(l.symbols[0], "SPY"); // SPY is always kept
});

test("the new prompts keep their hard rules: breakout needs a break above after 8 bars, strength needs vsSpyPct", () => {
  assert.match(METHODS.breakout, /orBreak is "above"/);
  assert.match(METHODS.breakout, /barsSinceOpen is at least 8/);
  assert.match(METHODS.breakout, /answer NONE/);
  assert.match(METHODS.strength, /vsSpyPct/);
  assert.match(METHODS.strength, /null or close to zero, answer NONE/);
});

test("earnings.json: valid dates are loaded, junk and a missing file are ignored; stale or missing dates are listed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "earn-"));
  const f = path.join(dir, "e.json");
  assert.deepEqual(loadEarnings(f), {});
  fs.writeFileSync(f, JSON.stringify({ AAA: "2027-01-20", BBB: "soon", CCC: 5 }));
  assert.deepEqual(loadEarnings(f), { AAA: "2027-01-20" });
  fs.writeFileSync(f, "{broken"); assert.deepEqual(loadEarnings(f), {});
  assert.deepEqual(staleEarnings(["SPY", "AAA", "BBB", "CCC"], { AAA: "2027-01-20", BBB: "2026-11-01" }, "2026-12-03"), ["BBB", "CCC"]);
});
