import fs from "node:fs";
import { RULES } from "./rules.mjs";
import { capPct } from "./sizing.mjs";

const FILE = "wallet.json";
// a new wallet already holds every deposit (startingCash includes them)
export const fresh = () => ({ cash: RULES.startingCash, positions: {}, pending: {}, log: [], equityLog: [], deposits: (RULES.deposits || []).map((d) => ({ id: d.id, date: null, amount: d.amount, note: "included in the starting cash" })) });
// the money put in so far: startingCash minus deposits not yet applied to this wallet (so a report written before the
// deposit run never shows the deposit as a loss, and after it never as a profit)
export const startCashOf = (w) => RULES.startingCash - (RULES.deposits || []).filter((d) => !(w?.deposits || []).some((x) => x.id === d.id)).reduce((a, d) => a + d.amount, 0);
// an existing wallet without a "deposits" list has had none (it must not inherit fresh()'s "already included" list)
export const load = (file = FILE) => (fs.existsSync(file) ? { ...fresh(), deposits: [], ...JSON.parse(fs.readFileSync(file, "utf8")) } : fresh());
export const save = (w) => fs.writeFileSync(FILE, JSON.stringify(w, null, 2));

const r2 = (x) => Math.round(x * 100) / 100;

// ---------- sides ----------
// Every position, order, proposal, log row and journal entry has side "long" or "short". Old records without one are long.
// A short is simulated like a long: the cash for qty × entry is held back as collateral, so cash never goes negative
// and accountValue (qty × entry) is the same for both sides. Log rows: type "buy" opens a trade, "sell" closes it (for a short: sell short, then cover).
export const sideOf = (x) => (String(x?.side ?? "").toLowerCase() === "short" ? "short" : "long"); // "SHORT" (agents' facts) too
const sgn = (x) => (sideOf(x) === "short" ? -1 : 1);
// value of an open position at price px: long qty × px; short qty × (2 × entry − px) (the collateral plus the gain)
export const posValue = (p, px) => (sideOf(p) === "short" ? p.qty * (2 * p.entry - px) : p.qty * px);
// the money at risk per share, by side (entry − stop for a long, stop − entry for a short)
export const riskPer = (p, stop = p.initStop ?? p.stop) => sgn(p) * (p.entry - stop);
// a fill result that opened a trade
export const opened = (r) => typeof r === "string" && /^(BOUGHT|SHORTED) /.test(r);
// Rule 201: no new short in a stock down >= ssrPct today (from yesterday's close) or that fell >= ssrPct yesterday.
export function ssrBlocked(stock, pct = RULES.shorts?.ssrPct ?? 10) {
  const today = Number.isFinite(stock?.price) && Number.isFinite(stock?.prevClose) && stock.prevClose > 0 ? r2((stock.price / stock.prevClose - 1) * 100) : null; // rounded: exactly -10% counts
  return (today != null && today <= -pct) || (Number.isFinite(stock?.prevChgPct) && stock.prevChgPct <= -pct);
}
// The judge's confidence needed: 7 (or the learned value), 8 at midday or against the market; one less with confidenceRelief.
export const relief = () => (RULES.confidenceRelief === true ? 1 : 0);
export const needConf = (against = false) => (against ? Math.max(RULES.minConfidence, RULES.marketException?.minConfidence ?? 8) : RULES.minConfidence) - relief();
// trades per day: 0 = no limit
export const tradeLimit = (n) => (Number(n) > 0 ? Number(n) : Infinity);
export const fee = (qty, price) => r2(Math.min(Math.max(qty * RULES.feePerShare, RULES.feeMin), qty * price * 0.02));
const dayBefore = (d) => new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10);
const realizedToday = (w, date) => w.log.filter((x) => x.type === "sell" && x.date === date).reduce((s, x) => s + x.pnl, 0);
const waiting = (w) => ({ ...(w.proposals || {}), ...w.pending });
const tradesToday = (w, date) => w.log.filter((x) => x.type === "buy" && x.date === date).length + Object.keys(waiting(w)).length;
export const buysToday = (w, date) => w.log.filter((x) => x.type === "buy" && x.date === date).length;

