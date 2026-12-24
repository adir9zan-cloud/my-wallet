// Learning from results. Everything here is plain arithmetic on the journal: no AI decides what is learned.
//  - Lessons: win rate and average R per group (judge confidence, time of day, trend strength, ...),
//    only for groups with at least LEARN.minSamples closed trades, so luck is not mistaken for skill.
//  - Track records go into the agents' prompts; agents that make money get a heavier vote (0.5 to 1.5).
//  - Self-tuning: at most one change per week, only inside fixed bounds, never while a change is on trial.
//    Each change is tried for 2 weeks and undone automatically if results got worse.
//  - Never touched: your risk settings, the 30% position cap, paper-only, stop-loss required, the gate itself.
//  - Nothing learned is APPLIED before LEARN.startAfterTrades real closed trades (shadow trades never count):
//    until then every number is still computed and shown as "suggested, not applied (X of 30 trades)",
//    but no setting changes, every vote weight is 1, and no lesson or track record reaches a prompt.
import fs from "node:fs";
import { sourceOf, onePerDay } from "./journal.mjs";
import { RULES } from "./rules.mjs";
// the learned bar is stored as before (7 = the normal bar); with the lowered bar on, the judge really needs one less
const rel = () => (RULES.confidenceRelief === true ? 1 : 0);

export const LEARN = {
  minSamples: 20,        // closed trades a group needs before it counts
  minVotes: 40,          // graded votes an agent needs before votes alone may move its weight (weaker evidence than trades)
  trialDays: 14,         // a change is judged after this many days
  minTrialTrades: 5,     // ... and at least this many trades since the change (otherwise the trial continues)
  revertBy: 0.1,         // undo if average R got worse by more than this
  noRetryDays: 28,       // an undone change is not tried again for 4 weeks
  maxTrialDays: 42,      // a change that stopped almost all trading is undone after 6 weeks
  changeEveryDays: 7,    // at most one change per week
  maxAvoid: 2,           // never skip more than 2 parts of the day
  bounds: { minConfidence: [7, 9], screenMin: [5, 8], trendMarginPct: [0, 1] },
  step: { minConfidence: 1, screenMin: 1, trendMarginPct: 0.25 },
  startAfterTrades: 30,  // real closed trades before anything learned is applied (the owner's rule)
};
export const DEFAULT_PARAMS = { minConfidence: 7, screenMin: 5, trendMarginPct: 0, avoidBands: [], be1R: false, minConfBy: {} };
// minConfBy: a higher judge confidence on one market type ({ weak: 8 }), learned from real + shadow results on that type.
export const REGIMES = ["weak", "mixed", "strong"];
LEARN.regimeMin = 20;        // judged ideas (real + shadow) at the current bar on that market type, before it may change
// be1R: move the stop to the entry once a trade reaches +1R (an exit style, learned from real and shadow trades).
LEARN.exitMinSamples = 30;   // trades (real + shadow) with both exit styles replayed, before the exit style may change
LEARN.exitMinGainR = 0.1;    // the other style must be better by at least this much average R
const BANDS = ["open", "late-morning", "midday", "late"];
const FILE = "learning.json";
const r2 = (x) => Math.round(x * 100) / 100;
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));

export const defaultLearning = () => ({ params: { ...DEFAULT_PARAMS, avoidBands: [], minConfBy: {} }, weights: {}, ctxWeights: {}, combos: [], votes: {}, calls: {}, records: {}, lessons: [], trial: null, history: [], lastChange: null, updated: null, trades: 0, graded: 0, shadows: 0, exits: null, startedAt: null, suggested: null });

// Is learning applied yet? Only after LEARN.startAfterTrades real closed trades. Once started it stays on.
export const learningOn = (L) => typeof L?.startedAt === "string";
// "suggested, not applied (12 of 30 trades)" while learning has not started; "" once it has.
export const notAppliedNote = (L) => learningOn(L) ? "" : `suggested, not applied (${Math.min(L?.trades ?? 0, LEARN.startAfterTrades)} of ${LEARN.startAfterTrades} trades)`;

