// What the owner asked for through the app chat (always after his Yes on a confirm card):
//   ideas.json    : strategy ideas the judge sees when deciding (they never override a rule)
//   requests.json : watch  = stocks to add to a coming morning list (they still pass the screen, the agents and every rule)
//                   code   = bigger changes (new strategies, agents, rules) for Claude to build and test in a coding session
import fs from "node:fs";

const IDEAS = "ideas.json", REQUESTS = "requests.json";
export const OWNER = { maxIdeas: 10, maxWatchPerDay: 3, ideaLen: 300 };

const read = (file, empty) => { try { const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); return j && typeof j === "object" ? j : empty(); } catch { return empty(); } };
const id = () => Math.random().toString(36).slice(2, 8);

export const loadIdeas = (file = IDEAS) => { const j = read(file, () => ({ ideas: [] })); return { ideas: Array.isArray(j.ideas) ? j.ideas.filter((x) => x && typeof x.text === "string") : [] }; };
export const saveIdeas = (j, file = IDEAS) => fs.writeFileSync(file, JSON.stringify(j, null, 2));
export const activeIdeas = (j) => j.ideas.filter((x) => x.active !== false).slice(-OWNER.maxIdeas);

export function addIdea(j, text, date) {
  const t = String(text || "").trim().slice(0, OWNER.ideaLen);
  if (!t) throw new Error("empty idea");
  const x = { id: `i${id()}`, text: t, date, active: true };
  j.ideas.push(x);
  const act = j.ideas.filter((i) => i.active !== false);
  if (act.length > OWNER.maxIdeas) act[0].active = false; // the oldest active idea is retired, never deleted
  return x;
}
export function removeIdea(j, ideaId) {
  const x = j.ideas.find((i) => i.id === ideaId && i.active !== false);
  if (!x) throw new Error(`no active idea ${ideaId}`);
  x.active = false;
  return x;
}
// For the judge prompt: the owner's ideas, each with its id (the judge may say which one its decision follows).
export const ideasText = (list) => list.length ? list.map((x) => `[${x.id}] ${x.text}`).join("\n") : "";

// The chat marks the requests the morning runs already used (their ids are in watchlist.json).
export function reconcileRequests(j, watchlist) {
  const taken = new Set(Array.isArray(watchlist?.takenRequests) ? watchlist.takenRequests : []);
  for (const x of j.watch) if (x.status === "waiting" && taken.has(x.id)) x.status = "added";
  return j;
}
export const loadRequests = (file = REQUESTS) => { const j = read(file, () => ({ watch: [], code: [] })); return { watch: Array.isArray(j.watch) ? j.watch : [], code: Array.isArray(j.code) ? j.code : [] }; };
export const saveRequests = (j, file = REQUESTS) => fs.writeFileSync(file, JSON.stringify(j, null, 2));

export const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;
export function addWatch(j, symbol, note, date) {
  const s = String(symbol || "").trim().toUpperCase();
  if (!SYMBOL.test(s)) throw new Error(`"${symbol}" is not a stock symbol`);
  if (j.watch.some((x) => x.symbol === s && x.status === "waiting")) throw new Error(`${s} is already waiting for the next morning list`);
  const x = { id: `w${id()}`, symbol: s, note: String(note || "").slice(0, 200), date, status: "waiting" };
  j.watch.push(x);
  return x;
}
export function addCodeRequest(j, text, date) {
  const t = String(text || "").trim().slice(0, 1500);
  if (!t) throw new Error("empty request");
  const x = { id: `c${id()}`, text: t, date, status: "open" };
  j.code.push(x);
  return x;
}
// The morning run: the waiting stock requests join today's list (at most 3 a day, not ones already on it).
// taken: ids already used on earlier mornings (kept in watchlist.json, which the trading runs save; requests.json is saved by the chat).
export function takeWatch(j, date, already, taken = new Set()) {
  const out = [];
  for (const x of j.watch) {
    if (taken.has(x.id) && x.status === "waiting") { x.status = "added"; continue; }
    if (x.status !== "waiting" || out.length >= OWNER.maxWatchPerDay) continue;
    x.status = "added"; x.added = date;
    if (!already.includes(x.symbol)) out.push(x);
  }
  return out;
}
