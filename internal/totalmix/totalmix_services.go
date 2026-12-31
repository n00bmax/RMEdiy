package totalmix

import (
	"sync"

	"github.com/n00bmax/RMEdiy/internal/config"
	"k8s.io/klog/v2"
)

// Every TotalMix in the settings, the first being the one an address without a name means.
var (
	totalMixes   []*Service
	totalMixesMu sync.RWMutex
)

// startTotalMixServices brings up one service per enabled host.
func Start() {
	totalMixesMu.Lock()
	defer totalMixesMu.Unlock()
	for _, cfg := range config.Current().TotalMix {
		if !cfg.Enabled {
			continue
		}
		service := New(cfg)
		if err := service.Start(); err != nil {
			klog.ErrorS(err, "failed to start TotalMix service", "device", cfg.ID, "name", cfg.Name)
			continue
		}
		totalMixes = append(totalMixes, service)
	}
	// The unqualified endpoints act on the first host, which keeps every
	// existing client and the Home Assistant integration working unchanged.
	if len(totalMixes) > 0 {
		Main = totalMixes[0]
		Main.startRMSFeed()
	}
}

func Stop() {
	PersistNow() // the save on stopping runs in the background, too late here
	totalMixesMu.RLock()
	defer totalMixesMu.RUnlock()
	for _, service := range totalMixes {
		service.Stop()
	}
}

// TotalMixServices returns every running host.
func Services() []*Service {
	totalMixesMu.RLock()
	defer totalMixesMu.RUnlock()
	out := make([]*Service, len(totalMixes))
	copy(out, totalMixes)
	return out
}

// totalMixByID finds a host by its configured id, falling back to the primary
// so an unqualified request keeps working.
func ByID(id string) *Service {
	if id == "" {
		return Main
	}
	for _, service := range Services() {
		if service.cfg.ID == id {
			return service
		}
	}
	return nil
}
