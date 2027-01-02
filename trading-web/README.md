# Profit Magnet

Profit Magnet, the trading assistant of Shadow OS as a website: **Next.js (React +
TypeScript)** with **Supabase** (Postgres) as its database, ready to host on
**Vercel**, and **accounts**: everyone signs in with a username and a
password, and each account has its own settings, paper account, trades, log
and bot. There is no sign-up; the admin creates the accounts. (Without
Supabase it keeps one JSON document: a file on your computer, or Vercel Blob
as before.)

- **Accounts.** The sign-in page asks for a username and a password. The
  admin makes every account on the admin dashboard
  (`/trading/admin/dashboard`, `ADMIN_PASSWORD`): *Create account*, *Set
  password*, *Delete* (the account and all its data; the username is typed
  again to confirm), the time of each account's last sign-in, and each
  account's trade history. The first account, **fahad**, is made from the
  site's old password (`APP_PASSWORD`) and has all the data the site kept
  before accounts. Passwords are kept as salted scrypt hashes; the browser
  keeps a session cookie signed by the server (30 days), and the sidebar
  shows who is signed in, with *Sign out*. The scheduler runs the bot for
  every account in turn, each on its own data; only the economic calendar
  and the timer's last call are shared.
- **Supabase.** The project *shadow-trading* (us-east-1; the site's
  functions run in Washington, iad1, next to it: `"regions"` in
  `vercel.json`) holds the tables of `supabase/schemas/bot.sql`: `app_users`, `kv`
  (settings, the paper account, the bot's state), `activity`, `equity`,
  `reviews`, `desk`, `locks` (one bot run at a time per account, across
  server instances) and `app_meta`. Row level security is on with no
  policies: only the server, with the project's secret key, reads or writes;
  the public key reads nothing. Every change is saved at once. The first
  time the site reaches Supabase it imports what it kept in Vercel Blob once
  (all of it to the account fahad; the admin dashboard says how much), then
  writes only to Supabase.

- **The strategy:** SBT Models 1–5, 7A, 7B, 8A, 8B, 9 and 10. Every model
  that forms is traded by its own rules alone. A shared structure validation
  can be switched on (*Settings → Shared structure validation*, off by
  default); while it is on, a structure is traded only after:
  1. the momentum shift (the first break against the trend, not traded);
  2. the break of structure;
  3. the impulse-correction (1 + 1, 2 + 2 or the inside bar);
  4. HH/HL.

  It is off because it held back models the market made: on NAS100 15m from
  6 November to 8 December 2026 it let 3 trades through where the models
  alone made 56.

  **The entry:** never on the test candle. The bot waits for the test
  candle to close and checks it: it reached the zone and closed inside it
  (not through it), after Level 3 was confirmed, without a new high (a sell:
  low) first, the first test of the zone (Models 1 to 5), and for Models 7
  and 8 after the inducement. Only then does the trade open, at the next
  candle's open. A candle that closes through the zone invalidates the
  setup. (*Settings → Enter on the first touch of the zone*, off by default;
  on: the trade opens the moment the price touches the zone's near edge.
  Settings saved before this change were switched to the close rule once.)
  Models 9 and 10 keep their own rule, a close back in the area.

  **The order of the models** (*Settings → The order of the models*, on by
  default): one trade at a time on each structure, the models read **in
  line: 1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9 and 10**. The first whose entry
  comes trades the structure (two on the same candle: the one earlier in
  line). While it trades, the others are held back (they follow the market
  without trading). When its **stop is hit**, they carry on **at once**: the
  next one in line whose setup is still valid is armed again and can take
  its own entry ("SBT Model 3 was stopped out, so the structure carries on
  as SBT Model 4 at once"), so a structure can go 3 → 4 → 10 until one of
  them reaches its target. When it **reaches its target** (or is not taken),
  the held models are closed and the bot waits for a new structure. A held
  model whose zone is tested while another trades is closed (the first test
  only). The bot closes a stopped position before it reads the new entries,
  so the next model's entry is taken at once. Off: every model follows its
  own rules side by side.

  **The hand-over:** when a setup of Models 2, 3, 4 or 5 is invalidated, its
  structure carries on as SBT Model 1 (the Level 2 zone) automatically, if
  Model 1's own rules still allow it. (Held back behind them, Model 1
  follows the market; it is armed when the model ahead of it is
  invalidated, or takes the retest at once when that candle closes in the
  Level 2 zone.) Models 7A, 7B and 10 are never handed on: invalidated, the
  model is closed and waits for the market to make a new structure. The
  activity log says which.

  **On the chart and the SBT panel:** only a setup in play (waiting for its
  retest, triggered or entered), or a trade that just ended until the next
  structure breaks. An invalidated, skipped or expired setup leaves the
  chart at once; the panel then says what the newest structure gave (a WAIT
  with its reason, or the models invalidated on it). The strategy looks for
  a new structure at every closed candle.

  **An open trade is shown on every timeframe.** Each browser trades its
  own strategy timeframe, so a trade on the chart's market can come from
  another one (a 15m trade on a 5m chart). The chart then draws that trade's
  setup (its zone, levels and target, kept with the position), every open
  position has its Entry, SL and TP lines, the SBT panel shows the trade
  first (model, why it was taken, entry, stop, target, P&L, the timeframe
  that made it) and the watchlist marks the market "in the trade".

  **Why this setup.** Under the Strategy chart, the setup it draws is
  explained step by step (lib/explain.ts): Level 1, Level 2, the BOS and
  Level 3 with their prices and times (the marks 1, 2, BOS and 3), the shared
  validation, the model's own rules (its zone, the gap, the demand candle, the
  inducement, the previous PD array or the mitigation sweep), the conditions
  of Models 1 to 5, the retest, the entry, where the stop sits and why, the
  target, and where the setup stands now. Each step is marked met, waiting,
  failed or a note, and follows the settings (touch entry, fixed stop and
  target, the required PD array).

  `lib/sbt/` is a line-for-line port of the desktop engine
  (`applications/trading/core/sbt.cpp`). `parity/` runs both engines on the
  same candles and compares every event, setup and number.
- **Every market in the watchlist is scanned:** the bot runs the strategy on
  every market of the watchlist (on the strategy timeframe, *Settings →
  Strategy timeframe*), not only the one on the chart. An entry on any of them
  is traded without its chart being open, and the watchlist shows what the
  bot found on each market.
- **Each browser has its own chart:** the market and the timeframe picked on
  one laptop or browser profile are kept in that browser's cookie
  (`st_chart`), never in the database, so the other devices with the site
  open keep theirs.
- **Each account can have its own bot timeframes** (*Settings → Bot
  timeframes*: 3m, 5m, 15m, any of them). The scheduler then runs every one of
  them on every market of the account's watchlist, whatever browser is open,
  each timeframe with its own history and state, on the account's one paper
  account, with **one trade per chart**: when two timeframes have a setup on
  the same market, the one that executes first is taken and the other is left
  (*Not traded: one trade per chart*, with the trade that was first), also when
  it is the other way, and it is not taken later. In the same minute the
  shorter timeframe is first. Once that trade has closed, the next setup of
  either timeframe is taken again. (Trades of two timeframes that were open on
  one market before this rule go on, each on its own.) The Live
  page stacks a Strategy chart for each timeframe, the first on top and the
  next below it, each showing only its own timeframe's setup and trades. The
  chart and the strategy timeframe of a browser offer only those. 3m candles are built from
  one-minute candles (OANDA and Capital.com have none of their own). An account without bot
  timeframes offers 5m and 15m and works as below.
- **Each browser has its own strategy timeframe:** *Settings → Strategy
  timeframe* is kept in that browser's cookie (`st_strategy`) and changes no
  other device. The bot reads the markets on the timeframe of each browser
  while its page is open (each timeframe with its own history and state), and
  a scheduler calling `/trading/api/tick` runs the timeframe of every browser
  seen in the last 30 days (the cookie holds a random device name for this,
  nothing about the device). A browser that has not chosen one follows the
  site's default. What is shared is what the one paper account needs: the
  watchlist, the models, the risk limits and *Auto trade*; one position per
  market at a time, whichever timeframe found it. A chart on another
  timeframe than the strategy's still shows the strategy's levels, with a
  note saying so.
- **Markets:** gold, silver and the dollar pairs, the Nasdaq 100 (`NAS100`),
  the Dow Jones 30 (`US30`) and US oil (`USOIL`, WTI crude). On OANDA the
  indices and oil are CFDs (`NAS100_USD`, `US30_USD`, `WTICO_USD`); an account
  that does not offer CFDs (some regions) answers with an error for them. Their
  pip for the fixed exits is one index point (NAS100, US30) and one cent
  (USOIL); TradingView shows OANDA's own charts of them. Kraken has none of
  the three; the demo prices have all three.
