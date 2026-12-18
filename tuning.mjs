// Biweekly review. The code decides by absolute criteria; the AI only words the explanation afterwards.
//   bad  = enough trades in the period AND net result after fees below zero
//   good = enough trades and net result zero or above (resets the strikes)
//   not enough trades = no verdict, strikes unchanged
// Removal needs `strikesToRemove` bad reviews in a row, at most one removal per kind per review.
// Each method agent is judged per side: its long side (the old fields: status, strikes, removedReviews) and its
// short side (methods[m].short, same fields). A side can be removed alone, e.g. "momentum: short side removed".
import fs from "node:fs";
import { RULES } from "./rules.mjs";
import { METHODS } from "./agents.mjs";
import { stats } from "./wallet.mjs";

const FILE = "tuning.json";
const PROTECTED = ["SPY"];

export function defaultTuning() {
  return {
    methods: Object.fromEntries(Object.keys(METHODS).map((m) => [m, { status: "active", strikes: 0, removedReviews: 0 }])),
    symbols: [...RULES.symbols],
    reserve: [...RULES.reserve],
    stockStrikes: {},
    lastReview: null,
    reviews: [],
  };
}

// Reads tuning.json. A missing or damaged file means the defaults, never a crash. New methods are added as active.
export function loadTuning(file = FILE) {
  const d = defaultTuning();
  try {
    if (!fs.existsSync(file)) return d;
    const t = JSON.parse(fs.readFileSync(file, "utf8"));
    const okList = (a) => Array.isArray(a) && a.every((x) => typeof x === "string");
    const out = { ...d, ...t };
    out.methods = { ...d.methods };
    for (const [m, v] of Object.entries(t.methods || {})) {
      if (METHODS[m] && ["active", "removed", "probation"].includes(v?.status)) out.methods[m] = { status: v.status, strikes: v.strikes | 0, removedReviews: v.removedReviews | 0,
        ...(["active", "removed", "probation"].includes(v.short?.status) ? { short: { status: v.short.status, strikes: v.short.strikes | 0, removedReviews: v.short.removedReviews | 0 } } : {}) };
    }
    if (!okList(t.symbols) || !t.symbols.length) out.symbols = d.symbols;
    if (!okList(t.reserve)) out.reserve = d.reserve;
    if (!out.symbols.includes("SPY")) out.symbols.unshift("SPY");
    if (!out.stockStrikes || typeof out.stockStrikes !== "object") out.stockStrikes = {};
    if (!Array.isArray(out.reviews)) out.reviews = [];
    return out;
  } catch { return d; }
}
export const saveTuning = (t, file = FILE) => fs.writeFileSync(file, JSON.stringify(t, null, 2));

// agents asked at all: at least one side still on (the pipeline skips a removed side: offSidesOf)
export function activeMethods(t) {
  const on = Object.entries(t.methods).filter(([, v]) => v.status !== "removed" || v.short?.status !== "removed").map(([m]) => m);
  return on.length ? on : Object.keys(METHODS);
}
// {agent: ["long"] / ["short"]}: the sides the biweekly review removed
export function offSidesOf(t) {
  const out = {};
  for (const [m, v] of Object.entries(t?.methods || {})) {
    const off = [...(v.status === "removed" ? ["long"] : []), ...(v.short?.status === "removed" ? ["short"] : [])];
    if (off.length) out[m] = off;
  }
  return out;
}
export const activeSymbols = (t) => [...t.symbols];

const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
export const dueForReview = (t, today) => !t.lastReview || days(t.lastReview, today) >= RULES.tuning.everyDays;

const worst = (list, key) => list.reduce((a, b) => (a == null || key(b) < key(a) ? b : a), null);

