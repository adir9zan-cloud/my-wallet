import test from "node:test";
import assert from "node:assert";
import { RULES } from "./rules.mjs";

// This checks YOUR rules.mjs, so a typo is caught before it costs you a run.
test("your rules make sense", () => {
  assert.ok(RULES.maxOpen >= 1 && RULES.riskPct * RULES.maxOpen <= 15, "riskPct times maxOpen above 15% means too much risk at once");
  assert.ok(RULES.symbols.includes("SPY"), "keep SPY in symbols: it is the benchmark");
  assert.equal(new Set(RULES.symbols).size, RULES.symbols.length, "a symbol appears twice");
  for (const g of RULES.groups) for (const s of g) assert.ok(RULES.symbols.includes(s), `${s} is in a group but not in symbols`);
  for (const k of ["startingCash", "riskPct", "maxPositionPct", "maxOpen", "maxTradesPerDay", "dailyLossPct", "minRR", "screenTop"]) {
    assert.ok(Number.isFinite(RULES[k]) && RULES[k] > 0, `${k} must be a positive number`);
  }
  assert.ok(RULES.minConfidence >= 0 && RULES.minConfidence <= 10, "minConfidence is 0-10");
  assert.ok(RULES.screenMin >= 0 && RULES.screenMin <= 10, "screenMin is 0-10");
  assert.ok(RULES.minAgree >= 1 && RULES.minAgree <= 6, "minAgree is 1-6 (there are six method agents)");
  assert.ok(["fixed", "sp500"].includes(RULES.universe), 'universe is "fixed" or "sp500"');
  for (const s of RULES.reserve) assert.ok(!RULES.symbols.includes(s), `${s} is in both symbols and reserve`);
  assert.ok(RULES.pick.size >= 1 && RULES.pick.shortlist >= RULES.pick.size, "shortlist must be at least as large as size");
  assert.ok(RULES.pick.maxPerSector >= 1 && RULES.maxOpenPerSector >= 1, "sector limits are at least 1");
  for (const k of ["everyDays", "strikesToRemove", "probationReviews", "minTradesMethod", "minTradesStock", "minActiveMethods"]) {
    assert.ok(Number.isFinite(RULES.tuning[k]) && RULES.tuning[k] >= 1, `tuning.${k} must be 1 or more`);
  }
  for (const [s, d] of Object.entries(RULES.earnings)) assert.match(d, /^\d{4}-\d{2}-\d{2}$/, `${s}: date format is YYYY-MM-DD`);
});