- **Gold in pounds (`XAUGBP`, OANDA's `XAU_GBP`):** priced in pounds, while the
  paper account is in dollars. A trade on it is held as its ounces times the
  GBP/USD price when it opens (read with the market's candles, or asked for),
  so its value, margin, risk and profit come out in dollars, the profit
  converted at that opening rate. The tables, the log and the report show the
  real ounces and lots. Without a GBP/USD price no trade is made on it (the
  log says why). Its news is the dollar's and the pound's; TradingView shows
  OANDA's chart. Kraken does not have it; the demo prices do.
- **No AI before a trade:** a setup made on live prices is placed on the paper
  account at once, by the rules alone, when *Auto trade* is on. There is no AI
  confirmation and no confidence or reward/risk minimum. The AI team (NVIDIA's
  hosted models) reviews a setup only when you press *Review setup now*. Its
  view is shown only.
- **Exits:** for **every model**, a buy's stop loss sits **just below the top
  of the previous PD array** and a sell's just above its bottom (by a quarter
  ATR): the nearest unbroken PD array of the setup's side (a fair value gap
  not yet filled, an order block, a demand or supply zone) beyond its zone;
  for Models 9 and 10 the PD array they wait for. Without one, the stop stays
  just beyond the setup's zone; Model 10's sweep entry keeps its stop below
  the sweep. The take profit is **Level 3**. Fixed distances in pips are an option, off by default
  (*Settings → Stop loss / Take profit in pips*).
- **No history:** older candles are read only to find the present structure.
  What the strategy would have entered in them is neither traded nor shown.
  Only trades made on live prices appear on the chart, in the trade list and
  in the CSV report.
- **A long history, always from the same candle:** the SBT models trade the
  external structure, and what counts as external depends on where the
  reading starts. So the bot reads at least 5,000 candles of every market
  (OANDA and the demo prices; Kraken keeps only 720 of an interval) and
  always from the same first candle, whose time is kept in the database: every
  run and every server instance finds the same structure. See *Why the bot
  reads 5,000 candles* below.
- **Timeframes: 5m and 15m only**, on the chart (its two tabs) and as the
  strategy's timeframe (*Settings → Strategy timeframe*); the site, a
  browser's saved choice and the settings API refuse any other
  (`TIMEFRAMES` in `lib/market/types.ts`). A browser that had kept another
  one shows the strategy's timeframe instead. The site still reads other
  candles for itself: one-minute candles to follow open trades, and a higher
  timeframe for the AI review.
- **Risk per trade: every trade loses 1 % of the account at its stop**
  (*Risk Manager → Risk per trade*, 1 % by default: 100 of the 10,000 the
  paper account starts with; it follows the account, 95 at 9,500). Every
  trade on every market is sized so: a near stop gives a bigger position, a
  far one a smaller one (gold with a stop 20 away: 5 oz, 0.05 lot; EUR/USD
  with a 20 pip stop: 50,000 EUR, 0.50 lot). The position may be as large as
  the paper account's **leverage** allows (*Risk Manager → Paper account*,
  1:100 by default: a position reserves a hundredth of its value): a trade
  gets the full risk per trade at its stop however near the stop is, and is
  cut only when the account's free margin at that leverage cannot carry it
  (the log says so). The website has no 1/N share of the account per
  position (the desktop app keeps it). The log
  writes each trade's size in lots and what its stop loses ("0.05 lot (5 oz),
  100.00 at risk at the stop (1 % of the account)"). There are no lot sizes of
  your own any more: settings saved with them are read without them. The
  other limits stay: one trade per chart (market), the number of open positions,
  the daily loss limit, the drawdown halt.
- **Lock 1:1, then a trailing stop** (*Risk Manager → Lock 1:1, then trailing
  stop*, 1R by default; 0 switches it off; `lib/trail.ts`). R is the distance
  from the entry to the stop a trade opened with. When the price has gone 1R
  the trade's way, its stop moves straight to +1R (the full 1:1, the price at
  that moment), not to the entry: a pullback then closes the trade with that
  profit. From then on the stop follows the best price 1R behind and never
  moves back: still +1R at 2R, +2R at 3R. The target stays: the trade ends at
  the target or the stop, whichever comes first. Open trades are followed
  minute by minute on one-minute candles; each minute is checked against the
  stop as it stood before its high or low may move it, and a stop fills at the
  stop, so that the trade loses its risk per trade and no more, however far
  that minute went on; only a minute that opened past the stop (a gap) fills
  at its open. Each move is
  logged ("Trailing stop: … +1R locked (the full 1:1 …)") and kept in the
  trade's story; the open positions show **+1R** by the stop, and the chart
  draws a moved stop green. A trade closed so is listed as *trailing stop*,
  and its R is counted from its first stop. The MT5 EA does the same; a stop
  its broker cannot take yet (too near the price) it keeps itself and closes
  the trade at market when the price reaches it.
- **Break-even** (*Risk Manager → Break-even*, off by default; `lib/trail.ts`).
  A second, separate rule, measured by the target and not by R: when a trade
  has gone the set share of the way from its entry to its target (50: halfway),
  its stop moves to the entry. A trade that turns back from there ends with
  nothing lost (but for costs) instead of at its stop; it is listed as
  *break-even*, the open positions show **BE** by the stop, and the chart draws
  the price where the stop will move ("BE at 50% to TP"). It also covers a
  target nearer than 1R, where the 1:1 lock never starts; further out the
  trailing stop takes over where it locks more. The same minute-by-minute
  order applies: a minute is checked against the stop as it stood before it
  may move it. Switched on while a trade is open, it acts on what the price
  does from then on: a level the trade reached before the rule was on does not
  count. What it costs: a trade that only dips back to its entry before
  going on to its target is closed at the entry too. Try it on past prices
  before switching it on (`--risk breakeven_pct=50` on a backtest). A cTrader
  copy follows the moved stop; the MT5 EA does not move its own stop for this
  rule yet, and closes its copy when the website closes the trade (the alert
  carries the setting as its last field for a later EA). A trade closed at
  break-even counts as **won** in the win rate and the won / lost counts
  (`lib/core/win.ts`); its profit or loss is still what it made.
- **A trade's stop set by hand** (admin dashboard → *Open trades*;
  `lib/bot.ts` `changeStop`, `POST /api/admin/positions`). The stop of an open
  trade can go back to its **first stop**, to **break-even** (the entry; only
  while the trade is in profit), or **trail** the price at a distance in R from
  then on. That holds for the trade until it is changed again or given back to
  the account's own rules (*Automatic*): the 1:1 lock, the trailing stop and
  break-even above leave it alone. The same trade can be changed on several
  accounts at once, all at one reading of the price. Before the change, the
  minutes since the bot's last look are checked: a trade whose stop or target
  was reached in them is not changed (the bot closes it). A cTrader copy
  follows at once; the MT5 EA from version 1.03 on (a `stop` alert); an older
  EA ignores it and closes its copy when the website closes the trade.
- **Managers of the admin dashboard** (admin dashboard → *Accounts* →
  *Managers*; `lib/managers.ts`, `lib/powers.ts`, `/api/admin/managers`). A
  person the admin lets in to do a few things and nothing else. The admin makes
  the manager with a username and a password and ticks what they may do: make
  accounts; the risk settings; add and remove pairs; open and close today's
  trades; each account's MT5 (its login, new trades on and off, settings, restart,
  balance and history; never the VPS's key, and no MT5 is removed); turn
  auto-trade on and off (not ticked for a new one). A manager signs
  in on the same page (*Sign in as a manager*), sets up an authenticator of
  their own, and gets only those pages, without the balances of the paper accounts. The API
  checks every call again (`staffOf()` in `lib/adminapi.ts`: a route that names
  no power is the admin's alone), so a tick taken away, a new password or a
  removed manager counts at once. What managers do is listed under them.
- **A trade opened or closed by hand** (admin dashboard → *Open trades*; `POST
  /api/admin/positions`). *Close* closes an open trade at the price now, and its
  copy on MT5 or cTrader. *Entries that can be opened now* lists the entries the
  bot made and did not take (auto-trade off, as a rule), for two candles each.
  A manager closes only what was opened today (UTC: from 05:00 Pakistan time).
- **Setup alerts in a Discord channel** (admin dashboard → *Settings* →
  *Discord alerts*; `lib/discord.ts`, `POST /api/admin/discord`). The
  messages, each with an `@everyone` ping and each once: *Setup made* (pair,
  side, timeframe, model, testing point, planned stop and target), *Be ready*
  when the price is at the testing point, *Trade executed* with the entry,
  stop and target, *Stop moved* (break-even; the trailing stop, at each whole R
  it locks; by hand) and *Trade closed* (take profit, stop loss, break-even,
  trailing stop, by hand), with the result in R and never in money. A structure
  that several models read is said once, with the other models listed. They
  follow one account (`fahad` at first), all its timeframes or only those
  chosen; each message and the ping can be switched off. No setup is posted in
  the hours the account does not trade (its open trades still are), and *Be
  ready* waits while news holds new trades back. The channel is connected with
  a webhook made in Discord (channel settings → Integrations → Webhooks): it
  can only post in that channel. Its address is kept encrypted with
  `SESSION_SECRET` and never shown or logged. The messages go out after the
  bot's run, so Discord being slow or down never holds a trade up; what could
  not be sent goes with the next run, unless it is too old by then.
- **A closed trade's result changed** (admin dashboard → *Trade history* →
  *Change*; `lib/edittrade.ts`, `POST /api/admin/trades`). A closed trade can
  be given the result it would have had with its **first stop loss** left
  alone, with **break-even** at a share of the way to the target, or with a
  **trailing stop** at a distance in R. The result is never typed in: the
  trade is followed again from its entry on the real one-minute prices, up to
  30 days, by the same rules as an open trade. The balance is corrected by the
  difference. It works on several trades at once, and on the same trade of
  the other accounts. A changed trade says so wherever it is listed (the
  history, its details, the CSV), with what it had really made, and *Original
  result* puts that back exactly. Refused: a trade that would still be open,
  one whose first stop or target is not on record, and one older than the
  one-minute prices reach. Not changed: the size of later trades, the points
  already on the equity curve, a trade closed at a broker (cTrader, MT5), and
  what the strategy goes by for its next entry, which stays the real close.