export function cleanParams(p) {
  const o = { ...DEFAULT_PARAMS, avoidBands: [], minConfBy: {} };
  for (const k of ["minConfidence", "screenMin", "trendMarginPct"]) { const v = Number(p?.[k]); if (Number.isFinite(v)) o[k] = clamp(v, LEARN.bounds[k]); }
  if (Array.isArray(p?.avoidBands)) o.avoidBands = p.avoidBands.filter((b) => BANDS.includes(b)).slice(0, LEARN.maxAvoid);
  o.be1R = p?.be1R === true;
  for (const g of REGIMES) { const v = Number(p?.minConfBy?.[g]); if (Number.isInteger(v) && v > o.minConfidence && v <= LEARN.bounds.minConfidence[1]) o.minConfBy[g] = v; } // only stricter than everywhere else
  return o;
}
export function loadLearning(file = FILE) {
  try {
    const l = JSON.parse(fs.readFileSync(file, "utf8"));
    const d = defaultLearning();
    const obj = (x) => x && typeof x === "object" && !Array.isArray(x);
    // a damaged file never stops trading: every field is checked, anything wrong falls back to the default
    // weights[agent] = { long, short }; an old file with plain numbers holds long weights
    const side1 = (v) => (Number.isFinite(v) ? clamp(v, [0.5, 1.5]) : undefined);
    const weights = obj(l.weights) ? Object.fromEntries(Object.entries(l.weights).map(([k, v]) => [k, Number.isFinite(v) ? { long: side1(v) } : obj(v) ? Object.fromEntries(Object.entries({ long: side1(v.long), short: side1(v.short) }).filter(([, x]) => x !== undefined)) : {}]).filter(([, v]) => Object.keys(v).length)) : {};
    const trial = obj(l.trial) && ["minConfidence", "screenMin", "trendMarginPct", "avoidBands", "be1R", "minConfBy"].includes(l.trial.param) && typeof l.trial.date === "string" ? l.trial : null;
    return {
      ...d, params: cleanParams(l.params), weights, trial,
      records: obj(l.records) ? Object.fromEntries(Object.entries(l.records).filter(([, v]) => typeof v === "string")) : {},
      recordsShort: obj(l.recordsShort) ? Object.fromEntries(Object.entries(l.recordsShort).filter(([, v]) => typeof v === "string")) : {},
      votesShort: obj(l.votesShort) ? Object.fromEntries(Object.entries(l.votesShort).filter(([, v]) => obj(v) && Number.isFinite(v.n))) : {},
      callsShort: obj(l.callsShort) ? Object.fromEntries(Object.entries(l.callsShort).filter(([, v]) => obj(v))) : {},
      lessons: Array.isArray(l.lessons) ? l.lessons.filter((x) => typeof x === "string") : [],
      history: Array.isArray(l.history) ? l.history.filter((h) => obj(h) && typeof h.type === "string") : [],
      lastChange: typeof l.lastChange === "string" ? l.lastChange : null, updated: typeof l.updated === "string" ? l.updated : null,
      trades: Number.isFinite(l.trades) ? l.trades : 0, graded: Number.isFinite(l.graded) ? l.graded : 0,
      ctxWeights: obj(l.ctxWeights) ? Object.fromEntries(Object.entries(l.ctxWeights).filter(([, v]) => obj(v)).map(([a, v]) => [a, Object.fromEntries(Object.entries(v).filter(([, x]) => Number.isFinite(x)).map(([k, x]) => [k, clamp(x, [0.5, 1.5])]))])) : {},
      combos: Array.isArray(l.combos) ? l.combos.filter((c) => obj(c) && typeof c.agents === "string") : [],
      votes: obj(l.votes) ? Object.fromEntries(Object.entries(l.votes).filter(([, v]) => obj(v) && Number.isFinite(v.n))) : {},
      calls: obj(l.calls) ? Object.fromEntries(Object.entries(l.calls).filter(([, v]) => obj(v))) : {},
      startedAt: typeof l.startedAt === "string" ? l.startedAt : null, suggested: obj(l.suggested) && typeof l.suggested.param === "string" ? l.suggested : null,
      shadows: Number.isFinite(l.shadows) ? l.shadows : 0, exits: obj(l.exits) ? l.exits : null, whatIf: obj(l.whatIf) && Array.isArray(l.whatIf.rows) ? l.whatIf : null,
    };
  } catch { return defaultLearning(); }
}
export const saveLearning = (l, file = FILE) => fs.writeFileSync(file, JSON.stringify({ ...l, history: l.history.slice(-30) }, null, 2));

// ---------- statistics ----------
export const closedTrades = (j) => j.entries.filter((e) => e.outcome && Number.isFinite(e.outcome.r));
export function summarize(list) {
  const n = list.length, wins = list.filter((e) => e.outcome.r > 0).length;
  return { n, winRate: n ? Math.round((wins / n) * 100) : null, avgR: n ? r2(list.reduce((s, e) => s + e.outcome.r, 0) / n) : null };
}
const trades = (n) => `${n} trade${n === 1 ? "" : "s"}`;
const line = (label, s) => `${label}: ${trades(s.n)}, ${s.winRate}% wins, average ${s.avgR >= 0 ? "+" : ""}${s.avgR}R`;
const confBucket = (c) => (!Number.isFinite(c) ? null : c >= 9 ? "9-10" : String(c));
// distance from EMA20 in the trade's own direction (above it for a long, below it for a short), so both sides share one scale
const trendDist = (e) => (Number.isFinite(e?.emaDistPct) ? (String(e.side ?? "").toLowerCase() === "short" ? -e.emaDistPct : e.emaDistPct) : null);
const trendBucket = (d) => (!Number.isFinite(d) ? null : d < 0.3 ? "just past trend (<0.3%)" : d < 1 ? "clearly past trend (0.3-1%)" : "far past trend (>1%)");
const screenBucket = (s) => (!Number.isFinite(s) ? null : s <= 6 ? "5-6" : s <= 8 ? "7-8" : "9-10");

