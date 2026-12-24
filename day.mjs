// One trading day: scans, the 15:30 management scan, the close, approvals and settings.
// Outside access (Yahoo, Claude) comes in through `data` and `ask`, so everything here can be tested offline.
import fs from "node:fs";
import { RULES } from "./rules.mjs";
import {
  tryOrder, fillPending, checkExit, sellAtClose, cancelPending, equity, recordEquity,
  propose, expireProposals, decideProposal, moveToBreakeven, buysToday, markPositions, openPnl, opened, sideOf, ssrBlocked, needConf, tradeLimit, applyDeposits, startCashOf,
} from "./wallet.mjs";
import { runSizing, baseRates } from "./sizing.mjs";
import { timeRuleForTrades, timeRuleLines } from "./timerule.mjs";
import { screen, lightStock, aboveTrend, belowTrend } from "./data.mjs";
import { runMarket, runPipeline } from "./agents.mjs";
import { pickHotMovers, breadthOf, breadthText } from "./universe.mjs";
import { shadowSymbols, gradeShadows, shadowLines } from "./shadow.mjs";
import { whatIfTable } from "./replay.mjs";
import { AiLimitError } from "./ai.mjs";
import { recall, remember, marketFresh } from "./state.mjs";
import { scanRules, lastEntry } from "./schedule.mjs";
import { applyInputs } from "./settings.mjs";
import { approveButtons } from "./telegram.mjs";
import { addEntry, findEntry, features, trackRange, recordExits, updateFollowUps, bandOf, seenToday, regimeOf } from "./journal.mjs";
import { offSidesOf } from "./tuning.mjs";
import { DEFAULT_PARAMS, runLearning, lessonsForJudge, weightFor, recordsForAgents, learningOn, notAppliedNote, LEARN, weightsText } from "./learn.mjs";
import { loadExpiries, expiryWarnings } from "./watchdog.mjs";
import { earningsInfo, earningsSoon, earningsText } from "./earnings.mjs";
import { addNearMiss, standardPlan, gradeNearMisses, nearLines, NEAR } from "./nearmiss.mjs";

const BASE = { screenMin: RULES.screenMin, minConfidence: RULES.minConfidence };
const r2 = (x) => Math.round(x * 100) / 100;
const hhmmNY = (sec) => sec ? new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" }).format(new Date(sec * 1000)) : "?";

// The app's buttons decide risk, daily limit and trades; midday scans get stricter thresholds.
// Learned thresholds (learning.json) replace the defaults; midday keeps its stricter minimum on top.
export function applySettings(settings, strict = false, params = null) {
  RULES.riskPct = settings.risk;
  RULES.dailyLossPct = settings.loss;
  RULES.maxTradesPerDay = settings.trades;
  const conf = params?.minConfidence ?? BASE.minConfidence, scr = params?.screenMin ?? BASE.screenMin;
  RULES.screenMin = strict ? Math.max(RULES.midday.screenMin, scr) : scr;
  RULES.minConfidence = strict ? Math.max(RULES.midday.minConfidence, conf) : conf;
  RULES.be1R = params?.be1R === true; // learned exit style: stop to the entry once a trade reaches +1R
  RULES.marketException.on = settings?.vetoException !== false; // the owner's switch for the veto exception
  RULES.shortsOn = settings?.shorts !== false;                 // the owner's switch for short trades (default on)
}
const J = (ctx) => (ctx.journal ||= { entries: [] });
// An approval tapped in time may wait in line behind a scan; the scan keeps the proposal a little longer for it.
const EXPIRE_GRACE_SEC = 5 * 60;
const learned = (ctx) => ctx.learning?.params ?? DEFAULT_PARAMS;

// ---------- cached daily stats (one Yahoo request per symbol per day) ----------
const CACHE = "daily-cache.json";
export function loadCache(date, file = CACHE) {
  try { const c = JSON.parse(fs.readFileSync(file, "utf8")); if (c.date === date && c.stats) return c; } catch {}
  return { date, stats: {} };
}
export const saveCache = (c, file = CACHE) => fs.writeFileSync(file, JSON.stringify(c));

// Stocks for this run: snapshot + cached daily stats. A full per-stock fetch only when the snapshot has no price.
async function loadStocks(symbols, ctx, quotes) {
  const stocks = {}, failed = [], noQuote = [];
  for (const sym of symbols) {
    try {
      const q = quotes?.[sym];
      if (q && q.price > 0) {
        let ds = ctx.cache.stats[sym];
        if (!ds) { ds = await ctx.data.daily(sym, ctx.date); ctx.cache.stats[sym] = ds; ctx.yahoo += 1; }
        stocks[sym] = lightStock(sym, q, ds, ctx.minutesSinceOpen);
      } else if (ctx.w.positions[sym] || sym === "SPY" || sym === "QQQ") {
        stocks[sym] = await ctx.data.facts(sym, { spyCloses: ctx.cache.stats.SPY?.closes31 });
        ctx.yahoo += 3;
      } else { // no quote: it could not be bought anyway (report date unknown), so no 3 extra requests for each of 100 stocks
        noQuote.push(sym); continue;
      }
      stocks[sym].sector = ctx.sectors[sym] ?? ctx.w.positions[sym]?.sector ?? "unknown";
      // report dates from Yahoo's quote; earnings.json is the backup when Yahoo has none
      const info = earningsInfo(q);
      stocks[sym].earn = info;
      // no quote at all (the snapshot failed): the report date is unknown, so no NEW position in it (exits still work).
      // Found by the simulator: a stock reporting that day was bought during a failed-snapshot scan.
      stocks[sym].earnSoon = info ? earningsSoon(info, ctx.nowSec, ctx.date) : !q && sym !== "SPY" && sym !== "QQQ" ? "report date unknown (no quote this scan)" : null;
      stocks[sym].nextEarnings = info ? earningsText(info, ctx.nowSec) : RULES.earnings[sym] ?? "unknown";
    } catch (e) {
      // a young stock (under a year of history) is not a data problem: skipped quietly, not counted as a Yahoo failure
      if (/not enough history/.test(e.message)) failed.push(`${sym}: skipped, less than a year of price history`);
      else failed.push(`${sym}: FAILED, ${e.message}`);
    }
  }
  if (noQuote.length) failed.push(`no quote for ${noQuote.length} stock${noQuote.length > 1 ? "s" : ""} (${noQuote.slice(0, 8).join(", ")}${noQuote.length > 8 ? ", ..." : ""}): skipped this scan`);
  return { stocks, failed };
}

async function snapshot(ctx, symbols) {
  try {
    const r = await ctx.data.quotes(symbols);
    ctx.yahoo += r.calls;
    return { quotes: r.quotes, note: `snapshot of ${Object.keys(r.quotes).length} stocks OK` };
  } catch (e) { return { quotes: null, note: `snapshot failed (${e.message})` }; }
}

