# Shadow Trading (`shadow-trading`)

A forex trading desk for Shadow OS: gold (XAU/USD), silver (XAG/USD), the
euro (EUR/USD) and the other dollar pairs. Prices and a chart on the left; on the
right, the setup the trader's own strategy (**SBT Model 1**) has found, what
a panel of AI analysts (models hosted by NVIDIA) says about that setup, the
trade that follows from it, and every trade that was made. The models do
not trade on their own view: every trade comes from the strategy.

- **Application id:** `org.shadow.trading`
- **Binary / package:** `shadow-trading` / `shadow-trading`, single instance
- **Mode:** **paper trading**. Orders are simulated against live prices on an
  account kept on this computer. No order leaves the computer and no real
  money is involved. There is no real-money mode in this version (see
  [Limits](#limits)).

This is not financial advice. Language models and indicators describe the
past; neither predicts prices reliably, and several models agreeing is not
evidence that a trade will win. Simulated results usually look better than
real ones.

## How a trade is decided

1. **Prices.** In real time: the data service pushes every trade of the
   selected market, its candles and the watchlist's 24-hour tickers over one
   WebSocket connection (`marketstream.*`), and the chart is redrawn at most
   every 80 ms. Stops and targets are checked on those prices. The history
   comes from ordinary requests (`marketdata.*`), which are also the
   fallback: without the stream, prices are fetched every 5 seconds, and the
   chart's header says which of the two is in use ("Real time" or "Every
   5 s"). A stream that drops is reconnected after 1, 2, 5, 10 and then every
   30 seconds.
2. **Skills** (`skills/`, plain C++17, no Qt):
   - *TA Indicators*: EMA 20/50/200, RSI 14, MACD 12/26/9, Bollinger bands
     20/2, ATR 14, volume against its 20-candle average.
   - *SMC Patterns*: swing points, breaks of structure and changes of
     character, order blocks, fair value gaps, liquidity sweeps, and where
     price sits in the current range.
   These are fixed formulas on closed candles. They measure; they do not
   predict.
3. **SBT Model 1** (`core/sbt.cpp`, plain C++17, unit-tested in
   `tests/test_sbt.cpp`): the trader's strategy, and the only source of
   trades. One engine for both directions; bearish mirrors bullish:
   1. a proper **1-2-3** of the **external** structure: Level 1 the
      external high (the top of the last leg, confirmed by a valid pullback:
      a candle closing below the low of the candle that made it), Level 2
      the lowest low of the pullback after it. Swings inside a leg or inside
      the pullback are internal structure and are never Level 1, 2 or 3;
      a close above an internal lower high is no setup;
   2. a **break of structure** (BOS): a candle **closes** above Level 1;
   3. the **Level 2 zone**: the lowest **bearish** candle between Level 1
      and the BOS, its whole range (or low to body, *Level 2 zone*); no
      bearish candle there, no setup;
   4. **Level 3**: the top of the leg after the BOS, confirmed by a valid
      pullback (a close below the low of the candle that made it) or by a
      candle that comes back to the zone without a new high; it follows a
      new high until then, also through pauses inside the leg; **once
      confirmed it stays there** (a later new high does not move Level 3 or
      the target);
   5. the **retest**: by default (*Enter on the first touch of the zone*,
      `sbt/touch_entry`, on) the trade opens **the moment the price touches
      the zone's near edge** (a buy: the top of the demand zone; a sell: the
      bottom of the supply zone), at that price, or at the candle's open
      when it opened inside the zone already; nothing waits for the candle
      to close. The touch counts only once Level 3 is confirmed and when it
      is not a new extreme, as the first test of the zone (Models 1 to 5),
      after the inducement (Models 7A to 8B). With the option off, the
      candle must reach the zone **and close inside it** (for Models 3 to 5
      also inside its fair value gap), and a candle closing **below** the
      zone makes the setup invalid;
   6. **the entry**: at the touch (with the option off: at the next
      candle's open), take profit at **Level 3**, the stop loss **just
      below the top of the previous PD array** (a sell: just above its
      bottom) by a quarter ATR (*Stop beyond the zone*): the nearest
      unbroken PD array of the setup's side (fair value gap not yet
      filled, order block, demand or supply zone) beyond its zone, for
      **every model** (Models 9 and 10: the PD array they wait for).
      Only without one does a model keep its own stop past its zone (for
      Model 1 past the demand (supply) zone and Level 2; with the option
      off, also past the testing candle's own wick); Model 10's sweep
      entry keeps its stop below the sweep;
      entered whatever its reward/risk (no minimum). Fixed distances in pips
      are an option (*Stop loss in pips*, *Take profit in pips*, `sl_pips`,
      `tp_pips`; 0, the default, is off): a pip is ten points, 0.10 on gold,
      0.01 on silver and the yen pairs, 0.0001 on EUR/USD.

   These follow the strategy's own 7 rules (a proper 1-2-3, a BOS, the
   lowest bearish candle at 2 marked, wait for the test, the testing candle
   must not close beyond the zone, enter at the next candle's open, target
   Level 3); `tests/test_sbt.cpp` replays the strategy's own bullish and
   bearish charts candle by candle with the default settings.

   **PD arrays** are an optional extra, off by default (*Also require a PD
   array*): fair value gaps, order blocks (the last opposite candle before a
   displacement) and demand zones (a small-bodied base before a
   displacement); for a bearish setup supply. Valid only if on the setup's
   side, at or below Level 2 (bearish: at or above), within 1.5 ATR,
   unbroken (no close through it), a gap not yet filled, and reached by the
   move into the zone; the candle that marks the zone does not confirm
   itself. They are listed with a setup when present; only with the filter
   on must one confirm the retest.

   External structure, as the engine follows it: a bullish BOS makes Level 2
   the external (protected) low and starts the leg up; the leg's top becomes
   the external high at its valid pullback. The next close above that high
   is the next bullish setup; a close below the external low is a bearish
   one (Level 1 that low, Level 2 the highest point between). The structure
   starts from the first candle's range; a break of that start range only
   starts the structure and is never a setup.

   Only closed candles decide; the forming candle gives the entry's open
   and an "in the zone now" note that is shown, never acted on. Nothing is
   recomputed later: an entered setup keeps its levels. Each setup (one per
   Level 1 and market) enters at most once, also after the market is opened
   again or the application restarts (the handled setups are kept with the
   paper account), and is placed by hand at most once. Candles missing after
   a gap (the computer slept) are read as history, not traded. An entry is
   never traded late: only while its candle is the one forming, or when the
   previous read of the market was in that candle at most a minute ago. An
   entry whose candle closed before the market was read again (no prices for
   a while) is **missed**: logged, shown as "Missed" on the card and as
   "entry · missed" on the chart, and never bought a candle later at another
   price. The strategy's own entry mark is drawn only for a setup that was
   not traded; a traded one shows the paper trade's mark alone, so one trade
   is never drawn as two (the website: the same rule). Work per candle is constant: the engine
   keeps its own state (swings, setups, PD arrays, a bounded window of
   candles) and never rescans the history. When a market or interval is
   opened, its history is read once as **history**: setups found there are
   shown but never traded, except an entry whose candle is the one forming
   now. A setup expires without a retest within 200 candles.
   **SBT Model 2** (the trader's second model, same engine, bullish and
   bearish; *Settings → Strategy*, `sbt/model2`, on by default) uses the
   same proper 1-2-3 and BOS, then:
   1. the **area of 1**: the Level 1 candle from its high down to the top of
      its body (bearish: from its low up to the bottom of its body);
   2. a **demand candle**: the last bearish candle before the BOS (bearish:
      a supply candle, the last bullish one) whose **body touches the area
      of 1**; without one there is no Model 2 setup;
   3. the zone is the area of 1: wait for the market to come back and test
      it; a candle that closes below it (bearish: above) ends the setup;
   4. entry at the next candle's open, target the area of 3 (Level 3).
   The model's pictures show no stop: it sits at the previous PD array
   (above); without one, below the area of 1 and the demand candle
   (bearish: above the area and the supply candle) by the same quarter ATR
   as Model 1's. Both models can be found on the same
   structure (Model 1's zone at Level 2, Model 2's at Level 1); the first
   one whose entry comes trades it (see *The order of the models* below);
   the setup card, the signal panel, the log and the AI review say which
   model a setup belongs to, and the chart marks Model 2's demand (supply)
   candle.
   Either model can be switched off (`sbt/model1`, `sbt/model2`).

   **SBT Model 3** (`sbt/model3`, on by default), bullish and bearish, on the
   same 1-2-3 and BOS:
   1. a **fair value gap** of the move through Level 1 (a gap between one
      candle's high and the low of the candle two later; bearish: low and
      high) **overlaps the area of 1**. It is often the gap the BOS candle
      itself leaves, which is complete when the next candle closes: the
      setup arms then;
   2. the zone is the area of 1: wait for the test; a candle that closes
      below it (bearish: above) ends the setup;
   3. entry at the next candle's open, target the area of 3.
   The stop sits at the previous PD array; without one, beyond the area of
   1 and the gap by the same quarter ATR.
   Only on the **external structure** it was found on: Level 3 must be a
   new extreme of the leg after the BOS candle (the market back at the area
   of 1 right after the BOS candle, before any leg, ends the setup), and a
   newer break of structure, either way, replaces the structure and ends a
   setup still waiting for its test.
   The chart draws the gap (FVG) with the area of 1.

   **SBT Model 4** (`sbt/model4`, on by default), bullish and bearish, on the
   same 1-2-3 and BOS:
   1. the **MCOB**: the last bearish candle before the BOS (bearish: the last
      bullish one);
   2. a **fair value gap after it**: the first gap of the move after the
      MCOB, up to the BOS candle's own (a candle's high below the low of the
      candle two later; bearish: a low above the high two later); without
      one there is no Model 4 setup. When the gap is the BOS candle's own,
      the setup arms when the next candle closes;
   3. the zone is the MCOB candle (its low to its high): wait for the test;
      a candle that closes below it (bearish: above) ends the setup;
   4. entry at the next candle's open, target the area of 3.
   The picture shows no stop: it sits at the previous PD array; without
   one, below the MCOB and Level 2 (bearish: above) by the same quarter ATR
   as Model 1's. The chart marks the MCOB and
   draws the gap (FVG) after it. **Model 1 and Model 4 never share a
   structure**: when Model 4 is made, Model 1's setup on the same 1-2-3 is
   left (shown with the reason "Model 4's structure"); without a gap after
   the MCOB it is Model 1's; and when Model 1 already triggered before the
   BOS candle's own gap completed, Model 4 is left.

   **The hand-over to Model 1.** When a setup of **Models 2, 3, 4 or 5** is
   invalidated, its structure carries on as **SBT Model 1** (the Level 2
   zone) automatically, if Model 1's own rules still allow it. Behind
   Models 2, 3, 4 and 5 it is held back: it follows the market without
   trading (Level 3, condition 3), and when the model ahead of it is
   invalidated it is armed; when the candle that invalidates it closes
   inside the Level 2 zone, that candle is Model 1's retest and the trade
   opens at the next open. There is no hand-over when Model 1 is off,
   already ended by its own rules (a close through the Level 2 zone, a
   second test, mitigated, the overlap, no zone candle), its zone was tested
   while the other model still had the structure, the other model traded
   it, or a newer break of structure replaced it. **Models 7A, 7B and 10 are
   never handed on**: invalidated, the model is closed and waits for the
   market to make a new structure. The activity log says which: "The
   structure carries on as SBT Model 1" or "Closed: the bot waits for the
   market to make a new structure", and the SBT card shows "taken over from
   SBT Model 4".

   **The order of the models** (`sbt/model_order`, on by default; *Settings
   → Strategy → The order of the models*). **One trade at a time on each
   structure**, the models read **in line: 1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9
   and 10**:
   - every model is armed by its own rules, side by side; on each candle
     they are checked in that line, and **the first whose entry comes
     trades the structure** (two on the same candle: the one earlier in
     line; with the touch entry too);
   - while it trades, the others on the structure are **held back**: they
     follow the market without trading and their card says "SBT Model X is
     trading the structure (if its stop is hit, this model carries on)";
   - when its **stop is hit**, the held models **carry on at once**, in
     line: the first one whose setup is still valid is armed again (the
     log: "SBT Model 3 was stopped out, so the structure carries on as SBT
     Model 4 at once"; the card: "taken over from SBT Model 3 (stopped
     out)"; the stopped trade's log: "the stop was reached; the structure
     carries on as SBT Model 4") and can take its own entry, on that
     candle too when it closes in its zone. Its trade is held to the same
     rule, so a structure can go 3 → 4 → 10 until one of them reaches its
     target;
   - when it **reaches its target** (or is not taken), the held models are
     **closed**: "SBT Model X traded the structure first", and the bot
     waits for a new structure;
   - a held model whose zone is tested while another one trades is closed
     ("its zone was tested while SBT Model X was trading the structure
     (only the first test counts)", condition 3), and one its own rules end
     meanwhile is closed by them;
   - a Model 3 or 5 whose gap completes one candle after the BOS is not
     made when another model has already traded the structure to its
     target.
   The paper account holds one position per market and closes a stopped
   one before it reads the strategy's new entries, so the next model's
   entry is taken at once. Models 2 to 5 invalidated still hand their
   structure to Model 1 (above), and Model 1 is still held behind Model 4's
   structure. With the order off, every model follows its own rules side by
   side.

   **SBT Model 5** (`sbt/model5`, on by default), bullish and bearish, on the
   same 1-2-3 and BOS:
   1. the **SCOB**: the last bearish candle before the BOS that sits **on
      the area of 1** (its range touches the Level 1 candle from its high
      down to its body; bearish: the last bullish candle on the Level 1
      candle from its low up to its body);
   2. a **fair value gap right after it** (its high below the low of the
      candle two later; bearish: its low above the high two later); without
      one there is no Model 5 setup;
   3. the zone is the SCOB candle: wait for the test; a candle that closes
      below it (bearish: above) ends the setup;
   4. entry at the next candle's open, target the area of 3.
   The picture shows no stop: it sits at the previous PD array; without
   one, below the SCOB (bearish: above) by the same quarter ATR. When Model 4's last opposite candle is on the area
   of 1 it is a SCOB, and the setup is Model 5's (not both); with Model 5
   switched off, Model 4 takes it. The chart marks the SCOB and the gap.

   **SBT Models 7A and 7B** (`sbt/model7a`, `sbt/model7b`, on by default),
   bullish and bearish, trade the **area of 2** (Model 1's zone, the lowest
   bearish candle at Level 2):
   1. a proper 1-2-3; the demand at the area of 2 was **already tested
      before the BOS** (price left it and came back into it);
   2. **7A**: after Level 3 the market creates a **support** above the area
      of 2 to induce buyers to buy early (the pullback's low, confirmed by a
      candle closing above the high of the candle that made it; a support
      made before the final Level 3, while the leg was still rising, does
      not count); **7B**:
      before the BOS the market created an **IDM order block** above it (a
      bearish candle whose high a later candle closed above);
   3. the market breaks that support (order block) and tests the area of 2;
      a test before the inducement formed ends the setup;
   4. the testing candle must not close below the zone; entry at the next
      candle's open, target the area of 3; the stop at the previous PD
      array, without one below the zone and Level 2.

   **SBT Models 8A and 8B** (`sbt/model8a`, `sbt/model8b`) trade the **area
   of 1** when **no PD array is on it or overlaps it** (no fair value gap,
   order block or demand zone, no bearish candle on it between Level 2 and
   the BOS; a gap the BOS candle leaves on it ends the setup): **8A** after
   a support above the area of 1, **8B** after an IDM order block above it
   in the leg to Level 3 (a bearish candle whose high a candle making a new
   high closed above), broken, and the test of the area of 1. The stop sits
   at the previous PD array, without one below the area of 1.

   **SBT Model 9** (`sbt/model9`): the area of 1 with no PD array on it and
   **no inducement** (when a support or an IDM order block forms, the setup
   ends: it is Model 8's). The **previous PD array** below the area of 1 (the
   nearest unbroken one above Level 2) is waited for: **1st condition**, a
   candle wicks into it and closes within the area of 1 (not beyond its
   far edge): entry at the next open; **2nd condition**, a candle touches it and closes below the area
   of 1: entry only after a candle closes back in the area, at the next
   open. A close below the PD array ends the setup; the stop sits just below
   its **top** (bearish: just above its bottom); target the area of 3. The chart draws the PD array, and for Models 7 and
   8 the support (resistance) or the IDM order block.

   **SBT Model 10** (`sbt/model10`): Model 9 at the **area of 2**: a PD
   array was already tested at the area of 2 (its demand tested before the
   BOS) or overlaps it, and there is **no inducement** above it (a support
   or an IDM order block ends it: Model 7's). The previous PD array below the
   area of 2 (the nearest unbroken one) is waited for: a wick into it that
   closes within the area of 2 (1st condition), or a close back in the
   area after a candle touched it and closed below (2nd condition); entry
   at the next open, the stop just below the **top** of that PD array
   (bearish: just above its bottom), target the area of 3.
   **Or the mitigation** (3rd condition): the test of the area of 2 before
   the BOS (its lowest low). After Level 3, a candle sweeps below it and a
   candle closes within the area of 2: entry at the next open, the stop
   below the sweep, the area of 2 and Level 2. This way needs no previous
   PD array, so Model 10 is also armed when there is none (then only the
   sweep can trigger it). The chart draws the mitigation as a dashed line.

   **The shared validation, before every model** (`sbt/validation`, on by
   default): the trader's order of work, run once for each break of
   structure, every model (1–5, 7A, 7B, 8A, 8B, 9, 10) using the result; the
   models' own rules are not changed:
   1. **the momentum shift**: the first close beyond the old trend's last
      lower high (bearish: last higher low) switches the trend. It is **not
      traded** ("WAIT: momentum shift …"); its Level 1 and Level 2 are the
      shift's high and low;
   2. **the break of structure**: the next close beyond Level 1 in the new
      trend. Level 1 is an external point: a high becomes one only when the
      pullback closes below its candle's low and is at least
      `sbt/min_correction_atr` ATRs deep (1 by default, measured with the
      ATR of when the high was made). A newer break, either way, ends every
      setup still waiting on an older structure (Model 10 not by an
      opposite break, which its 2nd condition allows);
   3. a valid **impulse-correction at Level 2**, ANY ONE of: **Pattern 1**,
      one correction candle and one impulse candle closing above its high;
      **Pattern 2**, two and two, an impulse candle closing above the
      correction's highest high; **Pattern 3, the inside bar rule**, inside
      bars merged into their mother candle and Pattern 1 or 2 read on what
      is left; three correction candles in a row are no pattern.
      *Strict impulse* (`sbt/strict_impulse`, on): 1 + 1 and 2 + 2; off, the
      impulse may take more candles until the BOS (Models 7A, 7B and 10 test
      the area of 2 before the BOS, so with it on they rarely pass);
   4. **HH and HL** (bearish LL and LH): Level 2 beyond the momentum shift's
      low and the trend's previous Level 2 ("WAIT: Level 2 is not a higher
      low").
   Then each model applies its own rules; every one (but 9 and 10, whose
   rule is a close back in the area) enters on the first touch of its zone
   (with *Enter on the first touch* off: on a candle that closes inside it,
   at the next open), and one structure gives one
   trade (a second model with the identical entry, stop and target is
   skipped: "the same trade as SBT Model …"). On two years of 1h gold
   (PAXG, Nov 2024 – Dec 2026) this took 44 trades, 21 to the target
   (47.7 %, +19.3R) with the strict impulse, and 109 (40.4 %, +25.7R)
   without; before the momentum shift step, 196 trades, 36.2 %, −2.9R. A
   sample of one market, not a promise. Switched off, the models apply
   their own rules alone.

   **When Models 1–5 do not apply** (the trader's conditions, `sbt/conditions`,
   on by default):
   1. **the PD array is already mitigated**: the zone was tested before the
      BOS (price left it and came back into it; Model 1's Level 2 zone, the
      MCOB, the SCOB);
   2. **there is no PD array**: Models 2–5 arm only with theirs (the demand
      candle, the gap, the MCOB, the SCOB), and Model 1's zone is the order
      block at Level 2 itself; without one, Models 8A–10 apply;
   3. **the market comes back to the level a second time**: only the first
      test counts (a candle that reached the zone while still making a new
      extreme was the first test);
   4. **the old area of 1 became the new area of 2**: the area of 2 of a new
      structure overlaps the previous structure's area of 1 on the same side
      (both demands overlap).
   Such a setup is shown as invalidated with the reason, never traded;
   Models 7A–10 are the ones for these markets. Switched off, Models 1–5
   follow their own rules alone.

   **BUY 1 / SELL 2 / BUY 3 / SELL 4 / BUY 5 / SELL 7A / BUY 8B / SELL 9 /
   BUY 10**: every entry on the charts carries the number
   of the model it came from (the current setup's entry, and the paper
   account's trades, which keep their model in their reasoning, "[SBT Model
   3] …"). Several models can take the same
   structure: their zones differ (Model 1 at Level 2, Models 2 and 3 at
   Level 1, Model 4 at the MCOB, Model 5 at the SCOB, Models 7A, 7B and 10
   at the area of 2, 8A, 8B and 9 at the area of 1), so the market usually
   reaches Model 2's, 3's or 5's first; with the order of the models one of
   them trades the structure at a time (a stop hands it to the next), and
   with one position per market the risk rules let only one of them trade.
4. **No AI looks at a setup before it trades.** When an SBT setup is made
   (the retest, entry at the next open) the trade is opened at once by the
   rules alone: **no AI analysis, no AI confirmation, no confidence or
   agreement minimum and no reward/risk minimum** (no stop-distance limits
   or cooldown after a loss either). A setup is never sent to the AI on its
   own, so nothing waits for a model. The AI team reviews a setup only when
   you ask (*Review setup now*, or a trade question in the AI Desk): every
   model on the panel gets the market snapshot (the last 40 candles,
   indicators, structure, the higher timeframe) and the setup, with the
   strategy's rules in its instructions, and answers with one JSON object:
   the setup's direction to confirm it, hold to reject it, a confidence and
   its reasoning. **The review is shown only: it never decides a trade.** What still applies is what an order needs
   (a stop and target on the right sides, a size) and the account's own
   limits on the Risk page: one position per market, the number of open
   positions, the daily loss limit and the drawdown halt.

   Every model is one of **NVIDIA's hosted models**, reached through one
   endpoint (`https://integrate.api.nvidia.com/v1`, `/chat/completions`)
   with one key. The panel has four roles, each briefed with its skills
   (`prompts/skill-*.md`, compiled into the binary):

   | Role | Checks | Skill briefs | Built-in models |
   |---|---|---|---|
   | Analysis (the team) | six seats, one per model, see below | TA Indicators, SMC Patterns, Risk Engine | Mistral Large 4, GLM 5.3 Flash, Gemma 3 12B, Nemotron 3.5 Lightning, Laguna XS 2.1, Gemma 3 4B |
   | Reasoning | argues against the setup first | SMC Patterns, TA Indicators, Risk Engine | Kimi K3.1 Pro, Nemotron 3 Ultra, Step 5 Preview |
   | Vision | also gets a picture of the chart and finds the 1-2-3 in it | Chart Reading, SMC Patterns, Risk Engine | Nemotron 3.5 Super VL, Nemotron 3 Nano Omni, Cosmos Reason 2 |
   | Compute | distances to stop and target in ATRs, reward/risk | TA Indicators, Risk Engine | MiniMax M3.1 Flash, Nemotron 3.5 Bolt |

   All fourteen ids were in NVIDIA's public model list in late November 2026.
   The Model Panel switches models on and off, tests each one, adds any other
   chat model from NVIDIA's list and restores the built-in panel.

   **The analysis team.** Each member checks the setup from one seat: the
   trend it trades with or against, the quality of the break (momentum), the
   stop and target against volatility, the 1-2-3 and the PD arrays
   (structure), the candles of the zone and the retest, the higher
   timeframe. Then, in the *team review*, every member sees its teammates'
   calls and makes its final call (told that agreement is not evidence); it
   can be switched off (*Model Panel → Analysis → Team review*).

   A model that fails, refuses or answers with something other than the JSON
   object is left out of that review and shown with the reason; its vote is
   never guessed. A model gets 180 seconds (*Time to answer*, 30 to 600) and
   is asked once more after a timeout, "too many requests" or a server
   error. At most six questions are with the service at a time.

   The rule-based analyst and the models' own buy/sell analysis of earlier
   versions no longer take part in trading.
5. **Risk Engine** (`core/risk.cpp`). Fixed arithmetic that no model takes
   part in, applied to the strategy's entry. For an SBT trade it checks only
   a stop and target on the right sides, one position per market and a
   maximum in total, a daily loss limit and a drawdown limit that halts
   trading until you resume it (no confidence, agreement or reward/risk
   minimum, no stop-distance range and no cooldown), and sets the order size: a set
   share of the account lost if the stop is hit, never more than the balance
   covers, and never more than one position's share of the account (a third
   with three positions allowed), so a tight stop cannot put everything into
   one trade.
6. **Execution Engine** (`core/paper.cpp`). With *Auto trade* on, an SBT
   entry that passes the rules is placed on the paper account: a market order
   with fee and slippage, long or short, its stop and Level 3 as its levels. The stop and target are checked on every
   price update; a stop fills at the stop or, if price has gone past it, at
   the worse price; a target fills at its price; when one update covers both,
   the stop is assumed first. An SBT entry the other way closes the open
   position first. With *Auto trade* off (the default) the signal is shown and
   *Place paper trade* places it by hand.

Everything on screen is real: prices from the exchange, setups from the
strategy's rules, verdicts from the models that answered, statistics from the
trades the account made.

**On the screen.** The signal panel has an *SBT Model 1* card: the
direction (green for bullish, red for bearish), the status (armed and waiting
for the retest, price in the zone now, retest confirmed, entered, Level 3
reached, stopped, invalidated with the reason), Levels 1, 2 and 3, the zone,
any PD arrays found with it and the team's review. The AI chart draws the
current setup only: the Level 2 zone, the lines of Levels 1, 2 and 3 (3
dashed while it forms), the BOS and retest marks and the entry; past setups
are not drawn. The PD arrays in play (FVG blue, order blocks violet, demand
green, supply red, dashed) are drawn only with the PD filter on. The strategy's settings are under
*Settings → Strategy: SBT Model 1* (`[sbt]` in the file:
`require_pd_array`, `zone=wick|body`, `stop_buffer_atr`,
`pd_distance_atr`, `max_wait_candles`, `min_correction_atr`, `sl_pips`, `tp_pips`, `model1`, `model2`, `model3`, `model4`, `model5`, `model7a`, `model7b`,
`model8a`, `model8b`, `model9`, `model10`, `conditions`, `model_order`, `validation`, `strict_impulse`).

## The AI Desk

A conversation with an analyst that follows it, and the market, for as long
as the application runs, whatever page is open. Nothing has to be started and
there is no "Analyze" step: every message is taken in as it arrives.

**Layers, none of which waits for another.**

1. *Accepted.* `DeskEngine::post()` puts the message in the conversation and
   returns at once (well under a millisecond); the box is emptied only then.
   The box is never locked: a message can be written and sent while answers
   to earlier ones are still being written. A draft has a token, so the same
   draft sent twice (a double Enter) is one message. Messages keep their order.
2. *Read*, on the next turn of the event loop, by `core/desk.cpp` (no model):
   the market named (BTC, ETH, gold, EUR/USD, … resolved to a market on the
   list), price levels (only where the words around a number make it one:
   "approaching 95,000", "stop at 95.8k", not "RSI 72" or "the 200 EMA"; and
   only within half to twice the live price), indicator and chart
   observations (RSI divergence, overbought, MACD cross, patterns, structure,
   trend, news), which way the message leans, the trade being weighed, and
   whether it asks something. The chips under a message show what was taken
   from it. Levels are compared with the live price at once.
3. *Understood* in the background by a quick model (`desk/fast_model`,
   built-in Nemotron 3.5 Bolt), which gets only the new messages, the running
   summary and the market's current analysis, never the whole conversation
   again, and returns what to add (observations, levels, plan, which messages
   want an answer, a new summary). Messages that arrive while it works are
   read together in its next request.
4. *Answered* when a message asks something. A question that only asks for
   live facts (price, RSI, MACD, trend, the team's call, the open position,
   the levels named) is answered at once from the live data, without a model.
   Other questions are answered by a model, streamed word by word: the deeper
   one (`desk/deep_model`, built-in Kimi K3.1 Pro) for trade decisions and
   analysis, the quick one for short questions. The answer gets the
   accumulated analysis, the live readings of the market, the analysis team's
   last call and the recent conversation, and is told to keep apart what the
   trader said, what the live data shows and what the team concluded. Several
   answers can be under way at once; each stays below its question and can be
   stopped (what was written stays) or asked again.

**The analysis kept** (one per market, `core/desk.h`): signals by side,
indicator observations, levels with their distance from the live price, the
trade weighed (side, entry, stop, target, reward/risk or what is wrong with
it), the assessed bias, conclusions, a running summary, and every change with
its time. Each entry says where it came from: *you* (what the trader said,
also when a model read it from their words), a model by name, the live market,
or the analysis team. Only the changed fields are updated.

**The market side**, independent of the conversation: the live price against
every level named (a note when it comes close, half an ATR on the chart's
market, and when it crosses), the chart's indicator readings compared every
few seconds (RSI zone, MACD state, trend, structure events, listed as market
signal changes), and the analysis team. A trade question about the chart's
market starts the team in the background when its last call there is missing
or older than two candles; the answer does not wait for it, and the team's
call arrives as a note and becomes the market's bias. While the team works,
its call as it forms (the analysts that have answered so far) is shown on the
signal panel and in the desk's task list; it is never traded on.

**Live status** (right column): whether the desk runs, the conversation
monitored (messages read, the last one), the model reading (on, no key, an
error), the market feed (stream, polling, error), the last update and where
it came from, and each task under way with its model, stage and how long it
has run. Each value comes from a real event; nothing is shown as live that is
not.

**Without a key** the desk still reads every message, keeps the analysis,
watches the levels and answers live facts; for an opinion it says that a
model is needed. Nothing is sent anywhere.

The conversation and the analysis are saved in `desk.json` (mode 600) and come
back at the next start. An answer cut off by closing the application is
marked so and can be asked again; a message that was not yet read by the
model is read then.

## The window

The window is always dark with a violet accent, whatever the system theme
(`Shadow::Appearance::pin()`; the user's settings are neither read for these
two nor changed).

- **Live Trading**: the markets with 24-hour lines, chart, the signal (action,
  confidence, entry, stop, target, reasoning), models and skills, live trades,
  portfolio, risk.
  **Forex only.** The markets are gold (XAUUSD), silver (XAGUSD) and EUR/USD
  to start with, and the other pairs with the US dollar, the **Nasdaq 100
  (NAS100)**, the **Dow Jones 30 (US30)** and **US oil (USOIL, WTI crude)**
  can be added; the account is counted in dollars. The indices and oil are
  OANDA's CFDs (`NAS100_USD`, `US30_USD`, `WTICO_USD`): an OANDA account
  that does not offer CFDs (some regions) leaves them out of *Add a market*.
  Their pip for the fixed exits is one index point (NAS100, US30) and one
  cent (USOIL); TradingView shows OANDA's own charts of them
  (`OANDA:NAS100USD`, `OANDA:US30USD`, `OANDA:WTICOUSD`). The Desk reads
  them in a message by symbol or by name ("nasdaq", "us100", "dow", "oil",
  "wti", "crude"). Their candles come from **OANDA** (its v20
  REST API, with the trader's own token: *Settings → Prices: OANDA*; a free
  practice account is enough). FOREX.com, whose charts TradingView shows,
  has no public price service; OANDA's prices of the same markets differ
  from FOREX.com's by a few cents (gold) or a fraction of a pip. Without a
  token there are no prices, and the chart says where to add one. There is
  no crypto any more: a `kind=crypto` left in the settings file by an
  earlier version's switch is not followed (only the test suite, through
  `SHADOW_TRADING_MARKET_KIND`, still drives the crypto service its stand-in
  speaks), and OANDA's markets have a list of their own (`fx_watchlist`),
  so a list saved for earlier services starts afresh as gold, silver and
  the euro.
  **An open position stays on show.** While a position is open on the market
  on the chart, its entry, stop and target are the lines on the chart (the
  entry line carries its side and running profit) and the three boxes of the
  signal panel, and a strip under them shows its size and profit with a
  *Close position* button. The newest analysis may say hold, or something
  else, without the position disappearing from view; it leaves when it
  closes.
  **Markets**: the **+** next to the cards opens *Add a market*: search what
  the data service lists and add up to
  12; the new market goes onto the chart at once. The **×** on a card (or
  Delete with the card focused) removes it; the last market, and one with an
  open position, cannot be removed. More markets than fit scroll sideways.
  The chart has two views, both TradingView's:
  - **TradingView · FOREX.com** (the default): TradingView's own chart widget
    with FOREX.com's prices (`FOREXCOM:XAUUSD`, `FOREXCOM:XAGUSD`,
    `FOREXCOM:EURUSD`), loaded from tradingview.com. The desk's markets are
    the widget's own watchlist (one click charts another); its symbol
    search adds any other chart TradingView has; its drawing tools,
    indicators and date ranges are TradingView's. Choosing a market on the
    desk, or another interval, charts it here too. It shows the broker's
    chart; the strategy's marks are on the strategy chart.
  - **Strategy chart**: TradingView's open-source chart library
    (Lightweight Charts 5.2.1, Apache-2.0, compiled into the application:
    nothing is fetched) drawing the candles SBT Model 1 reads, the setup in
    play (1, 2 with its zone, BOS, 3 and the entry) and the **trades made
    on live prices**: BUY or SELL where each paper trade on the market
    entered (BUY 1, SELL 7A …). No take profit or stop loss is drawn, on
    this chart or the built-in one. **No history**: the strategy reads the
    older candles only to find the present structure; what it would have
    entered in them is neither traded nor shown, so the bot is judged on
    live data only. An open position adds its Entry line.
    **Measure, as on TradingView**: Shift + drag (or Shift + click, move,
    click) draws a box from one point to another with the move in price and
    percent, in **pips and points** (a point is the price's last decimal, a
    pip ten points: 0.01 / 0.10 on gold, 0.001 / 0.01 on silver and the yen
    pairs, 0.00001 / 0.0001 on EUR/USD) and the candles and time between;
    blue when the price went up, red when it went down. A click or Esc
    clears it; it follows the chart when it is moved or zoomed. Moving the chart to
    its left edge loads older candles. The chart carries TradingView's
    attribution link, as the library's licence asks.

  Both need the web view (`qml6-module-qtwebengine`). Without it the
  built-in chart shows the same candles, the setup and the live trades
  (price only: no EMA, RSI or Bollinger lines; the TradingView widget also
  starts without indicators). The built-in chart moves like any trading
  chart:

  | Do | With |
  |---|---|
  | Move through time | drag; ← →; Shift + wheel; a sideways swipe |
  | Zoom (20 to 2,000 candles) | wheel, around the pointer; + and −; the two buttons |
  | Back to the newest candles | the *Live* button; Home; double-click (also resets the zoom) |
  | Read a candle | point at it: a crosshair with its time and the price at the pointer, and its open, high, low and close in the header |

  Older candles are fetched as the view gets near the oldest one loaded, 1,000
  at a time, back to the start of the market's history (at most 20,000 are
  kept). While the view is in the past it stays on the same candles as new
  ones arrive.