// The gate: the agents suggest, this decides. Creates a waiting order, never a purchase.
export function tryOrder(w, stock, v, date) {
  const s = stock.symbol;
  const no = (why) => `${s}: blocked, ${why}`;
  const side = sideOf(stock), short = side === "short";
  if (v.action !== (short ? "SHORT" : "BUY")) return `${s}: PASS`; // an answer for the other side counts as PASS
  const minConf = needConf(!!stock.againstMarket);
  if (!Number.isFinite(v.confidence) || v.confidence < minConf) return no(`confidence ${v.confidence}${stock.againstMarket ? ` (market against, needs ${minConf})` : ""}`);
  const lowBar = relief() > 0 && v.confidence < minConf + relief(); // passed only because the bar was lowered
  if (![v.entry, v.stop, v.target].every(Number.isFinite) || !(short ? v.stop > v.entry && v.entry > v.target : v.stop < v.entry && v.entry < v.target)) return no("bad entry, stop or target");
  const rr = short ? (v.entry - v.target) / (v.stop - v.entry) : (v.target - v.entry) / (v.entry - v.stop);
  if (rr < RULES.minRR) return no(`reward/risk ${rr.toFixed(2)}`);
  if (!Number.isFinite(v.independent) || v.independent < RULES.minAgree) return no("not enough independent evidence");
  if (Math.abs(v.entry / stock.price - 1) * 100 > RULES.maxChasePct) return no("entry far from the price");
  const dist = Math.abs(v.entry - v.stop) / stock.atr;
  if (dist < 0.25 || dist > 3) return no(`stop distance ${dist.toFixed(2)} ATR`);
  if (w.positions[s] || waiting(w)[s]) return no("already held or waiting");
  if (short) {
    if (RULES.shortsOn === false) return no("shorts are switched off");
    if (stock.shortable !== true) return no("not shortable (S&P 500 stocks, SPY and QQQ only)");
    if (ssrBlocked(stock)) return no(`short-sale restriction (down ${RULES.shorts?.ssrPct ?? 10}% or more)`);
    const shorts = [...Object.values(w.positions), ...Object.values(waiting(w))].filter((x) => sideOf(x) === "short").length;
    if (shorts >= (RULES.shorts?.maxOpen ?? 3)) return no(`${shorts} shorts already open`);
  }
  if (stock.earnSoon) return no(`earnings soon (${stock.earnSoon})`);
  const e = RULES.earnings[s]; // backup list, used only when Yahoo gave no report date
  if (!stock.earn && e && (date === e || date === dayBefore(e))) return no("earnings");
  const clash = RULES.groups.find((g) => g.includes(s) && g.some((o) => o !== s && (w.positions[o] || waiting(w)[o])));
  if (clash) return no(`same group as ${clash.join("/")}`);
  const sector = stock.sector;
  if (sector && sector !== "ETF" && sector !== "unknown") {
    const same = [...Object.values(w.positions), ...Object.values(waiting(w))].filter((x) => x.sector === sector).length;
    if (same >= RULES.maxOpenPerSector) return no(`sector ${sector} already has ${same} open`);
  }
  if (Object.keys(w.positions).length + Object.keys(waiting(w)).length >= RULES.maxOpen) return no("too many open positions");
  if (tradesToday(w, date) >= tradeLimit(RULES.maxTradesPerDay)) return no("daily trade limit");
  if (realizedToday(w, date) <= -(startCashOf(w) * RULES.dailyLossPct) / 100) return no("daily loss limit");
  w.pending[s] = { side, entry: v.entry, stop: v.stop, target: v.target, date, agents: v.agents || [], reason: v.reason, sector: stock.sector ?? null, ...(stock.againstMarket ? { against: true } : {}), ...(lowBar ? { lowBar: true } : {}), confidence: v.confidence };
  return `${s}: ${short ? "SHORT " : ""}ORDER entry ${v.entry}, stop ${v.stop}, target ${v.target}`;
}

