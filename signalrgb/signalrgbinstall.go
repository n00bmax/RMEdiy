package signalrgb

import (
	"embed"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"k8s.io/klog/v2"
)

// The plugin is embedded so the console can install it without the user
// finding a file. It is the same source that lives in signalrgb/ and is
// exported to the standalone plugin repo, so there is one copy to maintain.
//
//go:embed RMEdiy*.js RMEdiy*.html
var signalRGBPlugin embed.FS

// pluginFiles has the folder of each file, next to one another in SignalRGB's user
// directory. An effect in Plugins is ignored without a word.
var pluginFiles = map[string]string{
	"RMEdiy ADI-2.js":    "Plugins",
	"RMEdiy Meters.html": "Effects",
}

// fileTarget is where a file goes, given the Plugins folder that was found.
func fileTarget(plugins, name string) string {
	return filepath.Join(filepath.Dir(plugins), pluginFiles[name], name)
}

// isPluginsFolder reports whether dir's last element is SignalRGB's Plugins
// folder.
//
// Both separators are treated as one, rather than leaving it to
// filepath.Base. SignalRGB runs on Windows and logs forward slashes, but the
// paths it logs are Windows paths either way - and on a non-Windows host
// filepath.Base does not treat a backslash as a separator at all, so
// `C:\SRGB\WhirlwindFX\Plugins` comes back whole and the check silently
// fails. That is a portability bug in the test rather than in the product,
// since RMEdiy only reads these logs on Windows, but a path check that only
// works on one OS is the wrong shape for something guarding a write.
func isPluginsFolder(dir string) bool {
	trimmed := strings.TrimRight(dir, `/\`)
	if cut := strings.LastIndexAny(trimmed, `/\`); cut >= 0 {
		trimmed = trimmed[cut+1:]
	}
	return strings.EqualFold(trimmed, "Plugins")
}

// signalRGBPluginDirs returns every plausible Plugins directory, best first.
//
// Do not shortcut this to Documents\WhirlwindFX. SignalRGB's user directory
// is a setting: a OneDrive-redirected Documents moves it, and it can be
// pointed anywhere at all. A plugin in the wrong folder is ignored in
// silence - no error, the device simply never appears - so guessing wrong
// produces the most confusing possible outcome.
//
// SignalRGB keeps the folder in its settings, and its log prints the path it
// actually loaded from:
//
//	Custom Plugin File Loaded for Path: C:/SRGB/WhirlwindFX/Plugins/....js
//
// So those come first and the conventional locations are only fallbacks.
func signalRGBPluginDirs() []string {
	if runtime.GOOS != "windows" {
		return nil
	}
	var found []string
	seen := map[string]bool{}
	add := func(dir string) {
		if dir == "" {
			return
		}
		clean := filepath.Clean(dir)
		if !seen[strings.ToLower(clean)] {
			seen[strings.ToLower(clean)] = true
			found = append(found, clean)
		}
	}

	// Its own setting first. The log names the folder too, but only when a plugin was
	// loaded, and after a few days that line has gone from the newest logs.
	if dir := userDirectory(); filepath.IsAbs(dir) {
		add(filepath.Join(dir, "Plugins"))
	}
	for _, dir := range pluginDirsFromLog() {
		add(dir)
	}
	if home, err := os.UserHomeDir(); err == nil {
		add(filepath.Join(home, "Documents", "WhirlwindFX", "Plugins"))
		add(filepath.Join(home, "OneDrive", "Documents", "WhirlwindFX", "Plugins"))
	}
	return found
}

var pluginPathRE = regexp.MustCompile(`(?i)Custom Plugin File Loaded for Path:\s*(.+?\.(?:js|mjs))\s*$`)

// pluginDirsFromLog reads SignalRGB's newest logs for paths it has loaded.
func pluginDirsFromLog() []string {
	base := filepath.Join(os.Getenv("LOCALAPPDATA"), "WhirlwindFX", "SignalRgb", "Logs")
	entries, err := os.ReadDir(base)
	if err != nil {
		return nil
	}
	type logFile struct {
		name string
		mod  time.Time
	}
	var logs []logFile
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".log") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		logs = append(logs, logFile{e.Name(), info.ModTime()})
	}
	// Newest first, because the plugin directory is a setting and may have
	// moved since an older log was written.
	//
	// Sort on the modification time, not the name. SignalRGB rotates with a
	// suffix - SignalRGB_20261126_154731.2.old.9.log - where a *higher* .old
	// number is older, so a reverse name sort puts the files within one
	// timestamp in exactly the wrong order.
	sort.Slice(logs, func(i, j int) bool { return logs[i].mod.After(logs[j].mod) })
	if len(logs) > 4 {
		logs = logs[:4]
	}
	names := make([]string, 0, len(logs))
	for _, l := range logs {
		names = append(names, l.name)
	}

	var dirs []string
	for _, name := range names {
		data, err := os.ReadFile(filepath.Join(base, name))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(data), "\n") {
			m := pluginPathRE.FindStringSubmatch(strings.TrimSpace(line))
			if m == nil {
				continue
			}
			dir := filepath.Dir(filepath.FromSlash(strings.TrimSpace(m[1])))
			// This path comes out of a file rather than from the user, and
			// the install endpoint writes to it. Every path SignalRGB
			// actually logs ends in its Plugins folder, so require that:
			// a malformed or doctored line then cannot aim the write
			// somewhere else.
			if !isPluginsFolder(dir) {
				klog.V(2).Infof("ignoring a logged plugin path outside a Plugins folder: %s", dir)
				continue
			}
			if !filepath.IsAbs(dir) {
				continue
			}
			dirs = append(dirs, dir)
		}
	}
	return dirs
}

// APISignalRGBPlugin reports where the plugin could go and whether the
// installed copy matches what this binary carries.
func APISignalRGBPlugin(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	dirs := signalRGBPluginDirs()
	payload := map[string]interface{}{
		"supported":   runtime.GOOS == "windows",
		"candidates":  dirs,
		"installed":   false,
		"up_to_date":  false,
		"plugin_name": "RMEdiy ADI-2.js",
	}
	if runtime.GOOS != "windows" {
		payload["note"] = "SignalRGB runs on Windows only"
		httpjson.Write(w, http.StatusOK, payload)
		return
	}
	if len(dirs) == 0 {
		payload["note"] = "could not find SignalRGB's Plugins folder; is SignalRGB installed and has it run at least once?"
		httpjson.Write(w, http.StatusOK, payload)
		return
	}

	want, _ := signalRGBPlugin.ReadFile("RMEdiy ADI-2.js")
	for _, dir := range dirs {
		target := filepath.Join(dir, "RMEdiy ADI-2.js")
		got, err := os.ReadFile(target)
		if err != nil {
			continue
		}
		payload["installed"] = true
		payload["path"] = target
		payload["up_to_date"] = string(got) == string(want)
		effect, _ := signalRGBPlugin.ReadFile("RMEdiy Meters.html")
		have, err := os.ReadFile(fileTarget(dir, "RMEdiy Meters.html"))
		payload["effect_installed"] = err == nil
		payload["effect_up_to_date"] = err == nil && string(have) == string(effect)
		break
	}
	httpjson.Write(w, http.StatusOK, payload)
}

// APISignalRGBPluginInstall writes the embedded plugin into SignalRGB's
// Plugins folder. It is a write, so it is gated like any other.
func APISignalRGBPluginInstall(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireWrite(w, r) {
		return
	}
	if runtime.GOOS != "windows" {
		httpjson.Error(w, http.StatusNotImplemented, "SignalRGB runs on Windows only")
		return
	}
	dirs := signalRGBPluginDirs()
	if len(dirs) == 0 {
		httpjson.Error(w, http.StatusNotFound,
			"could not find SignalRGB's Plugins folder. Its location is a setting, so "+
				"it cannot be guessed; run SignalRGB once so it writes a log, or copy "+
				"signalrgb/ from the RMEdiy repo into the folder yourself.")
		return
	}

	dir := dirs[0]
	written := make([]string, 0, len(pluginFiles))
	for name := range pluginFiles {
		data, err := signalRGBPlugin.ReadFile(name)
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
		target := fileTarget(dir, name)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
		if err := os.WriteFile(target, data, 0o644); err != nil {
			httpjson.Error(w, http.StatusInternalServerError,
				fmt.Sprintf("could not write %s: %v", target, err))
			return
		}
		written = append(written, target)
	}
	klog.Infof("installed the SignalRGB plugin into %s", dir)
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"installed": true,
		"dir":       dir,
		"files":     written,
		// SignalRGB 2.5 loaded a changed plugin within seconds. Older ones read the
		// folder only when they start.
		"next": "If the \"RMEdiy ADI-2\" device does not appear in SignalRGB within a minute, restart SignalRGB.",
	})
}
