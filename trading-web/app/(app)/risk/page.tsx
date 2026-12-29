"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Risk Manager: the account's limits and the paper account's costs; with an MT5
// account connected, that account's risk (state.mt5).
import Link from "next/link";
import { AccountStrip, plusMinus, riskNote, useMt5 } from "@/components/Mt5Account";
import { useApp } from "@/components/StateProvider";
import { Card, Notices, NumberField, Setting, Stat, TopBar } from "@/components/ui";
import { BASE_PATH } from "@/lib/base";
import { money, pct, signedMoney, signedPct } from "@/lib/format";
import type { Mt5Book } from "@/lib/mt5book";

export default function RiskPage() {
  const { state, setSetting, act, toast } = useApp();
  const mt5 = useMt5();
  if (!state) return (<><TopBar title="Risk Manager" /><div className="page"><Notices /></div></>);
  const r = state.settings.risk, p = state.settings.paper;
  const set = (name: string) => (v: number) => setSetting("risk", name, v);
  return (
    <>
      <TopBar title="Risk Manager" />
      <div className="page">
        <Notices />
        <AccountStrip />
        {mt5 ? (
          <div className="grid grid-4">
            <Stat label="Drawdown now" value={pct(mt5.belowPct, 2)} sub={`largest so far ${pct(mt5.drawdownPct, 2)}`} />
            <Stat label="Today" value={plusMinus(mt5.today.net)} tone={mt5.today.net >= 0 ? "up" : "down"}
                  sub={`${mt5.currency}${mt5.today.pct ? `, ${signedPct(mt5.today.pct)}` : ""}; ${mt5.today.trades} closed trade${mt5.today.trades === 1 ? "" : "s"}`} />
            <Stat label="Open positions" value={String(mt5.positions.length)} sub={`open P&L ${plusMinus(mt5.floating)}`} />
            <Stat label="At risk now" value={money(mt5.atRisk)} sub={riskNote(mt5)} />
          </div>
        ) : <div className="grid grid-4">
          <Stat label="Drawdown now" value={pct(state.account.drawdownPct, 2)} tone={state.account.drawdownPct >= r.max_drawdown_pct ? "down" : ""}
                sub={`halt at ${pct(r.max_drawdown_pct, 0)}`} />
          <Stat label="Today" value={signedMoney(state.account.realizedToday)} tone={state.account.realizedToday >= 0 ? "up" : "down"}
                sub={`limit ${money((state.account.dayStartEquity * r.max_daily_loss_pct) / 100)} (${pct(r.max_daily_loss_pct, 1)})`} />
          <Stat label="Open positions" value={`${state.positions.length} / ${r.max_open_positions}`} />
          <Stat label="At risk now" value={money(state.account.openRisk)} sub="if every open stop is hit" />
        </div>}
        {state.account.halted && (
          <Card title="Trading is halted">
            <div className="row wrap">
              <p className="small" style={{ flex: 1 }}>{state.mt5 ? "The website's own account" : "The account"} fell past its drawdown limit. Open positions keep their stops; no new trade is placed until you resume. Resuming measures drawdown from the current value.</p>
              <button className="btn primary" onClick={async () => {
                const error = await act("resume");
                toast(error || "Trading resumed.", error ? "error" : "success");
              }}>Resume trading</button>
            </div>
          </Card>
        )}
        <div className="grid grid-2">
          <Card title="What applies to the strategy's trades">
            <p className="small muted" style={{ lineHeight: 1.55, marginBottom: 6 }}>
              An ATM setup is traded by its rules alone: no AI confirmation, no confidence or agreement minimum, no reward/risk minimum, no
              stop-distance limits and no cooldown after a loss. What still applies is what an order needs (a stop and target on the right
              sides, a size) and these limits of the account:
            </p>
            {mt5 ? <Mt5Risk m={mt5} /> : <Setting title="Risk per trade" sub={`${r.risk_per_trade_pct} % of the account value: ${money((state.account.equity * r.risk_per_trade_pct) / 100)} USD now (of ${money(state.account.equity)}). Every trade on every market is sized so that its stop loses this: a near stop gives a bigger position, a far one a smaller one. Less only when the account's free margin at its leverage cannot carry the position.`}>
              <NumberField label="Risk per trade" value={r.risk_per_trade_pct} onSave={set("risk_per_trade_pct")} step={0.1} min={0.1} max={5} unit="%" />
            </Setting>}
            <Setting title="Daily loss limit" sub="Of the day's starting value; then no new trades today.">
              <NumberField label="Daily loss limit" value={r.max_daily_loss_pct} onSave={set("max_daily_loss_pct")} step={0.5} min={0.5} max={20} unit="%" />
            </Setting>
            <Setting title="Drawdown halt" sub="Below the account's peak; then trading halts until you resume.">
              <NumberField label="Drawdown halt" value={r.max_drawdown_pct} onSave={set("max_drawdown_pct")} step={1} min={1} max={50} unit="%" />
            </Setting>
            <Setting title="Open positions" sub="At most this many at once, one per market. Each one is sized for the full risk per trade; only the free margin at the account's leverage can make it smaller.">
              <NumberField label="Open positions" value={r.max_open_positions} onSave={set("max_open_positions")} min={1} max={10} />
            </Setting>
            <Setting title="Lock 1:1, then trailing stop"
                     sub={r.trail_r > 0
                       ? `When a trade has gone ${r.trail_r}R its way (R: the distance from the entry to its first stop), its stop moves straight to +${r.trail_r}R (${r.trail_r === 1 ? "the full 1:1, " : ""}the price at that moment), not to the entry: a pullback then closes it with that profit. From then on the stop follows the best price ${r.trail_r}R behind and never moves back: ${r.trail_r === 1 ? "at 2R it is still +1R, at 3R +2R, at 4R +3R" : `at ${2 * r.trail_r}R it is still +${r.trail_r}R`}. The target stays: the trade ends at the target or the stop, whichever comes first. Checked on one-minute prices. 0: off.`
                       : "Off: every trade keeps the stop it opened with. Set 1 to lock the full 1:1 at 1R, then a stop 1R behind the best price."}>
              <NumberField label="Lock 1:1, then trailing stop" value={r.trail_r} onSave={set("trail_r")} step={0.5} min={0} max={10} unit="R" />
            </Setting>
            <Setting title="Break-even"
                     sub={r.breakeven_pct > 0
                       ? `When a trade has gone ${r.breakeven_pct}% of the way from its entry to its target, its stop moves to the entry: if the price turns back from there, the trade ends with nothing lost (but for costs) instead of at its stop. It is measured by the target, so it also covers a target nearer than ${r.trail_r > 0 ? `${r.trail_r}R, where the lock above never starts` : "1R"}. A trade that only dips back to its entry before going on to its target is closed there too.`
                       : "Off. Set 50 to move a trade's stop to its entry once it is halfway to its target."}>
              <NumberField label="Break-even" value={r.breakeven_pct} onSave={set("breakeven_pct")} step={5} min={0} max={95} unit="%" />
            </Setting>
          </Card>
          {mt5 ? (
            <Card title="Where the limits are counted">
              <p className="small muted" style={{ lineHeight: 1.6 }}>
                The bot decides its trades on the website&apos;s own account, and your MT5 takes the same trades with its own size. The daily
                loss limit, the drawdown halt and the number of open positions are therefore counted on the website&apos;s account, not on
                the MT5 balance. When one of them is reached there, no new trade goes to your MT5 either.
              </p>
              <dl className="kv" style={{ marginTop: 12 }}>
                <dt>Website account</dt><dd>{money(state.account.equity)} {state.account.currency}</dd>
                <dt>Today there</dt><dd className={state.account.realizedToday < 0 ? "down" : ""}>{plusMinus(state.account.realizedToday)}, limit {money((state.account.dayStartEquity * r.max_daily_loss_pct) / 100)}</dd>
                <dt>Drawdown there</dt><dd>{pct(state.account.drawdownPct, 2)}, halt at {pct(r.max_drawdown_pct, 0)}</dd>
                <dt>Open there</dt><dd>{state.positions.length} of {r.max_open_positions}</dd>
              </dl>
            </Card>
          ) : <div className="col" style={{ gap: 16 }}>
            <Card title="For trades placed by hand from an AI signal">
              <p className="small muted" style={{ marginBottom: 6 }}>Used only where a signal is weighed with the AI team's view.</p>
              <Setting title="Smallest reward/risk"><NumberField label="Smallest reward/risk" value={r.min_reward_risk} onSave={set("min_reward_risk")} step={0.1} min={1} max={10} /></Setting>
              <Setting title="Smallest confidence"><NumberField label="Smallest confidence" value={r.min_confidence} onSave={set("min_confidence")} step={5} min={30} max={100} /></Setting>
              <Setting title="Analysts that must agree"><NumberField label="Analysts that must agree" value={r.min_agreeing} onSave={set("min_agreeing")} min={1} max={5} /></Setting>
              <Setting title="Cooldown after a loss" sub="On the same market. Not used by the ATM and QML models: after a trade closes they look for the next entry at once."><NumberField label="Cooldown" value={r.cooldown_minutes} onSave={set("cooldown_minutes")} min={0} max={1440} unit="min" /></Setting>
            </Card>
            <Card title="Paper account">
              <Setting title="Starting balance" sub="Used at the next reset (Portfolio page).">
                <NumberField label="Starting balance" value={p.starting_balance} onSave={(v) => setSetting("paper", "starting_balance", v)} step={100} min={100} unit="USD" />
              </Setting>
              <Setting title="Fee" sub="Per side, of the order value. 0 (the default): no trading costs, the P&L is the price move.">
                <NumberField label="Fee" value={p.fee_pct} onSave={(v) => setSetting("paper", "fee_pct", v)} step={0.01} min={0} max={1} unit="%" />
              </Setting>
              <Setting title="Slippage" sub="Market and stop orders fill this much worse than the price.">
                <NumberField label="Slippage" value={p.slippage_pct} onSave={(v) => setSetting("paper", "slippage_pct", v)} step={0.01} min={0} max={1} unit="%" />
              </Setting>
              <Setting title="Leverage" sub={`1:${p.leverage}. An open position reserves its value divided by this from the balance (its margin); profit and loss are the price move on the whole position. It decides how large a position the risk per trade can open: at 1:100 a position reserves a hundredth of its value, so a trade with a normal stop gets its full risk. 1: a position reserves its whole value, and a near stop then risks less than the risk per trade.`}>
                <NumberField label="Leverage" value={p.leverage} onSave={(v) => setSetting("paper", "leverage", v)} step={1} min={1} max={500} unit="1:N" />
              </Setting>
            </Card>
          </div>}
        </div>
      </div>
    </>
  );
}

