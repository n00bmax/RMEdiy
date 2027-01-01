package oscmcp

import (
	"fmt"
	"strings"

	"github.com/n00bmax/RMEdiy/pkg/osc"
)

// TotalMix is what TotalMix FX 2.1 or later needs in Global OSC mode. Give it an OSC remote
// controller of its own in TotalMix's settings: two programs cannot listen on one port.
func TotalMix() Options {
	return Options{
		Hello: []osc.Message{{Address: "/sendall", Args: []interface{}{int32(1)}}},
		Hide:  func(address string) bool { return address == "/" || strings.HasPrefix(address, "/level/") },
		Ask:   askTotalMix,
		Instructions: `This is TotalMix FX, the mixer of an RME audio interface, playing through real speakers and headphones.
Addresses: /input/N/..., /playback/N/... and /output/N/... are channels, and /mix/in/S/D/... and /mix/pb/S/D/... the sends of input or playback S into output D, all counted from 0. /controlroom/... is the monitor section.
Find a channel by its name: each has a /name address. An output's level is /output/N/volume. A source's level is its send, /mix/.../fader. Levels are in dB: 0 is unity, 6 the most, -65 or lower is off.
Pan is /balpan, from -1 to 1. A stereo pair is addressed at its first channel only. Loading a snapshot sends nothing back, so use osc_refresh after it.
Some calls answer "needs confirmation". Tell the user what it says, and repeat the call with confirm=true only if they agree.`,
	}
}

// askTotalMix asks before what could hurt ears, speakers or a microphone, or replaces a mix.
func askTotalMix(address string, from, to interface{}) string {
	now, before := number(to), number(from)
	last := address[strings.LastIndex(address, "/")+1:]
	switch {
	case last == "volume" || last == "fader":
		if from == nil {
			before = -65
		}
		if now > 0 && now > before {
			return fmt.Sprintf("%s would be above 0 dB.", address)
		}
		if rise := now - max(before, -65); rise > 6 {
			return fmt.Sprintf("%s would be %.0f dB louder.", address, rise)
		}
	case (last == "faderlin" || last == "volumelin") && (from == nil || now > before):
		return address + " would be louder."
	case last == "reflevel" && now != before:
		return address + " can make this channel much louder."
	case strings.HasSuffix(last, "gain") && now > before:
		return address + " would raise a gain."
	case last == "48v" && now != 0:
		return address + " puts 48 V on that socket, which can damage some microphones."
	case strings.HasPrefix(address, "/snapshot/") || strings.HasPrefix(address, "/layout/") || last == "loadpreset":
		return address + " replaces settings that are in use."
	case address == "/controlroom/mainout":
		return "This changes which output is the main one."
	case address == "/undo" || address == "/redo":
		return address + " changes back whatever was done last."
	}
	return ""
}

func number(v interface{}) float64 {
	switch v := v.(type) {
	case float32:
		return float64(v)
	case int32:
		return float64(v)
	}
	return 0
}
