// Auto-trade switch and the three risk buttons. Stored in settings.json, read at the start of every run.
// Only allowed values are accepted; anything else falls back to the safe defaults.
import fs from "node:fs";

// trades 0 = no limit (owner, 24 Dec). risk 10 and loss 50 added the same day.
export const OPTIONS = { risk: [0.25, 0.5, 0.75, 1, 1.5, 10], loss: [1, 2, 3, 5, 50], trades: [3, 5, 8, 10, 0] };
export const tradesText = (n) => (Number(n) > 0 ? String(n) : "no limit");
export const DEFAULTS = { auto: false, risk: 0.5, loss: 2, trades: 5, vetoException: true, shorts: true };
// shorts: on = short trades allowed (they follow Auto-trade exactly like longs); off = no new shorts at all.
// vetoException: on an AGAINST_LONG day, stocks beating SPY by 3%+ may still go to the agents (changed from the app chat)
const FILE = "settings.json";

export function clean(s) {
  const o = { ...DEFAULTS };
  if (s && s.auto === true) o.auto = true;
  o.vetoException = s?.vetoException !== false;
  o.shorts = s?.shorts !== false;
  for (const k of Object.keys(OPTIONS)) {
    const v = Number(s?.[k]);
    if (OPTIONS[k].includes(v)) o[k] = v;
  }
  return o;
}

export function loadSettings(file = FILE) {
  try { return clean(JSON.parse(fs.readFileSync(file, "utf8"))); } catch { return { ...DEFAULTS }; }
}
export function saveSettings(s, why, file = FILE) {
  fs.writeFileSync(file, JSON.stringify({ ...clean(s), updated: new Date().toISOString(), why }, null, 2));
}

// Values from the app (or /auto_off) arrive as strings. A wrong value is refused, never guessed.
export function applyInputs(cur, inp) {
  const o = { ...cur };
  if (inp.auto === "on") o.auto = true;
  else if (inp.auto === "off") o.auto = false;
  else if (inp.auto) throw new Error(`auto: "${inp.auto}" must be on or off`);
  if (inp.veto === "on") o.vetoException = true;
  else if (inp.veto === "off") o.vetoException = false;
  else if (inp.veto) throw new Error(`veto: "${inp.veto}" must be on or off`);
  if (inp.shorts === "on") o.shorts = true;
  else if (inp.shorts === "off") o.shorts = false;
  else if (inp.shorts) throw new Error(`shorts: "${inp.shorts}" must be on or off`);
  for (const k of Object.keys(OPTIONS)) {
    if (inp[k] === undefined || inp[k] === "") continue;
    const v = Number(inp[k]);
    if (!OPTIONS[k].includes(v)) throw new Error(`${k}: ${inp[k]} is not one of ${OPTIONS[k].join(", ")}`);
    o[k] = v;
  }
  return o;
}

export const header = (s, used) =>
  `${s.auto ? "🟢 AUTO ON" : "⚪ AUTO OFF"} · risk ${s.risk}% · daily limit ${s.loss}% · trades ${used}/${s.trades > 0 ? s.trades : "∞"}${s.shorts === false ? " · shorts off" : ""}`;
export const lowLimitWarning = (s) => s.loss < 2 * s.risk;
