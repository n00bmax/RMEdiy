package main

import (
	"net/http"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// The list the console shows as API documentation. TestEveryRouteIsDocumented
// compares it with the router, so a route cannot be added without a line here.

type apiRoute struct {
	Method string `json:"method"`
	Path   string `json:"path"`
	Does   string `json:"does"`
	// Body is an example of what to send. Values are only examples.
	Body string `json:"body,omitempty"`
	// Changes is set when the call changes a device or something saved.
	Changes bool `json:"changes,omitempty"`
}

var apiRoutes = []apiRoute{
	{"GET", "/api/status", "Everything the header shows: each device's state and the server's settings", "", false},
	{"GET", "/api/devices", "The devices found, how they are reached and whether they answer", "", false},
	{"GET", "/api/connections", "When each device stopped and started answering since RMEdiy started", "", false},
	{"GET", "/api/config", "The configuration. The API key is never returned", "", false},
	{"PUT", "/api/config", "Replaces the configuration. Send what GET returned, with your changes", "", true},
	{"GET", "/api/docs", "This list", "", false},

	{"GET", "/api/adi/status", "The raw ADI-2 values by address and index", "", false},
	{"GET", "/api/adi/model", "The connected ADI-2's settings: names, ranges, choices and units", "", false},
	{"GET", "/api/adi/parameters", "The older parameter list", "", false},
	{"GET", "/api/adi/parameters/:setting", "One entry of the older parameter list", "", false},
	{"POST", "/api/adi/value", "Sets one ADI-2 setting, in the units the model gives. Address 3, index 12 is the Line Out volume", `{"address":3,"index":12,"value":-20}`, true},
	{"POST", "/api/adi/set", "Sets one ADI-2 setting by its raw wire value", `{"channel":3,"param":12,"value":-200}`, true},
	{"POST", "/api/adi/discover", "Looks for an ADI-2 on the MIDI ports", "{}", true},
	{"GET", "/api/adi/backups", "The named ADI-2 backups, without their contents", "", false},
	{"GET", "/api/adi/backups/:id", "One backup with its settings", "", false},
	{"POST", "/api/adi/backups", "Keeps a backup. data is what the console saves to a file", `{"name":"Before the move","data":{}}`, true},
	{"DELETE", "/api/adi/backups/:id", "Deletes a backup. The ADI-2 is not touched", "", true},
	{"GET", "/api/adi/metercolor", "The meter colour and what sets it", "", false},
	{"POST", "/api/adi/metercolor/sync", "Chooses what sets the meter colour: manual, screen, signalrgb or pulse", `{"source":"manual"}`, true},
	{"POST", "/api/adi/metercolor/push", "Offers a colour while SignalRGB is the source", `{"r":0,"g":200,"b":255}`, true},

	{"GET", "/api/totalmix/status", "TotalMix's connection, ports, mode and message counts", "", false},
	{"GET", "/api/totalmix/channels", "The channels with level, pan, mute and solo", "", false},
	{"GET", "/api/totalmix/meters", "The levels now, in dBFS", "", false},
	{"GET", "/api/totalmix/sends", "The routing: every send from a source into an output", "", false},
	{"GET", "/api/totalmix/controls", "Every OSC address TotalMix has reported, with its value", "", false},
	{"GET", "/api/totalmix/osc/log", "The last OSC messages and what RMEdiy made of them", "", false},
	{"POST", "/api/totalmix/control", "Sets one address TotalMix has reported", `{"address":"/controlroom/dim","value":1}`, true},
	{"POST", "/api/totalmix/controls", "Sets several addresses in one call", `{"writes":[{"address":"/controlroom/dim","value":1}]}`, true},
	{"POST", "/api/totalmix/channel/:id/:action", "Sets a channel's level, pan, mute or solo", `{"value":-10}`, true},
	{"POST", "/api/totalmix/mix/:bus/:source/:destination", "Sets a send, counted from 0. bus is in or pb", `{"value":-10}`, true},
	{"POST", "/api/totalmix/master/level", "Sets the level of the main output", `{"value":-20}`, true},
	{"POST", "/api/totalmix/hardware/:kind/:id/level", "Sets the level of a hardware channel", `{"value":-10}`, true},
	{"POST", "/api/totalmix/osc", "Sends one OSC message. An address without a value is refused", `{"address":"/controlroom/dim","args":[1]}`, true},
	{"POST", "/api/totalmix/metersource", "Kept for older clients. TotalMix sends peak levels only", `{"source":"peak"}`, true},
	{"GET", "/api/history", "The last 300 changes to the desk", "", false},
	{"GET", "/api/undo", "What one console page changed and can take back. Needs its X-RMEdiy-Page header", "", false},
	{"POST", "/api/undo", "Takes back the named step, or does it again with redo. Asks first where that could surprise", `{"step":"a1","redo":false,"confirm":false}`, true},

	{"GET", "/api/scenes", "The saved scenes", "", false},
	{"GET", "/api/scenes/:id", "One scene with its values, to keep in a file", "", false},
	{"GET", "/api/scenes/:id/changes", "Where the desk differs from a scene, and what a recall leaves alone", "", false},
	{"POST", "/api/scenes", "Saves the desk as a scene. parts are outputs and mix. With values, saves those instead", `{"name":"Evening","parts":["outputs"]}`, true},
	{"POST", "/api/scenes/:id/recall", "Recalls a scene. What it replaces is saved first. skip leaves out kinds (level, mute, mix, eq, roomeq, dynamics, other) and outputs", `{"skip":{"kinds":["level"],"outputs":[6]}}`, true},
	{"GET", "/api/speakers", "The speaker sets, which one is chosen, and whether it is dimmed", "", false},
	{"GET", "/api/speakers/trims", "Where restoring the saved trims would put each output of the chosen set. Nothing changes", "", false},
	{"PUT", "/api/speakers", "Replaces the speaker sets. The desk does not change", `{"sets":[{"name":"Studio","speakers":[{"target":"ch:out/6","trim":0},{"target":"adi:3","trim":-3}]}],"match":false,"dim_db":20}`, true},
	{"POST", "/api/speakers/act", "Chooses a set, or changes the chosen one: level, dim, mute or sub", `{"select":true,"set":"p1"}`, true},
	{"GET", "/api/protected", "The outputs no scene recall changes", "", false},
	{"POST", "/api/protected", "Protects an output from scene recalls, or lifts that", `{"output":6,"on":true}`, true},
	{"DELETE", "/api/scenes/:id", "Deletes a scene", "", true},
	{"GET", "/api/totalmix/hidden", "Open sends of channels that TotalMix does not show over OSC. Needs the Network Remote port", "", false},
	{"GET", "/api/levels/history", "What each channel did in every second, up to half an hour back: mean RMS and highest peak, in tenths of a dB as Base64 of little endian 16 bit words. -32768 means nothing was reported. Takes seconds, or since with the last second you have", "", false},
	{"GET", "/api/watches", "The level watches, and when they began and ended", "", false},
	{"POST", "/api/watches", "Makes a level watch, or changes the one with that id", `{"name":"TV","channels":["in/0","in/1"],"kind":"silent","db":-60,"seconds":60}`, true},
	{"DELETE", "/api/watches/:id", "Deletes a level watch", "", true},
	{"POST", "/api/totalmix/trim", "Moves all open sends of an input (in) or playback (pb) channel by a number of dB. Needs the Network Remote port", `{"channel":"pb/0","by":-3}`, true},
	{"POST", "/api/totalmix/mute-all", "Mutes every output. With false, brings back the ones it muted", `{"on":true}`, true},
	{"GET", "/api/groups", "The named groups", "", false},
	{"POST", "/api/groups", "Makes a group, or changes the one with that id", `{"name":"Stage","members":["out/0","out/1"]}`, true},
	{"POST", "/api/groups/:id/act", "Mutes a group, or moves its levels by up to 6 dB", `{"mute":true}`, true},
	{"DELETE", "/api/groups/:id", "Deletes a group. Its channels stay as they are", "", true},
	{"GET", "/api/audio/loopbacks", "Which channel each output is measured on, where that is not its own", "", false},
	{"PUT", "/api/audio/loopbacks", "Replaces that list. Only the audio measurement uses it", `{"loopbacks":[{"output":"out/0","source":"out/30"}]}`, true},
	{"GET", "/api/cables", "The cables you noted", "", false},
	{"PUT", "/api/cables", "Replaces the list of noted cables", `{"cables":[{"from":{"unit":"ufx","socket":"aes-out"},"to":{"name":"DAC"}}]}`, true},

	{"GET", "/api/midi/ports", "The MIDI ports of this computer", "", false},
	{"GET", "/api/midi/madi", "The converters found over MADI, with their settings", "", false},
	{"GET", "/api/midi/madi/levels", "The converters' own levels", "", false},
	{"POST", "/api/midi/madi/scan", "Looks for converters again", "{}", true},
	{"GET", "/api/network/units", "The converters read over the network, with their settings", "", false},
	{"PUT", "/api/network/units/:id", "Changes one setting the unit has reported", `{"path":"input/analog/1/phase","value":true}`, true},

	{"GET", "/api/rew", "Room EQ Wizard: whether it answers, and its measurements", "", false},
	{"GET", "/api/rew/status", "What REW is doing, its microphone and output", "", false},
	{"GET", "/api/rew/audio", "The microphones and calibration files REW offers", "", false},
	{"GET", "/api/rew/room", "The room simulator's settings and curve", "", false},
	{"GET", "/api/rew/measurements/:id/:kind", "One curve of a measurement", "", false},
	{"POST", "/api/rew/measurements/:id/correct", "Has REW calculate filters for a measurement", `{"from":20,"to":300,"target":"flat"}`, true},
	{"POST", "/api/rew/session", "Sets the routing up for a measurement of one speaker", `{"id":"page","enable":"/output/0/roomeq/enable","playback":0,"send":-20}`, true},
	{"PUT", "/api/rew/session", "Keeps that routing for longer", "", true},
	{"DELETE", "/api/rew/session", "Puts the routing back. Give the id it was made with, or ?take=1 for another page's", "", true},

	{"GET", "/api/displays", "The screens the colour sampler can use", "", false},
	{"GET", "/api/displays/preview", "A small picture of a screen, for choosing the region", "", false},
	{"GET", "/api/signalrgb/plugin", "Whether the SignalRGB plugin is installed and up to date", "", false},
	{"POST", "/api/signalrgb/plugin/install", "Installs the SignalRGB plugin on this computer", "{}", true},
	{"GET", "/api/signalrgb", "What SignalRGB is doing: effect, brightness, layouts, and where its devices are", "", false},
	{"POST", "/api/signalrgb", "Changes SignalRGB's effect, layout or brightness, or turns the lighting on or off", `{"brightness":60}`, true},
	{"PUT", "/api/signalrgb/position", "Moves a device on SignalRGB's canvas, the ADI-2's when no id is given. Fans and strips cannot be moved", `{"id":"RMEdiyADI2","x":32,"y":55,"w":48,"h":42}`, true},
	{"GET", "/api/integrations", "What installing an integration needs: this computer's address and the versions", "", false},
	{"GET", "/api/integrations/homeassistant", "The Home Assistant integration as a tar.gz for custom_components", "", false},

	{"GET", "/api/console/stats", "How the open pages are doing: frame rate, version and dropped updates", "", false},
	{"POST", "/api/console/stats", "Where a page reports that", "{}", false},
	{"GET", "/api/console/errors", "Errors the open pages have reported", "", false},
	{"POST", "/api/console/error", "Where a page reports an error", "{}", false},
	{"GET", "/api/auth/me", "Who RMEdiy takes you for, and what you may do", "", false},
	{"GET", "/ws", "The websocket: status, channels, levels and settings as they change. Add ?delta=1 for changes only", "", false},
	{"GET", "/api/signalrgb/levels", "A websocket with the levels only, for the SignalRGB effect, with the pass Install gave it", "", false},

	{"POST", "/mcp", "The MCP server, for assistants", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, true},
}

// apiNotListed are routes that are not for programs, or kept only for old ones.
var apiNotListed = map[string]string{
	"/": "the console", "/app.js": "the console", "/js/:file": "the console", "/css/:file": "the console",
	"/rme-logo.png": "the console", "/manifest.webmanifest": "the console", "/img/:name": "the console",
	"/auth/login": "the login pages", "/auth/callback": "the login pages", "/auth/logout": "the login pages", "/auth/key": "the login pages",
	"/status": "older than /api", "/settings/:setting": "older than /api", "/metercolor/:color": "older than /api",
	"/set/:channel/:param/:value": "older than /api",
	"/mcp/status":                 "older than /mcp", "/mcp/command": "older than /mcp",
	"/mcp/unified/status": "older than /mcp", "/mcp/totalmix/command": "older than /mcp",
}

func APIDocs(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"routes": apiRoutes})
}