- **AI Desk**: the conversation on the left (each message with the chips of
  what was taken from it, answers written word by word with Stop and Ask
  again, notes from the market and the analysis team), the live analysis on
  the right (status, tasks under way, the market's bias and live readings,
  signals, levels, the trade weighed, conclusions and changes). See *The AI
  Desk* above. Live Trading has a button with the desk's state that opens it.
- **AI Analysis**: every analyst's verdict, the risk rules one by one, the
  current readings, the activity log.
- **Trade History**: every trade of the paper account. **A click on a
  trade** (here, in the Live Trading table, or on a BUY/SELL marker of the
  strategy chart) shows its full story: the market, the **timeframe** it was
  opened on, the SBT model, entry, exit, stop, target, profit, the result in
  R, how long it ran, the highest and lowest price while it was open, and
  **every point it went through, with date and time**: Level 1, Level 2 (and
  its impulse-correction pattern), the zone, the demand/MCOB/SCOB candle,
  the break of structure, the fair value gap or PD array, Level 3, the
  inducement, the retest, the entry and the exit. On the strategy chart the
  clicked trade's points (1, 2, BOS, 3, the zone, the entry to the exit) are
  drawn. "Open its chart" switches to that market and timeframe. Trades
  opened before this version have only their entry and exit.
  **Export report (CSV)** saves every trade to `~/Documents/Shadow Trading/
  trades-<date>-<time>.csv` (UTF-8, one row per trade): the paper account's
  trades (open and closed), all made on live prices, each with its
  timeframe, model, side, status, open and close
  times (local time with the UTC offset), entry, stop, target, exit, close
  reason, duration, quantity, fees, profit, R, highest and lowest price with
  their times, the most in profit and against, and the setup's levels and
  times.
