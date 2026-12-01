// SPDX-License-Identifier: GPL-3.0-or-later
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import org.shadow.ui
import "Format.js" as Format

// The full story of one trade: the market, the timeframe, the model, and
// every point it went through from Level 1 to the exit, with the date and
// time of each (TradingEngine.tradeDetails / historyDetails).
Dialog {
    id: root

    property var details: ({})
    readonly property bool buy: details.side === "buy"
    readonly property color tone: buy ? Theme.success : Theme.danger
    readonly property bool paper: details.source === "paper"

    // A paper trade by its id, or one of the strategy's past entries.
    function showTrade(id) {
        var d = trading.tradeDetails(id)
        if (d && d.side !== undefined) {
            details = d
            open()
        }
    }
    function showHistory(entryTime, direction) {
        var d = trading.historyDetails(entryTime, direction)
        if (d && d.side !== undefined) {
            details = d
            open()
        }
    }

    function when(ms) {
        return ms > 0 ? Qt.formatDateTime(new Date(ms), "ddd d MMM yyyy, HH:mm:ss") : "—"
    }
    function duration(minutes) {
        if (!(minutes > 0))
            return "—"
        var m = Math.round(minutes)
        var d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), rest = m % 60
        return (d > 0 ? d + " d " : "") + (h > 0 ? h + " h " : "") + rest + " min"
    }
    function kindColor(kind) {
        switch (kind) {
        case "entry": return root.tone
        case "exit": return Theme.accent
        case "best": return Theme.success
        case "worst": return Theme.danger
        case "bos": return Theme.accent
        default: return Theme.textMuted
        }
    }

    title: qsTr("Trade details")
    modal: true
    width: Math.min(640, parent ? parent.width - Theme.spaceXxl : 640)
    height: Math.min(720, parent ? parent.height - Theme.spaceXxl : 720)
    anchors.centerIn: parent
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
    footer: null

    component Fact: ColumnLayout {
        property string label
        property string value
        property color tint: Theme.textPrimary
        spacing: 2
        Layout.fillWidth: true
        Label { text: parent.label; color: Theme.textMuted; font.pixelSize: Theme.fontSizeCaption }
        Label {
            text: parent.value
            color: parent.tint
            font.pixelSize: Theme.fontSizeBody
            font.family: Theme.fontMono
            elide: Text.ElideRight
            Layout.fillWidth: true
        }
    }

    contentItem: Flickable {
        clip: true
        contentWidth: width
        contentHeight: body.implicitHeight
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}

        ColumnLayout {
            id: body
            width: parent.width
            spacing: Theme.spaceMd

            RowLayout {
                Layout.fillWidth: true
                spacing: Theme.spaceSm
                Label {
                    text: (root.buy ? qsTr("BUY") : qsTr("SELL")) + (root.details.model ? " " + root.details.model : "")
                    color: root.tone
                    font.pixelSize: Theme.fontSizeTitle
                    font.weight: Theme.weightSemibold
                }
                Label {
                    Layout.fillWidth: true
                    text: (root.details.name || "") + (root.details.interval ? " · " + root.details.interval : "")
                    color: Theme.textPrimary
                    font.pixelSize: Theme.fontSizeBodyLarge
                    elide: Text.ElideRight
                }
                NxBadge {
                    text: root.details.open ? qsTr("OPEN") : root.details.status === "target" ? qsTr("TARGET")
                        : root.details.status === "stop" ? qsTr("STOP") : qsTr("CLOSED")
                    kind: root.details.open ? "success" : "neutral"
                    dot: false
                }
            }
            Label {
                Layout.fillWidth: true
                text: (root.paper ? qsTr("Paper trade #%1").arg(root.details.id) : qsTr("The strategy's own past entry on this chart (not a paper trade)"))
                    + (root.details.model ? qsTr(" · SBT Model %1").arg(root.details.model) : "")
                    + (root.details.pattern > 0 ? qsTr(" · impulse-correction pattern %1").arg(root.details.pattern) : "")
                color: Theme.textMuted
                font.pixelSize: Theme.fontSizeSmall
                wrapMode: Text.WordWrap
            }

            GridLayout {
                Layout.fillWidth: true
                columns: 4
                columnSpacing: Theme.spaceMd
                rowSpacing: Theme.spaceSm
                Fact { label: qsTr("Opened"); value: root.when(root.details.openedAt) ; Layout.columnSpan: 2 }
                Fact { label: root.details.open ? qsTr("Still open") : qsTr("Closed"); value: root.details.open ? "—" : root.when(root.details.closedAt); Layout.columnSpan: 2 }
                Fact { label: qsTr("Entry"); value: Format.price(root.details.entry) }
                Fact { label: root.details.open ? qsTr("Price now") : qsTr("Exit"); value: Format.price(root.details.exit) }
                Fact { label: qsTr("Stop"); value: root.details.stop > 0 ? Format.price(root.details.stop) : qsTr("none") }
                Fact { label: qsTr("Target"); value: root.details.target > 0 ? Format.price(root.details.target) : qsTr("none") }
                Fact {
                    label: qsTr("Profit / loss")
                    visible: root.paper
                    value: Format.signedMoney(root.details.pnl) + " (" + Format.signedPct(root.details.pnlPct) + ")"
                    tint: root.details.pnl > 0 ? Theme.success : root.details.pnl < 0 ? Theme.danger : Theme.textPrimary
                }
                Fact {
                    label: qsTr("Result in R")
                    value: root.details.r !== undefined && root.details.r !== null ? Format.number(root.details.r, 2) + "R" : "—"
                    tint: root.details.r > 0 ? Theme.success : root.details.r < 0 ? Theme.danger : Theme.textPrimary
                }
                Fact { label: qsTr("Duration"); value: root.duration(root.details.durationMinutes) }
                Fact {
                    label: qsTr("Closed because")
                    value: root.details.open ? "—" : (root.details.reason === "take_profit" ? qsTr("target") : root.details.reason === "stop_loss" ? qsTr("stop")
                           : root.details.reason === "manual" ? qsTr("by hand") : (root.details.reason || "—"))
                }
                Fact {
                    label: qsTr("Highest price")
                    visible: root.details.high > 0
                    value: Format.price(root.details.high)
                }
                Fact {
                    label: qsTr("Lowest price")
                    visible: root.details.low > 0
                    value: Format.price(root.details.low)
                }
                Fact {
                    label: qsTr("Zone")
                    visible: root.details.zoneTop > 0
                    value: Format.price(root.details.zoneBottom) + " – " + Format.price(root.details.zoneTop)
                    Layout.columnSpan: 2
                }
            }

            NxDivider { Layout.fillWidth: true }
            Label {
                text: qsTr("From point to point")
                color: Theme.textPrimary
                font.pixelSize: Theme.fontSizeBodyLarge
                font.weight: Theme.weightSemibold
            }
            Label {
                Layout.fillWidth: true
                visible: !root.details.hasSetup
                text: qsTr("This trade was opened before trades kept their setup, or not by the strategy: only its entry and exit are known.")
                color: Theme.textMuted
                font.pixelSize: Theme.fontSizeSmall
                wrapMode: Text.WordWrap
            }
            Repeater {
                model: root.details.events || []
                delegate: RowLayout {
                    required property var modelData
                    required property int index
                    Layout.fillWidth: true
                    spacing: Theme.spaceSm
                    Rectangle {
                        Layout.alignment: Qt.AlignTop
                        Layout.topMargin: 4
                        width: 10; height: 10; radius: 5
                        color: root.kindColor(modelData.kind)
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 1
                        RowLayout {
                            Layout.fillWidth: true
                            Label {
                                text: modelData.title
                                color: Theme.textPrimary
                                font.pixelSize: Theme.fontSizeSmall
                                font.weight: Theme.weightSemibold
                            }
                            Item { Layout.fillWidth: true }
                            Label {
                                text: modelData.price > 0 ? Format.price(modelData.price) : ""
                                color: Theme.textPrimary
                                font.family: Theme.fontMono
                                font.pixelSize: Theme.fontSizeSmall
                            }
                        }
                        Label {
                            text: root.when(modelData.time)
                            color: Theme.textSecondary
                            font.family: Theme.fontMono
                            font.pixelSize: Theme.fontSizeCaption
                        }
                        Label {
                            Layout.fillWidth: true
                            visible: modelData.detail !== ""
                            text: modelData.detail
                            color: Theme.textMuted
                            font.pixelSize: Theme.fontSizeCaption
                            wrapMode: Text.WordWrap
                        }
                    }
                }
            }

            NxDivider { Layout.fillWidth: true; visible: (root.details.reasoning || "") !== "" }
            Label {
                Layout.fillWidth: true
                visible: (root.details.reasoning || "") !== ""
                text: (root.details.lead ? root.details.lead + ": " : "") + (root.details.reasoning || "")
                color: Theme.textSecondary
                font.pixelSize: Theme.fontSizeSmall
                wrapMode: Text.WordWrap
            }

            RowLayout {
                Layout.fillWidth: true
                Item { Layout.fillWidth: true }
                NxButton {
                    text: qsTr("Open its chart")
                    visible: (root.details.symbol || "") !== "" && (root.details.interval || "") !== ""
                    onClicked: {
                        trading.symbol = root.details.symbol
                        trading.interval = root.details.interval
                        root.close()
                    }
                }
                NxButton {
                    text: qsTr("Close")
                    onClicked: root.close()
                }
            }
        }
    }
}