function groups(T) {
  const by = (fn) => { const m = {}; for (const e of T) { const k = fn(e); if (k != null) (m[k] ||= []).push(e); } return m; };
  return {
    "Judge confidence": by((e) => confBucket(e.judgeConf)),
    "Time of day": by((e) => e.band),
    "Source": by((e) => sourceOf(e)),
    "Market view": by((e) => e.market),
    "Trend strength": by((e) => trendBucket(trendDist(e))),
    "Screen score": by((e) => screenBucket(e.screen)),
  };
}

const sideOfE = (e) => (String(e?.side ?? "").toLowerCase() === "short" ? "short" : "long");
// the judge said go for the idea's own side (BUY on a long candidate, SHORT on a short one)
const judgeGo = (e) => e.judgeAction === (sideOfE(e) === "short" ? "SHORT" : "BUY");

// One side's agent learning: every answer graded, track records, vote weights (and context weights).
// A LONG call is right when the stock won (real result, shadow result, or rose > 0.5% by the close);
// a SHORT call when the short won (real result, shadow result, or the stock FELL > 0.5% by the close).
function agentSide(entries, T, side) {
  const min = LEARN.minSamples, short = side === "short", WORD = short ? "SHORT" : "LONG";
  const records = {}, weights = {}, ctxWeights = {}, votes = {}, calls = {};
  const moved = (e) => (short ? -e.follow.retClose : e.follow.retClose); // the move in the trade's favour, %
  const wonOf = (e) => e.outcome && Number.isFinite(e.outcome.r) ? e.outcome.r > 0 : e.shadow && Number.isFinite(e.shadow.r) ? e.shadow.r > 0 : Number.isFinite(e.follow?.retClose) ? moved(e) > 0.5 : null;
  for (const e of entries) {
    const won = e.detail?.answers ? wonOf(e) : null;
    if (won == null) continue;
    for (const [a, x] of Object.entries(e.detail.answers)) {
      if (!x || x.failed) continue;
      const c = (calls[a] ||= { longN: 0, longRight: 0, noneN: 0, noneMissed: 0 }), said = x.vote ?? (x.action === WORD && x.confidence >= 6);
      if (said) { c.longN++; if (won) c.longRight++; } else { c.noneN++; if (won) c.noneMissed++; }
    }
  }
  for (const c of Object.values(calls)) { // for the short side, "long" in these field names means "said SHORT"
    c.longPct = c.longN ? Math.round((c.longRight / c.longN) * 100) : null;
    c.noneMissedPct = c.noneN ? Math.round((c.noneMissed / c.noneN) * 100) : null;
    // balanced accuracy: right when saying LONG (SHORT), and right when saying NONE, equally weighted
    c.acc = c.longN && c.noneN ? Math.round(((c.longRight / c.longN + (1 - c.noneMissed / c.noneN)) / 2) * 100) : null;
  }
  const w1 = (v) => Math.round(clamp(v, [0.5, 1.5]) * 10) / 10;
  const agents = [...new Set([...entries.flatMap((e) => e.votes || []), ...entries.flatMap((e) => Object.keys(e.detail?.answers || {}))])];
  // every vote is graded against what the price did by the close, traded or not (many more samples than trades)
  const graded = entries.filter((e) => !e.traded && (e.votes || []).length && Number.isFinite(e.follow?.retClose));
  for (const a of agents) {
    const mine = T.filter((e) => (e.votes || []).includes(a));
    const g = graded.filter((e) => e.votes.includes(a));
    if (g.length) {
      const avgRet = r2(g.reduce((s, e) => s + moved(e), 0) / g.length);
      votes[a] = { n: g.length, hit: Math.round((g.filter((e) => moved(e) > 0.5).length / g.length) * 100), avgRet };
    }
    const parts = [];
    if (mine.length >= min) {
      const s = summarize(mine);
      parts.push(`${s.n} of your ${WORD} votes became trades: ${s.winRate}% wins, average ${s.avgR >= 0 ? "+" : ""}${s.avgR}R`);
      weights[a] = w1(1 + s.avgR); // real trades are the strongest evidence
      // the same agent can be good in one market and bad in another (long side only)
      if (!short) for (const [dim, key] of [["market", (e) => e.market], ["time", (e) => e.band]]) {
        const by = {};
        for (const e of mine) { const k = key(e); if (k) (by[k] ||= []).push(e); }
        for (const [k, list] of Object.entries(by)) if (list.length >= min) (ctxWeights[a] ||= {})[`${dim}:${k}`] = w1(1 + summarize(list).avgR);
      }
    } else if (calls[a] && calls[a].acc != null && calls[a].longN >= 5 && calls[a].noneN >= 5 && calls[a].longN + calls[a].noneN >= LEARN.minVotes) {
      weights[a] = Math.round(clamp(1 + (calls[a].acc - 50) / 100, [0.75, 1.25]) * 100) / 100; // all its calls, LONG/SHORT and NONE (at most +-0.25)
    } else if (votes[a]?.n >= LEARN.minVotes) {
      weights[a] = Math.round(clamp(1 + votes[a].avgRet * 0.25, [0.75, 1.25]) * 100) / 100; // votes alone: smaller effect (at most +-0.25)
    }
    const c = calls[a];
    if (c && c.longN + c.noneN >= LEARN.minVotes && c.noneN >= 5) parts.push(`when you said NONE, the ${short ? "short" : "stock"} still won ${c.noneMissedPct}% of ${c.noneN} times${c.longN ? `; when you said ${WORD} it won ${c.longPct}% of ${c.longN}` : ""}`);
    if (votes[a]?.n >= LEARN.minVotes) parts.push(`of ${votes[a].n} ${WORD} calls that were not traded, the price ${short ? "fell" : "rose"} more than 0.5% by the close ${votes[a].hit}% of the time (average ${votes[a].avgRet >= 0 ? "+" : ""}${votes[a].avgRet}% in the trade's favour)`);
    if (parts.length) records[a] = parts.join("; ");
  }
  return { records, weights, ctxWeights, votes, calls, graded };
}