// Exits on the 5-minute bars of open positions (the only per-stock intraday request when nothing is bought).
async function checkExits(ctx, stocks, lines, failed) {
  const barsBy = {};
  for (const sym of Object.keys(ctx.w.positions)) {
    try { barsBy[sym] = await ctx.data.bars5m(sym); ctx.yahoo += 1; trackRange(ctx.w.positions[sym], barsBy[sym]); }
    catch (e) { failed.push(`${sym}: exit check FAILED, ${e.message}`); }
  }
  const before = structuredClone(ctx.w.positions); // after the price ranges were updated, so the results include them
  for (const [sym, bars] of Object.entries(barsBy)) { const x = checkExit(ctx.w, sym, bars, ctx.date); if (x) lines.push(x); }
  recordExits(J(ctx), ctx.w, before, ctx.date);
}

function dailyLoss(ctx, prices, lines, alerts) {
  const eq = equity(ctx.w, prices);
  // normally set by the 09:00 morning run; if that run failed, the same rule (cash + positions at their buy price),
  // never today's marked value, which would hide a drop that already happened
  if (ctx.state.dayStartEquity == null) ctx.state.dayStartEquity = r2(ctx.w.cash + Object.values(ctx.w.positions).reduce((s, p) => s + p.qty * p.entry, 0));
  const down = ((ctx.state.dayStartEquity - eq) / ctx.state.dayStartEquity) * 100;
  if (!ctx.state.halted && down >= ctx.settings.loss) {
    ctx.state.halted = true;
    if (ctx.settings.auto) { ctx.settings.auto = false; ctx.settingsChanged = "daily loss limit reached"; }
    const t = `🛑 Daily loss limit: down ${down.toFixed(2)}% today (limit ${ctx.settings.loss}%). Auto-trade OFF, no new trades today.`;
    lines.push(t); alerts.push({ text: t });
  }
  return eq;
}

// Current prices of open positions are saved (for the app), then the daily loss check uses them.
// state.mark keeps today's result as of this scan: the app's "Today" card reads the same numbers the bot uses.
function markAndCheck(ctx, stocks, lines, alerts) {
  markPositions(ctx.w, stocks, ctx.nowSec);
  const prices = Object.fromEntries(Object.values(stocks).map((s) => [s.symbol, s.price]));
  const eq = dailyLoss(ctx, prices, lines, alerts);
  const start = ctx.state.dayStartEquity;
  ctx.state.mark = { ts: stocks.SPY?.time ?? ctx.nowSec, equity: eq, dayPct: start ? r2(((eq - start) / start) * 100) : null };
  return eq;
}
export function openLine(w) {
  const pos = Object.entries(w.positions);
  if (!pos.length) return null;
  return "Open: " + pos.map(([sym, p]) => { const o = openPnl(p); return `${p.side === "short" ? "🔻" : ""}${sym} ${o.usd >= 0 ? "+" : ""}${o.usd}$${o.r != null ? ` (${o.r >= 0 ? "+" : ""}${o.r}R)` : ""}`; }).join(", ");
}

function expire(ctx, lines, alerts) {
  for (const p of expireProposals(ctx.w, ctx.nowSec, EXPIRE_GRACE_SEC)) {
    lines.push(`⌛ ${p.symbol}: proposal expired (no answer in 10 min).`);
    alerts.push({ removeButtons: p.msgId });
  }
}

// Every agent's answer for one deal, kept with the proposal, the position and the trade (the app shows it).
// detail = the journal detail of a fresh decision: { answers, support, bear, judge }.
export function compactVotes(detail, needed = RULES.minAgree) {
  if (!detail?.answers) return null;
  const agents = Object.fromEntries(Object.entries(detail.answers).map(([a, x]) => [a, x.failed ? { failed: true }
    : { action: x.action ?? null, vote: x.vote ?? (x.action === "LONG"), confidence: x.confidence ?? null, why: x.why ?? null, evidence: (x.evidence || []).slice(0, 3) }]));
  const j = detail.judge;
  return { agents, support: detail.support ?? null, needed, bear: detail.bear ? String(detail.bear).slice(0, 600) : null,
    judge: j ? { action: j.action ?? null, confidence: j.confidence ?? null, reason: j.reason ?? null } : null };
}
// "For: momentum, volume · Against: news, levels" (the full reasons are in the app)
export function votesLine(v) {
  if (!v?.agents) return "";
  const e = Object.entries(v.agents), yes = e.filter(([, x]) => x.vote).map(([a]) => a), no = e.filter(([, x]) => !x.vote && !x.failed).map(([a]) => a), off = e.filter(([, x]) => x.failed).map(([a]) => a);
  return `For (${yes.length}/${e.length}): ${yes.join(", ") || "-"} · Against: ${no.join(", ") || "-"}${off.length ? ` · No answer: ${off.join(", ")}` : ""}`;
}

const pc = (x) => `${Math.round(x * 100)}%`;
const sizeLine = (p) => (Number.isFinite(p.sizePct) ? `Size ${p.sizePct}% of the account${Number.isFinite(p.prob?.t) ? ` · target ${pc(p.prob.t)} / stop ${pc(p.prob.s)} / neither ${pc(Math.max(0, 1 - p.prob.t - p.prob.s))} · edge ${p.prob.ev}` : p.prob?.failed ? " (sizing agent failed: smallest size)" : ""}${p.lowBar ? " · ⬇️ passed the lowered bar (max 10%)" : ""}\n` : "");
export function proposalText(sym, p) {
  if (sideOf(p) === "short") {
    const rr = (p.entry - p.target) / (p.stop - p.entry);
    return `🟡 Trade proposal (answer within 10 min)\n${p.hot ? "🔥 hot mover\n" : ""}${p.against ? `⚡ against the market: the market is strong today, this stock lags SPY${Number.isFinite(p.vsSpy) ? ` by ${p.vsSpy}%` : ""}\n` : ""}🔻 SHORT ${sym} · sell short ${p.qty} shares at about ${p.entry} (~$${Math.round(p.qty * p.price)})\n` +
      `Entry ${p.entry} · Stop ${p.stop} (above the entry) · Target ${p.target}\nRisk ≈ $${Math.round((p.stop - p.price) * p.qty)} · reward/risk ${rr.toFixed(1)}\n` + sizeLine(p) +
      `Why: ${p.reason ?? ""}\n${p.votes ? `${votesLine(p.votes)}\nEvery agent's reason: in the app` : `Agents: ${(p.agents || []).join(", ") || "-"}`}`;
  }
  const rr = (p.target - p.entry) / (p.entry - p.stop);
  return `🟡 Trade proposal (answer within 10 min)\n${p.hot ? (p.wide ? "🔥🌐 hot mover from outside the S&P 500\n" : "🔥 hot mover\n") : ""}${p.global ? "🌐 market-wide premarket mover\n" : ""}${p.against ? `⚡ against the market: the market is weak today, this stock beats SPY${Number.isFinite(p.vsSpy) ? ` by ${p.vsSpy}%` : ""}\n` : ""}${sym} · LONG · ${p.qty} shares (~$${Math.round(p.qty * p.price)})\n` +
    `Entry ${p.entry} · Stop ${p.stop} · Target ${p.target}\nRisk ≈ $${Math.round((p.price - p.stop) * p.qty)} · reward/risk ${rr.toFixed(1)}\n` + sizeLine(p) +
    `Why: ${p.reason ?? ""}\n${p.votes ? `${votesLine(p.votes)}\nEvery agent's reason: in the app` : `Agents: ${(p.agents || []).join(", ") || "-"}`}`;
}

