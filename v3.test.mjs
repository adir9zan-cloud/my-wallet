// Tests for the schedule, hot movers, auto-trade / approvals, risk settings, AI limit and memory. Fake data, fake Claude.
import test from "node:test";
import assert from "node:assert";
import { RULES } from "./rules.mjs";
import { SLOTS, daySlots, nyNow, pickSlot, scanRules, sessionFromMeta, toMin } from "./schedule.mjs";
import { clean, applyInputs, header, lowLimitWarning, DEFAULTS } from "./settings.mjs";
import { freshState, recall, remember } from "./state.mjs";
import { makeAsk, AiLimitError, isLimitError } from "./ai.mjs";
import { hotScore, pickHotMovers } from "./universe.mjs";
import { fresh, tryOrder, sizeFor, propose, decideProposal, expireProposals, moveToBreakeven, fillPending } from "./wallet.mjs";
import { runScan, runManage, runClose, runApprove, runSettings, applySettings } from "./day.mjs";
import { ema, trendFrom, aboveTrend } from "./data.mjs";

Object.assign(RULES, { confidenceRelief: false, // these tests check the 7 / 8 bar (the lowered bar is tested in plan24.test.mjs)
  groups: [], earnings: {}, startingCash: 10000, maxPositionPct: 20, maxOpen: 6, screenMin: 5, screenTop: 2, minAgree: 2,
  minConfidence: 7, minRR: 2, feePerShare: 0.01, feeMin: 2.5, slippagePct: 0.05, maxChasePct: 0.5, flatAtClose: true,
  liquidity: { minAvgVolume: 1500000, minPrice: 10 }, midday: { screenMin: 7, minConfidence: 8 },
});
const D = "2026-12-04";
const at = (hm) => ({ date: D, hm, min: toMin(hm), weekday: "Fri" });

// ---------- schedule ----------
test("schedule: 19 scans that may trade + 1 management scan, premarket 09:00, close 15:50", () => {
  assert.equal(SLOTS.filter((s) => s.mode === "scan").length, 19);
  assert.equal(SLOTS.filter((s) => s.mode === "manage").length, 1);
  assert.deepEqual([SLOTS[0].t, SLOTS.at(-2).t, SLOTS.at(-1).t], ["09:00", "15:30", "15:50"]);
  assert.equal(SLOTS.filter((s) => s.strict).map((s) => s.t).join(","), "12:30,13:00,13:30,14:00,14:30");
});
test("schedule: New York time in winter and summer, from the same UTC cron window", () => {
  assert.equal(nyNow(new Date("2026-12-04T14:42:00Z")).hm, "09:42"); // EST (UTC-5)
  assert.equal(nyNow(new Date("2026-07-07T13:42:00Z")).hm, "09:42"); // EDT (UTC-4)
  assert.equal(nyNow(new Date("2026-12-04T20:52:00Z")).hm, "15:52");
  assert.equal(nyNow(new Date("2026-07-07T19:52:00Z")).hm, "15:52");
});
test("schedule: a run belongs to the latest started slot, late runs still count, no slot twice, far too late does nothing", () => {
  assert.equal(pickSlot(at("09:42"), [], false).id, "scan-09:40");
  assert.equal(pickSlot(at("09:47"), [], false).id, "scan-09:40");                  // 7 minutes late: same slot
  assert.equal(pickSlot(at("09:47"), ["scan-09:40"], false), null);                 // already done
  assert.equal(pickSlot(at("14:47"), [], false).id, "scan-14:45");
  assert.equal(pickSlot(at("15:52"), [], false).id, "close");
  assert.equal(pickSlot(at("08:52"), [], false), null);
  assert.equal(pickSlot(at("15:20"), [], false).id, "scan-15:00");                 // 20 min late: still its slot (it may only exit, not enter)
  assert.equal(pickSlot(at("15:32"), [], false).id, "manage");
  assert.equal(pickSlot(at("17:30"), [], false), null);                             // hours too late: nothing
});
test("schedule: half-day stops entries at 12:00, manages at 12:30, closes at 12:50", () => {
  const h = daySlots(true);
  assert.equal(h.filter((s) => s.mode === "scan").at(-1).t, "12:00");
  assert.equal(pickSlot(at("12:52"), [], true).id, "close");
  assert.equal(pickSlot(at("12:32"), [], true).id, "manage");
  assert.equal(scanRules(at("12:10"), true).entries, false);
  assert.equal(scanRules(at("12:00"), true).entries, true);
});
test("schedule: entries only 09:30-15:00, stricter rules 12:30-14:30", () => {
  assert.equal(scanRules(at("15:00"), false).entries, true);
  assert.equal(scanRules(at("15:01"), false).entries, false);
  assert.equal(scanRules(at("13:00"), false).strict, true);
  assert.equal(scanRules(at("14:45"), false).strict, false);
});
test("calendar: data provider first, backup list for holidays and half-days", () => {
  const sec = (iso) => Date.parse(iso) / 1000;
  const half = { currentTradingPeriod: { regular: { start: sec("2026-11-27T14:30:00Z"), end: sec("2026-11-27T18:00:00Z") } } };
  assert.deepEqual(sessionFromMeta("2026-11-27", half), { open: true, half: true, source: "data provider" });
  const yesterday = { currentTradingPeriod: { regular: { start: sec("2026-12-24T14:30:00Z"), end: sec("2026-12-24T18:00:00Z") } } };
  assert.equal(sessionFromMeta("2026-12-25", yesterday).open, false); // Christmas: provider still shows the 24th
  assert.equal(sessionFromMeta("2026-12-28", null).open, true);
  assert.equal(sessionFromMeta("2026-12-05", null).open, false); // Saturday
  assert.equal(sessionFromMeta("2026-12-06", null).open, false); // Sunday
});

