package main

import (
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/screen"
	"k8s.io/klog/v2"
)

// startConfig reads the configuration, finds the ADI-2 it does not name, and says
// in the log what RMEdiy is going to do.
func startConfig() error {
	if err := config.Load(); err != nil {
		return err
	}
	if at := localAddress(config.Running.Rmediator.IP, config.Running.Rmediator.Port); rmediyAt(at) {
		alreadyRunning = at
		return nil
	}
	adi.Identify()

	klog.Infof("RMEdiator port: %v", config.Running.Rmediator.Port)

	// A build without screen capture cannot serve the "screen" colour source,
	// and ColourSource() falls back to screen for anything it does not
	// recognise - so an unset source in a default build resolves to the one
	// mode that can never work. Say so once, loudly, instead of letting the
	// sampler return an error every refresh into a log nobody reads.
	if config.Running.Sync.RGB.ColourSource() == config.RGBSourceScreen && !screen.Built {
		klog.Warningf("sync.rgb.source resolves to %q but this build has no "+
			"screen capture; set it to %q or %q, or use a binary built with "+
			"-tags screencapture",
			config.RGBSourceScreen, config.RGBSourceSignalRGB, config.RGBSourceManual)
	}

	// Bound to every interface with authorisation switched off means any host
	// on the LAN can mute channels, move faders and put SysEx on the MIDI
	// bus. That is a reasonable choice for a bench test and a bad one to
	// leave running, and it is otherwise invisible - nothing in the console
	// or the logs says the door is open.
	if config.Running.Auth.Mode == config.AuthModeOpen {
		bind := config.Running.Rmediator.IP
		if bind == "" || bind == "0.0.0.0" || bind == "::" {
			klog.Warningf("SECURITY: auth.mode=open and listening on %q - any host "+
				"on this network can control the hardware with no key. Set "+
				"auth.mode: apikey, or bind to 127.0.0.1, before leaving it up.",
				bind)
		}
	}
	klog.Infof("Sync interval: %vs, RGB sync: %v (%vms)", config.Running.Sync.Interval, config.Running.Sync.RGB.Enabled, config.Running.Sync.RGB.RefreshRate)
	for _, cfg := range config.Running.TotalMix {
		if !cfg.Enabled {
			continue
		}
		klog.Infof("TotalMix %q (%s): send %s:%d, listen :%d, meters %v",
			cfg.Name, cfg.Mode, cfg.Host, cfg.Port, cfg.ListenPort, cfg.MetersEnabled())
	}
	if !config.Running.TotalMix.AnyEnabled() {
		klog.Info("TotalMix disabled")
	}
	return nil
}