// apply=false (before learning starts, 30 real trades): the verdicts and changes are only SUGGESTED.
// Nothing about the agents changes (no strikes, no removal, no return); only the review date moves on.
export function reviewTuning(t0, w, today, { reviewStocks = RULES.universe === "fixed", apply = true } = {}) {
  if (!apply) {
    const r = reviewTuning(t0, w, today, { reviewStocks, apply: true });
    const t = JSON.parse(JSON.stringify(t0));
    t.lastReview = today;
    t.reviews = [...(t.reviews || []), { date: today, changes: [], suggested: r.changes, verdicts: r.verdicts }].slice(-20);
    return { tuning: t, changes: [], suggested: r.changes, verdicts: r.verdicts };
  }
  const R = RULES.tuning;
  const t = JSON.parse(JSON.stringify(t0));
  // trades after the previous review day only, so no trade is judged twice
  const since = t.lastReview ? new Date(Date.parse(t.lastReview) + 864e5).toISOString().slice(0, 10) : "0000-00-00";
  const st = stats(w, since);
  const changes = [], verdicts = [];

  // methods that are out come back on probation after a few reviews
  for (const [m, v] of Object.entries(t.methods)) {
    if (v.status !== "removed") continue;
    v.removedReviews++;
    if (v.removedReviews >= R.probationReviews) { v.status = "probation"; v.strikes = 0; changes.push(`שיטה ${m} חוזרת לתקופת ניסיון`); }
  }

  // judge every method that is on
  const judged = [];
  for (const [m, v] of Object.entries(t.methods)) {
    if (v.status === "removed") continue;
    const g = (st.byAgentSide?.long || st.byAgent)[m]; // the long side: long trades only
    if (!g || g.trades < R.minTradesMethod) { verdicts.push(`${m}: אין מספיק עסקאות (${g ? g.trades : 0}), בלי שיפוט`); continue; }
    if (g.net < 0) { v.strikes++; verdicts.push(`${m}: רע (${g.trades} עסקאות, ${g.net}$), פסילה ${v.strikes}`); judged.push([m, g.net]); }
    else {
      verdicts.push(`${m}: בסדר (${g.trades} עסקאות, ${g.net}$)`);
      v.strikes = 0;
      if (v.status === "probation") { v.status = "active"; changes.push(`שיטה ${m} עברה את תקופת הניסיון`); }
    }
  }
  const activeCount = () => Object.values(t.methods).filter((v) => v.status !== "removed").length;
  const eligible = judged.filter(([m]) => {
    const v = t.methods[m];
    return v.status === "probation" || v.strikes >= R.strikesToRemove;
  });
  const cut = worst(eligible, (x) => x[1]);
  if (cut && activeCount() > R.minActiveMethods) {
    const v = t.methods[cut[0]];
    v.status = "removed"; v.strikes = 0; v.removedReviews = 0;
    changes.push(`שיטה ${cut[0]} הוסרה (${cut[1]}$ אחרי עמלות)`);
  } else if (cut) verdicts.push(`${cut[0]}: מועמדת להסרה, אבל נשארו רק ${activeCount()} שיטות`);

  // the short side of every method, judged the same way on its short trades only (long trades never count here)
  const shortOf = (m) => (t.methods[m].short ||= { status: "active", strikes: 0, removedReviews: 0 });
  const shortSt = st.byAgentSide?.short || {};
  const anyShorts = Object.keys(shortSt).length > 0 || Object.values(t.methods).some((v) => v.short && v.short.status !== "active");
  if (anyShorts) {
    for (const m of Object.keys(t.methods)) {
      const v = shortOf(m);
      if (v.status !== "removed") continue;
      v.removedReviews++;
      if (v.removedReviews >= R.probationReviews) { v.status = "probation"; v.strikes = 0; changes.push(`${m}: short side back on probation`); }
    }
    const judgedS = [];
    for (const m of Object.keys(t.methods)) {
      const v = shortOf(m);
      if (v.status === "removed") continue;
      const g = shortSt[m];
      if (!g || g.trades < R.minTradesMethod) continue; // no verdict line for every quiet short side
      if (g.net < 0) { v.strikes++; verdicts.push(`${m} (short): bad (${g.trades} trades, ${g.net}$), strike ${v.strikes}`); judgedS.push([m, g.net]); }
      else {
        verdicts.push(`${m} (short): ok (${g.trades} trades, ${g.net}$)`);
        v.strikes = 0;
        if (v.status === "probation") { v.status = "active"; changes.push(`${m}: short side passed probation`); }
      }
    }
    const activeShorts = () => Object.values(t.methods).filter((v) => v.short?.status !== "removed").length;
    const cutS = worst(judgedS.filter(([m]) => shortOf(m).status === "probation" || shortOf(m).strikes >= R.strikesToRemove), (x) => x[1]);
    if (cutS && activeShorts() > R.minActiveMethods) {
      const v = shortOf(cutS[0]);
      v.status = "removed"; v.strikes = 0; v.removedReviews = 0;
      changes.push(`${cutS[0]}: short side removed (${cutS[1]}$ after fees)`);
    } else if (cutS) verdicts.push(`${cutS[0]} (short): candidate for removal, but only ${activeShorts()} short sides are left`);
  }

  // stocks of the fixed list
  if (reviewStocks) {
    const bad = [];
    for (const sym of t.symbols) {
      if (PROTECTED.includes(sym)) continue;
      const g = st.bySymbol[sym];
      if (!g || g.trades < R.minTradesStock) continue;
      if (g.net < 0) { t.stockStrikes[sym] = (t.stockStrikes[sym] || 0) + 1; verdicts.push(`${sym}: רעה (${g.trades} עסקאות, ${g.net}$), פסילה ${t.stockStrikes[sym]}`); bad.push([sym, g.net]); }
      else { t.stockStrikes[sym] = 0; verdicts.push(`${sym}: בסדר (${g.trades} עסקאות, ${g.net}$)`); }
    }
    const out = worst(bad.filter(([s]) => t.stockStrikes[s] >= R.strikesToRemove), (x) => x[1]);
    if (out) {
      const inc = t.reserve.find((s) => !t.symbols.includes(s));
      if (inc) {
        t.symbols = t.symbols.filter((s) => s !== out[0]).concat(inc);
        t.reserve = t.reserve.filter((s) => s !== inc).concat(out[0]); // may come back when its turn comes
        delete t.stockStrikes[out[0]]; t.stockStrikes[inc] = 0;
        changes.push(`מניה ${out[0]} הוחלפה ב-${inc} (${out[1]}$ אחרי עמלות)`);
      } else verdicts.push(`${out[0]}: מועמדת להחלפה, אבל אין מניה בשמורה`);
    }
  }

  t.lastReview = today;
  t.reviews = [...t.reviews, { date: today, changes, verdicts }].slice(-20);
  return { tuning: t, changes, verdicts };
}