// ---------- a scan ----------
// ctx: { w, state, settings, now, half, date, nowSec, ask, ctl, data, universe, sectors, today, methods, cache }
export async function runScan(ctx) {
  const { w, state, settings, now, half, date, nowSec, data } = ctx;
  const lines = [], alerts = [], failedAll = [];
  const rules = scanRules(now, half);
  ctx.minutesSinceOpen = rules.minutesSinceOpen; ctx.yahoo = 0;
  const P = learned(ctx), band = bandOf(now.min);
  applySettings(settings, rules.strict, P);

  // 1. one snapshot for the whole S&P 500 (prices for everything below + hot movers)
  const uni = [...new Set([...ctx.universe.map((u) => u.symbol), "SPY", "QQQ", ...ctx.today.symbols])];
  const snap = await snapshot(ctx, uni);
  updateFollowUps(J(ctx), snap.quotes, nowSec); // what skipped ideas did in the last hour
  // 🔥 hot movers: the S&P 500 snapshot plus stocks moving across the whole market today (one screener request);
  // if the market-wide list fails, the S&P 500 alone is used. Only while new entries are possible.
  const uniSet = new Set(ctx.universe.map((u) => u.symbol));
  let wide = {}, wideNote = "";
  const canEnter = rules.entries && !state.halted && !P.avoidBands.includes(band) && buysToday(w, date) + Object.keys(w.proposals || {}).length < tradeLimit(settings.trades);
  if (snap.quotes && ctx.data.intraday && canEnter) {
    try { const r = await ctx.data.intraday(); ctx.yahoo += r.calls; wide = Object.fromEntries(Object.entries(r.quotes || {}).filter(([s]) => !uniSet.has(s))); }
    catch (e) { wideNote = `market-wide hot list failed (${e.message}), S&P 500 only`; }
  }
  const allQuotes = snap.quotes ? { ...wide, ...snap.quotes } : null;
  const hot = allQuotes ? pickHotMovers(allQuotes, ctx.today.symbols, rules.minutesSinceOpen, 3, uniSet) : []; // S&P 500 stocks: strong fallers count too
  const hotSet = new Set(hot.map((h) => h.symbol));
  const wideSet = new Set(hot.filter((h) => wide[h.symbol]).map((h) => h.symbol)); // 🔥🌐 hot, from outside the S&P 500
  for (const sym of wideSet) { // their sector, so the per-sector limit applies (one request per stock per day, cached)
    ctx.cache.sectors ||= {};
    if (!(sym in ctx.cache.sectors) && ctx.data.sector) { try { ctx.cache.sectors[sym] = await ctx.data.sector(sym); ctx.yahoo += 1; } catch { ctx.cache.sectors[sym] = null; } }
    if (ctx.cache.sectors[sym]) ctx.sectors[sym] = ctx.cache.sectors[sym];
  }
  const globalSet = new Set(ctx.today.global || []); // 🌐 market-wide premarket movers of today
  const askedSet = new Set(ctx.today.requested || []); // 👤 stocks you asked for in the chat
  const mark = (sym) => `${hotSet.has(sym) ? "🔥" : ""}${globalSet.has(sym) || wideSet.has(sym) ? "🌐" : ""}${askedSet.has(sym) ? "👤" : ""}`;
  const tradable = [...new Set([...ctx.today.symbols, ...hot.map((h) => h.symbol)])].filter((s) => s !== "SPY" && s !== "QQQ"); // market gauges, never traded
  const needed = [...new Set(["SPY", "QQQ", ...tradable, ...Object.keys(w.positions), ...Object.keys(w.pending), ...Object.keys(w.proposals || {})])];
  const { stocks, failed } = await loadStocks(needed, ctx, allQuotes);
  failedAll.push(...failed);
  const spy = stocks.SPY;
  const dataLine = () => `Data: ${snap.note}${Object.keys(wide).length ? ` + ${Object.keys(wide).length} market-wide movers` : ""}${wideNote ? ` · ${wideNote}` : ""} · Yahoo requests this scan: ${ctx.yahoo} · newest price ${hhmmNY(spy?.time)} NY`;
  if (!spy?.time || nowSec - spy.time > 40 * 60) return { lines: [`No fresh market data (market closed or data delayed). Nothing done.`, dataLine(), ...failedAll], alerts };

  // 2. housekeeping: old waiting orders, exits, expired proposals, daily loss
  for (const sym of Object.keys(w.pending)) { const s = stocks[sym]; if (s) { const f = fillPending(w, sym, s.price, date, s.time ?? nowSec); if (f) lines.push(f); } }
  await checkExits(ctx, stocks, lines, failedAll);
  expire(ctx, lines, alerts);
  markAndCheck(ctx, stocks, lines, alerts);

  // near misses (information only): saved during the scan, listed in every report that ends after the screen
  const nearCount = { n: 0 }, nearNew = [];
  const src = (sym) => (globalSet.has(sym) ? "global" : hotSet.has(sym) ? "hot" : "morning");
  const near = (sym, stage, check, plan) => { if (sym !== "SPY" && sym !== "QQQ" && addNearMiss(w, { date, ts: stocks[sym]?.time ?? nowSec, symbol: sym, src: src(sym), stage, check, plan }, nearCount)) nearNew.push(`${sym}${mark(sym)} (${check})`); };
  const nearLine = () => (nearNew.length ? [`🎯 Near misses: ${nearNew.join(", ")}`] : []);

  // 3. may this scan open anything?
  const finish = () => ({ lines: [...lines, ...nearLine(), ...(openLine(w) ? [openLine(w)] : []), dataLine(), ...failedAll], alerts, hot });
  if (!rules.entries) { lines.push(`No new entries at ${now.hm} NY (new positions only 09:30-${lastEntry(half)}).`); return finish(); }
  if (state.halted) { lines.push("No new entries: daily loss limit reached today."); return finish(); }
  if (P.avoidBands.includes(band)) { lines.push(`🧠 No new entries: the system learned that ${band} scans lose money.`); return finish(); }
  if (buysToday(w, date) + Object.keys(w.proposals || {}).length >= tradeLimit(settings.trades)) { lines.push(`No new entries: max ${settings.trades} new trades today reached.`); return finish(); }

  // 4. the screen (plain code)
  const busy = (s) => w.positions[s] || w.pending[s] || w.proposals?.[s];
  // no new position in a stock that reports before the next open (or when it is unclear whether today's report happened)
  const soon = tradable.filter((s) => stocks[s]?.earnSoon && !busy(s) && s !== "SPY" && s !== "QQQ");
  if (soon.length) lines.push("📅 Earnings soon, skipped: " + soon.slice(0, 8).map((s) => `${s}${mark(s)} (${stocks[s].earnSoon})`).join(", ") + (soon.length > 8 ? ` +${soon.length - 8} more` : ""));
  const ranked = tradable.filter((s) => stocks[s] && !busy(s) && !stocks[s].earnSoon).map((s) => ({ s: stocks[s], ...screen(stocks[s]) })).sort((a, b) => b.score - a.score);
  if (hot.length) lines.push("🔥 Hot movers: " + hot.map((h) => `${h.symbol}${wideSet.has(h.symbol) ? "🌐" : ""} (volume x${h.rvol}, ${h.move >= 0 ? "+" : ""}${h.move}% from open, gap ${h.gap}%)`).join(", "));
  { // 100+ stocks: list only those that passed or came within 1 point (a Telegram message holds about 4,000 characters)
    const shown = ranked.filter((r) => r.score >= RULES.screenMin - 1).slice(0, 25), rest = ranked.length - shown.length;
    lines.push(`Screen${rules.strict ? " (midday: needs 7+)" : ""}, ${ranked.length} stocks: ` + (shown.map((r) => `${r.s.symbol}${mark(r.s.symbol)} ${r.score}`).join(", ") || "none close") + (rest > 0 ? ` · ${rest} more below ${RULES.screenMin - 1}` : ""));
  }
  const passed = ranked.filter((r) => r.score >= RULES.screenMin);
  // near misses: one point short of the screen
  for (const r of ranked.filter((r) => r.score === RULES.screenMin - 1)) near(r.s.symbol, "screen", `screen score ${r.score} (needs ${RULES.screenMin})`, standardPlan(r.s.price, r.s.atr));
  if (!passed.length) { lines.push("No stock passed the screen. No agents were called."); return finish(); }

  // 4b. trend filter (plain code) decides the side before any agent is asked:
  // above both EMA20 (5-minute bars) and today's VWAP → long candidate; below both → short candidate
  // (only stocks that can be shorted, with shorts switched on); in between → NO_TREND (the journal's old name: BELOW_TREND).
  // Up to RULES.trendChecks screened stocks are checked, until RULES.screenTop of them have a side.
  const shortsOn = settings.shorts !== false;
  const canShort = (sym) => shortsOn && (uniSet.has(sym) || sym === "SPY" || sym === "QQQ") && !wideSet.has(sym) && !globalSet.has(sym); // S&P 500 + SPY/QQQ only, never 🌐 or 🔥🌐
  const picks = [];
  for (const r of passed.slice(0, RULES.trendChecks ?? 4)) {
    if (picks.length >= RULES.screenTop) break;
    const sym = r.s.symbol, tag = mark(sym);
    let t;
    try { t = await data.trend(sym); ctx.yahoo += 1; } catch (e) { lines.push(`${sym}${tag}: trend check FAILED (${e.message}), skipped`); continue; }
    const fmt = `price ${r.s.price}, EMA20 ${t.ema20 ?? "n/a"}, VWAP ${t.vwap ?? "n/a"}`;
    if (aboveTrend(r.s.price, t, P.trendMarginPct)) { r.s.side = "long"; picks.push({ ...r, trend: t, side: "long" }); lines.push(`${sym}${tag}: above trend (${fmt})`); continue; }
    if (belowTrend(r.s.price, t, P.trendMarginPct) && canShort(sym)) {
      if (ssrBlocked(r.s)) { lines.push(`${sym}${tag}: below trend, but no new short (short-sale restriction: down ${RULES.shorts?.ssrPct ?? 10}%+ today or yesterday)`); continue; }
      r.s.side = "short"; r.s.shortable = true; picks.push({ ...r, trend: t, side: "short" }); lines.push(`🔻 ${sym}${tag}: below trend, short candidate (${fmt})`); continue;
    }
    const below = belowTrend(r.s.price, t, P.trendMarginPct);
    lines.push(`${sym}${tag}: ${below ? `below trend, ${shortsOn ? "cannot be shorted (S&P 500, SPY and QQQ only)" : "shorts are off"}` : "no clear trend"} (${fmt}${P.trendMarginPct ? `, needs ±${P.trendMarginPct}%` : ""})`);
    const lvl = Math.max(...[t.ema20, t.vwap].filter(Number.isFinite)) * (1 + (P.trendMarginPct || 0) / 100);
    const short = Number.isFinite(lvl) && lvl > 0 ? ((lvl - r.s.price) / lvl) * 100 : Infinity;
    if (short > 0 && short <= NEAR.trendPct) near(sym, "trend", `below trend by ${r2(short)}%`, standardPlan(r.s.price, r.s.atr));
    else if (canShort(sym) && !below) { // close to being a short candidate: the mirrored near miss
      const lo = Math.min(...[t.ema20, t.vwap].filter(Number.isFinite)) * (1 - (P.trendMarginPct || 0) / 100);
      const up = Number.isFinite(lo) && lo > 0 ? ((r.s.price - lo) / lo) * 100 : Infinity;
      if (up > 0 && up <= NEAR.trendPct) near(sym, "trend", `above the short line by ${r2(up)}%`, standardPlan(r.s.price, r.s.atr, "short"));
    }
    if (!seenToday(J(ctx), sym, date, "NO_TREND") && !seenToday(J(ctx), sym, date, "BELOW_TREND")) addEntry(J(ctx), { date, ts: nowSec, symbol: sym, action: "NO_TREND", ...features({ s: r.s, trend: t, score: r.score, hot: hotSet.has(sym), global: globalSet.has(sym), wide: wideSet.has(sym), band, slot: ctx.slotId, side: "long" }) });
  }
  if (!picks.length) { lines.push(`No stock with a clear trend (above${shortsOn ? " or below" : ""} EMA20 and VWAP). No agents were called.`); return finish(); }

  // 5. the agents. All answers first; orders only if the whole AI part finished (never half-decided).
  const decided = [];
  const spyMove = spy.movePct;
  try {
    let market = marketFresh(state, nowSec);
    if (market) lines.push(`Market (view from ${Math.round((nowSec - market.ts) / 60)} min ago): ${market.stance}. ${market.reason}`);
    else {
      const ctxList = [];
      for (const sym of ["SPY", "QQQ"]) {
        try { ctxList.push(await data.facts(sym, { spyCloses: ctx.cache.stats.SPY?.closes31 })); ctx.yahoo += 3; } catch { if (stocks[sym]) ctxList.push(stocks[sym]); }
      }
      const breadth = snap.quotes ? breadthOf(snap.quotes, ctx.universe.map((u) => u.symbol)) : null;
      market = await runMarket(ctxList, ctx.ask, breadth);
      state.market = { ...market, ts: nowSec, breadth };
      market = state.market; // with its breadth, so this scan's journal entries carry it too
      lines.push(`Market: ${market.stance}. ${market.reason}${breadth ? `\n${breadthText(breadth)}` : ""}`);
    }
    // learned: on some market types the judge may need a higher confidence (never lower than everywhere else)
    const regimeNow = regimeOf(market.breadth?.upTodayPct, market.stance), byRegime = P.minConfBy?.[regimeNow];
    if (Number.isFinite(byRegime) && byRegime > RULES.minConfidence) { RULES.minConfidence = byRegime; lines.push(`Market type ${regimeNow}: the judge needs ${needConf(false)} today (learned from this market type).`); }
    // market view by side: longs are blocked on AGAINST_LONG, shorts on SUPPORTS_LONG; each with the ⚡ exception
    // (a stock beating SPY by 3%+ for a long, lagging it by 3%+ for a short; the judge then needs 8)
    const X = RULES.marketException || {};
    const vs = (s) => (Number.isFinite(s.movePct) && Number.isFinite(spyMove) ? r2(s.movePct - spyMove) : null);
    const vetoSide = market.stance === "AGAINST_LONG" ? "long" : market.stance === "SUPPORTS_LONG" ? "short" : null;
    if (vetoSide) {
      const mine = picks.filter((p) => p.side === vetoSide), other = picks.filter((p) => p.side !== vetoSide);
      const ok = (p) => vs(p.s) != null && (vetoSide === "long" ? vs(p.s) >= X.minVsSpyPct : vs(p.s) <= -X.minVsSpyPct);
      const strong = X.on ? mine.filter(ok) : [];
      for (const p of mine.filter((x) => !strong.includes(x))) { // recorded, so the app shows who was stopped and the close shows what they did
        const sym = p.s.symbol;
        const need = vetoSide === "long" ? `+${X.minVsSpyPct}%` : `-${X.minVsSpyPct}%`;
        if (!seenToday(J(ctx), sym, date, "MARKET_VETO")) addEntry(J(ctx), { date, ts: nowSec, symbol: sym, action: "MARKET_VETO", gate: `market ${vetoSide === "long" ? "against longs" : "supports longs (no shorts)"}${vs(p.s) != null ? `, ${vs(p.s) >= 0 ? "+" : ""}${vs(p.s)}% vs SPY (needs ${need})` : ""}`,
          ...features({ s: p.s, trend: p.trend, score: p.score, hot: hotSet.has(sym), global: globalSet.has(sym), wide: wideSet.has(sym), market, band, slot: ctx.slotId, side: p.side }) });
      }
      if (!strong.length && !other.length) {
        lines.push(vetoSide === "long" ? `Market veto: no new buys${X.on ? ` (no stock beats SPY by ${X.minVsSpyPct}%+ since the open)` : ""}.`
          : `Market supports longs: no new shorts${X.on ? ` (no stock lags SPY by ${X.minVsSpyPct}%+ since the open)` : ""}.`);
        return finish();
      }
      if (mine.length) lines.push(vetoSide === "long"
        ? (strong.length ? `Market veto, except strong stocks: ${strong.map((p) => `${p.s.symbol}${mark(p.s.symbol)} ${vs(p.s) >= 0 ? "+" : ""}${vs(p.s)}% vs SPY`).join(", ")} (judge needs ${needConf(true)}).` : `Market veto: no new buys.`)
        : (strong.length ? `Market supports longs, shorts only for weak stocks: ${strong.map((p) => `${p.s.symbol}${mark(p.s.symbol)} ${vs(p.s)}% vs SPY`).join(", ")} (judge needs ${needConf(true)}).` : `Market supports longs: no new shorts.`));
      for (const p of strong) { p.s.againstMarket = true; p.vsSpy = vs(p.s); }
      picks.splice(0, picks.length, ...picks.filter((p) => other.includes(p) || strong.includes(p)));
    }
    const learn = { records: recordsForAgents(ctx.learning), lessons: ctx.learning ? lessonsForJudge(ctx.learning) : "", ideas: ctx.ideas || [],
      recordFor: (a, side) => recordsForAgents(ctx.learning, side)?.[a],
      offSides: offSidesOf(ctx.tuning),  // a method agent's side removed by the biweekly review
      weightFor: (a, side = "long") => weightFor(ctx.learning, a, { market: market.stance, band, side }) }; // an agent's weight for this side, in today's market and time of day
    for (const pick of picks) {
      const { s, trend } = pick;
      const mem0 = recall(state, s.symbol, s.price, s.atr, nowSec), mem = mem0 && sideOf(mem0) === pick.side ? mem0 : null; // a verdict for the other side is not reused
      if (mem) { decided.push({ stock: { ...s, side: pick.side }, decision: mem, cached: true, price: s.price, time: s.time, pick, votes: mem.agents || [] }); continue; }
      try {
        const f = await data.facts(s.symbol, { spyCloses: ctx.cache.stats.SPY?.closes31, intra: trend.intra }); ctx.yahoo += trend.intra ? 2 : 3;
        Object.assign(f, { side: pick.side === "short" ? "SHORT" : "LONG", ...(pick.side === "short" ? { shortable: true, prevChgPct: s.prevChgPct ?? null } : {}) });
        if (s.againstMarket) Object.assign(f, { againstMarket: true, marketNote: pick.side === "short"
          ? `The market SUPPORTS longs today. This short is considered only because the stock lags SPY by ${pick.vsSpy}% since the open. Be strict: a trade needs judge confidence ${needConf(true)}.`
          : `The market is AGAINST new longs today. This stock is considered only because it beats SPY by ${pick.vsSpy}% since the open. Be strict: a trade needs judge confidence ${needConf(true)}.` });
        Object.assign(f, { sector: s.sector, nextEarnings: s.nextEarnings, earn: s.earn, earnSoon: s.earnSoon, vsSpyPct: Number.isFinite(spyMove) ? r2(f.movePct - spyMove) : null,
          ema20: trend.ema20, vwap: trend.vwap }); // extra context for the agents
        const r = await runPipeline(f, market, ctx.ask, ctx.methods, learn);
        if (ctx.ctl.hit) throw new AiLimitError("limit");
        const det = { answers: r.answers, support: r.support, bear: r.bear, judge: r.bear ? r.decision : null };
        remember(state, s.symbol, s.price, { ...r.decision, side: pick.side, agents: r.votes.map((v) => v.agent), votes: compactVotes(det) }, nowSec);
        decided.push({ stock: f, decision: r.decision, price: s.price, time: s.time, pick, votes: r.votes.map((v) => v.agent),
          detail: { answers: r.answers, support: r.support, bear: r.bear ? String(r.bear).slice(0, 600) : null,
            judge: r.bear ? { ...r.decision, agents: undefined } : null, market: { stance: market.stance, reason: market.reason },
            rules: { minConfidence: needConf(false), screenMin: RULES.screenMin, trendMarginPct: P.trendMarginPct, riskPct: RULES.riskPct, minAgree: RULES.minAgree },
            facts: { price: f.price, atr: f.atr, relVol: f.relVol, gapPct: f.gapPct, movePct: f.movePct, vsSpyPct: f.vsSpyPct, ema20: f.ema20, vwap: f.vwap, orBreak: f.orBreak, sma50: f.sma50, sma200: f.sma200 } } });
      } catch (e) {
        if (e instanceof AiLimitError || ctx.ctl.hit) throw new AiLimitError(String(e.message));
        // an unreadable AI answer is an AI problem, not a market-data one (kept out of the "Yahoo failing" count)
        failedAll.push(`${s.symbol}: ${/JSON/i.test(e.message) ? "AI answer unreadable" : "FAILED"}, ${e.message}`);
      }
    }
  } catch (e) {
    if (e instanceof AiLimitError || ctx.ctl.hit) {
      lines.unshift("⚠️ AI limit reached, scan skipped (no new orders).");
      return finish();
    }
    throw e;
  }

  // 6. the gate decides; then either an automatic order or a proposal for approval
  const market = state.market;
  // near misses from the agents' part: one agent short, judge confidence within 1 point, or one gate rule
  // (thresholds only: capacity limits like sector, open positions or the daily limits are not near misses)
  const THRESHOLD_RULES = /reward\/risk|independent evidence|stop distance|entry far/;
  function nearFromDecision(d, res) {
    const sym = d.stock.symbol, dec = d.decision, sup = d.detail?.support, short = sideOf(d.stock) === "short";
    const judgePlan = { entry: dec.entry, stop: dec.stop, target: dec.target, from: "judge", ...(short ? { side: "short" } : {}) };
    if (dec.action !== (short ? "SHORT" : "BUY")) {
      if (Number.isFinite(sup) && sup >= RULES.minAgree - 1 && sup < RULES.minAgree) {
        const v = Object.values(d.detail?.answers || {}).find((a) => a && (short ? a.action === "SHORT" && a.stop > a.entry && a.entry > a.target : a.action === "LONG" && a.stop < a.entry && a.entry < a.target));
        near(sym, "agents", `agents for it ${sup} (needs ${RULES.minAgree})`, v ? { entry: v.entry, stop: v.stop, target: v.target, from: "agent", ...(short ? { side: "short" } : {}) } : standardPlan(d.price, d.stock.atr, short ? "short" : "long"));
      }
      return;
    }
    const conf = dec.confidence, need = needConf(!!d.stock.againstMarket);
    if (Number.isFinite(conf) && conf < need && conf >= need - 1) near(sym, "judge", `judge confidence ${conf} (needs ${need}${d.stock.againstMarket ? ", market against" : ""})`, judgePlan);
    else if (THRESHOLD_RULES.test(res)) near(sym, "gate", res.replace(`${sym}: blocked, `, ""), judgePlan);
  }
  for (const d of decided) {
    const short = sideOf(d.stock) === "short", want = short ? "SHORT" : "BUY";
    const sym = d.stock.symbol, tag = `${short ? "🔻 " : ""}${mark(sym) ? `${mark(sym)} ` : ""}${d.stock.againstMarket ? "⚡ " : ""}`;
    let res = tryOrder(w, d.stock, d.decision, date);
    const reason = d.decision.reason ?? "";
    let ordered = /: (SHORT )?ORDER /.test(res), sizing = null;
    // the sizing agent: chance of winning → size (sizing.mjs). No edge → no trade.
    if (ordered) {
      try {
        ctx.baseRates ??= baseRates(J(ctx), w); // once per scan
        sizing = await runSizing(d.stock, { ...d.decision, lowBar: !!w.pending[sym]?.lowBar }, d.detail, w, ctx.ask, d.decision.sizingP, { base: ctx.baseRates, closeAt: half ? "12:50" : "15:50" });
        const m = state.memory?.[sym]; // kept with the 30-minute verdict, so a reused verdict reuses the estimate too
        if (m?.decision && !sizing.reused) m.decision.sizingP = sizing.qAi ? { q: sizing.qAi, why: sizing.agentWhy } : { failed: true };
      }
      catch (e) { if (!(e instanceof AiLimitError)) throw e; sizing = null; }
      if (!sizing || sizing.skip) {
        delete w.pending[sym]; ordered = false;
        res = `${sym}: blocked, ${sizing ? `sizing: ${sizing.why}` : "AI limit reached before sizing"}`;
      } else {
        const pr = sizing.failed ? { failed: true, pct: sizing.pct, cap: sizing.cap, why: sizing.why }
          : { t: sizing.q.t, s: sizing.q.s, tAi: sizing.qAi.t, sAi: sizing.qAi.s, winR: sizing.winR, lossR: sizing.lossR, flatR: sizing.flatR, costR: sizing.costR, ev: sizing.ev, pct: sizing.pct, cap: sizing.cap,
            ...(sizing.real ? { real: sizing.real, weight: sizing.weight } : {}), ...(sizing.lowBarCap ? { lowBarCap: true } : {}), why: sizing.agentWhy || sizing.why };
        Object.assign(w.pending[sym], { sizePct: sizing.pct, prob: pr });
        res += ` · size ${sizing.pct}% (${sizing.why})`;
      }
    }
    // a verdict reused from the last 30 minutes was already written down; only a new order counts again
    const jid = d.cached && !ordered ? null : addEntry(J(ctx), {
      date, ts: nowSec, symbol: sym, cached: !!d.cached, votes: d.votes || [],
      action: d.decision.action !== want ? "PASS" : ordered ? (settings.auto ? "TRADE" : "PROPOSED") : "BLOCKED",
      judgeAction: d.decision.action ?? null, judgeConf: Number.isFinite(d.decision.confidence) ? d.decision.confidence : null, gate: res, detail: d.detail ?? null,
      ...(sizing ? { sizing: { t: sizing.q?.t ?? null, s: sizing.q?.s ?? null, tAi: sizing.qAi?.t ?? null, sAi: sizing.qAi?.s ?? null, ev: sizing.ev ?? null, pct: sizing.pct, skip: !!sizing.skip } } : {}),
      ...(ordered && w.pending[sym]?.lowBar ? { lowBar: true } : {}),
      ...((ctx.ideas || []).some((i) => i.id === d.decision.idea) ? { idea: d.decision.idea } : {}), // the owner's idea this decision followed
      ...features({ s: d.pick.s, trend: d.pick.trend, score: d.pick.score, hot: hotSet.has(sym), global: globalSet.has(sym), wide: wideSet.has(sym), market, band, slot: ctx.slotId, against: !!d.stock.againstMarket, side: d.pick.side }),
    });
    if (!ordered && !d.cached) nearFromDecision(d, res);
    if (!ordered) { lines.push(`${tag}${res}${d.cached ? " (verdict from the last 30 min)" : ""}\n${reason}`); continue; }
    w.pending[sym].jid = jid;
    w.pending[sym].votes = d.detail ? compactVotes(d.detail) : d.decision.votes ?? null; // every agent's answer, for the app
    w.pending[sym].src = globalSet.has(sym) ? "global" : hotSet.has(sym) ? "hot" : "morning"; // which list it came from
    if (wideSet.has(sym)) w.pending[sym].wide = true; // a 🔥 hot mover from outside the S&P 500
    if (settings.auto) {
      const p = w.pending[sym];
      const f = fillPending(w, sym, d.price, date, d.time ?? nowSec);
      if (!opened(f)) { const e = findEntry(J(ctx), jid); if (e) { e.action = "BLOCKED"; e.traded = false; e.gate = f; } }
      lines.push(`${tag}${f}${opened(f) && sizing ? ` · size ${sizing.pct}% (${sizing.why})` : ""}\n${reason}`);
      if (opened(f)) alerts.push({ text: `${short ? "🔻 AUTO short placed" : "🟢 AUTO order placed"}\n${tag}${f}\nStop ${p.stop}${short ? " (above the entry)" : ""} · Target ${p.target}\n${sizeLine(p)}Why: ${reason}` });
    } else {
      const p = propose(w, sym, d.price, ctx.clock ? ctx.clock() : nowSec, { hot: hotSet.has(sym), global: globalSet.has(sym), wide: wideSet.has(sym), ...(d.stock.againstMarket ? { vsSpy: d.pick.vsSpy } : {}) }); // the 10 minutes start when it is sent
      if (!p || p.qty < 1) {
        delete w.proposals?.[sym]; lines.push(`${tag}${sym}: not enough cash for this trade.`);
        const e = findEntry(J(ctx), jid); if (e) { e.action = "BLOCKED"; e.gate = "not enough cash"; }
        continue;
      }
      lines.push(`${tag}${sym}: proposal sent to Telegram (entry ${p.entry}, stop ${p.stop}, target ${p.target}, ${p.qty} shares).\n${reason}`);
      alerts.push({ text: proposalText(sym, p), buttons: approveButtons(p.id), proposal: sym });
    }
  }
  return finish();
}