// The account = cash plus open positions at cost. Risk per trade and the position cap are measured on it.
export const accountValue = (w) => w.cash + Object.values(w.positions).reduce((s, p) => s + p.qty * p.entry, 0);
// Shares: pct % of the account (the sizing agent's size; without one, the highest size allowed now), never more than the cash,
// and never so many that a stop-out loses more than riskPct of the account (the 10% risk setting is this ceiling).
export function sizeFor(w, px, stop, pct) {
  const acct = accountValue(w);
  const cap = Number.isFinite(pct) && pct > 0 ? Math.min(pct, RULES.maxPositionPct ?? 50) : capPct(w);
  let qty = Math.min(Math.floor((acct * RULES.riskPct / 100) / Math.abs(px - stop)), Math.floor((acct * cap / 100) / px));
  while (qty > 0 && qty * px + fee(qty, px) > w.cash) qty--;
  return Math.max(0, qty);
}

// Next run: the waiting order is filled at the new price plus slippage, or cancelled if the price left the plan.
export function fillPending(w, symbol, price, date, ts) {
  const p = w.pending[symbol];
  if (!p) return null;
  delete w.pending[symbol];
  const short = sideOf(p) === "short";
  // slippage works against us: a buy fills higher, a short sale lower
  const px = r2(price * (1 + (short ? -1 : 1) * RULES.slippagePct / 100));
  if (short ? px < p.entry * (1 - RULES.maxChasePct / 100) || px >= p.stop : px > p.entry * (1 + RULES.maxChasePct / 100) || px <= p.stop) return `${symbol}: order cancelled, price ${px} left the plan`;
  let qty = sizeFor(w, px, p.stop, p.sizePct);
  if (qty < 1) return `${symbol}: order cancelled, not enough cash`;
  const extra = { ...(p.prob ? { prob: p.prob } : {}), ...(Number.isFinite(p.sizePct) ? { sizePct: p.sizePct } : {}), ...(p.lowBar ? { lowBar: true } : {}), ...(Number.isFinite(p.confidence) ? { confidence: p.confidence } : {}) };
  const f = fee(qty, px);
  w.cash = r2(w.cash - qty * px - f);
  w.positions[symbol] = { side: sideOf(p), qty, entry: px, stop: p.stop, initStop: p.stop, jid: p.jid ?? null, target: p.target, date, agents: p.agents, buyFee: f, checkedTs: ts, sector: p.sector ?? null, last: px, lastTs: ts, openTs: ts, src: p.src ?? "morning", votes: p.votes ?? null, ...(p.against ? { against: true } : {}), ...(p.wide ? { wide: true } : {}), ...(RULES.be1R ? { be1R: true } : {}), ...extra };
  w.log.push({ date, type: "buy", side: sideOf(p), symbol, qty, price: px, fee: f, agents: p.agents, reason: p.reason, ts, jid: p.jid ?? null, src: p.src ?? "morning", stop: p.stop, target: p.target, votes: p.votes ?? null, ...(p.against ? { against: true } : {}), ...(p.wide ? { wide: true } : {}), ...extra });
  return `${short ? "SHORTED" : "BOUGHT"} ${qty} ${symbol} at ${px}, fee ${f}`;
}

