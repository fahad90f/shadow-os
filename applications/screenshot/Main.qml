// SPDX-License-Identifier: GPL-3.0-or-later
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtQml.Models
import org.shadow.ui
import org.shadow.screenshot

NxWindow {
    id: window
    title: qsTr("Screenshot")
    width: 1120
    height: 780
    minimumWidth: 900
    minimumHeight: 560
    visible: shot.windowVisible

    readonly property bool recordKind: shot.kind === "record"
    // A recording follows a window KWin names by its id: the window is
    // chosen by clicking it ("pick"); there is no "active window" choice.
    readonly property var modeKeys: recordKind ? ["full", "monitor", "pick", "region"] : ["full", "monitor", "window", "pick", "region"]
    readonly property var modeLabels: recordKind ? [qsTr("Full screen"), qsTr("Monitor"), qsTr("Pick window"), qsTr("Region")]
                                                 : [qsTr("Full screen"), qsTr("Monitor"), qsTr("Active window"), qsTr("Pick window"), qsTr("Region")]
    readonly property var toolKeys: ["crop", "arrow", "rect", "text", "blur"]
    readonly property var toolLabels: [qsTr("Crop"), qsTr("Arrow"), qsTr("Rectangle"), qsTr("Text"), qsTr("Pixelate")]
    readonly property var inkColors: [Theme.danger, Theme.warning, Theme.success, Theme.accentBlue, Theme.accentViolet]
    readonly property var inkNames: [qsTr("Red"), qsTr("Amber"), qsTr("Green"), qsTr("Blue"), qsTr("Violet")]
    property int inkIndex: 0
    readonly property var formatLabels: ({ "png": "PNG", "jpeg": "JPEG", "webp": "WebP" })
    readonly property var videoFormatLabels: ({ "webm": "WebM", "mp4": "MP4", "gif": "GIF" })
    readonly property var videoFormatNames: ({ "webm": qsTr("WebM video"), "mp4": qsTr("MP4 video"), "gif": qsTr("GIF animation") })

    function clock(seconds) {
        const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60
        const two = (n) => (n < 10 ? "0" : "") + n
        return h > 0 ? h + ":" + two(m) + ":" + two(s) : m + ":" + two(s)
    }
    function fileSize(bytes) {
        if (bytes >= 1024 * 1024 * 1024) return qsTr("%1 GB").arg((bytes / 1024 / 1024 / 1024).toFixed(2))
        if (bytes >= 1024 * 1024) return qsTr("%1 MB").arg((bytes / 1024 / 1024).toFixed(1))
        return qsTr("%1 KB").arg(Math.max(1, Math.round(bytes / 1024)))
    }
    function fileName(path) { return path.substring(path.lastIndexOf("/") + 1) }

    onClosing: shot.windowClosed()
    onVisibleChanged: if (visible) { raise(); requestActivate() }

    // Routine feedback ("Saved to …", "Copied") appears in the status line next
    // to the actions; only failures use a toast, which would otherwise cover
    // the action buttons at the bottom of the window.
    property string statusText: ""
    Timer { id: statusTimer; interval: 8000; onTriggered: window.statusText = "" }
    Connections {
        target: shot
        function onMessage(text, kind) {
            if (kind === "danger") { window.toaster.show(text, kind); return }
            window.statusText = text
            statusTimer.restart()
        }
    }

    // One full-screen selection surface per monitor while a region is chosen.
    Instantiator {
        model: shot.selectingRegion ? shot.screens : []
        delegate: RegionOverlay {
            required property var modelData
            screenInfo: modelData
        }
    }

    Shortcut { sequences: [StandardKey.Undo]; enabled: !window.recordKind && shot.document.canUndo; onActivated: shot.document.undo() }
    Shortcut { sequences: [StandardKey.Redo]; enabled: !window.recordKind && shot.document.canRedo; onActivated: shot.document.redo() }
    Shortcut { sequences: [StandardKey.Save]; enabled: !window.recordKind && !shot.document.empty; onActivated: shot.save() }
    Shortcut { sequences: [StandardKey.Copy]; enabled: !textPopup.opened && (window.recordKind ? shot.videoPath !== "" : !shot.document.empty)
               onActivated: window.recordKind ? shot.copyVideo() : shot.copyToClipboard() }
    Shortcut { sequence: "Escape"; enabled: view.tool !== "" && !textPopup.opened; onActivated: view.tool = "" }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Theme.spaceLg
        spacing: Theme.spaceMd

        // ---- new capture -------------------------------------------------------
        RowLayout {
            Layout.fillWidth: true
            spacing: Theme.spaceMd

            NxSegmented {
                id: kindSwitch
                model: [qsTr("Screenshot"), qsTr("Recording")]
                currentIndex: window.recordKind ? 1 : 0
                enabled: !shot.busy && !shot.recorder.recording
                Accessible.name: qsTr("Take a picture or record a video")
                onActivated: (index) => {
                    shot.kind = index === 1 ? "record" : "shot"
                    // "Active window" cannot be recorded: the window is clicked instead.
                    if (shot.kind === "record" && shot.mode === "window") shot.mode = "pick"
                }
            }
            NxSegmented {
                model: window.modeLabels
                currentIndex: Math.max(0, window.modeKeys.indexOf(shot.mode === "window" && window.recordKind ? "pick" : shot.mode))
                onActivated: (index) => shot.mode = window.modeKeys[index]
            }
            ComboBox {
                id: monitorBox
                visible: shot.mode === "monitor"
                Layout.preferredWidth: 220
                model: shot.screens
                textRole: "label"
                valueRole: "name"
                Accessible.name: qsTr("Monitor to capture")
                Component.onCompleted: currentIndex = Math.max(0, indexOfValue(shot.monitor))
                onActivated: shot.monitor = currentValue
            }
            Item { Layout.fillWidth: true }
            Label {
                text: qsTr("Delay")
                color: Theme.textSecondary
            }
            SpinBox {
                id: delayBox
                from: 0
                to: 60
                value: shot.delay
                editable: true
                Layout.preferredWidth: 110
                Accessible.name: qsTr("Delay before the capture, in seconds")
                textFromValue: (v) => qsTr("%1 s").arg(v)
                valueFromText: (t) => parseInt(t) || 0
                onValueModified: shot.delay = value
            }
            Switch {
                text: qsTr("Pointer")
                checked: shot.includePointer
                ToolTip.visible: hovered
                ToolTip.text: window.recordKind ? qsTr("Show the mouse pointer in the video") : qsTr("Include the mouse pointer in the picture")
                onToggled: shot.includePointer = checked
            }
            ComboBox {
                id: videoFormatBox
                visible: window.recordKind
                enabled: shot.recorder.available && !shot.recorder.recording
                Layout.preferredWidth: 110
                model: shot.recorder.formats.map(f => ({ "value": f, "text": window.videoFormatLabels[f] }))
                textRole: "text"
                valueRole: "value"
                Accessible.name: qsTr("Video format")
                Component.onCompleted: currentIndex = Math.max(0, indexOfValue(shot.videoFormat))
                onActivated: shot.videoFormat = currentValue
            }
            NxButton {
                visible: !window.recordKind
                kind: "primary"
                iconName: "camera"
                text: qsTr("Capture")
                busy: shot.busy
                onClicked: shot.capture()
            }
            NxButton {
                visible: window.recordKind
                kind: shot.recorder.recording ? "danger" : "primary"
                iconName: shot.recorder.recording ? "stop" : "video"
                text: shot.recorder.recording ? qsTr("Stop · %1").arg(window.clock(shot.recorder.seconds)) : qsTr("Record")
                busy: shot.busy && !shot.recorder.recording
                enabled: shot.recorder.available
                ToolTip.visible: hovered
                ToolTip.text: qsTr("While recording, the red icon in the panel stops it (or the same shortcut again)")
                onClicked: shot.record()
            }
        }

        NxBanner {
            visible: window.recordKind ? shot.videoError !== "" && shot.videoPath !== "" : shot.error !== "" && !shot.document.empty
            kind: "danger"
            title: window.recordKind ? qsTr("The last recording failed") : qsTr("The last capture failed")
            message: window.recordKind ? shot.videoError : shot.error
        }

        // ---- picture -----------------------------------------------------------
        Rectangle {
            Layout.fillWidth: true
            Layout.fillHeight: true
            radius: Theme.radiusMd
            color: Theme.bgSurface
            border.width: Theme.borderWidth
            border.color: Theme.borderSubtle
            clip: true

            AnnotationView {
                id: view
                anchors.fill: parent
                anchors.margins: Theme.spaceMd
                visible: !window.recordKind && !shot.document.empty
                document: shot.document
                color: window.inkColors[window.inkIndex]
                frameColor: Theme.border
                Accessible.name: qsTr("Captured picture")
                onTextRequested: (imageX, imageY, itemX, itemY) => {
                    textPopup.imageX = imageX
                    textPopup.imageY = imageY
                    textPopup.x = Math.min(Math.max(0, itemX), view.width - textPopup.width)
                    textPopup.y = Math.min(Math.max(0, itemY), view.height - textPopup.height)
                    textField.text = ""
                    textPopup.open()
                }

                Popup {
                    id: textPopup
                    property real imageX: 0
                    property real imageY: 0
                    width: 320
                    padding: Theme.spaceSm
                    focus: true
                    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
                    onOpened: textField.forceActiveFocus()
                    contentItem: RowLayout {
                        spacing: Theme.spaceSm
                        TextField {
                            id: textField
                            Layout.fillWidth: true
                            placeholderText: qsTr("Text to place here")
                            Accessible.name: qsTr("Annotation text")
                            onAccepted: addText.clicked()
                        }
                        NxButton {
                            id: addText
                            kind: "primary"
                            text: qsTr("Add")
                            enabled: textField.text.trim() !== ""
                            onClicked: { view.placeText(textPopup.imageX, textPopup.imageY, textField.text); textPopup.close() }
                        }
                    }
                }
            }

            NxEmptyState {
                anchors.fill: parent
                visible: !window.recordKind && shot.document.empty && shot.error !== ""
                icon: "screenshot"
                tone: "danger"
                title: qsTr("The screen could not be captured")
                message: shot.error
                actionText: qsTr("Try again")
                onActionTriggered: shot.capture()
            }
            NxEmptyState {
                anchors.fill: parent
                visible: !window.recordKind && shot.document.empty && shot.error === ""
                icon: "screenshot"
                title: shot.busy ? qsTr("Capturing…") : qsTr("No picture yet")
                message: shot.busy ? "" : qsTr("Choose what to capture above, then press Capture.")
            }

            // ---- recording ------------------------------------------------------
            NxEmptyState {
                anchors.fill: parent
                visible: window.recordKind && !shot.recorder.available
                icon: "video"
                tone: "danger"
                title: qsTr("Screen recording is not available")
                message: shot.recorder.unavailableReason
            }
            NxEmptyState {
                anchors.fill: parent
                visible: window.recordKind && shot.recorder.available && shot.videoPath === ""
                icon: "video"
                tone: shot.videoError !== "" ? "danger" : "neutral"
                title: shot.recorder.recording ? qsTr("Recording · %1").arg(window.clock(shot.recorder.seconds))
                     : shot.videoError !== "" ? qsTr("The screen could not be recorded")
                     : qsTr("No recording yet")
                message: shot.recorder.recording ? qsTr("Stop it with the red icon in the panel.")
                       : shot.videoError !== "" ? shot.videoError
                       : qsTr("Choose what to record above, then press Record. While it records, a red icon in the panel shows the time; click it to stop and save the video in %1.").arg(shot.videoDirectory)
            }
            ColumnLayout {
                id: videoCard
                anchors.centerIn: parent
                width: Math.min(parent.width - Theme.spaceXxl * 2, 560)
                visible: window.recordKind && shot.recorder.available && shot.videoPath !== ""
                spacing: Theme.spaceMd

                Rectangle {
                    Layout.alignment: Qt.AlignHCenter
                    implicitWidth: 96
                    implicitHeight: 96
                    radius: Theme.radiusMd
                    color: Theme.bgBase
                    border.width: Theme.borderWidth
                    border.color: Theme.borderSubtle
                    NxIcon {
                        anchors.centerIn: parent
                        name: "video"
                        size: Theme.iconXL
                        color: Theme.accent
                    }
                }
                Label {
                    Layout.fillWidth: true
                    horizontalAlignment: Text.AlignHCenter
                    elide: Text.ElideMiddle
                    text: window.fileName(shot.videoPath)
                    color: Theme.textPrimary
                    font.pixelSize: Theme.fontSizeTitle
                    Accessible.name: qsTr("Recording %1").arg(text)
                }
                Label {
                    Layout.fillWidth: true
                    horizontalAlignment: Text.AlignHCenter
                    text: qsTr("%1 · %2 · %3").arg(window.clock(shot.videoSeconds)).arg(window.fileSize(shot.videoBytes))
                              .arg(window.videoFormatNames[shot.videoPath.substring(shot.videoPath.lastIndexOf(".") + 1).toLowerCase()] || "")
                    color: Theme.textSecondary
                }
                Label {
                    Layout.fillWidth: true
                    horizontalAlignment: Text.AlignHCenter
                    elide: Text.ElideMiddle
                    text: shot.videoPath.substring(0, shot.videoPath.lastIndexOf("/"))
                    color: Theme.textMuted
                    font.family: Theme.fontMono
                    font.pixelSize: Theme.fontSizeSmall
                }
                NxButton {
                    Layout.alignment: Qt.AlignHCenter
                    Layout.topMargin: Theme.spaceSm
                    kind: "primary"
                    iconName: "play"
                    text: qsTr("Play")
                    onClicked: shot.playVideo()
                }
            }
        }

        // ---- annotate ----------------------------------------------------------
        RowLayout {
            Layout.fillWidth: true
            spacing: Theme.spaceSm
            visible: !window.recordKind
            enabled: !shot.document.empty

            Repeater {
                model: window.toolKeys
                Button {
                    required property string modelData
                    required property int index
                    text: window.toolLabels[index]
                    checkable: true
                    checked: view.tool === modelData
                    onClicked: view.tool = (view.tool === modelData ? "" : modelData)
                }
            }
            NxDivider { vertical: true; Layout.preferredHeight: Theme.controlHeight; Layout.leftMargin: Theme.spaceXs; Layout.rightMargin: Theme.spaceXs }
            Repeater {
                model: window.inkColors
                Rectangle {
                    id: swatch
                    required property color modelData
                    required property int index
                    readonly property bool selected: window.inkIndex === index
                    implicitWidth: Theme.controlHeight - Theme.spaceSm
                    implicitHeight: implicitWidth
                    radius: width / 2
                    color: modelData
                    border.width: selected ? 3 : Theme.borderWidth
                    border.color: selected ? Theme.textPrimary : Theme.border
                    activeFocusOnTab: true
                    Accessible.role: Accessible.RadioButton
                    Accessible.name: qsTr("Annotation colour: %1").arg(window.inkNames[index])
                    Accessible.checked: selected
                    Keys.onSpacePressed: window.inkIndex = index
                    Keys.onReturnPressed: window.inkIndex = index
                    Rectangle {
                        anchors.fill: parent
                        anchors.margins: -3
                        radius: width / 2
                        color: "transparent"
                        border.width: Theme.focusRing
                        border.color: Theme.accent
                        visible: swatch.activeFocus
                    }
                    TapHandler { onTapped: window.inkIndex = swatch.index }
                }
            }
            NxDivider { vertical: true; Layout.preferredHeight: Theme.controlHeight; Layout.leftMargin: Theme.spaceXs; Layout.rightMargin: Theme.spaceXs }
            NxIconButton {
                iconName: "undo"
                tooltip: qsTr("Undo")
                enabled: shot.document.canUndo
                onClicked: shot.document.undo()
            }
            NxIconButton {
                iconName: "redo"
                tooltip: qsTr("Redo")
                enabled: shot.document.canRedo
                onClicked: shot.document.redo()
            }
            Item { Layout.fillWidth: true }
            Label {
                visible: !shot.document.empty
                text: qsTr("%1 × %2 px · shown at %3 %").arg(shot.document.width).arg(shot.document.height).arg(Math.round(view.zoom * 100))
                color: Theme.textMuted
                font.pixelSize: Theme.fontSizeSmall
            }
        }

        // ---- keep: a recording ------------------------------------------------------
        RowLayout {
            Layout.fillWidth: true
            spacing: Theme.spaceSm
            visible: window.recordKind

            Label {
                Layout.fillWidth: true
                Layout.preferredWidth: 0        // only the room the buttons leave; long paths are shortened
                elide: Text.ElideMiddle
                color: window.statusText !== "" ? Theme.success : Theme.textSecondary
                font.pixelSize: Theme.fontSizeSmall
                Accessible.name: text
                text: window.statusText !== "" ? window.statusText
                    : shot.videoPath !== "" ? qsTr("Saved: %1").arg(shot.videoPath)
                    : qsTr("Recordings are saved in %1").arg(shot.videoDirectory)
            }
            NxButton {
                text: qsTr("Open folder")
                iconName: "folder-open"
                onClicked: shot.openFolder()
            }
            NxButton {
                text: qsTr("Save as…")
                enabled: shot.videoPath !== ""
                onClicked: { saveAsDialog.video = true; pathField.text = shot.videoPath; saveAsDialog.open() }
            }
            NxButton {
                text: qsTr("Copy")
                iconName: "copy"
                enabled: shot.videoPath !== ""
                ToolTip.visible: hovered
                ToolTip.text: qsTr("Copy the video file, to paste it into a folder, a chat or a mail")
                onClicked: shot.copyVideo()
            }
            NxButton {
                text: qsTr("Move to Trash")
                iconName: "trash"
                enabled: shot.videoPath !== ""
                onClicked: trashDialog.open()
            }
        }

        // ---- keep: a picture --------------------------------------------------------
        RowLayout {
            Layout.fillWidth: true
            spacing: Theme.spaceSm
            visible: !window.recordKind

            Label {
                Layout.fillWidth: true
                Layout.preferredWidth: 0        // only the room the buttons leave; long paths are shortened
                elide: Text.ElideMiddle
                color: window.statusText !== "" ? Theme.success : Theme.textSecondary
                font.pixelSize: Theme.fontSizeSmall
                Accessible.name: text
                text: window.statusText !== "" ? window.statusText
                    : shot.savedPath !== "" ? qsTr("Saved: %1").arg(shot.savedPath)
                    : shot.document.empty ? "" : qsTr("Not saved — Save writes to %1").arg(shot.saveDirectory)
            }
            ComboBox {
                id: formatBox
                Layout.preferredWidth: 110
                model: shot.formats.map(f => ({ "value": f, "text": window.formatLabels[f] }))
                textRole: "text"
                valueRole: "value"
                Accessible.name: qsTr("File format")
                Component.onCompleted: currentIndex = Math.max(0, indexOfValue(shot.format))
                onActivated: shot.format = currentValue
            }
            NxButton {
                text: qsTr("Open folder")
                iconName: "folder-open"
                onClicked: shot.openFolder()
            }
            NxButton {
                text: qsTr("Save as…")
                enabled: !shot.document.empty
                onClicked: { saveAsDialog.video = false; pathField.text = shot.suggestedPath(); saveAsDialog.open() }
            }
            NxButton {
                text: qsTr("Copy")
                iconName: "copy"
                enabled: !shot.document.empty
                onClicked: shot.copyToClipboard()
            }
            NxButton {
                kind: "primary"
                text: qsTr("Save")
                iconName: "save"
                enabled: !shot.document.empty
                onClicked: shot.save()
            }
        }
    }

    NxConfirmDialog {
        id: trashDialog
        title: qsTr("Move the recording to the trash?")
        message: qsTr("%1 is moved to the trash; it can be restored from there.").arg(window.fileName(shot.videoPath))
        confirmText: qsTr("Move to Trash")
        destructive: true
        onConfirmed: shot.trashVideo()
    }

    Dialog {
        id: saveAsDialog
        property bool video: false
        title: video ? qsTr("Save recording as") : qsTr("Save screenshot as")
        anchors.centerIn: parent
        width: Math.min(620, window.width - Theme.spaceXxl)
        modal: true
        footer: null
        onOpened: { pathField.forceActiveFocus(); pathField.selectAll() }
        contentItem: ColumnLayout {
            spacing: Theme.spaceMd
            Label {
                Layout.fillWidth: true
                wrapMode: Text.WordWrap
                color: Theme.textSecondary
                text: saveAsDialog.video ? qsTr("File name with folder. The recording is moved there and keeps its format (.%1).").arg(shot.videoPath.substring(shot.videoPath.lastIndexOf(".") + 1))
                                         : qsTr("File name with folder. The ending decides the format: .png, .jpg or .webp.")
            }
            TextField {
                id: pathField
                Layout.fillWidth: true
                font.family: Theme.fontMono
                Accessible.name: qsTr("File to save to")
                onAccepted: if (saveAsConfirm.enabled) saveAsConfirm.clicked()
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Theme.spaceSm
                Item { Layout.fillWidth: true }
                NxButton { text: qsTr("Cancel"); onClicked: saveAsDialog.close() }
                NxButton {
                    id: saveAsConfirm
                    kind: "primary"
                    text: qsTr("Save")
                    enabled: pathField.text.trim() !== ""
                    onClicked: if (saveAsDialog.video ? shot.saveVideoAs(pathField.text) : shot.saveAs(pathField.text)) saveAsDialog.close()
                }
            }
        }
    }
}
