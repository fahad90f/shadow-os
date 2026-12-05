"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Risk Manager: the account's limits and the paper account's costs.
import { useApp } from "@/components/StateProvider";
import { Card, Notices, NumberField, Setting, Stat, TopBar } from "@/components/ui";
import { money, pct, signedMoney } from "@/lib/format";

export default function RiskPage() {
  const { state, setSetting, act, toast } = useApp();
  if (!state) return (<><TopBar title="Risk Manager" /><div className="page"><Notices /></div></>);
  const r = state.settings.risk, p = state.settings.paper;
  const set = (name: string) => (v: number) => setSetting("risk", name, v);
  return (
    <>
      <TopBar title="Risk Manager" />
      <div className="page">
        <Notices />
        <div className="grid grid-4">
          <Stat label="Drawdown now" value={pct(state.account.drawdownPct, 2)} tone={state.account.drawdownPct >= r.max_drawdown_pct ? "down" : ""}
                sub={`halt at ${pct(r.max_drawdown_pct, 0)}`} />
          <Stat label="Today" value={signedMoney(state.account.realizedToday)} tone={state.account.realizedToday >= 0 ? "up" : "down"}
                sub={`limit ${money((state.account.dayStartEquity * r.max_daily_loss_pct) / 100)} (${pct(r.max_daily_loss_pct, 1)})`} />
          <Stat label="Open positions" value={`${state.positions.length} / ${r.max_open_positions}`} />
          <Stat label="At risk now" value={money(state.account.openRisk)} sub="if every open stop is hit" />
        </div>
        {state.account.halted && (
          <Card title="Trading is halted">
            <div className="row wrap">
              <p className="small" style={{ flex: 1 }}>The account fell past its drawdown limit. Open positions keep their stops; no new trade is placed until you resume. Resuming measures drawdown from the current value.</p>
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
              An SBT setup is traded by its rules alone: no AI confirmation, no confidence or agreement minimum, no reward/risk minimum, no
              stop-distance limits and no cooldown after a loss. What still applies is what an order needs (a stop and target on the right
              sides, a size) and these limits of the account:
            </p>
            <Setting title="Risk per trade" sub="Of the account value, lost if the stop is hit (less when the size is capped). A market with a lot size of its own (Settings → Markets) is not sized by this: its trades open with that lot size.">
              <NumberField label="Risk per trade" value={r.risk_per_trade_pct} onSave={set("risk_per_trade_pct")} step={0.1} min={0.1} max={5} unit="%" />
            </Setting>
            <Setting title="Daily loss limit" sub="Of the day's starting value; then no new trades today.">
              <NumberField label="Daily loss limit" value={r.max_daily_loss_pct} onSave={set("max_daily_loss_pct")} step={0.5} min={0.5} max={20} unit="%" />
            </Setting>
            <Setting title="Drawdown halt" sub="Below the account's peak; then trading halts until you resume.">
              <NumberField label="Drawdown halt" value={r.max_drawdown_pct} onSave={set("max_drawdown_pct")} step={1} min={1} max={50} unit="%" />
            </Setting>
            <Setting title="Open positions" sub="At most this many at once, one per market; one position uses at most 1/N of the account.">
              <NumberField label="Open positions" value={r.max_open_positions} onSave={set("max_open_positions")} min={1} max={10} />
            </Setting>
          </Card>
          <div className="col" style={{ gap: 16 }}>
            <Card title="For trades placed by hand from an AI signal">
              <p className="small muted" style={{ marginBottom: 6 }}>Used only where a signal is weighed with the AI team's view.</p>
              <Setting title="Smallest reward/risk"><NumberField label="Smallest reward/risk" value={r.min_reward_risk} onSave={set("min_reward_risk")} step={0.1} min={1} max={10} /></Setting>
              <Setting title="Smallest confidence"><NumberField label="Smallest confidence" value={r.min_confidence} onSave={set("min_confidence")} step={5} min={30} max={100} /></Setting>
              <Setting title="Analysts that must agree"><NumberField label="Analysts that must agree" value={r.min_agreeing} onSave={set("min_agreeing")} min={1} max={5} /></Setting>
              <Setting title="Cooldown after a loss" sub="On the same market."><NumberField label="Cooldown" value={r.cooldown_minutes} onSave={set("cooldown_minutes")} min={0} max={1440} unit="min" /></Setting>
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
              <Setting title="Leverage" sub={`1:${p.leverage}. An open position reserves its value divided by this from the balance (its margin); profit and loss are the price move on the whole position. It decides how large a lot size (Settings → Markets) the account can carry: at 1:100, 0.10 lot of gold (10 oz) reserves a hundredth of its value. 1: a position reserves its whole value.`}>
                <NumberField label="Leverage" value={p.leverage} onSave={(v) => setSetting("paper", "leverage", v)} step={1} min={1} max={500} unit="1:N" />
              </Setting>
            </Card>
          </div>
        </div>
      </div>
    </>
  );
}