- **Alerts and the MT5 bridge** (*Alerts* page; `lib/alerts.ts`,
  `public/mt5/ApexForexBridge.mq5`). Every trade the bot opens or closes on
  an account is kept as an alert: the pair, buy or sell, the lots (and the
  real units), the entry, the stop loss, the take profit, the risk and the
  1:1 lock / trailing setting. The MT5 Expert Advisor reads them every few seconds
  from `/trading/api/mt5?key=<bridge key>` (plain text; the key is made on the
  Alerts page, shown once, and kept only as its SHA-256). It places the same
  trade on MT5, sized by the MT5 account's own risk per trade (the default:
  `RiskPercent` of its equity is lost at the stop, whatever the website's paper
  account risks, and never more than its free margin covers), by a fixed amount
  lost at the stop (`RiskMoney`, at most 10 % of the equity), like the website
  (the units over the broker's contract size), or in fixed lots. It closes it when
  the website closes the trade, and moves its stop by the website's rule:
  at 1R the stop to +1R (the full 1:1), then 1R behind the best price. A new EA starts from the
  newest alert (it never places old trades), and an alert older than
  `MaxAlertAgeSec` (120 s) is not traded late. The broker's market names are
  found by themselves (NAS100 → USTEC, US100 …), or set with `SymbolMap` and
  `SymbolSuffix`. In MT5 the site's address has to be allowed under
  *Tools → Options → Expert Advisors → Allow WebRequest for listed URL*.
- **VPS status** (admin dashboard → *VPS status*; `lib/vps.ts`,
  `/api/admin/vps`, `components/admin/Vps.tsx`): both servers with all their
  figures, read again every 5 seconds. First what needs a look (a server that
  does not answer, a disk or memory almost full, a stopped program, a backup
  that did not run, an MT5 that is not connected). *MT5 VPS*, as its program
  tells it (`Get-Machine`, `Get-Usage`, `Get-Agent` in `public/mt5/vps.ps1`,
  version 1.3 on; an older one tells processor, memory and free disk only):
  processor, memory, disk, network, running since, whether Windows waits for a
  restart, how long this site takes to answer it, its clock against ours; and
  each account's MetaTrader with its memory, processor, ping to the broker,
  MT5 build and EA version (1.06 on). *Website server*
  (`lib/siteserver.ts`): the same from Linux itself, the trading site's own
  memory and database, and the programs and timed jobs of both websites as
  `systemctl show` tells them. A chart of processor and memory over the last
  24 hours for each server, with the times it did not answer, and the same
  hour by hour as a table: a step of five minutes each, saved once a minute
  (`lib/vpsload.ts`); the website server is measured by the bot's timer.
- **Commands on the Windows VPS** (admin dashboard → *VPS status* → *Commands
  on the MT5 VPS*; `lib/vpscommands.ts`, `/api/admin/vps/commands`,
  `components/admin/Commands.tsx`; the program on the VPS from version 1.4 on).
  PowerShell as the VPS's administrator, one command at a time and at most 10
  minutes each, with what it writes while it runs, a *Stop* button, the last 25
  commands and the folder the last one ended in. This is full control of the
  VPS that holds the MT5 logins, so: only the admin, and only after typing the
  admin password (and the authenticator's code) once more, for that sign-in
  and until 15 minutes after the last command; wrong tries count as at the
  sign-in. Commands and answers are kept sealed (a changed database cannot put
  one in), and never written to a log. The VPS asks for work every 2 seconds,
  so it is never reached from outside; it runs a command once or not at all
  (one not taken within a minute is dropped), in a scheduled task of its own
  (`\ApexMT5\Command`): the alerts never wait for it, and it survives a restart
  of the program, also when it is the setup itself (the button *Update the Apex
  program*). What opens a window or asks a question does not work. Never on a
  VPS where `C:\ApexMT5\apexmt5.cmd commands off` was run (`on`: again).
- **MetaTrader 5 on a Windows VPS** (admin dashboard → *MT5 server*;
  `lib/mt5host.ts`, `public/mt5/vps.ps1`, `POST /api/mt5host`,
  `/api/admin/mt5`). A Windows VPS runs a MetaTrader 5 of its own for every
  account whose MT5 login is entered. Every account does that itself on its
  *MT5* page (`app/(app)/mt5`, `/api/mt5account`: login, new trades on or off,
  trade size, restart, disconnect; only its own, by its session; at most 8
  logins and 60 changes an hour); the admin sees and changes all of them on the
  dashboard. Setting the VPS up, once:
  *Connect the VPS* makes a key (shown once, kept as its SHA-256); on the VPS,
  in PowerShell as administrator, `irm https://<site>/trading/api/mt5host | iex` asks
  for it, installs MetaTrader 5 (the installer's MetaQuotes signature is
  checked) and registers a scheduled task that starts with Windows. From then
  on the VPS asks the site every 2 seconds. For an account with a login it
  copies MT5 into `C:\ApexMT5\accounts\<account>`, takes the program the site
  made for that account (`hostedSource`: the same `ApexForexBridge.mq5`, with
  the account's settings as constants and its MT5 login built in), compiles it
  with MetaEditor and starts the terminal signed in with the program on a
  chart. Any change of a setting is a new program: compiled and started again
  within a minute. A terminal that stops or no longer answers is started
  again; an account without a login, or deleted, is taken off the VPS after
  two minutes. The alerts reach the program as a file, so nothing has to be
  allowed for WebRequest. The dashboard shows the balance, the open trades and
  the program's last messages.
  *New trades* is off for a new login: nothing is opened until it is switched
  on, account by account; open trades are looked after either way. One MT5
  login belongs to one account, is refused while the EA on another computer
  trades it (and that EA is refused while the VPS does), and has to be a
  hedging account. MT5 passwords are sealed with `SESSION_SECRET`, never shown
  again, and given only to the VPS's key. On the VPS, in PowerShell as
  administrator: `C:\ApexMT5\apexmt5.cmd status`, `show <account>`,
  `restart <account>`, `desktop on` (the terminals in the signed-in desktop
  instead of the background), `uninstall`. Windows gives a program in the
  background 768 KB for its windows, too little for MetaTrader 5's charts:
  the setup raises that (the third number of `SharedSection`; `uninstall`
  puts it back), which counts after one restart of the VPS; until then the
  terminals run on the screen of who is signed in. The broker
  is chosen with the login: IC Markets, BlackBull Markets and FxPro are known
  (`lib/mt5brokers.ts`: their own MT5 and server names); for another broker
  the download link of its MT5 is entered. An account connects its MT5 itself;
  once that has signed in, or when the admin entered it, only the admin
  dashboard changes the login or takes it off. `npm run parity:mql-bridge` runs
  the program, home and VPS version, in a simulated MT5 (g++ needed).
  Below that the *MT5* page has the history of the MT5 account with its
  figures (`components/Mt5History.tsx`, `/api/mt5account/history`; for the
  admin in each account's menu, `/api/admin/mt5/history`): net profit and
  growth, win rate, profit factor, drawdown, balance, result per day or month,
  by market, model and way of closing, costs, deposits and withdrawals, every
  closed trade, and a CSV file; by period, market, and who placed the trades
  (the bot or by hand). The program on the VPS tells the account's deals a
  hundred at a time after the newest one the site has (`H|time|ticket` among
  the alerts, `T|…` and `D|…` lines in its status; `lib/mt5history.ts`), so the
  whole history is there minutes after connecting and a new trade seconds
  after its close; the newest 10,000 deals are kept, with the account, until
  its MT5 login is changed or removed. `lib/mt5trades.ts` makes trades and
  figures of them: after commission and swap, a break-even counted as won as
  everywhere on the site, money paid in or out never counted as profit.
  With an MT5 account connected, *Live*, *History*, *Portfolio* and *Risk*
  show that account: its balance, open trades (those placed by hand too),
  closed trades and risk (`lib/mt5book.ts`, `state.mt5`), with a switch to
  the website's own account (`components/Mt5Account.tsx`). The bot still
  decides its trades on the website's account. The limits of the *Risk* page
  (daily loss limit, drawdown halt, open positions) count on both accounts,
  each on its own money (`lib/mt5limits.ts`): at one of the MT5's no new
  trade is placed there, its open ones go on, and the website goes on
  trading. The site works out at which equity the MT5's limits lie and tells
  them to the program (`M|open trades|equity|equity|halted` among the
  alerts), which looks at its equity and open trades (those placed by hand
  too) right before it places a trade (the home program does not).
  The day is the UTC day, the drawdown
  is counted from the first time the MT5 was seen or the last *Resume*, and
  money paid in or taken out is neither a gain nor a loss.
- **A broker through cTrader** (*Broker* page; `lib/ctrader`). Each account
  signs in with its cTrader ID (OAuth 2.0 on id.ctrader.com) and chooses one
  of the trading accounts it allowed: any broker that offers cTrader, demo
  or live. With *Copy the bot's trades* on, every trade the bot opens from
  then on is placed there at market through the cTrader Open API (JSON over
  WebSocket, `wss://live|demo.ctraderapi.com:5036`), with the same stop and
  target distances; it is closed when the website closes the trade, and its
  stop is moved to the paper trade's when the trailing stop moves it. The
  size is the Risk per trade of the cTrader balance lost at the stop (the
  quote currency converted to the account's through cTrader's conversion
  symbols), or the website's own lots. The copier runs after every run of
  the bot (its own lock), opens a session only when there is something to
  do, marks an alert handled before its order goes (never twice), and skips
  an open seen more than three minutes late. Broker market names are found
  by themselves (XAUUSD → GOLD, NAS100 → US100 / USTEC, a short suffix) or
  set on the page. The sign-in is kept encrypted (AES-256-GCM, a key made
  from `CTRADER_CLIENT_SECRET`), refreshed before it runs out, and never sent
  to the browser. Setup, once for the site: an application on
  openapi.ctrader.com with the redirect URI
  `https://<site>/trading/api/ctrader/callback`, then `CTRADER_CLIENT_ID` and
  `CTRADER_CLIENT_SECRET` in the Vercel project (`CTRADER_REDIRECT_URI` when
  the callback is another address). Tests: `tests/ctrader.test.ts` against a
  stand-in for the cTrader server.
- **The QML model** (*Settings → Strategy: QML model*, per account;
  `lib/qmlmodel.ts`): Structure Base Trading's breaker block and Fibonacci
  retest, traded alone, without the SBT models or their conditions. Bearish
  rules (the bullish ones are the mirror image): 1) an up-trend confirmed by a
  break above a swing high (a close above the swing high before the left
  shoulder, or above the shoulder); 2) a close below the last higher low, the
  low the highest high was made from (the MSS); 3) the breaker block (the last
  down-close candle at that higher low) inside the 50 – 61.8 % retracement of
  the move from the highest high to the impulse low; 4) the pullback reaches
  it, then a bearish candle closes below it: sell at the next open; 5) stop
  above the highest high, plus the stop buffer (0.25 ATR); target the impulse
  low. A close above the highest high ends it. The QML (Quasimodo level, the
  left shoulder) is named in the log. All of it on the external structure, as
  the SBT engine reads it: a leg's high (low) is a point only once a real
  pullback followed it (a candle closes beyond the far side of the candle that
  made it, at least the minimum correction, 1 ATR, deep); the swings inside a
  leg (internal structure) are ignored. Only setups made on live prices are
  traded; each step is logged, the trade is sized by the risk per trade, and
  its alert reaches the MT5 bridge.
