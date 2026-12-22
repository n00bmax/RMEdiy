import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Item {
    anchors.fill: parent

    Column {
        width: parent.width
        height: parent.height

        // Header / Info Box
        Rectangle {
            width: 450
            height: 80
            color: "#333bff"
            radius: 5
            Text {
                anchors.centerIn: parent
                text: "DIY WLC Device Discovery"
                color: "white"
                font.pixelSize: 16
                font.family: "Poppins"
                font.bold: true
            }
        }

        // IP + Port Input
        Rectangle {
            width: 450
            height: 120
            color: "#141414"
            radius: 5
            Column {
                anchors.fill: parent
                anchors.margins: 10
                spacing: 10

                Text {
                    text: "Discover WLC Device by IP + Port"
                    color: theme.primarytextcolor
                    font.pixelSize: 16
                    font.family: "Poppins"
                    font.bold: true
                }

                Row {
                    spacing: 10
                    TextField {
                        id: ipField
                        width: 180
                        placeholderText: "192.168.0.10"
                        font.family: "Poppins"
                        font.pixelSize: 14
                        color: theme.primarytextcolor
                        validator: RegularExpressionValidator {
                            regularExpression: /^((?:[0-1]?[0-9]?[0-9]|2[0-4][0-9]|25[0-5])\.){3}(?:[0-1]?[0-9]?[0-9]|2[0-4][0-9]|25[0-5])$/
                        }
                        onEditingFinished: {
                            discovery.SetIp(ipField.text)
                        }
                    }

                    TextField {
                        id: portField
                        width: 80
                        placeholderText: "3333"
                        font.family: "Poppins"
                        font.pixelSize: 14
                        color: theme.primarytextcolor
                        inputMethodHints: Qt.ImhDigitsOnly
                        onEditingFinished: {
                            discovery.SetPort(portField.text)
                        }
                    }

                    Button {
                        text: "Discover"
                        onClicked: {
                            discovery.ForceDiscover(ipField.text, portField.text)
                        }
                    }
                }
            }
        }

        // Controller list (discovered devices)
        ListView {
            id: controllerList
            model: service.controllers
            width: 450
            height: parent.height - 220
            clip: true

            delegate: Rectangle {
                width: parent.width
                height: 80
                radius: 5
                color: model.modelData.obj.connected ? "#1a8f3f" : "#292929"

                Row {
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 10

                    Text {
                        text: model.modelData.obj.name
                        color: theme.primarytextcolor
                        font.family: "Poppins"
                        font.bold: true
                        font.pixelSize: 14
                    }
                    Text {
                        text: "IP: " + model.modelData.obj.ip + ":" + model.modelData.obj.port
                        color: theme.primarytextcolor
                        font.pixelSize: 12
                    }
                }
            }
        }
    }
}
