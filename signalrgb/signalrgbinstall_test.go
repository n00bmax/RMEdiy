package signalrgb

import (
	"path/filepath"
	"strings"
	"testing"
)

// The plugin is only useful if it is embedded under the exact names
// SignalRGB loads. A missing file is a silent failure: the install reports
// success and the device never appears.
func TestTheEmbeddedPluginIsComplete(t *testing.T) {
	for embedded, folder := range pluginFiles {
		data, err := signalRGBPlugin.ReadFile(embedded)
		if err != nil {
			t.Fatalf("%s is not embedded: %v", embedded, err)
		}
		if len(data) == 0 {
			t.Fatalf("%s is embedded but empty", embedded)
		}
		if want := map[string]string{".js": "Plugins", ".html": "Effects"}[filepath.Ext(embedded)]; folder != want {
			t.Fatalf("%s would go to %s, where SignalRGB does not look for it", embedded, folder)
		}
	}
	if len(pluginFiles) < 2 {
		t.Fatalf("expected the plugin and its meter page, got %d file(s)", len(pluginFiles))
	}
}

// The plugin authenticates with X-RMEdiy-Key. X-API-Key is a plausible-looking
// header that RMEdiy does not read, and the mistake is invisible for as long
// as SignalRGB runs on loopback, because loopback is trusted and the key is
// never examined. Point it at another host and every push 401s.
func TestTheEmbeddedPluginSendsAHeaderRMEdiyReads(t *testing.T) {
	data, err := signalRGBPlugin.ReadFile("RMEdiy ADI-2.js")
	if err != nil {
		t.Fatal(err)
	}
	js := string(data)
	if strings.Contains(js, `"X-API-Key"`) {
		t.Error("the plugin sends X-API-Key, which presentedKey does not read")
	}
	if !strings.Contains(js, "X-RMEdiy-Key") && !strings.Contains(js, "Authorization") {
		t.Error("the plugin sends no header RMEdiy reads")
	}
}

func TestThePluginPathPatternReadsSignalRGBsLogLine(t *testing.T) {
	cases := []struct {
		line string
		want string
	}{
		{`Custom Plugin File Loaded for Path: C:/SRGB/WhirlwindFX/Plugins/RMEdiy ADI-2.js`,
			`C:/SRGB/WhirlwindFX/Plugins/RMEdiy ADI-2.js`},
		{`12/21/26 16:45:51 Custom Plugin File Loaded for Path: C:/Users/x/Documents/WhirlwindFX/Plugins/a.js`,
			`C:/Users/x/Documents/WhirlwindFX/Plugins/a.js`},
		// A space in the file name must survive; the real plugin has one.
		{`custom plugin file loaded for path: D:/p/Plugins/My Device.mjs`,
			`D:/p/Plugins/My Device.mjs`},
	}
	for _, c := range cases {
		m := pluginPathRE.FindStringSubmatch(strings.TrimSpace(c.line))
		if m == nil {
			t.Errorf("no match for %q", c.line)
			continue
		}
		if got := strings.TrimSpace(m[1]); got != c.want {
			t.Errorf("for %q got %q, want %q", c.line, got, c.want)
		}
	}

	for _, line := range []string{
		"Custom Plugin File Loaded for Path:",
		"some unrelated log line about a .js file",
		"Custom Plugin File Loaded for Path: C:/x/Plugins/readme.txt",
	} {
		if m := pluginPathRE.FindStringSubmatch(line); m != nil {
			t.Errorf("%q should not match, got %q", line, m[1])
		}
	}
}

// The directory is parsed out of a file and then written to, so it has to be
// bounded. Every path SignalRGB really logs ends in its Plugins folder.
//
// This used to call filepath.Base itself, which tested the standard library
// rather than RMEdiy and failed on Linux: a non-Windows filepath.Base does not
// treat a backslash as a separator, so the Windows paths below came back whole
// and none of them were accepted. CI on ubuntu is what caught it.
func TestOnlyAPluginsFolderIsAcceptedAsATarget(t *testing.T) {
	for _, dir := range []string{
		`C:\SRGB\WhirlwindFX\Plugins`,
		`C:\SRGB\WhirlwindFX\plugins`,
		// Forward slashes are what SignalRGB's log actually carries.
		"C:/SRGB/WhirlwindFX/Plugins",
		// A trailing separator must not hide the folder name.
		`C:\SRGB\WhirlwindFX\Plugins\`,
		"/home/someone/WhirlwindFX/Plugins",
	} {
		if !isPluginsFolder(dir) {
			t.Errorf("%s should be accepted", dir)
		}
	}
	for _, dir := range []string{
		`C:\Windows\System32`,
		`C:\Users\someone\Startup`,
		`C:\SRGB\WhirlwindFX`,
		"C:/SRGB/WhirlwindFX",
		// Not a Plugins folder, however much of one it contains.
		`C:\SRGB\Plugins\Evil`,
		"",
	} {
		if isPluginsFolder(dir) {
			t.Errorf("%s should be rejected", dir)
		}
	}
}
