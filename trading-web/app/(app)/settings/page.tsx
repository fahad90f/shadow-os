"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Settings: where the prices come from, the markets, the strategy, automation.
import { SecurityCard } from "@/components/SecurityCard";
import { useState } from "react";
import { useApp } from "@/components/StateProvider";
import { Card, Notices, NumberField, Setting, Switch, TimeField } from "@/components/ui";
import { utcOf } from "@/lib/hours";
import { displayName, dollarPair, offeredTimeframes, pipSize, quoteCurrency, TIMEFRAMES } from "@/lib/market/types";
import { ago, money, stamp } from "@/lib/format";
import { riskPctOf } from "@/lib/risksize";
import type { AppState } from "@/lib/view";

const MODELS: { key: string; title: string; sub: string }[] = [
  { key: "model1", title: "ATM Model 1", sub: "Bullish and bearish, on the external structure only (swings inside a leg are ignored): a proper 1-2-3, a break of structure (a close beyond Level 1), the Level 2 zone (the bearish candle at point 2, or the bullish one), entry the moment the price touches it (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the zone and Level 2. When a setup of Models 2, 3, 4 or 5 is invalidated, its structure carries on as Model 1 automatically, if Model 1's own rules still allow it; Models 7A to 10 are never handed on (invalidated, they close and wait for a new structure). With the order of the models (below), the models are read in line from 1 to 10 and trade one at a time: when a trade's stop is hit, the next model in line carries the structure on at once." },
  { key: "model2", title: "ATM Model 2", sub: "The same 1-2-3 and break of structure; the zone is the area of 1 (the Level 1 candle from its high down to its body; bearish: from its low up to its body), and the last bearish candle before the break (the demand candle; bearish: the last bullish one, the supply candle) must have its body touching that area. Entry the moment the price touches the area (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the area and the demand (supply) candle." },
  { key: "model3", title: "ATM Model 3", sub: "The same 1-2-3 and break of structure; the zone is the area of 1, and a fair value gap of the move through Level 1 must overlap it. A retest of the area that does not close through it, after Level 3 formed and on the same external structure, entry the moment the price touches it (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the area and the gap." },
  { key: "model4", title: "ATM Model 4", sub: "The same 1-2-3 and break of structure; the lowest bearish candle before the break (bearish: the highest bullish one) is the MCOB, and a fair value gap must follow it. The zone is the MCOB candle: entry the moment the price touches it (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the MCOB and Level 2. Model 1 and Model 4 never take the same structure: Model 1 is held back while Model 4 has it, and takes it over if Model 4 is invalidated." },
  { key: "model5", title: "ATM Model 5", sub: "The same 1-2-3 and break of structure; the lowest bearish candle on the area of 1 before the break (bearish: the highest bullish one) is the SCOB, and a fair value gap must follow it. The zone is the SCOB candle: entry the moment the price touches it (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the SCOB." },
  { key: "model7a", title: "ATM Model 7A", sub: "The area of 2 (Model 1's zone): its demand already tested before the break of structure; after Level 3 the market creates a support above it to induce early buyers, breaks that support and tests the area of 2. Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of the previous PD array (a sell: just above its bottom), without one below the zone and Level 2." },
  { key: "model7b", title: "ATM Model 7B", sub: "The area of 2, its demand already tested before the break of structure, with an IDM order block above it formed before the break; the market breaks that order block and tests the area of 2. Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of the previous PD array (a sell: just above its bottom), without one below the zone and Level 2." },
  { key: "model8a", title: "ATM Model 8A", sub: "The area of 1 with no PD array on it or overlapping it; after Level 3 the market creates a support above it to induce early buyers, breaks that support and tests the area of 1. Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of the previous PD array (a sell: just above its bottom), without one below the area of 1." },
  { key: "model8b", title: "ATM Model 8B", sub: "The area of 1 with no PD array on it; an IDM order block forms above it in the leg to Level 3, and the market breaks it and tests the area of 1. Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of the previous PD array (a sell: just above its bottom), without one below the area of 1." },
  { key: "model9", title: "ATM Model 9", sub: "The area of 1 with no PD array on it and no inducement: a candle that wicks into the previous PD array below it and closes within the area of 1 (1st condition), or, after a close below the area, a candle that closes back in it (2nd condition). Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of that PD array (a sell: just above its bottom)." },
  { key: "model10", title: "ATM Model 10", sub: "Model 9 at the area of 2: a PD array there already tested (or overlapping it) and no inducement above it. A candle that wicks into the previous PD array below and closes within the area of 2 (1st condition), or, after a close below the area, a candle that closes back in it (2nd condition). Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of that PD array (a sell: just above its bottom). Or the mitigation (the test of the area of 2 before the BOS): after Level 3, a candle sweeps below its low and a candle closes within the area of 2: entry at the next open, the stop below the sweep, the area of 2 and Level 2; this way needs no previous PD array." },
];

