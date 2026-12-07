// SPDX-License-Identifier: GPL-3.0-or-later
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import org.shadow.ui
import org.shadow.trading

NxPage {
    id: page

    readonly property var paper: trading.paperSettings

    title: qsTr("Settings")

    function setPaper(name, value) {
        if (!trading.setPaperSetting(name, value))
            ApplicationWindow.window.toaster.show(qsTr("That value is outside the allowed range."), "warning")
    }

    function setSbt(name, value) {
        if (!trading.setSbtSetting(name, value))
            ApplicationWindow.window.toaster.show(qsTr("That value is outside the allowed range."), "warning")
    }

    // ---- where the strategy's prices come from ----------------------------------
    NxSection {
        visible: trading.priceSource.needsToken === true
        title: qsTr("Prices: OANDA")
        description: qsTr("The strategy reads its candles of gold (XAUUSD), silver (XAGUSD), the dollar pairs, the Nasdaq 100 (NAS100), the Dow Jones 30 (US30) and US oil (USOIL) from OANDA's price service, with your own OANDA token. A free practice account is enough (oanda.com → open a demo account → My Services → Manage API Access → Generate). FOREX.com, whose charts TradingView shows, has no public price service; OANDA's prices of the same markets differ from FOREX.com's by a few cents (gold) or a fraction of a pip (pairs). The token is saved in a file only you can read, sent only to OANDA, and never shown again.")
        headerActions: NxBadge {
            text: trading.priceSource.hasToken ? qsTr("Connected") : qsTr("No token")
            kind: trading.priceSource.hasToken ? "success" : "warning"
        }
        NxRow {
            icon: "key"
            title: trading.priceSource.hasToken ? qsTr("Token ending in %1").arg(trading.priceSource.hint || "····") : qsTr("No token yet")
            subtitle: trading.priceSource.hasToken
                ? (trading.priceSource.tokenSource === "environment" ? qsTr("In use, from the environment (SHADOW_TRADING_OANDA_TOKEN).") : qsTr("In use, saved."))
                : qsTr("Without a token there are no prices: no chart of the strategy, no setups, no trades.")
            NxPasswordField {
                id: oandaField
                Layout.preferredWidth: 280
                placeholderText: qsTr("Paste your OANDA token")
                Accessible.name: qsTr("OANDA token")
                onAccepted: oandaSave.clicked()
            }
            NxButton {
                id: oandaSave
                kind: "primary"
                text: qsTr("Save")
                enabled: oandaField.text.trim() !== ""
                onClicked: {
                    var error = trading.saveOandaToken(oandaField.text)
                    if (error === "") {
                        oandaField.text = ""
                        ApplicationWindow.window.toaster.show(qsTr("Token saved."), "success")
                    } else {
                        ApplicationWindow.window.toaster.show(error, "danger")
                    }
                }
            }
            NxButton {
                visible: trading.priceSource.tokenSource === "saved"
                text: qsTr("Remove")
                onClicked: trading.removeOandaToken()
                Accessible.name: qsTr("Remove the saved OANDA token")
            }
        }
        NxRow {
            icon: "user"
            title: qsTr("OANDA account")
            subtitle: qsTr("The kind of account the token belongs to. Practice: api-fxpractice.oanda.com; live: api-fxtrade.oanda.com. Only prices are read; nothing is ever ordered at OANDA.")
            NxSegmented {
                readonly property var accounts: ["practice", "live"]
                Accessible.name: qsTr("OANDA account")
                model: [qsTr("Practice"), qsTr("Live")]
                currentIndex: Math.max(0, accounts.indexOf(trading.priceSource.account))
                onActivated: (index) => trading.setOandaAccount(accounts[index])
            }
        }
    }

    // The strategy every trade comes from.
    NxSection {
        title: qsTr("Strategy: SBT Models 1–5, 7A, 7B, 8A, 8B, 9 and 10")
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 1")
            subtitle: qsTr("Bullish and bearish, on the external structure only (swings inside a leg are ignored): a proper 1-2-3, a break of structure (a close beyond Level 1), the Level 2 zone (the lowest bearish candle, or the highest bullish one), entry the moment the price touches it (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the zone and Level 2. When a setup of Models 2, 3, 4 or 5 is invalidated, its structure carries on as Model 1 automatically, if Model 1's own rules still allow it; Models 7A to 10 are never handed on (invalidated, they close and wait for a new structure). With the order of the models (below), the models are read in line from 1 to 10 and trade one at a time: when a trade's stop is hit, the next model in line carries the structure on at once. The AI models do not trade on their own view; they review the setups the strategy finds.")
            Switch {
                checked: trading.sbtSettings.model1
                onToggled: page.setSbt("model1", checked)
                Accessible.name: qsTr("SBT Model 1")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 2")
            subtitle: qsTr("The same 1-2-3 and break of structure; the zone is the area of 1 (the Level 1 candle from its high down to its body; bearish: from its low up to its body), and the last bearish candle before the break (the demand candle; bearish: the last bullish one, the supply candle) must have its body touching that area. Entry the moment the price touches the area (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the area and the demand (supply) candle.")
            Switch {
                checked: trading.sbtSettings.model2
                onToggled: page.setSbt("model2", checked)
                Accessible.name: qsTr("SBT Model 2")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 3")
            subtitle: qsTr("The same 1-2-3 and break of structure; the zone is the area of 1, and a fair value gap of the move through Level 1 (often the gap the break's own candle leaves) must overlap it. A retest of the area that does not close through it, after Level 3 formed (a new extreme after the break's candle) and on the same external structure (a newer break of structure ends it), entry the moment the price touches it (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the area and the gap.")
            Switch {
                checked: trading.sbtSettings.model3
                onToggled: page.setSbt("model3", checked)
                Accessible.name: qsTr("SBT Model 3")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 4")
            subtitle: qsTr("The same 1-2-3 and break of structure; the last bearish candle before the break (bearish: the last bullish one) is the MCOB, and a fair value gap must follow it (the first gap of the move after it, up to the break). The zone is the MCOB candle: entry the moment the price touches it (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the MCOB and Level 2. Model 1 and Model 4 never take the same structure: with a gap after the MCOB it is Model 4's, without one Model 1's. While Model 4 has it, Model 1 is held back, and it takes the structure over if Model 4 is invalidated.")
            Switch {
                checked: trading.sbtSettings.model4
                onToggled: page.setSbt("model4", checked)
                Accessible.name: qsTr("SBT Model 4")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 5")
            subtitle: qsTr("The same 1-2-3 and break of structure; the last bearish candle on the area of 1 before the break (bearish: the last bullish one) is the SCOB, and a fair value gap must follow it. The zone is the SCOB candle: entry the moment the price touches it (with the close rule: a candle closing in it, entry at the next open), target Level 3's body (not its wick). The stop sits just below the top of the previous PD array (a sell: just above its bottom); without one, beyond the SCOB. When Model 4's candle is on the area of 1, the setup is Model 5's.")
            Switch {
                checked: trading.sbtSettings.model5
                onToggled: page.setSbt("model5", checked)
                Accessible.name: qsTr("SBT Model 5")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 7A")
            subtitle: qsTr("The area of 2 (Model 1's zone): its demand already tested before the break of structure; after Level 3 the market creates a support above it to induce early buyers, breaks that support and tests the area of 2. A test before the support forms does not count. Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of the previous PD array (a sell: just above its bottom), without one below the zone and Level 2.")
            Switch {
                checked: trading.sbtSettings.model7a
                onToggled: page.setSbt("model7a", checked)
                Accessible.name: qsTr("SBT Model 7A")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 7B")
            subtitle: qsTr("The area of 2, its demand already tested before the break of structure, with an IDM order block above it formed before the break; the market breaks that order block and tests the area of 2. Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of the previous PD array (a sell: just above its bottom), without one below the zone and Level 2.")
            Switch {
                checked: trading.sbtSettings.model7b
                onToggled: page.setSbt("model7b", checked)
                Accessible.name: qsTr("SBT Model 7B")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 8A")
            subtitle: qsTr("The area of 1 with no PD array on it or overlapping it; after Level 3 the market creates a support above it to induce early buyers, breaks that support and tests the area of 1. Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of the previous PD array (a sell: just above its bottom), without one below the area of 1.")
            Switch {
                checked: trading.sbtSettings.model8a
                onToggled: page.setSbt("model8a", checked)
                Accessible.name: qsTr("SBT Model 8A")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 8B")
            subtitle: qsTr("The area of 1 with no PD array on it; an IDM order block forms above it in the leg to Level 3, and the market breaks it and tests the area of 1. Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of the previous PD array (a sell: just above its bottom), without one below the area of 1.")
            Switch {
                checked: trading.sbtSettings.model8b
                onToggled: page.setSbt("model8b", checked)
                Accessible.name: qsTr("SBT Model 8B")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 9")
            subtitle: qsTr("The area of 1 with no PD array on it and no inducement: a candle that wicks into the previous PD array below it and closes within the area of 1 (1st condition), or, after a close below the area, a candle that closes back in it (2nd condition). Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of that PD array (a sell: just above its bottom).")
            Switch {
                checked: trading.sbtSettings.model9
                onToggled: page.setSbt("model9", checked)
                Accessible.name: qsTr("SBT Model 9")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 10")
            subtitle: qsTr("Model 9 at the area of 2: a PD array there already tested (or overlapping it) and no inducement above it. A candle that wicks into the previous PD array below and closes within the area of 2 (1st condition), or, after a close below the area, a candle that closes back in it (2nd condition). Entry at the next candle's open, target Level 3's body (not its wick); the stop just below the top of that PD array (a sell: just above its bottom). Or the mitigation (the test of the area of 2 before the BOS): after Level 3, a candle sweeps below its low and a candle closes within the area of 2: entry at the next open, the stop below the sweep, the area of 2 and Level 2; this way needs no previous PD array.")
            Switch {
                checked: trading.sbtSettings.model10
                onToggled: page.setSbt("model10", checked)
                Accessible.name: qsTr("SBT Model 10")
            }
        }
        NxRow {
            icon: "shield"
            title: qsTr("Shared structure validation (every model)")
            subtitle: qsTr("Before any SBT model looks at a structure, in this order: 1) the MOMENTUM SHIFT: the first close beyond the old trend's last lower high (bearish: higher low) switches the trend and is not traded; 2) the BREAK OF STRUCTURE: the next close beyond Level 1 in the new trend; 3) a valid IMPULSE-CORRECTION at Level 2, any ONE of: 1 correction candle + 1 impulse candle closing beyond it, 2 + 2, or the same with inside bars merged into their mother candle; 4) HH and HL (bearish: LL and LH): Level 2 beyond the momentum shift's low and the previous Level 2 of the trend. Only then does a model apply its own rules. Otherwise WAIT, with the reason. A newer break of structure ends every setup of an older one.")
            Switch {
                checked: trading.sbtSettings.validation
                onToggled: page.setSbt("validation", checked)
                Accessible.name: qsTr("Shared structure validation for every SBT model")
            }
        }
        NxRow {
            icon: "candles"
            title: qsTr("Strict impulse (1 + 1, 2 + 2)")
            subtitle: qsTr("On: the impulse after the correction has as many candles as the correction (1 + 1, 2 + 2), one closing beyond it. Off: the impulse may take more candles, until one closes beyond the correction by the break of structure. Models 7A, 7B and 10 test the area of 2 before the break, so with this on they rarely pass.")
            Switch {
                checked: trading.sbtSettings.strict_impulse
                onToggled: page.setSbt("strict_impulse", checked)
                Accessible.name: qsTr("Strict impulse")
            }
        }
        NxRow {
            icon: "shield"
            title: qsTr("When Models 1–5 do not apply")
            subtitle: qsTr("Your four conditions: 1) the PD array is already mitigated (the zone was tested before the break of structure); 2) there is no PD array (Models 2–5 arm only with theirs); 3) the market comes back to the level a second time (only the first test counts); 4) the old area of 1 became the new area of 2 (the area of 2 overlaps the previous structure's area of 1). Such a setup is shown as invalidated with the reason; Models 7A–10 are the ones for these markets.")
            Switch {
                checked: trading.sbtSettings.conditions
                onToggled: page.setSbt("conditions", checked)
                Accessible.name: qsTr("When Models 1 to 5 do not apply")
            }
        }
        NxRow {
            icon: "layers"
            title: qsTr("The order of the models")
            subtitle: qsTr("On (the default): one trade at a time on each structure. The models are read in line, 1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9 and 10: the first whose entry comes trades the structure (on the same candle, the one earlier in line). While it trades, the others are held back and keep following the market; if its stop is hit, the next one whose setup is still valid carries on at once and can still take its own entry; at its target, the others close. Off: every model trades on its own.")
            Switch {
                checked: trading.sbtSettings.model_order
                onToggled: page.setSbt("model_order", checked)
                Accessible.name: qsTr("The order of the models")
            }
        }
        NxRow {
            icon: "target"
            title: qsTr("Enter on the first touch of the zone")
            subtitle: qsTr("On (the default): the trade opens the moment the price touches the zone's near edge (a buy: the top of the demand zone; a sell: the bottom of the supply zone), at that price, without waiting for a candle to close in the zone; the stop sits just below the top of the previous PD array (without one, beyond the zone and Level 2). Off: a candle has to close inside the zone, and the trade opens at the next candle's open. Models 9 and 10 keep their own rule (a close back in the area).")
            Switch {
                checked: trading.sbtSettings.touch_entry
                onToggled: page.setSbt("touch_entry", checked)
                Accessible.name: qsTr("Enter on the first touch of the zone")
            }
        }
        NxRow {
            icon: "layers"
            title: qsTr("Also require a PD array")
            subtitle: qsTr("An extra filter, not one of the 7 rules (off by default): a fair value gap, order block or demand zone at or below Level 2 (bearish: supply above it), still unbroken and reached by the move into the zone, must also confirm the retest.")
            Switch {
                checked: trading.sbtSettings.require_pd_array
                onToggled: page.setSbt("require_pd_array", checked)
                Accessible.name: qsTr("Also require a PD array")
            }
        }
        NxRow {
            icon: "candles"
            title: qsTr("Level 2 zone")
            subtitle: qsTr("The marked candle's whole range, or from its low (bearish: high) to its body only.")
            NxSegmented {
                readonly property var values: ["wick", "body"]
                Accessible.name: qsTr("Level 2 zone")
                model: [qsTr("Whole candle"), qsTr("Body")]
                currentIndex: Math.max(0, values.indexOf(trading.sbtSettings.zone))
                onActivated: (index) => page.setSbt("zone", values[index])
            }
        }
        SettingNumber {
            icon: "shield"
            title: qsTr("Stop loss in pips")
            subtitle: (trading.sbtSettings.sl_pips > 0
                       ? qsTr("Every SBT model's stop loss, in pips from the entry (a pip: 0.10 on gold, 0.01 on silver and the yen pairs, 0.0001 on EUR/USD). 0: just below the top of the previous PD array (sell: just above its bottom).")
                         + (trading.sbtSettings.pips ? " " + qsTr("On %1: %2 pips = %3 from the entry.").arg(trading.symbolName)
                                                           .arg(trading.sbtSettings.sl_pips).arg(+(trading.sbtSettings.sl_pips * trading.sbtSettings.pip).toFixed(5)) : "")
                       : qsTr("Off (0): a buy's stop loss sits just below the top of the previous PD array and a sell's just above its bottom (by the buffer below); without one, just beyond the setup's zone. Set pips here only for a fixed distance from the entry instead."))
            value: trading.sbtSettings.sl_pips; from: 0; to: 100000; step: 10; decimals: 1; unit: qsTr("pips")
            onEdited: (v) => page.setSbt("sl_pips", v)
        }
        SettingNumber {
            icon: "target"
            title: qsTr("Take profit in pips")
            subtitle: (trading.sbtSettings.tp_pips > 0
                       ? qsTr("Every SBT model's take profit, in pips from the entry. 0: at Level 3's body (not its wick).")
                         + (trading.sbtSettings.pips ? " " + qsTr("On %1: %2 pips = %3 from the entry.").arg(trading.symbolName)
                                                           .arg(trading.sbtSettings.tp_pips).arg(+(trading.sbtSettings.tp_pips * trading.sbtSettings.pip).toFixed(5)) : "")
                       : qsTr("Off (0): the take profit is at the body of the Level 3 candle (buy: the higher of its open and close; sell: the lower), not its wick. Set pips here only for a fixed distance from the entry instead."))
            value: trading.sbtSettings.tp_pips; from: 0; to: 100000; step: 10; decimals: 1; unit: qsTr("pips")
            onEdited: (v) => page.setSbt("tp_pips", v)
        }
        SettingNumber {
            icon: "shield"
            title: qsTr("Stop beyond the zone")
            subtitle: qsTr("How far below the previous PD array's top (sell: above its bottom) the stop loss sits, or past the zone when there is none, in units of the average true range. 0: exactly at that edge.")
            value: trading.sbtSettings.stop_buffer_atr; from: 0; to: 2; step: 0.05; decimals: 2; unit: qsTr("ATR")
            onEdited: (v) => page.setSbt("stop_buffer_atr", v)
        }
        SettingNumber {
            icon: "layers"
            title: qsTr("Smallest structure pullback")
            subtitle: qsTr("A pullback from a high (or a bounce from a low) has to reach this many average true ranges before that high or low counts as a Level 1. Smaller dips inside a strong move are ignored and the move goes on. 0 = any pullback that closes beyond the extreme candle.")
            value: trading.sbtSettings.min_correction_atr; from: 0; to: 5; step: 0.1; decimals: 1; unit: qsTr("ATR")
            onEdited: (v) => page.setSbt("min_correction_atr", v)
        }
        SettingNumber {
            icon: "clock"
            title: qsTr("Wait for the retest")
            subtitle: qsTr("Candles a setup waits for its retest before it expires.")
            value: trading.sbtSettings.max_wait_candles; from: 10; to: 1000; step: 10
            onEdited: (v) => page.setSbt("max_wait_candles", v)
        }
    }

    NxSection {
        title: qsTr("Automation")
        NxRow {
            icon: "zap"
            title: qsTr("Auto trade")
            subtitle: qsTr("Place every signal that passes the risk rules on the paper account, without asking.")
            Switch {
                checked: trading.autoTrade
                onToggled: trading.autoTrade = checked
                Accessible.name: qsTr("Auto trade")
            }
        }
    }

    NxSection {
        title: qsTr("Trading mode")
        NxRow {
            icon: "flask"
            title: qsTr("Paper trading")
            subtitle: qsTr("Orders are simulated against live prices, with fees and slippage. Nothing leaves this computer and no real money is involved.")
            NxBadge { text: qsTr("In use"); kind: "success" }
        }
        NxRow {
            icon: "lock"
            title: qsTr("Live trading with real money")
            subtitle: qsTr("Not available in this version. It needs a connection to your exchange account and is added per exchange, after it has been tested on that exchange's test network.")
            NxBadge { text: qsTr("Not available"); kind: "neutral" }
        }
    }

    NxSection {
        title: qsTr("Paper account")
        description: qsTr("Fees and slippage apply to new orders. The starting balance applies when the account is reset (Portfolio page).")
        SettingNumber {
            icon: "database"
            title: qsTr("Starting balance")
            subtitle: qsTr("In %1: USDT with the crypto markets, US dollars with the forex markets.").arg(trading.accountCurrency)
            value: page.paper.starting_balance; from: 100; to: 10000000; step: 1000
            onEdited: (v) => page.setPaper("starting_balance", v)
        }
        SettingNumber {
            icon: "hash"
            title: qsTr("Fee per side")
            subtitle: qsTr("Share of the order value charged when a position opens and again when it closes.")
            value: page.paper.fee_pct; from: 0; to: 1; step: 0.01; decimals: 2; unit: "%"
            onEdited: (v) => page.setPaper("fee_pct", v)
        }
        SettingNumber {
            icon: "sliders"
            title: qsTr("Slippage")
            subtitle: qsTr("How much worse than the quoted price a market or stop order fills.")
            value: page.paper.slippage_pct; from: 0; to: 1; step: 0.01; decimals: 2; unit: "%"
            onEdited: (v) => page.setPaper("slippage_pct", v)
        }
    }

    NxSection {
        title: qsTr("Market data")
        NxRow {
            icon: "globe"
            title: qsTr("Source")
            subtitle: trading.priceSource.service === "oanda"
                ? qsTr("The forex markets: gold, silver and the currency pairs with the US dollar, from OANDA, asked for every %1 seconds. The forex market is closed at weekends.").arg(trading.pollSeconds)
                : trading.marketKind === "forex"
                ? qsTr("Public prices and candles of the currency pairs and gold that trade on Kraken, in real time. No account or key is used. These are that exchange's own prices: close to the interbank rates for the pairs that trade often there, and it trades at weekends too.")
                : qsTr("Public prices and candles, in real time. No account or key is used.")
            value: trading.dataSource
            monoValue: true
        }
        NxRow {
            icon: trading.dataState === "live" ? "check-circle" : trading.dataState === "error" ? "alert-triangle" : "clock"
            iconColor: trading.dataState === "live" ? Theme.success : trading.dataState === "error" ? Theme.warning : Theme.textSecondary
            title: trading.dataState === "live" ? qsTr("Receiving prices") : trading.dataState === "error" ? qsTr("No market data") : qsTr("Connecting…")
            subtitle: trading.dataError
        }
        NxRow {
            icon: "monitor"
            title: qsTr("TradingView chart")
            subtitle: trading.webViewAvailable
                ? qsTr("Available. FOREX.com's own chart of the market (FOREXCOM:XAUUSD and so on), loaded from tradingview.com; it needs an internet connection. The strategy chart beside it is TradingView's open-source chart library, shipped with the application, drawing the strategy's own candles with its setups and live trades.")
                : qsTr("Needs the package qml6-module-qtwebengine. Without it the AI chart is shown.")
            NxBadge {
                text: trading.webViewAvailable ? qsTr("Available") : qsTr("Not installed")
                kind: trading.webViewAvailable ? "success" : "neutral"
            }
        }
    }
}
