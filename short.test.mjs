// Short selling (owner's spec, 18 Dec 2026): the math, the gate, the scan, the agents, learning and settings.
import test from "node:test";
import assert from "node:assert";
import { RULES } from "./rules.mjs";
import { toMin } from "./schedule.mjs";
import { freshState } from "./state.mjs";
import { makeAsk } from "./ai.mjs";
import { clean, applyInputs, header, OPTIONS, DEFAULTS } from "./settings.mjs";
import { fresh, tryOrder, sizeFor, fillPending, checkExit, sellAtClose, equity, openPnl, accountValue, moveToBreakeven, propose, decideProposal, stats, ssrBlocked, sideOf, posValue } from "./wallet.mjs";
import { runScan, proposalText, applySettings } from "./day.mjs";
import { methodPrompt, judgePrompt, bearPrompt, selectorPrompt, runPipeline, validVote } from "./agents.mjs";
import { simulate, planFor, fillAt } from "./shadow.mjs";
import { standardPlan, addNearMiss, gradeNearMisses } from "./nearmiss.mjs";
import { belowTrend, aboveTrend } from "./data.mjs";
import { hotScore, pickHotMovers } from "./universe.mjs";
import { addEntry, recordExits } from "./journal.mjs";
import { buildLessons, weightFor, defaultLearning, recordsForAgents } from "./learn.mjs";
import { defaultTuning, reviewTuning, offSidesOf, activeMethods } from "./tuning.mjs";
import { replay } from "./replay.mjs";

Object.assign(RULES, { confidenceRelief: false, // these tests check the 7 / 8 bar (the lowered bar is tested in plan24.test.mjs)
  groups: [], earnings: {}, startingCash: 10000, maxPositionPct: 30, maxOpen: 6, screenMin: 5, screenTop: 2, minAgree: 2,
  minConfidence: 7, minRR: 2, feePerShare: 0.01, feeMin: 2.5, slippagePct: 0.05, maxChasePct: 0.5, flatAtClose: true, riskPct: 0.5,
  maxTradesPerDay: 5, dailyLossPct: 2, shorts: { maxOpen: 3, ssrPct: 10 }, shortsOn: true,
  liquidity: { minAvgVolume: 1500000, minPrice: 10 }, midday: { screenMin: 7, minConfidence: 8 },
});
const D = "2026-12-04";
const at = (hm) => ({ date: D, hm, min: toMin(hm), weekday: "Fri" });
// a short candidate: S&P 500, price 100, ATR 2
const stock = (o = {}) => ({ symbol: "AAA", price: 100, prevClose: 101, atr: 2, sector: "Tech", side: "short", shortable: true, prevChgPct: -1, ...o });
const sell = { action: "SHORT", confidence: 8, entry: 100, stop: 101.5, target: 97, independent: 2, reason: "weak", agents: ["momentum", "volume"] };
const bar = (t, o, h, l, c) => ({ t, o, h, l, c });

// ---------- 1. the side field ----------
test("short: every record knows its side; old records without one are long; long rules still mean long", () => {
  assert.equal(sideOf({}), "long"); assert.equal(sideOf({ side: "short" }), "short"); assert.equal(sideOf({ side: "SHORT" }), "short");
  const w = fresh();
  assert.match(tryOrder(w, stock(), sell, D), /AAA: SHORT ORDER entry 100, stop 101.5, target 97/);
  assert.equal(w.pending.AAA.side, "short");
  fillPending(w, "AAA", 100, D, 10);
  assert.equal(w.positions.AAA.side, "short"); assert.equal(w.log.at(-1).side, "short"); assert.equal(w.log.at(-1).type, "buy");
  const wl = fresh();
  tryOrder(wl, { ...stock(), side: "long" }, { ...sell, action: "BUY", stop: 98.5, target: 103 }, D);
  assert.equal(wl.pending.AAA.side, "long");
});

