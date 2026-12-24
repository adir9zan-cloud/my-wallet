// What-if replay: "what would the last N days have looked like with a different setting?"
// It uses every idea the judge said BUY to (real trades and shadow trades), their real or simulated results,
// and the 5-minute prices saved at each close (history/bars-YYYY-MM-DD.json) to re-play other exits.
// It only answers questions: nothing here changes a setting.
import fs from "node:fs";
import path from "node:path";
import { RULES } from "./rules.mjs";
import { simulate } from "./shadow.mjs";
import { onePerDay } from "./journal.mjs";

const r2 = (x) => Math.round(x * 100) / 100;
export const REPLAY = { dir: "history", keepDays: 90, days: 30 };
const dayMs = 864e5;

// ---------- saved prices ----------
// One small file per day: { SYMBOL: [[t, o, h, l, c], ...] }, prices rounded to cents.
export function saveBars(date, barsBy, dir = REPLAY.dir) {
  const out = {};
  for (const [s, bars] of Object.entries(barsBy || {})) if (Array.isArray(bars) && bars.length) out[s] = bars.map((b) => [b.t, r2(b.o), r2(b.h), r2(b.l), r2(b.c)]);
  if (!Object.keys(out).length) return 0;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `bars-${date}.json`), JSON.stringify(out));
  // older than 90 days: removed (the results they produced stay in the journal)
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(/^bars-(\d{4}-\d{2}-\d{2})\.json$/);
    if (m && Date.parse(date) - Date.parse(m[1]) > REPLAY.keepDays * dayMs) fs.rmSync(path.join(dir, f), { force: true });
  }
  return Object.keys(out).length;
}
export function barsReader(dir = REPLAY.dir) {
  const cache = {};
  return (date, sym) => {
    if (!(date in cache)) { try { cache[date] = JSON.parse(fs.readFileSync(path.join(dir, `bars-${date}.json`), "utf8")); } catch { cache[date] = null; } }
    const a = cache[date]?.[sym];
    return a ? a.map(([t, o, h, l, c]) => ({ t, o, h, l, c })) : null;
  };
}

// ---------- the ideas a setting could have traded ----------
// Every BUY from the judge. Taken in reality: real trades and proposals. Blocked only by the confidence rule:
// could be taken with a lower bar. Blocked by any other rule (reward/risk, limits, sectors...): never taken.
// A short idea: the judge said SHORT on a short candidate (old entries have no side: long).
const shortE = (e) => String(e?.side ?? "").toLowerCase() === "short";
const isBuy = (e) => (e.judgeAction === "BUY" || (e.judgeAction === "SHORT" && shortE(e))) && Number.isFinite(e.judgeConf);
const onlyConfidence = (e) => e.action === "BLOCKED" && /confidence/.test(e.gate || "");
export function judgedIdeas(j, since) { return j.entries.filter((e) => isBuy(e) && (!since || e.date >= since)); }

// The result of one idea under the options: R multiple, or null when it cannot be known.
function resultOf(e, o, w, bars) {
  const real = e.traded && e.outcome && Number.isFinite(e.outcome.r);
  if (o.targetR) { // a different target: played again on the saved prices
    let plan, from;
    if (real) { const b = (w?.log || []).find((x) => x.type === "buy" && x.jid === e.id); if (!b || !Number.isFinite(b.stop) || !Number.isFinite(b.ts)) return null; plan = { entry: b.price, stop: b.stop }; from = b.ts; }
    else { if (!e.shadow || !Number.isFinite(e.shadow.r)) return null; plan = { entry: e.shadow.entry, stop: e.shadow.stop }; from = e.ts; }
    const br = bars(e.date, e.symbol); if (!br) return null;
    const risk = plan.entry - plan.stop; // negative for a short: the target lands below the entry
    const s = simulate({ ...plan, target: r2(plan.entry + o.targetR * risk), ...(shortE(e) ? { side: "short" } : {}) }, br, from, { be1R: !!o.be1R });
    return s ? s.r : null;
  }
  if (o.be1R) return real ? (e.exitSim && Number.isFinite(e.exitSim.rBE) ? e.exitSim.rBE : null) : e.shadow && Number.isFinite(e.shadow.rBE) ? e.shadow.rBE : null;
  if (real) return e.outcome.r;
  return e.shadow && Number.isFinite(e.shadow.r) ? e.shadow.r : null;
}

