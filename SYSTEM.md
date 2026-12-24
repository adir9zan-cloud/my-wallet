# The paper wallet: complete system description

Written for a reader who has never seen the code. Every number comes from the code in `adir9zan-cloud/my-wallet` at commit `6c2e6e5` and `adir9zan-cloud/wallet-app` at commit `0b7fa2b` (5 December 2026), unless marked otherwise. **"Not built"** means it doesn't exist. **"Not sure"** means I couldn't confirm it from the code or from live data.

**Status on 5 December 2026:**
- **Money:** simulated only. Started with $10,000; equity now **$9,990.90**.
- **Trades:** 1 so far, on 4 December. **S** (SentinelOne): 41 shares bought at $32.11 automatically, sold at the close at $32.01, **−$9.10** net. Of that, $5.00 was fees.
- **Days:** 2 saved closes. 3 Dec: $10,000, SPY 739.27. 4 Dec: $9,990.90, SPY 728.70. Since the start: −0.09% against SPY −1.43%.
- **Journal:** 10 entries.
- **Learning:** default settings, no change made yet.
- **Settings:** Auto-trade ON, risk **1.5%**, daily loss limit **5%**, position cap **30%**, up to 8 trades a day, short trades **on** (changed 18 Dec; before: 0.75% / 3% / 20% from 7 Dec, 0.5% / 2% before that).

**Review 6 (24 December 2026), bugs found and fixed:**
- Learning looked at "trades at the bar" with confidence 7 although the lowered bar makes it 6 (and "blocked one below" at 6 instead of 5); its suggestions, the weekly "Now:" line, DATA.md and the app now show and use the bar really in force.
- The chat's replay "now" used bar 7 and dollars at 10% risk, and the replay's default starting cash was $10,000; fixed (dollars only for a fixed risk of 2% or less).
- A stock without a quote made 3 extra Yahoo requests each (with 100 stocks a failed snapshot meant ~300 requests and minutes of waiting), though it could not be bought anyway; now skipped at once (held positions, SPY and QQQ still fetched).
- The base rates for the sizing agent counted a stock twice when it had both a judged and an unjudged setup that day, or a shadow and a real trade; now one per stock, day and side.
- The weekly "blocked by" count put "AI limit reached before sizing" under "sizing: no edge"; fixed, and stop distance / too few agents / bad levels have their own names. The 90-minute "since the start" line no longer repeats the week's line.
- App: "Max open positions" showed 3 (it read the shorts limit inside `shorts: {...}`); the rules card said "morning pick of 10", the judge needed 7 and "risk per trade" as if it set the size; all fixed (cache `wallet-v32`).
- Tests: 273 + app tests 11-22. Simulator seeds 207-210: 0 problems.

