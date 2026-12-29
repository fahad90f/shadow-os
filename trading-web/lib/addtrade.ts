// SPDX-License-Identifier: GPL-3.0-or-later
// A trade another account of the site made, added to this account's history
// because its owner asks for it (scripts/add-trade.ts): the bot did not take it
// here. It is that trade, not a new one: the same entry, exit, times and stop
// moves; only the size is this account's own (its balance and its risk per
// trade). It is marked everywhere as added by hand: in the trade's story, the
// log and the setup's record, with the reason on record why the bot had not
// taken it. No alert is sent: nothing is placed at a broker for it. The
// account's risk rules hold for it too; only its daily loss limit can be passed
// over ('overDailyLimit'), when the owner says so, and that is on record.
import { Action, makeSignal, PaperAccount, rewardRisk, type Position, type Trade } from "./core";
import { log, withLock } from "./db";
import { usdRateOfSetup } from "./alerts";
import { afterAccountChange, forDevice, accountView, loadAccount, marketState, onMarket, saveMarketState, scanList, tradeOn, weigh } from "./bot";
import { lotText } from "./lots";
import { displayName, inverseOf, lotUnits } from "./market";
import { modelOfReasoning } from "./report";
import { loadSettings } from "./settings";

export interface Added {
  symbol: string;
  interval: string;
  model: string;
  side: "BUY" | "SELL";
  entry: number;
  exit: number;
  openedAt: number;
  closedAt: number;
  reason: string;
  lots: string;
  quantity: number;
  riskAmount: number;
  pnl: number;
  balanceBefore: number;
  balanceAfter: number;
  overLimit: string; // the daily loss limit the owner had this trade added over ("" none)
  why: string; // the setup's record on this account: why the bot had not taken it ("" none)
  tradeId: number;
  committed: boolean;
}

const num = (x: number) => +x.toPrecision(8);
const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** The trades an account opened today (UTC): the closed ones as they closed, and the ones still open. */
export function openedToday(account: PaperAccount, now: number): { closed: Trade[]; open: Position[] } {
  const today = (x: { openedAt: number }) => PaperAccount.dayNumber(x.openedAt) === PaperAccount.dayNumber(now);
  return { closed: account.trades().filter(today).sort((a, b) => a.closedAt - b.closedAt), open: account.positions().filter(today) };
}

/** A trade closed at its first stop, but past it: what it lost, in times its risk (0: at the stop, or closed otherwise). */
export function pastStop(t: Trade): number {
  const risk = t.isLong ? t.entry - t.stop : t.stop - t.entry;
  const lost = t.isLong ? t.entry - t.exit : t.exit - t.entry;
  return t.reason === "stop_loss" && risk > 0 && lost > risk * (1 + 1e-9) ? lost / risk : 0;
}

