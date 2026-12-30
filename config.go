package main

import (
	"errors"
	"fmt"
	"os"
	"sync"
	"sync/atomic"

	"gitlab.com/gomidi/midi/v2"
	"gitlab.com/gomidi/midi/v2/drivers"
	"gopkg.in/yaml.v2"
	"k8s.io/klog/v2"
)

// config is the running configuration.
//
// Reach it through currentConfig() and setConfig() outside startup. Saving
// from the console replaces the whole struct while every handler goroutine and
// the RGB sampler's ticker are reading it, and a struct this size is copied
// field by field - so an unsynchronised reader could see half of the old
// configuration and half of the new one.
//
// Startup is exempt and says so: main.go and this file run before the HTTP
// server accepts a connection, so there is no second goroutine to race with
// yet. TestEveryConfigAccessOutsideStartupUsesTheAccessor enforces the rest.
var config Config

// configMu guards config.
var configMu sync.RWMutex

// currentConfig returns a copy of the running configuration.
//
// The copy is shallow: the slices and maps inside it are shared. That is safe
// because they are only ever replaced wholesale by a new configuration, never
// written in place, so a reader either sees the old one entire or the new one
// entire.
func currentConfig() Config {
	configMu.RLock()
	defer configMu.RUnlock()
	return config
}

// setConfig replaces the running configuration.
func setConfig(next Config) {
	configMu.Lock()
	defer configMu.Unlock()
	config = next
}

// applyAuthDefaults fills in the auth section's defaults in place.
//
// It has to write the real config rather than a copy, which is why it is a
// setter and not a call on currentConfig(): the defaults are what the rest of
// startup reads.
func applyAuthDefaults() {
	configMu.Lock()
	defer configMu.Unlock()
	config.Auth.applyDefaults()
}

// setAuthModeAPIKey falls the server back to the shared key.
//
// Called when OIDC setup fails at startup: continuing with auth.mode still
// reading "oidc" would leave every write gated by a provider that is not
// there.
func setAuthModeAPIKey() {
	configMu.Lock()
	defer configMu.Unlock()
	config.Auth.Mode = AuthModeAPIKey
}

// setRGBSource changes just the meter-colour source.
//
// Its own setter rather than a read-modify-write through setConfig, because
// that pattern loses any other change made in between.
func setRGBEnabled(enabled bool) {
	configMu.Lock()
	defer configMu.Unlock()
	config.Sync.RGB.Enabled = enabled
}

func setRGBSource(source string) {
	configMu.Lock()
	defer configMu.Unlock()
	config.Sync.RGB.Source = source
}

var out drivers.Out

// adiAvailable reports whether an ADI-2 was identified at startup. When it is
// false RMEdiy still runs: the TotalMix backend, the REST API and the console
// work on their own, which is what a machine with only a Fireface needs.
var adiAvailable atomic.Bool

type ParameterKey struct {
	Index int
	Name  string
}

type rmediator struct {
	IP       string `yaml:"ip" json:"ip"`
	Port     string `yaml:"port" json:"port"`
	Disabled bool   `yaml:"disabled" json:"disabled"`
	APIKey   string `yaml:"api_key" json:"api_key,omitempty"`
}
type ADI struct {
	// ID is the SysEx device id (0x71 DAC, 0x72 Pro, 0x73 2/4 Pro SE). Leave
	// it at 0 to detect the model from the MIDI ports.
	ID DeviceID `yaml:"id" json:"id"`
	// InPort and OutPort are MIDI port numbers; -1 means detect.
	InPort  int `yaml:"midi_port_in" json:"midi_port_in"`
	OutPort int `yaml:"midi_port_out" json:"midi_port_out"`
	// Auto forces a discovery pass even when an id and ports are configured,
	// which is useful when port numbers shift between reboots.
	Auto      bool      `yaml:"auto" json:"auto"`
	Name      string    `yaml:"name" json:"name"`
	Rmediator rmediator `yaml:"server" json:"server"`
}

type Config struct {
	ADI      `yaml:"device" json:"device"`
	Auth     AuthConfig      `yaml:"auth" json:"auth"`
	TotalMix TotalMixConfigs `yaml:"totalmix" json:"totalmix"`
	Sync     struct {
		Interval int       `yaml:"interval" json:"interval"`
		RGB      RGBConfig `yaml:"rgb" json:"rgb"`
	} `yaml:"sync" json:"sync"`
	MADI   MADIConfig  `yaml:"madi" json:"madi"`
	Limits LimitConfig `yaml:"limits" json:"limits"`
	Audio  AudioConfig `yaml:"audio" json:"audio"`
}

