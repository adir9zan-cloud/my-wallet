// Listens to Telegram during market hours for Approve / Reject taps and /auto_off.
// It never touches the wallet itself: it starts a short "approve" run of the wallet workflow,
// which waits its turn behind any scan, so two runs never write the wallet at the same time.
// Only messages from your own chat (TELEGRAM_CHAT_ID) are accepted.
import { tg } from "./telegram.mjs";
import { nyNow, toMin } from "./schedule.mjs";
import { overdueSlots, overdueText } from "./watchdog.mjs";
import { sendPush, cleanSub } from "./push.mjs";

const CHAT = (process.env.TELEGRAM_CHAT_ID || "").trim();
const REPO = process.env.GITHUB_REPOSITORY;
const GH = process.env.GITHUB_TOKEN;
const started = Date.now();
const MAX_MS = 5 * 3600e3 + 45 * 60e3; // GitHub stops a job at 6 hours; the next hourly trigger takes over
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const open = () => { const n = nyNow(); return n.weekday !== "Sat" && n.weekday !== "Sun" && n.min >= toMin("08:50") && n.min < toMin("16:25"); }; // 16:25: time to notice a missed close

async function gh(path, opts = {}) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    ...opts, headers: { Authorization: `Bearer ${GH}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(opts.body ? { "Content-Type": "application/json" } : {}) },
  });
  return res;
}
// Is a wallet run already waiting? If so, wait: a newer waiting run would replace it.
async function walletQueued() {
  const r = await gh("actions/workflows/daily.yml/runs?per_page=10");
  if (!r.ok) return false;
  const j = await r.json();
  return (j.workflow_runs || []).some((x) => ["queued", "pending", "waiting", "requested"].includes(x.status));
}
async function dispatch(batch, items) {
  const r = await gh("actions/workflows/daily.yml/dispatches", { method: "POST", body: JSON.stringify({ ref: "main", inputs: { mode: "approve", id: `${batch}:${items.join(",")}` } }) });
  return r.status === 204;
}
// Did the run we started finish, or was it cancelled (replaced while waiting)?
async function outcome(batch) {
  const r = await gh("actions/workflows/daily.yml/runs?event=workflow_dispatch&per_page=15");
  if (!r.ok) return "unknown";
  const run = ((await r.json()).workflow_runs || []).find((x) => (x.display_title || "").includes(batch));
  if (!run) return "unknown";
  return run.status !== "completed" ? "running" : run.conclusion;
}

if (!CHAT || !REPO || !GH) { console.log("listener: missing settings, stopping"); process.exit(0); }
if (!open()) { console.log(`listener: outside market hours (${nyNow().hm} NY), nothing to do`); process.exit(0); }
console.log(`listener: started ${nyNow().hm} NY`);

let offset = 0;
const outbox = [];   // decisions not yet handed to a run
let inflight = null; // { batch, items, at }
let lastCheck = 0;
const alerted = new Set(); // slots already reported as missed
let lastWatch = 0, lastAlert = 0;
// a file as it is on GitHub right now (the wallet runs save there; this listener's own copy is hours old)
async function fileNow(name) {
  const r = await gh(`contents/${name}?ref=main`, {});
  if (!r.ok) return null;
  const j = await r.json();
  try { return JSON.parse(Buffer.from(j.content || "", "base64").toString("utf8")); } catch { return null; }
}
const stateNow = () => fileNow("state.json");
// the phones registered right now (a phone added after this listener started still gets the warning)
async function subsNow() {
  const l = await fileNow("push-subscription.json").catch(() => null);
  return (Array.isArray(l) ? l : []).flatMap((s) => { try { return [cleanSub(s)]; } catch { return []; } });
}

while (open() && Date.now() - started < MAX_MS) {
  // 1. new taps and commands (long polling: Telegram answers as soon as something arrives)
  try {
    const ups = await tg("getUpdates", { offset, timeout: 25, allowed_updates: ["message", "callback_query"] });
    for (const u of ups) {
      offset = u.update_id + 1;
      const cq = u.callback_query;
      if (cq) {
        const chat = String(cq.message?.chat?.id ?? "");
        if (chat !== CHAT) { await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "Not allowed" }).catch(() => {}); continue; }
        const [act, id] = String(cq.data || "").split("|");
        if (!["ap", "rj"].includes(act) || !id) continue;
        // a tap on a proposal older than 20 minutes (e.g. left over from yesterday) can never be approved
        if (Date.now() / 1000 - (cq.message?.date ?? 0) > 20 * 60) {
          await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "This proposal has expired." }).catch(() => {});
          continue;
        }
        outbox.push(`${act}|${id}|${Math.floor(Date.now() / 1000)}`); // the tap time: the 10 minutes are judged on it
        await tg("answerCallbackQuery", { callback_query_id: cq.id, text: act === "ap" ? "Approving… checking the price" : "Rejecting…" }).catch(() => {});
      }
      const m = u.message;
      if (m && String(m.chat?.id) === CHAT && /^\/auto_off\b/.test(m.text || "")) {
        outbox.push("auto_off");
        await tg("sendMessage", { chat_id: CHAT, text: "Turning Auto-trade OFF…" }).catch(() => {});
      }
    }
  } catch (e) {
    console.log(`telegram: ${e.message}`);
    await sleep(/Conflict/.test(e.message) ? 15000 : 5000);
  }

  // 2. check the run we started; if GitHub cancelled it, send its decisions again
  if (inflight && Date.now() - lastCheck > 20000) {
    lastCheck = Date.now();
    const o = await outcome(inflight.batch).catch(() => "unknown");
    if (o === "success" || o === "failure") inflight = null;
    else if (o === "cancelled" || (o === "unknown" && Date.now() - inflight.at > 120000)) { outbox.unshift(...inflight.items); inflight = null; }
  }

  // 3. watchdog: every 5 minutes, check that every slot due by now actually ran
  if (Date.now() - lastWatch > 5 * 60e3) {
    lastWatch = Date.now();
    try {
      const late = overdueSlots(nyNow(), await stateNow(), alerted);
      // one message when a problem starts, then at most one reminder an hour (listing everything missed since)
      if (late.length && Date.now() - lastAlert >= 60 * 60e3 && !(await walletQueued().catch(() => false))) { // a run waiting in line is not missed yet
        late.forEach((s) => alerted.add(s.id)); lastAlert = Date.now();
        await tg("sendMessage", { chat_id: CHAT, text: overdueText(late, `https://github.com/${REPO}/actions`) });
        await sendPush({ title: "⚠️ Missed run", body: `${late.map((s) => s.t).join(", ")} NY did not run. The outside clock or GitHub may be down.` }, { subs: await subsNow() }).catch(() => {});
        console.log(`watchdog: missed ${late.map((s) => s.id).join(", ")}`);
      }
    } catch (e) { console.log(`watchdog: ${e.message}`); }
  }

  // 4. hand waiting decisions to a new run, one run at a time
  if (outbox.length && !inflight && !(await walletQueued().catch(() => false))) {
    // one decision per proposal (the first tap counts), auto_off once
    const seen = new Set(), items = [];
    for (const it of outbox.splice(0)) { const key = it.split("|").slice(0, 2).join("|"); if (!seen.has(key)) { seen.add(key); items.push(it); } }
    const batch = `b${Date.now().toString(36)}`;
    if (await dispatch(batch, items).catch(() => false)) { inflight = { batch, items, at: Date.now() }; lastCheck = Date.now(); console.log(`dispatched ${batch}: ${items.join(",")}`); }
    else { outbox.unshift(...items); await sleep(5000); }
  }
}
// Tell Telegram the last updates were handled, so the next listener does not read them again.
if (offset) await tg("getUpdates", { offset, timeout: 0 }).catch(() => {});
if (outbox.length) await dispatch(`b${Date.now().toString(36)}`, [...new Set(outbox)]).catch(() => {});
console.log(`listener: stopped ${nyNow().hm} NY`);