- **Stop loss beyond the whole previous PD array** (*Settings → Strategy*, on
  by default; `plannedStop` with `stopFarEdge`, the website's own option). A
  BUY's stop goes below the bottom of the previous demand and of the zone, a
  SELL's above the top of the previous supply and of the zone, plus the stop
  buffer (0.25 ATR): the price has to break through the whole PD array to stop
  the trade. Off: the desktop's rule, just inside the previous PD array's near
  edge (a BUY below its top, a SELL above its bottom), which can be right next
  to the entry. The lot size follows the stop, so the risk per trade is the
  same either way.
- **Stop loss at the nearest structure** (*Settings → Strategy*, on by
  default; `stopNearest` in `lib/sbt`, the website's own, with the rule
  above). The structure behind which the stop sits is the nearest one that
  reaches past the zone: for a BUY the closest order block, demand, unfilled
  fair value gap or swing low (Level 2 too) below it, also one that overlaps
  the zone, for a SELL the mirror. Model 2's own order block, the last
  opposite candle before the break of structure, is one of them. One the price
  has traded through since does not count. Models 9 and 10 keep the PD array
  they wait for. Off: only a PD array that lies wholly beyond the zone, which
  can be much further away.
- **The area of 1 to the whole wick** (*Settings → Strategy*, on by default;
  the website's own, `areaFullWick` in `lib/sbt`): Models 2, 3, 5, 8A, 8B and 9
  take the area of 1 from the Level 1 candle's body out to the furthest wick
  beyond Level 1 before the break of structure, so a candle that swept beyond
  Level 1 without closing beyond it is part of it. Off: the Level 1 candle
  alone, from its extreme to its body, as the desktop app (`npm run parity`
  compares with it off).
- **A wick into the zone is the test** (*Settings → Strategy*, on by default;
  the website's own, `wickTest` in `lib/sbt`): with the first-touch entry off,
  a candle that reaches the zone is its test wherever it closes, inside the
  zone or back on the trade side (a sell: below the supply zone; a buy: above
  the demand zone), and the trade opens at the next candle's open. A candle
  that closes through the zone still ends the setup, with no trade. Off: the
  test candle has to close inside the zone and a wick alone is waited past, as
  the desktop app. Models 9 and 10: after the previous PD array (Model 10: or
  the sweep of the mitigation), the close back may be inside the area or
  beyond it on the trade side.
- **The first test comes after the price leaves the zone** (*Settings →
  Strategy*, on by default; the website's own, `testAfterLeave` in
  `lib/sbt`): for the only-the-first-test condition (Models 1 to 5, the
  conditions on), the candles of the breaking move, still in the zone after
  the BOS while the price makes new extremes, are not the first test; that is
  the price coming back after a whole candle was away from the zone. Off: any
  touch with a new extreme is the first test, as the desktop app.
- **The Level 2 zone, from the low to the body** (*Settings → Strategy*, the
  default; `zoneBody` in `lib/sbt`): the zone of Models 1, 7A, 7B and 10 goes
  from the marked candle's low up to the top of its body, without its upper
  wick (a sell: from its high down to the bottom of its body). *Whole candle*:
  both wicks, as the desktop app's default. Settings saved before this were
  set to it once; a choice made after that stays.
- **The area of 2 at point 2** (*Settings → Strategy*, on by default; the
  website's own, `zoneAtTwo` in `lib/sbt`): the Level 2 zone of Models 1, 7A,
  7B and 10 is the last bearish candle at or before Level 2 (a sell: the last
  bullish one), the candle the price made Level 2 with, and the zone reaches
  Level 2's own wick. Only when there is none, the lowest one after it. Off:
  the lowest bearish (highest bullish) candle anywhere between Level 1 and the
  BOS, to that candle's own wick, as the desktop app; it can stand several
  candles after Level 2 and leave Level 2's wick outside the zone. For Model 10
  a PD array that starts right where Level 2's wick ended lies beyond the zone.
  Models 2 to 5, 8A, 8B and 9 are the same either way: their condition "the area
  of 2 overlaps the previous structure's area of 1" reads it as with this off.
- **The order block at the extreme candle** (*Settings → Strategy*, on by
  default; the website's own, `blockExtreme` in `lib/sbt`): the MCOB of Model 4
  is the highest bullish candle of a sell (a buy: the lowest bearish one)
  between Level 1 and the BOS, and the SCOB of Model 5 the highest (lowest) one
  on the area of 1 after Level 2. Off: the last such candle before the BOS, as
  the desktop app, which can be a tiny candle in the middle of the move (gold 5m
  of 31 December 2026: a sell at a candle with a body of 0.3 dollars, 5 dollars
  under the order block). The MCOB now stands at Level 2, so where a fair value
  gap follows it the structure is Model 4's, and Model 1 trades those without.
- **After a trade closes, the next model at once** (*Settings → Strategy*, on
  by default; the website's own, `nextAfterClose` in `lib/sbt`): with the
  order of the models, when the trade on a structure closes, at its target,
  its stop, or closed by the bot itself (the trailing stop, by hand), the next
  model in line whose setup is still valid carries on at once and can take
  its own entry. There is no cooldown (the risk rules' cooldown is never used
  by the SBT and QML models). Each trade keeps its setup's id (`setupId` in its
  story), and the bot tells the engine which ones the account closed
  (`Engine.release()`). Off: only a stop hands the structure on, as the desktop
  app; at the target the others are closed.
- **A stop ends the structure** (*Settings → Strategy*, on by default; the
  website's own, `stopEndsStructure` in `lib/sbt`): with the order of the
  models, a trade on a structure that hits its stop (its own stop, or the
  bot's trailing or break-even stop) broke the higher low the zone held (a
  sell: the lower high), a market structure shift. The structure ends there:
  no other model takes it, not Model 1 at the Level 2 zone either, and the
  bot waits for the market to make a new one; the log says so. A trade at its
  target still hands the structure to the next model at once, and Models 2
  to 5 invalidated before any trade still hand it to Model 1. Off: the next
  model in line carries on after a stop, as the desktop app.
- **Two candles through Level 2 end the structure** (*Settings → Strategy*,
  on by default; the website's own, `twoCandleShift` in `lib/sbt`): in a
  bullish structure, two bearish (red) candles in a row both closing below
  its Level 2 (the higher low) end every SBT setup still pending on it:
  armed, waiting for its entry or held back, every model (Model 10 too). The
  bot then works on bearish setups from the next bearish break of structure
  (the momentum shift itself is still not traded). A bearish structure the
  same way, with two bullish (green) candles closing above its Level 2 (the
  lower high). A trade already open keeps its stop and target.
- **A mitigated PD array is not traded again** (*Settings → Strategy*, on by
  default; the website's own, `pdFirstTest` in `lib/sbt`): Models 9 and 10
  wait for the price to test the previous PD array (the fair value gap or
  order block beyond their area). A candle that reaches that PD array while
  the leg after the break of structure is still making a new low (a buy: a
  new high) was its first test, and no entry: the engine does not enter on a
  candle that carries the leg on. The PD array is mitigated, and the price
  coming back to it later is a second test, not the model's entry (the same
  idea as condition 3 for Models 1 to 5). Model 9 ends there ("the previous
  PD array was tested by a candle that made a new low: it is mitigated");
  Model 10 ends too, unless it can still wait for a sweep of the mitigation.
  Off: that touch is not counted and a later wick into the same PD array is
  the test, as the desktop app.
- **Level 3 and the target follow a new extreme** (*Settings → Strategy*, on
  by default; the website's own, `level3Follows` in `lib/sbt`): Level 3 is the
  low of the leg after a bearish break of structure (a buy: the high). The
  first pullback confirms it; when the price then goes on to a new low before
  it tests the zone, that low is Level 3. The target is the leg's lowest body
  (a buy: the highest open or close since the break's candle), also when the
  longest wick is another candle's: a candle with a long wick and a small body
  does not pull the target in. The candle that tests the zone counts with its
  open only. The break-even line and the reward/risk follow. Entries and stops
  stay the same, and a trade already open keeps its target. Off: Level 3 stays
  at the first extreme once it is confirmed and the target is that candle's
  body, as the desktop app.
- **The 5 waves rule** (*Settings → Strategy*, off by default; the website's
  own, `fiveWaves` in `lib/sbt`): five waves against the trend, inside its
  own range, end it. In a bullish structure, from its top: wave 1 down, wave
  2 up (not above the top), wave 3 down (a candle closes below wave 1's low),
  wave 4 up (not above wave 2's high); the fifth is a candle that closes below
  wave 3's low, a single-candle break of structure. The structure is bearish
  from it: Level 1 is wave 3's low and Level 2 wave 4's high, the bullish
  setups still waiting end, and the models trade that break (it is not waited
  past as a momentum shift; with the shared validation, wave 2's extreme
  stands where the previous Level 2 would, so wave 4 has to be the lower high
  after it). A bearish structure the other way up. A wave's extreme is a turn
  once a candle closes beyond the other side of the candle that made it; a
  new high above the top starts the count again, and wave 3's low becomes
  wave 1 when the price goes above wave 2's high. The log names the five
  waves, and the chart marks them (W1 to W5; W3 is Level 1, W4 Level 2).
- **No trade at an opposite QML** (*Settings → Strategy*, on by default;
  `lib/qml.ts`, the website's own rule beside the SBT engine). When a setup's
  entry comes, the bot looks for a Quasimodo level on the strategy's own
  candles (swings of the SBT swing strength). Bearish QM: a high, a low, a
  higher high, a lower low; its QML is the first high (a sell level). Bullish
  QM: a low, a high, a lower low, a higher high; its QML is the first low (a buy
  level). A BUY is not traded when a bearish QML lies inside its zone, a SELL
  when a bullish QML does; a QML on the same side is left alone. A QML counts
  once its last swing is known and until a candle closes beyond its head. The
  log and the setup's outcome name the QML ("Not traded: a bearish QML …").
- **No trades around news:** from an hour before a medium or high impact
  release of the economic calendar to an hour after it, no SBT model opens a
  trade on a market the release concerns (*Settings → News*: on by default;
  the minutes before and after, and "high impact only", can be changed). A
  currency pair is concerned by its two currencies; gold, silver, the gold
  tokens, the indexes and oil by the dollar; a release for all currencies
  (an OPEC meeting) concerns every market. An entry that comes in that time
  is shown and logged as *Not traded*, with the release, and is never bought
  later. Positions already open keep their stop and target. The *Live
  Trading* page shows whether the chart's market is held back, until when,
  and the next releases for the watchlist. The calendar is the public weekly
  one published by Forex Factory (`nfs.faireconomy.media`, this week's
  releases); the server reads it at most once an hour and keeps the last copy
  in the database. If it cannot be read, the copy is used; with no copy at
  all nothing can be held back, and every page says so until it is read.
  `NEWS_CALENDAR_URL` names another address with the same format.
- **Trading hours (Pakistan time):** no new trade on a currency pair
  (EUR/USD, GBP/USD, USD/CHF ...) from 22:00, and none on any market (gold,
  silver, the indexes, oil too) from 00:00, until 05:00 Pakistan time (UTC+5
  all year: 17:00, 19:00 and 00:00 UTC; every other country the same moments
  in its own time). *Settings → Trading hours*: on by default; the three
  times can be changed, and the page shows them in UTC and in the viewer's
  own time. An entry in that time is shown and logged as *Not traded*, and
  is never bought later; positions already open keep their stop and target.
  The watchlist cards say until when a market is held back.
- **Pages:** the same as the desktop app:
  - *Live Trading*: chart, watchlist, SBT signal, risk rules, positions.
  - *AI Analysis*: the team's review, the shared validation, the activity log.
  - *AI Desk*: a chat with an analyst that sees the live market.
  - *Trade History*: every trade's full story on a click, and a CSV export.
  - *Portfolio*: the equity curve and a reset button.
  - *Risk Manager*, *Model Panel*, *Settings* and *About*.

It trades a paper account; real orders go only to a broker account you
connect yourself (the MT5 bridge, or cTrader on the Broker page). Nothing here
promises a profit.

## Run it on your computer

```bash
cd trading-web
```
```bash
npm install
```
```bash
cp .env.example .env.local
```
```bash
npm run dev
```

Open http://localhost:3000/trading (`/` leads there). With no settings at all it reads Kraken's public
prices: EUR/USD, GBP/USD and the gold token PAXG/USD. The database is
`data/shadow-trading.json`, a plain JSON file (`DATABASE_FILE` puts it
elsewhere).

- **OANDA:** set `OANDA_TOKEN` in `.env.local` to get gold (XAU/USD and
  XAU/GBP), silver, the dollar pairs, NAS100, US30 and USOIL from OANDA.
- **Capital.com:** connected on the admin dashboard, not here (below).
- **AI review and AI Desk:** set `NVIDIA_API_KEY`.
- **Demo prices:** `MARKET_SOURCE=demo` uses made-up prices and needs no
  network.

Tests:

```bash
npm test
```
```bash
npx tsx parity/run-parity.ts
```

The second command needs `g++`. It compiles the desktop C++ engine and
compares it with the TypeScript port.

### Prices from Capital.com

*Admin dashboard → Settings → Prices* connects a Capital.com key and moves
the whole site to its prices: the charts, the setups and the bot's trades of
every account at once. Until the switch there is on, nothing changes.

1. On capital.com turn on two-factor sign-in, then *Settings → API
   integrations → Generate new key*. The key gets a password of its own (the
   *custom password*); the key itself is shown only once. A demo account is
   enough: the site signs in and reads prices, and never sends an order.
2. Type the account's e-mail, the key and its custom password on that page.
   They are kept encrypted (AES-256-GCM, with `SESSION_SECRET`) and are not
   shown again. The site looks which of its markets the account has, compares
   their prices with OANDA's when it has an OANDA token, and reads a few
   pages of candles before it keeps the key.
3. Switch it on. Every market's history is read again there, so a setup in
   play on the other candles is not carried over; open trades go on with
   their stops and targets. A market Capital.com does not have (gold in
   pounds may be one) leaves the accounts' lists; with a trade open on it the
   switch is refused. Switched off, the site is back on OANDA.

The candles are those of its own charts, by the Bid price. A candle that has
just ended can still change there for a moment: in a public measurement of
78,000 candles its Bid prices were final 15 seconds after the end, those of an
hour and more after 60. The strategy decides on closed candles, so a candle
counts as closed only 16 seconds after its end (61 for an hour and more), and
the scheduler's run waits for that. An entry therefore comes about 15 to 20
seconds after the candle closes. 3m and 2h candles are built from its
one-minute and one-hour candles. The candles are kept in the server's memory
and only the newest are asked for again, under the 10 requests a second it
allows.

## Run it on your own server (VPS)

One script installs, runs and updates the bot on an Ubuntu 22.04 / 24.04 or
Debian 12 server: `deploy/vps/install.sh`. On the server, as root:

```bash
curl -fsSL https://raw.githubusercontent.com/fahad90f/shadow-os/main/trading-web/deploy/vps/install.sh -o apexforex.sh
sudo bash apexforex.sh
```

It installs Node.js 22, git and Caddy, then asks for the secrets: the
Supabase secret key (checked against the project at once), the admin
password and the optional ones (OANDA, NVIDIA, cTrader). They are typed on
the server only and kept in `/etc/apexforex/bot.env` (root and the bot's user
`apexbot`). The timer's key (`CRON_SECRET`) is made on the server.

What then runs:

- `apexforex-bot`: the site on `127.0.0.1:3000` (`next start`), restarted when
  it stops and after a reboot.
- `apexforex-tick.timer`: runs the bot every minute (`/trading/api/tick`), so
  no page has to be open. The per-account lock in the database keeps it safe
  next to any other timer or open page.
- `apexforex-update.timer`: every 5 minutes it looks at the `main` branch on
  GitHub. A new version is built beside the running one and switched to only
  when it answers; otherwise the old one keeps running, and that version is
  not tried again until a newer one arrives.
- A switch takes a moment. The updater waits until the minute's bot run is over;
  the old version then answers what is still under way, closes the connections
  the web server keeps to it (`lib/shutdown.ts`; without that systemd killed it
  after 90 seconds) and ends. A run that falls due while the new version starts
  waits up to 40 seconds for it.
- Caddy: serves `https://trading.apexacademypk.com` behind Cloudflare's proxy.
  The zone's SSL mode is *Full*, and Caddy has its own certificate (`tls
  internal`), so the site works the moment the DNS record points at the
  server.

The domain record: in Cloudflare, an `A` record `trading` → the server's
address, proxied (orange cloud), in place of the Worker's custom domain.
Ports 80 and 443 must be open in the server provider's firewall.

On the server afterwards:

```bash
sudo apexforex status
```

```bash
sudo apexforex logs
```

```bash
sudo apexforex update --force
```

```bash
sudo apexforex rollback
```

```bash
sudo apexforex secrets
```

`status` shows the version, the services and the last runs; `logs` the
bot's, timer's and updater's log; `update --force` rebuilds now; `rollback`
goes back to the version before; `secrets` asks for the secrets again and
restarts the bot. Running the install script again is safe: it keeps the
secrets.

```bash
sudo apexforex lock
```

`lock` turns on the firewall (ufw) so that ports 80 and 443 answer
Cloudflare's addresses only (https://www.cloudflare.com/ips/, read again every
week): nobody can reach the site by the server's address around Cloudflare.
SSH stays open on sshd's port and on the port of the login in use.
`sudo apexforex unlock` opens the web ports to everyone again.

### The database on the server

```bash
sudo apexforex db move
```

`db move` puts the bot's tables in a PostgreSQL on the server itself and
switches the bot to it (`DATABASE_URL`, `lib/pgstore.ts`):

1. PostgreSQL is installed and locked down. It listens on its Unix socket
   only (`listen_addresses = ''`, no network port at all). The cluster is made
   with data checksums and UTF-8. `pg_hba.conf` lets in the superuser and the
   bot, each by its own system user (peer, no password), and refuses everyone
   else. The tables belong to `apexforex_owner`, which cannot log in. The bot's
   role `apexbot` may read and write rows and run `take_lock`/`trim_rows`,
   nothing else: no DDL, no other database, 30-second statement limit
   (`deploy/vps/schema.sql`).
2. The bot pauses (about a minute; open trades are kept), every table is
   copied from Supabase in one transaction (`scripts/migrate-to-postgres.mjs`:
   ids and counters kept, the counts checked; it stops if Supabase changes
   while it copies), the bot starts on the new database and one run is checked.
   On any failure the bot goes back to Supabase.
3. Backups: `pg_dump`, encrypted with `age`, every 6 hours, kept 14 days, in
   `/var/backups/apexforex` (root only). The key is
   `/root/apexforex-backup-key.txt`: keep a copy of it outside the server (a
   password manager); without it no backup can be read.

Supabase is not changed by this; it keeps the data as it was at the move.

```bash
sudo apexforex db status
```

```bash
sudo apexforex db backup
```

```bash
sudo apexforex db restore
```

```bash
sudo apexforex db back-to-supabase
```

`db status` shows the port (none), the checksums, the rows and the last
backup; `db backup` makes one now; `db restore [file]` goes back to a backup
(the newest when none is named), after saving the present state; `db
back-to-supabase` switches the bot back (what changed on the server since the
move stays there).

What this does not cover: the database files on the disk are not encrypted
(the VPS has no disk encryption), and the backups are on the same server
(they help against a mistake or a damaged database, not against losing the
server). A copy of the backups somewhere else is the next step.

### Sign-in security

- **Two-step sign-in** (an authenticator app: Google Authenticator, Microsoft
  Authenticator, Authy …) is required for every account and for the admin
  dashboard once the server has `SESSION_SECRET` (the VPS script makes it).
  The first sign-in with the password leads to `/mfa-setup`: scan the QR code,
  type a code, keep the ten recovery codes (each signs in once). The secret is
  kept encrypted (AES-256-GCM, `lib/secretbox.ts`), the recovery codes hashed,
  and a code works once (`lib/totp.ts`, `lib/authstore.ts`). A lost phone:
  the admin dashboard's *Reset 2-step*, or on the server
  `sudo apexforex mfa-reset <username>` (`admin` for the admin's own).
- **Sessions** live in the database: 7 days at most, 24 hours unused at most,
  ended by signing out, by a new password, by a reset second step, and by
  *Sign out other devices* (Settings → Sign-in security, which also lists the
  devices). The cookie holds a random id, signed; `__Host-` prefixed, Secure,
  HttpOnly, SameSite. Admin sessions last 12 hours and end when
  `ADMIN_PASSWORD` changes.
- **Wrong tries**: 5 in a row lock a name for 15 minutes (then 30, 60 … up to
  24 hours), 30 from one address in an hour block it for an hour; the answer
  does not tell whether a name exists.
- **Passwords**: 12 characters at least, scrypt with 2^15 rounds (older
  hashes are made again at the next sign-in). No account is ever made from
  the old `APP_PASSWORD`.
- **The browser**: a Content Security Policy with a fresh nonce on every page
  (only the site's own scripts and what they load: TradingView, Turnstile),
  HSTS, no framing, `Cross-Origin-Opener-Policy`, and every change sent from
  another site refused (`proxy.ts`).
- **Fair use per account**: the AI desk 6 questions a minute (one at a time),
  reviews 60 model calls a minute, model tests 30, charts 240 requests a minute
  (`lib/limits.ts`).
- **The timer** sends `CRON_SECRET` in the Authorization header only; the
  earlier hosts' timer keys no longer work.
- **The server**: the code (`/opt/apexforex`) belongs to root and is read-only
  for the bot's user; the build alone runs as that user. An update installs
  the bot, never the `apexforex` command itself: when a newer one comes,
  `sudo apexforex status` says so and `sudo apexforex self-update` puts it in
  from root's own copy of the code.

### The server itself

```bash
sudo apexforex harden
```

`harden` turns on the daily automatic security updates (`unattended-upgrades`),
fail2ban for SSH (5 wrong logins in 10 minutes: banned 1 hour; repeat
offenders: 1 week) and safer kernel network settings. SSH is left as it is
unless `--ssh-keys-only` is given *and* a key is in `/root/.ssh/authorized_keys`:
then passwords are switched off (`PermitRootLogin prohibit-password`,
`MaxAuthTries 3`). Try a new login in a second window before closing the
first; to undo, remove `/etc/ssh/sshd_config.d/00-apexforex.conf` and reload
ssh.

## Host it on Vercel (for testing)

The repository deploys as **one Vercel project with two services**. The
services are set in `vercel.json` at the repository root:

| Service | Folder | Public path |
|---|---|---|
| `trading-web` | `trading-web/` (Next.js) | `/trading` and everything under it |
| `website` | `website/` (Vite) | everything else (`/`) |

Neither service calls the other, so there are no bindings.

The app is mounted under `/trading`. Next.js's `basePath` comes from
`lib/base.ts`. Pages, `<Link>` and `/_next` assets follow it on their own;
the browser's `fetch()` calls and plain links add it themselves. To serve the
app at the root of a project of its own instead, set `BASE_PATH` to `""`
there.

1. **Import the repository.** In Vercel, choose *Add New → Project*, pick the
   repository and leave **Root Directory** at the repository root. Vercel
   reads `vercel.json` and builds both services.
2. **Keep the data permanently: connect a Blob store.** Vercel keeps no
   files between server instances, so the JSON document is kept in Vercel
   Blob, Vercel's own file storage in your account:
   1. In the Vercel dashboard open the project, then *Storage → Create
      Database → Blob*, give it a name, and connect it to this project (all
      environments). Vercel adds `BLOB_READ_WRITE_TOKEN` to the project by
      itself.
   2. Redeploy (*Deployments → … → Redeploy*), so the new variable reaches
      the server.

   The sidebar then reads *Database: JSON in Vercel Blob (permanent)*. The
   document is one private file, `shadow-trading/database.json`, in that
   store; nobody can open it without the token.

   **How often it is saved.** The Hobby plan allows 2,000 uploads and 10,000
   reads a month and blocks Blob for the rest of the month past them. So
   the document is read once when a server instance starts and kept in
   memory. It is uploaded **at once** after a trade opens or closes, a
   setting changes, the account is reset or resumed, and an AI review
   finishes. The log, the equity curve and the bot's scan state are uploaded
   together when something changed: **every 30 minutes** while a page is
   open, **every 60** while only the timer runs the bot
   (`DATABASE_SAVE_MINUTES` sets one time for both). *Settings → Database* shows when it was last
   saved and has a *Save now* button. If a server instance stops between two
   saves, the log lines and curve points of those minutes are lost; trades
   and settings never are. A server instance that starts after such a stop
   knows the last look saved, not the last one made: it reads the candles
   since as history and says so in the log. With the timer running the bot
   all day and no page open the saves are about 720 a month plus two for
   every trade (1,440 with a page open all day); set
   `DATABASE_SAVE_MINUTES` higher if you trade a lot or also chat on the AI
   Desk a lot, or lower on a paid plan.

   Two server instances never overwrite each other: a save is accepted only
   if nobody saved since the document was read; otherwise the newer document
   is read and this instance's changes are applied to it.

   Without a Blob store the app still works, with the JSON in `/tmp`, and
   says on every page that the data lasts only as long as the server
   instance.
3. **Set the variables.** All are optional. The project's variables
   reach both services; only the trading app reads these:

   | Variable | What it does |
   |---|---|
   | `OANDA_TOKEN`, `OANDA_ACCOUNT` (`practice` or `live`) | Prices from OANDA |
   | `NVIDIA_API_KEY` | The AI review and the AI Desk |
   | `SUPABASE_URL` | The Supabase project's address: `https://sxpdzfgxudesgoxjitvn.supabase.co` |
   | `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) | The project's **secret** key (Supabase → Project Settings → API Keys: a `sb_secret_…` key, or the legacy `service_role` key). Server only, never `NEXT_PUBLIC_`. With both set, the site uses Supabase and imports the Blob data once |
   | `APP_PASSWORD` | The first account's password: **fahad** signs in with it (and gets the data from before accounts) |
   | `ADMIN_PASSWORD` | Opens the admin dashboard, `/trading/admin/dashboard`, where the accounts are made and closed trades are changed or taken off an account's history; without it the dashboard stays shut |
   | `TURNSTILE_SECRET`, `TURNSTILE_HOSTNAMES` | Cloudflare Turnstile on the sign-in (`lib/turnstile.ts`; the widget of apexacademypk.com, site key in `components/useTurnstile.ts`): the secret from the widget's settings in Cloudflare, and the hostnames the sign-in is served on (`trading.apexacademypk.com`). With the secret set, every sign-in must pass the check; without it the sign-in works as before |
   | `SESSION_SECRET` | Optional: signs the sign-in cookies (by default a secret derived from the keys and passwords above) |
   | `CRON_SECRET` | For a scheduler that sends a secret of your own, see step 5 (a timer with a key needs none) |
   | `BLOB_READ_WRITE_TOKEN` | Set by Vercel when you connect a Blob store (step 2): the permanent database |
   | `DATABASE_SAVE_MINUTES` | How often the log and the scan state are saved to Blob (30) |
   | `NEWS_CALENDAR_URL` | Another address for the economic calendar (the same JSON format); by default Forex Factory's weekly file |

   Keys and tokens stay on the server: they are never sent to the browser,
   written to the database or logged.
4. **Deploy.** Open `https://<your-project>.vercel.app/trading`.
5. **Keep the bot running with no page open.** The bot runs while a page of
   the app is open, about every 8 seconds (in a background tab about every
   30 seconds, or once a minute when the browser slows it down; not at all
   while the computer sleeps or the browser is closed). A site on Vercel
   cannot wake itself: a function runs only when a request comes in. So with
   every page closed, a timer service has to open the timer's address once a
   minute. The sidebar and *Settings → Automation* show whether a timer is
   calling, how often, and say so on every page when it has stopped.

   **The timer's address** is `/trading/api/tick?key=<key>`. Make a key with

   ```
   node scripts/timer-key.mjs --site https://<your-project>.vercel.app/trading
   ```

   It shows the address once and writes the key's SHA-256 into
   `lib/timer-keys.ts`: commit that file and deploy. The repository holds
   only the SHA-256, from which the key cannot be worked out, so nothing has
   to be set in Vercel for it. Whoever has the address can make the bot look
   at the market now, and nothing else; running the script again replaces
   the key (the old address stops working).

   **The database's own timer (in use).** Supabase runs it: the `pg_cron`
   job `apex-forex-tick` opens
   `https://shadow-os-trading-web.vercel.app/trading/api/tick?key=<key>` every
   minute through `pg_net`. The key was made inside the database and is kept
   in its Vault as `apex_tick_key`; only its SHA-256 is in
   `lib/timer-keys.ts`. To see its calls: `select * from cron.job_run_details
   order by start_time desc limit 5;` and `select status_code, created from
   net._http_response order by created desc limit 5;`. To stop it:
   `select cron.unschedule('apex-forex-tick');`. When the site moves to a new
   address, change the job's address with `cron.schedule` under the same name.

   **cron-job.org** (free, every minute): create an account, choose *Create
   cronjob*, give it a title, paste the address as the URL, set the schedule
   to every minute and save. Within a minute the sidebar reads *Timer: on*.
   cron-job.org switches a job off after repeated errors and writes to you;
   the site then says that the timer stopped.

   A scheduler that sends a secret of your own works too: set `CRON_SECRET`
   and call `/trading/api/tick` with `Authorization: Bearer <CRON_SECRET>`
   or `?secret=<CRON_SECRET>`. That is what Vercel's own scheduler sends. On
   the Hobby plan it does not call every minute (its cron jobs run once a
   day); on Pro you can add this to the root `vercel.json` instead of an
   outside timer:

   ```json
   { "crons": [{ "path": "/trading/api/tick", "schedule": "* * * * *" }] }
   ```

   **Why every minute.** An entry is traded while its candle is forming, or
   when the last look was in that candle at most a minute and a half ago; a
   timer that calls less often misses entries (they are logged, never bought
   late), and on the 1m timeframe everything between two calls more than a
   minute and a half apart is read as history. The timer runs the timeframe
   of every browser seen in the last 30 days. With **Auto trade** off,
   entries wait to be placed by hand, so with no page open none is placed;
   stops and targets of open positions are always handled. Those are checked
   on one-minute prices from each trade's own entry on, whatever timeframe a
   run is for: a longer timeframe's candle that began before a trade opened
   never closes it with a high or low from before the entry. Closes made that
   way before this was fixed are checked once and undone (`lib/repair.ts`):
   the trade opens again, or closes where the price really reached its stop
   or target first; the activity log says so ("Corrected: …").
6. **Edit the trade history (admin).** Set `ADMIN_PASSWORD` in *Settings →
   Environment Variables* (all environments), redeploy, then open
   `https://<your-project>.vercel.app/trading/admin/dashboard` and sign in
   with it. The dashboard has five pages: *Overview*, *Open trades*, *Trade
   history*, *Accounts* and *Settings*. *Open trades* lists every account's
   open trades with where each stop stands; *Change stop* moves it for one
   trade, the ticked ones or the same trade on every account: back to the
   first stop, to break-even (only while the trade is in profit), to a
   trailing stop at a distance in R, or back to the account's own rules
   (*Automatic*). A stop set by hand stays as set until it is changed again.
   *Trade history* lists every closed trade. *Change* gives one, or the ticked
   ones, the result another stop rule would have made on the real prices, and
   marks them as edited; *Remove* (one trade, or the ticked ones together) takes trades off the history as if they had not been made:
   the balance gives back what each made, or gets back what it lost, and the
   activity log names each one. Trade History itself is read-only. The page
   is not in the menu. The browser keeps only a hash of the password, in an
   httpOnly cookie for 12 hours; changing the password signs everyone out.
   The dashboard needs no account sign-in, only the admin password
   (or a manager's, made there under *Accounts*).
7. **Move to Supabase (once).** Add `SUPABASE_URL` and `SUPABASE_SECRET_KEY`
   (table above) in *Settings → Environment Variables* (all environments)
   and redeploy. **Keep the Blob store connected until the import is done.**
   The first request imports the Blob document into Supabase; the admin
   dashboard then shows *Database: Supabase* and what was imported. Sign in
   as **fahad** with the old site password; make the other accounts on the
   admin dashboard. From then on Blob is only read for that import.

**The update site in this project has no packages.** The `website` service
here is the Shadow OS update page only. The packages it lists, and the
address installed systems take updates from, are published by
`scripts/publish-updates.sh` to its own Vercel project (`shadow-os-updates`)
from the developer's machine. That upload is a separate deployment and does
not read the root `vercel.json`.

**Missed candles are history.** If the bot did not run for longer than 1.5
candles of the chart's interval, it does not enter late. What happened
meanwhile is read as history, as the desktop app does after the computer
sleeps.

**An entry is never bought late.** An entry is traded while its candle is
the one forming, or when the bot's previous look was in that candle at most
a minute and a half ago (the touch came between two looks; a scheduler or a
page in a background tab looks once a minute, give or take some seconds). An entry whose candle
closed before the bot looked again is **missed**: the log says so, the card
says "Missed", and the chart marks the strategy's entry "entry · missed".
Buying it a candle later would be another trade at another price. The
previous look has to be in the entry's own candle: when a rule is changed in
Settings the market is read again by the new rules, and an entry found in a
candle the bot had already looked past is missed too, never bought at the
price now. The strategy's own entry mark is drawn only for a setup that was not traded:
a traded one shows the paper trade's arrow alone, so one trade is never
drawn as two. One position per market at a time, as before.

**A missed entry can be taken afterwards, on the server** (`lib/bot.ts`
`takeMissed()`, `scripts/take-missed.ts`): the trade the bot would have made
had it looked in time, never a trade at the price now. It is placed at the
setup's own entry price and time with its own stop and target, sized by the
account's risk rules, and followed from its entry on the real one-minute
prices since: closed where the price reached its stop or its target first
(the trailing stop moving as it does live), at the minute it did, or left
open for the bot to follow. It is refused when something would have held it
back at its entry (news, the trading hours, a QML against it, its Level 2
broken), when the account was not free on that market and timeframe then or
has traded it since, and for an entry of an earlier day (UTC). The trade's
story, its reasoning, the log and the setup's card say it was taken
afterwards; its alert carries the entry's time, so the MT5 bridge and the
cTrader copier, which never place an old alert, do not place it.
`sudo apexforex take-missed --user <name> --list` shows what is on record as
missed; `--market <symbol>` previews one (a dry run), and `--commit` takes it.

## How it is built

| Path | What |
|---|---|
| `lib/sbt/` | The SBT engine (TypeScript port of `core/sbt.{h,cpp}`) |
| `lib/core/` | Signals and consensus, the risk rules, the paper account (port of `core/signal`, `risk`, `paper`) |
| `lib/ai/` | Indicators, the market snapshot, the prompts and seats, verdict parsing, the NVIDIA client |
| `lib/market/` | Capital.com (connected by the admin), OANDA (token), Kraken (public), demo prices |
| `lib/capital.ts`, `lib/capitalrow.ts` | Capital.com on the admin dashboard: connecting its key, the switch for the whole site, and what is kept of it |
| `lib/bot.ts` | One run of the bot: the candles of every watchlist market → strategy → live entries → paper account; stops and targets of every open position; manual actions |
| `lib/repair.ts` | Stop and target closes at a price the trade never reached after its entry: checked once on one-minute prices and undone |
| `lib/managers.ts`, `lib/powers.ts` | The managers of the admin dashboard: their sign-in, what each may do, and what they did |
| `lib/admin.ts` | The admin dashboard's password (`ADMIN_PASSWORD`) and its cookie; `app/api/admin/` signs in, changes the stops of open trades, and removes closed trades or changes their result; its pages are in `components/admin/` |
| `lib/shutdown.ts` | Ending quickly when the service is stopped (`instrumentation.ts` starts it): requests under way get their whole answer, then kept connections are closed |
| `lib/timer.ts` | The timer that runs the bot with no page open: who may call `/api/tick` (a key known by its SHA-256 in `lib/timer-keys.ts`, or `CRON_SECRET`), and what the pages show of its calls |
| `lib/history.ts` | The price history the strategy reads: at least 5,000 candles from a start kept in the database; a server instance keeps the closed candles and asks only for the newest |
| `lib/lots.ts` | A trade's size in lots, as the log and the tables write it |
| `lib/news.ts` | The economic calendar (read hourly, kept in the database), the markets a release concerns, the window around it |
| `lib/hours.ts` | The trading hours, Pakistan time: no new trade on a currency pair from 22:00, none on any market from 00:00, until 05:00 |
| `lib/db.ts` | The database, one account at a time (`asUser`): Supabase when configured (with the one-time import from Blob), else one JSON document (a file, or Vercel Blob); settings, the paper account and the bot's state, the activity log, the equity curve, reviews, the desk's conversation, the accounts; a lock so runs never overlap |
| `lib/supabase.ts`, `supabase/schemas/bot.sql` | The Supabase tables and their queries (server only, the secret key) |
| `lib/accounts.ts`, `lib/auth.ts`, `lib/session.ts` | Accounts (scrypt passwords, made by the admin), the signed session cookie, and the API running as the signed-in account |
| `lib/settings.ts` | Every setting with the desktop's defaults and ranges |
| `lib/edittrade.ts`, `lib/edited.ts` | A closed trade's result worked out again with another stop rule, and the mark it then carries |
| `lib/report.ts` | A trade's story and the CSV report |
| `app/api/*` | `state`, `candles`, `settings`, `action`, `trades/[id]`, `report`, `review`, `desk`, `models`, `tick`, `login` (served under `/trading/api/…`) |
| `lib/base.ts` | Where the app is mounted (`/trading`) |
| `app/(app)/*` | The pages |
| `components/Shell.tsx` | The frame of every page: the pages at the left in groups (icons only on a narrow window, a bar at the bottom on a phone), the header with the page's name, whether prices come, the clock and the account menu, the running disclaimer, the watchlist's prices (every page but Live) and the status bar |
| `components/Watchlist.tsx`, `components/ui.tsx` | The watchlist on the Live page (price, change today, what the bot has on each market; a click charts it), and the shared parts: panels, key figures, the market and interval controls, switches, number fields |
| `app/globals.css` | The look: a plain business dashboard in the academy's navy and gold, as the admin dashboard: flat panels and thin lines, gold only for what is chosen or pressed, green and red only for money and state, IBM Plex Sans with digits of one width (JetBrains Mono for code; both bundled). Nothing moves on its own but the disclaimer and a loading mark |
| `components/Chart.tsx` | The strategy chart; its header shows the candle's values, the time the newest candle has left (also under the price on the price scale) and Reset view; right-click: reset the view (Alt+R), go to the newest candle, copy the price |
| `components/replay.ts`, `components/ReplayBar.tsx`, `lib/replay.ts` | Bar replay, as on TradingView: *Replay* in the chart's header, a click on a candle (or a date, the first day there is, a random candle) and the chart goes back to that moment; play and pause (Shift+↓), one candle forward (Shift+→), nine speeds from 10 candles a second to one in ten seconds, *Real time*, and the last session of a market can be continued. Several timeframes on the page replay the same moment (or one chart alone). The setups are the ones the account's own rules saw at each candle (`/api/replay`), and the trades stand as they did then: nothing of the later candles shows. Every setup that became a trade by the rules is drawn from its entry candle on, entry to TP green and entry to SL red, and its end (TP or SL, its own levels: no break-even or trailing stop, no trading hours or news) once that candle is shown; a dashed box is one the account did not trade, a solid one its own trade. Before the entry the planned SL shows The bot, its trades and the quotes go on in real time |
| `parity/` | The differential test against the C++ engine |
| `tests/` | Vitest: the ported C++ unit tests and fixture-based parity |

**Why the bot reads 5,000 candles, always from the same one.** The models
trade the external structure, and a reading that starts inside a larger
structure takes the first highs and lows it meets for the structure itself.
Measured on real candles (EUR/USD and gold, 1m to 15m, 40,000 candles each),
a reading of only the newest 1,000 candles had another structure in force
than a reading of the whole history at 12 to 30 % of the moments (720
candles: 17 to 35 %; 3,000: 1 to 3 %; 5,000: none). Each difference is a
setup the market made that the bot did not see, or one it saw that was not
there; and because the 1,000 candles moved on with every run, the structure
could change from one run to the next. So `lib/history.ts` reads at least
5,000 candles and keeps the time of the first one in the database: every run
and every server instance reads from that candle. The start moves forward
only when more than 7,000 candles follow it. Kraken keeps only the newest
720 candles of an interval and has no older ones to give: there a server
instance keeps what it has seen, and a new instance starts from the 720 it
gets, so OANDA or Capital.com is the service to use for the same reading everywhere.

**A serverless function may keep nothing between requests.** A new server
instance reads the whole history once and replays it; one that has read a
market before keeps the closed candles and the strategy's reading of them,
asks the price service only for the candles since, and reads the forming
candle on a copy (at most three markets are read at a time). The same
candles from the same start give the same result either way; a test compares
the two candle by candle. Candles that closed before the bot first looked at
the market, or during a gap, count as history. What was already handled
stays in the JSON database: traded setups, the log, the account.

**When the market makes a model and the bot does not trade it**, the
activity log says why. The reasons, most common first: the bot was not
running (no page open and no scheduler: what happens meanwhile is history;
or the entry's candle closed before the next look: *missed*); the shared
validation, when switched on, said WAIT (a momentum shift, or no valid impulse-correction at
Level 2); a newer break of structure replaced the structure before its
retest; the account's limits (one trade per chart, on whichever timeframe, the number of open
positions, the daily loss limit, the drawdown halt); news (*Not traded*); the
strategy timeframe is not the chart's (*Settings → Strategy timeframe*: each
browser trades its own); or the prices are another feed's than the chart you
compare with (Kraken's gold token is not spot gold).
