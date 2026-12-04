// Earnings timing from Yahoo's quote, which every scan already downloads (no extra requests).
// What Yahoo sends (checked live, Dec 2026):
//  - before a report: earningsTimestamp = earningsTimestampStart = earningsTimestampEnd = the coming report
//  - after a report:  earningsTimestamp = the report just made; Start/End already point to the next one
//  - times are real (16:00 = after the close, 08:30 = before the open). A date without a time comes as
//    00:00-05:59 New York time; then we don't know whether it is before the open or after the close.
import { HOLIDAYS } from "./schedule.mjs";

const NY = "America/New_York";
const nyDate = (sec) => new Intl.DateTimeFormat("en-CA", { timeZone: NY }).format(new Date(sec * 1000));
const nyMin = (sec) => { const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: NY, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(sec * 1000)).split(":").map(Number); return h * 60 + m; };
export const dateOnly = (sec) => nyMin(sec) < 6 * 60;

// A New York wall-clock time as epoch seconds (handles summer/winter time).
export function nySec(date, hm) {
  const [y, mo, d] = date.split("-").map(Number), [h, m] = hm.split(":").map(Number);
  for (const off of [4, 5]) { const s = Date.UTC(y, mo - 1, d, h + off, m) / 1000; if (nyDate(s) === date && nyMin(s) === h * 60 + m) return s; }
  return Date.UTC(y, mo - 1, d, h + 5, m) / 1000;
}
// The next trading day after `date` (weekends and market holidays skipped).
export function nextSession(date) {
  let t = Date.parse(date + "T12:00:00Z");
  for (let i = 0; i < 10; i++) {
    t += 864e5;
    const d = new Date(t).toISOString().slice(0, 10), wd = new Date(t).getUTCDay();
    if (wd !== 0 && wd !== 6 && !HOLIDAYS.has(d)) return d;
  }
  return null;
}

// last = the report already made (if Yahoo shows one), next = the coming one. null when Yahoo has no date.
export function earningsInfo(q) {
  const T = q?.earnTs ?? q?.earningsTimestamp, S = q?.earnStart ?? q?.earningsTimestampStart ?? T, E = q?.earnEnd ?? q?.earningsTimestampEnd ?? S;
  if (!Number.isFinite(T)) return null;
  const rolled = Number.isFinite(S) && S !== T && S > T; // Yahoo already moved on to the next report: T was the last one
  return rolled ? { last: T, next: Math.min(S, Number.isFinite(E) ? E : S) } : { last: null, next: T };
}

const fmt = (sec) => `${nyDate(sec).slice(5)} ${dateOnly(sec) ? "(time not given)" : new Intl.DateTimeFormat("en-GB", { timeZone: NY, hour: "2-digit", minute: "2-digit" }).format(new Date(sec * 1000))}`;

// Why a new position must wait, or null if it may be opened.
// Blocked: the next report is after now and before the next session opens, or it is dated today/next session without a time,
// unless the last report is dated today (it already happened, usually before the open, which is often why the stock gaps).
export function earningsSoon(info, nowSec, date) {
  if (!info) return null;
  const { last, next } = info;
  const today = date ?? nyDate(nowSec), nextDay = nextSession(today);
  const reportedToday = Number.isFinite(last) && nyDate(last) === today;
  if (!Number.isFinite(next)) return null;
  const nd = nyDate(next);
  if (dateOnly(next)) {
    if (nd === today) return reportedToday ? null : "reports today, time not given";
    if (nd === nextDay || (nd > today && nd < nextDay)) return `reports ${nd.slice(5)}, time not given (may be before the open)`;
    return null;
  }
  if (next <= nowSec) return null; // already happened today (Yahoo has not moved on yet)
  const open = nextDay ? nySec(nextDay, "09:30") : nowSec + 86400;
  if (next > open) return null;
  if (nd === today) return nyMin(next) >= 16 * 60 ? "reports tonight after the close" : `reports today at ${fmt(next).slice(6)}`;
  return `reports ${nd.slice(5)} before the open`;
}

// Short text for the agents and the brief.
export function earningsText(info, nowSec) {
  if (!info) return "unknown";
  const parts = [];
  if (Number.isFinite(info.last) && nowSec - info.last < 3 * 86400) parts.push(`just reported ${fmt(info.last)}`);
  if (Number.isFinite(info.next)) parts.push(`${info.next <= nowSec && !dateOnly(info.next) ? "reported" : "next report"} ${nyDate(info.next)}${dateOnly(info.next) ? " (time not given)" : nyMin(info.next) >= 16 * 60 ? " after the close" : nyMin(info.next) < 9 * 60 + 30 ? " before the open" : ""}`);
  return parts.join("; ") || "unknown";
}
