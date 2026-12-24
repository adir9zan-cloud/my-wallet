// DATA.md: one readable file with everything that matters right now, rewritten after every run.
import { RULES } from "./rules.mjs";
// The full permanent record stays in history/ (every run and every archived decision).
import { performance, perfLines } from "./perf.mjs";
import { whatIfLines } from "./replay.mjs";
import fs from "node:fs";
import { HISTORY } from "./journal.mjs";
import { equity, openPnl, needConf, relief } from "./wallet.mjs";
import { capPct } from "./sizing.mjs";
import { tradesText } from "./settings.mjs";

const money = (x) => (Number.isFinite(x) ? `$${x.toFixed(2)}` : "-");
const signed = (x) => (Number.isFinite(x) ? `${x >= 0 ? "+" : ""}${x}` : "-");

export function buildSnapshot({ w, settings, state, journal, learning, date, now, startCash, historyDir = HISTORY }) {
  const out = [];
  const sells = w.log.filter((x) => x.type === "sell"), realized = sells.reduce((s, x) => s + (x.pnl || 0), 0);
  const value = equity(w); // positions at their last scan price
  out.push(`# Paper wallet: all data`, `Updated ${date} ${now} New York time. Rewritten after every run. Full record: the history/ folder.`, "");
  out.push(`## Settings`, `Auto-trade ${settings.auto ? "ON" : "OFF"} · risk ${settings.risk}% · daily loss limit ${settings.loss}% · trades a day: ${tradesText(settings.trades)} · short trades ${settings.shorts === false ? "OFF" : "ON (S&P 500 + SPY/QQQ, max 3 open)"} · position size: sizing agent, 10-${RULES.maxPositionPct}% (max ${capPct(w)}% now) · judge bar ${needConf(false)} (${needConf(true)} midday/against)${RULES.confidenceRelief ? ", lowered by 1" : ""}`, "");
  out.push(`## Wallet`, `Value ${money(value)} (${signed(Math.round((value / startCash - 1) * 10000) / 100)}% since the start) · cash ${money(w.cash)} · realized ${money(realized)} · ${sells.length} closed trades, ${sells.filter((x) => x.pnl > 0).length} wins`);
  out.push(...perfLines(performance(w, startCash)));
  if (state) out.push(`Today: ${state.mark?.dayPct != null ? `${signed(state.mark.dayPct)}% (limit -${settings.loss}%) · ` : ""}${w.log.filter((x) => x.type === "buy" && x.date === state.date).length}/${settings.trades > 0 ? settings.trades : "∞"} trades · ${state.aiCalls || 0} AI calls${state.aiLimitHits ? `, AI limit hit ${state.aiLimitHits}x` : ""}${state.halted ? ", daily loss limit reached" : ""}`);
  const pos = Object.entries(w.positions);
  out.push("", `## Open positions (${pos.length})`, ...(pos.length ? pos.map(([s, p]) => { const o = openPnl(p); return `- ${p.side === "short" ? "🔻 SHORT " : ""}${s}: ${p.qty} @ ${p.entry} · now ${p.last ?? p.entry}${p.lastTs ? ` (${new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" }).format(new Date(p.lastTs * 1000))} NY)` : ""} · open ${money(o.usd)}${o.r != null ? ` ${signed(o.r)}R` : ""} · stop ${p.stop} · target ${p.target} · agents ${(p.agents || []).join(", ")}`; }) : ["none"]));
  const props = Object.entries(w.proposals || {});
  if (props.length) out.push("", `## Waiting for approval`, ...props.map(([s, p]) => `- ${s}: ${p.qty} @ ${p.entry} · stop ${p.stop} · target ${p.target}`));
  // learning
  const L = learning || {};
  const off = !(typeof L.startedAt === "string");
  out.push("", `## Learning`, `${L.trades ?? 0} real closed trades · ${L.graded ?? 0} agent calls graded · updated ${L.updated ?? "-"}`);
  out.push(off ? `NOT STARTED: starts at 30 real closed trades. Everything below is suggested, not applied (${Math.min(L.trades ?? 0, 30)} of 30 trades): every vote weight is 1, no lessons or track records reach the prompts, no setting changes.${L.suggested ? ` Would change: ${L.suggested.param} ${JSON.stringify(L.suggested.from)} → ${JSON.stringify(L.suggested.to)} (${L.suggested.why})` : ""}` : `Started ${L.startedAt}.`);
  const p = L.params || {};
  out.push(`Now: judge confidence ${p.minConfidence - relief()} · screen score ${p.screenMin} · trend margin ${p.trendMarginPct}% · skipping ${p.avoidBands?.length ? p.avoidBands.join(", ") : "nothing"}${L.trial ? ` · on trial since ${L.trial.date}: ${L.trial.param}` : ""}`);
  out.push(...whatIfLines(L.whatIf));
  if (Object.keys(L.weights || {}).length) out.push(`Vote weights: ${Object.entries(L.weights).map(([a, v]) => Number.isFinite(v) ? `${a} ${v}` : `${a} ${[v?.long != null ? v.long : null, v?.short != null ? `short ${v.short}` : null].filter((x) => x != null).join(" / ")}`).join(", ")}`);
  for (const [a, m] of Object.entries(L.ctxWeights || {})) out.push(`- ${a} by condition: ${Object.entries(m).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  for (const [a, v] of Object.entries(L.votes || {})) out.push(`- ${a} calls: ${v.n} graded, ${v.hit}% rose, average ${signed(v.avgRet)}%`);
  for (const c of L.combos || []) out.push(`- pair ${c.agents}: ${c.n} trades, ${c.winRate}% wins, ${signed(c.avgR)}R`);
  if ((L.lessons || []).length) out.push("", "Lessons:", ...L.lessons.map((l) => `- ${l}`));
  if ((L.history || []).length) out.push("", "Changes the system made:", ...L.history.slice(-10).map((h) => `- ${h.date} ${h.type}: ${h.param} ${JSON.stringify(h.from)} → ${JSON.stringify(h.to)} (${h.why})`));
  // near misses (information only)
  const nm = (w.near?.items || []).filter((i) => i.date === date);
  if (nm.length || Object.keys(w.near?.totals || {}).length) {
    out.push("", `## Near misses (information only, they never change a threshold)`);
    for (const i of nm) out.push(`- ${i.symbol}${i.src === "global" ? " 🌐" : i.src === "hot" ? " 🔥" : ""} · ${i.check} · plan ${i.entry}/${i.stop}/${i.target} (${i.plan}) · ${i.status === "done" ? `${i.result} ${signed(i.r)}R` : i.status}`);
    for (const [k, t] of Object.entries(w.near?.totals || {})) out.push(`- all time, ${k}: ${t.n} graded, ${t.won} would have won, ${t.lost} lost, average ${signed(Math.round((t.sumR / t.n) * 100) / 100)}R`);
  }
  // recent decisions and trades
  const recent = (journal?.entries || []).slice(-40).reverse();
  out.push("", `## Last ${recent.length} decisions (newest first)`);
  for (const e of recent) {
    const d = e.detail, ans = d?.answers ? Object.entries(d.answers).map(([a, x]) => `${a} ${x.failed ? "failed" : `${x.action ?? "?"}${x.confidence != null ? " " + x.confidence : ""}`}`).join(", ") : "";
    out.push(`- ${e.date} ${e.side === "short" ? "🔻" : ""}${e.symbol}${e.global ? " 🌐" : e.hot ? " 🔥" : ""}${e.against ? " ⚡" : ""} ${e.action}${e.judgeConf != null ? ` · judge ${e.judgeAction} ${e.judgeConf}` : ""}${e.screen != null ? ` · screen ${e.screen}` : ""}${e.band ? ` · ${e.band}` : ""}` +
      `${e.outcome ? ` · RESULT ${signed(e.outcome.r)}R (${e.outcome.why}, ${money(e.outcome.pnl)})` : ""}${e.follow?.retClose != null ? ` · price by close ${signed(e.follow.retClose)}%` : ""}${e.shadow ? ` · shadow (simulated): ${e.shadow.result}${Number.isFinite(e.shadow.r) ? ` ${signed(e.shadow.r)}R` : ""}` : ""}` +
      `${ans ? `\n  agents: ${ans}` : ""}${d?.answers ? Object.entries(d.answers).filter(([, x]) => x.why).map(([a, x]) => `\n  - ${a}: ${x.why}`).join("") : ""}${d?.judge?.reason ? `\n  judge: ${d.judge.reason}` : ""}${e.gate && !/ORDER/.test(e.gate) ? `\n  gate: ${e.gate}` : ""}`);
  }
  out.push("", `## Last trades`, ...w.log.slice(-30).reverse().map((x) => `- ${x.date} ${x.side === "short" ? (x.type === "buy" ? "SHORT" : "COVER") : x.type.toUpperCase()} ${x.symbol} ${x.qty} @ ${x.price}${x.type === "sell" ? ` (${x.exit ?? x.why}) net ${money(x.pnl)}${x.r != null ? ` ${signed(x.r)}R` : ""}${x.heldMin != null ? ` · held ${x.heldMin} min` : ""}` : ""}${x.src === "global" ? " 🌐" : x.src === "hot" ? " 🔥" : ""}${x.against ? " ⚡ against the market" : ""}`));
  // today's reports, from the run log
  try {
    const f = `${historyDir}/runs-${date.slice(0, 7)}.jsonl`;
    const today = fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r && r.date === date) : [];
    out.push("", `## Today's reports (${today.length} runs)`);
    for (const r of today) out.push("", `### ${r.ny} NY · ${r.mode}${r.slot && r.slot !== "manual" ? ` (${r.slot})` : ""}`, "```", r.text || "(no message)", "```");
  } catch (e) { out.push(`(today's reports unavailable: ${e.message})`); }
  return out.join("\n") + "\n";
}
export function writeSnapshot(args, file = "DATA.md") {
  try { fs.writeFileSync(file, buildSnapshot(args)); } catch (e) { console.log(`DATA.md: ${e.message}`); }
}
