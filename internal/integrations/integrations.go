// Package integrations hands out what other programs need to work with RMEdiy.
package integrations

import (
	"archive/tar"
	"compress/gzip"
	"encoding/json"
	"io/fs"
	"net"
	"net/http"
	"path"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"k8s.io/klog/v2"
)

// HomeAssistant is the integration, as embedded by the main package.
var HomeAssistant fs.FS

// The folder in the repository, and the one Home Assistant wants.
const (
	source = "home_assistant_rmediy"
	target = "rmediy"
)

// APIIntegrations says what an installation needs to know: the address other computers
// reach this one at, and the version of the Home Assistant integration in this build.
func APIIntegrations(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
	server := config.Current().ADI.Rmediator
	var manifest struct {
		Version string `json:"version"`
	}
	if data, err := fs.ReadFile(HomeAssistant, source+"/manifest.json"); err == nil {
		_ = json.Unmarshal(data, &manifest)
	}
	bound := net.ParseIP(server.IP)
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"address":               lanAddress(server.IP),
		"port":                  server.Port,
		"only_this_computer":    server.IP == "localhost" || (bound != nil && bound.IsLoopback()),
		"key_needed":            config.Current().Auth.RequireAuthForReads,
		"homeassistant_version": manifest.Version,
	})
}

// lanAddress is the address this computer uses on its network. Opening a UDP socket
// picks the way out and sends nothing.
func lanAddress(bound string) string {
	if ip := net.ParseIP(bound); ip != nil && !ip.IsUnspecified() {
		return bound
	}
	conn, err := net.Dial("udp4", "192.0.2.1:9")
	if err != nil {
		return ""
	}
	defer conn.Close()
	return conn.LocalAddr().(*net.UDPAddr).IP.String()
}

// APIHomeAssistant sends the integration as an archive to unpack in custom_components.
func APIHomeAssistant(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", `attachment; filename="rmediy-home-assistant.tar.gz"`)
	zip := gzip.NewWriter(w)
	out := tar.NewWriter(zip)
	err := fs.WalkDir(HomeAssistant, source, func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := fs.ReadFile(HomeAssistant, name)
		if err != nil {
			return err
		}
		if err := out.WriteHeader(&tar.Header{Name: path.Join(target, name[len(source):]), Mode: 0o644, Size: int64(len(data))}); err != nil {
			return err
		}
		_, err = out.Write(data)
		return err
	})
	if err == nil {
		err = out.Close()
	}
	if err == nil {
		err = zip.Close()
	}
	if err != nil {
		klog.Errorf("the Home Assistant archive was cut short: %v", err)
	}
}