// ---------- 2. the simulation math ----------
test("short fill: snapshot × (1 − 0.05%), cash held back as collateral, account value unchanged, then a cover returns it with the gain", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D);
  const r = fillPending(w, "AAA", 100, D, 10);
  const p = w.positions.AAA;
  assert.match(r, /^SHORTED \d+ AAA at 99.95, fee 2.5/);
  assert.equal(p.entry, 99.95);
  // sizing on |px − stop| = 1.55: risk 0.5% of 10,000 = 50 → 32 shares; cap 30% = 3000 / 99.95 = 30 shares → 30
  assert.equal(p.qty, 30);
  assert.equal(w.cash, 10000 - 30 * 99.95 - 2.5);
  assert.equal(accountValue(w), 10000 - 2.5);
  // value while open: qty × (2 × entry − last)
  assert.equal(posValue(p, 98), 30 * (2 * 99.95 - 98));
  assert.equal(equity(w, { AAA: 98 }), Math.round((w.cash + 30 * (2 * 99.95 - 98)) * 100) / 100);
  p.last = 98;
  assert.deepEqual(openPnl(p), { usd: Math.round((30 * 1.95 - 2.5) * 100) / 100, r: Math.round((1.95 / 1.55) * 100) / 100 });
});
test("short fill: cancelled if the fill is more than 0.5% below the planned entry, or at/above the stop", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D);
  assert.match(fillPending(w, "AAA", 99.3, D, 10), /cancelled, price 99.25 left the plan/);
  const w2 = fresh(); tryOrder(w2, stock(), sell, D);
  assert.match(fillPending(w2, "AAA", 101.6, D, 10), /cancelled/);
  const w3 = fresh(); tryOrder(w3, stock(), sell, D);
  assert.match(fillPending(w3, "AAA", 99.6, D, 10), /^SHORTED/); // 99.55 is within 0.5%
});
test("short exits: stop first (bar high ≥ stop, cover at max(stop, open) + slippage), P&L and R", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D); fillPending(w, "AAA", 100, D, 10);
  const r = checkExit(w, "AAA", [bar(20, 100, 101.6, 99, 101)], D);
  assert.match(r, /^COVERED AAA at 101.55 \(stop\)/); // 101.5 × 1.0005 = 101.55
  const x = w.log.at(-1);
  assert.equal(x.side, "short"); assert.equal(x.exit, "stop");
  assert.equal(x.pnl, Math.round(((99.95 - 101.55) * 30 - 2.5 - 2.5) * 100) / 100);
  assert.equal(x.r, Math.round(((99.95 - 101.55) / (101.5 - 99.95)) * 100) / 100);
  assert.equal(w.cash, Math.round((10000 + x.pnl) * 100) / 100, "all collateral back, plus the P&L");
});
test("short exits: a gap through the stop covers at the open (worse); the target covers at min(target, open)", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D); fillPending(w, "AAA", 100, D, 10);
  assert.match(checkExit(w, "AAA", [bar(20, 103, 104, 102.5, 103)], D), /COVERED AAA at 103.05 \(stop\)/);
  const w2 = fresh(); tryOrder(w2, stock(), sell, D); fillPending(w2, "AAA", 100, D, 10);
  assert.match(checkExit(w2, "AAA", [bar(20, 99, 99.5, 96.8, 97)], D), /COVERED AAA at 97 \(target\)/);
  assert.equal(w2.log.at(-1).r, Math.round(((99.95 - 97) / 1.55) * 100) / 100);
  const w3 = fresh(); tryOrder(w3, stock(), sell, D); fillPending(w3, "AAA", 100, D, 10);
  assert.match(checkExit(w3, "AAA", [bar(20, 96, 96.5, 95, 95.5)], D), /COVERED AAA at 96 \(target\)/, "gap down past the target: the better open price");
});
test("short exits: a bar touching both the stop and the target counts as the stop; bars already checked are skipped", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D); fillPending(w, "AAA", 100, D, 10);
  assert.match(checkExit(w, "AAA", [bar(5, 100, 110, 90, 100), bar(20, 100, 102, 96, 99)], D), /\(stop\)/);
});
test("short be1R: once a bar's low reaches entry − risk the stop moves to the entry (from the next bar); a later cover there is breakeven", () => {
  RULES.be1R = true;
  const w = fresh(); tryOrder(w, stock(), sell, D); fillPending(w, "AAA", 100, D, 10);
  RULES.be1R = false;
  assert.ok(w.positions.AAA.be1R);
  assert.equal(checkExit(w, "AAA", [bar(20, 99.5, 99.6, 98.3, 98.5)], D), null); // low 98.3 ≤ 99.95 − 1.55 = 98.4
  assert.equal(w.positions.AAA.stop, 99.95);
  const r = checkExit(w, "AAA", [bar(25, 99, 100, 98.9, 99.9)], D);
  assert.match(r, /COVERED AAA at 100 \(stop\)/);
  assert.equal(w.log.at(-1).exit, "breakeven");
});
test("short breakeven at 15:30: only when up at least 1R, never moves a stop the wrong way", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D); fillPending(w, "AAA", 100, D, 10);
  assert.equal(moveToBreakeven(w, "AAA", 99), null);
  assert.match(moveToBreakeven(w, "AAA", 98.3), /AAA \(short\): up 1.1R, stop moved to breakeven 99.95/);
  assert.equal(w.positions.AAA.stop, 99.95);
  assert.equal(moveToBreakeven(w, "AAA", 97), null);
});
test("short close at 15:50: cover at snapshot × (1 + 0.05%)", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D); fillPending(w, "AAA", 100, D, 10);
  assert.match(sellAtClose(w, "AAA", 99, D, 30), /COVERED AAA at 99.05 \(close\)/);
  assert.deepEqual(w.positions, {});
});
test("sizing: |px − stop| for both sides; the 30% cap usually decides at risk 1.5% (the owner's examples)", () => {
  const w = fresh();
  RULES.riskPct = 1.5;
  assert.equal(sizeFor(w, 338.8, 333), 8);    // NET: risk allows 25, cap 3000/338.8 = 8
  assert.equal(sizeFor(w, 32.11, 31.5), 93);  // S: cap 3000/32.11 = 93
  assert.equal(sizeFor(w, 100, 102), sizeFor(w, 100, 98), "a short sizes like a long with the same distance");
  RULES.riskPct = 0.5;
});

