// SPDX-License-Identifier: GPL-3.0-or-later
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Templates as T
import org.shadow.assistant

// How much she thinks before she answers, and save mode: a chip in the prompt
// bar that opens a short list above it. Ctrl+T goes to the next level.
Item {
    id: chooser
    required property StageModel stage
    property bool narrow: false
    implicitWidth: narrow ? small.implicitWidth : chip.implicitWidth
    implicitHeight: narrow ? small.implicitHeight : chip.implicitHeight

    readonly property string tip: stage.saving ? qsTr("How much she thinks first (Ctrl+T) · save mode is on")
                                               : qsTr("How much she thinks first (Ctrl+T)")

    // The list goes with the bar (she listens, another page is shown).
    onVisibleChanged: if (!visible) stage.thinkingOpen = false
    Connections {
        target: chooser.stage
        function onThinkingOpenChanged() {
            if (chooser.stage.thinkingOpen)
                list.open()
            else
                list.close()
        }
    }

    PeButton {
        id: chip
        visible: !chooser.narrow
        compact: true
        kind: "ghost"
        iconName: "lab"
        text: chooser.stage.saving ? qsTr("%1 · Save").arg(chooser.stage.thinkingName) : chooser.stage.thinkingName
        tip: chooser.tip
        T.ToolTip.visible: hovered && !list.visible
        accessibleName: qsTr("Thinking: %1").arg(text)
        onClicked: chooser.stage.thinkingOpen = !chooser.stage.thinkingOpen
        Rectangle {
            z: -1
            anchors.fill: parent
            radius: height / 2
            visible: chooser.stage.thinking !== "off" || chooser.stage.saving
            readonly property color tone: chooser.stage.thinking !== "off" ? Pe.violet : Pe.ok
            color: Pe.alpha(tone, 0.14)
            border.width: 1
            border.color: Pe.alpha(tone, 0.5)
        }
    }
    PeIconButton {
        id: small
        visible: chooser.narrow
        size: 32
        iconName: "lab"
        tint: chooser.stage.thinking !== "off" ? Pe.violet : chooser.stage.saving ? Pe.ok : Pe.inkSoft
        tip: chooser.tip
        T.ToolTip.visible: hovered && !list.visible
        accessibleName: qsTr("Thinking: %1").arg(chooser.stage.thinkingName)
        onClicked: chooser.stage.thinkingOpen = !chooser.stage.thinkingOpen
    }

    T.Popup {
        id: list
        x: chooser.width - width
        y: -height - 26 // clear of the prompt bar
        margins: 8
        width: 316
        padding: 8
        focus: true
        // (Esc is the window's: see Main.qml.)
        closePolicy: T.Popup.CloseOnPressOutsideParent
        implicitHeight: column.implicitHeight + 16
        onOpened: {
            const it = levels.itemAt(chooser.stage.thinkingLevels.indexOf(chooser.stage.thinking))
            if (it)
                it.forceActiveFocus(Qt.PopupFocusReason)
        }
        onAboutToHide: chooser.stage.thinkingOpen = false

        background: Rectangle {
            radius: Pe.rSheet
            color: Pe.sheet
            border.width: 1
            border.color: Pe.lineStrong
        }
        contentItem: Column {
            id: column
            spacing: 2
            Accessible.role: Accessible.Grouping
            Accessible.name: qsTr("Thinking")

            Repeater {
                id: levels
                model: chooser.stage.thinkingLevels
                delegate: T.RadioButton {
                    id: row
                    required property string modelData
                    required property int index
                    width: list.availableWidth
                    implicitHeight: words.implicitHeight + 16
                    checked: chooser.stage.thinking === modelData
                    autoExclusive: false
                    hoverEnabled: true
                    focusPolicy: Qt.TabFocus
                    Accessible.name: title.text
                    Accessible.description: note.text
                    onClicked: {
                        chooser.stage.setThinking(modelData)
                        chooser.stage.thinkingOpen = false
                    }
                    Keys.onUpPressed: chooser.step(index, -1)
                    Keys.onDownPressed: chooser.step(index, 1)
                    Keys.onReturnPressed: click()
                    Keys.onEnterPressed: click()
                    background: Rectangle {
                        radius: Pe.rCard
                        color: row.hovered || row.activeFocus ? Pe.alpha(Pe.ink, 0.06) : "transparent"
                        border.width: row.visualFocus ? 2 : 0
                        border.color: Pe.cyan
                    }
                    indicator: Rectangle {
                        x: 10
                        y: 10
                        width: 16; height: 16; radius: 8
                        color: "transparent"
                        border.width: row.checked ? 5 : 1
                        border.color: row.checked ? Pe.violet : Pe.lineStrong
                    }
                    contentItem: Item {
                        Column {
                            id: words
                            x: 36
                            y: 8
                            width: parent.width - 46
                            spacing: 2
                            Text {
                                id: title
                                textFormat: Text.PlainText
                                text: chooser.stage.thinkingNames[row.modelData]
                                font.family: Pe.sans
                                font.pixelSize: Pe.ui
                                font.weight: row.checked ? Font.DemiBold : Font.Medium
                                color: Pe.ink
                            }
                            Text {
                                id: note
                                textFormat: Text.PlainText
                                width: parent.width
                                wrapMode: Text.WordWrap
                                text: chooser.stage.thinkingNote(row.modelData)
                                font.family: Pe.sans
                                font.pixelSize: Pe.small
                                color: Pe.inkMute
                            }
                        }
                    }
                }
            }

            Item {
                width: list.availableWidth
                height: 13
                Rectangle {
                    x: 10
                    y: 6
                    width: parent.width - 20
                    height: 1
                    color: Pe.line
                }
            }

            Item {
                width: list.availableWidth
                implicitHeight: saveWords.implicitHeight + 16
                Column {
                    id: saveWords
                    x: 10
                    y: 8
                    width: parent.width - 70
                    spacing: 2
                    Text {
                        textFormat: Text.PlainText
                        text: qsTr("Save mode")
                        font.family: Pe.sans
                        font.pixelSize: Pe.ui
                        font.weight: Font.Medium
                        color: Pe.ink
                    }
                    Text {
                        textFormat: Text.PlainText
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: qsTr("Saves API cost: one model, smaller requests, shorter answers.")
                        font.family: Pe.sans
                        font.pixelSize: Pe.small
                        color: Pe.inkMute
                    }
                }
                PeSwitch {
                    id: saveSwitch
                    anchors.right: parent.right
                    anchors.rightMargin: 10
                    anchors.verticalCenter: parent.verticalCenter
                    text: qsTr("Save mode")
                    checked: chooser.stage.saving
                    onToggled: chooser.stage.setSaveMode(checked)
                    Keys.onUpPressed: chooser.step(chooser.stage.thinkingLevels.length, -1)
                    Keys.onReturnPressed: click()
                    Keys.onEnterPressed: click()
                }
            }
        }
    }

    // Up and Down walk through the rows; they choose nothing by themselves.
    function step(from: int, dir: int) {
        const to = from + dir
        const it = to >= levels.count ? saveSwitch : levels.itemAt(to)
        if (it)
            it.forceActiveFocus(dir > 0 ? Qt.TabFocusReason : Qt.BacktabFocusReason)
    }
}
