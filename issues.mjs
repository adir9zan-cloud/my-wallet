// Problems that do not crash a run but still matter: Yahoo data failing, the Claude limit, agents failing,
// the morning pick failing, exits not checked, Telegram or app notifications down, keys about to expire.
// Each kind is reported at most once every 3 hours (remembered in state.json), on the other channel too.
export const REPEAT_SEC = 3 * 3600;

// text = the run's full report; ctx = { aiHit, mode, slot, telegramErrors, pushErrors, expiry }
export function detectIssues(text, { aiHit = false, mode = "", slot = "", telegramErrors = [], pushErrors = [], expiry = [] } = {}) {
  const out = [], t = String(text || ""), scheduled = slot && slot !== "manual";
  const add = (key, title, body) => out.push({ key, title, body });
  const count = (re) => (t.match(re) || []).length;
  if (aiHit) add("ai-limit", "⚠️ Claude usage limit reached", "Scans skip the AI (no new trades) until the limit resets. Open positions are still managed.");
  const exitFails = t.match(/^(\S+): exit check FAILED, (.*)$/m);
  if (exitFails) add("exits", "⚠️ Exit check failed", `${exitFails[1]}: stop and target could not be checked (${exitFails[2].slice(0, 80)}). It will be retried next scan.`);
  const dataFails = count(/^\S+: FAILED, /gm) + count(/: trend check FAILED/g);
  if (dataFails >= 3 || /^SPY: FAILED/m.test(t)) add("yahoo-data", "⚠️ Market data failing", `${dataFails} stock data requests failed in this run (Yahoo).`);
  const snap = t.match(/snapshot failed \(([^)]*)\)/);
  if (snap && mode !== "close") add("yahoo-snapshot", "⚠️ Yahoo batch prices failing", `Fell back to slower per-stock requests (${snap[1].slice(0, 80)}).`);
  if (scheduled && mode === "scan" && /No fresh market data/.test(t)) add("data-stale", "⚠️ No fresh market data", "A scheduled scan found no recent prices. Yahoo may be delayed or down.");
  if (scheduled && mode === "close" && /No trading data today/.test(t)) add("data-stale", "⚠️ No market data at the close", "Positions may still be open. Yahoo may be down.");
  if (count(/: AI answer unreadable, /g) >= 2) add("ai-errors", "⚠️ AI answers unreadable", `${count(/: AI answer unreadable, /g)} stocks were skipped in this run because an AI answer could not be read.`);
  if (/all method agents failed/.test(t)) add("ai-errors", "⚠️ The AI agents are failing", "All method agents failed on a stock. Claude may be down or the token may be invalid.");
  if (/S&P 500 pick failed|Morning brief failed|Written review failed/.test(t)) add("ai-errors", "⚠️ A Claude step failed", (t.match(/(S&P 500 pick failed|Morning brief failed|Written review failed)[^\n]*/) || [""])[0].slice(0, 160));
  if (telegramErrors.length) add("telegram", "⚠️ Telegram messages are failing", `${telegramErrors[0].slice(0, 120)}. Reports and Approve buttons are not reaching you.`);
  if (pushErrors.length) add("push", "⚠️ App notifications are failing", `${pushErrors[0].slice(0, 120)}`);
  if (expiry.length) add("keys", "🔑 A key expires soon", expiry[0].slice(0, 160));
  // one of each kind per run
  return out.filter((x, i) => out.findIndex((y) => y.key === x.key) === i);
}

// Which of these may be sent now (not reported in the last 3 hours). Marks them as reported.
export function dueIssues(state, issues, nowSec, every = REPEAT_SEC) {
  state.alerts ||= {};
  const due = issues.filter((i) => { const last = state.alerts[i.key]; return !Number.isFinite(last) || nowSec - last >= every; }); // never reported = due
  for (const i of due) state.alerts[i.key] = nowSec;
  return due;
}
