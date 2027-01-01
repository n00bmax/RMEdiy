package oscmcp

import (
	"fmt"
	"strings"

	"github.com/n00bmax/RMEdiy/pkg/mcp"
	"github.com/n00bmax/RMEdiy/pkg/osc"
)

// TotalMixLink is what TotalMix FX 2.1 or later needs in Global OSC mode. Give it an OSC remote
// controller of its own in TotalMix's settings: two programs cannot listen on one port.
func TotalMixLink() osc.LinkOptions {
	return osc.LinkOptions{
		Hello: []osc.Message{{Address: "/sendall", Args: []interface{}{float32(1)}}},
		Hide:  func(address string) bool { return address == "/" || strings.HasPrefix(address, "/level/") },
	}
}

// TotalMix are the rules for TotalMix FX.
func TotalMix() Rules {
	return Rules{Check: CheckTotalMix,
		Instructions: `This is TotalMix FX, the mixer of an RME audio interface, playing through real speakers and headphones.
Addresses: /input/N/..., /playback/N/... and /output/N/... are channels, and /mix/in/S/D/... and /mix/pb/S/D/... the sends of input or playback S into output D, all counted from 0. /controlroom/... is the monitor section.
Find a channel by its name: each has a /name address. An output's level is /output/N/volume. A source's level is its send, /mix/.../fader. Levels are in dB: 0 is unity, 6 the most, -65 or lower is off.
Pan is /balpan, from -1 to 1. A stereo pair is addressed at its first channel only. Loading a snapshot sends nothing back, so use osc_refresh after it.
Some calls answer "needs confirmation". Tell the user what it says, and repeat the call with confirm=true only if they agree.`,
	}
}

// CheckTotalMix asks before what could hurt ears, speakers or a microphone, or replaces a mix.
func CheckTotalMix(address string, from, to interface{}) error {
	now, _ := osc.FirstFloat([]interface{}{to})
	before, known := osc.FirstFloat([]interface{}{from})
	last := address[strings.LastIndex(address, "/")+1:]
	ask := func(format string, a ...interface{}) error { return mcp.NeedsConfirm(fmt.Sprintf(format, a...)) }
	switch {
	case last == "volume" || last == "fader":
		if !known || before < -65 {
			before = -65
		}
		if now > before+6 || now > 0 && now > before {
			return ask("This raises %s from %v to %v dB.", address, before, now)
		}
	case last == "volumelin" || last == "faderlin":
		if !known || now > before {
			return ask("This makes %s louder.", address)
		}
	case last == "48v" && now > 0.5:
		return ask("This puts 48 V phantom power on a microphone input (%s). It can damage equipment that is not made for it.", address)
	case last == "reflevel" && (!known || now != before):
		return ask("Changing %s can make this channel much louder.", address)
	case last == "gain" && (!known || now > before),
		(strings.HasSuffix(last, "gain") || last == "recallvolume" || last == "dimreduction") && now > before+6:
		return ask("This raises %s from %v to %v dB.", address, before, now)
	case strings.HasPrefix(address, "/snapshot/"), strings.HasPrefix(address, "/layout/"), last == "loadpreset":
		return ask("%s replaces settings that are in use.", address)
	case (address == "/controlroom/mainout" || address == "/controlroom/mainoutb") && (!known || now != before):
		return ask("Volume, dim and mono will then act on another output.")
	case address == "/undo" || address == "/redo" || address == "/controlroom/recall":
		return ask("%s changes several settings at once.", address)
	}
	return nil
}
