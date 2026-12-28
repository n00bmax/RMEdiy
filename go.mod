module github.com/n00bmax/RMEdiy

go 1.26.12

require gitlab.com/gomidi/midi/v2 v2.3.24

require (
	github.com/gdamore/encoding v1.0.1 // indirect
	github.com/gen2brain/shm v0.2.2 // indirect
	github.com/go-jose/go-jose/v4 v4.1.8 // indirect
	github.com/go-logr/logr v1.4.4 // indirect
	github.com/godbus/dbus/v5 v5.2.4 // indirect
	github.com/jezek/xgb v1.3.1 // indirect
	github.com/kr/pretty v0.3.1 // indirect
	github.com/lucasb-eyer/go-colorful v1.4.1 // indirect
	github.com/lxn/win v0.0.0-20210218163916-a377121e959e // indirect
	github.com/rivo/uniseg v0.4.7 // indirect
	golang.org/x/sys v0.51.0 // indirect
	golang.org/x/term v0.49.0 // indirect
	golang.org/x/text v0.45.0 // indirect
	gopkg.in/check.v1 v1.0.0-20201130134442-10cb98267c6c // indirect
)

require (
	github.com/coreos/go-oidc/v3 v3.22.0
	github.com/gdamore/tcell/v2 v2.13.10
	github.com/gorilla/websocket v1.5.3
	github.com/julienschmidt/httprouter v1.3.0
	github.com/kbinani/screenshot v0.0.0-20250624051815-089614a94018
	github.com/navidys/tvxwidgets v0.15.0
	github.com/rivo/tview v0.42.0
	golang.org/x/oauth2 v0.38.0
	gopkg.in/yaml.v2 v2.4.0
	k8s.io/klog/v2 v2.140.0
)

// A patched copy: gomidi's SysEx reader has no bounds check and panics the
// process on an oversized or unterminated message. See third_party/README.md.
replace gitlab.com/gomidi/midi/v2 => ./third_party/gomidi-midi-v2