// ---------- 3. which stocks can be shorted ----------
test("gate: only shortable stocks, no short-sale restriction (down 10% today or yesterday), at most 3 shorts, shorts switch", () => {
  assert.match(tryOrder(fresh(), stock({ shortable: false }), sell, D), /not shortable \(S&P 500 stocks, SPY and QQQ only\)/);
  assert.match(tryOrder(fresh(), stock({ shortable: undefined }), sell, D), /not shortable/, "unknown = not shortable");
  assert.ok(ssrBlocked({ price: 90, prevClose: 100 })); assert.ok(!ssrBlocked({ price: 90.5, prevClose: 100 }));
  assert.ok(ssrBlocked({ price: 100, prevClose: 100, prevChgPct: -10 })); assert.ok(!ssrBlocked({ price: 100, prevClose: 100, prevChgPct: -9.9 }));
  assert.match(tryOrder(fresh(), stock({ prevClose: 112 }), sell, D), /short-sale restriction/);
  assert.match(tryOrder(fresh(), stock({ prevChgPct: -12 }), sell, D), /short-sale restriction/);
  const w = fresh();
  for (const [i, s] of ["S1", "S2", "S3"].entries()) w.positions[s] = { side: "short", qty: 1, entry: 50, stop: 51, target: 48, sector: `X${i}` };
  assert.match(tryOrder(w, stock(), sell, D), /3 shorts already open/);
  w.positions.L1 = { qty: 1, entry: 50, stop: 49, target: 52, sector: "Y" }; delete w.positions.S3;
  assert.match(tryOrder(w, stock(), sell, D), /SHORT ORDER/, "longs do not count toward the 3 shorts");
  RULES.shortsOn = false;
  assert.match(tryOrder(fresh(), stock(), sell, D), /shorts are switched off/);
  RULES.shortsOn = true;
});
test("gate: short levels must be stop > entry > target, reward/risk ≥ 2 mirrored, stop distance in ATR, and the side must match", () => {
  assert.match(tryOrder(fresh(), stock(), { ...sell, stop: 98.5, target: 103 }, D), /bad entry, stop or target/);
  assert.match(tryOrder(fresh(), stock(), { ...sell, target: 98 }, D), /reward\/risk 1.33/);
  assert.match(tryOrder(fresh(), stock(), { ...sell, stop: 100.2, target: 99.5 }, D), /stop distance 0.10 ATR/);
  assert.equal(tryOrder(fresh(), stock(), { ...sell, action: "BUY" }, D), "AAA: PASS", "a BUY on a short candidate counts as PASS");
  assert.equal(tryOrder(fresh(), { ...stock(), side: "long" }, sell, D), "AAA: PASS", "a SHORT on a long candidate counts as PASS");
  assert.match(tryOrder(fresh(), stock({ againstMarket: true }), sell, D), /SHORT ORDER/, "⚡ against the market: confidence 8 passes");
  assert.match(tryOrder(fresh(), stock({ againstMarket: true }), { ...sell, confidence: 7 }, D), /confidence 7 \(market against, needs 8\)/);
});
test("gate: the other checks apply to shorts too (sector, max open, daily loss)", () => {
  const w = fresh(); w.positions.TTT = { qty: 1, entry: 10, stop: 9, target: 12, sector: "Tech" };
  assert.match(tryOrder(w, stock(), sell, D), /sector Tech already has 1 open/);
  const w2 = fresh(); for (let i = 0; i < 6; i++) w2.positions[`P${i}`] = { qty: 1, entry: 10, stop: 9, target: 12, sector: `S${i}` };
  assert.match(tryOrder(w2, stock(), sell, D), /too many open positions/);
  const w3 = fresh(); w3.log.push({ type: "sell", date: D, pnl: -250 });
  assert.match(tryOrder(w3, stock(), sell, D), /daily loss limit/);
});

