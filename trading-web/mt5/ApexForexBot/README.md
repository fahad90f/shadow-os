# Apex Forex Bot for MetaTrader 5

The website's trading bot (trading.apexacademypk.com), whole, inside MT5. It needs no website, bridge or alerts. It reads your broker's candles, runs the same strategy and trades your MT5 account by the same rules.

| File | What it is |
|---|---|
| `ApexForexBot.mq5` | The Expert Advisor: markets and timeframes, entries, orders, the trailing stop, the panel and the chart drawings |
| `Sbt.mqh` | The SBT engine (Models 1-5, 7A, 7B, 8A, 8B, 9, 10), a line-by-line port of the website's engine |
| `Qml.mqh` | The QML filter ("no trade at an opposite QML") and the QML model |
| `Risk.mqh` | The risk rules: one position per market and timeframe, max open positions, daily loss limit, drawdown halt, size by risk per trade |
| `Trail.mqh` | The 1:1 lock and the trailing stop |
| `News.mqh` | No trades around economic news (the same Forex Factory calendar the website reads) |
| `Hours.mqh` | The trading hours, Pakistan time: no new trade on a currency pair from 22:00, none on any market from 00:00, until 05:00 |

## Install

1. In MT5: **File → Open Data Folder → MQL5 → Experts**. Copy this whole `ApexForexBot` folder there.
2. Open `ApexForexBot.mq5` in MetaEditor and press **Compile** (F7). Keep the default x64 target; the AVX2/FMA option can change the last bits of the ATR.
3. **Tools → Options → Expert Advisors**:
   - tick **Allow algorithmic trading**;
   - for the news filter, tick **Allow WebRequest for listed URL** and add `https://nfs.faireconomy.media`. Or set *News calendar* to *MT5's own economic calendar*, which needs no URL.
4. Drag **ApexForexBot** onto **one** chart; one chart runs every market. Under *Inputs*, **Markets** is fahad's list, `XAUUSD,EURUSD,GBPUSD,NAS100`; the bot finds your broker's own names for them (`XAUUSD.m`, `USTEC`) and says which ones the broker does not offer. Empty means the chart's symbol. The timeframe is **5m** (3m and 15m can be turned on). Then turn on **Algo Trading**.
5. **Start on a demo account.** Trading involves risk, and no result is promised.

## What it does, the same as the website

- **History.** It reads at least 5,000 candles of each market and timeframe, always from the same first candle (kept between restarts), to find the present structure. Nothing in the history is traded; only setups made on live prices are.
- **Entries.** An entry is traded at once by the rules alone (there is no AI step), in its own candle or just after it. An entry the bot did not see in time is recorded as missed and never traded late. A setup is traded once, also across restarts.
- **The defaults are your website account fahad's settings**: 5m only, the markets above, at most 5 open positions, the trading hours, and strict impulse-correction off. The shared validation is on (the momentum shift, the break of structure, the impulse-correction, HH/HL), entry waits for the test candle to close (a wick into the zone is the test, wherever the candle closes short of through the zone, and the first test is the price coming back after it left the zone, not the breaking move; for Models 9 and 10 a previous PD array already tested while the leg was still running is mitigated and not traded again; Level 3 follows a new low, a buy a new high, until the zone is tested, and the target is the leg's lowest, a buy its highest, candle body; when a trade closes at its target, the next model on that structure carries on at once, with no cooldown; when it closes at its stop or trailing stop, a market structure shift, the structure ends and no other model takes it; two candles in a row of the other side closing through Level 2 end every setup still pending on the structure), the stop sits just beyond the nearest order block, fair value gap, demand (supply) or swing low (high) that reaches past the zone, the area of 2 is marked at point 2 (the last opposite candle at or before it, out to its wick), the order block of Models 4 and 5 is the highest bullish candle of a sell (the lowest bearish one of a buy), the area of 1 reaches the whole wick (out to the furthest wick beyond Level 1 before the break of structure), and the QML filter is on. If the bot was already on a chart, MT5 keeps that chart's old inputs: remove it and add it again, or set them under *Inputs*.
- **The 5 waves rule** (`InpFiveWaves`) is off by default, as on the website: five waves against the trend end it, and the fifth wave's close beyond wave 3 is the new structure's first break of structure (Level 1 wave 3, Level 2 wave 4), traded by the models. Turn it on only where you want it.
- **Risk:**
  - 1 % of equity at the stop;
  - at most 5 open positions, one per market and timeframe (a setup on 5m and one on 15m are both traded; on a netting account, where MT5 merges a market's trades, one per market). Each timeframe's trades carry their own magic number: the bot's, plus 3, 5 or 15;
  - a 3 % daily loss limit (UTC day);
  - a 20 % drawdown halt, until you press **Resume trading**.

  With the SBT models, an opposite signal on a market closes the open trade first.
- **The trailing stop.** At 1R the stop moves to +1R, then follows the best price 1R behind and never moves back; the target stays. If the broker refuses a stop that close to the price, the bot keeps it itself and closes the trade there.
- **News.** No new trade from 15 minutes before to 15 minutes after medium or high impact news on the market's currencies. Gold, silver, indexes and oil follow USD.
- **Trading hours (Pakistan time, UTC+5 all year).** No new trade on a currency pair (EUR/USD, GBP/USD ...) from 22:00, and none on any market (gold, indexes too) from 00:00, until 05:00: 17:00, 19:00 and 00:00 UTC, whatever your broker's server time. An entry in that time is logged as not traded and never bought later; open trades keep their stop and target. The three times are inputs (*Trading hours*), and the rule can be turned off.
- **On the chart:**
  - a panel with the account, its limits, the news and every market's state;
  - an **Auto trade** switch;
  - the chart market's setup: the zone, Levels 1-3, the BOS, the PD arrays, and the planned entry, stop and target;
  - the trailing stop's next move.

  Every decision is written to the **Experts** tab, like the website's log.

## What is different from the website

- **Prices come from your broker**, so a setup can differ from the website's where the broker's candles differ from the website's price service.
- **Fills, spread and slippage are real.** The website's paper account fills at the candle price.
- **No AI desk or AI review**: those run on the website.
- **Stops are executed by the broker in real time.** The trailing stop moves on ticks. The website follows trades on one-minute candles.

## Strategy Tester

The news filter is off in the tester, because MT5 allows no WebRequest there. Use **Every tick** or **1 minute OHLC**. With *Open prices only*, the gaps between ticks are longer than the bot's late-entry window, so entries read as missed.

## How it was checked

There is no MQL5 compiler in the build environment, so the MQL5 code is compiled as C++, with only the syntax rewritten, and run against the website's code:

- `npm run parity:mql`: the engine against the C++ reference engine, on 11,030 scenarios (real gold candles and random ones), every output identical. It also matches the website's TypeScript engine with the website's own options on (the far-edge stop and the others), and once more with the 5 waves rule on top of them (2,401 breaks of structure by a fifth wave in those scenarios).
- `npm run parity:mql-modules`: the QML filter and model, the trailing stop, the news calendar and the risk rules, against the website's TypeScript on the same inputs.
- `npm run parity:mql-ea`: the whole EA compiles against declarations of the MT5 API with MQL5's signatures.

MetaEditor is the final check. If it reports an error, send it and it gets fixed.
