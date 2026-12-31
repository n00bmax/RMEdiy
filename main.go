package main

import (
	"flag"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"os"
	"os/signal"
	"syscall"

	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/term"
	"gitlab.com/gomidi/midi/v2"
	_ "gitlab.com/gomidi/midi/v2/drivers/rtmididrv" // autoregisters driver
	"k8s.io/klog/v2"
)

var headless = flag.Bool("headless", false,
	"run without the terminal UI - for a service or a headless Linux box, where only the web console and API are wanted")

// initKlog silences stderr because the terminal UI renders klog into its own
// pane; anything written to stderr would corrupt the display.
func initKlog() {
	flags := &flag.FlagSet{}
	klog.InitFlags(flags)
	_ = flags.Set("logtostderr", "false")
	_ = flags.Set("alsologtostderr", "false")
	_ = flags.Set("stderrthreshold", "4")
}

// initHeadlessLogging undoes that for headless runs. Without it a service has
// no log at all: warnings about an open auth mode, a sleeping mixer or a MIDI
// port that would not open were being written to a klog file nobody reads.
func initHeadlessLogging() {
	flags := &flag.FlagSet{}
	klog.InitFlags(flags)
	_ = flags.Set("logtostderr", "true")
	_ = flags.Set("stderrthreshold", "0")
}

// mcpBridge is "rmediy mcp [url]": no hardware, just a pipe to a running one.
func mcpBridge() bool { return len(os.Args) > 1 && os.Args[1] == "mcp" }

// terminalClient is "rmediy tui [address]": no hardware either, only a look at a running one.
func terminalClient() bool { return len(os.Args) > 1 && os.Args[1] == "tui" }

func main() {
	if mcpBridge() {
		if err := runMCPBridge(os.Args[2:], os.Stdin, os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if terminalClient() {
		at := "http://127.0.0.1:3333"
		if len(os.Args) > 2 {
			at = os.Args[2]
		}
		if err := term.Run(at); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	flag.Parse()
	if *headless {
		initHeadlessLogging()
	}

	klog.Info("out ports: \n" + midi.GetOutPorts().String())
	klog.Info("in ports: \n" + midi.GetInPorts().String())

	auth.Start()
	RestoreMADI()
	initRmediy()

	// The hub bridges device state onto websockets; start it before the
	// backends so their first updates are not dropped.
	hub.Default.SetInterval(config.Running.TotalMix.Primary().MeterInterval)
	describeState(hub.Default)
	hub.Default.Start()
	go watchADI()

	startTotalMixServices()
	StartADIStatusPolling()
	rgbSync.Resume()
	StartMADIDiscovery()
	StartConnectionLog()
	StartREWSessions()
	audioMeter.Start()
	StartLevelHistory()
	if err := StartLevelWatches(); err != nil {
		klog.Warningf("level watches: %v", err)
	}
	if !config.Running.Rmediator.Disabled {
		initRmediator()
	}
	defer stopTotalMixServices()

	if *headless {
		if config.Running.Rmediator.Disabled {
			klog.Error("nothing to do: -headless with device.server.disabled leaves no interface running")
			return
		}
		fmt.Printf("RMEdiy running headless on %s:%s - Ctrl-C to stop\n", config.Running.Rmediator.IP, config.Running.Rmediator.Port)
		waitForSignal()
		return
	}
	StartTUI()
}

func waitForSignal() {
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop
}

func initRmediy() {
	go StatusBroker.Start()

	if !adiAvailable.Load() {
		// No ADI-2: skip the SysEx plumbing rather than talking to a port that
		// is not there. TotalMix, the API and the console still run.
		restoreLogging()
		return
	}

	// set base sysex address
	setSysexBase()
	klog.Info(sysexDeviceBase)
	klog.Info(rmeSysExCommandBase)

	go SysExListener()

	if err := GetRMEStatus(); err != nil {
		// The model was identified but the port would not open - another
		// application may be holding it. Carry on so the console can report
		// what happened and still drive TotalMix.
		klog.ErrorS(err, "could not reach the ADI-2; continuing without it")
		adiAvailable.Store(false)
	}
	restoreLogging()
}

// restoreLogging puts logging back where it belongs for the current mode.
func restoreLogging() {
	if *headless {
		initHeadlessLogging()
		return
	}
	initKlog()
}

func init() {
	if mcpBridge() || terminalClient() {
		return // a second RMEdiy must not open the ports of the first
	}
	if err := startConfig(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	// initialize klog early so any init-time logs are configured
	initKlog()
	if adiAvailable.Load() {
		var err error
		if out, err = midi.OutPort(config.Running.ADI.OutPort); err != nil {
			klog.ErrorS(err, "cannot open the ADI-2 MIDI out port", "port", config.Running.ADI.OutPort)
			adiAvailable.Store(false)
		}
	}
}