// ---------- approvals ----------
test("approval (Auto-trade OFF): a short proposal says SHORT, sell short, stop above; approving fills it as a short", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D);
  const p = propose(w, "AAA", 100, 5000);
  assert.equal(p.side, "short");
  const t = proposalText("AAA", { ...p, votes: null });
  assert.match(t, /🔻 SHORT AAA · sell short \d+ shares at about 100/); assert.match(t, /Stop 101.5 \(above the entry\)/); assert.match(t, /reward\/risk 2\.0/);
  const r = decideProposal(w, p.id, "approve", 100, 5100, D);
  assert.ok(r.ok, r.text); assert.match(r.text, /✅ SHORTED/); assert.equal(w.positions.AAA.side, "short");
});

// ---------- results ----------
test("stats and journal results by side; R mirrored", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D); fillPending(w, "AAA", 100, D, 10);
  w.positions.AAA.jid = "j1"; w.positions.AAA.lo = 97.5; w.positions.AAA.hi = 100.5;
  const before = structuredClone(w.positions);
  checkExit(w, "AAA", [bar(20, 98, 98.2, 96.9, 97)], D);
  const j = { entries: [{ id: "j1", symbol: "AAA", side: "short" }] };
  recordExits(j, w, before, D);
  const o = j.entries[0].outcome;
  assert.equal(o.r, Math.round(((99.95 - 97) / 1.55) * 100) / 100);
  assert.equal(o.mfeR, Math.round(((99.95 - 97.5) / 1.55) * 100) / 100); assert.equal(o.maeR, Math.round(((99.95 - 100.5) / 1.55) * 100) / 100);
  w.log.push({ type: "sell", date: D, pnl: 10, r: 1 });
  const s = stats(w);
  assert.equal(s.bySide.short.trades, 1); assert.equal(s.bySide.long.trades, 1);
  assert.equal(s.byAgentSide.short.momentum.trades, 1); assert.equal(s.byAgentSide.long.momentum, undefined);
});