// ---------- 15:30 management: exits and breakeven, never a new position ----------
export async function runManage(ctx) {
  const { w } = ctx;
  const lines = [], alerts = [], failed = [];
  ctx.yahoo = 0; ctx.minutesSinceOpen = 360;
  applySettings(ctx.settings, false, learned(ctx));
  const held = Object.keys(w.positions);
  expire(ctx, lines, alerts);
  cancelPending(w);
  if (!held.length) return { lines: ["No open positions to manage.", ...lines], alerts };
  const snap = await snapshot(ctx, [...held, "SPY"]);
  const { stocks, failed: f1 } = await loadStocks([...held, "SPY"], ctx, snap.quotes);
  failed.push(...f1);
  await checkExits(ctx, stocks, lines, failed);
  for (const sym of Object.keys(w.positions)) { const m = moveToBreakeven(w, sym, stocks[sym]?.price); if (m) lines.push(m); }
  markAndCheck(ctx, stocks, lines, alerts);
  if (!lines.length) lines.push(`Holding: ${Object.keys(w.positions).join(", ")}. No exits, no stop changes.`);
  if (openLine(w)) lines.push(openLine(w));
  return { lines: [...lines, `Data: ${snap.note} · Yahoo requests: ${ctx.yahoo}`, ...failed], alerts };
}