- **Portfolio** (account value over time, open positions,
  reset), **Risk Manager** (all limits), **Model Panel** (the key, the models
  of each role, connection tests), **Settings**, **About**.

`shadow-trading <page>` opens a page: `live`, `analysis`, `history`,
`portfolio`, `risk`, `models`, `settings`, `about`.

## The key

No key is needed to start. The NVIDIA key (get one at build.nvidia.com; keys
start with `nvapi-`) is saved from the Model Panel into
`~/.config/shadow/trading/nvidia.key`, readable only by you (mode 600; the
directory 700). It is read at run time, sent only to NVIDIA's endpoint in the
request's `Authorization` header, and never logged or shown again (only its
last four characters). A rejected key is reported in the application's own
words: a service may quote part of the key back in its error text, and that
text is not passed on.

Where the key comes from, first match wins:

1. the environment variable `NVIDIA_API_KEY`;
2. the file saved from the Model Panel;
3. the key saved in Shadow Assistant (`~/.config/shadow/assistant.key`), when
   it is an NVIDIA key.

A key that plainly belongs to another company (`sk-ant-…`, `sk-…`, `AIza…`),
wherever it was found, is passed over and never sent to NVIDIA.

Every analysis is one request per enabled model, and one more per member of
the analysis team for its review (fourteen plus six with the built-in panel).
They count against your NVIDIA account. *Settings → Analyze when a
candle closes* turns the automatic analyses off.