const SOURCES: Record<string, string> = {
  capital: "Capital.com: gold, silver, the dollar pairs, the Nasdaq 100 (NAS100), the Dow Jones 30 (US30) and US oil (USOIL), by its Bid prices, as its own charts show them.",
  oanda: "OANDA: gold in dollars and in pounds (XAU/GBP), silver, the dollar pairs, the Nasdaq 100 (NAS100), the Dow Jones 30 (US30) and US oil (USOIL), with the server's OANDA token (OANDA_TOKEN).",
  kraken: "Kraken: public prices of the dollar pairs and the gold tokens (PAXG, XAUT); no account needed.",
  demo: "Demo: made-up prices from the site itself, for trying it without any price service.",
};

// Where the data is kept, and for Vercel Blob when it was last saved.
function DatabaseInfo({ status, onSave }: { status: AppState["databaseStatus"]; onSave: () => void }) {
  if (status.kind === "postgres")
    return (
      <p className={`small ${status.error ? "down" : "dim"}`} style={{ lineHeight: 1.5 }}>
        {status.error ? `PostgreSQL: ${status.error}` : "PostgreSQL on this server: every change is saved at once, each account in its own rows. Only the bot itself can reach it (no network port), and it is backed up, encrypted, every 6 hours."}
      </p>
    );
  if (status.kind === "supabase")
    return (
      <p className={`small ${status.error ? "down" : "dim"}`} style={{ lineHeight: 1.5 }}>
        {status.error ? `Supabase: ${status.error}` : "Supabase (Postgres): every change is saved at once, each account in its own rows. It stays."}
      </p>
    );
  if (status.kind === "file")
    return <p className="small dim">A JSON file on this computer (data/shadow-trading.json), saved at every change. It stays.</p>;
  if (status.kind === "temporary")
    return (
      <p className="small dim" style={{ lineHeight: 1.5 }}>
        A JSON file in Vercel&apos;s temporary folder: it is lost when this server instance stops. To keep the data for good, connect a
        Blob store to the project in Vercel (Storage → Create → Blob, then connect it to this project) and redeploy.
      </p>
    );
  return (
    <Setting title="JSON in Vercel Blob (permanent)"
             sub={`Trades, settings, account changes and reviews are saved at once; the log, the equity curve and the bot's scan state every ${status.saveEveryMinutes} minutes when something changed (the Hobby plan allows 2,000 saves a month). ${status.savedAt ? `Last saved ${new Date(status.savedAt).toLocaleString()}.` : "Not saved yet."} ${status.unsaved ? `${status.unsaved} change${status.unsaved === 1 ? "" : "s"} not saved yet.` : "Everything is saved."}`}>
      <button className="btn small" onClick={onSave} disabled={!status.unsaved}>Save now</button>
    </Setting>
  );
}