// ---------- 4/5. the scan: side from the trend, market view by side ----------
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
  const base = async (p) => {
    prompts.push(p);
    if (p.includes("market-context")) return JSON.stringify({ stance, reason: "x" });
    if (p.includes("You are the judge")) return JSON.stringify(p.includes("SHORT trade") ? { action: "SHORT", confidence: 8, entry: 100, stop: 101.5, target: 97, independent: 2, reason: "חלש" } : { action: "BUY", confidence: 8, entry: 100, stop: 98.5, target: 103.5, independent: 2, reason: "x" });
    if (p.includes("You are the critic") || p.includes("You are the bear")) return "against";
    if (p.includes('"symbol":"AAA"') && (p.includes("momentum and trend") || p.includes("unusual volume")))
      return JSON.stringify(p.includes('"side":"SHORT"') ? { action: "SHORT", confidence: 8, evidence: ["e"], entry: 100, stop: 101.5, target: 97 } : { action: "LONG", confidence: 8, evidence: ["e"], entry: 100, stop: 98.5, target: 103.5 });
    return '{"action":"NONE","confidence":0}';
  };
  return { quotes, data, base, prompts };
}
function ctxFor(wd, { auto = true, shorts = true, hm = "10:02", universe = ["AAA", "BBB"] } = {}) {
  const state = freshState(D);
  const { ask, ctl } = makeAsk(state, wd.base);
  return { w: fresh(), state, settings: { auto, risk: 0.5, loss: 2, trades: 5, shorts }, now: at(hm), half: false, date: D, nowSec: NOW, ask, ctl,
    data: wd.data, universe: universe.map((symbol) => ({ symbol })), sectors: { AAA: "Tech", BBB: "Energy" }, cache: { date: D, stats: {} },
    methods: ["momentum", "levels", "news", "strength", "breakout", "volume"], today: { symbols: ["SPY", "AAA", "BBB"], source: "sp500" }, expiries: {}, journal: { entries: [] }, learning: defaultLearning() };
}
test("scan: a stock below EMA20 and VWAP is a short candidate; on AGAINST_LONG days shorts are allowed and placed automatically", async () => {
  const wd = world(); const ctx = ctxFor(wd);
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /^🔻 AAA: below trend, short candidate/.test(l)), r.lines.join("\n"));
  const p = ctx.w.positions.AAA;
  assert.ok(p && p.side === "short", r.lines.join("\n"));
  assert.ok(r.alerts.some((a) => /^🔻 AUTO short placed/.test(a.text) && /\(above the entry\)/.test(a.text)));
  // the agents got the side, the mirrored instruction and the SHORT format; the judge answered SHORT
  const mom = wd.prompts.find((x) => x.includes('"symbol":"AAA"') && x.includes("momentum and trend"));
  assert.ok(/"side":"SHORT"/.test(mom) && /on the short side/.test(mom) && /"action":"SHORT" or "NONE"/.test(mom) && /stop > entry > target/.test(mom));
  assert.ok(wd.prompts.some((x) => x.includes("You are the critic") && x.includes("SHORT trade on AAA")));
  const e = ctx.journal.entries.find((x) => x.symbol === "AAA" && x.action === "TRADE");
  assert.equal(e.side, "short"); assert.equal(e.judgeAction, "SHORT");
});
test("scan: on SUPPORTS_LONG days shorts are blocked (MARKET_VETO), except a stock lagging SPY by 3%+ (⚡, judge needs 8)", async () => {
  const wd = world({ stance: "SUPPORTS_LONG" }); const ctx = ctxFor(wd); // AAA −1.96% from open, SPY −1.15%: lags by 0.81%
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /Market supports longs: no new shorts \(no stock lags SPY by 3%\+ since the open\)/.test(l)), r.lines.join("\n"));
  assert.equal(ctx.journal.entries.find((x) => x.symbol === "AAA").action, "MARKET_VETO");
  assert.deepEqual(ctx.w.positions, {});
  const wd2 = world({ stance: "SUPPORTS_LONG", quotes: { AAA: Q("AAA", 100, 106, 107, 3e6, 2e6, NOW - 60) } }); // −5.66% vs SPY −1.15%
  const c2 = ctxFor(wd2);
  const r2 = await runScan(c2);
  assert.ok(r2.lines.some((l) => /shorts only for weak stocks: AAA -4.51% vs SPY \(judge needs 8\)/.test(l)), r2.lines.join("\n"));
  assert.ok(c2.w.positions.AAA?.against && c2.w.positions.AAA.side === "short");
  assert.ok(wd2.prompts.some((x) => x.includes("The market SUPPORTS longs today. This short is considered only because the stock lags SPY")));
});
test("scan: NEUTRAL allows both sides; shorts off or a stock outside the S&P 500 → no short, recorded as NO_TREND", async () => {
  const wd = world({ stance: "NEUTRAL" }); const ctx = ctxFor(wd);
  await runScan(ctx); assert.equal(ctx.w.positions.AAA?.side, "short");
  const off = ctxFor(world(), { shorts: false });
  const r = await runScan(off);
  assert.ok(r.lines.some((l) => /AAA: below trend, shorts are off/.test(l)), r.lines.join("\n"));
  assert.equal(off.journal.entries.find((x) => x.symbol === "AAA").action, "NO_TREND");
  const outside = ctxFor(world(), { universe: ["BBB"] });
  const r2 = await runScan(outside);
  assert.ok(r2.lines.some((l) => /AAA: below trend, cannot be shorted \(S&P 500, SPY and QQQ only\)/.test(l)), r2.lines.join("\n"));
});
test("scan: the short-sale restriction stops a short candidate before any AI call", async () => {
  const wd = world({ quotes: { AAA: Q("AAA", 92, 95, 103, 3e6, 2e6, NOW - 60) } }); // −10.7% today
  const ctx = ctxFor(wd);
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /AAA: below trend, but no new short \(short-sale restriction/.test(l)), r.lines.join("\n"));
  assert.ok(!wd.prompts.some((x) => x.includes('"symbol":"AAA"')));
});
test("scan: Auto-trade OFF sends a short proposal to Telegram with SHORT and the stop above", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: false });
  const r = await runScan(ctx);
  const msg = r.alerts.find((a) => a.buttons);
  assert.ok(msg && /🔻 SHORT AAA · sell short/.test(msg.text), r.lines.join("\n"));
  assert.equal(ctx.w.proposals.AAA.side, "short");
});
test("scan: longs are unchanged (above trend, SUPPORTS_LONG → a long order as before)", async () => {
  const wd = world({ stance: "SUPPORTS_LONG", trend: { AAA: { ema20: 99, vwap: 98.5, intra: null } } }); const ctx = ctxFor(wd);
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /^AAA: above trend/.test(l)));
  assert.equal(ctx.w.positions.AAA?.side, "long", r.lines.join("\n"));
  assert.ok(r.alerts.some((a) => /^🟢 AUTO order placed/.test(a.text)));
});

