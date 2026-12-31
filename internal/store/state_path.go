package store

import (
	"os"
	"path/filepath"

	"k8s.io/klog/v2"
)

const StateFileName = "rmediy-state.json"

// statePath is the state file. The other files RMEdiy keeps lie beside it.
var StatePath = resolveStatePath()

/* One state file per machine, wherever the binary was started from.
 *
 * statePath used to be the bare filename, so it resolved against the
 * process's working directory - and there are two of those. The installed
 * copy runs from %LOCALAPPDATA%\Programs\RMEdiy and dev-up.sh runs a build
 * from the source tree, so the machine ended up with two caches. The
 * installed one held 196 channels, 3360 sends and 19,446 mirrored control
 * addresses; the source-tree one held 93 channels and 17 addresses, and
 * whichever you got depended on how the server happened to be started.
 *
 * That is what "the channel names keep vanishing" and "we have to toggle
 * In Use again" were. The enable dump had not been lost at all - it was
 * sitting in the other file. It is the same trap as the two builds
 * fighting over port 3333, one directory along.
 *
 * So the cache lives in the user's config directory, which is the same
 * path for both: %AppData% on Windows, ~/.config on Linux, Application
 * Support on macOS. A file beside the executable or in the working
 * directory is still read when the canonical one is absent, so nothing is
 * lost on upgrade - see adoptLegacyState.
 */
func resolveStatePath() string {
	if v := os.Getenv("RMEDIY_STATE_FILE"); v != "" {
		return v
	}
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		// No home directory to speak of. The working directory is a worse
		// answer than it looks, but it is the one that used to be used and
		// it keeps a container with no HOME working.
		return StateFileName
	}
	home := filepath.Join(dir, "RMEdiy")
	if err := os.MkdirAll(home, 0o755); err != nil {
		klog.Warningf("cannot create %s, falling back to the working directory: %v", home, err)
		return StateFileName
	}
	return filepath.Join(home, StateFileName)
}
