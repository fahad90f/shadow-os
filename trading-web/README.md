# Shadow Trading on the web

The Shadow Trading assistant of Shadow OS as a website: **Next.js (React +
TypeScript)** with **one JSON document** as its database (no database
server), ready to host on **Vercel**. On Vercel the JSON is kept permanently in
the project's own **Vercel Blob** storage.

- **The strategy:** SBT Models 1–5, 7A, 7B, 8A, 8B, 9 and 10, run behind one
  shared structure validation:
  1. the momentum shift;
  2. the break of structure;
  3. the impulse-correction (1 + 1, 2 + 2 or the inside bar);
  4. HH/HL.

  **The entry:** the trade opens the moment the price touches the zone's
  near edge (a buy: the top of the demand zone; a sell: the bottom of the
  supply zone), on live prices, without waiting for a candle to close in
  the zone (*Settings → Enter on the first touch of the zone*; off: a candle
  closes inside the zone and the trade opens at the next open). Models 9 and
  10 keep their own rule, a close back in the area.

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
- **Pages:** the same as the desktop app:
  - *Live Trading*: chart, watchlist, SBT signal, risk rules, positions.
  - *AI Analysis*: the team's review, the shared validation, the activity log.
  - *AI Desk*: a chat with an analyst that sees the live market.
  - *Trade History*: every trade's full story on a click, and a CSV export.
  - *Portfolio*: the equity curve and a reset button.
  - *Risk Manager*, *Model Panel*, *Settings* and *About*.

It is a paper account only: no real orders go anywhere, and nothing here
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

- **OANDA:** set `OANDA_TOKEN` in `.env.local` to get gold (XAU/USD), silver,
  the dollar pairs, NAS100, US30 and USOIL from OANDA.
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
   together **every 30 minutes** when something changed
   (`DATABASE_SAVE_MINUTES`). *Settings → Database* shows when it was last
   saved and has a *Save now* button. If a server instance stops between two
   saves, the log lines and curve points of those minutes are lost; trades
   and settings never are. With the bot running all day the saves stay near
   1,500 a month; set `DATABASE_SAVE_MINUTES` higher if you also chat on the
   AI Desk a lot, or lower on a paid plan.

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
   | `APP_PASSWORD` | **Advised.** Protects every page and API of `/trading`; without it, anyone with the address can use the app |
   | `CRON_SECRET` | For a scheduler, see step 5 |
   | `BLOB_READ_WRITE_TOKEN` | Set by Vercel when you connect a Blob store (step 2): the permanent database |
   | `DATABASE_SAVE_MINUTES` | How often the log and the scan state are saved to Blob (30) |

   Keys and tokens stay on the server: they are never sent to the browser,
   written to the database or logged.
4. **Deploy.** Open `https://<your-project>.vercel.app/trading`.
5. **Keep the bot running without a page open (optional).** The bot runs
   while a page of the app is open, about every 8 seconds (in a background
   tab about every 30 seconds, or once a minute when the browser slows it
   down; not at all while the computer sleeps or the browser is closed). To keep it
   running with no page open, call `/trading/api/tick` from a scheduler about
   every minute, for example with cron-job.org:

   ```
   GET https://<your-project>.vercel.app/trading/api/tick?secret=<CRON_SECRET>
   ```

   Vercel's own cron jobs run only once a day on the Hobby plan; on Pro you
   can add this to the root `vercel.json`:

   ```json
   { "crons": [{ "path": "/trading/api/tick", "schedule": "* * * * *" }] }
   ```

   Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` by itself.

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
a minute ago (the touch came between two looks). An entry whose candle
closed before the bot looked again is **missed**: the log says so, the card
says "Missed", and the chart marks the strategy's entry "entry · missed".
Buying it a candle later would be another trade at another price. The
strategy's own entry mark is drawn only for a setup that was not traded:
a traded one shows the paper trade's arrow alone, so one trade is never
drawn as two. One position per market at a time, as before.

## How it is built

| Path | What |
|---|---|
| `lib/sbt/` | The SBT engine (TypeScript port of `core/sbt.{h,cpp}`) |
| `lib/core/` | Signals and consensus, the risk rules, the paper account (port of `core/signal`, `risk`, `paper`) |
| `lib/ai/` | Indicators, the market snapshot, the prompts and seats, verdict parsing, the NVIDIA client |
| `lib/market/` | OANDA (token), Kraken (public), demo prices |
| `lib/bot.ts` | One run of the bot: the candles of every watchlist market → strategy → live entries → paper account; stops and targets of every open position; manual actions |
| `lib/db.ts` | The JSON database (a file on your computer, Vercel Blob on Vercel): settings, the account and the bot's state, the activity log, the equity curve, reviews, the desk's conversation; a lock so runs never overlap |
| `lib/settings.ts` | Every setting with the desktop's defaults and ranges |
| `lib/report.ts` | A trade's story and the CSV report |
| `app/api/*` | `state`, `candles`, `settings`, `action`, `trades/[id]`, `report`, `review`, `desk`, `models`, `tick`, `login` (served under `/trading/api/…`) |
| `lib/base.ts` | Where the app is mounted (`/trading`) |
| `app/(app)/*` | The pages |
| `parity/` | The differential test against the C++ engine |
| `tests/` | Vitest: the ported C++ unit tests and fixture-based parity |

**Each request replays the candles.** A serverless function keeps nothing
between requests, so every bot run replays the last 1,000 candles of each
watchlist market (Kraken keeps 720; at most three markets are read at a
time). Candles that closed before the bot first looked at the market,
or during a gap, count as history. What was already handled stays in the
JSON database: traded setups, the log, the account.
