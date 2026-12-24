// SPDX-License-Identifier: GPL-3.0-or-later
//
// An honest paper backtest of the SBT strategy over real past prices.
//
// It builds a track record for one account (e.g. `fahadd`) by replaying the
// last N days of real candles through the SAME engine the live bot uses and
// filling the trades it genuinely would have taken, on the SAME paper account
// arithmetic (fees, slippage, risk-per-trade sizing, trailing stop). Nothing
// is invented: every win and loss is what the strategy would have made on the
// prices that actually printed. The result is written to the account's own
// history, exactly as the live bot writes it, so the website shows it like any
// other paper account. Each trade is marked "[Backtest]" in its reasoning and
// a log line records that the history is simulated.
//
// It reuses, unchanged:
//   - lib/sbt Engine (the parity-locked SBT core): every entry, its levels and
//     its outcome are the engine's own decisions;
//   - lib/core PaperAccount.open / onPriceFor: the real fill, fee, slippage and
//     P&L arithmetic;
//   - lib/bot weigh / frameView / riskSettings: the real risk sizing and gates
//     (risk-per-trade %, reward/risk minimum, max open positions, cooldown,
//     daily-loss and drawdown halts);
//   - lib/trail startTrail / trailStop / moveStop: the real trailing stop;
//   - lib/hours hoursHold: the real Pakistan-time trading-hours filter;
//   - the account's real market source (OANDA on the VPS) for the prices.
//
// What it does NOT model, so that the number is never overstated as a promise:
//   - the economic-news hold (we have no historical calendar): a few entries
//     the live bot would have held back around news are taken here instead;
//   - the QML conflict filter: likewise can only have removed trades;
//   - the intra-bar path: positions are checked on the strategy's own
//     timeframe candles, and where one bar touches both the stop and the
//     target the STOP is assumed first — the same cautious rule the live
//     engine already uses. This is a standard backtest limitation.
//
// Run it ON THE SERVER, where DATABASE_URL and the OANDA token are in the
// environment (see `apexforex backtest`). It cannot reach the socket-only
// database or the broker token from anywhere else.
//
//   npx tsx scripts/backtest.ts --user fahadd --copy-from fahad --days 365
//   npx tsx scripts/backtest.ts --user fahadd --copy-from fahad --days 365 --commit
//
// To compare a strategy rule on and off over the same prices, run it twice
// (dry runs) with --sbt <setting>=<value>, e.g. --sbt pd_first_test=false.
// --risk <setting>=<value> changes a risk setting for the run the same way
// (e.g. --risk risk_per_trade_pct=0.25 --risk max_drawdown_pct=50, so that a
// halt does not cut the window short), and --trades-csv <file> writes every
// trade (its model, levels, result and R) to compare two runs trade by trade.
//
// Without --commit it changes nothing and only prints the summary (a dry run).

import { accountCreate, accountGet, addEquity, asUser, clearEquity, log, setJson } from "../lib/db";
import { accountExists } from "../lib/accounts";
import fs from "node:fs";
import { loadSettings, RISK_RANGES, saveSettings, SBT_RANGES, type Settings } from "../lib/settings";
import {
  frameView, marketKey, onMarket, otherFramesOnly, positionOnFrame, riskSettings,
  scanList, signalFor, stopCheckPrice, usdRateOf, weigh,
} from "../lib/bot";
import { sbtRules } from "../lib/bot";
import { makePaperSettings, moveValue, PaperAccount } from "../lib/core";
import { accountViewOf, drawdownReached } from "../lib/core/risk";
import { Action, rewardRisk } from "../lib/core/signal";
import { Engine, modelLabel, type Event as SbtEvent } from "../lib/sbt";
import { moveStop, nextStop, relabel, startTrail, type Trail } from "../lib/trail";
import { hoursHold } from "../lib/hours";
import { intervalMs, inverseOf, sourceFor, type Candle } from "../lib/market";

// ---- arguments -----------------------------------------------------------------