## Files

| Path | What |
|---|---|
| `~/.config/shadow/trading.conf` | settings (INI, see below) |
| `~/.config/shadow/trading/nvidia.key` | the NVIDIA API key |
| `~/.config/shadow/trading/oanda.token` | the OANDA token, for the forex prices (mode 600; `SHADOW_TRADING_OANDA_TOKEN` takes its place) |
| `~/.local/share/shadow/trading/paper.json` | the paper account: balance, open positions, trade history, equity curve (mode 600). A file that cannot be read is moved to `paper.json.unreadable`, never overwritten |
| `~/.local/share/shadow/trading/desk.json` | the AI Desk: the conversation (the newest 400 messages), the analysis of each market discussed, the changes (mode 600). A file of another version is moved to `desk.json.unreadable` |

```ini
[market]
; forex (default). crypto only for the test suite's stand-in exchange.
; kind=forex
; Where the forex prices come from: oanda (default; needs the token) or
; kraken (no key; no silver, gold only as a token).
; forex_source=oanda
; The OANDA account the token belongs to: practice (api-fxpractice.oanda.com)
; or live (api-fxtrade.oanda.com). Only prices are read.
; oanda_account=practice
; OANDA's markets have their own list and selection: fx_watchlist
; (XAUUSD,XAGUSD,EURUSD), fx_symbol; fx_data_url replaces its address.
; (Kraken's: forex_watchlist, forex_symbol, forex_data_url.)
; Binance-compatible public market data; no account, no key.
; data_url=https://data-api.binance.vision
; The live stream (WebSocket). "off": no stream, prices every 5 seconds.
; Unset with a data_url of your own: no stream either.
; stream_url=wss://data-stream.binance.vision
; Up to 12 markets, by the names the data service uses; the window's "+"
; and "×" write this line. A name the service does not list is marked "Not
; listed" on its card and left out of the price requests; the other markets
; are not affected.
; watchlist=BTCUSDT,ETHUSDT,SOLUSDT,PAXGUSDT,EURUSDT
symbol=BTCUSDT
interval=15m

[engine]
auto_trade=false
; The analysis team reads each other's first calls and then makes its final ones.
team_review=true

[risk]
risk_per_trade_pct=1
max_daily_loss_pct=3
max_drawdown_pct=10
min_reward_risk=1.5
min_confidence=60
min_agreeing=2
max_open_positions=3
cooldown_minutes=30

[paper]
starting_balance=10000
fee_pct=0.1
slippage_pct=0.02

[panel]
; Model ids per role, comma-separated (unset = the built-in panel).
; analysis=mistralai/mistral-large-4-1t-a52b, z-ai/glm-5.3-flash
; reasoning=
; vision=
; compute=
; Models that stay on the panel but are not asked:
; off=

[nvidia]
; base_url=https://integrate.api.nvidia.com/v1
; Seconds a model is given for one answer (asked once more when it does not).
; timeout_seconds=180
; Questions with the service at a time; the others wait their turn.
; parallel=6
```

