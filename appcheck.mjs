// Safety check for an app change made from the chat, before it is tested and published.
// The app holds the owner's GitHub token, so a change may not add any way to send data somewhere new.
const hosts = (s) => new Set([...s.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase()));
const count = (s, re) => (s.match(re) || []).length;
const scriptOf = (html) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");

export function checkAppChange(before, after) {
  const p = [];
  if (after === before) p.push("nothing was changed");
  if (!after || after.length < before.length * 0.6) p.push("too much of the app was removed");
  if (!/<\/html>\s*$/i.test(after.trim()) || !/<script>/.test(after)) p.push("the page is no longer complete");
  const newHosts = [...hosts(after)].filter((h) => !hosts(before).has(h));
  if (newHosts.length) p.push(`new web addresses: ${newHosts.join(", ")}`);
  for (const [name, re] of [["fetch(", /\bfetch\s*\(/g], ["eval", /\beval\s*\(/g], ["new Function", /new\s+Function\s*\(/g], ["XMLHttpRequest", /XMLHttpRequest/g],
    ["sendBeacon", /sendBeacon/g], ["WebSocket", /WebSocket/g], ["dynamic import", /\bimport\s*\(/g], ["the token", /cfg\.token/g], ["document.write", /document\.write/g]])
    if (count(after, re) > count(before, re)) p.push(`more uses of ${name}`);
  try { new Function(scriptOf(after)); } catch (e) { p.push(`script error: ${e.message}`); }
  return p;
}

// sw.js keeps the app's files in a cache named wallet-vN; a new N makes phones load the new version.
export const bumpCache = (sw) => sw.replace(/wallet-v(\d+)/, (_, n) => `wallet-v${Number(n) + 1}`);