// Lessons (for the reports, the app and the judge), each agent's record, and vote weights.
export function buildLessons(j) {
  const T = closedTrades(j), min = LEARN.minSamples;
  const lines = [];
  if (T.length) lines.push(line("All trades", summarize(T)));
  // with short trades the main groups are split by side (each side needs its own minimum samples); long-only stays as before
  const TL = T.filter((e) => sideOfE(e) === "long"), TS = T.filter((e) => sideOfE(e) === "short");
  if (TS.length) {
    const a = summarize(TL), b = summarize(TS), avg = (x) => `${x.avgR >= 0 ? "+" : ""}${x.avgR}R`;
    lines.push(`Longs vs shorts: longs ${trades(a.n)}${a.n ? `, ${a.winRate}% wins, average ${avg(a)}` : ""}; shorts ${trades(b.n)}, ${b.winRate}% wins, average ${avg(b)}`);
  }
  for (const [pre, list0] of TS.length ? [["Long, ", TL], ["Short, ", TS]] : [["", T]]) {
    for (const [title, g] of Object.entries(groups(list0))) {
      for (const [k, list] of Object.entries(g)) if (list.length >= min) lines.push(line(`${pre}${title} ${k}`, summarize(list)));
    }
  }
  const skipped = j.entries.filter((e) => !e.traded && Number.isFinite(e.follow?.retClose));
  if (skipped.length >= min) {
    // each idea's move in its own direction (a skipped short "won" if the price fell); long-only text stays as before
    const anyS = skipped.some((e) => sideOfE(e) === "short"), mv = (e) => (sideOfE(e) === "short" ? -1 : 1) * e.follow.retClose;
    const up = skipped.filter((e) => mv(e) > 1).length;
    lines.push(`Skipped ideas: ${skipped.length}, ${Math.round((up / skipped.length) * 100)}% ${anyS ? "moved more than 1% their way" : "rose more than 1%"} by the close (average ${r2(skipped.reduce((s, e) => s + mv(e), 0) / skipped.length)}%)`);
  }
  // shadow trades: every idea not taken, played out with its plan (simulated, labeled so)
  const SH = onePerDay(j.entries.filter((e) => e.shadow && Number.isFinite(e.shadow.r))), sh = (list) => summarize(list.map((e) => ({ outcome: { r: e.shadow.r } })));
  if (SH.length >= min) {
    lines.push(line("Shadow trades (simulated: ideas not taken)", sh(SH)));
    const by = (fn) => { const m = {}; for (const e of SH) { const k = fn(e); if (k != null) (m[k] ||= []).push(e); } return m; };
    const sides = SH.some((e) => sideOfE(e) === "short") ? { "side": by((e) => sideOfE(e)) } : {};
    for (const [title, g] of Object.entries({ ...sides, "judge confidence": by((e) => confBucket(e.judgeConf)), "decision": by((e) => e.action), "source": by((e) => sourceOf(e)) }))
      for (const [k, list] of Object.entries(g)) if (list.length >= min) lines.push(line(`Shadow, ${title} ${k}`, sh(list)));
  }
  // by market type (breadth when the decision was made): real trades and shadow trades
  const anyShort = TS.length > 0 || SH.some((e) => sideOfE(e) === "short");
  for (const [pre, keep] of anyShort ? [["longs ", (e) => sideOfE(e) === "long"], ["shorts ", (e) => sideOfE(e) === "short"]] : [["", () => true]]) {
    for (const g of REGIMES) {
      const real = summarize(T.filter((e) => e.regime === g && keep(e))), sim = sh(SH.filter((e) => e.regime === g && keep(e)));
      if (real.n >= min) lines.push(line(`${pre ? pre[0].toUpperCase() + pre.slice(1) : ""}${pre ? "on" : "On"} ${g}-breadth days (real)`, real));
      if (sim.n >= min) lines.push(line(`${pre ? pre[0].toUpperCase() + pre.slice(1) : ""}${pre ? "on" : "On"} ${g}-breadth days (simulated)`, sim));
    }
  }
  // exits: the same trades replayed with "as planned" and "stop to entry at +1R" (real trades and shadow trades)
  const EX = [...T.filter((e) => e.exitSim).map((e) => e.exitSim), ...SH.filter((e) => Number.isFinite(e.shadow.rBE)).map((e) => ({ r: e.shadow.r, rBE: e.shadow.rBE }))];
  const exits = EX.length ? { n: EX.length, plan: r2(EX.reduce((t, x) => t + x.r, 0) / EX.length), be1R: r2(EX.reduce((t, x) => t + x.rBE, 0) / EX.length) } : null;
  if (exits && exits.n >= LEARN.exitMinSamples) lines.push(`Exits (${exits.n} real + simulated trades): as planned average ${exits.plan >= 0 ? "+" : ""}${exits.plan}R, stop to entry at +1R average ${exits.be1R >= 0 ? "+" : ""}${exits.be1R}R`);
  const mfe = T.filter((e) => Number.isFinite(e.outcome.mfeR));
  if (mfe.length >= min) {
    const reached = mfe.filter((e) => e.outcome.mfeR >= 1), gaveBack = reached.filter((e) => e.outcome.r < 0.5);
    lines.push(`Real trades reaching +1R: ${Math.round((reached.length / mfe.length) * 100)}%; of those, ${reached.length ? Math.round((gaveBack.length / reached.length) * 100) : 0}% ended below +0.5R`);
  }
  // agents, per side: long ideas and trades (old entries without a side are long) and short ones, each with its own samples
  const L = agentSide(j.entries.filter((e) => sideOfE(e) === "long"), T.filter((e) => sideOfE(e) === "long"), "long");
  const S = agentSide(j.entries.filter((e) => sideOfE(e) === "short"), T.filter((e) => sideOfE(e) === "short"), "short");
  const records = L.records, ctxWeights = L.ctxWeights, votes = L.votes, calls = L.calls, graded = L.graded;
  const weights = {}; // weights[agent] = { long, short } (only the sides with enough evidence)
  for (const [a, v] of Object.entries(L.weights)) (weights[a] ||= {}).long = v;
  for (const [a, v] of Object.entries(S.weights)) (weights[a] ||= {}).short = v;
  // which agents work well together: pairs that voted LONG on the same trade
  const pairs = {};
  for (const e of T) {
    const v = [...new Set(e.votes || [])].sort();
    for (let x = 0; x < v.length; x++) for (let y = x + 1; y < v.length; y++) (pairs[`${v[x]} + ${v[y]}`] ||= []).push(e);
  }
  const combos = Object.entries(pairs).filter(([, l]) => l.length >= min).map(([k, l]) => ({ agents: k, ...summarize(l) })).sort((a, b) => b.avgR - a.avgR);
  for (const c of combos.slice(0, 3)) lines.push(line(`Agents together ${c.agents}`, c));
  if (combos.length > 3) lines.push(line(`Weakest pair ${combos.at(-1).agents}`, combos.at(-1)));
  for (const [a, cw] of Object.entries(ctxWeights)) for (const [k, v] of Object.entries(cw)) if (Math.abs(v - (weights[a]?.long ?? 1)) >= 0.3) lines.push(`${a} in ${k.replace(":", " ")}: vote weight ${v} (overall ${weights[a]?.long})`);
  return { lines, records, recordsShort: S.records, weights, ctxWeights, combos, votes, votesShort: S.votes, calls, callsShort: S.calls, exits, shadows: SH.length, graded: graded.length + S.graded.length, trades: T.length };
}