A value outside its allowed range is ignored and the default used; a model id
that is not of the form `publisher/model` is ignored.

## Data sources and runtime dependencies

- Forex market data (OANDA): `GET <fx_data_url>/v3/instruments/<XAU_USD>/candles`
  with `granularity` (M1 … D), `price=M` (mid prices), `count` and, for older
  candles, `to`; the header `Authorization: Bearer <token>` and
  `Accept-Datetime-Format: UNIX`. The watchlist's prices are each market's
  two newest daily candles (the day starting at 17:00 New York). Asked for
  every 5 seconds; no stream.
- Forex market data (Kraken, `forex_source=kraken`): `GET <forex_data_url>/0/public/OHLC`,
  `/0/public/Ticker` and the stream `<forex_stream_url>/v2` (channels `trade`,
  `ohlc`, `ticker`, subscribed to once connected).
- Market data: `GET <data_url>/api/v3/klines` (with `endTime` for older
  candles), `/api/v3/ticker/24hr` and, for *Add a market*,
  `/api/v3/ticker/price` (QtNetwork); the live stream
  `<stream_url>/stream?streams=<market>@aggTrade/<market>@kline_<interval>/<each market>@miniTicker`
  (QtWebSockets). Gold and the euro are shown as they trade on that exchange:
  the PAX Gold token (`PAXGUSDT`) and `EURUSDT`, not spot XAU/USD or EUR/USD.