**Changed later on 24 December 2026 (owner's answers):**
- **Lowered judge bar ON** (paper only): 6 normally, 7 at midday or against the market. A trade that passes only because of it (`lowBar`) is sized at most **10%** until 20 of them have closed; then the weekly report asks for the owner's review, and the 10% stays until he decides.
- **Edge with three outcomes:** the sizing agent now answers P(target first) and P(stop first); the rest is "neither by the close". Edge per $1 risked = P(target) × (reward − costs)/risk + P(neither) × (average raw R of past setups that ended with neither − costs/risk) − P(stop) × (risk + costs)/risk. Costs = fee on both sides + slippage on both sides. The "neither" average and the base rates (shown to the agent) come from the journal's shadow trades and real trades, one per stock, day and side: the judge's ideas once there are 20, else every setup; under 20 "neither" results the average is 0. From 20 closed trades the agent's chances are blended with the real target / stop rates (real weight n ÷ (n + 20)). The calibration table compares the estimated target and stop chances with what happened.
- **Half days:** already handled by the exchange calendar (Yahoo's session times, backup list with 24 Dec): entries until 12:00, management 12:30, close 12:50 (10 minutes before 13:00). Fixed: the 90-minute log and the sizing agent's prompt now use 12:50 on half days (they assumed 15:50).
- **Deposit in reports:** `startCashOf(w)` = startingCash minus deposits the wallet has not received yet; the close, weekly, DATA.md and the app use it, so the $90,000 is never a loss before it arrives nor a profit after. A wallet file without a `deposits` list gets the deposit once; a brand-new wallet starts with 100,000 and gets none.
- **What-if table:** "Target 0.75R" and "Target 1R" rows added.
- **Tests:** 272 in 10 files (`plan24.test.mjs` 30). App cache `wallet-v31`.

**Changed on 24 December 2026: the owner's plan for the current wallet**
- **Balance:** a **$90,000 deposit** (`RULES.deposits`, applied once by `applyDeposits` at the first run that saves the wallet): cash +$90,000, every saved equity row moves up by $90,000 (the original value is kept as `before`), so "since the start" stays continuous. `startingCash` is now 100,000. History, journal and learning are kept; learning compares trades in % and R, never in dollars.
- **Stocks:** **100 a day**, chosen by code only (no AI pick): the liquid S&P 500 stocks with the best pre-market score (gap + pre-market volume), so the list changes daily. 🌐, 👤 and 🔥 stocks are added as before. Premarket fetches and caches each stock's daily stats (one request each) so the first scan is fast. Every scan screens all of them; up to **6** trend checks (was 4), and the best **3** with a clear trend go to the agents (`screenTop` 3, was 2). Telegram lists only stocks within 1 point of the screen.
- **Position size (`sizing.mjs`):** after the judge approves and the gate accepts, the **sizing agent** (sonnet, one call) estimates the chance the trade reaches its target before its stop, from the votes, the bear case, the news, volatility, open positions and past results. From 20 closed trades the estimate is blended with the real win rate (real weight n ÷ (n + 20): half at 20). Code: reward/risk after fees and slippage (cost per share = 2 × $0.01 + 0.05% of the entry, added to the risk, taken from the reward), edge = p × R − (1 − p). Edge ≤ 0 → **no trade** (journal: BLOCKED "sizing: no edge"); up to 0.2 → 10–20%; 0.2–0.5 → 20–35%; above 0.5 → 35–50% of the account (straight line inside each band). Never above 50% or the free cash; **never above 30% until 20 closed trades**. If the agent fails, the smallest size (10%). The estimate is reused with the 30-minute verdict memory.
- **Risk 10%, daily loss 50%, no daily trade limit** (new options 10 / 50 / 0 = no limit, in the app and the chat). The 10% risk is a ceiling that should never bind: a 50% position with a 4% stop risks 2%. Fee unchanged (per share).
- **Judge bar:** the owner asked to lower it by 1 (6, or 7 at midday / against the market). A replay of the 30 trades the old bar blocked showed the 6 extra trades would have lost slightly (−0.33R after fees: 2 won, 4 lost; none reached its target the same day). So the switch `RULES.confidenceRelief` is built but **off** until the owner confirms. Trades that pass only because of it are marked `lowBar` and reported separately every week.
- **Logs:** every trade keeps its estimate (`prob`: AI chance, blended chance, R after fees, edge, size) and its R after fees (`rNet`). The weekly report adds: R after fees, the lowered-bar trades apart, average size, a calibration table ("said 60-70%: N trades, won X%"), and how many approved ideas each rule blocked.
- **90-minute rule, logged only** (`timerule.mjs`, `RULES.timeRule.live = false`): at the close each trade is replayed on its 5-minute bars. At exactly 90 minutes: stop or target already hit → not used; under halfway to the target → would have been closed at that price; halfway or more → kept with the stop at the entry (target unchanged). It also records what the price did in the next 60 minutes (end, best, worst, which of target/stop it touched). Close and weekly reports compare the rule with what really happened and say whether 90 minutes looks too short or too long (from 10 time exits).
- **Close fix (found by the simulator):** if SPY's price fails at the 15:50 close, the prices are fetched once more, and positions with their own fresh price are closed anyway (before, a failed SPY download meant "no trading data" and positions stayed open overnight). A position with no price at all stays open with a Telegram alert.
- **Tests:** 264 in 10 files (new: `plan24.test.mjs`, 22 tests). Simulator: 4 seeds (201-204, normal, busy, tight stops, 8% failing requests), 0 problems. App cache `wallet-v30`.
- **Not changed:** the entry rules (reward ≥ 2× risk, agents, bear, judge), max 6 open, 1 per sector, 3 shorts, stops on every order, paper only. With 30–50% positions, cash allows only 2–3 positions at once, so "max 6 open" will rarely be reached.

**Changed on 18 December 2026: short selling (owner's spec)**
- **Side everywhere:** every position, waiting order, proposal, log row, journal entry, near miss and shadow trade has `side: "long"` or `"short"`; old records without one are long. In the log, `type: "buy"` opens a trade and `"sell"` closes it (for a short: sell short, then cover).
- **Who decides the side:** the trend filter, before any AI. Above both EMA20 and VWAP (plus the learned margin) → long candidate; below both (minus the margin) → short candidate; in between → `NO_TREND` (the journal's old name `BELOW_TREND` is still read).
- **Which stocks can be shorted:** S&P 500 stocks plus SPY and QQQ only, never 🌐 or 🔥🌐. No new short under the short-sale restriction (Rule 201: down ≥10% from yesterday's close today, or fell ≥10% yesterday). At most **3** shorts open or waiting (`RULES.shorts = { maxOpen: 3, ssrPct: 10 }`). Settings switch `shorts` (default on; off = no new shorts).
- **Market view by side:** longs blocked on `AGAINST_LONG` (⚡ exception: beating SPY by ≥3%, judge needs 8); shorts blocked on `SUPPORTS_LONG` (⚡ exception: lagging SPY by ≥3%, judge needs 8); `NEUTRAL` allows both.
- **Agents:** the facts carry `side: "SHORT"`; each method agent has a mirrored short instruction (`SHORT_METHODS` in agents.mjs) and answers `SHORT`/`NONE` with stop > entry > target; only answers for the stock's side are votes; the bear argues the case against either side; the judge answers `BUY`/`SHORT`/`PASS` (the other side's answer counts as PASS). The morning picker picks for both directions. 🔥 hot movers: S&P stocks' move from the open counts by its size (fallers too); non-S&P movers only when rising.
- **Simulation of a short:** fill at snapshot × (1 − 0.05%); cancelled if more than 0.5% below the planned entry or at/above the stop. Cash: qty × fill + fee held back as collateral (so cash never goes negative and the account value, qty × entry, is the same as for a long). Value while open: qty × (2 × entry − price). Exits on 5-minute bars: stop first (bar high ≥ stop → cover at max(stop, bar open) × 1.0005), then target (bar low ≤ target → cover at min(target, bar open)); a bar touching both = stop. be1R and the 15:30 breakeven are mirrored. Covered at the 15:50 close at snapshot × 1.0005. P&L = (entry − exit) × qty − both fees; R = (entry − exit) ÷ (initStop − entry).
- **Gate for a short:** the same 15 checks (levels mirrored: stop > entry > target, reward/risk = (entry − target) ÷ (stop − entry) ≥ 2, stop 0.25–3 ATR), plus: shorts switched on, shortable, no short-sale restriction, fewer than 3 shorts.
- **Auto-trade:** shorts follow it exactly like longs (ON: placed automatically, 🔻 AUTO short placed; OFF: a 🔻 SHORT proposal in Telegram, "sell short X shares", stop above the entry).
- **Learning:** SHORT calls are graded by "% fell"; each agent has a separate track record and weight per side (`weights[agent] = { long, short }`, 0.5–1.5; context weights for longs only); lessons are split by side with a "Longs vs shorts" line; shadow trades and near misses are mirrored (standard short plan: stop 0.75 ATR above, target 2R below); the what-if table has "Longs only" and "Shorts only" rows. The 30-trade start counts real closed trades of both sides. The biweekly review judges each agent's long and short side separately and may remove one side only ("momentum: short side removed").
- **Bigger trades:** risk options now 0.25/0.5/0.75/1/**1.5**%, daily loss 1/2/3/**5**%, `maxPositionPct` **30**. At 1.5% risk the 30% cap usually decides the size (NET at $338.80 → 8 shares; S at $32.11 → 93), so the real risk is about 1.0–1.1%.
- **Tests:** 238 in 9 files (new: `short.test.mjs`, 31 tests). App cache `wallet-v28`. A one-time Telegram message announces the switch-on.
- **daily.yml:** the app's Shorts switch needs a new `shorts` input in `.github/workflows/daily.yml` (prepared, placed by the owner). Until then the chat can switch shorts on or off.

**Changed on 7 December 2026 (owner's rules):**
- **Learning is applied only after 30 real closed trades** (shadow trades don't count). Until then everything is still computed and shown as "suggested, not applied (X of 30 trades)", but: no setting changes, every vote weight is 1, no lessons in the judge's prompt, no track records in the agents' prompts, and the biweekly review doesn't remove or restore agents. At 30 it starts by itself (Telegram message), with all the existing rules. Code: `LEARN.startAfterTrades`, `learningOn()`, `L.startedAt`, `L.suggested`, `reviewTuning(..., { apply })`.
- **Risk 0.75%, daily loss 3%:** fees of $5 per round trip were 10% of a $50 risk; now about 7% of $75. The daily limit still allows about 4 full losses.
- **The weekly report shows results in R** as well as dollars (price move ÷ risk, before fees).
- Tests: 207 in 8 files (new: `gate30.test.mjs`, 10 tests). App cache `wallet-v27`.
- **Chat:** 3 questions answered live.

---

## A. Architecture

### 1. Parts of the system

| Part | Where | What it does |
|---|---|---|
| **my-wallet** (public repo) | `github.com/adir9zan-cloud/my-wallet` | All trading code (Node.js 22, no npm dependencies) and every data file. GitHub Actions runs the code; each run saves its results back to the repo. |
| **daily.yml** ("wallet") | `.github/workflows/daily.yml` | Two jobs. `pick` (3-minute limit) runs `slot.mjs` to decide what to do. `run` (25-minute limit, concurrency group `wallet`, so never two at once) installs the Claude CLI when needed, runs **all tests** (a failing test stops the run), runs `agent.mjs`, then saves (3 tries). If a step fails, it sends a Telegram message and an app notification. |
| **listener.yml** ("listener") | `.github/workflows/listener.yml` + `listener.mjs` | A long job (up to 5 h 45 min, restarted every hour by cron `4 12-20 * * 1-5` UTC). From 08:50 to 16:25 NY on weekdays it polls Telegram for Approve/Reject taps and `/auto_off`, and starts short `approve` runs. Every 5 minutes it also acts as a watchdog that reports missed runs. |
| **chat.yml** ("chat") | `.github/workflows/chat.yml` + `chat.mjs` | The app chat. One run per message, per Yes/No on a card, or per "undo app change". Concurrency group `chat`, so it never delays trading. 15-minute limit. |
| **cron-job.org** | external (not in the repo) | The main clock. From the setup done earlier (I can't verify it from the code), it calls GitHub's `workflow_dispatch` with `mode=auto` every 5 minutes, 15:00–22:55 Israel time on weekdays. Its GitHub token expires **2027-01-02**. GitHub's own cron is a slower backup. |
| **Telegram bot** (@adir_wallet_bot) | Telegram | Every report and alert, and trade proposals with Approve/Reject buttons. Only the chat with `TELEGRAM_CHAT_ID` is accepted. |
| **wallet-app** (public repo + GitHub Pages) | `adir9zan-cloud/wallet-app`, at `adir9zan-cloud.github.io/wallet-app` | iPhone web app: one `index.html`, plus `sw.js` (offline cache `wallet-v26`), manifest and icons. It reads the data files from GitHub. With your GitHub token saved on the phone it can also start runs (settings, Run now, Undo, notifications, chat). **Tabs:** Wallet, Trades, Agents, Chat, Runs, Settings. |
| **Yahoo Finance** (unofficial, no key) | `query1.finance.yahoo.com` | All market data. `v8/chart`: bars (daily, 5-minute, premarket). `v7/quote`: batch prices and earnings dates (needs a cookie plus a "crumb"; one login per run is shared). `v1/search`: 5 headlines per stock. `v1/screener`: market-wide movers. `v10/quoteSummary`: sector of non-S&P stocks. |
| **Claude** | `claude -p` CLI on the GitHub runner, with `CLAUDE_CODE_OAUTH_TOKEN` (your subscription) | Every AI call. Trading calls get no tools, run in an empty folder and must answer in JSON. Models: `sonnet` and `opus`. The only call with tools is the app-change editor in the chat: file Read/Edit only, no shell, no web. |
| **Web Push** (Apple) | `push.mjs` | Notifications to the phone, built without a library (aes128gcm encryption plus a VAPID ES256 signature). |

**Code files (my-wallet):**
- **Runs:** `agent.mjs` (entry point, all trading modes); `day.mjs` (scan, manage, close, approvals); `slot.mjs`, `schedule.mjs` (what to run when).
- **Trading logic:** `wallet.mjs` (gate, fills, exits, sizing); `agents.mjs` (prompts and the AI pipeline); `rules.mjs` (all fixed numbers).
- **Stocks and data:** `data.mjs` (Yahoo and indicators); `universe.mjs` (S&P 500, morning shortlist, 🔥 hot movers, market breadth); `global.mjs` (🌐 market-wide movers, intraday screener, sector lookup); `earnings.mjs`; `update-universe.mjs` (refreshes `sp500.json`, run by hand).
- **Learning and measurement:** `journal.mjs`, `learn.mjs`, `tuning.mjs`, `nearmiss.mjs`, `shadow.mjs` (shadow trades), `replay.mjs` (what-if), `perf.mjs` (performance numbers).
- **Your input:** `owner.mjs` (your ideas and stock requests); `settings.mjs`; `chat.mjs` (the chat), `appcheck.mjs` (safety check for app changes).
- **Plumbing:** `state.mjs`, `ai.mjs` (AI call counter and limit detection), `telegram.mjs`, `push.mjs`, `issues.mjs` (problem alerts), `watchdog.mjs`, `snapshot.mjs` (writes DATA.md).

### 2. What starts a run, and how it decides what to do

| Trigger | Becomes |
|---|---|
| cron-job.org, every 5 min (`mode=auto`) | `slot.mjs` finds the New York slot due now |
| GitHub cron `2,12,22,32,42,47,52 13-20 * * 1-5` (UTC) | the same (backup) |
| GitHub cron `11 7 * * 6` (Saturday 07:11 UTC) | `weekly` |
| App "▶ Run now" | the chosen mode (`scan`, `manage`, `premarket`, `close`, `weekly`), slot `manual` |
| App settings, Undo, notifications | `mode=settings`, with inputs `auto`/`risk`/`loss`/`trades`/`undo`/`push` |
| The listener (a Telegram tap or `/auto_off`) | `mode=approve`, with `id="<batch>:ap|SYM~t|tapSec,…"` |
| App chat | `chat.yml`, with `action` = `message` / `confirm` / `cancel` / `undo_app`, plus `text` or `card` |

**Slots (New York time, `schedule.mjs`):**
- `premarket` 09:00.
- **19 scans:**
  - "open": 09:40, 09:50, 10:00, 10:10, 10:20, 10:30, 10:40, 10:50, 11:00;
  - "late-morning": 11:20, 11:40, 12:00;
  - "midday" (stricter): 12:30, 13:00, 13:30, 14:00, 14:30;
  - "late": 14:45, 15:00.
- `manage` 15:30, `close` 15:50.
- **Half days** (13:00 close): scans only until 12:00, manage 12:30, close 12:50.

**How `slot.mjs` picks:**
- It takes the latest slot that has already started.
- It skips if that slot is already in `state.slotsDone`, or if the run is more than 30 minutes late (90 for the close).
- It asks Yahoo (SPY chart meta) whether the market is open and whether it's a half day. If Yahoo fails, it uses the holiday and half-day lists in `schedule.mjs`, which run to the end of 2028.
- `agent.mjs` marks the slot done first, so a second run for the same slot exits with "already done".

### 3. Data files

All are in the public my-wallet repo.

| File | Contents | Written by | Read by |
|---|---|---|---|
| `wallet.json` | `cash`; `positions` (per symbol: qty, entry, stop, initStop, target, buyFee, checkedTs, openTs, last, lastTs, src, jid, agents, sector, hi, lo, votes, against, wide, be1R); `pending` (waiting orders); `proposals` (awaiting approval); `log` (every buy and sell; a sell carries entry, initStop, R, heldMin, exit, src); `equityLog` (one row per close: date, equity, SPY); `near` (near misses) | scan, manage, close, approve runs | every run, the app, DATA.md |
| `state.json` | one NY day: `date`, `slotsDone`, `aiCalls`, `aiLimitHits`, `market` (latest view, its time and breadth), `memory` (verdicts per stock, 30 min, with votes), `dayStartEquity`, `halted`, `mark`, `alerts` (when each problem type was last reported), `telegramError` (last Telegram error text) | every run except settings; reset when the NY date changes | runs, the app, the watchdog |
| `settings.json` | `auto`, `risk` (0.25/0.5/0.75/1), `loss` (1/2/3), `trades` (3/5/8/10), `vetoException` (default true), `updated`, `why` | settings runs; the daily-loss halt (sets auto off); `/auto_off`; the chat after your Yes | every run, the app, the chat |
| `watchlist.json` | today's `symbols` (10 S&P + up to 5 🌐 + up to 3 requested), `reasons`, `global`, `requested`, `takenRequests` (ids of used stock requests, last 200), `sectors`, `source` | premarket run | scans, the app, the chat |
| `journal.json` | every decision: symbol, action (`BELOW_TREND` / `MARKET_VETO` / `PASS` / `BLOCKED` / `PROPOSED` / `TRADE`), every agent's answer (vote, confidence, reason, evidence), judge verdict, gate text, features (screen score, rvol, gap, move, EMA/VWAP distance, ATR, market view, breadth, `regime`, time band, source, `against`, `wide`, `idea`). Also: `outcome` (R, MFE/MAE) for trades, `exitSim` (both exit styles) for trades, `shadow` (simulated result) for ideas not taken, `follow` (move after 60 min and at the close). Keeps the newest 5,000 trades and 1,500 skipped ideas; older entries go to `history/journal-YYYY-MM.jsonl`. | scan, manage, close, approve runs | learning, replay, DATA.md, the app (Agent decisions) |
| `history/runs-YYYY-MM.jsonl` | every run: time, mode, slot, full report (up to 12,000 characters) | every run | DATA.md, me on "check the data" |
| `history/bars-YYYY-MM-DD.json` | the day's 5-minute prices of the graded stocks, `[t, o, h, l, c]`, about 40 KB a day, kept 90 days | close | what-if replay |
| `learning.json` | `params` (minConfidence, screenMin, trendMarginPct, avoidBands, be1R, minConfBy); `weights`, `ctxWeights`, `combos`, `votes`, `calls` (every answer graded), `records`, `lessons`, `exits`, `shadows`, `whatIf` (the table), `trial`, `history` (last 30), `lastChange` | close (lessons, weights, what-if), weekly (may change one param), undo | every scan, the app, the chat |
| `tuning.json` | method agents' status (active/probation/removed) and strikes; the fixed list and its reserve; `lastReview`; last 20 reviews | weekly run (biweekly review) | every run, the app |
| `daily-cache.json` | per stock, the daily numbers that don't change during the day (prevClose/High/Low, SMA50, SMA200, ATR14, 52-week high/low, 20-day volume, 31 closes) and `sectors` of non-S&P hot movers | scans | scans |
| `chat.json` | the chat: last 200 messages, and the open card (`pending`) | chat runs | the app, the chat |
| `ideas.json` | your strategy ideas: id, text, date, active (max 10 active) | chat runs, after your Yes | scans (the judge), the chat |
| `requests.json` | `watch`: stock requests (status waiting/added). `code`: code change requests for a coding session | chat runs, after your Yes | premarket (stock requests), the chat |
| `earnings.json` | optional backup earnings dates; **not present** | you, by hand | gate, only when Yahoo has no date |
| `expiries.json` | expiry dates: cron-job.org token 2027-01-02, Claude token about 2027-12-01, holiday list 2028-12-01 | you | close (warns 14 days ahead), weekly (30 days ahead) |
| `sp500.json` | 503 stocks: symbol, name, GICS sector (11 sectors) | `update-universe.mjs`, by hand | premarket, scans |
| `push-key.json` / `push-subscription.json` | public VAPID key / up to 5 phone push addresses | setup / settings run | the app / every run that notifies |
| `DATA.md` | everything in one readable file, rewritten after every run | every run | you, me, the chat |
| `SYSTEM.md` | this file | by hand | anyone |
| `rules.mjs` | all fixed numbers (code, not data) | by hand | everything |

### 4. Secrets, and what the public can see

**GitHub secrets** (never in the repo, never printed):
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`;
- `CLAUDE_CODE_OAUTH_TOKEN`;
- `VAPID_PRIVATE_KEY`;
- `APP_REPO_TOKEN`: only for chat app changes; **not sure** whether you've added it yet.
- The listener also uses the automatic `GITHUB_TOKEN`.

**Kept away from the AI:**
- `askClaude` removes `TELEGRAM_BOT_TOKEN` and `ANTHROPIC_API_KEY` from the model's environment.
- The app-change editor also gets no `APP_REPO_TOKEN`, `GITHUB_TOKEN`, `VAPID_PRIVATE_KEY` or your message text.
- The `APP_REPO_TOKEN` is sent to git as a header, never in a URL. Error messages are cleaned of it before being saved.

**Elsewhere:**
- cron-job.org holds a GitHub token that can start workflows.
- Your phone holds your GitHub token, in the app's local storage only.

**What anyone can see in the public repo:**
- all code;
- all data: wallet, trades, journal, learning, chat conversation, your ideas and requests, DATA.md, run reports, settings;
- the push public key and your phone's push address (useless without the private key).

**What nobody can do** without your token or a secret: change settings, start runs, chat, or send notifications. These all go through `workflow_dispatch`, which needs a token with Actions write access.

---

## B. A trading day, step by step

### 5. Premarket (09:00 NY): how the stocks are picked

1. **Data:**
   - For all 503 S&P 500 stocks, one Yahoo request each: 5-minute bars for 1 month, including extended hours (6 in parallel, 100 ms apart, up to 2 retries).
   - From these, per stock: premarket price, previous close, gap %, premarket volume, and 20-day average daily volume (regular hours).
   - **If fewer than 60% load,** the fixed list in `tuning.json` is used instead: SPY, AAPL, NVDA, JPM, MSFT, QQQ, AMZN, XOM, AMD, TSLA.
2. **Liquidity filter:** average volume ≥ 1,500,000 shares and price ≥ $10.
3. **Premarket score (0–10, code only):**
   - Gap: |gap| ≥3% → 5, ≥2% → 4, ≥1% → 3, ≥0.5% → 1.
   - Premarket volume ÷ 20-day average: ≥10% → 5, ≥5% → 4, ≥3% → 3, ≥1.5% → 2, ≥0.5% → 1.
   - The top **20** (ties broken by premarket volume) form the shortlist.
4. **Headlines:** 5 per shortlisted stock.
5. **AI call:** one **sonnet** call, the "morning picker". It gets the shortlist with symbol, name, sector, price, gap %, premarket volume as % of average, and headlines.
   - **Its instructions:** pick **10** for long day trades, only from the shortlist, max **3 per sector**, skip a stock reporting earnings today or tomorrow if the headlines say so, and write a short Hebrew brief.
   - **Checked by code:** shortlist only, no duplicates, sector cap 3. If fewer than 10 are picked, the code fills the rest from its own ranking.
6. **🌐 market-wide movers (up to 5 extra):**
   - **Way A:** Yahoo's screener, sorted by today's premarket change. It worked live on 4 Dec and found DOCU, S, CGAU, VSXY and CGON.
   - **Each stock re-checked in code:** stock (no ETF); NASDAQ or NYSE (NMS/NGM/NCM/NYQ); premarket gap +3% to +15%; premarket price no older than 3 hours; price ≥ $10; average volume ≥ 1M; market cap ≥ $2B; listed ≥ 300 days; no earnings report before the next open.
   - Yesterday's 🌐 stocks stay if they still qualify; the biggest gaps fill the rest.
   - **If way A fails or finds nothing,** way B checks the 500 most liquid US stocks (2 screener pages) with the same rules.
   - Each pick gets a reason line (gap, earnings status, first headline) and a **sector** (1 Yahoo request each, mapped to S&P sector names).
7. **👤 your stock requests from the chat:** up to **3** a day join the list (marked 👤). Their sector comes from `sp500.json`, or 1 Yahoo request. Used requests are recorded in `watchlist.json`, so they're never added twice. A second morning run on the same day keeps them.
8. **Then:**
   - writes `watchlist.json`;
   - sets `dayStartEquity` (cash plus open positions at cost);
   - sends the morning report.
9. **Known waste (not fixed):** it then loads full data (3 requests each) for every stock on the list, which on the S&P path is used only to list failures. That's about 50 Yahoo requests a day.

### 6. A scan, step by step (`runScan` in day.mjs)

| Step | Input | Output / threshold | A stock stops here if… |
|---|---|---|---|
| 1. Snapshot | batch `v7/quote` for the 503 S&P stocks + SPY, QQQ + today's list (about 6 requests, one shared login) | price, open, previous close, volume, average volume, quote time, earnings dates | it has no quote. If the whole snapshot fails, each needed stock is fetched separately (3 requests each) and hot movers are skipped. |
| 1a. Market-wide movers | 1 screener request sorted by today's % change (price > $10, avg volume > 1M, cap > $2B, NYSE/NASDAQ, stocks only), only when a buy is possible this scan | adds non-S&P movers to the pool for 🔥 | the request fails → S&P only, and the report says so |
| 1b. Hot movers 🔥 | snapshot + those movers | top **3** not on today's list, price ≥ $10, avg volume ≥ 1.5M, score > 0. Score = rvol (≥3: 4, ≥2: 3, ≥1.5: 2, ≥1.2: 1) + move from open (≥3%: 4, ≥2%: 3, ≥1%: 2, ≥0.5%: 1) + |gap| (≥3%: 2, ≥1.5%: 1). Non-S&P ones are 🔥🌐 and get a sector (1 request, cached for the day). | — |
| 1c. Light data | snapshot + `daily-cache.json` | price, gap, move, rvol (volume ÷ (average × share of the session passed)), SMA50/200, ATR | its daily data fails (a stock with under a year of history is "skipped", not counted as a Yahoo failure) |
| 1d. Freshness | SPY quote time | within 40 minutes of now | (whole scan) nothing is done |
| 2. Housekeeping | — | fill waiting orders; check exits on 5-minute bars; expire old proposals; save live prices; check the daily loss limit | — |
| 3. May it open anything? | time, state, learned params, counts | entries only 09:30–15:00 (12:00 on half days); not halted; not in a learned "avoid" time band; buys today + proposals < your trade limit | (whole scan) |
| 3b. Earnings | Yahoo dates | a report before the next open, or unclear | 📅 skipped (Q10, check 9) |
| 4. Screen | light data | score 0–10 (Q7), need **≥5** (learned 5–8; midday at least 7) | score below the threshold. A score exactly 1 below is saved as a near miss. |
| 4b. Trend filter | 5-minute bars, 1 month (1 request per stock) | price above **both** EMA20 (5-minute closes) and today's VWAP, by the learned margin (0–1%, default 0). Up to **4** screened stocks checked, best score first, until **2** pass (`screenTop`). | below either line, or not among the first 4 checked. Recorded as `BELOW_TREND`. |
| 5a. Market agent | full facts for SPY and QQQ + **breadth** (% of S&P stocks up today, % up since the open, median change, % up/down more than 2%; computed from the snapshot, no extra requests) | **sonnet**; `SUPPORTS_LONG` / `NEUTRAL` / `AGAINST_LONG`. Reused for 30 minutes. | see 5b |
| 5b. Market veto + exception | the stance | `AGAINST_LONG` stops new buys this scan, **except** a stock beating SPY by **≥3%** since the open (and above trend). That one still goes to the agents, needs judge confidence **8**, and is tagged ⚡ "against the market". Your switch: `vetoException` in settings (from the chat). | not strong enough → recorded as `MARKET_VETO`, once per stock per day |
| 5c. Market type | breadth / stance | `regime` = weak (<40% of stocks up), strong (>60%), mixed. If the learning set a higher bar for today's type (`minConfBy`), the judge needs that today. | — |
| 5d. Memory | `state.memory` | a verdict on the same stock from the last 30 minutes is reused if the price moved less than 0.5 ATR (no AI calls) | — |
| 5e. Method agents | full facts (Q8) | 6 × **sonnet**, in parallel. A vote counts if it says LONG with confidence ≥6 and has numeric entry, stop and target. Each writes a one-sentence reason in Hebrew. | weighted support < **2** → PASS |
| 5f. Bear | facts + the first vote's entry | **sonnet**, max 100 words: the strongest reason it fails | — (never decides alone) |
| 5g. Judge | facts, market view, all LONG votes, the bear's text, up to 14 lesson lines, your active ideas | **opus**: BUY/PASS, confidence 0–10, entry, stop, target, number of independent pieces of evidence, reason, and which of your ideas it followed (if any) | PASS |
| 6. Gate | judge's answer + stock + wallet | 15 checks (Q10) | any check fails → BLOCKED |
| 7. Order | — | Auto ON: filled in the same scan. Auto OFF: a proposal to Telegram. | price ran >0.5% past the entry or fell to the stop; not enough cash |

**Other details:**
- **All-or-nothing on the usage limit:** if the Claude usage limit is hit anywhere in step 5, the scan places **no** orders.
- **Unreadable AI answer:** reported as "AI answer unreadable" (an AI alert), not as a Yahoo failure.
- **Recording:** every decision goes to the journal with all its votes. Near misses are saved (information only).

### 7. The screen score (`screen()` in data.mjs)

Score 0–10, code only:
- **Relative volume:** ≥2 → 3, ≥1.5 → 2, ≥1.2 → 1.
- **|Gap|:** ≥2% → 3, ≥1% → 2, ≥0.5% → 1.
- **Near a level:** the smallest of |price − prevHigh|, |price − prevLow| and |price − SMA50|, divided by ATR. ≤0.3 → 2, ≤0.6 → 1.
- **Move since the open vs ATR %:** |movePct| ÷ atrPct ≥0.5 → 2, ≥0.3 → 1.

Gap and move use absolute values, so a falling stock scores as high as a rising one. Only the trend filter and the agents keep the system long-only.

**Thresholds:**
- default ≥**5**, and the learning may set 5–8;
- midday scans (12:30–14:30) need at least 7.

### 8. The 6 method agents

**What every agent gets:** the same "facts":
- symbol, date, time, price, open, prevClose, prevHigh, prevLow, gapPct, movePct, relVol, sma50, sma200, atr;
- 5 headlines;
- profile: atrPct, avgVolume20, high52, low52, aboveSma200Pct, corrSpy30;
- barsSinceOpen, orHigh / orLow / orBreak (first 30 minutes), vsSpyPct, ema20, vwap, sector, nextEarnings;
- **for an ⚡ stock:** a note that the market is against longs and the bar is 8.

**Model:** all six use **sonnet**.

**Each prompt contains:**
- its own instruction;
- its track record once it has one (computed by code, Q21);
- the answer format: JSON with action LONG/NONE, confidence, evidence, entry, stop, target, invalidation, and `why` (one Hebrew sentence);
- "NONE is the right answer most of the time. Never invent prices."

| Agent | Told to look for |
|---|---|
| momentum | uptrend in Minervini/O'Neil style: above the 50- and 200-day averages, strength since the open, continuation; ignore news unless it breaks the trend |
| levels | breakout above prevHigh / prevLow / SMA50 / open after a tight range, or a retest that held; stop just beyond the level |
| news | catalysts in the headlines and nextEarnings, only if the price hasn't already moved a lot; otherwise NONE |
| strength | beats SPY today (vsSpyPct), with movePct and aboveSma200Pct, in an uptrend; NONE if vsSpyPct is null or near zero |
| breakout | opening-range breakout: orBreak "above" and barsSinceOpen ≥8; stop at or just under orHigh; NONE otherwise |
| volume | high relVol with price moving the same way; volume without movement is a warning; NONE if relVol is null |

**How votes are combined:**
- `support` = the sum of the weights of the agents that voted LONG with confidence ≥6.
- The bear and the judge are called only if support ≥ **2** (`minAgree`).
- **Weights:** default 1, range 0.5–1.5 (Q21). In context, the weight is the average of the agent's weight for today's market view and time band, where those exist.
- **Examples:** two agents at weight 1 → 2.0, passes. Two at 0.9 → 1.8, fails. One at 1.5 plus one at 0.5 → 2.0, passes.
- Agents removed by the biweekly review aren't asked.

### 9. The bear and the judge

**Bear (sonnet):**
- Gets the facts and the first vote's entry, but not the other agents' reasons.
- Gives the strongest honest reason the trade fails today, in at most 100 words.

**Judge (opus):**
- **Inputs:** the facts; the market view and its reason; every LONG vote as full JSON; the bear's text; up to 14 "what has worked" lesson lines (once there's enough data); **your active ideas** (up to 10, each with an id).
- **Told:** count votes that rest on the same fact as one piece of evidence; weigh your ideas like evidence, never above the facts or the rules.
- **Returns:** BUY/PASS, confidence, entry, stop, target, `independent`, a Hebrew reason, and `idea` (the id of your idea it followed, or null). An id that isn't one of your active ideas is ignored.

**Confidence needed** (checked at the gate):

| Situation | Judge confidence needed |
|---|---|
| default | **7** (the learning may set 7–9) |
| midday scans | at least **8** |
| ⚡ against-the-market stocks | at least **8** |
| a market type the learning made stricter (`minConfBy`) | that bar, on that type of day only |

Also, `independent` must be ≥ **2**.

### 10. The gate checks (`tryOrder` in wallet.mjs)

There are **15**: the earnings check has a Yahoo part and a backup part.

| # | Check | Value |
|---|---|---|
| 1 | Judge said BUY | otherwise PASS |
| 2 | Confidence | ≥ minConfidence (Q9 table) |
| 3 | Valid levels | entry, stop, target all numbers, stop < entry < target |
| 4 | Reward/risk | (target − entry) ÷ (entry − stop) ≥ **2** |
| 5 | Independent evidence | ≥ **2** |
| 6 | Entry near the price | within **0.5%** of the current price |
| 7 | Stop distance | 0.25 to 3 × daily ATR14 |
| 8 | Not already held or waiting | same symbol |
| 9 | Earnings (Yahoo) | no report later today, tonight, or before the next open. A date-only report on today is allowed only if Yahoo shows it as already made. |
| 10 | Earnings (backup) | only when Yahoo has no date: `RULES.earnings` / `earnings.json` blocks the report day and the day before |
| 11 | Correlated groups | at most one of each: [SPY, QQQ], [NVDA, AMD], [AAPL, MSFT, AMZN] |
| 12 | Sector | at most **1** open or waiting position per sector (ETF and "unknown" are exempt) |
| 13 | Max open | positions + waiting orders + proposals < **6** |
| 14 | Trades per day | buys today + waiting orders + proposals < your setting (3/5/8/10; now 8) |
| 15 | Realized loss today | blocked if today's realized P&L ≤ −($10,000 × your loss %) ÷ 100 |
| short | Shorts only (since 18 Dec) | levels mirrored (checks 3, 4, 7); shorts switched on; shortable (S&P 500, SPY, QQQ); no Rule 201 restriction; fewer than 3 shorts open or waiting |

**At fill time, two more checks:** the price is no more than 0.5% above the planned entry and above the stop, and there's enough cash.

**Fixed since the last version:** 🌐 and 🔥🌐 stocks now get their sector mapped to S&P names, so check 12 works for them. S still had "unknown" on 4 Dec, because that morning list was made before the fix.

### 11. Orders, fills, fees, and stops between scans

**From decision to position:**
- The gate creates a waiting order.
- **Auto ON:** filled in the same scan at the **snapshot price + 0.05% slippage**.
- **Auto OFF:** becomes a proposal (Q13). Its share count is calculated at the fill price, including slippage.
- **Cancelled at fill time** if the fill price is >0.5% above the planned entry or at/below the stop.
- **Size:** recomputed at the fill price (Q14).

**Fees:** $0.01 per share, minimum $2.50, never more than 2% of the trade value, on both the buy and the sell. A typical trade pays $5 round trip; on S that was more than its price loss.

**Exits:**
- Every scan, manage and close downloads today's 5-minute bars for each open position (1 request each) and walks every bar since the last one checked.
- **Stop first:** a bar low ≤ stop sells at min(stop, bar open) − 0.05%. A gap below the stop sells at the open.
- **Then the target:** a bar high ≥ target sells at max(target, bar open), with no slippage.
- **A bar touching both** counts as the stop.
- **If the learned exit style `be1R` is on** (it's off now): once a bar reaches +1R, the stop moves to the entry from the next bar. The position remembers the style it was opened with.
- Bars with any missing price are skipped, so a broken bar can't look like a stop hit.

**Can a stop be missed between two scans?** No, not in the simulation. Bars are replayed afterwards, so a stop touched at 10:13 is recorded at the stop price even though the check runs at 10:20; it's just recorded late. This flatters the simulation (Q25): a real stop order can fill worse.

### 12. Manage (15:30) and close (15:50)

**Manage (15:30):**
- Cancels old proposals and all waiting orders, checks exits.
- **Breakeven:** any position up ≥1R gets its stop moved to the entry. This happens only at 15:30, unless `be1R` is on.
- Saves live prices and checks the daily loss limit. No new positions.

**Close (15:50):**
1. Cancels open proposals (and removes their buttons).
2. One snapshot for positions, SPY and today's journal stocks.
3. **No fresh SPY data** (older than 3 hours): "No trading data today (holiday?)". Nothing is done and **positions stay open**.
4. Checks exits, then **sells every position** at the snapshot price − 0.05%.
5. Records each trade's result in R. Records equity and SPY.
6. Updates the 60-minute and close follow-ups of skipped ideas.
7. **Near misses:** graded on 5-minute bars (1 request per stock, at most 20).
8. **Shadow trades:** every idea not taken today is played out with its plan (Q17). Today's real trades are replayed with both exit styles. Bars are shared with the near misses; at most 30 more requests.
9. **Saves today's prices** (`history/bars-DATE.json`) for replays.
10. **Learning:** recomputes lessons, weights and the 🔁 what-if table. No setting changes.
11. **Daily summary:** trades, net, equity vs start, SPY, AI calls, journal and learning line, near misses, shadow trades, key-expiry warnings.

### 13. Approvals (Auto-trade OFF)

1. **The gate passes:** the order becomes a proposal. Its 10 minutes start when it's sent.
2. **Telegram:** a 🟡 message with entry, stop, target, shares, risk in $, reward/risk, reason, a For/Against line (for example "For (4/6): momentum, strength, breakout, volume · Against: levels, news"), a ⚡ or 🔥🌐 line if relevant, and **Approve** / **Reject** buttons. A push notification too. In the app, "Show the votes" shows every agent's reason, the bear and the judge.
3. **The listener** (08:50–16:25 NY):
   - long-polls Telegram, accepts taps only from your chat, and refuses taps on messages older than 20 minutes;
   - records the tap time and answers "Approving… checking the price".
4. It batches decisions and dispatches one `approve` run when no wallet run is queued. The first tap per proposal counts. If GitHub cancels that run, or its status is unknown after 2 minutes, it re-sends.
5. **The approve run:**
   - loads your settings (fixed on 4 Dec: before that, approvals were sized at the default 0.5% risk);
   - gets the latest 1-minute price (1 request);
   - **cancels if:** the tap came more than 10 minutes after sending, trading is halted, there's no price, or the price moved more than **0.5%** from the entry;
   - otherwise fills like any order.
6. **Reject** is remembered for 30 minutes. **Unanswered** proposals expire after 10 + 5 minutes. Any left are cancelled at the close.
7. `/auto_off` in the chat turns Auto-trade off.

**Never run live:** Auto-trade has been ON, so no Approve tap has gone through yet (0 approve runs in the logs).

---

## C. Risk

### 14. Position sizing (`sizeFor`)

> **Since 24 December 2026 the size comes from the sizing agent and the edge bands (see the top of this file). The text below describes the old 30% cap.**

**The formula:**
- `account` = cash + open positions at their buy price.
- `shares` = min( floor(account × risk% ÷ |price − stop|), floor(account × 30% ÷ price) ), then reduced until shares × price + fee ≤ cash. The same for shorts (the cash is held back as collateral). The cap was 20% until 18 Dec; the examples below are from before.

**Real example (S, 4 Dec):**
- account $10,000, risk 0.5% (the setting then) = $50, fill $32.11, stop $30.90 (risk $1.21 a share);
- the risk rule allows floor(50 ÷ 1.21) = 41 shares; the 20% cap allows floor(2,000 ÷ 32.11) = 62;
- so **41 shares** ($1,316.51), with $49.61 at risk. At today's 0.75% ($75) the same trade would be 61 shares (the 20% cap allows 62).

**Made-up example with a tight stop:**
- fill $100.05, stop $98.50 (risk $1.55): the risk rule allows 32, the 20% cap allows 19;
- so **19 shares**, with only $29.45 at risk.

With tight stops the 20% cap decides, so the real risk is below your setting.

### 15. Daily loss limit

**How it's calculated:**
- `(dayStartEquity − equity now) ÷ dayStartEquity`, where equity now = cash + open positions at the current price.
- That's **realized + open**, after fees. `dayStartEquity` is set at premarket.

**When it's checked:** every scan and at manage, after exits. Not at the close.

**When it's hit:**
- `state.halted = true` for the rest of the day: no entries, approvals cancelled.
- **Auto-trade is switched OFF in `settings.json`** and stays off until you turn it on.
- A 🛑 message and a push notification go out.
- Open positions **aren't** sold early. They keep their stops and are sold at 15:50.

**Separately:** gate check 15 blocks new orders once **realized** losses alone reach the limit, measured against $10,000.

**Never run live.**

### 16. Other limits, and where each is enforced

| Limit | Value | Where |
|---|---|---|
| Max open | 6 (positions + waiting + proposals) | gate 13 |
| Sector | 1 per sector | gate 12 |
| Correlated groups | 1 per group | gate 11 |
| Position cap | 30% of the account (20% until 18 Dec) | `sizeFor` |
| Shorts | max 3 open or waiting; S&P 500 + SPY/QQQ only; Rule 201 (10%); switch in settings | gate (`tryOrder`), scan |
| Trades per day | 3/5/8/10 (your setting) | scan step 3, gate 14 |
| Risk per trade | 0.25/0.5/0.75/1% (your setting) | `sizeFor` |
| Daily loss | 1/2/3% (your setting) | `dailyLoss()` in scans and manage; gate 15 |
| Entry window | 09:30–15:00 NY (12:00 on half days) | `scanRules` |
| Flat at close | everything sold at 15:50 | `runClose` |
| Paper only | there's no broker connection anywhere in the code | — |
| Stop required | an order without stop < entry < target can't pass | gate 3 |
| Your settings | only the listed values are accepted; learning never touches them; the chat can change them only with your Yes, and only to those values | `settings.mjs`, `chat.mjs` |

---

## D. Learning and reviews

### 17. What learning changes by itself, how often, from what

**Before 30 real closed trades (now):** everything in this section is computed and shown, but **nothing is applied**: `weightFor` returns 1, `lessonsForJudge` returns nothing, agents get no track record, the weekly run only stores what it *would* change in `L.suggested`, and the biweekly review only lists suggestions. At the 30th real trade, `runLearning` sets `L.startedAt` and sends "🧠 Learning started"; from then on the rules below apply.

**Every close** (`runLearning`, no setting changes), from `journal.json`:
- **Lessons:** win rate and average R per group: judge confidence, time band, source, market view, market type (real and simulated), trend strength, screen score, top agent pairs, shadow trades by confidence/decision/source, the exit comparison, how often real trades reached +1R. Up to 14 lines go into the judge's prompt.
- **Each agent's track record line,** in its own prompt.
- **Vote weights and context weights** (Q21). **These can change every day.**
- **The what-if table** (Q20). It changes nothing.

**Shadow trades** (`shadow.mjs`):
- **Which ideas:** every idea not taken today (PASS, BLOCKED, BELOW_TREND, MARKET_VETO, unapproved proposals) is played out on the day's 5-minute bars.
- **The plan:**
  - the judge's levels if it said BUY;
  - otherwise an agent's LONG levels;
  - otherwise a standard plan: stop 0.75 ATR below the price, target 2R.
- **The fill:** like a real order, at the price when it was judged; "would not have filled" if that price was already more than 0.5% above the plan.
- **The result:** stop first, target, or the last price; saved as `shadow`, never as a real result.
- **Counting:** one idea per stock per day; a real trade replaces it.

**Only at the weekly run** (Saturday), at most **one** change per 7 days, and none while one is on trial. In this order, the first that qualifies:
1. **`avoidBands`:** skip a time band (open / late-morning / midday / late), max 2.
2. **`minConfidence`:** +1 (max 9).
3. **`trendMarginPct`:** +0.25 (max 1%).
4. **`screenMin`:** +1 (max 8).
5. **`minConfidence`:** −1 (min 7), when blocked ideas would have won.
6. **`minConfBy`:** a stricter judge bar on one market type (weak/mixed/strong), never below the global bar, max 9; or back down.
7. **`be1R`:** switch the exit style.
8. **Relax:** step a stricter setting back toward the default when almost nothing traded.

**Never changed by learning:** your risk, loss, trade and Auto settings; the position cap (30%); paper-only; the stop rule; the other gate rules; the market veto and its exception; the agents' instructions (except their track-record line); your ideas.

**The biweekly review** (`tuning.mjs`) can remove or restore method agents (Q20).

### 18. How much data before a change, and how luck is ruled out

| Change | Needs |
|---|---|
| Skip a time band | that band has ≥20 closed trades and average R < −0.2 |
| Raise confidence | trades at the bar (≥20) average R < 0, and trades above it (≥10) are better by more than 0.2R |
| Raise trend margin | trades within 0.3% + margin of EMA20 (≥20) average R < 0, and clearer trends (≥10) are better by more than 0.2R |
| Raise the screen | scores ≤ minimum + 1 (≥20) average R < 0, and higher scores (≥10) are better by more than 0.2R |
| Lower confidence | ≥20 BUY ideas blocked at bar − 1 rose more than 0.8% on average by the close |
| Market-type bar up | on that type: ≥20 judge BUYs at the bar (real + simulated, one per stock per day) average < −0.15R, and ≥8 above the bar are better by more than 0.2R |
| Market-type bar down | ≥20 blocked BUYs one below the bar would have averaged > +0.3R |
| Exit style | ≥30 trades (real + simulated) replayed both ways, and one style better by ≥0.1R average |
| Relax | fewer than 2 trades closed in 14 days (while there were ideas) |

**Is there a statistical test?** **No.** There's no significance test, no confidence interval, no correction for testing many groups, and no recency weighting. Fixed minimum samples (20 or 30) and fixed differences (0.1–0.2R) are the only protection against luck.

**New since the last version:** **shadow trades** give many more examples, and the **what-if table** shows the effect of a setting on the same days before anyone changes it. But the automatic rules don't use the what-if table, and simulated results carry their own bias (Q25).

### 19. Trials, undo, and drift

**Trial:**
- Every change gets a 14-day trial.
- **Baseline:** the average R of real trades closed in the 28 days before the change.
- **Judged at the first weekly run ≥14 days later,** if ≥ **5** real trades have closed since:
  - worse than the baseline by more than **0.1R** → undone automatically;
  - otherwise → kept.
- **Fewer than 5 trades after 42 days** → undone.
- An undone change can't be retried for 28 days.
- Every change, keep and undo is announced in Telegram (🧠) and shown in the app. The app's Undo reverses the newest change.

**What limits drift:**
- hard bounds (confidence 7–9, screen 5–8, trend 0–1%, max 2 skipped bands; market-type bars only stricter, max 9; exit style on/off);
- one change a week, none during a trial;
- the relax rule;
- your Undo.

**What doesn't:**
- Judging a trial on 5 trades is mostly noise.
- "Keep unless worse by 0.1R" leans toward keeping.
- A kept change becomes part of the next baseline.
- There are now **8 kinds** of change, so the chance that one qualifies by luck is higher than when there were 4.

### 20. Weekly and biweekly reviews

**Weekly (Saturday 07:11 UTC). Ran live on 5 Dec.**
- **Week and all-time stats:** trades, win rate, average win/loss, net, fees, by agent and by symbol.
- **📈 Performance:** since the start vs SPY, this week vs SPY, max drawdown, best/worst day, days up/down, streaks.
- **🔁 What-if** table, from the last close; empty until Monday's close.
- **A Hebrew review** (1 sonnet call). On 5 Dec it said, among other things, that the $5 fees were bigger than the trade's price loss, and that the trade was tagged ⚡ and passed "barely".
- **Results by source:** morning / 🌐 / 🔥, plus ⚡ against the market and 💡 following your ideas.
- **The learning run, with one change allowed** (Q17–19).
- Key-expiry warnings 30 days ahead (on 5 Dec: the cron-job.org token expires in 28 days).

**Biweekly** (every ≥13 days, inside the weekly run). Before 30 real trades it only *suggests*: no strikes, no removal, no return.
- **Method agents:** each is judged on the real trades it voted LONG on since the last review.
  - Fewer than **5** → no verdict. Net $ after fees < 0 → one strike. ≥ 0 → strikes reset.
  - **Removal:** after **3** bad reviews in a row, max one agent per review, never below **3** active.
  - **Return:** a removed agent returns on probation after 2 reviews, and is removed again after one bad review.
- **Fixed-list stocks** are reviewed the same way, but **only in "fixed" mode**. You use "sp500", so this part is off.

**What reviews can never change:** your settings, risk, the gate, the prompts, the schedule.

### 21. How agent calls are graded, and how weights move

**Graded answers (`calls`), every answer, LONG and NONE:**
- **"The stock won"** means: its real result if traded (R > 0); otherwise its shadow result (R > 0); otherwise it rose more than 0.5% from the decision price to the close.
- **Per agent:**
  - LONG right % (said LONG, it won);
  - NONE missed % (said NONE, it won anyway);
  - balanced accuracy = average of LONG right % and (100 − NONE missed %).

**Older measure (`votes`):** LONG calls that weren't traded: average % move to the close. The 60-minute follow-up is saved but not used.

**Weights, recomputed at every close** (used only after learning starts at 30 real trades; until then every weight is 1):
- **≥20 real trades it voted LONG on:** 1 + average R, clamped to 0.5–1.5. Context weights: the same per market view and per time band, with ≥20 trades each.
- **Otherwise, ≥40 graded answers with ≥5 LONG and ≥5 NONE:** 1 + (balanced accuracy − 50) ÷ 100, clamped to 0.75–1.25.
- **Otherwise, ≥40 graded LONG calls:** 1 + average close move % × 0.25, clamped to 0.75–1.25.
- **Otherwise:** 1.

---

## E. Reliability and cost

### 22. Failures

**Yahoo fails:**
- **Snapshot fails:** each stock is fetched separately, and hot movers are skipped.
- **SPY older than 40 minutes:** the scan does nothing.
- **Any request:** gives up after 20 seconds, so a hung request can't stall a run.
- **Exit check fails:** retried at the next run; no stop lost.
- **Close without data:** positions stay open overnight. There's no special overnight handling.
- **Premarket under 60% loaded:** the fixed list is used. **Calendar check fails:** the backup holiday list.
- **🌐 way A fails:** way B, then no 🌐. **Market-wide hot list fails:** S&P only, said in the report.
- **A young stock** (under a year of history): "skipped", not counted as a Yahoo failure.
- **Alerts:** problems go to Telegram and the app, at most once every 3 hours per type.

**Claude fails or hits the usage limit:**
- **One agent fails:** no vote. **All six fail:** the stock is marked failed.
- **An unreadable answer:** the stock is skipped. Two or more in a run → an "AI answers unreadable" alert.
- **The usage limit:** every later AI call in that run fails at once, and the scan places **no** orders. Exits and the close still work, since they need no AI.
- **Morning pick fails:** the fixed list is used.
- **The chat:** a failure becomes a "⚠️ Something went wrong" message in the chat. It always answers.

**Telegram fails:**
- Network errors, timeouts, "too many requests" and server errors are retried up to 3 times. A refusal (wrong chat or token) isn't retried.
- The last error text is saved in `state.json`.
- The 4 Dec 10:30 alert happened before retries existed; its cause is unknown.

**GitHub delayed or overlapping:**
- cron-job.org fires every 5 minutes; a slot can run up to 30 minutes late (90 for the close).
- Wallet runs never overlap. If two are queued, GitHub cancels the older one, and the next trigger covers it.
- The watchdog reports any slot more than 25 minutes overdue.

**A run crashes mid-way:**
- Files are saved only after the mode's work is done (wallet, then state, then journal). The save step runs even after a failure.
  - **Crash before saving:** nothing changes, and the slot can run again.
  - **Crash after saving:** the files are committed.
- **Telegram goes out after the save but before the commit.** If the commit fails 3 times, you may have been told about a trade that isn't in `wallet.json` on GitHub.
- The wallet itself is never half-written.

**Can the wallet end up wrong?** Not half-written, and never with money appearing or disappearing; the simulator checks that after every run. The real risks are smaller:
- the overnight case above;
- a position recorded late;
- a Telegram message about a trade whose commit failed.

### 23. Calls per day (estimates from the code)

**Yahoo:**

| Part | Requests |
|---|---|
| Premarket: 503 premarket charts + 20 headlines + 🌐 (≈4–6) + 🌐 headlines (≤5) + 🌐/👤 sectors (≤8) + full data for the list (≈17 × 3) | **≈ 590–610** |
| 19 scans: snapshot ≈6; market-wide screener 1 (only when a buy is possible); daily stats once per stock per day; exits 1 per position; trend ≤4; SPY/QQQ facts 6 when the market view is older than 30 min; 2 per stock sent to the agents; sectors for new 🔥🌐 (cached) | ≈ 10–26 per scan → **≈ 200–480** |
| Manage + close: snapshots, exits, near misses (≤20) + shadow trades (≤30 more) | **≈ 20–60** |
| Slot calendar checks | **≈ 20–40** |
| Approvals; chat questions that ask for live prices (≤5 per question) | 1 each; 0–7 per question |
| **Total** | **typical ≈ 850–1,200 a day; worst case (snapshot failing all day) ≈ 1,500–2,000** |

**Claude:**

| Part | Calls |
|---|---|
| Premarket | 1 sonnet |
| A scan that reaches the agents | market view 1 sonnet (at most every 30 min) + 6 sonnet per stock, +1 sonnet bear and +1 **opus** judge if 2+ votes. Max 2 stocks, so **max 17 per scan**. |
| Weekly | 1 sonnet |
| Chat | 1–2 sonnet per question (a second when it asks for live data or a replay); an app change: 1 opus editing session |
| **Day total** | **observed: 16 (3 Dec), 41 (4 Dec)**. Worst case 19 × 17 + 1 = 324 for trading, much lower in practice because of the screen, trend filter, veto and 30-minute memory. Opus is only the judge (0–38 a day) and app changes. |

### 24. Tests

**In the repo:** **197 tests** in 7 files. They run before every scan, premarket and weekly run (a failing test stops the run) and in every install script:
- `learn.test.mjs` (98): journal, learning, push, issues, watchdog, 🌐, trades, earnings, near misses, votes, veto exception, shadow trades, exit style, agent grading, breadth, hot movers, chat hooks, market type in scans, replay at the close.
- `system.test.mjs` (26): sectors, premarket, picker, tuning, earnings.json.
- `v3.test.mjs` (25): schedule, calendar, settings, hot movers, sizing, approvals, breakeven, memory, AI limit, scans, trend filter.
- `wallet.test.mjs` (21): gate, fills, exits, stats, screen, pipeline.
- `chat.test.mjs` (14): every card kind, Yes/No, stale cards, refused values, unknown stocks, app-change safety check, ideas, stock requests.
- `upgrades2.test.mjs` (12): performance, replay, saved prices, chat replays, market type, one idea per stock per day.
- `rules.test.mjs` (1).

**Outside the repo** (in my workspace only; you can't run these):
- **A randomized simulator** that drives the real `agent.mjs` through fake trading days with fake Yahoo, Claude, Telegram and push. It checks after every run: money adds up, the 20% cap, no buys outside the window or after the loss limit, every trade has a result, no earnings buys, near misses graded, and more. Many seeds, about 46–48 runs per 2-day seed; 0 problems on the current code.
- **Headless browser tests of the app (9 files):** every tab with real and sample data, the chat flow with a fake GitHub, Performance, What-if.
- **An end-to-end test of chat app changes** against a local copy of the wallet-app repo: a good change was published, a crashing change and a token-stealing change were refused, and undo worked.

**Verified live:**
- scheduled runs and slots;
- the morning pick and 🌐 way A (4 Dec);
- an **automatic buy and the close sale** (S, 4 Dec);
- the earnings rule allowing "just reported" stocks;
- the ⚡ veto exception (S passed it; SNDK and VEEV were sent to the agents and rejected);
- every agent's vote and reason saved;
- the weekly review (5 Dec) with performance numbers;
- Telegram; push notifications;
- the app reading data and changing settings;
- **chat questions** (3 answered from real data).

**Never run live (tested only with fakes):**
- an Approve tap; a stop or target hit; breakeven; the daily loss halt;
- learning changes and trials; agent removal;
- 🌐 way B; the intraday market-wide screener and breadth (first scan Monday);
- shadow trades and the what-if table (first close Monday);
- chat confirm cards; chat app changes and undo (need `APP_REPO_TOKEN`);
- stock requests in the morning list;
- the missed-run watchdog;
- the overnight no-data close.

---

## F. Honest assessment

### 25. Is it built to work as well as possible, and will it always improve itself in the best way?

**No to both.** It's carefully built as *software*: safe, tested, observable, and hard to break by accident. It is **not** a proven *trading method*, and its self-improvement is statistically too weak to be trusted to improve it on its own. After this week it's also much more complex than the evidence behind it.

**Weakest points right now:**

1. **No evidence of an edge.**
   - There's 1 trade and no backtest.
   - Decisions come from language models reading about 25 summary numbers and 5 headlines. "Confidence 8" isn't calibrated to any real hit rate.
   - It may lose a little per trade after costs. Nothing says otherwise yet.
2. **Fees and small positions.**
   - $5 round trip on a typical $1,300–2,000 position is 0.25–0.4%. A trade needs that much just to break even.
   - The 4 Dec trade lost more to fees than to price. Day trading with this account size is a steep handicap.
3. **Far too little data for the learning, and many knobs.**
   - At 0–3 trades a day, 20 trades takes weeks, and a 5-trade trial is close to a coin flip.
   - There are now 8 kinds of automatic change, daily-changing vote weights, and dozens of lesson groups. With so many comparisons, some will look meaningful by chance.
4. **The simulation is probably optimistic** (last bullet below). The shadow trades inherit the same optimism.
5. **Complexity and a fragile data source.**
   - About 7,000 lines, 30 files, 3 workflows. Many features are verified only with fakes.
   - Everything depends on unofficial Yahoo endpoints (~1,000 requests a day, 503 in one burst each morning) that can change at any time.

**Where learning could learn the wrong lesson:**
- **Noise and multiple comparisons:** see above. Nothing corrects for it.
- **Simulated results treated as real evidence:** shadow trades assume instant fills at the decision price, with no AI delay, and stop-first bar logic. They decide market-type bars and the exit style. If they're optimistic, the learning tunes toward fiction.
- **Shared credit:** every trade has at least 2 voters, so one trade counts for or against all of them. On 4 Dec all four voters got the same −$9.10.
- **Regime change:** a band, agent or market-type bar learned in one month is applied in a different one. Only the 28-day trial baseline looks at recent data, and nothing decays.
- **Self-reinforcement:** an early lucky streak raises an agent's weight, which makes its trades more likely, which grows its sample.
- **Your ideas:** the judge sees them. If an idea fits a short lucky run, the "💡 following your ideas" line can make it look proven on a handful of trades.

**How you'd notice it getting worse, and how fast:**
- **What exists now:**
  - **📈 Performance:** vs SPY, drawdown, streaks.
  - **Trades stats:** expectancy in R, profit factor, by group.
  - **🔁 What-if** table; ⚡/💡/source lines in the weekly report; near-miss and shadow-trade summaries.
- **How fast:**
  - Telling +0.1R per trade from −0.1R needs on the order of **100 trades**: with ±1R per trade, the average's uncertainty is about 1 ÷ √n R, so ±0.1R at n = 100. At 1–3 trades a day, that's **1–3 months**.
  - A big failure (−0.5R per trade) shows within 2–3 weeks.
- **Still not built:** a rolling expectancy with an uncertainty range, and an automatic alert when it's clearly below zero.

**If I could change only 3 things:**

1. **Make the learning statistically honest.**
   - Bigger minimum samples (50 real trades for a threshold change).
   - A bootstrap confidence interval: change only when it clearly excludes "no difference".
   - Gate every automatic change through the what-if replay; the tool exists but isn't used for this yet.
   - Weight recent trades more.
   - Freeze the daily weights until there are real trades behind them.
   - **Why:** every change made on noise is a step in a random direction, and there are now 8 of them.
2. **Make the paper fills conservative, for trades and shadow trades alike.**
   - Fill at the open of the next 5-minute bar after the decision.
   - Size-dependent slippage (at least 0.1–0.2%, more for 🌐/🔥), and slippage on targets too.
   - Log the decision-to-fill delay.
   - **Why:** if it only works with optimistic fills, find that out on paper, not with money.
3. **Add a no-AI benchmark and a clear stop signal.**
   - Shadow trades already play out a standard plan for every idea, and the near-miss code grades a rule-only plan. Show "AI-approved trades vs a plain rule" side by side with uncertainty ranges.
   - Alert when the last 50 trades' expectancy range is fully below zero.
   - **Why:** it's the only way to learn whether the agents add anything over plain arithmetic, and it gives a concrete moment to stop or rethink.

**Paper results that may not hold with real money:**
- **Fills:**
  - The entry uses the snapshot price from the start of the scan, but a real order would go in 1–5 minutes later, after the AI calls.
  - Targets fill exactly at the target.
  - Stops fill at the stop (or bar open) minus only 0.05%.
  - Real stops on fast moves, and the less liquid 🌐/🔥 stocks, fill worse.
- **Data delay: not sure.** Yahoo marks quotes "Delayed Quote" with `exchangeDataDelayedBy` 15 (NASDAQ) or 20 (NYSE). The price may be real-time for some exchanges and 15–20 minutes late for others. The code only checks that SPY's quote is under 40 minutes old.
- **Slippage of 0.05%:** fine for mega-caps, low for $2B stocks at the open.
- **Liquidity and partial fills:** not simulated. Every order fills completely.
- **Pattern Day Trader rule:** every trade is a day trade. In a US margin account under $25,000, the PDT rule allows only 3 day trades in any 5 business days, and brokers such as Interactive Brokers apply it. With $10,000 of real money, this design probably couldn't trade as often as it does on paper. Check with your broker.
- **Taxes and currency conversion:** not simulated.
- **Short selling (since 18 Dec):** borrow fees, shares that can't be borrowed ("hard to borrow" lists), forced buy-ins, and the margin a real broker requires for shorts (in the US typically 150% of the short value under Reg T, and a margin account, which also brings the PDT rule above) are **not simulated**. The paper version holds back only 100% of the value as collateral. Rule 201 is simulated only as "no new short", not as the real "only on an uptick" order rule. A short squeeze can gap far through the stop; the simulation fills a gap at the bar's open, which may still be better than reality.
- **Bigger positions (since 18 Dec):** at 1.5% risk with a 30% cap, about 3 positions use most of the cash, so later good ideas are cancelled for "not enough cash". A daily loss limit of 5% allows about 3–5 full losses in one day.