// ---------- 6. agents ----------
test("agents: FORMAT, mirrored instructions, votes only for the stock's side, judge BUY/SHORT/PASS, picker in both directions", async () => {
  const s = { symbol: "X", side: "short", price: 10 };
  for (const m of ["momentum", "levels", "news", "strength", "breakout", "volume"]) assert.ok(/SHORT/.test(methodPrompt(m, s)), m);
  assert.match(methodPrompt("breakout", s), /orBreak is "below"/);
  assert.match(methodPrompt("momentum", { symbol: "X", side: "long" }), /LONG only on trend continuation/);
  assert.ok(validVote({ action: "SHORT", confidence: 8, entry: 1, stop: 2, target: 0.5 }, "SHORT") && !validVote({ action: "LONG", confidence: 8, entry: 1, stop: 0.5, target: 2 }, "SHORT"));
  assert.match(judgePrompt(s, [], "b", { stance: "NEUTRAL", reason: "" }), /"action":"SHORT" or "PASS"/);
  assert.match(judgePrompt({ symbol: "X", side: "long" }, [], "b", { stance: "NEUTRAL", reason: "" }), /"action":"BUY" or "PASS"/);
  assert.match(bearPrompt(s, [{ entry: 10 }]), /case against this trade/);
  assert.match(selectorPrompt([], D), /EITHER direction/); assert.match(selectorPrompt([], D), /"SHORT:"/);
  // pipeline: LONG answers on a short candidate are not votes
  const ask = async (p) => p.includes("You are the judge") ? '{"action":"SHORT","confidence":8}' : p.includes("critic") ? "c" : '{"action":"LONG","confidence":9,"entry":1,"stop":0.5,"target":2}';
  const r = await runPipeline(s, { stance: "NEUTRAL", reason: "" }, ask);
  assert.equal(r.votes.length, 0); assert.equal(r.decision.action, "PASS");
});
test("hot movers: S&P 500 fallers qualify (the move from the open by its size); outside the S&P 500 only risers", () => {
  const q = Q("F", 96, 100, 100, 6e6, 2e6, 1);
  assert.equal(hotScore(q, 60).score, 4 + 0); assert.equal(hotScore(q, 60, true).score, 4 + 4);
  const quotes = { F: q, G: Q("G", 96, 100, 100, 6e6, 2e6, 1) };
  assert.deepEqual(pickHotMovers(quotes, [], 60, 3, new Set(["F"])).map((h) => h.symbol), ["F", "G"]);
  assert.equal(pickHotMovers(quotes, [], 60, 3, new Set(["F"]))[0].score, 8);
});

// ---------- 8. shadow trades, near misses, replay ----------
test("shadow and near misses: mirrored plans and grading (standard short plan: stop 0.75 ATR above, target 2R below)", () => {
  const e = { side: "short", price: 100, atr: 2 };
  assert.deepEqual(planFor(e), { entry: 100, stop: 101.5, target: 97, from: "standard", side: "short" });
  assert.deepEqual(standardPlan(100, 2, "short"), { entry: 100, stop: 101.5, target: 97, from: "standard", side: "short" });
  const plan = planFor(e);
  assert.deepEqual(simulate(plan, [bar(10, 100, 100.5, 96.5, 97)], 0), { result: "target", r: 2 });
  assert.deepEqual(simulate(plan, [bar(10, 100, 101.6, 96.5, 97)], 0), { result: "stop", r: -1 });
  assert.deepEqual(simulate(plan, [bar(10, 100, 100.2, 98, 98.4), bar(20, 98.5, 100.1, 98.4, 100)], 0, { be1R: true }), { result: "breakeven", r: 0 });
  assert.equal(fillAt(plan, 99.4), null); assert.equal(fillAt(plan, 99.6), 99.6); assert.equal(fillAt(plan, 101.5), null);
  const w = fresh();
  assert.ok(addNearMiss(w, { date: D, ts: 0, symbol: "N", stage: "trend", check: "x", plan: standardPlan(100, 2, "short") }));
  gradeNearMisses(w, D, { N: [bar(10, 100, 100.5, 96.9, 97)] });
  assert.equal(w.near.items[0].side, "short"); assert.equal(w.near.items[0].result, "target"); assert.equal(w.near.items[0].r, 2);
});
test("what-if: longs only / shorts only", () => {
  const j = { entries: [
    { id: "a", date: D, symbol: "A", judgeAction: "BUY", judgeConf: 8, action: "TRADE", traded: true, outcome: { r: 1 } },
    { id: "b", date: D, symbol: "B", side: "short", judgeAction: "SHORT", judgeConf: 8, action: "TRADE", traded: true, outcome: { r: 2 } },
  ] };
  const o = { minConfidence: 7, days: 30 };
  assert.equal(replay(j, o, { today: D }).n, 2);
  assert.equal(replay(j, { ...o, side: "long" }, { today: D }).totalR, 1);
  assert.equal(replay(j, { ...o, side: "short" }, { today: D }).totalR, 2);
});