interface Args {
  user: string;
  copyFrom: string;
  days: number;
  warmup: number;
  commit: boolean;
  source: string;
  interval: string;
  balance: number;
  trailR: number | null; // null: keep the account's own setting
  sbt: string[]; // "setting=value": strategy settings changed for this run
  risk: string[]; // "setting=value": risk settings changed for this run
  tradesCsv: string; // a file for the list of trades ("": none)
}

function parseArgs(argv: string[]): Args {
  const a: Args = { user: "", copyFrom: "", days: 365, warmup: 3000, commit: false, source: "", interval: "", balance: 0, trailR: null, sbt: [], risk: [], tradesCsv: "" };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i] ?? "";
    if (k === "--user") a.user = next();
    else if (k === "--copy-from") a.copyFrom = next();
    else if (k === "--days") a.days = Math.max(1, Math.floor(Number(next()) || 0));
    else if (k === "--warmup") a.warmup = Math.max(0, Math.floor(Number(next()) || 0));
    else if (k === "--commit") a.commit = true;
    else if (k === "--source") a.source = next();
    else if (k === "--interval") a.interval = next();
    else if (k === "--balance") a.balance = Math.max(0, Number(next()) || 0);
    // Try a different trailing stop WITHOUT changing the account's live settings
    // (0 = off, 1.5 = widen to 1.5R). The run uses it; nothing is saved to the
    // account's settings. Whatever you commit, run the same value on the live
    // bot so the history honestly previews what it will actually do.
    else if (k === "--trail-r") { const n = Number(next()); if (!Number.isFinite(n) || n < 0) throw new Error("--trail-r needs a number ≥ 0 (0 turns the trailing stop off)."); a.trailR = n; }
    // Try a strategy rule on or off (or another value) for this run, e.g.
    // --sbt pd_first_test=false; repeat it for more than one setting. As with
    // --trail-r, the account's live settings change only with --commit.
    else if (k === "--sbt") a.sbt.push(next());
    // The same for a risk setting, e.g. --risk risk_per_trade_pct=0.25.
    else if (k === "--risk") a.risk.push(next());
    // Every trade of the run as CSV (written on a dry run too: it is a file, not the account).
    else if (k === "--trades-csv") a.tradesCsv = next();
    else throw new Error(`Unknown argument: ${k}`);
  }
  if (!a.user) throw new Error("--user <name> is required (the account to fill, e.g. fahadd).");
  return a;
}

// ---- candles: page back far enough to cover the window + warmup ----------------

