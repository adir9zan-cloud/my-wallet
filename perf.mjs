// The scoreboard: how the wallet has done, from the daily equity log (one row per close) and the closed trades.
// Measures only; changes nothing.
const r2 = (x) => Math.round(x * 100) / 100;
const pct = (a, b) => (b > 0 ? r2((a / b - 1) * 100) : null);

export function performance(w, start) {
  const eq = (w.equityLog || []).filter((e) => Number.isFinite(e.equity));
  if (!eq.length) return null;
  let prev = start, peak = start, best = null, worst = null, maxDD = 0, ddPeakDate = null, ddDate = null, peakDate = null, up = 0, down = 0;
  for (const e of eq) {
    const d = { date: e.date, pct: pct(e.equity, prev), usd: r2(e.equity - prev) };
    if (d.usd > 0) up++; else if (d.usd < 0) down++;
    if (!best || d.usd > best.usd) best = d;
    if (!worst || d.usd < worst.usd) worst = d;
    if (e.equity > peak) { peak = e.equity; peakDate = e.date; }
    const dd = pct(e.equity, peak);
    if (dd < maxDD) { maxDD = dd; ddDate = e.date; ddPeakDate = peakDate; }
    prev = e.equity;
  }
  const last = eq.at(-1), firstSpy = eq.find((e) => e.spy > 0)?.spy;
  const wk = eq.length > 5 ? eq.at(-6) : null; // the close a week (5 trading days) ago
  const sells = (w.log || []).filter((x) => x.type === "sell" && Number.isFinite(x.pnl));
  let cur = 0, bestRun = 0, worstRun = 0, run = 0;
  for (const s of sells) {
    run = s.pnl > 0 ? (run > 0 ? run + 1 : 1) : (run < 0 ? run - 1 : -1);
    bestRun = Math.max(bestRun, run); worstRun = Math.min(worstRun, run);
  }
  cur = run;
  // by side (old rows without a side are long)
  const bySide = {};
  for (const s of sells) {
    const k = String(s.side ?? "").toLowerCase() === "short" ? "short" : "long", g = (bySide[k] ||= { trades: 0, wins: 0, net: 0, rTotal: 0 });
    g.trades++; if (s.pnl > 0) g.wins++; g.net = r2(g.net + s.pnl); if (Number.isFinite(s.r)) g.rTotal = r2(g.rTotal + s.r);
  }
  return {
    bySide,
    days: eq.length, equity: last.equity, totalPct: pct(last.equity, start), totalUsd: r2(last.equity - start),
    spyPct: firstSpy && last.spy ? pct(last.spy, firstSpy) : null,
    weekPct: wk ? pct(last.equity, wk.equity) : pct(last.equity, start), weekSpyPct: wk?.spy && last.spy ? pct(last.spy, wk.spy) : firstSpy && last.spy ? pct(last.spy, firstSpy) : null,
    maxDDPct: maxDD, maxDDFrom: ddPeakDate, maxDDTo: ddDate, best, worst, upDays: up, downDays: down,
    streak: cur, longestWins: bestRun, longestLosses: -worstRun, trades: sells.length,
  };
}

const sg = (x) => (x == null ? "-" : `${x >= 0 ? "+" : ""}${x}`);
export function perfLines(p) {
  if (!p) return [];
  return [
    `📈 Since the start: ${sg(p.totalPct)}% (${sg(p.totalUsd)}$) · SPY ${sg(p.spyPct)}% · ${p.days} trading days (${p.upDays} up, ${p.downDays} down)`,
    `This week: ${sg(p.weekPct)}% · SPY ${sg(p.weekSpyPct)}%`,
    `Max drawdown: ${p.maxDDPct}%${p.maxDDTo ? ` (to ${p.maxDDTo})` : ""} · best day ${sg(p.best?.usd)}$ (${p.best?.date}) · worst day ${sg(p.worst?.usd)}$ (${p.worst?.date})`,
    `Streak: ${p.streak > 0 ? `${p.streak} wins in a row` : p.streak < 0 ? `${-p.streak} losses in a row` : "no trades yet"} · longest: ${p.longestWins} wins, ${p.longestLosses} losses`,
    ...(p.bySide?.short ? [`By side: ${["long", "short"].filter((k) => p.bySide[k]).map((k) => { const g = p.bySide[k]; return `${k === "short" ? "🔻 shorts" : "longs"} ${g.trades} trades, ${Math.round((g.wins / g.trades) * 100)}% wins, ${sg(g.rTotal)}R, ${sg(g.net)}$`; }).join(" · ")}`] : []),
  ];
}