// ---------- settings ----------
test("settings: only allowed values, safe defaults, wrong input refused", () => {
  assert.deepEqual(clean({ auto: "yes", risk: 5, loss: 2, trades: 8 }), { ...DEFAULTS, trades: 8 });
  assert.deepEqual(applyInputs(DEFAULTS, { auto: "on", risk: "1", loss: "", trades: "10" }), { auto: true, risk: 1, loss: 2, trades: 10, vetoException: true, shorts: true });
  assert.equal(applyInputs(DEFAULTS, { veto: "off" }).vetoException, false); assert.throws(() => applyInputs(DEFAULTS, { veto: "maybe" }), /veto/);
  assert.equal(clean({ vetoException: "no" }).vetoException, true, "only a real false turns the exception off");
  assert.throws(() => applyInputs(DEFAULTS, { risk: "2" }), /risk/);
  assert.throws(() => applyInputs(DEFAULTS, { auto: "maybe" }), /auto/);
  assert.equal(header({ auto: true, risk: 0.5, loss: 2, trades: 5 }, 1), "🟢 AUTO ON · risk 0.5% · daily limit 2% · trades 1/5");
  assert.ok(lowLimitWarning({ risk: 1, loss: 1 }) && !lowLimitWarning({ risk: 0.5, loss: 2 }));
});

// ---------- hot movers ----------
const Q = (symbol, price, open, prevClose, volume, avgVolume, time = 1000) => ({ symbol, price, open, prevClose, volume, avgVolume, time });
test("hot movers: scored by code, top 3 outside the morning list, liquid only, long side", () => {
  const quotes = {
    AAA: Q("AAA", 103, 100, 98, 3e6, 2e6), BBB: Q("BBB", 50, 50, 50, 1e6, 2e6), CCC: Q("CCC", 21, 20, 20, 4e6, 2e6),
    DDD: Q("DDD", 95, 100, 100, 6e6, 2e6), PEN: Q("PEN", 5, 4, 4, 9e6, 2e6), MOR: Q("MOR", 110, 100, 99, 9e6, 2e6),
    EEE: Q("EEE", 101, 100, 100, 2e6, 2e6), SPY: Q("SPY", 700, 690, 690, 9e7, 5e7),
  };
  const h = pickHotMovers(quotes, ["MOR"], 60);
  assert.deepEqual(h.map((x) => x.symbol), ["AAA", "CCC", "EEE"]); // DDD falls (long only), PEN is under $10, MOR is in the morning list
  assert.ok(hotScore(quotes.AAA, 60).rvol > 5);
});

