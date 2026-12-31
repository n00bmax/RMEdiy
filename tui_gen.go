package main

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/gdamore/tcell/v2"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/navidys/tvxwidgets"
	"github.com/rivo/tview"
	"k8s.io/klog/v2"
)

func addFormItemsToMap(app *tview.Application) {

	gauge := tvxwidgets.NewActivityModeGauge()
	gauge.SetTitle("[blue]RME[purple]ote Control")
	gauge.SetPgBgColor(tcell.ColorDarkCyan)
	gauge.SetRect(10, 4, 50, 3)
	gauge.SetBorder(true)

	for channel, ChannelParameters := range adi.Parameters() {
		for _, parameter := range ChannelParameters {

			parameter := parameter
			channel := channel
			if len(parameter.Options) < 2 {
				if parameter.Max != 1 {
					cb := tview.NewInputField().SetLabel(parameter.Name)
					update := func() {
						parameter := parameter
						msgCh := adi.StatusBroker.Subscribe()
						for status := range msgCh {
							val, ok := status[channel][parameter.Index]
							if ok {
								app.QueueUpdate(func() {
									if !cb.HasFocus() && cb.GetText() != strconv.Itoa(val) {
										cb.SetText(strconv.Itoa(val))
									}
								})
							}
						}
					}
					// Only a finished number is sent. Sending while typing set a
					// volume to 0 dB at the "-" of "-200".
					cb.SetDoneFunc(func(key tcell.Key) {
						val, err := typedValue(cb.GetText(), parameter)
						if key == tcell.KeyEscape || err != nil {
							if err != nil {
								klog.Warning(err)
							}
							if now, ok := adi.StatusValue(channel, parameter.Index); ok {
								cb.SetText(strconv.Itoa(now))
							}
							return
						}
						if now, ok := adi.StatusValue(channel, parameter.Index); !ok || now != val {
							_ = adi.SendCommand(channel, parameter.Index, val) // it logs a failure itself
						}
					})
					go update()

					TUIFormMap[channel][parameter.ParameterKey.Index] = cb
				} else {
					cb := tview.NewCheckbox().SetLabel(parameter.Name)
					cb.SetChangedFunc(func(checked bool) {
						if IsStatusUpdate {
							return
						}
						parameter := parameter
						itemIndex := 0
						if checked {
							itemIndex = 1
						}
						_ = adi.SendCommand(channel, parameter.Index, itemIndex)
					})
					update := func() {
						parameter := parameter
						msgCh := adi.StatusBroker.Subscribe()

						for status := range msgCh {
							val, ok := status[channel][parameter.Index]
							if ok {
								app.QueueUpdate(func() {
									checked := false
									if val == 1 {
										checked = true
									}
									IsStatusUpdate = true
									cb.SetChecked(checked)
									IsStatusUpdate = false
								})
							}
						}
					}

					go update()
					TUIFormMap[channel][parameter.ParameterKey.Index] = cb
				}
			} else {
				dd :=
					tview.NewDropDown().SetLabel(parameter.Name)

				dd.SetOptions(parameter.Options, func(text string, index int) {
					if IsStatusUpdate || dd.IsOpen() {
						return
					}
					// A list may start below 0; Min is where.
					_ = adi.SendCommand(channel, parameter.Index, index+parameter.Min)
				})
				update := func() {
					parameter := parameter
					msgCh := adi.StatusBroker.Subscribe()
					for status := range msgCh {
						val, ok := status[channel][parameter.Index]
						if ok {
							app.QueueUpdate(func() {
								IsStatusUpdate = true
								dd.SetCurrentOption(val - parameter.Min)
								IsStatusUpdate = false
							})
						}
					}
				}

				go update()
				TUIFormMap[channel][parameter.ParameterKey.Index] = dd
			}

		}
		actGauge = gauge
	}
}

// typedValue reads a wire value a person typed.
func typedValue(text string, p adi.Parameter) (int, error) {
	val, err := strconv.Atoi(strings.TrimSpace(text))
	if err != nil {
		return 0, fmt.Errorf("%s: %q is not a whole number", p.Name, text)
	}
	if val < p.Min || val > p.Max {
		return 0, fmt.Errorf("%s goes from %d to %d", p.Name, p.Min, p.Max)
	}
	return val, nil
}

func GetFormItemsFromMap(channel int, key int, keys ...int) (items []tview.FormItem) {
	for _, key := range append(keys, key) {
		item, ok := TUIFormMap[channel][key]
		if !ok {
			continue
		}
		items = append(items, item)
	}
	return
}

func AddFormItems(form *tview.Form, items []tview.FormItem) {
	for _, item := range items {
		form.AddFormItem(item)
	}
}

func AddFormItemsFromMap(form *tview.Form, channel int, key int, keys ...int) {
	AddFormItems(form, GetFormItemsFromMap(channel, key, keys...))
}

var TUIFormMap = map[int]map[int]tview.FormItem{}

func prepFormItemsMap() {
	for i := 0; i <= 12; i++ {
		TUIFormMap[i] = make(map[int]tview.FormItem)
	}
}