// The vote weight of one agent right now: its record in this market view and time of day if there is enough of it,
// otherwise its overall record, otherwise 1.
// Shorts have their own weight (weights[agent].short), without market/time context.
export function weightFor(L, agent, { market, band, side = "long" } = {}) {
  if (!learningOn(L)) return 1; // before 30 real trades every agent's vote counts the same
  const wa = L?.weights?.[agent], sideW = (k) => (Number.isFinite(wa) ? (k === "long" ? wa : undefined) : wa?.[k]); // old files: a number = long
  if (side === "short") return sideW("short") ?? 1;
  const c = L?.ctxWeights?.[agent] || {};
  const ks = [c[`market:${market}`], c[`time:${band}`]].filter(Number.isFinite);
  if (ks.length) return Math.round(clamp(ks.reduce((s, x) => s + x, 0) / ks.length, [0.5, 1.5]) * 100) / 100;
  return sideW("long") ?? 1;
}

// ---------- self-tuning ----------
// Returns the single best-supported change, or null. Order: skip a losing part of the day, then stricter
// thresholds where the weakest trades lose, then looser where skipped ideas would have won, then relax if too few trades.
export function proposeChange(j, params, today) {
  const T = closedTrades(j), min = LEARN.minSamples, p = params;
  const S = summarize;
  for (const b of BANDS) {
    if (p.avoidBands.includes(b) || p.avoidBands.length >= LEARN.maxAvoid) continue;
    const s = S(T.filter((e) => e.band === b));
    if (s.n >= min && s.avgR < -0.2) return { param: "avoidBands", from: [...p.avoidBands], to: [...p.avoidBands, b], why: `${b} scans lose money (${line(b, s)})` };
  }
  const bar = p.minConfidence - rel(); // the confidence the judge really needs now
  const at = S(T.filter((e) => e.judgeConf === bar)), above = S(T.filter((e) => e.judgeConf > bar));
  if (p.minConfidence < LEARN.bounds.minConfidence[1] && at.n >= min && above.n >= 10 && at.avgR < 0 && above.avgR > at.avgR + 0.2)
    return { param: "minConfidence", from: p.minConfidence, to: p.minConfidence + 1, why: `trades at confidence ${bar} lose (${line("at", at)}) while higher confidence does better (${line("above", above)})` };
  const fin = (k) => (e) => Number.isFinite(e[k]);
  const weak = S(T.filter(fin("emaDistPct")).filter((e) => trendDist(e) < 0.3 + p.trendMarginPct)), strong = S(T.filter(fin("emaDistPct")).filter((e) => trendDist(e) >= 0.3 + p.trendMarginPct));
  if (p.trendMarginPct < LEARN.bounds.trendMarginPct[1] && weak.n >= min && strong.n >= 10 && weak.avgR < 0 && strong.avgR > weak.avgR + 0.2)
    return { param: "trendMarginPct", from: p.trendMarginPct, to: p.trendMarginPct + LEARN.step.trendMarginPct, why: `trades just past the trend lines lose (${line("weak", weak)}), clearer trends do better (${line("strong", strong)})` };
  const low = S(T.filter(fin("screen")).filter((e) => e.screen <= p.screenMin + 1)), high = S(T.filter(fin("screen")).filter((e) => e.screen > p.screenMin + 1));
  if (p.screenMin < LEARN.bounds.screenMin[1] && low.n >= min && high.n >= 10 && low.avgR < 0 && high.avgR > low.avgR + 0.2)
    return { param: "screenMin", from: p.screenMin, to: p.screenMin + 1, why: `low screen scores lose (${line("low", low)}), higher scores do better (${line("high", high)})` };
  // blocked ideas one below the bar (a short idea counts when the price FELL: its move is taken in the trade's favour)
  const missed = j.entries.filter((e) => !e.traded && judgeGo(e) && e.judgeConf === bar - 1 && Number.isFinite(e.follow?.retClose));
  if (p.minConfidence > LEARN.bounds.minConfidence[0] && missed.length >= min) {
    const avg = r2(missed.reduce((s, e) => s + (sideOfE(e) === "short" ? -1 : 1) * e.follow.retClose, 0) / missed.length);
    if (avg > 0.8) return { param: "minConfidence", from: p.minConfidence, to: p.minConfidence - 1, why: `${missed.length} ${missed.some((e) => sideOfE(e) === "short") ? "BUY/SHORT" : "BUY"} ideas at confidence ${bar - 1} were blocked but moved ${avg}% their way on average by the close` };
  }
  // market type: the judge's BUYs at the current bar on one type of day (real results, else shadow results)
  for (const g of REGIMES) {
    const cur = (p.minConfBy?.[g] ?? p.minConfidence) - rel(), raw = cur + rel(); // cur: what the judge really needs
    const judged = onePerDay(j.entries.filter((e) => e.regime === g && judgeGo(e) && Number.isFinite(e.judgeConf)))
      .map((e) => ({ c: e.judgeConf, r: e.outcome && Number.isFinite(e.outcome.r) ? e.outcome.r : e.shadow && Number.isFinite(e.shadow.r) ? e.shadow.r : null })).filter((x) => x.r != null);
    const avg = (xs) => r2(xs.reduce((s, x) => s + x.r, 0) / xs.length);
    const at = judged.filter((x) => x.c === cur), above = judged.filter((x) => x.c > cur), below = judged.filter((x) => x.c === cur - 1);
    if (cur < LEARN.bounds.minConfidence[1] && at.length >= LEARN.regimeMin && above.length >= 8 && avg(at) < -0.15 && avg(above) > avg(at) + 0.2)
      return { param: "minConfBy", from: { ...p.minConfBy }, to: { ...p.minConfBy, [g]: raw + 1 }, why: `on ${g}-breadth days the judge's ${cur}s lose (${at.length} real + simulated, average ${avg(at)}R) while higher confidence does better (${above.length}, ${avg(above)}R)` };
    if (p.minConfBy?.[g] && below.length >= LEARN.regimeMin && avg(below) > 0.3) {
      const to = { ...p.minConfBy }; if (raw - 1 <= p.minConfidence) delete to[g]; else to[g] = raw - 1;
      return { param: "minConfBy", from: { ...p.minConfBy }, to, why: `on ${g}-breadth days the judge's ${cur - 1}s would have won (${below.length} simulated, average ${avg(below)}R)` };
    }
  }
  // exit style: real + shadow trades replayed both ways
  const ex = buildExits(j);
  if (ex && ex.n >= LEARN.exitMinSamples) {
    if (!p.be1R && ex.be1R >= ex.plan + LEARN.exitMinGainR) return { param: "be1R", from: false, to: true, why: `${ex.n} real + simulated trades: moving the stop to the entry at +1R averaged ${ex.be1R}R vs ${ex.plan}R as planned` };
    if (p.be1R && ex.plan >= ex.be1R + LEARN.exitMinGainR) return { param: "be1R", from: true, to: false, why: `${ex.n} real + simulated trades: as planned averaged ${ex.plan}R vs ${ex.be1R}R with the stop moved to the entry at +1R` };
  }
  const recent = T.filter((e) => days(e.outcome.date, today) <= 14).length;
  if (recent < 2 && j.entries.some((e) => days(e.date, today) <= 14)) {
    if (p.minConfidence > DEFAULT_PARAMS.minConfidence) return { param: "minConfidence", from: p.minConfidence, to: p.minConfidence - 1, why: "almost no trades in 2 weeks: relaxing a stricter setting" };
    if (p.screenMin > DEFAULT_PARAMS.screenMin) return { param: "screenMin", from: p.screenMin, to: p.screenMin - 1, why: "almost no trades in 2 weeks: relaxing a stricter setting" };
    if (p.trendMarginPct > 0) return { param: "trendMarginPct", from: p.trendMarginPct, to: p.trendMarginPct - LEARN.step.trendMarginPct, why: "almost no trades in 2 weeks: relaxing a stricter setting" };
  }
  return null;
}