// ---------- sizing, proposals, breakeven ----------
const stock = (symbol = "AAA", price = 100) => ({ symbol, price, atr: 2, sector: "Tech" });
const buy = { action: "BUY", confidence: 8, entry: 100, stop: 97, target: 106, independent: 2, agents: ["momentum", "volume"], reason: "x" };
test("sizing: risk % of the account, hard cap 20% even with a very close stop", () => {
  RULES.riskPct = 0.5;
  assert.equal(sizeFor(fresh(), 100, 97), 16);   // 0.5% of 10000 = 50$ / 3$ = 16
  RULES.riskPct = 1;
  assert.equal(sizeFor(fresh(), 100, 99.9), 20); // 20% cap = 2000$ / 100$
});
test("approval: approve fills, a moved price or a late answer cancels, reject removes", () => {
  RULES.riskPct = 0.5;
  let w = fresh();
  tryOrder(w, stock(), buy, D);
  const p = propose(w, "AAA", 100, 5000);
  assert.ok(p.id && p.qty === 16 && !w.pending.AAA);
  assert.match(tryOrder(w, stock(), buy, D), /already held or waiting/);
  assert.match(decideProposal(w, p.id, "approve", 100.2, 5300, D).text, /BOUGHT/);
  assert.ok(w.positions.AAA);
  w = fresh(); tryOrder(w, stock(), buy, D); let q = propose(w, "AAA", 100, 5000);
  assert.match(decideProposal(w, q.id, "approve", 100.8, 5100, D).text, /moved/);
  w = fresh(); tryOrder(w, stock(), buy, D); q = propose(w, "AAA", 100, 5000);
  assert.match(decideProposal(w, q.id, "approve", 100, 5700, D).text, /after 10 minutes/);
  w = fresh(); tryOrder(w, stock(), buy, D); q = propose(w, "AAA", 100, 5000);
  assert.ok(decideProposal(w, q.id, "reject", NaN, 5100, D).rejected);
  assert.deepEqual(w.proposals, {});
  w = fresh(); tryOrder(w, stock(), buy, D); propose(w, "AAA", 100, 5000);
  assert.equal(expireProposals(w, 5650).length, 1);
});
test("breakeven: only when up at least 1R, never lowers a stop", () => {
  const w = fresh(); tryOrder(w, stock(), buy, D); fillPending(w, "AAA", 100, D, 1);
  const e = w.positions.AAA.entry; // 100.05 with slippage, risk = e - 97
  assert.equal(moveToBreakeven(w, "AAA", e + 2), null);
  assert.match(moveToBreakeven(w, "AAA", e + 3.1), /breakeven/);
  assert.equal(w.positions.AAA.stop, e);
  assert.equal(moveToBreakeven(w, "AAA", e + 5), null);
});

// ---------- memory and AI limit ----------
test("memory: a verdict is reused for 30 minutes unless the price moved half an ATR", () => {
  const st = freshState(D);
  remember(st, "AAA", 100, { action: "PASS" }, 1000);
  assert.ok(recall(st, "AAA", 100.5, 2, 2000));
  assert.equal(recall(st, "AAA", 101.5, 2, 2000), null);
  assert.equal(recall(st, "AAA", 100, 2, 1000 + 1800), null);
});
test("AI limit: detected, counted, and every later call fails at once", async () => {
  const st = freshState(D);
  const { ask, ctl } = makeAsk(st, async () => { throw new Error("5-hour limit reached - resets 3pm"); });
  await assert.rejects(ask("x", "sonnet"), AiLimitError);
  await assert.rejects(ask("y", "sonnet"), AiLimitError);
  assert.ok(ctl.hit && st.aiCalls === 1 && st.aiLimitHits === 1);
  assert.ok(isLimitError("Fable 5.2 requires usage credits") && !isLimitError("socket hang up"));
});

