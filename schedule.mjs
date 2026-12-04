// The trading day in New York time. GitHub cron only knows UTC, so the workflow fires every 10 minutes
// across the window that covers both EST and EDT, and this file decides which slot (if any) a run belongs to.

export const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

const scan = (t, band) => ({ id: `scan-${t}`, t, mode: "scan", band, strict: band === "midday" });
export const SLOTS = [
  { id: "premarket", t: "09:00", mode: "premarket" },
  ...["09:40", "09:50", "10:00", "10:10", "10:20", "10:30", "10:40", "10:50", "11:00"].map((t) => scan(t, "open")),
  ...["11:20", "11:40", "12:00"].map((t) => scan(t, "late-morning")),
  ...["12:30", "13:00", "13:30", "14:00", "14:30"].map((t) => scan(t, "midday")),
  ...["14:45", "15:00"].map((t) => scan(t, "late")),
  { id: "manage", t: "15:30", mode: "manage" },
  { id: "close", t: "15:50", mode: "close" },
];

// Half-day (13:00 close): no new entries after 12:00, management at 12:30, close at 12:50.
export function daySlots(half) {
  if (!half) return SLOTS;
  return [
    ...SLOTS.filter((s) => s.mode === "premarket" || (s.mode === "scan" && toMin(s.t) <= toMin("12:00"))),
    { id: "manage", t: "12:30", mode: "manage" },
    { id: "close", t: "12:50", mode: "close" },
  ];
}
export const lastEntry = (half) => (half ? "12:00" : "15:00");
export const MIDDAY = ["12:30", "14:30"]; // stricter rules for scans in this window

// Current New York date and time, whatever the server clock or daylight saving.
export function nyNow(d = new Date()) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short",
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const hh = p.hour === "24" ? "00" : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${hh}:${p.minute}`, min: Number(hh) * 60 + Number(p.minute), weekday: p.weekday };
}

// The slot this run belongs to: the latest slot that has started. A late run still does its slot;
// a slot that is already done is never run again; a run that is far too late does nothing.
export function pickSlot(now, done, half, { tolerance = 30, closeTolerance = 90 } = {}) {
  const due = daySlots(half).filter((s) => toMin(s.t) <= now.min);
  if (!due.length) return null;
  const s = due.at(-1);
  if (now.min - toMin(s.t) > (s.mode === "close" ? closeTolerance : tolerance)) return null;
  if (done.includes(s.id)) return null;
  return s;
}

// What a scan at this NY minute may do (also used for manual runs from the app).
export function scanRules(now, half) {
  const open = toMin("09:30");
  const entries = now.min >= open && now.min <= toMin(lastEntry(half));
  const strict = !half && now.min >= toMin(MIDDAY[0]) && now.min <= toMin(MIDDAY[1]);
  return { entries, strict, minutesSinceOpen: Math.max(0, now.min - open) };
}

// Backup calendar (NYSE). The data provider is asked first; this list is used if it gives no answer.
export const HOLIDAYS = new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  // 2028 (official NYSE calendar; no New Year holiday: January 1, 2028 is a Saturday)
  "2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19", "2028-07-04", "2028-09-04", "2028-11-23", "2028-12-25",
]);
export const HALF_DAYS = new Set(["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]);

// meta = Yahoo chart meta for SPY. Its currentTradingPeriod.regular says when today's session opens and closes.
export function sessionFromMeta(date, meta) {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (dow === 0 || dow === 6) return { open: false, half: false, source: "weekend" };
  const reg = meta?.currentTradingPeriod?.regular;
  if (reg && Number.isFinite(reg.start) && Number.isFinite(reg.end)) {
    const s = nyNow(new Date(reg.start * 1000)), e = nyNow(new Date(reg.end * 1000));
    if (s.date === date) return { open: true, half: e.min <= toMin("13:00"), source: "data provider" };
  }
  return { open: !HOLIDAYS.has(date), half: HALF_DAYS.has(date), source: "backup list" };
}