export default function SettingsPage() {
  const { state, setSetting, setChart, setStrategy, act, toast } = useApp();
  const [adding, setAdding] = useState("");
  if (!state) return <div className="page narrow"><Notices /></div>;
  const sbt = state.settings.sbt;
  const sym = state.chart.symbol; // this browser's chart
  const pip = pipSize(sym);
  const watch = state.settings.watchlist[state.settings.source] ?? [];
  const news = state.settings.news;
  const hours = state.settings.hours;
  const timer = state.bot.timer;
  const risk = state.settings.risk, riskPct = riskPctOf(risk, state.account.equity);
  const sw = (key: keyof typeof sbt, label: string) => (
    <Switch label={label} checked={sbt[key] as boolean} onChange={(on) => setSetting("sbt", key, on)} />
  );
  return (
    <>
      <div className="page narrow">
        <Notices />
        <Card title="Prices">
          <Setting title="Price service" sub={`${SOURCES[state.settings.source]} ${state.settings.source === "kraken"
            ? "Kraken keeps only the newest 720 candles of a timeframe, so the strategy's reading of the structure starts there; OANDA gives the 5,000 and more it reads for the same structure on every run."
            : "The strategy reads at least 5,000 candles of every market, always from the same first candle, so that every run finds the same structure."}`}>
            <select className="select" aria-label="Price service" value={state.settings.source} onChange={(e) => setSetting("market", "source", e.target.value)}>
              {state.source.available.map((s) => <option key={s} value={s}>{{ capital: "Capital.com", oanda: "OANDA", kraken: "Kraken", demo: "Demo" }[s]}</option>)}
            </select>
          </Setting>
          {!state.source.hasOandaToken && !state.source.available.includes("capital") && (
            <p className="small muted" style={{ lineHeight: 1.5 }}>
              OANDA needs your own token in the server&apos;s environment: OANDA_TOKEN (and OANDA_ACCOUNT=live for a live account; practice is the
              default). A free practice account is enough: oanda.com → open a demo account → My Services → Manage API Access → Generate. The token
              is sent only to OANDA and never to the browser.
            </p>
          )}
        </Card>
        <Card title="Markets" className="" right={<span className="small muted">{watch.length} of 12</span>}>
          <p className="small muted" style={{ lineHeight: 1.5, marginBottom: 4 }}>
            Every trade on every market is sized by the risk per trade (Risk Manager): its stop loses {risk.risk_per_trade_usd > 0 ? "a fixed amount" : `${riskPct} % of the account`},
            {" "}{money((state.account.equity * riskPct) / 100)} USD now. A near stop gives a bigger position, a far one a smaller one.
          </p>
          <div id="markets" className="col" style={{ gap: 0 }}>
            {watch.map((m) => {
              return (
                <div key={m} className="setting market">
                  <div className="setting-text">
                    <div className="setting-title">{displayName(m)}{m === sym && <span className="badge" style={{ marginLeft: 8 }}>on your chart</span>}</div>
                    <div className="setting-sub">
                      Sized by the risk per trade{dollarPair(m) ? `. Priced in ${quoteCurrency(m)}: the account counts it in dollars at the ${displayName(dollarPair(m)!.pair)} rate when the trade opens` : ""}.
                    </div>
                  </div>
                  <div className="row wrap market-controls">
                    <button className="btn small" onClick={() => void setChart({ symbol: m })} disabled={m === sym}>Chart</button>
                    <button className="btn small ghost" onClick={() => setSetting("market", "remove", m)} disabled={watch.length <= 1}>Remove</button>
                  </div>
                </div>
              );
            })}
          </div>
          <form className="row" style={{ marginTop: 10 }} onSubmit={async (e) => {
            e.preventDefault();
            if (adding && !(await setSetting("market", "add", adding))) setAdding("");
          }}>
            <select className="select" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Market to add">
              <option value="">Add a market…</option>
              {state.markets.filter((m) => !watch.includes(m)).map((m) => <option key={m} value={m}>{displayName(m)}</option>)}
            </select>
            <button className="btn" type="submit" disabled={!adding}>Add</button>
          </form>
        </Card>
        <Card title="Strategy: ATM Models 1–5, 7A, 7B, 8A, 8B, 9 and 10">
          <Setting title="Strategy (this account)"
                   sub={state.settings.strategy === "qml"
                     ? "The QML model alone (breaker block and Fibonacci retest), without the ATM models or their conditions, on the external structure (a leg's high or low counts only once a real pullback followed it; swings inside a leg are internal and ignored). A sell (a buy is the mirror image): 1) an up-trend confirmed by a break above a swing high; 2) a close below the last higher low (MSS); 3) the breaker block inside the 50 – 61.8 % retracement; 4) the pullback reaches it, then a bearish candle closes below it: sell at the next open; 5) stop above the highest high, target the impulse low. The risk rules, the 1:1 lock and the trailing stop apply as on every trade."
                     : "The ATM models (Models 1–5, 7A, 7B, 8A, 8B, 9 and 10) with their conditions, below. Choose the QML model for an account that trades it alone."}>
            <select className="select" aria-label="Strategy" value={state.settings.strategy} onChange={(e) => void setSetting("engine", "strategy", e.target.value)}>
              <option value="sbt">ATM models</option>
              <option value="qml">QML model</option>
            </select>
          </Setting>
          <Setting title="Bot timeframes (this account)"
                   sub={state.settings.timeframes.length
                     ? `The bot trades every market of the watchlist on ${state.settings.timeframes.join(" and ")}, each timeframe on its own, whatever browser is open (the scheduler runs them all). One paper account and one trade per chart: when two timeframes have a setup on the same market, the one that executes first is taken and the other is left. Turn all off to go back to each browser's own timeframe.`
                     : "None chosen: the bot trades the strategy timeframe of each browser (below), 5m or 15m. Choose one or more here to have this account's bot trade exactly those, on every market of the watchlist, whatever browser is open."}>
            <div className="row wrap">
              {/* Every timeframe the site offers (lib/market/types TIMEFRAMES). */}
              {TIMEFRAMES.map((i) => {
                const on = state.settings.timeframes.includes(i);
                return (
                  <button key={i} className={`btn small ${on ? "primary" : ""}`} aria-pressed={on}
                          onClick={() => void setSetting("market", "timeframes", on ? state.settings.timeframes.filter((x) => x !== i) : [...state.settings.timeframes, i])}>
                    {i}
                  </button>
                );
              })}
            </div>
          </Setting>
          <Setting title="Strategy timeframe"
                   sub="The timeframe whose setups this browser shows and trades while its page is open, for this browser only: every laptop, phone or browser profile sets its own. Without bot timeframes for the account, the scheduler (/trading/api/tick) trades every device's timeframe. The paper account and the other settings are shared; one position per market at a time. The timeframe buttons above the chart change only your chart.">
            <select className="select" aria-label="Strategy timeframe" value={state.settings.interval} onChange={(e) => void setStrategy(e.target.value)}>
              {offeredTimeframes(state.settings).map((i) => <option key={i} value={i}>{i}</option>)}
            </select>
          </Setting>
          {MODELS.map((m) => <Setting key={m.key} title={m.title} sub={m.sub}>{sw(m.key as keyof typeof sbt, m.title)}</Setting>)}
          <Setting title="Shared structure validation (every model)"
                   sub="Off (the default): every model that forms is traded by its own rules alone. On: before any ATM model looks at a structure, in this order: 1) the MOMENTUM SHIFT: the first close beyond the old trend's last lower high (bearish: higher low) switches the trend and is not traded; 2) the BREAK OF STRUCTURE: the next close beyond Level 1 in the new trend; 3) a valid IMPULSE-CORRECTION at Level 2, any ONE of: 1 correction candle + 1 impulse candle closing beyond it, 2 + 2, or the same with inside bars merged into their mother candle; 4) HH and HL (bearish: LL and LH). Only then does a model apply its own rules. Otherwise WAIT, with the reason. A newer break of structure ends every setup of an older one.">
            {sw("validation", "Shared structure validation")}
          </Setting>
          <Setting title="Strict impulse (1 + 1, 2 + 2)" sub="Used only while the shared validation is on. On: the impulse after the correction has as many candles as the correction (1 + 1, 2 + 2), one closing beyond it. Off: the impulse may take more candles, until one closes beyond the correction by the break of structure. Models 7A, 7B and 10 test the area of 2 before the break, so with this on they rarely pass.">
            {sw("strict_impulse", "Strict impulse")}
          </Setting>
          <Setting title="Stop loss beyond the whole previous PD array (every model)"
                   sub="On (the default): a BUY's stop goes below the bottom of the previous demand and of the zone, a SELL's above the top of the previous supply and of the zone, plus the stop buffer (0.25 ATR): the price has to break through the whole PD array to stop the trade. Off: just inside the previous PD array's near edge (a BUY below its top, a SELL above its bottom), as the desktop app does; that stop can sit very close to the entry. The lot size follows the stop, so the risk per trade stays the same either way.">
            {sw("sl_far_edge", "Stop loss beyond the whole previous PD array")}
          </Setting>
          <Setting title="Stop loss at the nearest PD array, order block, gap or low (every model but 9 and 10)"
                   sub="On (the default): the stop goes a few points (the stop buffer) past the nearest structure that reaches beyond the zone: for a BUY the closest order block, demand, fair value gap or swing low below it, for a SELL the closest order block, supply, gap or swing high above it. A structure the price already traded through does not count. Off: only a PD array that lies wholly beyond the zone counts, which can be much further away. It works with the switch above on. The lot size follows the stop, so the risk per trade stays the same either way.">
            {sw("sl_nearest_pd", "Stop loss at the nearest structure")}
          </Setting>
          <Setting title="Area of 1 to the whole wick (Models 2, 3, 5, 8A, 8B, 9)"
                   sub="On (the default): the area of 1 runs from the Level 1 candle's body out to the furthest wick beyond Level 1 before the break of structure, so a candle that swept beyond Level 1 without closing beyond it is part of it (the whole wick). Off: the Level 1 candle alone, from its extreme to its body, as the desktop app does.">
            {sw("area_full_wick", "Area of 1 to the whole wick")}
          </Setting>
          <Setting title="No trade at an opposite QML (every model)"
                   sub="On (the default): when an ATM setup's entry comes, the bot looks for a Quasimodo level on the same candles. Bearish QM: a high, a low, a higher high, a lower low; its QML is the first high, a sell level. Bullish QM: a low, a high, a lower low, a higher high; its QML is the first low, a buy level. A BUY is not traded when a bearish QML lies inside its zone, a SELL when a bullish QML does (a QML on the same side is left alone). A QML stands until a candle closes beyond its head. The log and the setup say which QML stopped it.">
            {sw("qml_filter", "No trade at an opposite QML")}
          </Setting>
          <Setting title="When Models 1–5 do not apply" sub="Your four conditions: 1) the PD array is already mitigated; 2) there is no PD array; 3) the market comes back to the level a second time (only the first test counts); 4) the old area of 1 became the new area of 2. Such a setup is shown as invalidated with the reason; Models 7A–10 are the ones for these markets.">
            {sw("conditions", "When Models 1 to 5 do not apply")}
          </Setting>
          <Setting title="The order of the models" sub="On (the default): one trade at a time on each structure. The models are read in line, 1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9 and 10: the first whose entry comes trades the structure (on the same candle, the one earlier in line). While it trades, the others are held back and keep following the market; if its stop is hit, the next one whose setup is still valid carries on at once and can still take its own entry; at its target, the others close. Off: every model trades on its own.">
            {sw("model_order", "The order of the models")}
          </Setting>
          <Setting title="After a trade closes, the next model at once" sub="On (the default, the website's own), with the order of the models: when the trade on a structure closes, at its target, at its stop, or closed by the bot itself (the trailing stop, or by hand), the next model in line whose setup is still valid carries on at once and can take its own entry. There is no cooldown. Off: as the desktop app, only a stop hands the structure on; at the target the other models on it are closed, and a trade the bot closed early holds the structure until the price reaches its original stop or target.">
            {sw("next_after_close", "After a trade closes, the next model at once")}
          </Setting>
          <Setting title="A stop ends the structure" sub="On (the default, the website's own), with the order of the models: when the trade on a structure hits its stop (its own stop, or the bot's trailing stop), the price broke the higher low the zone held (a sell: the lower high), a market structure shift. The structure ends there: no other model takes it, not Model 1 at the Level 2 zone either, and the bot waits for the market to make a new structure. A trade at its target still hands the structure to the next model at once, and Models 2 to 5 invalidated before any trade still hand it to Model 1. Off: as the desktop app, the next model in line carries on after a stop.">
            {sw("stop_ends_structure", "A stop ends the structure")}
          </Setting>
          <Setting title="Two candles through Level 2 end the structure" sub="On (the default, the website's own): in a bullish structure, when two bearish (red) candles in a row both close below its Level 2, the higher low, every ATM setup still pending on it ends: armed, waiting for its entry, or held back, every model (Model 10 too). The bot then works on bearish setups from the next bearish break of structure (the first break against the trend, the momentum shift, is still not traded). A bearish structure the same way: two bullish (green) candles in a row both closing above its Level 2, the lower high. A trade already open keeps its stop and target. Off: as the desktop app, each model follows its own rules.">
            {sw("two_candle_shift", "Two candles through Level 2 end the structure")}
          </Setting>
          <Setting title="A mitigated PD array is not traded again (Models 9, 10)" sub="On (the default, the website's own): Models 9 and 10 wait for the price to test the previous PD array, the fair value gap or order block beyond their area. When a candle reaches that PD array while the leg after the break of structure is still making a new low (a buy: a new high), that was its first test, and the bot cannot enter on such a candle: the PD array is mitigated. The price coming back to it later is a second test, not the model's entry. Model 9 ends there, and the log says so; Model 10 ends too, unless it can still wait for a sweep of the mitigation. Off: as the desktop app, a touch made while the leg is still running is not counted, and a later wick into the same PD array is the test.">
            {sw("pd_first_test", "A mitigated PD array is not traded again")}
          </Setting>
          <Setting title="Level 3 and the target follow a new low (a buy: a new high)" sub="On (the default, the website's own): Level 3 is the lowest wick of the leg after the break of structure (a buy: the highest), and the target is the leg's lowest body (a buy: its highest body), also when that is another candle's than the one with the longest wick. Both follow the leg until the zone is tested, also after a pullback. Entries and stops stay the same, and a trade already open keeps its target. Off: as the desktop app, Level 3 stays at the first extreme once a pullback has confirmed it, and the target is that one candle's body.">
            {sw("level3_follows", "Level 3 and the target follow a new extreme")}
          </Setting>
          <Setting title="5 waves rule (five waves against the trend end it)" sub="Off (the default). On: the bot counts the waves that run against the trend inside its own range. In a bullish structure, from its top: wave 1 down, wave 2 up (not above the top), wave 3 down (a candle closes below wave 1's low), wave 4 up (not above wave 2's high). When a candle then closes below wave 3's low, that is the fifth wave: a single-candle break of structure. The structure is bearish from it, its Level 1 is wave 3's low and its Level 2 wave 4's high, the bullish setups still waiting end, and the ATM models work on bearish setups from that break (it is traded, not waited past as a momentum shift). A bearish structure the other way up: five waves up, and the fifth closes above wave 3's high. A wave ends when a candle closes beyond the other side of the candle that made its extreme; a new high above the top (a sell: a new low below the bottom) starts the count again. The log names the five waves, and the chart marks them.">
            {sw("five_waves", "5 waves rule")}
          </Setting>
          <Setting title="Enter on the first touch of the zone" sub="Off (the default): no trade on the test candle. The bot waits for the test candle to close and checks it: it reached the zone and closed inside it (not through it), after Level 3 was confirmed, without a new high (a sell: low) first, the first test of the zone, and for Models 7 and 8 after the inducement. Only then does the trade open, at the next candle's open. On: the trade opens the moment the price touches the zone's near edge (a buy: the top of the demand zone; a sell: the bottom of the supply zone), at that price, without waiting for the candle to close. Models 9 and 10 keep their own rule (a close back in the area).">
            {sw("touch_entry", "Enter on the first touch of the zone")}
          </Setting>
          <Setting title="A wick into the zone is the test" sub="On (the default, the website's own): with the first-touch entry off, a candle that reaches the zone is its test wherever it closes: inside the zone, or back on the trade side (a sell: below the supply zone; a buy: above the demand zone). The trade opens at the next candle's open. Only a candle that closes through the zone (a sell: above it; a buy: below it) ends the setup, with no trade. Off: the test candle has to close inside the zone; a candle that only wicks into it is waited past, as in the desktop app. Models 9 and 10: after the price reached the previous PD array (Model 10: or swept the mitigation), the close back may be inside the area or beyond it on the trade side.">
            {sw("wick_test", "A wick into the zone is the test")}
          </Setting>
          <Setting title="The first test comes after the price leaves the zone" sub="On (the default, the website's own): for the only-the-first-test condition (Models 1 to 5, with the conditions on), the candles of the breaking move do not count. After the BOS, the candles still inside the zone while the price keeps making new lows (a buy: new highs) are part of the break, not a test; the first test is the price coming back to the zone after a whole candle, wicks included, was away from it. Off: any touch made with a new low (high) is the first test, as in the desktop app, so the next touch is a second test and ends the setup.">
            {sw("test_after_leave", "The first test comes after the price leaves the zone")}
          </Setting>
          <Setting title="Also require a PD array" sub="An extra filter, not one of the 7 rules (off by default): a fair value gap, order block or demand zone at or below Level 2 (bearish: supply above it) must also confirm the retest.">
            {sw("require_pd_array", "Also require a PD array")}
          </Setting>
          <Setting title="Level 2 zone" sub="Models 1, 7A, 7B and 10. Low to body (the default): from the marked candle's low to the top of its body, without the upper wick (bearish: from its high to the bottom of its body). Whole candle: both wicks.">
            <div className="tabs">
              <button className={sbt.zone === "wick" ? "on" : ""} onClick={() => setSetting("sbt", "zone", "wick")}>Whole candle</button>
              <button className={sbt.zone === "body" ? "on" : ""} onClick={() => setSetting("sbt", "zone", "body")}>Low to body</button>
            </div>
          </Setting>
          <Setting title="Mark the area of 2 at point 2"
                   sub="Models 1, 7A, 7B and 10. On (the default): the area of 2 is the last bearish candle at or just before point 2 (a sell: the last bullish one), and the box reaches point 2's own wick. Off: the lowest bearish (a sell: the highest bullish) candle anywhere between Level 1 and the break of structure, and only to that candle's own wick, so the box can stand after point 2 and miss its wick, as in the desktop app.">
            {sw("zone_at_two", "Mark the area of 2 at point 2")}
          </Setting>
          <Setting title="Order block at the extreme candle"
                   sub="Models 4 (MCOB) and 5 (SCOB). On (the default): the order block is the highest bullish candle for a sell, the lowest bearish candle for a buy. Off: the last such candle before the break of structure, which can be a very small one far below (a buy: above) the real order block, as in the desktop app.">
            {sw("ob_extreme", "Order block at the extreme candle")}
          </Setting>
          <Setting title="Stop loss in pips"
                   sub={sbt.sl_pips > 0
                     ? `Every ATM model's stop loss, in pips from the entry (a pip: 0.10 on gold, 0.01 on silver and the yen pairs, 0.0001 on EUR/USD). On ${displayName(sym)}: ${sbt.sl_pips} pips = ${+(sbt.sl_pips * pip).toFixed(5)} from the entry. 0: just below the top of the previous PD array (sell: just above its bottom).`
                     : "Off (0): a buy's stop loss sits just below the top of the previous PD array and a sell's just above its bottom (by the buffer below); without one, just beyond the setup's zone. Set pips here only for a fixed distance from the entry instead."}>
            <NumberField label="Stop loss in pips" value={sbt.sl_pips} onSave={(v) => setSetting("sbt", "sl_pips", v)} step={10} min={0} unit="pips" />
          </Setting>
          <Setting title="Take profit in pips"
                   sub={sbt.tp_pips > 0
                     ? `Every ATM model's take profit, in pips from the entry. On ${displayName(sym)}: ${sbt.tp_pips} pips = ${+(sbt.tp_pips * pip).toFixed(5)} from the entry. 0: at Level 3's body (not its wick).`
                     : "Off (0): the take profit is at the body of the Level 3 candle (buy: the higher of its open and close; sell: the lower), not its wick. Set pips here only for a fixed distance from the entry instead."}>
            <NumberField label="Take profit in pips" value={sbt.tp_pips} onSave={(v) => setSetting("sbt", "tp_pips", v)} step={10} min={0} unit="pips" />
          </Setting>
          <Setting title="Stop beyond the zone" sub="How far below the previous PD array's top (sell: above its bottom) the stop loss sits, or past the zone when there is none, in units of the average true range. 0: exactly at that edge.">
            <NumberField label="Stop beyond the zone" value={sbt.stop_buffer_atr} onSave={(v) => setSetting("sbt", "stop_buffer_atr", v)} step={0.05} min={0} max={2} unit="ATR" />
          </Setting>
          <Setting title="Smallest structure pullback" sub="A pullback from a high (or a bounce from a low) has to reach this many average true ranges before that high or low counts as a Level 1. 0 = any pullback that closes beyond the extreme candle.">
            <NumberField label="Smallest structure pullback" value={sbt.min_correction_atr} onSave={(v) => setSetting("sbt", "min_correction_atr", v)} step={0.1} min={0} max={5} unit="ATR" />
          </Setting>
          <Setting title="Wait for the retest" sub="Candles a setup waits for its retest before it expires.">
            <NumberField label="Wait for the retest" value={sbt.max_wait_candles} onSave={(v) => setSetting("sbt", "max_wait_candles", v)} step={10} min={10} max={1000} unit="candles" />
          </Setting>
        </Card>
        <Card title="Automation">
          <Setting title="Running with no page open" sub={timer.state === "never"
            ? "Not set up: the bot runs only while one of these pages is open in a browser, and stops when the last one is closed or the computer sleeps. A site on Vercel cannot wake itself, so a timer service has to open the timer's address once a minute. At cron-job.org (free): create a cronjob, paste the timer's address (it ends in /api/tick?key=…; the README says how to make one), choose every minute and save. Within a minute this line shows the calls."
            : timer.state === "running"
              ? `On: a timer calls the bot${timer.everySeconds ? ` about every ${timer.everySeconds} s` : ""} (last call ${ago(timer.last, state.now)}, without a pause since ${stamp(timer.since)}). The bot keeps reading every market of the watchlist with every page closed. ${state.settings.autoTrade ? "Entries are placed by the rules alone (Auto trade is on)." : "Auto trade is off: entries are shown and wait to be placed by hand, so with no page open none is placed."}`
              : timer.state === "late"
                ? `The timer last called ${ago(timer.last, state.now)}. If this does not go back to under a minute soon, look at the job at the timer service.`
                : `Stopped: the timer has not called since ${stamp(timer.last)}, so with no page open the bot is not running. Look at the job at the timer service (cron-job.org switches a job off after repeated errors) and enable it again.`}>
            <span className={`badge ${timer.state === "running" ? "up" : timer.state === "stopped" ? "down" : timer.state === "late" ? "warn" : ""}`}>
              {timer.state === "running" ? "on" : timer.state === "stopped" ? "stopped" : timer.state === "late" ? "late" : "not set up"}
            </span>
          </Setting>
          <Setting title="Auto trade" sub="Every market in the watchlist is scanned on the strategy timeframe. On: an ATM entry made on live prices on any of them is placed on the paper account at once, by the rules alone, without its chart being open (no AI looks at it first). The account's limits on the Risk Manager page still apply: one position per market, the number of open positions, the daily loss limit, the drawdown halt.">
            <Switch label="Auto trade" checked={state.settings.autoTrade} onChange={(on) => setSetting("engine", "autoTrade", on)} />
          </Setting>
        </Card>
        <Card title="News">
          <div id="news" />
          <Setting title="No trades around news"
                   sub="On (the default): no ATM model opens a trade on a market from the time set before a release of the economic calendar to the time set after it, when the release concerns that market: a currency pair by its two currencies; gold, silver, the indexes and oil by the dollar; a release for all currencies, every market. An entry that comes in that time is shown and logged as not traded, and is never bought later. Positions already open keep their stop and target.">
            <Switch label="No trades around news" checked={news.enabled} onChange={(on) => setSetting("news", "enabled", on)} />
          </Setting>
          <Setting title="Which news" sub="Medium and high impact releases (the default), or only the high impact ones (central bank decisions, the US jobs report, inflation).">
            <div className="tabs">
              <button className={news.impact === "medium" ? "on" : ""} onClick={() => setSetting("news", "impact", "medium")}>Medium and high</button>
              <button className={news.impact === "high" ? "on" : ""} onClick={() => setSetting("news", "impact", "high")}>High only</button>
            </div>
          </Setting>
          <Setting title="Before a release" sub="No new trade from this long before it.">
            <NumberField label="Minutes before a release" value={news.before_minutes} onSave={(v) => setSetting("news", "before_minutes", v)} step={5} min={0} max={720} unit="min" />
          </Setting>
          <Setting title="After a release" sub="Until this long after it.">
            <NumberField label="Minutes after a release" value={news.after_minutes} onSave={(v) => setSetting("news", "after_minutes", v)} step={5} min={0} max={720} unit="min" />
          </Setting>
          <p className={`small ${news.enabled && state.news.error ? "down" : "muted"}`} style={{ lineHeight: 1.5, marginTop: 8 }}>
            {!news.enabled ? "Off: the calendar is not read."
              : state.news.error
                ? `The calendar could not be read (${state.news.error}). ${state.news.read > 0 ? `The copy read ${ago(state.news.read, state.now)} is used meanwhile.` : "No copy is kept yet, so no trade is held back around news until it can be read; the server tries again every ten minutes."}`
                : state.news.read > 0
                  ? `The calendar (this week's releases, published by Forex Factory) was read ${ago(state.news.read, state.now)}; the server reads it once an hour. ${state.news.coming.length} release${state.news.coming.length === 1 ? "" : "s"} ahead for your markets are on the Live Trading page.`
                  : "The calendar is read at the bot's next run."}
          </p>
        </Card>
        <Card title="Trading hours">
          <div id="hours" />
          <Setting title="Trading hours (Pakistan time)"
                   sub="On (the default): no new trade on a currency pair (EUR/USD, GBP/USD, USD/CHF ...) from the first time below, and none on any market (gold, silver, the indexes, oil too) from the second, until the third. The times are Pakistan time, UTC+5 all year; every other country sees the same moments in its own time (shown below). An entry in that time is shown and logged as not traded, and is never bought later. Positions already open keep their stop and target.">
            <Switch label="Trading hours" checked={hours.enabled} onChange={(on) => setSetting("hours", "enabled", on)} />
          </Setting>
          <Setting title="Currency pairs stop at" sub={`No new trade on a currency pair from then (${utcOf(hours.currencies_from)} UTC, ${yourTime(hours.currencies_from)} your time).`}>
            <TimeField label="Currency pairs stop at (Pakistan time)" value={hours.currencies_from} onSave={(v) => setSetting("hours", "currencies_from", v)} />
          </Setting>
          <Setting title="Every market stops at" sub={`No new trade on any market from then (${utcOf(hours.all_from)} UTC, ${yourTime(hours.all_from)} your time).`}>
            <TimeField label="Every market stops at (Pakistan time)" value={hours.all_from} onSave={(v) => setSetting("hours", "all_from", v)} />
          </Setting>
          <Setting title="Trading again from" sub={`New trades on every market again from then (${utcOf(hours.until)} UTC, ${yourTime(hours.until)} your time).`}>
            <TimeField label="Trading again from (Pakistan time)" value={hours.until} onSave={(v) => setSetting("hours", "until", v)} />
          </Setting>
          <p className="small muted" style={{ lineHeight: 1.5, marginTop: 8 }}>
            {hours.enabled
              ? `Now: currency pairs trade from ${hours.until} to ${hours.currencies_from}, every other market from ${hours.until} to ${hours.all_from} (Pakistan time). Your time zone: ${yourZone()}.`
              : "Off: the bot opens trades at any hour."}
          </p>
        </Card>
        <SecurityCard toast={toast} />
        <Card title="Database">
          <DatabaseInfo status={state.databaseStatus} onSave={async () => {
            const error = await act("save");
            toast(error || "Saved.", error ? "error" : "success");
          }} />
        </Card>
      </div>
    </>
  );
}

// A Pakistan time of day ("22:00", UTC+5) in the viewer's own time, today.
function yourTime(hhmm: string): string {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  const d = new Date();
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(m[1]), Number(m[2])) - 5 * 3_600_000;
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function yourZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "your browser's"; } catch { return "your browser's"; }
}