// MADIConfig controls discovery of Premium Line converters over MIDI.
type MADIConfig struct {
	// RescanSeconds is how often to repeat the quick broadcast pass, so a
	// converter powered on after RMEdiy started still turns up. -1
	// disables the repeat; the pass at startup still runs. The default is 300.
	//
	// Each pass opens the RME MIDI ports briefly and puts a handful of SysEx
	// bytes on them, so this is not free - but it is 3.4s of broadcast rather
	// than the 29s device-id sweep, which is why repeating it is reasonable
	// at all.
	RescanSeconds int `yaml:"rescan_seconds" json:"rescan_seconds"`
	// Ports adds MIDI ports to search, by part of their name. RME's own ports
	// are always searched. A unit connected with a MIDI cable is on somebody
	// else's port, and SysEx is not sent there without being told to.
	Ports []string `yaml:"ports,omitempty" json:"ports,omitempty"`
	// LevelIntervalMS is how often to ask a converter for its level meters.
	// The reply is a peak-since-last-request, so this sets the meter's
	// integration window as well as its rate: too slow and every peak is
	// held across a long gap, which reads as a meter that sticks.
	LevelIntervalMS int `yaml:"level_interval_ms" json:"level_interval_ms"`
}

// RGBConfig controls the meter colour sync: which screen it samples and how
// often.
type RGBConfig struct {
	Enabled     bool `yaml:"enabled" json:"enabled"`
	RefreshRate int  `yaml:"refreshRate" json:"refreshRate"`
	// Display is the monitor index to sample, as listed by /api/displays.
	Display int `yaml:"display" json:"display"`
	// Region narrows the capture to part of that display, in pixels relative
	// to the display's own top-left. A zero width or height means all of it.
	// Useful both for speed and for matching the area another ambient-light
	// tool is sampling.
	Region CaptureRegion `yaml:"region" json:"region"`
	// Source decides where the colour comes from:
	//
	//   screen     sample the display and region above (the default)
	//   signalrgb  follow the colour SignalRGB is showing, so the ADI-2's
	//              meters match the rest of the PC's lighting
	//   manual     no automatic source; the colour is whatever was last set
	//
	// SignalRGB has no endpoint for setting a colour, so RMEdiy reads from it
	// rather than pushing to it. That only works while the running effect
	// exposes a colour parameter - Screen Ambience, for instance, does not.
	Source string `yaml:"source" json:"source"`
	// SignalRGB is where to reach its local API when Source is "signalrgb".
	SignalRGB SignalRGBConfig `yaml:"signalrgb" json:"signalrgb"`
	// PulseInterval is the milliseconds each colour is held in pulse mode.
	PulseInterval int `yaml:"pulseInterval" json:"pulse_interval"`
	// PulseColors lists the meter colour indices to cycle through. Empty
	// means all six except monochrome, which reads as "off" on the device.
	PulseColors []int `yaml:"pulseColors" json:"pulse_colors"`
}

// SignalRGBConfig addresses SignalRGB's local HTTP API.
type SignalRGBConfig struct {
	Host string `yaml:"host" json:"host"`
	Port int    `yaml:"port" json:"port"`
}

// Colour source names, so the config, the API and the console agree.
const (
	RGBSourceScreen    = "screen"
	RGBSourceSignalRGB = "signalrgb"
	RGBSourceManual    = "manual"
	// Pulse cycles the six meter colours on a timer. The ADI-2 has no
	// brightness control, so "pulse" on a six-colour device can only mean
	// changing hue - there is nothing to fade.
	RGBSourcePulse = "pulse"
)

// Source returns the configured colour source, defaulting to the screen.
func (c RGBConfig) ColourSource() string {
	switch c.Source {
	case RGBSourceSignalRGB, RGBSourceManual, RGBSourcePulse:
		return c.Source
	default:
		return RGBSourceScreen
	}
}

type CaptureRegion struct {
	X      int `yaml:"x" json:"x"`
	Y      int `yaml:"y" json:"y"`
	Width  int `yaml:"width" json:"width"`
	Height int `yaml:"height" json:"height"`
}

