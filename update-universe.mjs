// Refreshes sp500.json from the public constituents list. Run by hand now and then: node update-universe.mjs
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const URL_CSV = "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv";

function parseLine(line) {
  const out = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

export function parseConstituents(csv) {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim());
  const head = parseLine(lines[0]);
  const iS = head.indexOf("Symbol"), iN = head.indexOf("Security"), iG = head.indexOf("GICS Sector");
  if (iS < 0 || iN < 0 || iG < 0) throw new Error("unexpected CSV columns");
  return lines.slice(1).map(parseLine).filter((r) => r[iS])
    .map((r) => ({ symbol: r[iS].trim().replace(".", "-"), name: r[iN], sector: r[iG] }));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = await fetch(URL_CSV);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = parseConstituents(await res.text());
  if (list.length < 400) throw new Error(`only ${list.length} rows, refusing to overwrite`);
  fs.writeFileSync(new URL("./sp500.json", import.meta.url), JSON.stringify(list, null, 0));
  console.log(`sp500.json updated: ${list.length} stocks`);
}
