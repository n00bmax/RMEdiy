package main

import (
	"encoding/json"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"github.com/n00bmax/RMEdiy/internal/integrations"
	"github.com/n00bmax/RMEdiy/internal/rmenet"
	"net/http"
	"strings"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/adibackup"
	"github.com/n00bmax/RMEdiy/internal/api"
	"github.com/n00bmax/RMEdiy/internal/audio"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/cables"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/console"
	"github.com/n00bmax/RMEdiy/internal/desk"
	"github.com/n00bmax/RMEdiy/internal/devices"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/mcp"
	"github.com/n00bmax/RMEdiy/internal/metercolor"
	"github.com/n00bmax/RMEdiy/internal/room"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
	"github.com/n00bmax/RMEdiy/internal/watch"
	"github.com/n00bmax/RMEdiy/signalrgb"
	"k8s.io/klog/v2"
)

// apiStatusPayload is the single source of truth for /api/status and for the
// status frames pushed over the websocket, so the console sees the same shape
// however it got there.
func apiStatusPayload() map[string]interface{} {
	cfg := config.Current()
	lastStatusUpdate, lastStatusChange := adi.StatusTimes()
	return map[string]interface{}{
		"adi": map[string]interface{}{
			"id":             cfg.ADI.ID,
			"name":           cfg.ADI.Name,
			"midi_port_in":   cfg.ADI.InPort,
			"midi_port_out":  cfg.ADI.OutPort,
			"last_update":    httpjson.TimeOrNil(lastStatusUpdate),
			"last_change":    httpjson.TimeOrNil(lastStatusChange),
			"status_loaded":  adi.StatusLoaded(),
			"online":         adi.StatusLoaded() && !adi.ListenerLooksDeaf(adi.Now(), adi.DeafAfter()),
			"parameter_sets": len(adi.Parameters()),
			// The once-per-second status message. parseADIStatus has
			// decoded it since it was written and nothing ever read the
			// result, so the console had no way to know which output the
			// unit is actually driving - only which one it is set to.
			"device_status": adi.UnitStatus(),
		},
		"totalmix":   desk.Status(),
		"limits":     cfg.Limits,
		"audio":      audio.Meter.Status(),
		"watches":    watch.All.Status(),
		"meter_sync": metercolor.Sync.State(),
		"auth": map[string]interface{}{
			"mode":               cfg.Auth.Mode,
			"admin_groups":       cfg.Auth.AdminGroups,
			"reads_require_auth": cfg.Auth.RequireAuthForReads,
			"login_url":          auth.LoginURL(),
		},
		"server": map[string]interface{}{
			"ip":       cfg.Rmediator.IP,
			"port":     cfg.Rmediator.Port,
			"disabled": cfg.Rmediator.Disabled,
			"auth":     cfg.Rmediator.APIKey != "",
			"clients":  hub.Default.Clients(),
		},
	}
}

func APIStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, apiStatusPayload())
}

func APIConfig(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	cfg := config.Current()
	switch r.Method {
	case http.MethodGet:
		httpjson.Write(w, http.StatusOK, config.Public())
	case http.MethodPut:
		if !auth.RequireAPIKey(w, r) {
			return
		}
		// Start from what is set now, so leaving something out keeps it. The
		// copy is a deep one: decoding into shared slices would change the
		// running configuration.
		var next config.Config
		current, err := json.Marshal(cfg)
		if err == nil {
			err = json.Unmarshal(current, &next)
		}
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&next); err != nil {
			// Naming the offending field turns "invalid JSON config" into
			// something a user can act on; the console shows this verbatim.
			httpjson.Error(w, http.StatusBadRequest, "invalid JSON config: "+err.Error())
			return
		}
		if next.Rmediator.APIKey == "" || next.Rmediator.APIKey == "configured" {
			next.Rmediator.APIKey = cfg.Rmediator.APIKey
		}
		// Same for the OIDC secrets: the API never hands them out, so a save
		// round-trip must not blank them.
		if next.Auth.OIDC.ClientSecret == "" || next.Auth.OIDC.ClientSecret == "configured" {
			next.Auth.OIDC.ClientSecret = cfg.Auth.OIDC.ClientSecret
		}
		if next.Auth.OIDC.CookieSecret == "" || next.Auth.OIDC.CookieSecret == "configured" {
			next.Auth.OIDC.CookieSecret = cfg.Auth.OIDC.CookieSecret
		}
		if err := config.Check(next); err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := config.Save("config.yaml", next); err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
		config.Set(next)
		httpjson.Write(w, http.StatusOK, map[string]interface{}{"config": config.Public(), "restart_required": true})
	default:
		httpjson.Error(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func MCPUnifiedStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"adi":      adi.StatusSnapshot(),
		"totalmix": desk.Status(),
	})
}