// TotalMixConfigs holds one entry per TotalMix host. A rig can have more than
// one interface, each with its own TotalMix instance on its own OSC ports.
//
// It unmarshals from either shape, so existing configs keep working:
//
//	totalmix:              # one device, the original form
//	  enabled: true
//
//	totalmix:              # several
//	  - name: "UFX+"
//	    port: 7001
//	  - name: "Babyface"
//	    port: 7003
type TotalMixConfigs []TotalMixConfig

func (c *TotalMixConfigs) UnmarshalYAML(unmarshal func(interface{}) error) error {
	var many []TotalMixConfig
	if err := unmarshal(&many); err == nil {
		*c = many
		return nil
	}
	var one TotalMixConfig
	if err := unmarshal(&one); err != nil {
		return err
	}
	*c = TotalMixConfigs{one}
	return nil
}

// MarshalYAML writes a single device back in the original shape, so saving
// from the console does not rewrite a hand-written config into a list.
func (c TotalMixConfigs) MarshalYAML() (interface{}, error) {
	if len(c) == 1 {
		return c[0], nil
	}
	return []TotalMixConfig(c), nil
}

// Primary is the device the unqualified endpoints act on.
func (c TotalMixConfigs) Primary() TotalMixConfig {
	if len(c) == 0 {
		return TotalMixConfig{}
	}
	return c[0]
}

// AnyEnabled reports whether any TotalMix host is configured.
func (c TotalMixConfigs) AnyEnabled() bool {
	for _, cfg := range c {
		if cfg.Enabled {
			return true
		}
	}
	return false
}

// TotalMix OSC dialects. TotalMix FX 2.1+ speaks "Global OSC", which addresses
// every channel absolutely (/input/3/mute) and streams meters on /level/...
// Older builds (1.96-2.0) only speak the paged "classic" layout, where the
// remote first navigates to a bus and bank and then talks to fader slots
// (/1/volume3). Global is strongly preferred: no navigation, and meters cover
// every channel instead of just the visible bank.
const (
	TotalMixModeGlobal  = "global"
	TotalMixModeClassic = "classic"
)

type TotalMixConfig struct {
	// ID names this host in the API and the console. Generated when omitted.
	ID      string `yaml:"id,omitempty" json:"id"`
	Enabled bool   `yaml:"enabled" json:"enabled"`
	Name    string `yaml:"name" json:"name"`
	Mode    string `yaml:"mode" json:"mode"`
	Host    string `yaml:"host" json:"host"`
	// Port is where TotalMix listens ("Port incoming" in the OSC tab) and
	// ListenPort is where it sends ("Port outgoing"). Global OSC defaults to
	// 7002/9002, classic to 7001/9001.
	Port       int `yaml:"port" json:"port"`
	ListenPort int `yaml:"listen_port" json:"listen_port"`
	// HoldListenPort is where a second remote slot sends, one set up with
	// Peak Hold on, so the console can draw TotalMix's own held peaks. 0 is
	// off, and so is a slot that stops talking: the console then holds
	// peaks itself. See totalmix_hold.go.
	HoldListenPort int `yaml:"hold_listen_port" json:"hold_listen_port"`
	// RMSPort reads TotalMix's own RMS from its Network Remote on this
	// computer, normally 7009. 0 is off. See totalmix_rms.go.
	RMSPort int `yaml:"rms_port" json:"rms_port"`
	// ChannelBase is the index of the first channel in Global OSC addresses.
	// RME's own examples are zero based (/input/0/mute); set to 1 if your
	// build numbers from one.
	ChannelBase int `yaml:"channel_base" json:"channel_base"`
	// Meters mirrors "Send Level Messages" in the OSC tab. MeterSource picks
	// what those messages carry (peak or rms) and MeterInterval throttles how
	// often we fan meter frames out to websocket clients.
	Meters        *bool  `yaml:"meters" json:"meters"`
	MeterSource   string `yaml:"meter_source" json:"meter_source"`
	MeterInterval int    `yaml:"meter_interval" json:"meter_interval"`
	// OfflineAfter marks the device offline when no OSC feedback has arrived
	// for this many seconds - that is how a sleeping TotalMix host is noticed.
	OfflineAfter int `yaml:"offline_after" json:"offline_after"`
	// MainDestination is the hardware output pair whose sends the flat channel
	// list mirrors - the equivalent of the submix TotalMix has in view. Leave
	// at 0 to use the lowest destination the device reports.
	MainDestination int `yaml:"main_destination" json:"main_destination"`
	// FadersPerBank must match "Number of faders per bank" in the OSC tab.
	// Classic mode only.
	FadersPerBank int `yaml:"faders_per_bank" json:"faders_per_bank"`
	// Channel counts per bus. Leave at 0 to let RMEdiy discover channels from
	// whatever TotalMix reports, which is what makes this work on any RME
	// interface rather than one hard coded model. Set them to pin a layout
	// (useful in classic mode, where a silent channel never announces itself).
	InputCount    int `yaml:"input_count" json:"input_count"`
	PlaybackCount int `yaml:"playback_count" json:"playback_count"`
	OutputCount   int `yaml:"output_count" json:"output_count"`
	SubmixCount   int `yaml:"submix_count" json:"submix_count"`
	// MaxChannels bounds discovery so a malformed address cannot grow the
	// channel map without limit. RME's largest TotalMix hosts stay well under
	// this per bus.
	MaxChannels int `yaml:"max_channels" json:"max_channels"`
	// MaxControls bounds the mirrored address space for the same reason, and
	// it is the more exposed of the two: the OSC listener binds all
	// interfaces so TotalMix can live on another host, it cannot
	// authenticate because TotalMix does not, and every distinct inbound
	// address allocates an entry that is never evicted. Without a cap any
	// host that can reach the port grows RMEdiy's memory without limit by
	// sending addresses that mean nothing.
	//
	// A real submix matrix is big - tens of thousands of cells on a UFX+ -
	// so the default is generous. At the cap new addresses are refused while
	// updates to addresses already known still apply, which keeps the
	// genuine address space that arrived first rather than letting junk
	// evict it.
	MaxControls int `yaml:"max_controls" json:"max_controls"`
}