function buildExits(j) {
  const EX = [...closedTrades(j).filter((e) => e.exitSim).map((e) => e.exitSim), ...onePerDay(j.entries.filter((e) => e.shadow && Number.isFinite(e.shadow.r) && Number.isFinite(e.shadow.rBE))).map((e) => ({ r: e.shadow.r, rBE: e.shadow.rBE }))];
  return EX.length ? { n: EX.length, plan: r2(EX.reduce((t, x) => t + x.r, 0) / EX.length), be1R: r2(EX.reduce((t, x) => t + x.rBE, 0) / EX.length) } : null;
}
const fmt = (param, v) => param === "minConfBy" ? (Object.keys(v || {}).length ? Object.entries(v).map(([g, c]) => `judge ${c - rel()} on ${g}-breadth days`).join(", ") : "the same bar on every market type") : param === "be1R" ? (v ? "stop to entry at +1R" : "exits as planned") : param === "avoidBands" ? (v.length ? `skip ${v.join(", ")}` : "skip nothing")
  : param === "trendMarginPct" ? `${v}% past the trend lines` : param === "minConfidence" ? `judge confidence ${v - rel()}` : `screen score ${v}`;

// The daily (close) and weekly run. allowChange: only the weekly run may change settings.
export function runLearning(j, L, today, { allowChange = false } = {}) {
  const messages = [];
  let judged = false;
  const b = buildLessons(j);
  Object.assign(L, { lessons: b.lines, records: b.records, recordsShort: b.recordsShort, weights: b.weights, ctxWeights: b.ctxWeights, combos: b.combos, votes: b.votes, votesShort: b.votesShort, calls: b.calls, callsShort: b.callsShort, exits: b.exits, shadows: b.shadows, graded: b.graded, trades: b.trades, updated: today });
  const T = closedTrades(j);
  // learning starts after LEARN.startAfterTrades REAL closed trades (shadow trades are not trades), and stays on
  if (!learningOn(L) && T.length >= LEARN.startAfterTrades) {
    L.startedAt = today; L.suggested = null;
    L.history.push({ date: today, type: "started", param: "learning", from: null, to: null, why: `${T.length} real closed trades` });
    messages.push(`🧠 Learning started: ${T.length} real closed trades.\nFrom now on: vote weights, the judge's lessons and the agents' track records are used, and the weekly run may change one setting a week (2-week trial, undone automatically if results get worse, Undo in the app).\nNever changed by learning: your risk settings, the 30% position cap, paper-only, stop-losses.`);
  }
  const on = learningOn(L);
  // before the start: what the weekly run WOULD change, shown but not applied
  if (!on && allowChange) {
    const c = proposeChange(j, L.params, today);
    L.suggested = c ? { ...c, date: today } : null;
  }
  // a change on trial: keep it or undo it
  const markUndone = (t) => { const h = [...L.history].reverse().find((x) => x.type === "changed" && x.param === t.param && x.date === t.date); if (h) h.type = "changed (undone)"; };
  if (on && allowChange && L.trial && days(L.trial.date, today) >= LEARN.trialDays) {
    const after = summarize(T.filter((e) => e.outcome.date > L.trial.date));
    if (after.n < LEARN.minTrialTrades && days(L.trial.date, today) >= LEARN.maxTrialDays) {
      // the change left too few trades to judge it: go back rather than stay strict forever
      L.params[L.trial.param] = L.trial.from; markUndone(L.trial);
      L.history.push({ date: today, type: "undone", param: L.trial.param, from: L.trial.to, to: L.trial.from, why: `only ${after.n} trades in ${LEARN.maxTrialDays} days after the change` });
      messages.push(`🧠 Undone: ${fmt(L.trial.param, L.trial.to)} → back to ${fmt(L.trial.param, L.trial.from)}. Only ${after.n} trades in 6 weeks after the change, too few to keep it.`);
      L.trial = null; judged = true;
    } else if (after.n >= LEARN.minTrialTrades) {
      const before = L.trial.baseline;
      if (before.avgR != null && after.avgR < before.avgR - LEARN.revertBy) {
        L.params[L.trial.param] = L.trial.from; markUndone(L.trial);
        L.history.push({ date: today, type: "undone", param: L.trial.param, from: L.trial.to, to: L.trial.from, why: `results got worse (before ${before.avgR}R, after ${after.avgR}R)` });
        messages.push(`🧠 Undone: ${fmt(L.trial.param, L.trial.to)} → back to ${fmt(L.trial.param, L.trial.from)}. Results got worse (average ${before.avgR}R before, ${after.avgR}R after).`);
      } else {
        L.history.push({ date: today, type: "kept", param: L.trial.param, from: L.trial.from, to: L.trial.to, why: `results held (before ${before.avgR}R, after ${after.avgR}R)` });
        messages.push(`🧠 Kept: ${fmt(L.trial.param, L.trial.to)} (average ${before.avgR}R before, ${after.avgR}R after).`);
      }
      L.trial = null; judged = true;
    }
  }
  // at most one new change per week, never during a trial
  if (on && allowChange && !judged && !L.trial && (!L.lastChange || days(L.lastChange, today) >= LEARN.changeEveryDays)) {
    const c = proposeChange(j, L.params, today);
    const undoneRecently = c && L.history.some((h) => h.type.startsWith("undone") && h.param === c.param && JSON.stringify(h.from) === JSON.stringify(c.to) && days(h.date, today) < LEARN.noRetryDays);
    if (c && !undoneRecently) {
      L.params = cleanParams({ ...L.params, [c.param]: c.to });
      const baseline = summarize(T.filter((e) => days(e.outcome.date, today) <= 28));
      L.trial = { ...c, date: today, baseline };
      L.lastChange = today;
      L.history.push({ date: today, type: "changed", param: c.param, from: c.from, to: c.to, why: c.why });
      messages.push(`🧠 Learned: ${fmt(c.param, c.from)} → ${fmt(c.param, c.to)}.\nWhy: ${c.why}.\nOn trial for 2 weeks; undone automatically if results get worse.`);
    }
  }
  return { messages, lessons: b.lines };
}