export async function addTrade(t: Trade, from: string, commit = false, overDailyLimit = false): Promise<{ error: string; added: Added | null }> {
  const refuse = (error: string) => ({ error, added: null as Added | null });
  const result = await withLock("tick", 55_000, async () => {
    const now = Date.now();
    const base = forDevice(await loadSettings(), t.interval);
    const name = `${displayName(t.symbol)} ${t.interval}`;
    if (base.interval !== t.interval) return refuse(`This account does not trade the ${t.interval} timeframe.`);
    if (!scanList(base).includes(t.symbol)) return refuse(`${displayName(t.symbol)} is not on this account's watchlist.`);
    if (!(t.closedAt > t.openedAt) || t.closedAt > now) return refuse("Only a closed trade can be added.");
    if (PaperAccount.dayNumber(t.openedAt) !== PaperAccount.dayNumber(now)) return refuse(`That trade was opened on ${utc(t.openedAt)}: only one of today (UTC) can be added, sized by the account as it is.`);
    const settings = onMarket(base, t.symbol);
    const acc = await loadAccount(settings);
    // One trade per chart (lib/bot.ts), whichever timeframe: none on this market at the same time.
    const open = acc.account.positions().find((x) => x.symbol === t.symbol && x.openedAt < t.closedAt);
    if (open) return refuse(`The account was in a trade on ${tradeOn(open)} then (position ${open.id}, since ${utc(open.openedAt)}). One trade per chart.`);
    const other = acc.account.trades().find((x) => x.symbol === t.symbol && x.openedAt < t.closedAt && x.closedAt > t.openedAt);
    if (other) return refuse(`The account was in a trade on ${tradeOn(other)} then (trade ${other.id}, ${utc(other.openedAt)} to ${utc(other.closedAt)}). One trade per chart.`);

    let story: Record<string, unknown> = {};
    try { story = (JSON.parse(t.setup || "{}") as Record<string, unknown>) ?? {}; } catch { story = {}; }
    const setupId = String(story.setupId ?? "");
    const state = setupId ? await marketState(settings) : null;
    const why = state?.outcomes[setupId] ?? "";
    const firstStop = Number(story.firstStop) > 0 ? Number(story.firstStop) : t.stop;

    // ---- the size: this account's own ----
    const action = t.isLong ? Action.Buy : Action.Sell;
    const signal = makeSignal({ action, leaning: action });
    signal.entry = t.entry;
    signal.stop = firstStop;
    signal.takeProfit = t.takeProfit;
    signal.rewardRisk = rewardRisk(action, t.entry, firstStop, t.takeProfit);
    signal.confidence = 100;
    signal.voters = 1;
    signal.agreeing = 1;
    const usdRate = usdRateOfSetup(t.setup);
    const view = accountView(acc.account, settings, now, acc.halted);
    view.positionOnSymbol = false; // one opened since that trade closed is no hindrance
    let decision = weigh(signal, view, settings, now);
    let overLimit = "";
    if (!decision.allowed && overDailyLimit && decision.reason.startsWith("Daily loss limit: ")) {
      overLimit = decision.reason;
      decision = weigh(signal, view, { ...settings, risk: { ...settings.risk, max_daily_loss_pct: 100 } }, now);
    }
    if (!decision.allowed) return refuse(`By this account's risk rules it is not allowed: ${decision.reason}`);

    // ---- that trade, on this account ----
    const balanceBefore = acc.account.balance();
    const placed = acc.account.open(t.symbol, t.isLong, decision.quantity, t.entry, firstStop, t.takeProfit, t.openedAt, t.confidence, t.lead, t.reasoning,
                                    inverseOf(t.symbol), true);
    if (!placed.ok) return refuse(placed.error);
    const id = placed.position.id;
    const note = `Added by hand on ${utc(now)}, at the owner's request: the bot had not taken it on this account${why ? ` (${why})` : ""}. It is the trade the account "${from}" made, sized by this account's own risk${overLimit ? `, over its daily loss limit (${overLimit})` : ""}.`;
    story.addedAfterwards = note;
    acc.account.describe(id, t.interval, JSON.stringify(story));
    if (!acc.account.close(id, t.exit, t.closedAt, t.reason)) return refuse("The account did not take the trade.");
    const s = acc.account.state();
    const mine = s.trades.find((x) => x.id === id)!;
    Object.assign(mine, { stop: t.stop, high: t.high, low: t.low, highAt: t.highAt, lowAt: t.lowAt });
    s.trades.sort((a, b) => a.closedAt - b.closedAt);
    if (!acc.account.restore(s)) return refuse("The account did not take the trade.");

    const model = modelOfReasoning(t.reasoning);
    const lots = lotText(t.symbol, mine.quantity / usdRate / lotUnits(t.symbol));
    const added: Added = {
      symbol: t.symbol, interval: t.interval, model: model ? `SBT Model ${model}` : "", side: t.isLong ? "BUY" : "SELL", entry: mine.entry, exit: mine.exit,
      openedAt: mine.openedAt, closedAt: mine.closedAt, reason: mine.reason, lots, quantity: mine.quantity, riskAmount: decision.riskAmount, pnl: mine.pnl,
      balanceBefore, balanceAfter: acc.account.balance(), overLimit, why, tradeId: id, committed: commit,
    };
    if (!commit) return { error: "", added };

    await afterAccountChange(acc, settings, true, now);
    if (state && setupId) {
      if (!state.traded.includes(setupId)) state.traded.push(setupId);
      if (!state.placed.includes(setupId)) state.placed.push(setupId);
      state.outcomes[setupId] = note;
      await saveMarketState(settings, state);
    }
    await log("trade", `Added by hand: ${added.model ? `${added.model} ` : ""}${added.side} on ${name}, ${lots}, ${num(added.entry)} (${utc(added.openedAt)}) to ${num(added.exit)} (${utc(added.closedAt)}): `
      + `${added.pnl >= 0 ? "+" : ""}${added.pnl.toFixed(2)} USD. ${note}`);
    return { error: "", added };
  });
  return result ?? refuse("The bot is busy; try again in a moment.");
}