// MetersEnabled reports whether level meters should be streamed.
func (c TotalMixConfig) MetersEnabled() bool {
	return c.Meters == nil || *c.Meters
}

// applyDefaults fills in anything config.yaml left blank. Port defaults follow
// the selected mode, so switching mode without touching ports still works.
func (c *TotalMixConfig) applyDefaults() {
	if c.Name == "" {
		c.Name = "Fireface"
	}
	switch c.Mode {
	case TotalMixModeGlobal, TotalMixModeClassic:
	default:
		c.Mode = TotalMixModeGlobal
	}
	if c.Host == "" {
		c.Host = "127.0.0.1"
	}
	if c.Port == 0 {
		if c.Mode == TotalMixModeGlobal {
			c.Port = 7002
		} else {
			c.Port = 7001
		}
	}
	if c.ListenPort == 0 {
		if c.Mode == TotalMixModeGlobal {
			c.ListenPort = 9002
		} else {
			c.ListenPort = 9001
		}
	}
	if c.Meters == nil {
		// Meters are the point of the live console, so they are on unless the
		// config explicitly turns them off.
		enabled := true
		c.Meters = &enabled
	}
	if c.MeterSource == "" {
		c.MeterSource = "peak"
	}
	if c.MeterInterval == 0 {
		// A ceiling on the flush rate, and so also the worst-case queuing
		// delay this end adds. A tick with nothing dirty costs nothing, and
		// the source sends about 20 Hz per channel, so a short interval buys
		// latency for free.
		c.MeterInterval = 20
	}
	if c.OfflineAfter == 0 {
		c.OfflineAfter = 15
	}
	if c.FadersPerBank == 0 {
		c.FadersPerBank = 8
	}
	if c.MaxControls == 0 {
		c.MaxControls = 50000
	}
	if c.MaxChannels == 0 {
		c.MaxChannels = 96
	}
	// Channel counts are deliberately left at 0 (auto discovery) by default.
}

// resolveADIDevice fills in whatever the config left for us to detect. It is
// a no-op when the id and both port numbers are already set and auto is off.
func resolveADIDevice() {
	_, known := ADIDevices[config.ID]
	needsPorts := config.InPort < 0 || config.OutPort < 0
	if known && !needsPorts && !config.Auto {
		ins, outs := ListMIDIPorts()
		if in, out, moved := movedADIPorts(config.ID, config.InPort, config.OutPort, ins, outs); moved {
			klog.Warningf("The ADI-2 is on MIDI in %d, out %d now, not on the saved in %d, out %d", in, out, config.InPort, config.OutPort)
			config.InPort, config.OutPort = in, out
		}
		return
	}
	found := DiscoverADI(true)
	if !found.Found {
		klog.Warningf("ADI-2 auto detection found nothing: %s", found.Detail)
		return
	}
	klog.Infof("Detected %s via %s (MIDI in %d %q, out %d %q)",
		found.Model, found.Method, found.InPort, found.InName, found.OutPort, found.OutName)
	if !known || config.Auto {
		config.ID = found.ID
	}
	if config.InPort < 0 || config.Auto {
		config.InPort = found.InPort
	}
	if config.OutPort < 0 || config.Auto {
		config.OutPort = found.OutPort
	}
}