// The sell row carries the whole trade (entry, first stop, R, time held, why it ended), so the app can show one row per trade.
// exit: stop / target / breakeven (the stop had been moved to the entry) / close.
function sell(w, symbol, px, date, why, ts) {
  const p = w.positions[symbol];
  const f = fee(p.qty, px);
  const k = sgn(p), short = k < 0;
  const pnl = r2(k * (px - p.entry) * p.qty - p.buyFee - f);
  w.cash = r2(w.cash + posValue(p, px) - f); // a cover returns the collateral plus the gain (or minus the loss)
  delete w.positions[symbol];
  const risk = riskPer(p), opened = p.openTs ?? null;
  w.log.push({ date, type: "sell", side: sideOf(p), symbol, qty: p.qty, price: px, fee: f, pnl, why, agents: p.agents,
    exit: why === "stop" && (short ? p.stop <= p.entry : p.stop >= p.entry) ? "breakeven" : why, entry: p.entry, initStop: p.initStop ?? p.stop, target: p.target ?? null,
    r: risk > 0 ? r2((k * (px - p.entry)) / risk) : null, ts: Number.isFinite(ts) ? ts : null, openTs: opened,
    heldMin: Number.isFinite(ts) && Number.isFinite(opened) ? Math.max(0, Math.round((ts - opened) / 60)) : null,
    rNet: risk > 0 ? r2(pnl / (risk * p.qty)) : null, // R after both fees
    src: p.src ?? "morning", jid: p.jid ?? null, ...(p.against ? { against: true } : {}), ...(p.wide ? { wide: true } : {}),
    ...(p.prob ? { prob: p.prob } : {}), ...(Number.isFinite(p.sizePct) ? { sizePct: p.sizePct } : {}), ...(p.lowBar ? { lowBar: true } : {}), ...(Number.isFinite(p.confidence) ? { confidence: p.confidence } : {}) });
  return `${short ? "COVERED" : "SOLD"} ${symbol} at ${px} (${why}), net ${pnl}$`;
}

// Walks the 5-minute bars since the last check. The stop is checked first, which is the cautious choice.
export function checkExit(w, symbol, bars, date) {
  const p = w.positions[symbol];
  if (!p) return null;
  const short = sideOf(p) === "short";
  for (const b of bars) {
    if (b.t <= p.checkedTs) continue;
    if (short) { // mirrored: the stop is above, the target below; a bar touching both counts as the stop
      if (b.h >= p.stop) return sell(w, symbol, r2(Math.max(p.stop, b.o) * (1 + RULES.slippagePct / 100)), date, "stop", b.t);
      if (b.l <= p.target) return sell(w, symbol, r2(Math.min(p.target, b.o)), date, "target", b.t);
      const risk = riskPer(p);
      if (p.be1R && risk > 0 && p.stop > p.entry && b.l <= p.entry - risk) p.stop = p.entry;
      p.checkedTs = b.t;
      continue;
    }
    if (b.l <= p.stop) return sell(w, symbol, r2(Math.min(p.stop, b.o) * (1 - RULES.slippagePct / 100)), date, "stop", b.t);
    if (b.h >= p.target) return sell(w, symbol, r2(Math.max(p.target, b.o)), date, "target", b.t);
    // learned exit style: once the price reached +1R, the stop moves to the entry (from the next bar, like the simulation)
    const risk = p.entry - (p.initStop ?? p.stop);
    if (p.be1R && risk > 0 && p.stop < p.entry && b.h >= p.entry + risk) p.stop = p.entry;
    p.checkedTs = b.t;
  }
  return null;
}

export const sellAtClose = (w, symbol, price, date, ts) =>
  w.positions[symbol] ? sell(w, symbol, r2(price * (1 - sgn(w.positions[symbol]) * RULES.slippagePct / 100)), date, "close", ts) : null;
export const cancelPending = (w) => { for (const k of Object.keys(w.pending)) delete w.pending[k]; };

// Value now: each position at this run's price, else the last saved price, else the buy price.
export const equity = (w, prices = {}) =>
  r2(w.cash + Object.entries(w.positions).reduce((s, [k, p]) => s + posValue(p, prices[k] ?? p.last ?? p.entry), 0));

// Saves the current price of every open position, so the app (which can't call Yahoo) shows real values.
export function markPositions(w, stocks, nowSec) {
  for (const [sym, p] of Object.entries(w.positions)) {
    const s = stocks[sym];
    if (s && Number.isFinite(s.price) && s.price > 0) { p.last = s.price; p.lastTs = Number.isFinite(s.time) ? s.time : nowSec; }
  }
}
// Open P&L of a position at its last price: dollars (after the buy fee, like the wallet value) and R (against the first stop).
export function openPnl(p) {
  const px = p.last ?? p.entry, risk = riskPer(p), k = sgn(p);
  return { usd: r2(k * (px - p.entry) * p.qty - (p.buyFee || 0)), r: risk > 0 ? r2((k * (px - p.entry)) / risk) : null };
}
export function recordEquity(w, date, eq, spy) {
  const row = { date, equity: eq, spy };
  const i = w.equityLog.findIndex((e) => e.date === date);
  if (i >= 0) w.equityLog[i] = row; else w.equityLog.push(row);
}