async function fetchCandles(source: string, symbol: string, interval: string, oldest: number): Promise<Candle[]> {
  const src = sourceFor(source as Parameters<typeof sourceFor>[0]);
  const step = intervalMs(interval);
  const out: Candle[] = [];
  let before = Date.now();
  // Native intervals (5m, 15m) return at most 5,000 candles a call, so page by
  // `before` until we reach `oldest` or the service runs out of history.
  for (let guard = 0; guard < 400; guard++) {
    const page = (await src.candles(symbol, interval, 5000, before)).filter((c) => c.closed);
    const older = page.filter((c) => c.openTime < before);
    if (!older.length) break;
    out.unshift(...older);
    before = older[0].openTime;
    if (before <= oldest) break;
    if (older.length < 10) break; // effectively exhausted
    await sleep(120); // be gentle on the broker API
  }
  // De-dup and sort (paging can overlap a candle at the seam).
  const seen = new Map<number, Candle>();
  for (const c of out) if (c.openTime >= oldest - step) seen.set(c.openTime, c);
  return [...seen.values()].sort((x, y) => x.openTime - y.openTime);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- the backtest of one account -----------------------------------------------

interface Market {
  m: Settings;
  engine: Engine;
  live: Candle[]; // candles in the tradeable window, oldest first
  traded: Set<string>;
  usdRate: number;
  order: number;
}

interface MergeItem { sym: string; candle: Candle; closeAt: number; order: number }

async function runBacktest(settings: Settings, args: Args): Promise<{ account: PaperAccount; halted: boolean; firstAt: number; lastAt: number; markets: string[]; opened: Map<number, Opened> }> {
  const step = intervalMs(settings.interval);
  const now = Date.now();
  const windowStart = now - args.days * 86_400_000;
  const warmupMs = args.warmup * step;
  const oldest = windowStart - warmupMs;
  const list = scanList(settings);

  const account = new PaperAccount(makePaperSettings({
    startingBalance: args.balance > 0 ? args.balance : settings.paper.starting_balance,
    feePct: settings.paper.fee_pct,
    slippagePct: settings.paper.slippage_pct,
    leverage: settings.paper.leverage,
  }));

  const markets: Market[] = [];
  let order = 0;
  for (const symbol of list) {
    const m = onMarket(settings, symbol);
    process.stderr.write(`  reading ${symbol} ${settings.interval} …`);
    let candles: Candle[];
    try {
      candles = await fetchCandles(settings.source, symbol, settings.interval, oldest);
    } catch (e) {
      process.stderr.write(` skipped (${(e as Error).message})\n`);
      continue;
    }
    if (candles.length < args.warmup + 50) {
      process.stderr.write(` skipped (only ${candles.length} candles)\n`);
      continue;
    }
    const usdRate = await usdRateOf(m, symbol).catch(() => 0);
    if (!(usdRate > 0)) {
      process.stderr.write(` skipped (no USD rate)\n`);
      continue;
    }
    // Warm the engine up on the history before the tradeable window.
    const engine = new Engine(sbtRules(m));
    engine.setIdPrefix(`${marketKey(m)}:`);
    const live: Candle[] = [];
    for (const c of candles) {
      const liveNow = c.openTime + step > windowStart;
      if (liveNow) { live.push(c); continue; }
      engine.setLive(false);
      engine.close(c);
    }
    process.stderr.write(` ${candles.length} candles, ${live.length} in window\n`);
    markets.push({ m, engine, live, traded: new Set(), usdRate, order: order++ });
  }
  if (!markets.length) throw new Error("No market had enough history to back-test.");

  // One shared timeline across every market, oldest first (ties: watchlist order).
  const bySym = new Map<string, Market>();
  const merged: MergeItem[] = [];
  for (const M of markets) {
    bySym.set(M.m.symbol, M);
    for (const c of M.live) merged.push({ sym: M.m.symbol, candle: c, closeAt: c.openTime + step, order: M.order });
  }
  merged.sort((a, b) => (a.candle.openTime - b.candle.openTime) || (a.order - b.order));

  const trails: Record<number, Trail> = {};
  const opened = new Map<number, Opened>(); // each trade as it opened (the stop moves later)
  const trailR = settings.risk.trail_r;
  const bePct = settings.risk.breakeven_pct;
  const costPct = 2 * settings.paper.fee_pct + settings.paper.slippage_pct;
  let halted = false;

  const markHalt = (sym: string, at: number) => {
    if (halted) return;
    if (drawdownReached(accountViewOf(account, sym, at, { halted }), riskSettings(settings))) halted = true;
  };

  // Follow one open position for one candle: the same order as the live bot —
  // the stop at the price it stood, then the bar's extremes may trail it.
  const manage = (M: Market, c: Candle, at: number) => {
    const p = positionOnFrame(account, M.m.symbol, M.m.interval);
    if (!p) return;
    const minute = { open: c.open, last: c.close, high: c.high, low: c.low };
    const trail = trails[p.id] ?? startTrail(p) ?? undefined;
    if (trail) trails[p.id] = trail;
    const stop = p.stop;
    const closed = account.onPriceFor(p.id, stopCheckPrice(p.isLong, stop, minute), minute.high, minute.low, at);
    if (closed.length) {
      for (const t of closed) {
        const moved = trail && trail.locked >= 0 && t.reason === "stop_loss";
        if (moved && relabel(account, t.id, trail!.locked > 0 ? "trailing_stop" : "break_even"))
          t.reason = trail!.locked > 0 ? "trailing_stop" : "break_even";
      }
      delete trails[p.id];
      markHalt(M.m.symbol, at);
      return;
    }
    if (!trail || !(trailR > 0 || bePct > 0)) return;
    const stepMove = nextStop(p, stop, trail, minute.high, minute.low, { trailR, bePct }, costPct);
    if (stepMove.stop === stop) return;
    const note = stepMove.event === "locked" ? `Trailing stop: +${trail.locked}R locked`
      : stepMove.event === "break-even" ? `Break-even: ${bePct}% of the way to the target, the stop moved to the entry` : "";
    moveStop(account, p.id, stepMove.stop, trail.first, at, note);
  };

  let firstAt = 0;
  let lastAt = 0;
  for (const item of merged) {
    const M = bySym.get(item.sym)!;
    const c = item.candle;
    const at = item.closeAt;
    if (!firstAt) firstAt = c.openTime;
    lastAt = at;

    // A new UTC day starts the daily loss limit afresh, as every run of the
    // live bot does (afterAccountChange). Without it the day only changed
    // when a position was followed or opened: after a day that reached the
    // limit with nothing left open, no day ever started again, and the rest
    // of the window went untraded.
    account.mark(at);

    // 1) follow the open position (if any) through this bar
    manage(M, c, at);

    // 2) step the engine with this closed bar
    M.engine.setLive(true);
    const events: SbtEvent[] = M.engine.close(c);

    // 3) take the entries it produced on live prices
    for (const e of events) {
      if (e.kind !== "entered" || !e.live) continue;
      const s = e.setup;
      if (s.historical || M.traded.has(s.id)) continue;
      M.traded.add(s.id);
      if (hoursHold(M.m.symbol, M.m.hours, at)) continue;
      const signal = signalFor(M.engine, s);
      if (signal.action === Action.Hold) continue;
      signal.entry = s.entry > 0 ? s.entry : signal.entry;
      signal.rewardRisk = rewardRisk(signal.action, signal.entry, signal.stop, signal.takeProfit);
      signal.reasoning = `[Backtest] [SBT Model ${modelLabel(s.model)}] ${signal.reasoning}`;

      let opposite = positionOnFrame(account, M.m.symbol, M.m.interval);
      if (opposite && opposite.isLong === (signal.action === Action.Buy)) opposite = null;
      const view = frameView(account, M.m, at, halted);
      if (opposite) { view.positionOnSymbol = false; view.openPositions = Math.max(0, view.openPositions - 1); }
      let decision = weigh(signal, view, M.m, at);
      if (decision.allowed && opposite) {
        account.close(opposite.id, signal.entry, at, "signal_flip");
        delete trails[opposite.id];
        decision = weigh(signal, frameView(account, M.m, at, halted), M.m, at);
      }
      if (!decision.allowed) continue;
      const result = account.open(
        M.m.symbol, signal.action === Action.Buy, decision.quantity, signal.entry, signal.stop, signal.takeProfit,
        at, signal.confidence, signal.lead, signal.reasoning, inverseOf(M.m.symbol),
        otherFramesOnly(account, M.m.symbol, M.m.interval),
      );
      if (!result.ok) continue;
      account.describe(result.position.id, M.m.interval, JSON.stringify({ model: s.model, direction: s.direction, backtest: true }));
      opened.set(result.position.id, {
        model: s.model, setupId: s.id, waves: s.waves, stop: signal.stop, target: signal.takeProfit,
        risk: Math.abs(moveValue(result.position.inverse, result.position.entry, signal.stop, result.position.quantity)),
      });
      markHalt(M.m.symbol, at);
      // the entry bar's own range may reach the stop or target in the same bar
      manage(M, c, at);
    }
  }

  return { account, halted, firstAt, lastAt, markets: markets.map((M) => M.m.symbol), opened };
}

// A trade as it opened: its model and setup, the stop and target it started
// with, and what it risked at that stop, in the account's currency.
interface Opened { model: number; setupId: string; waves: boolean; stop: number; target: number; risk: number }

// Every trade of the run, oldest first, one line each (--trades-csv).
function tradesCsv(account: PaperAccount, opened: Map<number, Opened>): string {
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
  // five_waves: 1 when the setup's break of structure was a fifth wave's (the 5 waves rule).
  const lines = ["opened_utc,closed_utc,symbol,interval,model,side,entry,stop,target,exit,reason,pnl_usd,risk_usd,r,setup,five_waves"];
  for (const t of account.trades().slice().sort((a, b) => a.openedAt - b.openedAt || a.id - b.id)) {
    const o = opened.get(t.id);
    const r = o && o.risk > 0 ? t.pnl / o.risk : 0;
    lines.push([
      iso(t.openedAt), iso(t.closedAt), t.symbol, t.interval, o ? modelLabel(o.model) : "", t.isLong ? "buy" : "sell",
      t.entry, o ? o.stop : t.stop, o ? o.target : t.takeProfit, t.exit, t.reason, t.pnl.toFixed(2), o ? o.risk.toFixed(2) : "", r.toFixed(3), o ? o.setupId : "", o && o.waves ? 1 : 0,
    ].join(","));
  }
  return lines.join("\n") + "\n";
}

// ---- equity curve from the realized trades --------------------------------------

function equityCurve(account: PaperAccount, start: number, startBalance: number, end: number): { time: number; value: number }[] {
  const trades = account.trades().slice().sort((a, b) => a.closedAt - b.closedAt);
  const points: { time: number; value: number }[] = [{ time: start, value: startBalance }];
  let balance = startBalance;
  for (const t of trades) {
    balance += t.pnl;
    points.push({ time: t.closedAt, value: balance });
  }
  points.push({ time: end, value: account.equity() });
  // Keep the newest 2000 (the store's cap), oldest first.
  return points.slice(-2000);
}

// ---- summary --------------------------------------------------------------------

function fmt(n: number, d = 2): string { return n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); }

