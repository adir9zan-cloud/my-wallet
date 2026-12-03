// First step of every workflow run: decide what to do, in seconds, without installing anything.
// Prints mode / slot / half to GITHUB_OUTPUT. An empty mode means "nothing to do now".
import fs from "node:fs";
import { nyNow, pickSlot, sessionFromMeta } from "./schedule.mjs";
import { loadState } from "./state.mjs";
import { fetchMeta } from "./data.mjs";

const out = (o) => {
  const text = Object.entries(o).map(([k, v]) => `${k}=${v ?? ""}`).join("\n") + "\n";
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, text);
  console.log(text.trim() || "(nothing)");
};

const event = process.env.EVENT || "";
const schedule = process.env.SCHEDULE || "";
const input = (process.env.INPUT_MODE || "").trim();
const now = nyNow();

async function calendar() {
  let meta = null;
  try { meta = await fetchMeta("SPY"); } catch (e) { console.log(`calendar: data provider failed (${e.message}), using the backup list`); }
  return sessionFromMeta(now.date, meta);
}

if (event === "schedule" && schedule === "11 7 * * 6") out({ mode: "weekly", slot: "weekly", half: "" });
else if (event === "workflow_dispatch" && input && input !== "auto") {
  const allowed = ["scan", "manage", "premarket", "close", "weekly", "approve", "settings"];
  if (!allowed.includes(input)) { console.log(`unknown mode ${input}`); out({ mode: "", slot: "", half: "" }); }
  else {
    const needsDay = ["scan", "manage", "close"].includes(input);
    const ses = needsDay ? await calendar() : { half: false };
    out({ mode: input, slot: "manual", half: ses.half ? "1" : "" });
  }
} else {
  // scheduled trading trigger (or dispatch with mode "auto"): find the New York slot
  const state = loadState(now.date);
  const first = pickSlot(now, state.slotsDone, false) || pickSlot(now, state.slotsDone, true);
  if (!first) { console.log(`NY ${now.date} ${now.hm}: no slot due`); out({ mode: "", slot: "", half: "" }); }
  else {
    const ses = await calendar();
    const slot = ses.open ? pickSlot(now, state.slotsDone, ses.half) : null;
    console.log(`NY ${now.date} ${now.hm}: market ${ses.open ? (ses.half ? "half-day" : "open") : "closed"} (${ses.source}) -> ${slot ? slot.id : "nothing"}`);
    out(slot ? { mode: slot.mode, slot: slot.id, half: ses.half ? "1" : "" } : { mode: "", slot: "", half: "" });
  }
}