export function stats(w, sinceDate = "0000-00-00") {
  const sells = w.log.filter((x) => x.type === "sell" && x.date >= sinceDate);
  const wins = sells.filter((x) => x.pnl > 0), losses = sells.filter((x) => x.pnl <= 0);
  const sum = (a) => a.reduce((s, x) => s + x.pnl, 0);
  const byAgent = {}, bySymbol = {}, bySide = {}, byAgentSide = { long: {}, short: {} };
  for (const t of sells) {
    for (const a of t.agents || []) {
      const g = (byAgentSide[sideOf(t)][a] ||= { trades: 0, net: 0 });
      g.trades++; g.net = r2(g.net + t.pnl);
    }
    const sd = (bySide[sideOf(t)] ||= { trades: 0, wins: 0, net: 0, rTotal: 0 });
    sd.trades++; if (t.pnl > 0) sd.wins++; sd.net = r2(sd.net + t.pnl); if (Number.isFinite(t.r)) sd.rTotal = r2(sd.rTotal + t.r);
    for (const a of t.agents || []) {
      const g = (byAgent[a] ||= { trades: 0, net: 0 });
      g.trades++; g.net = r2(g.net + t.pnl);
    }
    const g = (bySymbol[t.symbol] ||= { trades: 0, net: 0 });
    g.trades++; g.net = r2(g.net + t.pnl);
  }
  return {
    trades: sells.length,
    winRate: sells.length ? r2((wins.length / sells.length) * 100) : null,
    avgWin: wins.length ? r2(sum(wins) / wins.length) : null,
    avgLoss: losses.length ? r2(sum(losses) / losses.length) : null,
    net: r2(sum(sells)),
    // results in R (1R = the money risked on that trade), so trades taken at different risk settings compare fairly
    rTrades: sells.filter((x) => Number.isFinite(x.r)).length,
    rTotal: r2(sells.filter((x) => Number.isFinite(x.r)).reduce((s, x) => s + x.r, 0)),
    rAvg: sells.some((x) => Number.isFinite(x.r)) ? r2(sells.filter((x) => Number.isFinite(x.r)).reduce((s, x) => s + x.r, 0) / sells.filter((x) => Number.isFinite(x.r)).length) : null,
    fees: r2(w.log.filter((x) => x.date >= sinceDate).reduce((s, x) => s + (x.fee || 0), 0)),
    byAgent, bySymbol, bySide, byAgentSide,
  };
}