// ---------- a whole scan with fake data ----------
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
test("scan, Auto-trade OFF: the trade becomes a proposal with Approve/Reject buttons, nothing is bought", async () => {
  const wd = world(); const ctx = ctxFor(wd);
  const r = await runScan(ctx);
  assert.ok(ctx.w.proposals.AAA, r.lines.join("\n"));
  assert.deepEqual(ctx.w.positions, {});
  const msg = r.alerts.find((a) => a.buttons);
  assert.match(msg.text, /Trade proposal/); assert.match(msg.buttons[0][0].callback_data, /^ap\|AAA~/);
  assert.ok(r.lines.some((l) => /🔥 Hot movers: HOT/.test(l)) && r.lines.some((l) => /HOT🔥/.test(l)));
});
test("scan, Auto-trade ON: the order is placed at once and announced; the snapshot replaced per-stock price requests", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true });
  const r = await runScan(ctx);
  assert.ok(ctx.w.positions.AAA, r.lines.join("\n"));
  assert.ok(r.alerts.some((a) => /AUTO order placed/.test(a.text)));
  assert.deepEqual(wd.calls.facts.sort(), ["AAA", "HOT", "QQQ", "SPY"].filter((s) => wd.calls.facts.includes(s)).sort());
  assert.ok(!wd.calls.facts.includes("BBB")); // screened from the snapshot only
});
test("scan: the AI limit mid-scan places no orders and says so", async () => {
  const wd = world({ aiFail: true }); const ctx = ctxFor(wd, { auto: true });
  const r = await runScan(ctx);
  assert.deepEqual(ctx.w.positions, {}); assert.deepEqual(ctx.w.proposals || {}, {});
  assert.match(r.lines[0], /AI limit reached, scan skipped/);
  assert.ok(ctx.state.aiCalls >= 3);
});
test("scan: within 30 minutes the market view and stock verdicts are reused (fewer AI calls)", async () => {
  const wd = world(); const state = freshState(D);
  const c1 = ctxFor(wd, { state, settings: { auto: false, risk: 0.5, loss: 2, trades: 5 } });
  await runScan(c1);
  const first = wd.asked.length;
  c1.w.proposals = {}; // say it was rejected and forgotten, but the verdict memory stays
  const c2 = { ...ctxFor(wd, { state, w: c1.w }), nowSec: NOW + 600 };
  await runScan(c2);
  assert.equal(wd.asked.length, first); // no new AI calls at all
});
test("scan: snapshot failure skips hot movers and scans the morning list only", async () => {
  const wd = world({ hotOk: false }); const ctx = ctxFor(wd);
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /snapshot failed/.test(l)));
  assert.ok(!r.lines.some((l) => /Hot movers/.test(l)));
});
test("scan: after 15:00 no AI and no entries; midday needs a screen score of 7", async () => {
  let wd = world(); let ctx = ctxFor(wd, { hm: "15:10" });
  let r = await runScan(ctx);
  assert.equal(wd.asked.length, 0); assert.ok(r.lines.some((l) => /No new entries/.test(l)));
  wd = world(); ctx = ctxFor(wd, { hm: "13:02" });
  r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /midday: needs 7\+/.test(l)));
  assert.equal(RULES.minConfidence, 8);
});
test("scan: the daily loss limit turns Auto-trade off and blocks new trades", async () => {
  const wd = world(); const state = freshState(D); state.dayStartEquity = 10400; // down 3.8% today
  const ctx = ctxFor(wd, { auto: true, state });
  const r = await runScan(ctx);
  assert.equal(ctx.settings.auto, false); assert.ok(state.halted);
  assert.ok(r.alerts.some((a) => /Daily loss limit/.test(a.text)));
  assert.deepEqual(ctx.w.positions, {});
});
test("management, close, approvals and settings", async () => {
  const wd = world(); const ctx = ctxFor(wd, { auto: true });
  await runScan(ctx);
  const p = ctx.w.positions.AAA; wd.quotes.AAA.price = p.entry + 2 * (p.entry - p.stop); // up 2R
  const m = await runManage({ ...ctx, nowSec: NOW + 300 });
  assert.ok(m.lines.some((l) => /breakeven/.test(l)));
  const c = await runClose({ ...ctx, nowSec: NOW + 600 });
  assert.deepEqual(ctx.w.positions, {}); assert.ok(c.lines.some((l) => /AI calls today: \d+/.test(l)));
  // approvals via the listener's batch format
  const wd2 = world(); const c2 = ctxFor(wd2);
  await runScan(c2);
  const id = c2.w.proposals.AAA.id;
  const a = await runApprove({ ...c2, nowSec: NOW + 120 }, `b1:ap|${id},auto_off`);
  assert.ok(c2.w.positions.AAA, a.lines.join("\n"));
  runSettings(c2, { auto: "on", risk: "0.25", loss: "", trades: "" });
  assert.deepEqual([c2.settings.auto, c2.settings.risk], [true, 0.25]);
});