// Undo from the app: reverse the newest change (on trial or not).
export function undoLast(L, today) {
  const last = [...L.history].reverse().find((h) => h.type === "changed");
  if (!last) return "There is no learned change to undo.";
  L.params = cleanParams({ ...L.params, [last.param]: last.from });
  if (L.trial && L.trial.param === last.param) L.trial = null;
  last.type = "changed (undone by you)";
  L.history.push({ date: today, type: "undone by you", param: last.param, from: last.to, to: last.from, why: "undone in the app" });
  return `🧠 Undone by you: ${fmt(last.param, last.to)} → ${fmt(last.param, last.from)}.`;
}

// Results by where the idea came from (morning list, 🌐 market-wide, 🔥 hot movers), since a date. For the reviews.
export function bySource(j, since = "") {
  const T = closedTrades(j).filter((e) => e.outcome.date >= since), out = [];
  for (const src of ["morning list", "🌐 market-wide", "🔥 hot movers"]) {
    const s = summarize(T.filter((e) => sourceOf(e) === src));
    out.push(s.n ? `${src}: ${trades(s.n)}, ${s.winRate}% wins, average ${s.avgR >= 0 ? "+" : ""}${s.avgR}R` : `${src}: no trades`);
  }
  // trades where the judge said it followed one of the owner's ideas (from the app chat)
  const idea = summarize(T.filter((e) => e.idea));
  if (idea.n) out.push(`💡 following your ideas: ${trades(idea.n)}, ${idea.winRate}% wins, average ${idea.avgR >= 0 ? "+" : ""}${idea.avgR}R`);
  // trades taken although the market agent was against longs (the relative-strength exception): do they pay?
  const a = summarize(T.filter((e) => e.against));
  if (a.n) out.push(`⚡ against the market (any source): ${trades(a.n)}, ${a.winRate}% wins, average ${a.avgR >= 0 ? "+" : ""}${a.avgR}R${a.n >= 10 && a.avgR < 0 ? " · losing: consider turning the exception off" : ""}`);
  return out;
}

// The judge's prompt block: the lessons, short.
export const lessonsForJudge = (L) => learningOn(L) ? (L.lessons || []).slice(0, 14).join("\n") : ""; // none before 30 real trades
// The agents' own track records for their prompts: none before 30 real trades.
export const recordsForAgents = (L, side = "long") => learningOn(L) ? (side === "short" ? L?.recordsShort : L?.records) : undefined;
// "momentum 1.2/0.9s" style text of the weights, for reports
export const weightsText = (W) => Object.entries(W || {}).map(([a, v]) => Number.isFinite(v) ? `${a} ${v}` : `${a} ${[v.long != null ? `${v.long}` : null, v.short != null ? `short ${v.short}` : null].filter(Boolean).join(" / ")}`).join(", ");
// A suggested change, worded for people (reports and the app).
export const describeChange = (c) => c ? `${fmt(c.param, c.from)} → ${fmt(c.param, c.to)} (${c.why})` : "";