// ---------- 8. learning ----------
let seq = 0;
function trade(j, { r, side = "long", votes = ["momentum", "volume"] }) {
  const id = addEntry(j, { date: "2026-12-01", ts: 1e9 + seq++, symbol: "X" + seq, action: "TRADE", judgeConf: 8, judgeAction: side === "short" ? "SHORT" : "BUY", band: "open", votes, emaDistPct: 0.6, screen: 7, price: 100, side });
  j.entries.find((x) => x.id === id).outcome = { date: "2026-12-01", r, pnl: r * 50 };
}
test("learning: separate weights and track records per side, lessons split by side with a longs vs shorts line", () => {
  const j = { entries: [] };
  for (let i = 0; i < 20; i++) trade(j, { r: 0.5 });
  for (let i = 0; i < 20; i++) trade(j, { r: -0.6, side: "short" });
  const b = buildLessons(j);
  assert.deepEqual(b.weights.momentum, { long: 1.5, short: 0.5 });
  assert.match(b.records.momentum, /20 of your LONG votes/); assert.match(b.recordsShort.momentum, /20 of your SHORT votes/);
  assert.ok(b.lines.some((l) => /^Longs vs shorts: longs 20 trades, 100% wins, average \+0.5R; shorts 20 trades, 0% wins, average -0.6R/.test(l)), b.lines.join("\n"));
  assert.ok(b.lines.some((l) => /^Long, Judge confidence 8/.test(l)) && b.lines.some((l) => /^Short, Judge confidence 8/.test(l)));
  const L = { ...defaultLearning(), ...b, startedAt: "2026-12-10" };
  assert.equal(weightFor(L, "momentum", { side: "short" }), 0.5); assert.equal(weightFor(L, "momentum", {}), 1.5);
  assert.match(recordsForAgents(L, "short").momentum, /SHORT/);
  assert.equal(weightFor({ ...L, startedAt: null }, "momentum", { side: "short" }), 1, "before 30 real trades: 1");
});
test("learning: a SHORT call is right when the price fell; a few short samples give no short weight", () => {
  const j = { entries: [] };
  for (let i = 0; i < 45; i++) {
    const id = addEntry(j, { date: "2026-12-01", ts: 2e9 + i, symbol: "C" + i, action: "PASS", side: "short", price: 100, votes: [],
      detail: { answers: { sharp: { action: i < 10 ? "SHORT" : "NONE", confidence: 8, vote: i < 10 }, lazy: { action: "NONE", confidence: 0 } } } });
    j.entries.find((x) => x.id === id).follow = { retClose: i < 10 ? -2 : 0.1 }; // the 10 SHORT calls fell 2%; the rest stayed flat
  }
  const b = buildLessons(j);
  assert.equal(b.callsShort.sharp.longPct, 100); assert.equal(b.callsShort.sharp.noneMissedPct, 0);
  assert.equal(b.weights.sharp.short, 1.25); assert.equal(b.weights.sharp.long, undefined);
  assert.equal(b.calls.sharp, undefined, "short calls never mix into the long record");
});
test("biweekly review: a side is judged on its own trades and can be removed alone ('momentum: short side removed')", () => {
  let t = defaultTuning();
  const many = (n, pnl, side, d) => Array.from({ length: n }, () => ({ type: "sell", date: d, symbol: "Q", pnl, fee: 2.5, agents: ["momentum"], side }));
  const w = { log: [...many(6, -10, "short", "2026-11-25"), ...many(6, 5, "long", "2026-11-25")] };
  t.methods.momentum.short = { status: "active", strikes: 2, removedReviews: 0 };
  const r = reviewTuning(t, w, "2026-12-05", { reviewStocks: false });
  assert.ok(r.changes.includes("momentum: short side removed (-60$ after fees)"), r.changes.join("|"));
  assert.equal(r.tuning.methods.momentum.status, "active", "its long side stays"); assert.equal(r.tuning.methods.momentum.strikes, 0);
  assert.deepEqual(offSidesOf(r.tuning), { momentum: ["short"] });
  assert.ok(activeMethods(r.tuning).includes("momentum"));
});
test("pipeline: an agent whose short side was removed is not asked about shorts, still about longs", async () => {
  const asked = [];
  const ask = async (p) => { asked.push(p); return '{"action":"NONE","confidence":0}'; };
  await runPipeline({ symbol: "X", side: "short" }, { stance: "NEUTRAL" }, ask, ["momentum", "volume"], { offSides: { momentum: ["short"] } });
  assert.equal(asked.length, 1); assert.ok(!asked[0].includes("momentum and trend"));
  asked.length = 0;
  await runPipeline({ symbol: "X", side: "long" }, { stance: "NEUTRAL" }, ask, ["momentum", "volume"], { offSides: { momentum: ["short"] } });
  assert.equal(asked.length, 2);
});