// ---------- trend filter ----------
test("trend math: EMA20 on 5-minute closes, VWAP from today's bars only", () => {
  assert.equal(ema([1, 2, 3], 20), null);
  assert.equal(ema(Array(20).fill(10), 20), 10);
  const day = (d, n, c, v) => Array.from({ length: n }, (_, i) => ({ t: Date.parse(d + "T14:30:00Z") / 1000 + i * 300, o: c, h: c + 1, l: c - 1, c, v }));
  const t = trendFrom([...day("2026-12-03", 78, 50, 1000), ...day("2026-12-04", 3, 100, 10)], 0);
  assert.equal(t.vwap, 100);               // yesterday's bars are not in today's VWAP
  assert.ok(t.ema20 > 50 && t.ema20 < 100); // early in the day the EMA still includes yesterday
  assert.ok(aboveTrend(101, { ema20: 100, vwap: 99 }) && !aboveTrend(99.5, { ema20: 100, vwap: 99 }) && !aboveTrend(101, { ema20: null, vwap: 99 }));
});
test("trend filter: a stock below EMA20 or VWAP is skipped and reported; the next screened stock takes its place", async () => {
  const wd = world({ trend: { AAA: { ema20: 101, vwap: 99, intra: null } } }); const ctx = ctxFor(wd);
  const r = await runScan(ctx);
  assert.ok(r.lines.some((l) => /^AAA: no clear trend \(price 100, EMA20 101, VWAP 99\)/.test(l)), r.lines.join("\n"));
  assert.ok(!ctx.w.proposals?.AAA);
  assert.ok(r.lines.some((l) => /HOT🔥: above trend/.test(l)));
});
test("trend filter: when nothing is above trend, no AI is called at all (not even the market agent)", async () => {
  const below = { ema20: 1e6, vwap: 1e6, intra: null };
  const wd = world({ trend: { AAA: below, HOT: below, BBB: below, SPY: below, QQQ: below } }); const ctx = ctxFor(wd, { settings: { auto: false, risk: 0.5, loss: 2, trades: 5, shorts: false } });
  const r = await runScan(ctx);
  assert.equal(wd.asked.length, 0);
  assert.ok(r.lines.some((l) => /AAA: below trend, shorts are off/.test(l)), r.lines.join("\n"));
  assert.ok(r.lines.some((l) => /No stock with a clear trend \(above EMA20 and VWAP\)/.test(l)));
});
test("trend filter: the agents receive EMA20 and VWAP as extra context", async () => {
  const wd = world(); const ctx = ctxFor(wd);
  await runScan(ctx);
  const p = wd.prompts.find((x) => x.includes('"symbol":"AAA"'));
  assert.ok(p && /"ema20":99/.test(p) && /"vwap":98\.5/.test(p), p);
});
