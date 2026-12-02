# Shadow Trading on the web

The Shadow Trading assistant of Shadow OS as a website: **Next.js (React +
TypeScript)** with a **SQLite** database, ready to host on **Vercel** for
testing.

- **The strategy:** SBT Models 1–5, 7A, 7B, 8A, 8B, 9 and 10, run behind one
  shared structure validation:
  1. the momentum shift;
  2. the break of structure;
  3. the impulse-correction (1 + 1, 2 + 2 or the inside bar);
  4. HH/HL.

  **The hand-over:** when a setup of Models 2, 3, 4 or 5 is invalidated, its
  structure carries on as SBT Model 1 (the Level 2 zone) automatically, if
  Model 1's own rules still allow it. (Behind Model 4, Model 1 is held back
  and follows the market; it is armed when Model 4 is invalidated, or takes
  the retest at once when that candle closes in the Level 2 zone.) Models
  7A, 7B, 8A, 8B, 9 and 10 are never handed on: invalidated, the model is
  closed and waits for the market to make a new structure. The activity log
  says which.

  `lib/sbt/` is a line-for-line port of the desktop engine
  (`applications/trading/core/sbt.cpp`). `parity/` runs both engines on the
  same candles and compares every event, setup and number.
- **Every market in the watchlist is scanned:** the bot runs the strategy on
  every market of the watchlist (on the chart's interval), not only the one on
  the chart. An entry on any of them is traded without its chart being open,
  and the watchlist shows what the bot found on each market.
- **No AI before a trade:** a setup made on live prices is placed on the paper
  account at once, by the rules alone, when *Auto trade* is on. There is no AI
  confirmation and no confidence or reward/risk minimum. The AI team (NVIDIA's
  hosted models) reviews a setup only when you press *Review setup now*. Its
  view is shown only.
- **Exits:** a buy's stop loss sits at its **previous demand** and a sell's at
  its **previous supply**, just beyond the setup's zone. The take profit is
  **Level 3**. Fixed distances in pips are an option, off by default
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
`data/shadow-trading.db`, a plain SQLite file.

- **OANDA:** set `OANDA_TOKEN` in `.env.local` to get gold (XAU/USD), silver
  and the dollar pairs from OANDA.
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
2. **Add a database that persists.** A serverless function's disk is
   temporary, so an SQLite *file* is lost whenever the instance stops. Use
   Turso, which is hosted SQLite with a free tier:

   ```bash
   turso db create shadow-trading
   ```
   ```bash
   turso db show shadow-trading --url
   ```
   ```bash
   turso db tokens create shadow-trading
   ```

   Then add `DATABASE_URL` (the `libsql://…` URL) and `DATABASE_AUTH_TOKEN`
   under *Settings → Environment Variables*. The tables are created on the
   first request.

   Without these two variables the app still works, with the database in
   `/tmp`. The paper account and settings then last only as long as the
   instance, and the app says so on every page.
3. **Set the other variables.** All are optional. The project's variables
   reach both services; only the trading app reads these:

   | Variable | What it does |
   |---|---|
   | `OANDA_TOKEN`, `OANDA_ACCOUNT` (`practice` or `live`) | Prices from OANDA |
   | `NVIDIA_API_KEY` | The AI review and the AI Desk |
   | `APP_PASSWORD` | **Advised.** Protects every page and API of `/trading`; without it, anyone with the address can use the app |
   | `CRON_SECRET` | For a scheduler, see step 5 |

   Keys and tokens stay on the server: they are never sent to the browser,
   written to the database or logged.
4. **Deploy.** Open `https://<your-project>.vercel.app/trading`.
5. **Keep the bot running without a page open (optional).** The bot runs
   while a page of the app is open, about every 8 seconds. To keep it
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

## How it is built

| Path | What |
|---|---|
| `lib/sbt/` | The SBT engine (TypeScript port of `core/sbt.{h,cpp}`) |
| `lib/core/` | Signals and consensus, the risk rules, the paper account (port of `core/signal`, `risk`, `paper`) |
| `lib/ai/` | Indicators, the market snapshot, the prompts and seats, verdict parsing, the NVIDIA client |
| `lib/market/` | OANDA (token), Kraken (public), demo prices |
| `lib/bot.ts` | One run of the bot: the candles of every watchlist market → strategy → live entries → paper account; stops and targets of every open position; manual actions |
| `lib/db.ts` | SQLite through `@libsql/client` (file or Turso), the activity log, a lock so runs never overlap |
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
or during a gap, count as history. What was already handled stays in SQLite:
traded setups, the log, the account.