// setADIDevice records which ADI-2 is in use and on which ports.
func setADIDevice(id DeviceID, in, out int) {
	configMu.Lock()
	defer configMu.Unlock()
	config.ID, config.Name, config.InPort, config.OutPort = id, ADIDevices[id], in, out
}

// movedADIPorts finds the ADI-2 by name when the saved numbers no longer lead
// to it. A port number is only a place in a list that Windows builds again at
// every start, so after a restart the saved one can belong to another device.
// Saved ports stay as they are when no port carries the unit's name, because it
// can be connected through an ordinary MIDI interface.
func movedADIPorts(id DeviceID, in, out int, ins, outs []MIDIPort) (int, int, bool) {
	named := func(ports []MIDIPort, number int) bool {
		for _, port := range ports {
			if port.Number == number {
				found, ok := matchSignature(port.Name)
				return ok && found == id
			}
		}
		return false
	}
	if named(ins, in) && named(outs, out) {
		return in, out, false
	}
	for _, port := range ins {
		if found, ok := matchSignature(port.Name); !ok || found != id {
			continue
		}
		if pair, ok := matchingOutPort(port.Name, outs); ok {
			return port.Number, pair.Number, true
		}
	}
	return in, out, false
}

// firstRunConfig is written when there is no config.yaml at all.
//
// A missing file used to be a fatal error, which meant an unpacked release
// could not start: the first thing a new user saw was "failed to read
// config.yaml" and no file to fix. Writing a working one is friendlier and
// safer than guessing defaults silently.
//
// It binds to 127.0.0.1 with auth.mode "open" deliberately. Those two go
// together: loopback-only is the one setting where no authentication is
// defensible, because nothing off the machine can reach it. Exposing RMEdiy
// to the network is then a decision someone makes by editing ip - and
// config.go warns loudly at startup if they do that while still in open
// mode.
const firstRunConfig = `# Written by RMEdiy on first run. Edit freely; the
# console rewrites this file when you save from the setup page.
#
# device.server.ip is 127.0.0.1 and auth.mode is "open": this machine only,
# no login. To reach RMEdiy from elsewhere on the network, change ip to
# 0.0.0.0 AND set an api_key or auth.mode - RMEdiy warns at startup if you
# open the bind without doing so. See SETUP.md.
device:
  server:
    ip: 127.0.0.1
    port: "3333"
    api_key: ""
auth:
  mode: open
totalmix:
  enabled: true
sync:
  interval: 10
  rgb:
    enabled: false
    source: manual
`