function printSummary(account: PaperAccount, firstAt: number, lastAt: number, markets: string[], halted: boolean, startBalance: number): void {
  const s = account.stats();
  const open = account.positionCount();
  console.log("");
  console.log("────────────────────────────────────────────────────────");
  console.log(`  Markets:        ${markets.join(", ")}`);
  console.log(`  Window:         ${new Date(firstAt).toISOString().slice(0, 10)} → ${new Date(lastAt).toISOString().slice(0, 10)}`);
  console.log(`  Starting:       ${fmt(startBalance)} USD`);
  console.log(`  Final balance:  ${fmt(account.balance())} USD   (equity ${fmt(account.equity())})`);
  console.log(`  Net P&L:        ${s.totalPnl >= 0 ? "+" : ""}${fmt(s.totalPnl)} USD   (${fmt((s.totalPnl / startBalance) * 100)} %)`);
  console.log(`  Trades:         ${s.trades}   (wins ${s.wins}, losses ${s.losses}, open ${open})`);
  console.log(`  Win rate:       ${fmt(s.winRatePct, 1)} %`);
  console.log(`  Profit factor:  ${s.profitFactor ? fmt(s.profitFactor) : "—"}`);
  console.log(`  Avg win / loss: +${fmt(s.averageWin)} / -${fmt(s.averageLoss)} USD`);
  console.log(`  Best / worst:   +${fmt(s.bestTrade)} / ${fmt(s.worstTrade)} USD`);
  console.log(`  Max drawdown:   ${fmt(s.maxDrawdownPct, 1)} %${halted ? "   (trading halted by the drawdown limit before the window ended)" : ""}`);
  // The same trades by model, in the models' order: what each one added.
  const byModel = new Map<number, { trades: number; wins: number; pnl: number }>();
  for (const t of account.trades()) {
    let model = 0;
    try { model = Number((JSON.parse(t.setup) as { model?: number }).model) || 0; } catch { /* a trade with no setup noted */ }
    const row = byModel.get(model) ?? { trades: 0, wins: 0, pnl: 0 };
    row.trades += 1;
    if (t.pnl > 0) row.wins += 1;
    row.pnl += t.pnl;
    byModel.set(model, row);
  }
  if (byModel.size) {
    console.log("  By model:       trades   wins   win rate    net P&L (USD)");
    const order = [1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10];
    const rank = (m: number) => (order.includes(m) ? order.indexOf(m) : order.length);
    for (const [model, r] of [...byModel].sort((a, b) => rank(a[0]) - rank(b[0])))
      console.log(`    Model ${(model ? modelLabel(model) : "?").padEnd(3)}     ${String(r.trades).padStart(6)} ${String(r.wins).padStart(6)}   ${fmt((r.wins / r.trades) * 100, 1).padStart(6)} %   ${(r.pnl >= 0 ? "+" : "") + fmt(r.pnl)}`);
  }
  // And by month (UTC, by the day a trade closed): a window with months of
  // no trades at all shows here.
  const byMonth = new Map<string, { trades: number; pnl: number }>();
  for (const t of account.trades()) {
    const month = new Date(t.closedAt).toISOString().slice(0, 7);
    const row = byMonth.get(month) ?? { trades: 0, pnl: 0 };
    row.trades += 1;
    row.pnl += t.pnl;
    byMonth.set(month, row);
  }
  if (byMonth.size) {
    console.log("  By month:       trades    net P&L (USD)");
    for (const [month, r] of [...byMonth].sort((a, b) => a[0].localeCompare(b[0])))
      console.log(`    ${month}       ${String(r.trades).padStart(6)}   ${(r.pnl >= 0 ? "+" : "") + fmt(r.pnl)}`);
  }
  console.log("────────────────────────────────────────────────────────");
}

