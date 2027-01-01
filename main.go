package main

import (
	"context"
	"flag"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"github.com/n00bmax/RMEdiy/internal/rmenet"
	"net"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/audio"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/devices"
	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/mcp"
	"github.com/n00bmax/RMEdiy/internal/metercolor"
	"github.com/n00bmax/RMEdiy/internal/room"
	"github.com/n00bmax/RMEdiy/internal/term"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
	"github.com/n00bmax/RMEdiy/internal/watch"
	"gitlab.com/gomidi/midi/v2"
	_ "gitlab.com/gomidi/midi/v2/drivers/rtmididrv" // autoregisters driver
	"k8s.io/klog/v2"
)

var headless = flag.Bool("headless", false,
	"run without the terminal UI - for a service or a headless Linux box, where only the web console and API are wanted")

// initKlog silences stderr: anything written there would corrupt the terminal view,
// which has the messages on a page of its own.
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
		if err := mcp.RunBridge(os.Args[2:], os.Stdin, os.Stdout); err != nil {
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
		if err := term.Run(term.Options{Address: at, Key: os.Getenv("RMEDIY_KEY"), Calm: os.Getenv("SSH_CONNECTION") != ""}); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	flag.Parse()
	if *headless {
		initHeadlessLogging()
	}
	if alreadyRunning != "" {
		if err := besideAnother(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}

	klog.Info("out ports: \n" + midi.GetOutPorts().String())
	klog.Info("in ports: \n" + midi.GetInPorts().String())

	auth.Start()
	madi.OnFound = totalmix.MarkStateDirty
	totalmix.RestoreMADI()
	initRmediy()

	// The hub bridges device state onto websockets; start it before the
	// backends so their first updates are not dropped.
	hub.Default.SetInterval(config.Running.TotalMix.Primary().MeterInterval)
	describeState(hub.Default)
	hub.Default.Start()
	go watchADI()

	totalmix.Start()
	adi.OnFound = metercolor.Sync.Resume
	adi.StartPolling()
	metercolor.Sync.Resume()
	madi.StartMADIDiscovery()
	rmenet.Start(context.Background())
	devices.StartConnectionLog()
	room.StartREWSessions()
	audio.Meter.Start()
	totalmix.StartLevelHistory()
	if err := watch.Start(); err != nil {
		klog.Warningf("level watches: %v", err)
	}
	if !config.Running.Rmediator.Disabled {
		initRmediator()
	}
	defer totalmix.Stop()

	if config.Running.Rmediator.Disabled {
		fmt.Fprintln(os.Stderr, "nothing to do: device.server.disabled leaves no interface running")
		return
	}
	if *headless {
		fmt.Printf("RMEdiy running headless on %s:%s - Ctrl-C to stop\n", config.Running.Rmediator.IP, config.Running.Rmediator.Port)
		waitForSignal()
		return
	}
	server := config.Running.Rmediator
	logs.start()
	if err := term.Run(term.Options{Address: localAddress(server.IP, server.Port), Key: server.APIKey, Log: logs.lines}); err != nil {
		initHeadlessLogging()
		klog.Errorf("the terminal view could not start, so RMEdiy goes on without it: %v", err)
		waitForSignal()
	}
}

// localAddress is where this computer reaches its own server.
func localAddress(ip, port string) string {
	if at := net.ParseIP(strings.Trim(ip, "[]")); ip == "" || (at != nil && at.IsUnspecified()) {
		ip = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(strings.Trim(ip, "[]"), port)
}

func waitForSignal() {
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop
}

func initRmediy() {
	go adi.StatusBroker.Start()

	if !adi.Available.Load() {
		// No ADI-2: skip the SysEx plumbing rather than talking to a port that
		// is not there. TotalMix, the API and the console still run.
		restoreLogging()
		return
	}

	adi.Start()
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
	if alreadyRunning == "" {
		adi.Open()
	}
}