func getConfig() error {
	yamlFile, err := os.ReadFile("config.yaml")
	if errors.Is(err, os.ErrNotExist) {
		if writeErr := os.WriteFile("config.yaml", []byte(firstRunConfig), 0o600); writeErr != nil {
			return fmt.Errorf("no config.yaml, and could not write one: %v", writeErr)
		}
		klog.Infof("no config.yaml found; wrote a starter one in %s "+
			"(127.0.0.1 only, no authentication)", mustGetwd())
		yamlFile = []byte(firstRunConfig)
	} else if err != nil {
		return fmt.Errorf("failed to read config.yaml: %v", err)
	}
	if err := yaml.Unmarshal(yamlFile, &config); err != nil {
		return fmt.Errorf("failed to parse config.yaml: %v", err)
	}

	if len(config.TotalMix) == 0 {
		config.TotalMix = TotalMixConfigs{{}}
	}
	for i := range config.TotalMix {
		config.TotalMix[i].applyDefaults()
		if config.TotalMix[i].ID == "" {
			config.TotalMix[i].ID = fmt.Sprintf("totalmix-%d", i+1)
		}
	}
	config.Auth.applyDefaults()
	// Left out is the default. Negative means off and stays negative, because
	// this is saved again and a 0 would come back as the default.
	if config.MADI.LevelIntervalMS == 0 {
		config.MADI.LevelIntervalMS = 50
	}
	if config.MADI.RescanSeconds == 0 {
		config.MADI.RescanSeconds = 300
	}
	resolveADIDevice()

	// A missing ADI-2 is not fatal. A machine that only has a Fireface still
	// gets the TotalMix backend, the REST API and the console.
	_, found := ADIDevices[config.ID]
	adiAvailable.Store(found)
	if found {
		config.Name = ADIDevices[config.ID]
		klog.Infof("ADI-2: %v (id %#x) on MIDI in %d, out %d", config.Name, uint8(config.ID), config.InPort, config.OutPort)
	} else {
		config.Name = ""
		klog.Warning("No ADI-2 identified; running without it. " + adiHelpText())
	}

	klog.Infof("RMEdiator port: %v", config.Rmediator.Port)

	// Bound to every interface with authorisation switched off means any host
	// on the LAN can mute channels, move faders and put SysEx on the MIDI
	// bus. That is a reasonable choice for a bench test and a bad one to
	// leave running, and it is otherwise invisible - nothing in the console
	// or the logs says the door is open.
	// A build without screen capture cannot serve the "screen" colour source,
	// and ColourSource() falls back to screen for anything it does not
	// recognise - so an unset source in a default build resolves to the one
	// mode that can never work. Say so once, loudly, instead of letting the
	// sampler return an error every refresh into a log nobody reads.
	if config.Sync.RGB.ColourSource() == RGBSourceScreen && !screenCaptureBuilt {
		klog.Warningf("sync.rgb.source resolves to %q but this build has no "+
			"screen capture; set it to %q or %q, or use a binary built with "+
			"-tags screencapture",
			RGBSourceScreen, RGBSourceSignalRGB, RGBSourceManual)
	}

	if config.Auth.Mode == AuthModeOpen {
		bind := config.Rmediator.IP
		if bind == "" || bind == "0.0.0.0" || bind == "::" {
			klog.Warningf("SECURITY: auth.mode=open and listening on %q - any host "+
				"on this network can control the hardware with no key. Set "+
				"auth.mode: apikey, or bind to 127.0.0.1, before leaving it up.",
				bind)
		}
	}
	klog.Infof("Sync interval: %vs, RGB sync: %v (%vms)", config.Sync.Interval, config.Sync.RGB.Enabled, config.Sync.RGB.RefreshRate)
	for _, cfg := range config.TotalMix {
		if !cfg.Enabled {
			continue
		}
		klog.Infof("TotalMix %q (%s): send %s:%d, listen :%d, meters %v",
			cfg.Name, cfg.Mode, cfg.Host, cfg.Port, cfg.ListenPort, cfg.MetersEnabled())
	}
	if !config.TotalMix.AnyEnabled() {
		klog.Info("TotalMix disabled")
	}
	return nil
}

// adiHelpText explains what to do when no ADI-2 turned up.
func adiHelpText() string {
	return fmt.Sprintf(
		"Connect the device and leave device.id at 0 for auto detection, or set device.id to %#x (%v), %#x (%v) or %#x (%v).\nMIDI in ports:\n%vMIDI out ports:\n%v",
		uint8(ADI2DAC), ADIDevices[ADI2DAC],
		uint8(ADI2Pro), ADIDevices[ADI2Pro],
		uint8(ADI24), ADIDevices[ADI24],
		midi.GetInPorts(), midi.GetOutPorts())
}

func saveConfig(path string, cfg Config) error {
	// A secret that was read from its own file stays there.
	if cfg.Auth.OIDC.ClientSecretFile != "" {
		cfg.Auth.OIDC.ClientSecret = ""
	}
	if cfg.Auth.OIDC.CookieSecretFile != "" {
		cfg.Auth.OIDC.CookieSecret = ""
	}
	data, err := yaml.Marshal(cfg)
	if err != nil {
		return fmt.Errorf("failed to marshal config: %v", err)
	}
	// Written whole or not at all: it holds the login, and a half-written one
	// does not start.
	temp := path + ".tmp"
	if err := os.WriteFile(temp, data, 0o600); err != nil {
		return fmt.Errorf("failed to write config: %v", err)
	}
	if err := os.Rename(temp, path); err != nil {
		return fmt.Errorf("failed to replace config: %v", err)
	}
	return nil
}

// mustGetwd names the directory config.yaml was written to. RMEdiy reads the
// file from the working directory, so "wrote a config" is only actionable if
// it says where - a service or a logon task rarely starts where the user
// thinks it does.
func mustGetwd() string {
	dir, err := os.Getwd()
	if err != nil {
		return "the working directory"
	}
	return dir
}