// ---- strategy settings changed for a run (--sbt setting=value) ---------------------

function applySbt(settings: Settings, pairs: string[]): void {
  const sbt = settings.sbt as unknown as Record<string, unknown>;
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    const key = at > 0 ? pair.slice(0, at) : "";
    const value = pair.slice(at + 1).trim().toLowerCase();
    if (!key || !(key in sbt)) throw new Error(`--sbt: there is no strategy setting "${key || pair}" (write it as on the server, e.g. --sbt pd_first_test=false).`);
    if (typeof sbt[key] === "boolean") {
      if (!["true", "false", "on", "off", "1", "0"].includes(value)) throw new Error(`--sbt ${key} is a switch: give it true or false.`);
      sbt[key] = ["true", "on", "1"].includes(value);
    } else if (typeof sbt[key] === "number") {
      const range = SBT_RANGES[key];
      const n = Number(value);
      if (value === "" || !Number.isFinite(n) || (range && (n < range[0] || n > range[1])))
        throw new Error(`--sbt ${key} needs a number${range ? ` from ${range[0]} to ${range[1]}` : ""}.`);
      sbt[key] = range && range[2] ? Math.floor(n) : n;
    } else if (key === "zone") {
      if (value !== "wick" && value !== "body") throw new Error("--sbt zone is wick or body.");
      sbt[key] = value;
    } else {
      throw new Error(`--sbt cannot set "${key}".`);
    }
  }
  if (pairs.length) console.log(`Strategy settings changed for this run: ${pairs.join(", ")}.`);
}

