// Missed-run watchdog and token-expiry warnings.
// The listener runs all trading day; every 5 minutes it reads state.json from GitHub and checks that every
// slot that should have run by now really ran. A slot more than LATE_MIN minutes overdue is reported once.
import fs from "node:fs";
import { daySlots, toMin, HOLIDAYS, HALF_DAYS } from "./schedule.mjs";

export const LATE_MIN = 25;

// now = nyNow(); state = state.json (may be from yesterday); alerted = Set of slot ids already reported.
export function overdueSlots(now, state, alerted = new Set()) {
  if (["Sat", "Sun"].includes(now.weekday) || HOLIDAYS.has(now.date)) return [];
  const done = state?.date === now.date ? state.slotsDone || [] : [];
  return daySlots(HALF_DAYS.has(now.date))
    .filter((s) => now.min - toMin(s.t) >= LATE_MIN && !done.includes(s.id) && !alerted.has(s.id));
}
export function overdueText(slots, link) {
  const names = slots.map((s) => `${s.mode === "scan" ? "scan" : s.mode} ${s.t}`).join(", ");
  return `⚠️ Missed: ${names} NY did not run (${LATE_MIN}+ minutes late).\nThe outside clock (cron-job.org) or GitHub may be down. If the market is closed today, ignore this.\nCheck: ${link}`;
}

// expiries.json: {"name": "YYYY-MM-DD"}. Returns warning lines for anything expiring within `days` (or already expired).
export function loadExpiries(file = "expiries.json") {
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return Object.fromEntries(Object.entries(j).filter(([k, d]) => !k.startsWith("_") && /^\d{4}-\d{2}-\d{2}$/.test(d))); } catch { return {}; }
}
export function expiryWarnings(expiries, today, days = 14) {
  const out = [];
  for (const [name, d] of Object.entries(expiries)) {
    const left = Math.round((Date.parse(d) - Date.parse(today)) / 864e5);
    if (left < 0) out.push(`⛔ ${name} EXPIRED on ${d}. Renew it now, or the system stops.`);
    else if (left <= days) out.push(`⚠️ ${name} expires in ${left} day${left === 1 ? "" : "s"} (${d}). Renew it before then.`);
  }
  return out;
}
