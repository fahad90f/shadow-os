"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Risk Manager: the account's limits and the paper account's costs; with an MT5
// account connected, that account's risk (state.mt5).
import { AccountStrip, plusMinus, riskNote, useMt5, useMt5Change } from "@/components/Mt5Account";
import { useApp } from "@/components/StateProvider";
import { Card, Notices, NumberField, Setting, Stat } from "@/components/ui";
import { money, pct, signedMoney, stamp } from "@/lib/format";
import type { Mt5Book } from "@/lib/mt5book";
import { MOST_RISK_PCT, riskPctOf } from "@/lib/risksize";
import type { AppState } from "@/lib/view";

export default function RiskPage() {
  const { state, setSetting, act, toast } = useApp();
  const mt5 = useMt5(), change = useMt5Change();
  if (!state) return <div className="page"><Notices /></div>;
  const r = state.settings.risk, p = state.settings.paper;
  const set = (name: string) => (v: number) => setSetting("risk", name, v);
  return (
    <>
      <div className="page">
        <Notices />
        <AccountStrip />
        {mt5 ? (
          <div className="stats">
            <Stat label="Drawdown now" value={pct(mt5.limits.belowPct, 2)} tone={mt5.limits.why === "halt" ? "down" : ""} sub={`halt at ${pct(mt5.limits.belowLimit, 0)}`} />
            <Stat label="Today" value={plusMinus(mt5.today.net)} tone={mt5.today.net >= 0 ? "up" : "down"}
                  sub={`${mt5.currency}; ${mt5.limits.dayPct ? `${pct(mt5.limits.dayPct, 2)} lost with open trades` : "nothing lost"}, limit ${pct(mt5.limits.dayLimit, 1)}`} />
            <Stat label="Open positions" value={`${mt5.positions.length} / ${mt5.limits.most}`} sub={`open P&L ${plusMinus(mt5.floating)}`} />
            <Stat label="At risk now" value={money(mt5.atRisk)} sub={riskNote(mt5)} />
          </div>
        ) : <div className="stats">
          <Stat label="Drawdown now" value={pct(state.account.drawdownPct, 2)} tone={state.account.drawdownPct >= r.max_drawdown_pct ? "down" : ""}
                sub={`halt at ${pct(r.max_drawdown_pct, 0)}`} />
          <Stat label="Today" value={signedMoney(state.account.realizedToday)} tone={state.account.realizedToday >= 0 ? "up" : "down"}
                sub={`limit ${money((state.account.dayStartEquity * r.max_daily_loss_pct) / 100)} (${pct(r.max_daily_loss_pct, 1)})`} />
          <Stat label="Open positions" value={`${state.positions.length} / ${r.max_open_positions}`} />
          <Stat label="At risk now" value={money(state.account.openRisk)} sub="if every open stop is hit" />
        </div>}
        {state.mt5?.limits.why === "halt" && (
          <Card title="No new trades on your MT5">
            <div className="row wrap">
              <p className="small" style={{ flex: 1 }}>MT5 account {state.mt5.login} fell past its drawdown limit. Its open trades keep their stops; no new trade is placed there until you resume. Resuming measures drawdown from its current value.</p>
              <button className="btn primary" onClick={() => void change("resume", true, "New trades go to your MT5 again.")}>Resume MT5</button>
            </div>
          </Card>
        )}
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
            {mt5 ? <Mt5Risk m={mt5} /> : <SiteRisk state={state} set={set} />}
            <Setting title="Daily loss limit" sub={`Of the day's starting value; then no new trades today.${mt5 ? " For your MT5 and for the website's account, each on its own." : ""}`}>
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
            <Limits m={mt5} state={state} />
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

// What a new trade of the website's account loses at its stop: a share of the account, or a fixed amount.
function SiteRisk({ state, set }: { state: AppState; set: (name: string) => (v: number) => Promise<string> }) {
  const r = state.settings.risk, equity = state.account.equity, fixed = r.risk_per_trade_usd > 0;
  const now = (equity * riskPctOf(r, equity)) / 100;
  const pick = (money: boolean) => { if (money !== fixed) void set("risk_per_trade_usd")(money ? Math.max(0.01, Math.round(now * 100) / 100) : 0); };
  return (
    <>
      <Setting title="Risk per trade" sub={`${fixed ? `${money(r.risk_per_trade_usd)} USD on every trade${now < r.risk_per_trade_usd - 0.005 ? `; ${money(now)} now, as it is never more than ${MOST_RISK_PCT} % of the account` : `, never more than ${MOST_RISK_PCT} % of the account`}.`
        : `${r.risk_per_trade_pct} % of the account value: ${money(now)} USD now (of ${money(equity)}).`} Every trade on every market is sized so that its stop loses this: a near stop gives a bigger position, a far one a smaller one. Less only when the account's free margin at its leverage cannot carry the position.`}>
        <RiskTabs money={fixed} pick={pick} />
      </Setting>
      <Setting title={fixed ? "Fixed amount" : "Percentage"}>
        {fixed ? <NumberField label="Fixed risk per trade" value={r.risk_per_trade_usd} onSave={(v) => (v > 0 ? set("risk_per_trade_usd")(v) : "0")} step={1} min={0.01} max={100000} unit="$" />
          : <NumberField label="Risk per trade" value={r.risk_per_trade_pct} onSave={set("risk_per_trade_pct")} step={0.1} min={0.1} max={MOST_RISK_PCT} unit="%" />}
      </Setting>
    </>
  );
}

function RiskTabs({ money, pick }: { money: boolean | null; pick: (money: boolean) => void }) {
  return (
    <div className="tabs" role="group" aria-label="How the risk per trade is set">
      <button className={money === false ? "on" : ""} aria-pressed={money === false} onClick={() => pick(false)}>Risk %</button>
      <button className={money ? "on" : ""} aria-pressed={money === true} onClick={() => pick(true)}>Fixed $</button>
    </div>
  );
}

// What a new trade risks on the MT5 account: its own setting (the same as on the MT5 page), in its own money.
function Mt5Risk({ m }: { m: Mt5Book }) {
  const change = useMt5Change();
  const { sizeBy, riskPct, riskMoney, fixedLots, multiplier } = m.size, fixed = sizeBy === "money", byRisk = fixed || sizeBy === "risk";
  const save = (name: string) => (value: unknown) => change(name, value, "Saved. Your MT5 starts again with it within a minute.");
  const most = m.equity / 10, now = fixed ? Math.min(riskMoney, most) : (m.equity * riskPct) / 100;
  return (
    <>
      <Setting title="Risk per trade on MT5" sub={!byRisk ? `Now ${sizeBy === "fixed" ? `${fixedLots} lots each, whatever the stop loses` : `the website's size times ${multiplier}`}. Choose one of these to size every trade by what its stop loses.`
        : `${fixed ? `${money(riskMoney)} ${m.currency} on every trade${riskMoney > most ? `; ${money(now)} now, as it is never more than 10 % of the equity` : ", never more than 10 % of the equity"}.` : `${riskPct} % of the MT5 account's equity: ${money(now)} ${m.currency} now (of ${money(m.equity)}).`} Every new trade there is sized so that its stop loses this. A change starts your MT5 again within a minute; your broker keeps the stops meanwhile.`}>
        <RiskTabs money={byRisk ? fixed : null} pick={(v) => { if (!byRisk || v !== fixed) void save("sizeBy")(v ? "money" : "risk"); }} />
      </Setting>
      {byRisk && <Setting title={fixed ? "Fixed amount" : "Percentage"}>
        {fixed ? <NumberField label="Fixed risk per trade on MT5" value={riskMoney} onSave={save("riskMoney")} step={1} min={0.01} max={100000} unit={m.currency} />
          : <NumberField label="Risk per trade on MT5" value={riskPct} onSave={save("riskPct")} step={0.1} min={0.01} max={10} unit="%" />}
      </Setting>}
    </>
  );
}

// Both accounts under the same limits, each counted on its own money.
function Limits({ m, state }: { m: Mt5Book; state: AppState }) {
  const l = m.limits, a = state.account, r = state.settings.risk;
  const lost = a.dayStartEquity > 0 ? Math.max(0, ((a.dayStartEquity - a.equity) / a.dayStartEquity) * 100) : 0;
  const over = (now: number, limit: number) => `num${now >= limit ? " down" : ""}`;
  return (
    <Card title="Where the limits are counted">
      <p className="small muted" style={{ lineHeight: 1.6 }}>
        On your MT5 with its own money, and on the website&apos;s account, where the bot decides its trades. At a limit of the MT5 no new
        trade is placed there, while the website goes on. At a limit of the website&apos;s account the bot takes no new trade at all, so
        none goes to your MT5 either. Open trades always keep their stop and target.
      </p>
      <div className="table-wrap" style={{ marginTop: 12 }}>
        <table className="table">
          <thead><tr><th>Now</th><th className="num">MT5</th><th className="num">Website</th><th className="num">Limit</th></tr></thead>
          <tbody>
            <tr><td>Lost today</td><td className={over(l.dayPct, l.dayLimit)}>{pct(l.dayPct, 2)}</td><td className={over(lost, r.max_daily_loss_pct)}>{pct(lost, 2)}</td><td className="num">{pct(l.dayLimit, 1)}</td></tr>
            <tr><td>Below the peak</td><td className={over(l.belowPct, l.belowLimit)}>{pct(l.belowPct, 2)}</td><td className={over(a.drawdownPct, r.max_drawdown_pct)}>{pct(a.drawdownPct, 2)}</td><td className="num">{pct(l.belowLimit, 1)}</td></tr>
            <tr><td>Open trades</td><td className={over(l.open, l.most)}>{l.open}</td><td className={over(state.positions.length, r.max_open_positions)}>{state.positions.length}</td><td className="num">{l.most}</td></tr>
          </tbody>
        </table>
      </div>
      <p className="small muted" style={{ lineHeight: 1.6, marginTop: 12 }}>
        The day starts at 00:00 UTC, and open trades count with what they are worth now.{l.since ? ` The MT5's peak is its highest value since ${stamp(l.since)}.` : ""} Trades
        you place on MT5 yourself count too, but nothing stops you from placing them. Money paid in or taken out is no gain and no loss.
      </p>
    </Card>
  );
}