// ---------- approvals (Auto-trade OFF) ----------
// A decision the gate accepted becomes a proposal that waits for Approve / Reject in Telegram.
export function propose(w, symbol, price, nowSec, extra = {}) {
  const p = w.pending[symbol];
  if (!p) return null;
  delete w.pending[symbol];
  w.proposals ||= {};
  const id = `${symbol}~${Math.floor(nowSec).toString(36)}`;
  w.proposals[symbol] = { ...p, ...extra, id, created: Math.floor(nowSec), price, qty: sizeFor(w, r2(price * (1 + sgn(p) * RULES.slippagePct / 100)), p.stop, p.sizePct) }; // sized at the fill price (with slippage), like the fill
  return w.proposals[symbol];
}
export const APPROVE_SEC = 600;      // 10 minutes to answer
export const APPROVE_MOVE_PCT = 0.5; // cancel if the price moved more than this from the proposed entry
// Proposals older than 10 minutes are cancelled. Returns the cancelled ones.
export function expireProposals(w, nowSec, graceSec = 0) {
  const gone = [];
  for (const [s, p] of Object.entries(w.proposals || {})) {
    if (nowSec - p.created >= APPROVE_SEC + graceSec) { gone.push({ symbol: s, ...p }); delete w.proposals[s]; }
  }
  return gone;
}
// Approve or reject one proposal. price = the latest price when the answer arrives.
// tapSec = when you tapped the button (from Telegram). The run may start later if it waited behind a scan.
export function decideProposal(w, id, decision, price, nowSec, date, { halted = false, tapSec, shortsOff = false } = {}) {
  const symbol = Object.keys(w.proposals || {}).find((k) => w.proposals[k].id === id);
  if (!symbol) return { ok: false, text: "That proposal is no longer open (already answered or expired)." };
  const p = w.proposals[symbol];
  delete w.proposals[symbol];
  const base = { symbol, msgId: p.msgId };
  if (decision !== "approve") return { ...base, ok: true, rejected: true, text: `❌ Rejected ${symbol}.` };
  const answered = Number.isFinite(tapSec) && tapSec <= nowSec && tapSec >= p.created - 60 ? tapSec : nowSec;
  if (answered - p.created > APPROVE_SEC) return { ...base, ok: false, text: `⌛ ${symbol}: approved after 10 minutes, cancelled.` };
  if (halted) return { ...base, ok: false, text: `🛑 ${symbol}: daily loss limit reached today, cancelled.` };
  if (shortsOff && sideOf(p) === "short") return { ...base, ok: false, text: `${symbol}: short trades were switched off, cancelled.` };
  if (!Number.isFinite(price)) return { ...base, ok: false, text: `${symbol}: no fresh price, cancelled.` };
  const moved = Math.abs(price / p.entry - 1) * 100;
  if (moved > APPROVE_MOVE_PCT) return { ...base, ok: false, text: `${symbol}: price ${price} moved ${moved.toFixed(2)}% from the proposed entry ${p.entry}, cancelled.` };
  w.pending[symbol] = p;
  const r = fillPending(w, symbol, price, date, nowSec);
  return { ...base, ok: opened(r), text: opened(r) ? `✅ ${r} · stop ${p.stop} · target ${p.target}` : `❌ ${r}` };
}

// 15:30 management: a trade that is up at least 1R (profit >= its initial risk) gets its stop moved to the entry price.
export function moveToBreakeven(w, symbol, price) {
  const p = w.positions[symbol];
  if (!p || !Number.isFinite(price)) return null;
  const risk = riskPer(p), k = sgn(p);
  if (!(risk > 0) || k * (p.stop - p.entry) >= 0 || k * (price - p.entry) < risk) return null;
  p.stop = p.entry;
  return `🔒 ${symbol}${k < 0 ? " (short)" : ""}: up ${((k * (price - p.entry)) / risk).toFixed(1)}R, stop moved to breakeven ${p.entry}`;
}

// ---------- deposits ----------
// Each deposit in RULES.deposits is applied once: cash goes up, every equity row saved before it moves up by the same
// amount (the original value is kept as "before"), so returns since the start stay continuous. Returns the lines to report.
export function applyDeposits(w, date, state = null, list = RULES.deposits || []) {
  const out = [];
  w.deposits ||= [];
  for (const d of list) {
    if (!d?.id || !(d.amount > 0) || w.deposits.some((x) => x.id === d.id)) continue;
    w.cash = r2(w.cash + d.amount);
    for (const row of w.equityLog || []) { if (row.before == null) row.before = row.equity; row.equity = r2(row.equity + d.amount); }
    if (state && Number.isFinite(state.dayStartEquity)) state.dayStartEquity = r2(state.dayStartEquity + d.amount);
    if (state?.mark && Number.isFinite(state.mark.equity)) state.mark.equity = r2(state.mark.equity + d.amount);
    w.deposits.push({ id: d.id, date, amount: d.amount, note: d.note ?? "" });
    out.push(`💵 Deposit of $${d.amount.toLocaleString("en-US")} added (${d.note ?? ""}). Cash now $${w.cash.toLocaleString("en-US")}. History kept.`);
  }
  return out;
}