// What a new trade risks on the MT5 account: its own setting (the same as on the MT5 page), in its own money.
function Mt5Risk({ m }: { m: Mt5Book }) {
  const { refresh, toast } = useApp();
  const { sizeBy, riskPct, fixedLots, multiplier } = m.size;
  if (sizeBy !== "risk") return (
    <Setting title="Trade size on MT5" sub={sizeBy === "fixed" ? `${fixedLots} lots each, whatever the stop loses. To risk a percentage of the MT5 account instead, choose Risk % on the MT5 page.`
      : `The website's size times ${multiplier}. To risk a percentage of the MT5 account instead, choose Risk % on the MT5 page.`}>
      <Link className="btn small" href="/mt5">MT5 page</Link>
    </Setting>
  );
  const save = async (value: number) => {
    const r = await fetch(`${BASE_PATH}/api/mt5account`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "change", name: "riskPct", value }) }).catch(() => null);
    const got = (r ? await r.json().catch(() => ({})) : {}) as { error?: string };
    const wrong = got.error || (r?.ok ? "" : "That did not work; try again.");
    toast(wrong || "Saved. Your MT5 starts again with it within a minute.", wrong ? "error" : "success");
    if (!wrong) await refresh();
    return wrong;
  };
  return (
    <Setting title="Risk per trade on MT5" sub={`${riskPct} % of the MT5 account's equity: ${money((m.equity * riskPct) / 100)} ${m.currency} now (of ${money(m.equity)}). Every new trade there is sized so that its stop loses this. A change starts your MT5 again within a minute; your broker keeps the stops meanwhile.`}>
      <NumberField label="Risk per trade on MT5" value={riskPct} onSave={save} step={0.1} min={0.01} max={10} unit="%" />
    </Setting>
  );
}
