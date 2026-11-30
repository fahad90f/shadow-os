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
        description: qsTr("The strategy reads its candles of gold (XAUUSD), silver (XAGUSD) and the dollar pairs from OANDA's price service, with your own OANDA token. A free practice account is enough (oanda.com → open a demo account → My Services → Manage API Access → Generate). FOREX.com, whose charts TradingView shows, has no public price service; OANDA's prices of the same markets differ from FOREX.com's by a few cents (gold) or a fraction of a pip (pairs). The token is saved in a file only you can read, sent only to OANDA, and never shown again.")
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
        title: qsTr("Strategy: SBT Model 1")
        NxRow {
            icon: "target"
            title: qsTr("SBT Model 1 decides the trades")
            subtitle: qsTr("Bullish and bearish, on the external structure only (swings inside a leg are ignored): a proper 1-2-3, a break of structure (a close beyond Level 1), the Level 2 zone (the lowest bearish candle, or the highest bullish one), a retest that does not close through it, entry at the next candle's open, target Level 3. The AI models do not trade on their own view; they review the setups this strategy finds.")
            NxBadge { text: qsTr("In use"); kind: "success" }
        }
        NxRow {
            icon: "users"
            title: qsTr("AI team confirms each setup")
            subtitle: qsTr("The analysis team reviews every setup against the rules while it waits for its retest, and an entry is placed only when the team confirms it. Off, or without an NVIDIA key: the rules alone decide.")
            Switch {
                checked: trading.sbtSettings.ai_confirm
                onToggled: page.setSbt("ai_confirm", checked)
                Accessible.name: qsTr("AI team confirms each setup")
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
        SettingNumber {
            icon: "activity"
            title: qsTr("Proper leg: size")
            subtitle: qsTr("A high or low is Level 1, 2 or 3 only once price has moved away from it by this many average true ranges. Smaller moves are internal structure and are never a 1-2-3.")
            value: trading.sbtSettings.leg_atr; from: 0.5; to: 8; step: 0.25; decimals: 2; unit: qsTr("ATR")
            onEdited: (v) => page.setSbt("leg_atr", v)
        }
        SettingNumber {
            icon: "candles"
            title: qsTr("Proper leg: candles")
            subtitle: qsTr("The move away has to take at least this many candles.")
            value: trading.sbtSettings.min_pullback_candles; from: 1; to: 10; step: 1
            onEdited: (v) => page.setSbt("min_pullback_candles", v)
        }
        NxRow {
            icon: "check-circle"
            title: qsTr("Retest must reject")
            subtitle: qsTr("Off by default: the testing candle may close either way, as long as it does not close through the zone. On: it must close up for a buy and down for a sell. Either way, a wick past Level 2 before the entry ends the setup.")
            Switch {
                checked: trading.sbtSettings.require_rejection
                onToggled: page.setSbt("require_rejection", checked)
                Accessible.name: qsTr("Retest must reject")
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
            title: qsTr("Stop beyond the zone")
            subtitle: qsTr("How far past the Level 2 zone the stop sits, in units of the average true range.")
            value: trading.sbtSettings.stop_buffer_atr; from: 0; to: 2; step: 0.05; decimals: 2; unit: qsTr("ATR")
            onEdited: (v) => page.setSbt("stop_buffer_atr", v)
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
            icon: "radar"
            title: qsTr("AI review of new setups")
            subtitle: qsTr("Ask the analysis team to review each new SBT setup as soon as it appears. Off: only when you choose Review now. Each review is one request per model to NVIDIA and counts against your NVIDIA account.")
            Switch {
                checked: trading.autoAnalyze
                onToggled: trading.autoAnalyze = checked
                Accessible.name: qsTr("AI review of new setups")
            }
        }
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
                ? qsTr("Available. FOREX.com's own chart of the market (FOREXCOM:XAUUSD and so on), loaded from tradingview.com; it needs an internet connection. The strategy chart beside it is TradingView's open-source chart library, shipped with the application, drawing the strategy's own candles with its setups and past trades.")
                : qsTr("Needs the package qml6-module-qtwebengine. Without it the AI chart is shown.")
            NxBadge {
                text: trading.webViewAvailable ? qsTr("Available") : qsTr("Not installed")
                kind: trading.webViewAvailable ? "success" : "neutral"
            }
        }
    }
}