// ---------- close: sell everything, daily summary with AI calls used ----------
export async function runClose(ctx) {
  const { w, date } = ctx;
  const lines = [], alerts = [], failed = [];
  ctx.yahoo = 0; ctx.minutesSinceOpen = 380;
  expire(ctx, lines, alerts);
  for (const [sym, p] of Object.entries(w.proposals || {})) { lines.push(`${sym}: proposal cancelled at the close.`); alerts.push({ removeButtons: p.msgId }); delete w.proposals[sym]; }
  const syms = [...new Set([...Object.keys(w.positions), "SPY"])];
  const journalSyms = [...new Set(J(ctx).entries.filter((e) => e.date === date && !e.traded).map((e) => e.symbol))];
  let snap = await snapshot(ctx, [...new Set([...syms, ...journalSyms])]);
  let { stocks, failed: f1 } = await loadStocks(syms, ctx, snap.quotes);
  const freshPx = (s) => !!s?.time && ctx.nowSec - s.time <= 180 * 60;
  // a data failure must never leave a position open overnight (positions are up to 50% of the account): try once more,
  // and if SPY still fails, close every position that has its own fresh price
  if (!freshPx(stocks.SPY) && Object.keys(w.positions).length) {
    snap = await snapshot(ctx, [...new Set([...syms, ...journalSyms])]);
    ({ stocks, failed: f1 } = await loadStocks(syms, ctx, snap.quotes));
  }
  failed.push(...f1);
  const spyOk = freshPx(stocks.SPY);
  if (!spyOk && !Object.keys(w.positions).some((s) => freshPx(stocks[s]))) return { lines: [Object.keys(w.positions).length ? `⚠️ No prices at the close: ${Object.keys(w.positions).join(", ")} still OPEN. Check them.` : "No trading data today (holiday?). Nothing done.", ...failed], alerts: Object.keys(w.positions).length ? [{ text: `⚠️ Close: no prices, positions still open: ${Object.keys(w.positions).join(", ")}` }] : alerts, noData: true };
  if (!spyOk) failed.push("SPY price missing at the close: positions were closed at their own prices; today's equity row is not saved.");
  await checkExits(ctx, stocks, lines, failed);
  const beforeFlat = structuredClone(w.positions);
  if (RULES.flatAtClose) for (const sym of Object.keys(w.positions)) { const s = stocks[sym]; if (s) { const c = sellAtClose(w, sym, s.price, date, s.time ?? ctx.nowSec); if (c) lines.push(c); } }
  recordExits(J(ctx), w, beforeFlat, date);
  if (RULES.flatAtClose && Object.keys(w.positions).length) { const t = `⚠️ No price at the close for ${Object.keys(w.positions).join(", ")}: still OPEN. Check them.`; lines.push(t); alerts.push({ text: t }); }
  cancelPending(w);
  const prices = Object.fromEntries(Object.values(stocks).map((s) => [s.symbol, s.price]));
  const eq = equity(w, prices);
  if (spyOk) recordEquity(w, date, eq, stocks.SPY.price);
  const ds = ctx.state.dayStartEquity;
  ctx.state.mark = { ts: stocks.SPY?.time ?? ctx.nowSec, equity: eq, dayPct: ds ? r2(((eq - ds) / ds) * 100) : null };
  const first = w.equityLog[0];
  const pct = (a, b) => (b ? `${(((a / b) - 1) * 100).toFixed(2)}%` : "n/a");
  const startCash = startCashOf(w); // the wallet started with this; the first saved close is already after day one
  const sells = w.log.filter((x) => x.type === "sell" && x.date === date);
  const dayNet = r2(sells.reduce((s, x) => s + (x.pnl || 0), 0));
  updateFollowUps(J(ctx), snap.quotes, ctx.nowSec, { close: true, date });
  // near misses of today: what they would have done (5-minute bars, one request per stock)
  const nearSyms = [...new Set((w.near?.items || []).filter((i) => i.status === "open" && i.date === date).map((i) => i.symbol))].slice(0, 20);
  const nearBars = {};
  for (const sym of nearSyms) { try { nearBars[sym] = await ctx.data.bars5m(sym); ctx.yahoo += 1; } catch (e) { failed.push(`${sym}: near-miss bars FAILED, ${e.message}`); } }
  gradeNearMisses(w, date, nearBars);
  // shadow trades: every idea not taken today, played out with its plan; real trades replayed with both exit styles
  for (const sym of shadowSymbols(J(ctx), w, date)) {
    if (nearBars[sym]) continue;
    try { nearBars[sym] = await ctx.data.bars5m(sym); ctx.yahoo += 1; } catch (e) { failed.push(`${sym}: shadow bars FAILED, ${e.message}`); }
  }
  gradeShadows(J(ctx), w, date, nearBars);
  timeRuleForTrades(w, date, nearBars, { half: ctx.half }); // the 90-minute rule, logged only
  if (ctx.saveBars) { try { ctx.saveBars(date, nearBars); } catch (e) { failed.push(`saving today's prices for replays FAILED, ${e.message}`); } } // for what-if replays
  let learnLine = "";
  if (ctx.learning) {
    const l = runLearning(J(ctx), ctx.learning, date, { allowChange: false });
    const L = ctx.learning;
    L.whatIf = whatIfTable(J(ctx), { params: { ...DEFAULT_PARAMS, ...(L.params || {}) }, settings: ctx.settings, w, bars: ctx.bars || (() => null), today: date, startCash: startCashOf(w) });
    const on = learningOn(L);
    learnLine = `🧠 Journal: ${J(ctx).entries.filter((e) => e.date === date).length} decisions today · ${L.trades} closed trades · ${L.graded} agent votes graded` +
      (on ? `. ${l.lessons.length} lessons active.` : `. Learning starts after ${LEARN.startAfterTrades} real trades (${Math.min(L.trades, LEARN.startAfterTrades)} of ${LEARN.startAfterTrades}).`) +
      (Object.keys(L.weights).length ? `\nVote weights${on ? "" : `, ${notAppliedNote(L)}`}: ${weightsText(L.weights)}` : "");
    for (const text of l.messages) alerts.push({ text }); // "learning started" goes out as its own message
  }
  return {
    lines: [
      lines.join("\n") || "Nothing left to sell at the close.",
      `\nToday: ${buysToday(w, date)} new trades, ${sells.length} closed, net ${dayNet}$`,
      `Equity: ${eq}$ (${pct(eq, startCash)} since the start)`,
      ...(spyOk && first ? [`SPY since the start: ${pct(stocks.SPY.price, first.spy)}`] : []),
      `AI calls today: ${ctx.state.aiCalls}${ctx.state.aiLimitHits ? ` (AI limit reached ${ctx.state.aiLimitHits}x)` : ""}`,
      ...(learnLine ? [learnLine] : []),
      ...nearLines(w, date),
      ...shadowLines(J(ctx), date),
      ...timeRuleLines(w.log.filter((x) => x.type === "sell" && x.date === date), " today"),
      ...expiryWarnings(ctx.expiries ?? loadExpiries(), date), // keys that stop working soon
      ...failed,
    ], alerts,
  };
}