- Models: HTTPS requests to NVIDIA's endpoint (QtNetwork), one connection pool
  per request in flight so all models are asked at once.
- Packages: `shadow-ui`, `libqt6websockets6`; for the TradingView charts `qml6-module-qtwebengine`
  (recommended; without it the built-in chart is shown and the application
  says so).
- TradingView Lightweight Charts™ 5.2.1 (`web/lightweight-charts.standalone.production.js`,
  unmodified, Apache License 2.0, `web/LICENSE.lightweight-charts` and
  `web/NOTICE.lightweight-charts`): © TradingView, Inc., https://www.tradingview.com/.
- No privileged operation, no helper, no polkit action.

## Diagnostics and tests

`shadow-trading --dump <topic>` prints what the window would show, as JSON:
`config` (never the key), `account`, `market`, `signal` (runs one analysis),
`session` (runs the engine for `SHADOW_TRADING_SESSION_SECONDS` and the
scripted `SHADOW_TRADING_SESSION_ACTIONS`, then reports), `desk` (runs the
desk through the steps of `SHADOW_TRADING_DESK_SCRIPT`, a JSON list of
`post`, `wait`, `idle`, `stop`, `retry`, `select`, `analyze`, `clear`, then
prints the conversation, the analysis, the status and a timed event log).