// opts: { minConfidence, be1R, targetR, veto (false = no against-the-market trades), side ("long" / "short" = that side only), riskPct, days, startCash }
export function replay(j, opts, { w = null, bars = () => null, today = new Date().toISOString().slice(0, 10) } = {}) {
  const o = { days: REPLAY.days, startCash: RULES.startingCash, ...opts };
  const since = new Date(Date.parse(today) - o.days * dayMs).toISOString().slice(0, 10);
  const taken = onePerDay(judgedIdeas(j, since).filter((e) => e.judgeConf >= o.minConfidence && (e.traded || e.action === "PROPOSED" || e.action === "TRADE" || onlyConfidence(e)) && !(o.veto === false && e.against) && (!o.side || (shortE(e) ? "short" : "long") === o.side)));
  const rs = [], skipped = { n: 0 };
  for (const e of taken) { const r = resultOf(e, o, w, bars); if (r == null) skipped.n++; else rs.push(r); }
  const n = rs.length, total = r2(rs.reduce((s, r) => s + r, 0));
  return { n, winRate: n ? Math.round((rs.filter((r) => r > 0).length / n) * 100) : null, avgR: n ? r2(total / n) : null, totalR: total,
    usd: o.riskPct ? r2(total * (o.riskPct / 100) * o.startCash) : null, skipped: skipped.n, days: o.days };
}

// The standard what-if table, kept in learning.json (the app and the chat show it).
export function whatIfTable(j, { params, settings, w, bars, today, startCash = 10000 }) {
  // the bar in use (one less with confidenceRelief); dollars only for small fixed-risk settings (with the sizing agent the
  // money per R depends on each trade's size, so a 10% setting would overstate it)
  const risk = settings?.risk ?? 0.5;
  const base = { minConfidence: params.minConfidence - (RULES.confidenceRelief === true ? 1 : 0), be1R: !!params.be1R, veto: settings?.vetoException !== false, riskPct: risk <= 2 ? risk : null, startCash };
  const rows = [["Now", base]];
  for (const c of [6, 7, 8, 9]) if (c !== base.minConfidence) rows.push([`Judge needs ${c}`, { ...base, minConfidence: c }]);
  rows.push([base.be1R ? "Exits as planned" : "Stop to entry at +1R", { ...base, be1R: !base.be1R }]);
  for (const t of [0.75, 1, 1.5, 3]) rows.push([`Target ${t}R`, { ...base, targetR: t }]);
  if (base.veto) rows.push(["No ⚡ against-market trades", { ...base, veto: false }]);
  rows.push(["Longs only", { ...base, side: "long" }], ["Shorts only", { ...base, side: "short" }]);
  return { date: today, days: REPLAY.days, rows: rows.map(([label, o]) => ({ label, ...replay(j, o, { w, bars, today }) })) };
}
export function whatIfLines(t) {
  if (!t?.rows?.length) return [];
  const sg = (x) => (x == null ? "-" : `${x >= 0 ? "+" : ""}${x}`);
  return [`🔁 What-if, last ${t.days} days (real + simulated trades; information only, no setting changes):`,
    ...t.rows.map((r) => `- ${r.label}: ${r.n} trades${r.n ? `, ${r.winRate}% wins, average ${sg(r.avgR)}R, total ${sg(r.totalR)}R${r.usd != null ? ` (${sg(r.usd)}$)` : ""}` : ""}${r.skipped ? ` · ${r.skipped} without data` : ""}`)];
}