// ---------- 7. settings ----------
test("settings: shorts switch (default on, on/off only), risk 1.5% and daily loss 5% allowed", () => {
  assert.equal(DEFAULTS.shorts, true); assert.equal(clean({}).shorts, true); assert.equal(clean({ shorts: false }).shorts, false);
  assert.deepEqual(OPTIONS.risk, [0.25, 0.5, 0.75, 1, 1.5, 10]); assert.deepEqual(OPTIONS.loss, [1, 2, 3, 5, 50]); // 10 and 50 added 24 Dec
  assert.equal(clean({ risk: 1.5, loss: 5 }).risk, 1.5); assert.equal(clean({ risk: 1.5, loss: 5 }).loss, 5);
  assert.equal(applyInputs(DEFAULTS, { shorts: "off" }).shorts, false); assert.throws(() => applyInputs(DEFAULTS, { shorts: "maybe" }), /shorts/);
  assert.match(header({ auto: true, risk: 1.5, loss: 5, trades: 8, shorts: false }, 0), /shorts off/);
  applySettings({ ...DEFAULTS, shorts: false }); assert.equal(RULES.shortsOn, false);
  applySettings({ ...DEFAULTS }); assert.equal(RULES.shortsOn, true);
});
test("rules: 50% position cap (30% until 20 trades, sizing agent), at most 3 shorts, Rule 201 at 10%; trend helpers mirror each other", async () => {
  const { RULES: R0 } = await import(`./rules.mjs?fresh=${Date.now()}`);
  assert.equal(R0.maxPositionPct, 50); assert.equal(R0.sizing.earlyCapPct, 30); assert.equal(R0.sizing.earlyTrades, 20); assert.deepEqual(R0.shorts, { maxOpen: 3, ssrPct: 10 });
  assert.ok(belowTrend(97, { ema20: 98, vwap: 99 }) && !belowTrend(98.5, { ema20: 98, vwap: 99 }) && !aboveTrend(97, { ema20: 98, vwap: 99 }));
  assert.ok(!belowTrend(97.9, { ema20: 98, vwap: 99 }, 0.5));
});

// found by the simulator (not short-specific): with the snapshot failing, the report date is unknown → no new position
test("scan: when the snapshot fails, no new position is opened (report dates unknown); the report says why", async () => {
  const wd = world({ stance: "NEUTRAL" });
  wd.data.quotes = async () => { throw new Error("no crumb from Yahoo (HTTP 401)"); };
  const ctx = ctxFor(wd);
  const r = await runScan(ctx);
  assert.deepEqual(ctx.w.positions, {}, r.lines.join("\n"));
  // since 24 Dec (100 stocks): a stock without a quote is skipped at once, without 3 extra requests each
  assert.ok(r.lines.some((l) => /no quote for \d+ stocks? \([^)]*AAA/.test(l)), r.lines.join("\n"));
  assert.ok(!wd.prompts.some((x) => x.includes('"symbol":"AAA"')), "no AI call for it either");
});

// ---------- review 5 ----------
import { notesFromRun } from "./push.mjs";
import { proposeChange, DEFAULT_PARAMS } from "./learn.mjs";
test("review 5: phone notifications say Shorted / Covered / SHORT proposal", () => {
  const before = fresh(), after = fresh();
  after.log.push({ type: "buy", side: "short", symbol: "A", qty: 3, price: 10 }, { type: "sell", side: "short", symbol: "B", qty: 2, price: 9, pnl: 4, why: "target" });
  after.proposals = { C: { id: "C~1", side: "short", qty: 5, entry: 20, stop: 21, target: 18 } };
  const n = notesFromRun(before, after);
  assert.deepEqual(n.map((x) => x.title), ["🔻 Shorted A", "✅ Covered B (target)", "🟡 SHORT proposal: C"]);
  assert.match(n[2].body, /^sell short 5 shares/);
});
test("review 5: a short proposal approved after shorts were switched off is cancelled", () => {
  const w = fresh(); tryOrder(w, stock(), sell, D);
  const p = propose(w, "AAA", 100, 5000);
  const r = decideProposal(w, p.id, "approve", 100, 5100, D, { shortsOff: true });
  assert.equal(r.ok, false); assert.match(r.text, /short trades were switched off, cancelled/); assert.deepEqual(w.positions, {});
});
test("review 5: trend distance is measured in each trade's own direction (shorts are not 'weak trend' longs)", () => {
  const j = { entries: [] };
  const add = (n, r, side, ema) => { for (let i = 0; i < n; i++) { const id = addEntry(j, { date: "2026-12-01", ts: 3e9 + seq++, symbol: "T" + seq, action: "TRADE", judgeConf: 8, judgeAction: side === "short" ? "SHORT" : "BUY", band: "open", votes: [], emaDistPct: ema, screen: 9, price: 100, side }); j.entries.find((x) => x.id === id).outcome = { date: "2026-12-01", r }; } };
  add(20, -0.5, "short", -1.5); // clearly below the trend: a strong short trend, losing
  add(10, 0.8, "long", 1.5);
  const c = proposeChange(j, { ...DEFAULT_PARAMS }, "2026-12-05");
  assert.notEqual(c?.param, "trendMarginPct", "a losing short far below the lines is not a 'just past trend' trade");
  const b = buildLessons(j);
  assert.ok(b.lines.some((l) => /^Short, Trend strength far past trend \(>1%\): 20 trades/.test(l)), b.lines.join("\n"));
});