| Test | What it covers | Run |
|---|---|---|
| `tests/test_skills.cpp` | indicators and patterns against hand-worked values (3276 checks) | build command in the file's header; plain `g++`, sanitizers |
| `tests/test_core.cpp` | consensus, rule-based analyst, risk rules, paper account (with each trade's timeframe, setup and highest and lowest price), markets priced in another currency (356 checks) | as above |
| `tests/test_sbt.cpp` | The order of the models (in line, 1 to 10, one trade at a time: on Model 2's chart Models 1, 2, 3 and 5 armed side by side, Model 2 trading first and holding Model 1, the others' tests while it trades closing them, its target closing Model 1, one entry, the touch entry too, switched off: Model 3 triggered beside Model 2 and not taken twice, the same trade at the same stop; on Model 4's chart Model 3 stopped and Model 4 carrying on at once to its target; on Model 10's chart 3 stopped, then 4 stopped, then 10 to its target, each hand-over in the stopped trade's event); the stop of every model just below the top of its previous PD array, on each model's own chart, bullish and bearish (Models 1, 4, 7A and 7B find none there and keep their stop beyond the zone; with an earlier structure in front, its PD array; a fixed stop in pips still wins); the shared validation: each impulse-correction pattern alone (1 with a one-candle and a three-candle impulse, a hammer at the turn, 2, three correction candles as none, the inside bar rule), the impulse no later than the BOS, none (bullish and bearish); the 1-ATR structure pullback (a 0.9-ATR dip ignored and the leg going on, a deeper one making the Level 1, 0 for any pullback), every model behind it on its own chart with an earlier structure (the same entry, zone and target as its own rules) and WAIT without one, one result for all models, an invalid formation, a Level 2 that is not a higher low, switched off; the conditions when Models 1–5 do not apply, bullish and bearish (a Level 2 zone and an MCOB tested before the BOS, a second test, the old area of 1 as the new area of 2, each switched off); SBT Model 10: the owner's picture drawn as candles, bullish and bearish (the area of 2 tested, the previous PD array under it, the 1st and 2nd conditions, a close below the PD array, an inducement ending it, no PD array tested at the area of 2, switched off); SBT Models 7A, 7B, 8A, 8B and 9: the owner's pictures drawn as candles, bullish and bearish (the area of 2 tested before the BOS, the support or IDM order block, the test, the entry, the target, the stop; a test with no inducement, the area of 2 not tested, no PD array on the area of 1, the BOS candle's gap on it, Model 9's 1st and 2nd conditions, an inducement ending Model 9, a close below its PD array, switched off; the labels 7A … 9); SBT Model 5: the owner's picture drawn as candles, bullish and bearish (the SCOB on the area of 1, the gap after it completing after the BOS, the test, the entry, the target, not also taken as Model 4; a last candle under the area as Model 4's instead, no gap, a close through the SCOB, switched off and alone); SBT Model 4: the owner's picture drawn as candles, bullish and bearish (the MCOB, the gap after it, the test, the entry, the target; no gap after the last opposite candle, the last one and not the lowest as the MCOB with its gap completing after the BOS, a gap after an earlier candle not counting, a close through the MCOB, switched off and alone); SBT Model 3: the owner's picture drawn as candles, bullish and bearish (the BOS candle's own gap over the area of 1, armed when it completes, the test, the entry, the target; no gap, a close through the area, switched off); SBT Model 2: the owner's picture drawn as candles, bullish and bearish (the area of 1, the demand or supply candle, the test, the entry, the target; no demand candle touching the area, a close through it, each model switched off); the momentum shift (the first break against the trend not traded, the next BOS with a higher low traded, strict and flexible impulse, Models 7A/7B/10 needing the flexible one), one trade per structure, a newer break of structure ending older setups (Model 10 kept through an opposite break), the test candle closing inside the zone (a touch closing above it waited past), Model 1's stop past the retest wick, optional fixed exits (the stop and target from the entry, a stop hit inside the entry candle); the fixes from the full audit (a confirmed Level 3 that stays put, a 7A support made before the final Level 3, a Model 9 close beyond the far edge of the area of 1); SBT Model 1: a hand-drawn bullish chart and the same chart upside down for bearish; Level 1/2/3, the BOS, the zone, the retest, a close through the zone, a wick through it, no retest before Level 3, Level 3 following a new high, no BOS without a close, the strategy's own bullish and bearish charts with the default settings (and a testing candle that closes through the zone), external structure only (an internal lower high and a pause inside the leg are never Level 1 or 3), no reward/risk minimum (a setup under 1.5 is entered) and the optional PD filter, history not traded, expiry, no bearish candle at 2, FVG/order block/supply detection, old candles ignored, a 6000-candle random run (bounded memory, no entry twice) (13761 checks) | `tests/run-unit.sh sbt` |
| `tests/test_desk.cpp` | the desk's reading of messages (markets, levels and the numbers that are not levels, observations, intent, Roman Urdu questions) and its analysis state (books per market, merging, plan and reward/risk, levels against the live price) (134 checks) | `tests/run-unit.sh desk` |
| `tests/test_app.py` | the real binary against `tests/fake_services.py` (98 tests): an entry seen only after its candle closed is missed, not bought late; the exits at the previous demand and Level 3 or in pips when set (EUR/USD, gold), only trades made on live prices on the chart and in the report, a setup never sent to the AI on its own, the watchlist and markets the data service does not list, adding and removing markets, the forex markets (the other service's requests and stream, what is offered, a dollar-base pair counted in dollars, switching kinds, recorded answers and messages of the real service), an open position staying on show after a hold, models that are slow or fail once (asked again, left out after two tries, only so many at a time), the live stream (prices, a stop hit between two polls, a stream that drops or is switched off, recorded messages of the real service), older candles back to the start of history, the order of the models (on by default: on Model 4's chart Model 3 trades first and is stopped, and the structure carries on as Model 4 at once), the panel and its skill briefs, the analysis team's seats (their instructions the website's text, character for character) and its review (a changed call, a failed review, review off, a team of one), signals, trade placement, stops and targets as the price moves, the candle-close loop, manual placing and closing, halts, key handling, failing models, bad files; and the AI Desk (11 tests): messages accepted at once and built on (the answer sees the earlier messages, the model reads each message once), messages taken while a slow answer is written (two answers under way, a double send is one message, the chart following the conversation), live facts and no key, level alerts from the live price, the team started for a trade question and its call forming, a model's reading adding what the quick reading missed, stopping an answer, the conversation surviving a restart, gold found where it is listed | `SHADOW_TRADING_BIN=… python3 -B tests/test_app.py` |

`tests/fake_services.py` stands in for the exchange and for NVIDIA's model
service on one local port, checks each request (the key, the model, the shape
of the body) and records it. `tests/with-fakes.sh shadow-trading` runs the
application against it by hand. Test hooks: `SHADOW_TRADING_DATA_URL`,
`SHADOW_TRADING_NVIDIA_URL`, `SHADOW_TRADING_STREAM_URL`,
`SHADOW_TRADING_ANALYZE_ON_START=1`.

## Limits

- **The desk's answers are only as good as the model.** The quick reading on
  this computer is cautious and English-centred (with a few Roman Urdu
  question words); what it misses, the model's reading adds. Neither the
  models' real answers nor real streaming from NVIDIA could be checked in the
  build environment (no key): the stand-in service streams the same way the
  OpenAI-compatible protocol does.
- **Indicators are measured for the chart's market.** For another market the
  desk has its price only; "Chart follows the conversation" (on by default)
  switches the chart to the market being discussed when it is on the list.

- **No real-money trading.** The Execution Engine has one back end, the paper
  account. A live back end is added per exchange and tested on that
  exchange's test network before it is offered.
- **One market is analyzed at a time**: the one on the chart. Positions on
  other watchlist markets keep their stops and targets (followed through the
  ticker prices), but no new signal is produced for them until selected.
- **The application has to be running.** Analyses, stops and targets are
  handled by the running application; while it is closed nothing is watched,
  and a stop that was passed meanwhile fills at the first price seen
  afterwards.
- Markets that are not on the chart get one price a second from the stream
  (every 5 seconds without it), so a move and its reversal inside that
  interval can be missed there; on the chart every trade is seen.
- **The strategy's prices are OANDA's, the FOREX.com tab's are FOREX.com's.**
  The two brokers quote the same markets a few cents (gold, silver) or a
  fraction of a pip (pairs) apart, so a level can sit a hair differently on
  the two charts. The forex market is closed at weekends: no candles then.
  OANDA's prices are asked for every 5 seconds (no stream); a stop or
  target that is touched and left inside those seconds can be missed.
  **Not checked against OANDA's real service here** (the build environment
  cannot reach it and has no token): the requests and answers follow OANDA's
  v20 documentation and were exercised against a stand-in
  (`tests/fake_services.py`). If OANDA answers differently, the chart shows
  its error message.