func MCPTotalMixCommand(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	desk.APITotalMixOSC(w, r, nil)
}

func initRmediator() {
	cfg := config.Current()
	router := httprouter.New()
	router.GET("/", auth.ReadGatePage(console.WebIndex))
	router.GET("/app.js", auth.ReadGatePage(console.WebAsset))
	router.GET("/js/:file", auth.ReadGatePage(console.WebScript))
	router.GET("/css/:file", auth.ReadGatePage(console.WebStyle))
	router.GET("/rme-logo.png", auth.ReadGatePage(console.WebAsset))
	router.GET("/manifest.webmanifest", auth.ReadGatePage(console.WebAsset))
	router.GET("/img/:name", auth.ReadGate(console.WebImage))
	router.GET("/status", auth.ReadGate(api.RmediyStatus))
	router.GET("/metercolor/:color", auth.ReadGate(api.RmediyColor))
	router.GET("/settings/:setting", auth.ReadGate(api.RmediySettings))
	router.GET("/api/status", auth.ReadGate(APIStatus))
	router.GET("/api/docs", auth.ReadGate(APIDocs))
	router.GET("/api/devices", auth.ReadGate(devices.APIDevices))
	router.GET("/api/connections", auth.ReadGate(devices.APIConnections))
	router.GET("/api/config", auth.ReadGate(APIConfig))
	router.PUT("/api/config", APIConfig)
	router.GET("/api/adi/status", auth.ReadGate(api.ADIStatus))
	router.GET("/api/adi/parameters", auth.ReadGate(api.APIADIParameters))
	router.GET("/api/adi/parameters/:setting", auth.ReadGate(api.APIADIParameters))
	router.POST("/api/adi/set", api.APIADISet)
	router.GET("/api/midi/ports", auth.ReadGate(api.APIMIDIPorts))
	router.GET("/api/displays", auth.ReadGate(api.APIDisplays))
	router.GET("/api/displays/preview", auth.ReadGate(api.APIDisplayPreview))
	router.POST("/api/adi/discover", api.APIADIDiscover)
	router.GET("/api/midi/madi", auth.ReadGate(api.APIMADIScan))
	router.POST("/api/midi/madi/scan", api.APIMADIScan)
	router.GET("/api/midi/madi/levels", auth.ReadGate(api.APIMADILevels))
	router.GET("/api/network/units", auth.ReadGate(rmenet.APIUnits))
	router.PUT("/api/network/units/:id", rmenet.APISet)
	router.GET("/api/totalmix/status", auth.ReadGate(desk.APITotalMixStatus))
	router.GET("/api/totalmix/channels", auth.ReadGate(desk.APITotalMixChannels))
	router.GET("/api/totalmix/meters", auth.ReadGate(desk.APITotalMixMeters))
	router.GET("/api/totalmix/osc/log", auth.ReadGate(desk.APITotalMixOSCLog))

	// Console render diagnostics. Reads and reports both change nothing on
	// any device, so neither is gated: the setups most likely to need these
	// numbers are the ones least likely to have a key to hand.
	router.POST("/api/console/stats", console.APIConsoleStatsReport)
	router.GET("/api/console/stats", auth.ReadGate(console.APIConsoleStats))
	router.POST("/api/console/error", console.APIConsoleErrorReport)
	router.GET("/api/console/errors", auth.ReadGate(console.APIConsoleErrors))
	router.GET("/api/totalmix/sends", auth.ReadGate(desk.APITotalMixSends))
	router.GET("/api/totalmix/controls", auth.ReadGate(desk.APITotalMixControls))
	router.POST("/api/totalmix/control", desk.APITotalMixSetControl)
	router.POST("/api/totalmix/controls", desk.APITotalMixSetControls)
	router.GET("/api/rew", auth.ReadGate(room.APIREW))
	router.GET("/api/rew/measurements/:id/:kind", auth.ReadGate(room.APIREWCurve))
	router.GET("/api/rew/audio", auth.ReadGate(room.APIREWAudio))
	router.GET("/api/rew/status", auth.ReadGate(room.APIREWStatus))
	router.POST("/api/rew/session", room.APIREWSessionStart)
	router.PUT("/api/rew/session", room.APIREWSessionKeep)
	router.DELETE("/api/rew/session", room.APIREWSessionEnd)
	router.GET("/api/rew/room", auth.ReadGate(room.APIREWRoom))
	router.POST("/api/rew/measurements/:id/correct", room.APIREWCorrect)
	router.GET("/api/history", auth.ReadGate(desk.APIHistory))
	router.GET("/api/undo", auth.ReadGate(desk.APIUndoList))
	router.POST("/api/undo", desk.APIUndo)
	router.GET("/api/audio/loopbacks", auth.ReadGate(audio.APILoopbacks))
	router.PUT("/api/audio/loopbacks", audio.APILoopbacksSave)
	router.GET("/api/cables", auth.ReadGate(cables.APICables))
	router.PUT("/api/cables", cables.APICablesSave)
	router.GET("/api/totalmix/hidden", auth.ReadGate(totalmix.APITotalMixHidden))
	router.GET("/api/levels/history", auth.ReadGate(totalmix.APILevelHistory))
	router.GET("/api/watches", auth.ReadGate(watch.APIWatches))
	router.POST("/api/watches", watch.APIWatchSave)
	router.DELETE("/api/watches/:id", watch.APIWatchDelete)
	router.POST("/api/totalmix/mute-all", desk.APIMuteAll)
	router.POST("/api/totalmix/trim", desk.APITotalMixTrim)
	router.GET("/api/groups", auth.ReadGate(desk.APIGroups))
	router.POST("/api/groups", desk.APIGroupSave)
	router.POST("/api/groups/:id/act", desk.APIGroupAct)
	router.DELETE("/api/groups/:id", desk.APIGroupDelete)
	router.GET("/api/scenes", auth.ReadGate(desk.APIScenes))
	router.GET("/api/scenes/:id", auth.ReadGate(desk.APIScene))
	router.GET("/api/scenes/:id/changes", auth.ReadGate(desk.APISceneChanges))
	router.GET("/api/speakers", auth.ReadGate(desk.APISpeakers))
	router.GET("/api/speakers/trims", auth.ReadGate(desk.APISpeakerTrims))
	router.PUT("/api/speakers", desk.APISpeakersSave)
	router.POST("/api/speakers/act", desk.APISpeakersAct)
	router.GET("/api/protected", auth.ReadGate(desk.APIProtected))
	router.POST("/api/protected", desk.APIProtect)
	router.POST("/api/scenes", desk.APISceneSave)
	router.POST("/api/scenes/:id/recall", desk.APISceneRecall)
	router.DELETE("/api/scenes/:id", desk.APISceneDelete)
	router.POST("/api/totalmix/metersource", desk.APITotalMixSetMeterSource)
	router.GET("/api/adi/model", auth.ReadGate(api.APIADIModel))
	router.GET("/api/adi/metercolor", auth.ReadGate(api.APIMeterColor))
	router.GET("/api/signalrgb/plugin", auth.ReadGate(signalrgb.APISignalRGBPlugin))
	router.POST("/api/signalrgb/plugin/install", signalrgb.APISignalRGBPluginInstall)
	router.GET("/api/signalrgb", auth.ReadGate(signalrgb.APIState))
	router.POST("/api/signalrgb", signalrgb.APISet)
	router.PUT("/api/signalrgb/position", signalrgb.APIMove)
	router.GET("/api/integrations", auth.ReadGate(integrations.APIIntegrations))
	router.GET("/api/integrations/homeassistant", auth.ReadGate(integrations.APIHomeAssistant))
	router.POST("/api/adi/metercolor/sync", api.APIMeterColorSync)
	router.POST("/api/adi/metercolor/push", api.APIMeterColorPush)
	router.POST("/api/adi/value", api.APIADISetValue)
	router.GET("/api/adi/backups", auth.ReadGate(adibackup.APIADIBackups))
	router.GET("/api/adi/backups/:id", auth.ReadGate(adibackup.APIADIBackup))
	router.POST("/api/adi/backups", adibackup.APIADIBackupSave)
	router.DELETE("/api/adi/backups/:id", adibackup.APIADIBackupDelete)
	router.POST("/api/totalmix/channel/:id/:action", desk.APITotalMixChannelAction)
	router.POST("/api/totalmix/hardware/:kind/:id/level", desk.APITotalMixHardwareLevel)
	router.POST("/api/totalmix/master/level", desk.APITotalMixMasterLevel)
	router.POST("/api/totalmix/mix/:bus/:source/:destination", desk.APITotalMixMixSend)
	router.POST("/api/totalmix/osc", desk.APITotalMixOSC)
	// Live push for the console and Home Assistant: status, channel state,
	// ADI parameters and meter frames.
	router.GET("/ws", auth.ReadGate(hub.ServeWS))
	router.GET("/api/signalrgb/levels.png", signalrgb.APILevels)
	// Identity and the OIDC flow.
	router.GET("/api/auth/me", auth.Me)
	router.GET("/auth/login", auth.Login)
	router.GET("/auth/callback", auth.Callback)
	router.POST("/auth/key", auth.KeyLogin)
	router.POST("/auth/logout", auth.Logout)
	// MCP. The paths below it are older plain JSON endpoints, kept for clients
	// that use them.
	router.POST("/mcp", mcp.API)
	router.GET("/mcp/status", auth.ReadGate(api.MCPStatus))
	router.POST("/mcp/command", api.MCPCommand)
	router.GET("/mcp/unified/status", auth.ReadGate(MCPUnifiedStatus))
	router.POST("/mcp/totalmix/command", MCPTotalMixCommand)

	router.POST("/set/:channel/:param/:value", api.RmediySet)

	addr := cfg.Rmediator.IP + ":" + cfg.Rmediator.Port
	if cfg.Rmediator.IP == "" {
		addr = ":" + cfg.Rmediator.Port
	}
	klog.Infof("RMEdiator serving requests at %s", addr)
	if reason := auth.ValidateEmbedding(cfg); reason != "" {
		klog.Warning(reason)
	}
	if len(cfg.Auth.FrameAncestors) > 0 {
		klog.Infof("console may be framed by: %s", strings.Join(cfg.Auth.FrameAncestors, " "))
	}
	mcp.Router = auth.SameSiteWrites(router)
	go func() {
		server := &http.Server{Addr: addr, Handler: auth.FramePolicy(auth.SameSiteWrites(router)), ReadHeaderTimeout: 10 * time.Second}
		if err := server.ListenAndServe(); err != nil {
			klog.ErrorS(err, "RMEdiator HTTP server exited")
		}
	}()
}
