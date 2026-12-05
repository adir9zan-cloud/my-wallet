# The paper wallet: complete system description

Written for a reader who has never seen the code. Every number comes from the code in `adir9zan-cloud/my-wallet` at commit `85636ed` (4 December 2026, 14:40 Israel time), unless marked otherwise. "Not built" means it does not exist. "Not sure" means I could not confirm it from the code or from live data.

**Status:** simulated money only, started with $10,000. As of this writing the wallet has **0 trades**: cash $10,000, no positions, one saved close (3 Dec 2026, equity $10,000, SPY 739.27). 3 December was the only full live day, with 16 Claude calls and no trades. `journal.json`, `learning.json` and `watchlist.json` do not exist in the repo yet; the runs create them.

---

## A. Architecture

### 1. Parts of the system

| Part | Where | What it does |
|---|---|---|
| **my-wallet** (public GitHub repo) | `github.com/adir9zan-cloud/my-wallet` | All trading code (Node.js 22, no npm dependencies) plus every data file. GitHub Actions runs the code; each run commits its results back. |
| **daily.yml** workflow ("wallet") | `.github/workflows/daily.yml` | Two jobs. `pick` (3 min limit) runs `slot.mjs` to decide what to do. `run` (25 min limit, concurrency group `wallet`, never two at once) installs the Claude CLI when needed, runs all tests, runs `agent.mjs`, then commits. If any step fails, it sends a Telegram message and an app notification. |
| **listener.yml** workflow ("listener") | `.github/workflows/listener.yml` + `listener.mjs` | A long-running job (up to 5 h 45 min, restarted hourly). From 08:50 to 16:25 NY on weekdays it polls Telegram for Approve/Reject taps and `/auto_off`, and starts short "approve" runs. Every 5 minutes it also acts as a watchdog that reports missed runs. |
| **cron-job.org** | external service (not in the repo) | The main clock. According to the setup done earlier in this conversation (I can't verify it from the code), it calls GitHub's `workflow_dispatch` with `mode=auto` every 5 minutes, 15:00–22:55 Israel time on weekdays. It uses a GitHub token that expires **2027-01-02**. GitHub's own cron is a slower backup. |
| **Telegram bot** (@adir_wallet_bot) | Telegram | Receives every report and alert, and the trade proposals with Approve/Reject buttons. Only the chat with `TELEGRAM_CHAT_ID` is accepted. |
| **wallet-app** (public repo + GitHub Pages) | `adir9zan-cloud/wallet-app`, served at `adir9zan-cloud.github.io/wallet-app` | iPhone web app (one `index.html`, plus `sw.js` with cache `wallet-v19`, manifest and icons). Reads the data files from GitHub and shows them. With your GitHub token saved on the phone it can also start runs: settings, Run now, Undo, notifications. Tabs: Wallet, Trades, Agents, Runs, Settings. |
| **Yahoo Finance** (unofficial, no key) | `query1.finance.yahoo.com` | All market data. `v8/chart` gives bars (daily, 5-minute, premarket), `v7/quote` gives batch prices and earnings dates (needs a cookie and a "crumb"), `v1/search` gives headlines (5 per stock), `v1/screener` finds the 🌐 movers. |
| **Claude** | `claude -p` CLI in the Actions runner, `CLAUDE_CODE_OAUTH_TOKEN` (your subscription) | Every AI call: no tools, empty folder, answer in JSON. Models: `sonnet` and `opus`. |
| **Web Push** (Apple) | `push.mjs` | Notifications to the phone, built without a library (aes128gcm encryption plus a VAPID ES256 signature). |

**Code files:** `agent.mjs` (entry point, all modes), `day.mjs` (scan, manage, close, approvals), `wallet.mjs` (gate, fills, exits, sizing), `data.mjs` (Yahoo and indicators), `agents.mjs` (prompts and the AI pipeline), `universe.mjs` (S&P 500, shortlist, 🔥 hot movers), `global.mjs` (🌐 market-wide movers), `earnings.mjs`, `nearmiss.mjs`, `journal.mjs`, `learn.mjs`, `tuning.mjs`, `schedule.mjs`, `slot.mjs`, `state.mjs`, `settings.mjs`, `ai.mjs` (AI call counter and limit detection), `telegram.mjs`, `push.mjs`, `issues.mjs`, `watchdog.mjs`, `snapshot.mjs` (DATA.md), `rules.mjs` (all fixed numbers), `update-universe.mjs` (refreshes sp500.json, run by hand).

### 2. What starts a run, and how it decides what to do

| Trigger | Becomes |
|---|---|
| cron-job.org, every 5 min (`mode=auto`) | `slot.mjs` finds the New York slot due now |
| GitHub cron `2,12,22,32,42,47,52 13-20 * * 1-5` (UTC) | same as above (backup) |
| GitHub cron `11 7 * * 6` (Saturday 07:11 UTC) | `weekly` |
| App "Run now" | the chosen mode (`scan`, `manage`, `premarket`, `close`, `weekly`), slot `manual` |
| App settings, Undo, notifications | `mode=settings` with inputs `auto`/`risk`/`loss`/`trades`/`undo`/`push` |
| Listener (a Telegram tap or `/auto_off`) | `mode=approve` with `id="<batch>:ap|SYM~t|tapSec,…"` |

**Slots** (New York time, `schedule.mjs`):
- `premarket` 09:00.
- 19 scans:
  - "open": 09:40, 09:50, 10:00, 10:10, 10:20, 10:30, 10:40, 10:50, 11:00;
  - "late-morning": 11:20, 11:40, 12:00;
  - "midday" (stricter): 12:30, 13:00, 13:30, 14:00, 14:30;
  - "late": 14:45, 15:00.
- `manage` 15:30, `close` 15:50.
- **Half days** (13:00 close): scans only until 12:00, manage 12:30, close 12:50.

**How `slot.mjs` picks a slot:**
- It takes the latest slot that has already started.
- It does nothing if that slot is already in `state.slotsDone`, or if the run is more than 30 minutes late (90 for the close).
- It asks Yahoo (SPY chart meta) whether the market is open today and whether it is a half day. If Yahoo fails, it uses the holiday and half-day lists in `schedule.mjs`, which run until the end of 2028.
- `agent.mjs` marks the slot done in `state.json` first. A second run for the same slot (GitHub cron and cron-job.org both firing) therefore exits with "already done".

### 3. Data files

All are in the my-wallet repo, which is public.

| File | Contents | Written by | Read by |
|---|---|---|---|
| `wallet.json` | `cash`; `positions` (per symbol: qty, entry, stop, initStop, target, buyFee, checkedTs, openTs, last, lastTs, src, jid, agents, sector, hi, lo, date); `pending` (waiting orders); `proposals` (awaiting approval); `log` (every buy and sell; a sell carries entry, initStop, R, heldMin, exit, src); `equityLog` (one row per close: date, equity, SPY); `near` (near misses: items and totals) | scan, manage, close, approve runs | every run, the app, DATA.md |
| `state.json` | one NY day: `date`, `slotsDone`, `aiCalls`, `aiLimitHits`, `market` (latest market view and its time), `memory` (agent verdicts per stock, 30 min), `dayStartEquity`, `halted`, `mark` (equity and day % at the last scan), `alerts` (when each problem type was last reported) | every run except settings; reset when the NY date changes | runs, the app ("Today" card), the listener watchdog (via the GitHub API) |
| `settings.json` | `auto`, `risk` (0.25/0.5/0.75/1), `loss` (1/2/3), `trades` (3/5/8/10), `updated`, `why` | settings runs; the daily loss halt (sets auto off); `/auto_off` | every run, the app |
| `watchlist.json` | today's `symbols` (10 S&P plus up to 5 🌐), `reasons`, `global` (🌐 details), `sectors`, `source` | premarket run | scans, the app |
| `journal.json` | every decision: symbol, action (`BELOW_TREND`/`PASS`/`BLOCKED`/`PROPOSED`/`TRADE`), the agents' answers, judge verdict, gate text, features (screen score, rvol, gap, move, distance to EMA/VWAP, market view, time band, source), `outcome` (R, MFE/MAE) for trades, `follow` (move after 60 min and at the close) for skipped ideas. Keeps the newest 5,000 trades and 1,500 skipped ideas; older entries go to `history/journal-YYYY-MM.jsonl` | scan, manage, close, approve runs | learning, DATA.md |
| `history/runs-YYYY-MM.jsonl` | every run: time, mode, slot, full report text (up to 12,000 characters) | every run | DATA.md, me when you say "check the data" |
| `learning.json` | `params` (minConfidence, screenMin, trendMarginPct, avoidBands), `weights`, `ctxWeights`, `combos`, `votes`, `records`, `lessons`, `trial`, `history` (last 30), `lastChange`, `trades`, `graded` | close (lessons and weights), weekly (may change params), undo | every scan, the app |
| `tuning.json` | method agents' status (active/probation/removed) and strikes, the fixed stock list and its reserve, `lastReview`, last 20 reviews | weekly run (biweekly review) | every run (active methods), the app |
| `daily-cache.json` | per stock, the daily numbers that don't change during the day (prevClose/High/Low, SMA50, SMA200, ATR14, 52-week high/low, 20-day volume, 31 closes) | scans | scans (one Yahoo request per stock per day) |
| `earnings.json` | optional backup earnings dates; **not present** right now | you, by hand | gate, only when Yahoo has no date for a stock |
| `expiries.json` | expiry dates of keys: cron-job.org token 2027-01-02, Claude token about 2027-12-01, holiday list 2028-12-01 | you | close (warns 14 days ahead), weekly (30 days ahead) |
| `sp500.json` | 503 stocks: symbol, name, sector (11 GICS sectors) | `update-universe.mjs`, by hand | premarket, scans |
| `push-key.json` | public VAPID key | setup | the app |
| `push-subscription.json` | up to 5 phone push addresses (endpoint plus p256dh/auth keys) | settings run (`push`) | every run that notifies, the listener |
| `DATA.md` | everything in one readable file, rewritten after every run | every run | you and me |
| `rules.mjs` | all fixed numbers (code, not data) | you, by hand | everything |

### 4. Secrets, and what the public can see

**GitHub secrets** (never in the repo, never printed): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CLAUDE_CODE_OAUTH_TOKEN`, `VAPID_PRIVATE_KEY`. The listener also uses the automatic `GITHUB_TOKEN`. `askClaude` removes `TELEGRAM_BOT_TOKEN` and `ANTHROPIC_API_KEY` from the environment the model runs in.

**Elsewhere:**
- cron-job.org holds a GitHub fine-grained token that can dispatch workflows.
- Your phone holds your own GitHub token, in the app's localStorage only.

**What anyone can see in the public repo:**
- all code and all data: wallet, trades, journal, learning, DATA.md, run reports, settings;
- the push public key and your phone's push address. These are useless without the private key.

**What nobody can do** without your token or a repo secret: change settings, start runs, or send notifications. Settings change only through `workflow_dispatch`, which needs a token with Actions write access to the repo.

---

## B. A trading day, step by step

### 5. Premarket (09:00 NY): how the 10 stocks are picked

1. **Data:**
   - For all 503 S&P 500 stocks, one Yahoo request each: 5-minute bars for 1 month, including extended hours. Up to 6 run in parallel, 100 ms apart, with up to 2 retries.
   - From these bars, per stock: premarket price, previous close, gap %, premarket volume, and average daily volume over the last 20 days (regular hours only).
   - If fewer than 60% of the stocks load, the S&P pick is abandoned and the fixed list from `tuning.json` is used: SPY, AAPL, NVDA, JPM, MSFT, QQQ, AMZN, XOM, AMD, TSLA.
2. **Liquidity filter:** average volume of at least 1,500,000 shares and price of at least $10.
3. **Premarket score (0–10, code only):**
   - Gap: |gap| ≥3% → 5, ≥2% → 4, ≥1% → 3, ≥0.5% → 1.
   - Premarket volume / 20-day average: ≥10% → 5, ≥5% → 4, ≥3% → 3, ≥1.5% → 2, ≥0.5% → 1.
   - The top **20** by score (ties broken by premarket volume) form the shortlist.
4. **Headlines:** 5 per shortlisted stock (Yahoo search).
5. **AI call:** one **sonnet** call, the "morning picker". It gets the shortlist with symbol, name, sector, price, gap %, premarket volume as % of average, and headlines.
   - **Its instructions:** pick **10** for long day trades, only from the shortlist, max **3 per sector**, skip a stock reporting earnings today or tomorrow if the headlines say so, and write a short Hebrew brief.
   - **The answer is checked by code:** only shortlist symbols are accepted, no duplicates, sector cap 3. If the AI chose fewer than 10, the code fills the rest from its own ranking.
6. **🌐 market-wide movers (up to 5 extra):**
   - **Source:** Yahoo's screener, sorted by today's premarket change ("way A").
   - **Each stock is re-checked in code:** stock (not ETF), NASDAQ or NYSE (NMS/NGM/NCM/NYQ), premarket gap +3% to +15%, premarket price no older than 3 hours, price ≥$10, average volume ≥1M, market cap ≥$2B, listed for at least 300 days, and no earnings report before the next open.
   - Yesterday's 🌐 stocks stay if they still qualify; then the biggest gaps fill the rest.
   - **If way A fails or finds nothing,** way B checks the 500 most liquid US stocks (2 screener pages) with the same rules.
   - Each 🌐 pick gets a reason line: gap, "earnings just reported" or "earnings today", and the first headline.
7. Writes `watchlist.json`, sets `dayStartEquity` (cash plus open positions at cost), and sends the morning report.
8. **Wasted work:** it then loads full data (3 requests each) for every stock of today's list. With the S&P path that data is used only for the list of failures, because the brief already came from the picker. That's about 50 Yahoo requests a day for almost nothing.

### 6. A scan, step by step (`runScan` in day.mjs)

| Step | Input | Output / threshold | A stock stops here if… |
|---|---|---|---|
| 1. Snapshot | one batch `v7/quote` for all 503 S&P stocks + SPY, QQQ + today's list (about 6 requests) | price, open, previous close, volume, average volume, quote time, earnings dates | it has no quote. If the whole snapshot fails, each needed stock is fetched separately (3 requests each) and hot movers are skipped. |
| 1b. Hot movers 🔥 | the snapshot | top **3** S&P stocks not in today's list, price ≥$10, avg volume ≥1.5M, score > 0. Score = rvol (≥3: 4, ≥2: 3, ≥1.5: 2, ≥1.2: 1) + move from open (≥3%: 4, ≥2%: 3, ≥1%: 2, ≥0.5%: 1) + |gap| (≥3%: 2, ≥1.5%: 1) | — |
| 1c. Light stock data | snapshot + `daily-cache.json` | price, gap, move, rvol (volume ÷ (average × share of session passed)), SMA50/200, ATR | its daily data fails |
| 1d. Freshness | SPY quote time | must be within 40 minutes of now | (whole scan) nothing is done |
| 2. Housekeeping | — | fill waiting orders; check exits on 5-minute bars; expire old proposals; save live prices; check the daily loss limit | — |
| 3. May it open anything? | time, state, learned params, counts | entries only 09:30–15:00; not halted; not in a learned "avoid" time band; buys today + proposals < max trades | (whole scan) |
| 3b. Earnings | Yahoo dates from the snapshot | reporting before the next open, or unclear | 📅 skipped (see Q10, check 9) |
| 4. Screen | light data | score 0–10 (Q7), need **≥5** (learned 5–8; midday at least 7) | score below the threshold |
| 4b. Trend filter | 5-minute bars, 1 month (1 request per stock) | price must be above **both** EMA20 (5-minute closes) and today's VWAP, by the learned margin (0–1%, default 0). Up to **4** screened stocks are checked, best score first, until **2** pass (`screenTop`). | below either line, or not among the first 4 checked |
| 5a. Market agent | full facts for SPY and QQQ | **sonnet**; `SUPPORTS_LONG` / `NEUTRAL` / `AGAINST_LONG`. Reused for 30 minutes. | `AGAINST_LONG` stops new buys this scan, except a stock beating SPY by 3%+ since the open (above trend): it still goes to the agents, needs judge confidence 8, and is tagged ⚡ "against the market". Stopped stocks are saved as `MARKET_VETO` in the journal. Turn off: `marketException.on` in rules.mjs |
| 5b. Memory | `state.memory` | a verdict on the same stock from the last 30 minutes is reused if the price moved less than 0.5 ATR (no AI calls) | — |
| 5c. Method agents | full facts (Q8) | 6 × **sonnet**, in parallel. A vote counts if it says LONG with confidence ≥6 and has numeric entry, stop and target. | support (weighted votes) < **2** → PASS |
| 5d. Bear | facts + the first vote's entry | **sonnet**, max 100 words: the strongest reason it fails | — (never decides alone) |
| 5e. Judge | facts, market view, all LONG votes, the bear's text, up to 14 lesson lines | **opus**; BUY/PASS, confidence 0–10, entry, stop, target, number of independent pieces of evidence, reason | PASS |
| 6. Gate | judge's answer + stock + wallet | 15 checks (Q10) | any check fails → BLOCKED |
| 7. Order | — | Auto ON: filled at once. Auto OFF: a proposal goes to Telegram. | price ran >0.5% or fell below the stop; no cash |

**All-or-nothing:** if the Claude usage limit is hit anywhere in step 5, the scan places **no** orders at all.

Every decision is written to the journal, and near misses are saved (Q-near below).

### 7. The screen score (`screen()` in data.mjs)

Score 0–10, code only. Four parts:
- **Relative volume:** ≥2 → 3, ≥1.5 → 2, ≥1.2 → 1.
- **|Gap|:** ≥2% → 3, ≥1% → 2, ≥0.5% → 1.
- **Near a level:** the smallest of |price − prevHigh|, |price − prevLow| and |price − SMA50|, divided by ATR. ≤0.3 → 2, ≤0.6 → 1.
- **Move since the open, compared with ATR %:** |movePct| / atrPct ≥0.5 → 2, ≥0.3 → 1.

Gap and move use absolute values, so a falling stock scores as high as a rising one. Only the trend filter and the agents keep it long-only.

**Thresholds:**
- Default ≥**5**; learning may set 5–8.
- Midday scans (12:30–14:30) need at least 7.

### 8. The 6 method agents

**What every agent gets:** the same "facts" object:
- symbol, date, time, price, open, prevClose, prevHigh, prevLow, gapPct, movePct, relVol, sma50, sma200, atr;
- 5 headlines;
- profile: atrPct, avgVolume20, high52, low52, aboveSma200Pct, corrSpy30;
- barsSinceOpen, orHigh/orLow/orBreak (first 30 minutes), vsSpyPct, ema20, vwap, sector, nextEarnings (Yahoo text).

**Model:** all six use **sonnet**.

**Each one's prompt:**
- Its own instruction.
- Its track record, once there is one: a line computed by code from past trades and graded calls.
- The answer format: JSON with action LONG/NONE, confidence, evidence, entry, stop, target, invalidation.
- "NONE is the right answer most of the time. Never invent prices."

| Agent | Told to look for |
|---|---|
| momentum | uptrend in Minervini/O'Neil style: price above the 50- and 200-day averages, strength since the open, continuation; ignore news unless it breaks the trend |
| levels | breakout above prevHigh/prevLow/SMA50/open after a tight range, or a retest that held; stop just beyond the level |
| news | catalysts in the headlines and nextEarnings, only if the price hasn't already moved a lot (movePct, gapPct); otherwise NONE |
| strength | beats SPY today (vsSpyPct), with movePct and aboveSma200Pct, in an uptrend; NONE if vsSpyPct is null or near zero |
| breakout | opening-range breakout: orBreak "above" and barsSinceOpen ≥8; stop at or just under orHigh; NONE otherwise |
| volume | high relVol with price moving the same way; volume without movement is a warning; NONE if relVol is null |

**How votes are combined:**
- `support` = the sum of the weights of the agents that voted LONG with confidence ≥6.
- The bear and the judge are called only if support ≥**2** (`minAgree`).
- **Weights:** default 1, range 0.5–1.5 (Q21). In context, the weight is the average of the agent's weight for today's market view and time band, where enough data exists.
- **What weights change:** two default agents give 2.0 and pass. Two agents at 0.9 give 1.8 and fail. One agent at 1.5 plus one at 0.5 gives 2.0 and passes.
- Agents removed by the biweekly review are not asked at all.

### 9. The bear and the judge

**Bear** (**sonnet**):
- Gets the facts and the first vote's entry price, but not the other agents' reasons.
- Gives the strongest honest reason the trade fails today, in at most 100 words.

**Judge** (**opus**):
- **Inputs:** the facts; the market view and its reason; every LONG vote as full JSON (agent name, confidence, evidence, entry, stop, target, invalidation); the bear's text; up to 14 "what has worked" lesson lines from learning (once there are enough trades).
- **Told:** to count votes that rest on the same fact or headline as one piece of evidence.
- **Returns:** BUY/PASS, confidence, entry, stop, target, `independent`, and a reason in Hebrew.

**Confidence needed** (checked at the gate):
- **7** by default; learning may set 7–9.
- Midday scans need at least **8**.
- `independent` must be ≥**2**.

### 10. The gate checks (`tryOrder` in wallet.mjs)

There are **15**, not 14: the earnings check has a Yahoo part and a backup part.

| # | Check | Value |
|---|---|---|
| 1 | Judge said BUY | otherwise PASS |
| 2 | Confidence | ≥ minConfidence (7; learned 7–9; midday ≥8) |
| 3 | Valid levels | entry, stop, target all numbers, stop < entry < target |
| 4 | Reward/risk | (target − entry) / (entry − stop) ≥ **2** |
| 5 | Independent evidence | ≥ **2** |
| 6 | Entry near the price | within **0.5%** of the current price |
| 7 | Stop distance | 0.25 to 3 × ATR (daily ATR14) |
| 8 | Not already held or waiting | same symbol |
| 9 | Earnings (Yahoo) | no report later today, tonight, or before the next session's open. A date with no time on today is allowed only if Yahoo shows that report as already made. A date-only report on the next session is blocked. |
| 10 | Earnings (backup) | only when Yahoo has no date: `earnings.json` / `RULES.earnings` blocks the report day and the day before |
| 11 | Correlated groups | at most one of each: [SPY, QQQ], [NVDA, AMD], [AAPL, MSFT, AMZN] |
| 12 | Sector | at most **1** open or waiting position per sector (ETF and "unknown" are exempt) |
| 13 | Max open | positions + waiting orders + proposals < **6** |
| 14 | Trades per day | buys today + waiting < your setting (3/5/8/10, now 5) |
| 15 | Realized loss today | blocked if today's realized P&L ≤ −(starting cash $10,000 × your loss %) / 100 |

After the gate, the fill has two more checks: price no more than 0.5% above the planned entry and above the stop, and enough cash.

**Not sure / weak point:** 🌐 stocks get their sector from Yahoo's naming ("Technology"), while S&P stocks use GICS names ("Information Technology"). The sector rule can therefore treat the same sector as two different ones.

### 11. Orders, fills, fees, and stops between scans

**From decision to position:**
- The gate creates a waiting order (`pending`).
- **Auto ON:** it's filled in the same scan, at the snapshot price + **0.05%** slippage.
- **Auto OFF:** it becomes a proposal (Q13).
- **At fill time it's cancelled if** the fill price is above the planned entry by more than 0.5%, or at/below the stop.
- **Size:** recomputed at the fill price (Q14).

**Fees:** $0.01 per share, minimum $2.50, never more than 2% of the trade value. Charged on both the buy and the sell.

**Exits:**
- Every scan, manage and close downloads today's 5-minute bars for each open position (1 request each).
- It walks every bar since the last one checked (`checkedTs`).
- **The stop is checked first:** if a bar's low ≤ stop, the position is sold at min(stop, bar open) − 0.05%. A gap below the stop sells at the open.
- **Then the target:** if a bar's high ≥ target, it's sold at max(target, bar open), with no slippage.
- **A bar touching both counts as the stop.**

**Can a stop be missed between two scans?** No, not in the simulation. Bars are replayed after the fact, so a stop touched at 10:13 is recorded at the stop price even if the next check runs at 10:20. The sale is just recorded late, at the next run. This flatters the simulation slightly (see Q25): a real stop order can fill worse than the stop.

**If the exit check fails** for a stock (Yahoo error), it's retried at the next run, which replays the bars it missed.

### 12. Manage (15:30) and close (15:50)

**Manage (15:30):**
- Cancels old proposals and all waiting orders.
- Checks exits.
- **Breakeven:** any position up at least 1R (price − entry ≥ entry − first stop) gets its stop moved to the entry price. This happens only at 15:30, never during scans.
- Saves live prices and checks the daily loss limit. No new positions.

**Close (15:50):**
1. Cancels every open proposal (and removes its buttons).
2. One snapshot for the positions, SPY and today's journal stocks.
3. **If there's no fresh SPY data** (older than 3 hours): "No trading data today (holiday?)". Nothing is done and **positions stay open**.
4. Checks exits, then **sells every position** at the snapshot price − 0.05% (`flatAtClose: true`).
5. Records each trade's result in R in the journal.
6. Records equity and SPY in `equityLog`.
7. Updates the 60-minute and close follow-ups of skipped ideas.
8. Grades the near misses: 5-minute bars, 1 request per stock, at most 20.
9. Recomputes lessons and weights (`runLearning` with no setting changes).
10. Sends the daily summary: trades, net, equity vs start, SPY since start, AI calls, journal and learning line, near misses, key-expiry warnings.

### 13. Approvals (Auto-trade OFF)

1. **The scan's gate passes** → `propose()` moves the order into `proposals`, sized at the current price. The 10 minutes start when it's sent (`ctx.clock()`).
2. **Telegram:** a 🟡 message with entry, stop, target, shares, risk in $, reward/risk, the reason and the agents, plus **Approve** and **Reject** buttons. A push notification goes out too.
3. **The listener** (runs 08:50–16:25 NY) long-polls Telegram:
   - It accepts taps only from your chat, and refuses taps on messages older than 20 minutes.
   - It records the tap time and answers "Approving… checking the price".
4. It batches the decisions and, when no wallet run is queued, dispatches one `approve` run. The first tap per proposal counts.
5. If GitHub cancels that run (a newer queued run replaced it), the listener sends the decisions again. If a run's status is unknown after 2 minutes, it also re-sends.
6. **The approve run:**
   - Gets the latest 1-minute price (1 Yahoo request).
   - **Cancels the trade if:** the tap came more than 10 minutes after sending; trading is halted; there's no price; or the price moved more than **0.5%** from the proposed entry.
   - Otherwise it fills like any order.
7. A **reject** is remembered, so the same idea isn't proposed again for 30 minutes.
8. **Unanswered** proposals expire at the next scan after 10 minutes + 5 minutes of grace. Any left over are cancelled at the close.
9. `/auto_off` in the chat turns Auto-trade off.

---

## C. Risk

### 14. Position sizing (`sizeFor`)

- `account` = cash + open positions at their buy price.
- `shares` = min( floor(account × risk% ÷ (price − stop)), floor(account × 20% ÷ price) ), then reduced until shares × price + fee ≤ cash.

**Example:** account $10,000, risk 0.5% = $50, fill $100.05, stop $98.50 (risk $1.55/share).
- The risk rule allows floor(50 ÷ 1.55) = 32 shares.
- The 20% cap allows floor(2,000 ÷ 100.05) = 19 shares.
- So **19 shares** (~$1,901, real risk ≈ $29.45 = 0.29%).

With typical stops the 20% cap is often the limit, so the real risk per trade is often below your setting.

### 15. Daily loss limit

**How it's calculated:**
- `(dayStartEquity − equity now) ÷ dayStartEquity`.
- Equity now = cash + open positions at this run's price. That's **realized + open**, after fees.
- `dayStartEquity` is set at premarket (cash + positions at cost; normally no positions).

**When it's checked:** at every scan and at manage, after exits. Not at the close.

**When it's hit:**
- `state.halted = true` for the rest of the day.
- No new entries, and approvals are cancelled.
- **Auto-trade is switched OFF in `settings.json`, and stays off on later days until you turn it on again.**
- A 🛑 Telegram message and a push notification go out.
- **Open positions are not sold.** They keep their stops and targets and are sold at 15:50.

Separately, gate check 15 blocks new orders once **realized** losses alone reach the limit, measured against $10,000.

### 16. Other limits, and where each is enforced

| Limit | Value | Where |
|---|---|---|
| Max open positions | 6 (positions + waiting + proposals) | gate check 13 |
| Sector | 1 per sector | gate check 12 |
| Correlated groups | 1 per group | gate check 11 |
| Position cap | 20% of the account | `sizeFor` (sizing) |
| Trades per day | 3/5/8/10 (your setting) | scan step 3 and gate check 14 |
| Risk per trade | 0.25/0.5/0.75/1% (your setting) | `sizeFor` |
| Daily loss | 1/2/3% (your setting) | `dailyLoss()` in scans and manage; gate check 15 |
| Entry window | 09:30–15:00 NY (12:00 on half days) | `scanRules` |
| Flat at close | all positions sold at 15:50 | `runClose` |
| Paper only | there is no broker connection anywhere in the code | — |
| Stop required | an order without stop < entry < target can't pass the gate | gate check 3 |
| Your settings | only allowed values are accepted; learning never touches them | `settings.mjs`, `learn.mjs` |

---

## D. Learning and reviews

### 17. What learning changes by itself, how often, from what

**Every close** (`runLearning`, no setting changes), it recomputes from `journal.json`:
- **Lessons:** win rate and average R per group (judge confidence, time band, source, market view, trend strength, screen score, top agent pairs). Up to 14 lines go into the judge's prompt.
- **Each agent's track record line,** which goes into its own prompt.
- **Vote weights and context weights** (Q21). **These can change every day.**

**Only at the weekly run** (Saturday), at most one change per 7 days, one of:
- `avoidBands`: add a time band (open/late-morning/midday/late) to skip, max 2;
- `minConfidence`: ±1, within 7–9;
- `trendMarginPct`: +0.25 (or −0.25 when relaxing), within 0–1%;
- `screenMin`: +1 (or −1 when relaxing), within 5–8.

**Never changed by learning:** your risk, loss and trade settings; the 20% cap; paper-only; the stop rule; the other gate rules; the agents' prompts (except their track-record line).

**The biweekly review** (`tuning.mjs`) can remove or restore method agents, and replace stocks of the fixed list (Q20).

### 18. How much data before a change, and how luck is ruled out

**Minimum sample:**
- **20** closed trades in a group before it counts at all.
- Most changes also need **10** trades in the comparison group.

**The rules for each change:**
- **Skip a time band:** that band has ≥20 trades and average R < −0.2.
- **Raise confidence:** trades at the current minimum (≥20) have average R < 0, trades above it (≥10) are better by more than 0.2R.
- **Raise the trend margin:** trades within 0.3% + margin of EMA20 (≥20) have average R < 0, clearer trends (≥10) are better by more than 0.2R.
- **Raise the screen minimum:** scores ≤ minimum + 1 (≥20) have average R < 0, higher scores (≥10) are better by more than 0.2R.
- **Lower confidence:** ≥20 BUY ideas blocked at confidence = minimum − 1 rose **> 0.8%** on average by the close.
- **Relax a stricter setting** back toward the default: fewer than 2 trades closed in 14 days.

**Is there a statistical test?** No. No significance test, no confidence interval, no out-of-sample check. Fixed thresholds of 20 samples and a 0.2R difference are the only protection against luck. The safety comes from the trial (Q19) and the bounds.

### 19. Trials, undo, and drift

**Trial:**
- Each change gets a 14-day trial.
- **Baseline:** the average R of trades closed in the 28 days before the change.
- **Judged at the first weekly run ≥14 days later,** if at least **5** trades have closed since the change:
  - average R worse than the baseline by more than **0.1R** → undone automatically;
  - otherwise → kept.
- **Fewer than 5 trades after 42 days** → undone.
- **No retry:** an undone change can't be retried for 28 days.
- **Every change, keep and undo is announced** in Telegram (🧠) and shown in the app. The app's Undo button reverses the newest change.

**What stops drift:**
- hard bounds (7–9, 5–8, 0–1%, max 2 skipped bands);
- at most one change a week, none while one is on trial;
- the "relax if almost no trades" rule;
- your Undo button.

**What does *not* stop drift:**
- Judging a trial on 5 trades is mostly noise.
- "Keep unless worse by 0.1R" leans toward keeping.
- A kept change becomes part of the next baseline.

So the settings can wander within the bounds for reasons that are mostly chance.

### 20. Weekly and biweekly reviews

**Weekly (Saturday 07:11 UTC):**
- Week and all-time stats: trades, win rate, average win/loss in $, net, fees, by agent and by symbol.
- A short written review in Hebrew (1 sonnet call).
- Equity % vs SPY % since the start; a warning while there are fewer than 30 closed trades.
- Results by source (morning list / 🌐 / 🔥), this week and all time.
- The learning run with changes allowed (Q17–19).
- Key-expiry warnings 30 days ahead.

**Biweekly** (every 13 days or more, inside the weekly run):
- **Method agents:** each agent is judged on the trades it voted LONG on, after the last review.
  - Fewer than **5** trades → no verdict.
  - Net $ after fees < 0 → one strike.
  - ≥ 0 → strikes reset.
- **Removal:** after **3** bad reviews in a row, at most one agent per review, and never below **3** active agents.
- **Return:** a removed agent comes back on probation after 2 reviews, and is removed again after one bad review.
- **Fixed-list stocks** are reviewed the same way (4 trades, 3 strikes, replaced from the reserve; SPY protected), but **only in "fixed" mode**. You use "sp500", so this part is off.
- 🌐 results are shown but are outside these rules.

**What reviews can never change:** settings, risk, the gate, the prompts, the schedule.

### 21. How agent calls are graded, and how weights move

**Graded calls:**
- These are journal entries that were **not** traded, had at least one LONG vote, and have a close follow-up.
- The grade is the % move from the price at decision time to the price in the 15:50 close snapshot (`follow.retClose`).
- A "hit" is a rise of more than 0.5%.
- There is also a 60-minute follow-up (`ret60`), but the weights don't use it.

**Weights, recomputed at every close:**
- **With ≥20 closed trades it voted LONG on:** weight = 1 + average R, clamped to 0.5–1.5, rounded to 0.1.
- **Context weights:** the same formula per market view and per time band, where that context has ≥20 trades.
- **Otherwise, with ≥40 graded calls:** weight = 1 + average close move % × 0.25, clamped to 0.75–1.25.
- **Otherwise:** 1.

---

## E. Reliability and cost

### 22. Failures

**Yahoo fails:**
- **Snapshot fails:** each stock is fetched separately (3 requests each), and hot movers are skipped.
- **SPY older than 40 minutes:** the scan does nothing.
- **Exit check fails:** retried at the next run, with no stop lost.
- **Close without data:** positions stay open overnight. They're managed the next day; there's no special overnight handling.
- **Premarket loads fewer than 60% of stocks:** the fixed list is used.
- **Calendar check fails:** the backup holiday list is used.
- **🌐 search fails:** way B is tried, then the day runs without 🌐 stocks.
- **Alerts:** problems are reported in Telegram and the app, at most once every 3 hours per type.

**Claude fails or hits the usage limit:**
- **One agent fails:** counted as no vote.
- **All six fail:** the stock is marked failed.
- **The usage limit:** every later AI call in that run fails at once, and the scan places **no** orders. Exits and the close still work, since they need no AI.
- **Morning pick fails:** the fixed list is used.

**GitHub delayed or overlapping:**
- cron-job.org triggers every 5 minutes, and a slot can still run up to 30 minutes late (90 for the close).
- Runs never overlap (concurrency group `wallet`). If two runs are queued, GitHub cancels the older queued one; the next trigger 5 minutes later covers it.
- The watchdog reports any slot more than 25 minutes overdue.

**A run crashes mid-way:**
- Files are saved only after the mode's work is done: `save(w)`, then the state, then the journal.
- The commit step runs even after a failure (`if: always()`).
  - **Crash before saving:** nothing changes. The wallet stays consistent, but the slot isn't marked done in git, so it can run again within its tolerance.
  - **Crash after saving:** the saved files are committed.
- **Telegram goes out *after* the save but *before* the commit.** So if the commit fails three times in a row, you may have been told about a trade that isn't in `wallet.json` on GitHub. Two runs on 3 December failed at this save step (a save conflict, before the 3 retries were added). No trades were involved. The wallet itself is never half-written.

### 23. Calls per day (estimates from the code)

**Yahoo** (I under-estimated this earlier; this is the correct count):

| Part | Requests |
|---|---|
| Premarket: 503 premarket charts + 20 headlines + 🌐 (≈4–6) + 🌐 headlines (≤5) + full data for today's list (≈17 × 3) | **≈ 580–600** |
| 19 scans: snapshot ≈6 each; daily stats once per stock per day (≈15–25, plus new hot movers); exits 1 per open position; trend ≤4; SPY/QQQ facts 6 whenever the market view is older than 30 minutes; 2 per stock sent to the agents | ≈ 10–25 per scan → **≈ 200–450** |
| Manage + close: snapshots, exits, near-miss bars (≈5–15) | **≈ 15–30** |
| Slot calendar checks (SPY meta, each time a slot is due) | **≈ 20–40** |
| Approvals | 1 each |
| **Total** | **typical ≈ 850–1,100 a day; worst case (snapshot failing all day: 3 per stock per scan) ≈ 1,500–2,000** |

**Claude:**

| Part | Calls |
|---|---|
| Premarket | 1 sonnet (picker), or 1 sonnet brief if the pick fails |
| A scan that reaches the agents | market view 1 sonnet (at most every 30 min) + per stock 6 sonnet, and +1 sonnet bear + 1 opus judge if 2+ votes. Max 2 stocks, so **max 17 per scan** |
| Weekly | 1 sonnet |
| **Day total** | **observed 16 (3 Dec). Worst case 19 × 17 + 1 = 324, much lower in practice because of the screen, the trend filter and the 30-minute memory.** Opus is used only for the judge (0–38 calls a day). |

### 24. Tests

**In the repo** (run before every scan, premarket and weekly run; a failing test stops the run): **141 tests** in 5 files:
- `learn.test.mjs` (68): journal, learning, push, issues, watchdog, 🌐, live value, trade rows, earnings, near misses.
- `system.test.mjs` (26): sectors, premarket, picker, tuning, earnings.json.
- `v3.test.mjs` (25): schedule, calendar, settings, hot movers, sizing, approvals, breakeven, memory, AI limit, scans, trend filter.
- `wallet.test.mjs` (21): gate, fills, exits, stats, screen, pipeline.
- `rules.test.mjs` (1).

**Outside the repo** (in my workspace only, not saved anywhere you can run them):
- **A randomized simulator** that drives the real `agent.mjs` through fake trading days with fake Yahoo, Claude, Telegram and push. It checks invariants after every run: money adds up, 20% cap, no buys outside the window or after the loss limit, every trade has a result, no earnings buys, near misses graded, and more. Many seeds, ~70–275 runs each, 0 problems on the current code.
- Headless browser tests of the app.

**Verified live:**
- Scheduled runs and slots (3 Dec, 16 AI calls).
- Telegram reports.
- Push notifications (test notification received).
- App reading and settings changes.
- Yahoo's earnings fields (checked by hand this morning).

**Never run live (tested only with fakes):**
- any real trade: auto fill, approval, stop, target, breakeven, close sale;
- the daily loss halt;
- the learning trials and changes;
- the biweekly agent removal;
- the 🌐 screener request ("way A");
- the earnings skip;
- near-miss grading;
- the missed-run watchdog;
- the overnight case where the close had no data.

**Not sure:** whether an Approve tap has ever gone through the listener end to end.

---

## F. Honest assessment

### 25. Is it built to work as well as possible, and will it always improve itself in the best way?

**No to both.** It is carefully built as *software*: safe, tested, observable, and hard to break by accident. It is *not* yet a proven *trading method*, and its self-improvement is too weak statistically to be trusted to improve it on its own.

**Weakest points right now:**

1. **No evidence of an edge.**
   - There is no backtest and there are zero live trades.
   - The decisions come from language models reading about 25 summary numbers and 5 headlines. Their "confidence 8" is not calibrated to any real hit rate.
   - The system may simply lose a little per trade after costs. Nothing yet says otherwise.
2. **Too little data for the learning to mean much.**
   - At roughly 0–3 trades a day, a group of 20 trades takes weeks, and a 5-trade trial is close to a coin flip.
   - The spread of R per trade is about ±1R, so 5 trades can't detect a 0.1–0.2R difference.
3. **The simulation is probably optimistic** (details in the last bullet below).
4. **Fragile data source.**
   - Unofficial Yahoo endpoints at ~1,000 requests a day, 503 of them in one burst each morning. Yahoo can change the crumb flow, throttle, or drop a field at any time.
   - The fallbacks keep the wallet safe, but the trading quality would drop.
5. **Self-reinforcement.**
   - The same small data set feeds the lessons in the judge's prompt, the vote weights (which change daily) and the threshold changes. An early lucky streak can raise an agent's weight, which makes its future trades more likely, which keeps its sample growing.
   - All-time averages with no decay mean old behaviour counts as much as recent behaviour.

**Where learning could learn the wrong lesson:**
- **Noise:** six lesson groups × several buckets × agent pairs. Some will look strong at n = 20 purely by chance (multiple comparisons). Nothing corrects for that.
- **Graded calls:** "% move to the close" for ideas that weren't traded is not the R the trade would have made: stop and target are ignored. An agent can look good on close moves and lose as a trader.
- **Regime change:** a band or agent judged on a trending month gets applied to a choppy one. Only the 28-day trial baseline looks at recent data.
- **Survivorship:** a removed agent is judged again only after probation, so a temporarily unlucky agent can be out for weeks.
- **Credit sharing:** every trade has at least 2 voters, so one bad trade counts against each of them.
- **Fixed sizes:** 20, 0.2R and 0.1R are the same whatever the volatility.

**How you would notice it getting worse, and how fast:**
- **What exists:** the equity vs SPY chart; the Trades tab stats (expectancy in R, profit factor, drawdown, by group); the weekly review; the near-miss summary.
- **How fast:** to tell a system making +0.1R per trade from one losing −0.1R, you need on the order of **100 trades** (with ±1R per trade, the uncertainty of the average after n trades is about 1/√n R; at n = 100 that's ±0.1R). At 1–3 trades a day, that's **1–3 months**. A large failure (−0.5R per trade) shows within 2–3 weeks.
- **What doesn't exist yet:** a rolling expectancy with an uncertainty range, and an automatic alert when it's clearly below zero.

**If I could change only 3 things:**

1. **Make the learning statistically honest.**
   - Bigger minimum samples (for example 50 trades for a threshold change).
   - A bootstrap confidence interval: change only when the interval clearly excludes "no difference".
   - Test a proposed change first on saved history ("what-if replay", your saved upgrade 5) instead of a 5-trade live trial.
   - Weight recent trades more (time decay).
   - **Why:** today the self-tuning can't separate skill from luck, and every self-change it makes on noise is a step in a random direction.
2. **Make the paper fills conservative.**
   - Fill at the open of the next 5-minute bar after the decision, not the snapshot price taken before minutes of AI work.
   - Size-dependent slippage (at least 0.1–0.2%, more for 🌐 and 🔥 stocks), slippage on targets too.
   - Log the delay from decision to fill.
   - **Why:** if the method only works with optimistic fills, you want to find that out before real money, not after.
3. **Add a no-AI benchmark and a clear stop signal.**
   - Track, in the same journal, a simple rule-only strategy: the top screen score above trend, with a fixed 0.75 ATR stop and a 2R target. The near-miss grading code already does most of this.
   - Show "AI vs rule" expectancy side by side, with uncertainty ranges.
   - Alert when the last 50 trades' expectancy range is fully below zero.
   - **Why:** it's the only way to learn whether the agents add value over plain arithmetic, and it gives a concrete moment to stop or rethink.

**What may look better on paper than it would with real money:**
- **Fills:**
  - The entry uses the snapshot price taken at the start of the scan, but in reality the order would go in 1–5 minutes later, after the AI calls.
  - The target fills exactly at the target price.
  - The stop fills at the stop (or bar open) minus only 0.05%.
  - Real stop orders on fast moves, and the less liquid 🌐/🔥 stocks, will fill worse.
- **Data delay:** **not sure.** Yahoo's quote marks itself "Delayed Quote" with `exchangeDataDelayedBy` 15 (NASDAQ) or 20 (NYSE). Its regular-session price may be real-time for some exchanges and up to 15–20 minutes late for others. The code only checks that SPY's price is under 40 minutes old.
- **Fixed slippage of 0.05%:** fine for mega-caps, low for $2B 🌐 stocks at the open.
- **Liquidity and partial fills:** not simulated. Every order fills completely.
- **Pattern Day Trader rule:** every trade here is a day trade (flat at the close). In a US margin account under $25,000, the US PDT rule allows only 3 day trades in any 5 business days, and brokers such as Interactive Brokers apply it. With $10,000 real money, the system as designed probably couldn't trade as often as it does on paper. Check this with your broker.
- **Taxes and currency conversion:** not simulated.

## Learning upgrades (Dec 2026)
- **Shadow trades** (`shadow.mjs`): at the close every idea not taken today (passed, blocked, below trend, stopped by the veto) is played out on the day's 5-minute bars with its plan: the judge's BUY levels, else an agent's LONG levels, else a standard plan (stop 0.75 ATR, target 2R). Saved as `shadow` on the journal entry, never as a real result. Lessons show them labeled "simulated". Up to 30 extra bar requests at the close, no AI calls.
- **Exit style**: real trades (`exitSim`) and shadow trades are replayed two ways: as planned, and "stop to the entry once +1R is reached" (from the next bar). With 30+ samples and a difference of 0.1R or more, the weekly learning may switch `be1R` (one change a week, 2-week trial, undone automatically if real results get worse, Undo in the app). New positions carry the setting; `checkExit` moves the stop. Never changes risk, the 20% cap, paper-only or the stop itself.
- **Every agent answer graded**: LONG and NONE, against the stock's real result, shadow result or close (+0.5%). Per agent: LONG right %, NONE missed % (said no, stock won), balanced accuracy. Without 20 trades for that agent, the vote weight comes from balanced accuracy (0.75-1.25, needs 40 graded answers with 5+ of each kind).
- **Market breadth**: from the S&P 500 snapshot (no extra requests): % up today, % up since the open, median change, given to the market agent and shown in the report.
- **Intraday market-wide hot movers**: each scan (while entries are possible) one screener request sorted by today's % change (price > $10, avg volume > 1M, cap > $2B, NYSE/NASDAQ, no ETF/OTC) joins the S&P 500 snapshot for the 🔥 list (max 3). Non-S&P ones are 🔥🌐; their sector is looked up once a day. If the screener fails, S&P 500 only. One Yahoo login per run is shared by the snapshot, the screener and sector lookups.

## 💬 App chat (Dec 2026)
- **How it runs**: the app's Chat tab starts `chat.yml` (workflow_dispatch, owner's token only; own concurrency group, never delays trading). `chat.mjs` gives Claude (sonnet) DATA.md, the settings, the owner's ideas and requests and the last 16 messages; it may ask once for live quotes/headlines (max 5 symbols). The conversation is saved in `chat.json` (last 200 messages). A push notification says when the answer is ready.
- **Nothing changes without Yes**: Claude can only propose one change per answer; code checks it and the app shows it as a card. A second run (`confirm` + card id) applies exactly that card; `cancel` or any new message drops it. Kinds: settings (Auto, risk, loss, trades with the app's own values, and `vetoException`), a stock request (`requests.json` → next morning list, max 3 a day, marked 👤, still passes every rule), a strategy idea (`ideas.json`, max 10 active; the judge sees them and may name the idea a decision follows; the weekly review shows "💡 following your ideas"), a code request (saved for a coding session: "check the requests"), an app change.
- **App changes**: clone wallet-app with the `APP_REPO_TOKEN` secret (token sent as a header, never in a URL or message), Claude (opus) edits index.html with file tools only and no tokens in its environment, `appcheck.mjs` refuses new web addresses, more fetch/eval/sendBeacon/WebSocket/token uses, script errors or big deletions, then a headless browser opens the changed app with the real data files and checks every tab. Only then: new sw.js cache version, commit "Chat: …", push. Settings → ↩️ Undo last app change reverts the newest "Chat:" commit.
- **Never from the chat**: live trading, removing stops, the 20% cap, risk outside the app's values, trading code.

## Scoreboard, what-if replay, market type (Dec 2026)
- **Performance** (`perf.mjs`, measures only): since the start vs SPY, this week vs SPY (5 trading days), max drawdown, best/worst day, days up/down, win/loss streaks. In the weekly report, DATA.md and the app (Trades → 📈 Performance).
- **What-if replay** (`replay.mjs`, answers only): each close saves the day's 5-minute prices of the stocks it graded (`history/bars-DATE.json`, ~40 KB, kept 90 days). The replay takes every judge BUY of the last 30 days: real trades and proposals, plus ideas blocked only by the confidence bar; ideas blocked by any other rule stay out. Results: real R for real trades, shadow R otherwise; other exits/targets are re-played on the saved prices (missing prices are counted, never guessed). Standard table after every close (now, judge 6-9, the other exit style, targets 1.5R/3R, no ⚡ trades) in learning.json → app (Agents → 🔁 What-if), DATA.md and the weekly report. The chat can ask for any combination (`need.replay`, values clamped).
- **Market type**: every decision records `regime` (breadth <40% weak, >60% strong, else mixed; the market view when breadth is unknown). Lessons show real and simulated results by type. The weekly learning may raise the judge's bar on one type (`minConfBy`, only stricter, never below the global bar) after 20+ real/simulated BUYs at the bar lose (average < -0.15R) while higher confidence does better; it comes back down when the blocked ones would have won (> +0.3R over 20+). One change a week, 2-week trial, automatic undo, Undo in the app.
- Stock requests from the chat are used once: the morning run keeps used ids in `watchlist.json` (`takenRequests`), the chat marks them in `requests.json`.