- **Forex prices from Kraken (`forex_source=kraken`) are an exchange's, not a
  broker's.** They are the prices at which the currency pairs trade on Kraken: within a pip or so of the
  interbank rates for the pairs that trade often there, and trading goes on
  at weekends. Offered are the pairs with the US dollar, and gold (the PAX
  Gold and Tether Gold tokens against the dollar), that had at least 500
  trades in the last 24 hours. At the time of writing that is EUR/USD,
  GBP/USD, AUD/USD, USD/CAD, USD/CHF and the two gold tokens; **USD/JPY had
  about thirty trades a day there, with prices percent apart, and is not
  offered**. Crosses (EUR/GBP, EUR/JPY) are not offered: their profit would
  need a second exchange rate. That service keeps the newest 720 candles of
  an interval (a week of 15-minute candles, two years of daily ones) and
  the chart goes back no further. No leverage, swaps or lot sizes are
  simulated: an order is a plain amount of the base currency, paid in full.
  Stocks and indices are not available from either service.
- On a market whose base is the dollar (USD/CHF, USD/CAD) the quantity is
  dollars, and a profit in the other currency is turned into dollars at the
  price it is taken at (`Trading::notionalOf`, `moveValue` in `core/paper.h`).
- The risk checks' detail texts and the rule-based analyst's reasoning come
  from the Qt-free core in English and are not translated.
- **Checked against the real services:** the market data requests and the
  live streams of both data services (their answers and messages were
  recorded and are replayed in the tests, `tests/fixtures/real-stream.jsonl`
  and `tests/fixtures/real-kraken-*`), and NVIDIA's public model list, to
  confirm the panel's ids. The application itself was run against stand-ins
  shaped after those recordings, not against the services directly.
- **Not verified here** (no key in the build environment): real answers from
  NVIDIA's models. That every one of the fourteen answers in the JSON format,
  that the three vision models accept the chart picture, and how the team
  behaves in its review were exercised only against the stand-in; a model
  that does not cope is shown with its error on the Model Panel and left out.
  The TradingView · FOREX.com widget (tradingview.com) was checked only up
  to its settings (symbol, watchlist, symbol search, drawing tools) and its
  "could not be reached" fallback to the strategy chart: the build
  environment cannot reach tradingview.com; the strategy chart
  (compiled in) was rendered in a virtual display. The chart's mouse handling was driven in a
  virtual display (drag, wheel, pointer), not by hand on a real screen.
