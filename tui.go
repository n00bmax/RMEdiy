package main

import (
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/gdamore/tcell/v2"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/devices"
	"github.com/navidys/tvxwidgets"
	"github.com/rivo/tview"
	"k8s.io/klog/v2"
)

var (
	actGauge       *tvxwidgets.ActivityModeGauge
	TermWriter     io.Writer
	tView          *tview.Flex
	IsStatusUpdate = false
	MainFlex       *tview.Flex
	logPane        *tview.TextView
)

func StartTUI() {
	cfg := config.Current()

	app := tview.NewApplication()

	PrepareTUI(app)

	logPane = tview.NewTextView().SetDynamicColors(true)
	klog.SetOutput(tview.ANSIWriter(logPane))

	tView = tview.NewFlex().
		SetDirection(tview.FlexRow).
		AddItem(logPane, 0, 1, false)

	MainFlex = tview.NewFlex().SetDirection(tview.FlexColumn).
		AddItem(PrepareDeviceLayout(), 0, 3, false).
		AddItem(PrepareDeviceLayoutRight(), 0, 3, false).
		AddItem(GenerateChannelLayouts(), 0, 4, false).
		AddItem(PrepareEQLayoutVolume(app), 42, 1, false).
		AddItem(prepResizeButton(), 3, 1, false).
		AddItem(tView, 0, 2, false)

	footer := tview.NewTextView().SetText(cfg.Name + "\t\tLast Update: ")
	footer.SetDynamicColors(true)

	footer.SetDrawFunc(func(screen tcell.Screen, x, y, width, height int) (int, int, int, int) {
		updated, changed := adi.StatusTimes()
		footer.SetText(fmt.Sprintf("[green]%v  %s  [darkcyan]Last Update:[blue] %v  [darkcyan]Last Change: [purple]%v", cfg.Name, healthLine(devices.List()), updated.Format("Mon 02-Jan 15:04:05"), changed.Format("15:04:05")))
		return x, y, width, height
	})
	TUIMain := tview.NewFlex().
		SetDirection(tview.FlexRow).
		AddItem(actGauge, 3, 1, false).
		AddItem(MainFlex, 0, 1, false).
		AddItem(footer, 1, 1, false)

	// The status request itself is StartADIStatusPolling's job now, so a
	// headless run polls too; this only animates the activity gauge.
	update := func() {
		for range time.Tick(time.Duration(cfg.Sync.Interval) * time.Second) {
			app.QueueUpdateDraw(func() {
				actGauge.Pulse()
			})
		}
	}
	go update()

	if err := app.SetRoot(TUIMain, true).EnableMouse(true).Run(); err != nil {
		klog.ErrorS(err, "tui runtime error")
		return
	}
}

// healthLine is each device's name, green while it answers and red while it
// does not. The words say it too, for a terminal without colours.
func healthLine(devices []devices.Entry) string {
	parts := make([]string, 0, len(devices))
	for _, d := range devices {
		if d.Online {
			parts = append(parts, fmt.Sprintf("[green]%s", tview.Escape(d.Name)))
		} else {
			parts = append(parts, fmt.Sprintf("[red]%s: %s", tview.Escape(d.Name), tview.Escape(d.Status)))
		}
	}
	return strings.Join(parts, "[white], ")
}

func GenerateChannelLayouts() *tview.Flex {
	pages := tview.NewPages()
	info := tview.NewTextView().
		SetDynamicColors(true).
		SetRegions(true).
		SetWrap(false).
		SetHighlightedFunc(func(added, removed, remaining []string) {
			if len(added) != 0 {
				pages.SwitchToPage(added[0])
			}
		})

	for i, channel := range []int{3, 6, 9} {
		pages.AddPage(strconv.Itoa(i), PrepareChannelLayout(channel), true, channel == 3)
		fmt.Fprintf(info, `%d ["%d"][%s]%s[white][""]  `, i+1, i, channelColorMap[channel], channelNameMap[channel])
	}
	info.Highlight("1")
	return tview.NewFlex().
		SetDirection(tview.FlexRow).
		AddItem(info, 1, 1, false).
		AddItem(pages, 0, 1, true)

}

var channelColorMap = map[int]string{
	1: "red",
	3: "green",
	6: "blue",
	9: "purple",
}