// ---- risk settings changed for a run (--risk setting=value) ----------------------

function applyRisk(settings: Settings, pairs: string[]): void {
  const risk = settings.risk as unknown as Record<string, number>;
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    const key = at > 0 ? pair.slice(0, at) : "";
    const range = (RISK_RANGES as Record<string, [number, number, boolean]>)[key];
    if (!range) throw new Error(`--risk: there is no risk setting "${key || pair}" (e.g. --risk risk_per_trade_pct=0.5).`);
    const n = Number(pair.slice(at + 1));
    if (pair.slice(at + 1).trim() === "" || !Number.isFinite(n) || n < range[0] || n > range[1])
      throw new Error(`--risk ${key} needs a number from ${range[0]} to ${range[1]}.`);
    risk[key] = range[2] ? Math.floor(n) : n;
  }
  if (pairs.length) console.log(`Risk settings changed for this run: ${pairs.join(", ")}.`);
}

// ---- main -----------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log(`Backtest → ${args.user}${args.copyFrom ? ` (configured like ${args.copyFrom})` : ""}, ${args.days} days${args.commit ? "" : "   [DRY RUN — nothing is written]"}`);

  // 1) clone the login + settings of the source account, if asked.
  let copied: Settings | null = null;
  if (args.copyFrom) {
    const row = await accountGet(args.copyFrom);
    if (!row) throw new Error(`There is no account "${args.copyFrom}" to copy from.`);
    const exists = await accountExists(args.user);
    if (!exists) {
      if (args.commit) {
        const ok = await accountCreate({ username: args.user, passwordHash: row.passwordHash, createdAt: Date.now(), lastLogin: 0 });
        if (!ok) throw new Error(`Could not create "${args.user}".`);
        console.log(`Created account "${args.user}" (same password as ${args.copyFrom}).`);
      } else {
        console.log(`Would create account "${args.user}" (same password as ${args.copyFrom}).`);
      }
    } else {
      console.log(`Account "${args.user}" already exists; its login is left as it is.`);
    }
    copied = await asUser(args.copyFrom, () => loadSettings());
    console.log(`${args.commit ? "Will configure" : "Would configure"} ${args.user} like ${args.copyFrom}.`);
  }

  // 2) the settings the backtest runs with: the source's when copying (so the
  // preview is faithful even on a dry run), otherwise the account's own.
  const settings = copied ?? (await asUser(args.user, () => loadSettings()));
  if (args.source) settings.source = args.source as typeof settings.source;
  if (args.interval) settings.interval = args.interval;
  if (args.trailR !== null) settings.risk.trail_r = args.trailR; // try a different trailing stop
  applySbt(settings, args.sbt); // try a strategy rule on or off
  applyRisk(settings, args.risk); // and a risk setting
  const startBalance = args.balance > 0 ? args.balance : settings.paper.starting_balance;
  console.log(`Strategy: ${settings.interval} on ${settings.source}; risk ${settings.risk.risk_per_trade_pct}% / trade, R/R ≥ ${settings.risk.min_reward_risk}, trail ${settings.risk.trail_r}R, break-even ${settings.risk.breakeven_pct > 0 ? `at ${settings.risk.breakeven_pct}% of the way to the target` : "off"}${args.trailR !== null ? " (overridden for this run)" : ""}.`);

  // 3) run it.
  const { account, halted, firstAt, lastAt, markets, opened } = await runBacktest(settings, args);
  printSummary(account, firstAt, lastAt, markets, halted, startBalance);
  if (args.tradesCsv) {
    fs.writeFileSync(args.tradesCsv, tradesCsv(account, opened));
    console.log(`\nThe ${account.tradeCount()} trades are listed in ${args.tradesCsv}.`);
  }

  // 4) write the history to the account (only with --commit).
  if (!args.commit) {
    console.log("\nDry run: nothing written. Re-run with --commit to save this as the account's history.");
    return;
  }
  await asUser(args.user, async () => {
    // Save the exact settings the history was built on, so the live bot runs
    // the same configuration the record shows (a copied config, or one with a
    // trailing stop we changed here). Nothing is ever written to the source.
    await saveSettings(settings);
    await setJson("account", { account: account.toJSON(), halted, lastCurve: lastAt });
    await clearEquity();
    for (const p of equityCurve(account, firstAt, startBalance, lastAt)) await addEquity(p.time, p.value);
    await log("info", `Simulated history: a ${args.days}-day backtest of the strategy on real past prices (${account.tradeCount()} paper trades, trail ${settings.risk.trail_r}R, break-even ${settings.risk.breakeven_pct > 0 ? `at ${settings.risk.breakeven_pct}% of the way to the target` : "off"}). Not live trading.`, lastAt);
  });
  console.log(`\nSaved ${account.tradeCount()} simulated trades and the equity curve to "${args.user}" (settings applied: ${settings.interval}, trail ${settings.risk.trail_r}R, break-even ${settings.risk.breakeven_pct > 0 ? `at ${settings.risk.breakeven_pct}% of the way to the target` : "off"}). Marked as a backtest.`);
}

main().catch((e) => { console.error(`\nBacktest failed: ${(e as Error).message}`); process.exit(1); });
