// Extra lines for the weekly report (owner, 24 Dec 2026): lowered-bar trades, R after fees, win-chance estimates,
// the 90-minute rule (logged only) and which rules blocked trades.
import { calibrationLines } from "./sizing.mjs";
import { timeRuleLines, timeRuleSummary } from "./timerule.mjs";

const r2 = (x) => Math.round(x * 100) / 100;
const sg = (x) => `${x >= 0 ? "+" : ""}${x}R`;
const sells = (w, since) => (w.log || []).filter((x) => x.type === "sell" && x.date >= since);

// R after fees of a closed trade (older rows have no rNet: worked out from the money result and the first risk)
export function rNetOf(x) {
  if (Number.isFinite(x.rNet)) return x.rNet;
  const risk = Math.abs((x.entry ?? NaN) - (x.initStop ?? NaN)) * (x.qty ?? NaN);
  return Number.isFinite(risk) && risk > 0 && Number.isFinite(x.pnl) ? r2(x.pnl / risk) : null;
}
// n, win rate and total R after fees of a group of closed trades
export function group(list) {
  const r = list.map(rNetOf).filter(Number.isFinite);
  return { n: list.length, winRate: list.length ? Math.round((list.filter((x) => x.pnl > 0).length / list.length) * 100) : null, rNet: r2(r.reduce((s, x) => s + x, 0)), withR: r.length };
}
const gText = (g) => (g.n ? `${g.n} trades, ${g.winRate}% won, ${sg(g.rNet)} after fees${g.withR < g.n ? ` (R known for ${g.withR})` : ""}` : "no trades");

// what blocked the judge's approved ideas (BLOCKED journal entries), grouped by reason
export function blockReason(gate = "") {
  const g = String(gate);
  if (/confidence/.test(g)) return "judge confidence";
  if (/AI limit/.test(g)) return "AI limit"; // before "sizing": "AI limit reached before sizing"
  if (/sizing/.test(g)) return "sizing: no edge";
  if (/sector/.test(g)) return "1 per sector";
  if (/not enough cash/.test(g)) return "cash";
  if (/too many open/.test(g)) return "max open positions";
  if (/daily trade limit/.test(g)) return "trades per day";
  if (/daily loss/.test(g)) return "daily loss limit";
  if (/earnings/.test(g)) return "earnings";
  if (/reward\/risk/.test(g)) return "reward/risk";
  if (/shorts|short-sale|shortable/.test(g)) return "short rules";
  if (/same group/.test(g)) return "same group";
  if (/already held/.test(g)) return "already held";
  if (/entry far|left the plan|price .* moved|ran away/.test(g)) return "price ran away";
  if (/stop distance/.test(g)) return "stop distance";
  if (/evidence/.test(g)) return "too few agents";
  if (/bad entry/.test(g)) return "bad levels";
  return "other";
}
export function blockLines(journal, since) {
  const by = {};
  for (const e of journal?.entries || []) if (e.date >= since && e.action === "BLOCKED") { const k = blockReason(e.gate); by[k] = (by[k] || 0) + 1; }
  const list = Object.entries(by).sort((a, b) => b[1] - a[1]);
  return list.length ? [`🚧 Blocked after the judge, this week: ${list.map(([k, n]) => `${k} ${n}`).join(" · ")}`] : ["🚧 Blocked after the judge, this week: none"];
}

export function weeklyExtras(w, journal, since) {
  const week = sells(w, since), all = sells(w, "0000-00-00");
  const sized = all.filter((x) => Number.isFinite(x.sizePct));
  return [
    `💵 R after fees: this week ${gText(group(week))} · since the start ${gText(group(all))}`,
    `⬇️ Trades that passed only because of the lowered judge bar (max 10% size): this week ${gText(group(week.filter((x) => x.lowBar)))} · since the start ${gText(group(all.filter((x) => x.lowBar)))}`,
    ...(all.filter((x) => x.lowBar).length >= 20 ? ["⬇️ 20 lowered-bar trades have closed: time for your review (keep the 6/7 bar, size them normally, or go back to 7/8). Until you decide they stay at 10%."] : []),
    ...(sized.length ? [`📐 Position sizes so far: ${sized.length} trades, average ${r2(sized.reduce((s, x) => s + x.sizePct, 0) / sized.length)}% of the account (smallest ${Math.min(...sized.map((x) => x.sizePct))}%, largest ${Math.max(...sized.map((x) => x.sizePct))}%)`] : []),
    ...calibrationLines(w),
    // "since the start" only when it holds more 90-minute records than this week
    ...timeRuleLines(week, " this week"), ...(timeRuleSummary(all).n > timeRuleSummary(week).n ? timeRuleLines(all, " since the start") : []),
    ...blockLines(journal, since),
  ];
}
