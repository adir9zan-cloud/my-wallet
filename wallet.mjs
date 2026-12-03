import fs from "node:fs";
import { RULES } from "./rules.mjs";

const FILE = "wallet.json";
export const fresh = () => ({ cash: RULES.startingCash, positions: {}, pending: {}, log: [], equityLog: [] });
export const load = () => (fs.existsSync(FILE) ? { ...fresh(), ...JSON.parse(fs.readFileSync(FILE, "utf8")) } : fresh());
export const save = (w) => fs.writeFileSync(FILE, JSON.stringify(w, null, 2));

const r2 = (x) => Math.round(x * 100) / 100;
export const fee = (qty, price) => r2(Math.min(Math.max(qty * RULES.feePerShare, RULES.feeMin), qty * price * 0.02));
const dayBefore = (d) => new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10);
const realizedToday = (w, date) => w.log.filter((x) => x.type === "sell" && x.date === date).reduce((s, x) => s + x.pnl, 0);
const tradesToday = (w, date) => w.log.filter((x) => x.type === "buy" && x.date === date).length + Object.keys(w.pending).length;

// The gate: the agents suggest, this decides. Creates a waiting order, never a purchase.
export function tryOrder(w, stock, v, date) {
  const s = stock.symbol;
  const no = (why) => `${s}: blocked, ${why}`;
  if (v.action !== "BUY") return `${s}: PASS`;
  if (!Number.isFinite(v.confidence) || v.confidence < RULES.minConfidence) return no(`confidence ${v.confidence}`);
  if (![v.entry, v.stop, v.target].every(Number.isFinite) || !(v.stop < v.entry && v.entry < v.target)) return no("bad entry, stop or target");
  const rr = (v.target - v.entry) / (v.entry - v.stop);
  if (rr < RULES.minRR) return no(`reward/risk ${rr.toFixed(2)}`);
  if (!Number.isFinite(v.independent) || v.independent < RULES.minAgree) return no("not enough independent evidence");
  if (Math.abs(v.entry / stock.price - 1) * 100 > RULES.maxChasePct) return no("entry far from the price");
  const dist = (v.entry - v.stop) / stock.atr;
  if (dist < 0.25 || dist > 3) return no(`stop distance ${dist.toFixed(2)} ATR`);
  if (w.positions[s] || w.pending[s]) return no("already held or waiting");
  const e = RULES.earnings[s];
  if (e && (date === e || date === dayBefore(e))) return no("earnings");
  const clash = RULES.groups.find((g) => g.includes(s) && g.some((o) => o !== s && (w.positions[o] || w.pending[o])));
  if (clash) return no(`same group as ${clash.join("/")}`);
  const sector = stock.sector;
  if (sector && sector !== "ETF" && sector !== "unknown") {
    const same = [...Object.values(w.positions), ...Object.values(w.pending)].filter((x) => x.sector === sector).length;
    if (same >= RULES.maxOpenPerSector) return no(`sector ${sector} already has ${same} open`);
  }
  if (Object.keys(w.positions).length + Object.keys(w.pending).length >= RULES.maxOpen) return no("too many open positions");
  if (tradesToday(w, date) >= RULES.maxTradesPerDay) return no("daily trade limit");
  if (realizedToday(w, date) <= -(RULES.startingCash * RULES.dailyLossPct) / 100) return no("daily loss limit");
  w.pending[s] = { entry: v.entry, stop: v.stop, target: v.target, date, agents: v.agents || [], reason: v.reason, sector: stock.sector ?? null };
  return `${s}: ORDER entry ${v.entry}, stop ${v.stop}, target ${v.target}`;
}

// Next run: the waiting order is filled at the new price plus slippage, or cancelled if the price left the plan.
export function fillPending(w, symbol, price, date, ts) {
  const p = w.pending[symbol];
  if (!p) return null;
  delete w.pending[symbol];
  const px = r2(price * (1 + RULES.slippagePct / 100));
  if (px > p.entry * (1 + RULES.maxChasePct / 100) || px <= p.stop) return `${symbol}: order cancelled, price ${px} left the plan`;
  let qty = Math.min(
    Math.floor((RULES.startingCash * RULES.riskPct / 100) / (px - p.stop)),
    Math.floor((RULES.startingCash * RULES.maxPositionPct / 100) / px),
  );
  while (qty > 0 && qty * px + fee(qty, px) > w.cash) qty--;
  if (qty < 1) return `${symbol}: order cancelled, not enough cash`;
  const f = fee(qty, px);
  w.cash = r2(w.cash - qty * px - f);
  w.positions[symbol] = { qty, entry: px, stop: p.stop, target: p.target, date, agents: p.agents, buyFee: f, checkedTs: ts, sector: p.sector ?? null };
  w.log.push({ date, type: "buy", symbol, qty, price: px, fee: f, agents: p.agents, reason: p.reason });
  return `BOUGHT ${qty} ${symbol} at ${px}, fee ${f}`;
}

function sell(w, symbol, px, date, why) {
  const p = w.positions[symbol];
  const f = fee(p.qty, px);
  const pnl = r2((px - p.entry) * p.qty - p.buyFee - f);
  w.cash = r2(w.cash + p.qty * px - f);
  delete w.positions[symbol];
  w.log.push({ date, type: "sell", symbol, qty: p.qty, price: px, fee: f, pnl, why, agents: p.agents });
  return `SOLD ${symbol} at ${px} (${why}), net ${pnl}$`;
}

// Walks the 5-minute bars since the last check. The stop is checked first, which is the cautious choice.
export function checkExit(w, symbol, bars, date) {
  const p = w.positions[symbol];
  if (!p) return null;
  for (const b of bars) {
    if (b.t <= p.checkedTs) continue;
    if (b.l <= p.stop) return sell(w, symbol, r2(Math.min(p.stop, b.o) * (1 - RULES.slippagePct / 100)), date, "stop");
    if (b.h >= p.target) return sell(w, symbol, r2(Math.max(p.target, b.o)), date, "target");
    p.checkedTs = b.t;
  }
  return null;
}

export const sellAtClose = (w, symbol, price, date) =>
  w.positions[symbol] ? sell(w, symbol, r2(price * (1 - RULES.slippagePct / 100)), date, "close") : null;
export const cancelPending = (w) => { for (const k of Object.keys(w.pending)) delete w.pending[k]; };

export const equity = (w, prices) =>
  r2(w.cash + Object.entries(w.positions).reduce((s, [k, p]) => s + p.qty * (prices[k] ?? p.entry), 0));
export function recordEquity(w, date, eq, spy) {
  const row = { date, equity: eq, spy };
  const i = w.equityLog.findIndex((e) => e.date === date);
  if (i >= 0) w.equityLog[i] = row; else w.equityLog.push(row);
}

export function stats(w, sinceDate = "0000-00-00") {
  const sells = w.log.filter((x) => x.type === "sell" && x.date >= sinceDate);
  const wins = sells.filter((x) => x.pnl > 0), losses = sells.filter((x) => x.pnl <= 0);
  const sum = (a) => a.reduce((s, x) => s + x.pnl, 0);
  const byAgent = {}, bySymbol = {};
  for (const t of sells) {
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
    fees: r2(w.log.filter((x) => x.date >= sinceDate).reduce((s, x) => s + (x.fee || 0), 0)),
    byAgent, bySymbol,
  };
}