// ---------- approvals from the Telegram listener ----------
// id = "<batch>:ap|SYM~t,rj|SYM~t,auto_off"
export async function runApprove(ctx, id) {
  const lines = [], alerts = [];
  applySettings(ctx.settings, false, learned(ctx)); // your risk setting sizes the trade (an approval runs on its own, not inside a scan)
  const items = String(id || "").split(":").slice(1).join(":").split(",").filter(Boolean);
  for (const it of items) {
    if (it === "auto_off") {
      if (ctx.settings.auto) { ctx.settings.auto = false; ctx.settingsChanged = "/auto_off from Telegram"; }
      alerts.push({ text: "⚪ Auto-trade is OFF (from /auto_off)." });
      continue;
    }
    const [act, pid, tapAt] = it.split("|");
    if (!pid || !["ap", "rj"].includes(act)) continue;
    const sym = pid.split("~")[0];
    let price = NaN;
    const proposed = Object.values(ctx.w.proposals || {}).find((p) => p.id === pid);
    if (act === "ap") { try { price = (await ctx.data.lastPrice(sym)).price; } catch {} }
    const r = decideProposal(ctx.w, pid, act === "ap" ? "approve" : "reject", price, ctx.nowSec, ctx.date, { halted: ctx.state.halted, tapSec: Number(tapAt), shortsOff: ctx.settings?.shorts === false });
    // remembered at the proposed price, so the same idea is not proposed again for 30 minutes
    if (r.rejected && proposed) remember(ctx.state, sym, proposed.price ?? proposed.entry, { action: "PASS", reason: "rejected by you", side: sideOf(proposed) }, ctx.nowSec);
    const pos = ctx.w.positions[sym];
    const je = pos?.jid ? findEntry(J(ctx), pos.jid) : null;
    if (r.ok && je) { je.traded = true; je.action = "TRADE"; }
    lines.push(r.text);
    alerts.push({ removeButtons: r.msgId }, { text: r.text });
  }
  return { lines, alerts, silent: true };
}

// ---------- settings from the app ----------
export function runSettings(ctx, inputs) {
  const next = applyInputs(ctx.settings, inputs);
  Object.assign(ctx.settings, next);
  ctx.settingsChanged = "changed in the app";
  return { lines: [], alerts: [{ text: `⚙️ Settings saved. They apply from the next scan.` }], silent: true };
}
