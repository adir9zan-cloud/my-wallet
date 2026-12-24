// Your rules. Every number here is a placeholder: choose your own.
export const RULES = {
  // Which stocks the wallet may trade today.
  //   "fixed": the list below (as changed over time by tuning.json).
  //   "sp500": every morning an agent picks stocks from the whole S&P 500 (sp500.json).
  // If the S&P 500 step fails in the morning, the wallet falls back to the fixed list.
  universe: "sp500",

  // The fixed list. Keep SPY in it: it is the benchmark the wallet is compared against.
  symbols: ["SPY", "AAPL", "NVDA", "JPM", "MSFT", "QQQ", "AMZN", "XOM", "AMD", "TSLA"],
  // Replacements, in order, when tuning removes a stock from the fixed list. A removed stock goes to the end of this list and can come back.
  reserve: ["GOOGL", "META", "BAC", "WMT", "COST", "V"],

  // Morning pick (universe "sp500"): the code ranks the market, the agent chooses.
  liquidity: { minAvgVolume: 1500000, minPrice: 10 },  // shares per day, dollars
  // Owner, 24 Dec: 100 stocks a day, chosen by code only (no AI pick): the liquid S&P 500 stocks with the best pre-market score
  // (gap + pre-market volume), so the list changes every day. 🌐, 👤 and 🔥 stocks are added on top as before.
  pick: { shortlist: 100, size: 100, maxPerSector: 25 },

  // Stocks that move together. The wallet holds at most one from each group.
  groups: [["SPY", "QQQ"], ["NVDA", "AMD"], ["AAPL", "MSFT", "AMZN"]],
  maxOpenPerSector: 1,   // at most this many open positions from one S&P sector

  // Earnings dates (YYYY-MM-DD). No new buy on that day or the day before.
  // Better to keep them in earnings.json (same shape: {"NVDA":"2027-02-24"}), refreshed every two weeks. Both are used.
  // In "sp500" mode most stocks have no date: the morning agent is told to skip stocks that report today or tomorrow.
  earnings: { NVDA: "2027-02-24" },

  // 10,000 at the start + 90,000 deposited on 24 Dec 2026 (owner). The deposit is applied once to wallet.json by applyDeposits;
  // older equity rows move up by the same amount, so "since the start" stays continuous. History and learning are kept
  // (learning compares trades in % and R, never in dollars).
  startingCash: 100000,
  deposits: [{ id: "dep-2026-12-24", amount: 90000, note: "owner: balance to $100,000" }],
  riskPct: 0.5,          // default only: the app's Risk settings (settings.json) decide this at every run
  // Position size (owner, 24 Dec): after the judge approves, the sizing agent estimates the chance of winning and code turns it
  // into a size (see sizing.mjs). maxPositionPct is the absolute cap; earlyCapPct applies until earlyTrades closed trades.
  maxPositionPct: 50,
  sizing: { earlyCapPct: 30, earlyTrades: 20, blendAfter: 20, failPct: 10, lowBarCapPct: 10, lowBarReview: 20, minNeither: 20 },
  // Short selling (owner, 18 Dec). Only S&P 500 stocks plus SPY and QQQ can be shorted (hard to borrow / squeeze risk otherwise).
  // ssrPct: Rule 201, no new short in a stock down >= 10% today or that fell >= 10% yesterday. The settings switch "shorts" turns them off.
  shorts: { maxOpen: 3, ssrPct: 10 },
  maxOpen: 6,            // open positions plus waiting orders
  maxTradesPerDay: 5,    // default only: set in the app
  dailyLossPct: 2,       // default only: set in the app. Hitting it turns Auto-trade off for the day
  flatAtClose: true,     // sell everything at the closing run (intraday style)
  // Owner, 24 Dec: the 90-minute rule is only LOGGED for now (no trade is closed by it). At 90 minutes a trade that hit
  // neither stop nor target would be closed, unless it is at least halfway to its target: then it stays, stop to the entry.
  timeRule: { minutes: 90, halfway: 0.5, followMin: 60, live: false },

  // The screen: runs in code before any AI is called.
  screenMin: 5,          // minimum score (0-10) to be looked at
  screenTop: 3,          // at most this many stocks per run go to the agents (owner, 24 Dec: was 2)
  trendChecks: 6,        // trend filter: check at most this many screened stocks (EMA20 + VWAP) per scan (was 4)

  // The agents and the gate.
  minAgree: 2,           // method agents that must say LONG (confidence 6+) before the bear is called
  minConfidence: 7,      // the judge's confidence needed to place an order
  // Owner, 24 Dec: "lower the bar by 1" (6 normally, 7 at midday or against the market), paper only. Turned ON by the
  // owner after seeing the replay (the 6 extra trades would have lost -0.33R). Trades that pass only because of this are
  // marked lowBar, sized at most 10% until 20 of them have closed (then the owner reviews them), reported apart weekly.
  confidenceRelief: true,
  // On an AGAINST_LONG market day new buys are vetoed, except a stock that beats SPY by this much since the open
  // (and is above trend). Such a trade needs the higher judge confidence and is tagged "against the market".
  // Set on: false to turn the exception off.
  marketException: { on: true, minVsSpyPct: 3, minConfidence: 8 },
  midday: { screenMin: 7, minConfidence: 8 }, // stricter for the 12:30-14:30 scans (lower volume, more false breakouts)
  minRR: 2,              // reward divided by risk

  // Tuning: every two weeks the weekly run reviews methods (and stocks of the fixed list).
  // A method or stock is judged "bad" only if it has enough trades AND lost money after fees.
  // It is removed after several bad reviews in a row. Never because it is merely the weakest.
  tuning: {
    everyDays: 13,         // a review is due when this many days passed since the last one
    strikesToRemove: 3,    // consecutive bad reviews before removal (2 is more aggressive, 4 more patient)
    probationReviews: 2,   // a removed method comes back on probation after this many reviews
    minTradesMethod: 5,    // trades in the period needed to judge a method
    minTradesStock: 4,     // trades in the period needed to judge a stock
    minActiveMethods: 3,   // never remove below this many methods
  },

  // Costs of the simulation (Interactive Israel style: 1 cent per share, minimum $2.5 per action).
  feePerShare: 0.01,
  feeMin: 2.5,
  slippagePct: 0.05,
  maxChasePct: 0.5,      // an order is cancelled if the price ran this far above the plan
};
