package madi

import (
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/converters"
)

// madiDump builds a status reply: index and value pairs, or index and two
// values for the OctaMic XTC. The 12Mic family has netMicDump.
func madiDump(model, device int, set map[int]int, last int) []byte {
	msg := []byte{0x00, 0x20, 0x0D, byte(model), byte(device), rmeValueResponse}
	for i := 0; i <= last; i++ {
		msg = append(msg, byte(i), byte(set[i]&0x7F))
		if model == converters.ModelOctaMic {
			msg = append(msg, byte(set[i]>>7&0x7F))
		}
	}
	return append(msg, 0xF7)
}

func reportOf(t *testing.T, msg []byte) (MADIDevice, map[string]string) {
	t.Helper()
	d, ok := parseMADIReply(msg)
	if !ok || d.Report == nil {
		t.Fatalf("no report from % X", msg)
	}
	facts := map[string]string{}
	for _, f := range d.Report.Facts {
		facts[f.Name] = f.Value
	}
	for _, f := range d.Report.Routing {
		facts["route "+f.Name] = f.Value
	}
	return d, facts
}

func expectFacts(t *testing.T, got, want map[string]string) {
	t.Helper()
	for name, value := range want {
		if got[name] != value {
			t.Errorf("%s: got %q, want %q", name, got[name], value)
		}
	}
}

func TestMicstasyReport(t *testing.T) {
	d, f := reportOf(t, madiDump(converters.ModelMicstasy, 0x12, map[int]int{
		0: 0, 1: 0b0000001, // -9 dB plus the half step
		2:  0b1010001,          // 48V, M/S, front
		3:  85,                 // +76 dB
		5:  0b0101110,          // phase, lo cut, AutoSet, Hi Z, rear
		24: 0b0100000 | 0b1010, // +19 dBu, option clock, double speed
		25: 0b0010000,          // AutoSet limit -6
		26: 0b0011101,          // WCK lock only, AES and option locked, AES synced
	}, 26))
	expectFacts(t, f, map[string]string{"clock": "Option card, Double Speed", "analog out": "+19 dBu",
		"AutoSet limit": "-6 dB", "word clock": "locked, NOT synced", "AES": "locked and synced", "option card": "locked, NOT synced"})
	if got := strings.Join(d.Report.Table.Rows[0], ","); got != "1,-8.5 dB,on,front,off,off,normal,on,off" {
		t.Errorf("mic 1: %s", got)
	}
	if got := strings.Join(d.Report.Table.Rows[1], ","); got != "2,+76.0 dB,off,rear,on,on,inverted,,on" {
		t.Errorf("mic 2: %s", got)
	}
	if d.PanelID != 0 { // set by the scan, not the parser
		t.Errorf("panel id %d", d.PanelID)
	}
	if first, last, ok := MADIChannelBlock(converters.ModelMicstasy, 0x12); !ok || first != 17 || last != 24 {
		t.Errorf("block %d-%d %v", first, last, ok)
	}
}

func TestDMC842Report(t *testing.T) {
	d, f := reportOf(t, madiDump(converters.ModelDMC842, 0, map[int]int{
		0: 63, 1: 0b0001110, // SRC, M/S, stereo
		3:  0b0000001, // mic 2 DPP
		16: 0b1011000, // +24 dBu, word clock, single speed
		18: 0b0100111, // mic 1 synced, mic 2 locked only, mic 2 mode 2
		22: 0b0110000, 23: 0b0000101,
	}, 23))
	expectFacts(t, f, map[string]string{"clock": "Word clock, Single Speed", "analog out": "+24 dBu, from the mics",
		"word clock": "locked and synced", "word clock out": "always single speed", "gain sets": "the DMC", "AES": "no lock"})
	if got := strings.Join(d.Report.Table.Rows[0], ","); got != "1,+63 dB,Mode 1,synced,on,off,on,on" {
		t.Errorf("mic 1: %s", got)
	}
	if got := strings.Join(d.Report.Table.Rows[1], ","); got != "2,+0 dB,Mode 2,NOT synced,off,on,,off" {
		t.Errorf("mic 2: %s", got)
	}
}

func TestADI642Report(t *testing.T) {
	set := map[int]int{}
	for i := 0; i < 64; i++ {
		set[i] = i
	}
	for i := 0; i < 8; i++ {
		set[i], set[64+i] = 0x40+i, 0x48
	}
	set[72] = 9
	set[80] = 0b1001011 // optical, 64ch, clock MADI
	set[81] = 0b0011000 // double speed, 115200
	set[85] = 0b1010011 // override, MADI lock, AES 1 and 2
	set[86] = 0b0110001 // 64ch, MADI sync, AES 1
	_, f := reportOf(t, madiDump(converters.ModelADI642, 0, set, 87))
	expectFacts(t, f, map[string]string{"MADI input": "BNC, by redundancy", "MADI": "locked and synced",
		"MADI in": "64ch, 48k frame", "clock": "MADI, Double Speed", "serial port": "115200 baud",
		"route MADI out 1-8": "AES in 1-8", "route MADI out 9-64": "MADI in 9-64", "route AES out 1-8": "muted",
		"route phones": "MADI in 10-11"})
}

func TestADI648Report(t *testing.T) {
	msg := []byte{0x00, 0x20, 0x0D, converters.ModelADI648, 0, rmeValueResponse}
	for _, p := range [][2]byte{{0, 1}, {1, 0}, {2, 1}, {3, 3}, {4, 0}, {5, 1}, {6, 1}, {0x10, 0x12}, {0x11, 0}, {0x12, 0}, {0x13, 0x20},
		{0x14, 0}, {0x15, 0}, {0x16, 0}, {0x20, 4}, {0x30, 1}, {0x40, 8}, {0x41, 9}, {0x42, 16}, {0x43, 16}} {
		msg = append(msg, p[0], p[1])
	}
	d, f := reportOf(t, append(msg, 0xF7))
	expectFacts(t, f, map[string]string{"MADI input": "Optical", "MADI": "locked, NOT synced", "clock": "MADI",
		"route matrix out 1-2": "matrix in 9-10", "route matrix out 3-4": "no input"})
	for _, l := range d.Report.Lamps {
		want := map[string]string{"ADAT lock": "11000001", "ADAT sync": "10000001", "MADI audio": "11000000"}[l.Name]
		got := ""
		for _, on := range l.On {
			got += converters.Either(on, "1", "0")
		}
		if want != "" && got != want {
			t.Errorf("%s: %s, want %s", l.Name, got, want)
		}
	}
}

func TestMSeriesReportAndLevels(t *testing.T) {
	msg := madiDump(converters.ModelMSeries, 0, map[int]int{
		0: 0b1010100, 1: 0b0110001, 2: 0b0110000,
		3: 0b0110110, // MADI locked and synced, 64ch, M-32 AD
		7: 5, 8: 0b1011100, 39: 0b1100011, 40: 41,
	}, 40)
	d, f := reportOf(t, msg)
	if d.Model != "M-32 AD" {
		t.Errorf("model %q", d.Model)
	}
	expectFacts(t, f, map[string]string{"MADI input": "Optical", "MADI channels from": "17", "clock": "MADI, Double Speed",
		"analog level": "+19 dBu", "limiter": "on", "fan": "normal, speed 3 of 5", "temperature": "41 °C"})
	if _, ok := d.Parameters[7]; ok {
		t.Error("a level is stored as a setting, so every dump would look like a change")
	}
	_, _, l, ok := parseMADILevels(msg)
	if !ok || len(l.AD) != 32 || len(l.DA) != 0 {
		t.Fatalf("levels: %v %d in, %d out", ok, len(l.AD), len(l.DA))
	}
	if !l.OverAD[0] || l.AD[1] != -3 || l.GainReduction[1] != 6 || l.AD[2] != madiLevelSilent {
		t.Errorf("levels %v, reduction %v", l.AD[:3], l.GainReduction[:3])
	}
	da := madiDump(converters.ModelMSeries, 0, map[int]int{3: 1, 7: 2, 8: 6}, 40)
	if d, _ := reportOf(t, da); d.Model != "M-16 DA" {
		t.Errorf("model %q", d.Model)
	}
	if _, _, l, _ := parseMADILevels(da); len(l.DA) != 16 || l.DA[0] != -36 || !l.OverDA[1] {
		t.Errorf("M-16 DA levels %v", l.DA)
	}
}

func TestOctaMicReportAndLevels(t *testing.T) {
	two := func(low, high int) int { return low | high<<7 }
	set := map[int]int{
		0:  two(0b1000001, 0b0100101), // 10 dB, inverted, muted, 48V, group 2
		4:  two(56, 0b0001000),        // 65 dB, instrument
		8:  two(5, 65),                // +0.5 dB
		9:  two(50, 1),
		10: two(0, 0b0010011), // source 128, muted, high
		14: two(0, 3), 21: two(0b0100111, 5), 22: two(0b0000110, 2),
		25: two(0b0100001, 0b0100000),
		26: two(126, 95), 27: two(23, 1),
	}
	msg := madiDump(converters.ModelOctaMic, 0, set, 31)
	d, f := reportOf(t, msg)
	expectFacts(t, f, map[string]string{"clock": "MADI, 96 kHz", "word clock termination": "on", "MADI": "locked and synced",
		"word clock": "locked, NOT synced", "delay comp": "Auto-ID, ID 3", "MADI format": "64ch, 96k frame",
		"phones 1":       "0.5 dB, from MADI 61, high level, balance L 0.50, muted",
		"route ADAT out": "Mic 1-8", "route ADAT 2 out": "Mic 1-8, second half"})
	if got := strings.Join(d.Report.Table.Rows[0], ","); got != "1,10 dB,on,pad off,inverted,on,off,2" {
		t.Errorf("mic 1: %s", got)
	}
	if got := strings.Join(d.Report.Table.Rows[4], ","); got != "5,65 dB,off,inst on,normal,off,off,-" {
		t.Errorf("mic 5: %s", got)
	}
	_, _, l, ok := parseMADILevels(msg)
	if !ok || len(l.AD) != 8 || len(l.DA) != 4 || !l.OverAD[0] || l.AD[1] != -6 || l.AD[2] != -42 || l.AD[3] != -64 {
		t.Errorf("levels %v %v", l.AD, l.DA)
	}

	// A level reply holds only 26 to 31 and must not replace the settings.
	short := []byte{0x00, 0x20, 0x0D, converters.ModelOctaMic, 0, rmeValueResponse}
	for i := 26; i <= 31; i++ {
		short = append(short, byte(i), 1, 2)
	}
	short = append(short, 0xF7)
	_, _, params, _ := parseMADIStatusReply(short)
	if d.setParameters(params) || d.Report == nil {
		t.Error("a level reply replaced the settings")
	}
	if _, _, l, ok := parseMADILevels(short); !ok || l.AD[0] != -64 {
		t.Errorf("no levels from a level reply: %v", l.AD)
	}
}

func TestMicstasyLevels(t *testing.T) {
	msg := []byte{0xF0, 0x00, 0x20, 0x0D, converters.ModelMicstasy, 0, rmeLevelResponse, 0, 1, 7, 12, 13, 0, 0, 0, 0xF7}
	_, _, l, ok := parseMADILevels(msg)
	if !ok || len(l.DA) != 0 {
		t.Fatal("no levels")
	}
	for i, want := range []float64{madiLevelSilent, -70, -24, -1, 0} {
		if l.AD[i] != want {
			t.Errorf("channel %d: %v, want %v", i+1, l.AD[i], want)
		}
	}
	if !l.OverAD[4] || l.OverAD[3] {
		t.Error("over is step 13 only")
	}
}

func TestM32ProReport(t *testing.T) {
	p := map[int]int{0: 0b1010000, 1: 0b0110001, 2: 0b1000100, 3: 0b0110010, 4: 0b1000000, 40: 41, 48: 0b1000010}
	msg := madiDump(converters.ModelMSeries, 0, p, 41)
	msg = append(msg[:len(msg)-1], 48, byte(p[48]), 0xF7)
	d, f := reportOf(t, msg)
	if d.Model != "M-32 AD Pro" || len(d.Report.Panel) != 0 {
		t.Errorf("model %q with %d lamps", d.Model, len(d.Report.Panel))
	}
	expectFacts(t, f, map[string]string{"MADI input": "Optical", "MADI format": "64ch, 48k frame", "clock": "MADI, Double Speed",
		"analog level": "+24 dBu", "peak hold": "auto reset", "preset": "3, changed since", "temperature": "41 °C"})
	for _, name := range []string{"limiter", "MIDI remote", "MADI channels from"} {
		if _, shown := f[name]; shown {
			t.Errorf("%q is shown, and the Pro does not report it", name)
		}
	}
}

// netMicDump is a settings dump of the 12Mic family: low and high byte for each index.
func netMicDump(model int, p map[int][2]int) []byte {
	msg := []byte{0xF0, 0x00, 0x20, 0x0D, byte(model), 0, 0x30}
	for _, i := range []int{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 21, 23, 24, 25, 26, 48} {
		msg = append(msg, byte(i), byte(p[i][0]), byte(p[i][1]))
	}
	return append(msg, 0xF7)
}

func TestThe12MicFamilyReports(t *testing.T) {
	settings := map[int][2]int{
		1:  {0x41, 0b0101110},  // the manual's 65 dB, with AutoSet, 48 V, phase and group 2
		12: {1, 0}, 13: {2, 0}, // channel 1 on TRS, channel 2 high Z
		14: {127, 1}, 15: {0, 0b0010011}, // 0 dB, and -63.5 dB, muted, linked, +19 dBu
		17: {127, 0b0010001},   // 0 dB at +19 dBu
		21: {3, 1}, 26: {2, 3}, // set to optical at 48 kHz, running on coaxial at 96
		23: {0b0001010, 0b0000010}, // coaxial locked and synced, AVB 1 only locked
		25: {0b0100000, 0b0100000}, 48: {0b1000100, 0},
	}
	d, f := reportOf(t, netMicDump(converters.Model12Mic, settings))
	expectFacts(t, f, map[string]string{"clock": "MADI coaxial, 96 kHz", "clock setting": "MADI optical, 48 kHz",
		"phones": "0.0 dB / -63.5 dB, muted", "phones mode": "linked", "preset": "5, changed since"})
	if got := strings.Join(d.Report.Table.Rows[1], "|"); got != "2|65 dB|on|XLR|on|inverted|on|2" {
		t.Errorf("mic 2 reads %q", got)
	}
	if len(d.Report.Table.Rows) != 12 || d.Report.Table.Rows[0][3] != "TRS" || d.Report.Table.Rows[4][4] != "" {
		t.Errorf("%d mics, %v", len(d.Report.Table.Rows), d.Report.Table.Rows[0])
	}
	for _, l := range d.Report.Lamps {
		if l.On[0] != (l.Name == "AVB lock") || l.On[1] {
			t.Errorf("%s: %v", l.Name, l.On)
		}
	}
	if f["AVB CRF"] == "" || f["AVB CRF, secondary"] == f["AVB CRF"] {
		t.Errorf("clock streams: %q and %q", f["AVB CRF"], f["AVB CRF, secondary"])
	}
	if tool, f := reportOf(t, netMicDump(converters.ModelAVBTool, settings)); len(tool.Report.Table.Rows) != 4 || f["analog out level"] != "+19 dBu" {
		t.Errorf("AVB Tool: %d mics, %v", len(tool.Report.Table.Rows), f["analog out level"])
	}
	if _, f := reportOf(t, netMicDump(converters.Model12MicD, settings)); f["network clock"] == "" || f["AVB CRF"] != "" {
		t.Error("the 12Mic-D has a Dante clock and no AVB")
	}
}

func TestThe12MicFamilyLevels(t *testing.T) {
	msg := []byte{0xF0, 0x00, 0x20, 0x0D, converters.Model12Mic, 0, 0x31}
	for i := 0; i < 16; i++ {
		msg = append(msg, 0)
	}
	msg[7], msg[8], msg[9], msg[7+12], msg[7+14] = 126, 125, 22, 125, 95
	_, _, l, ok := parseMADILevels(append(msg, 0xF7))
	if !ok || len(l.AD) != 12 || len(l.DA) != 2 {
		t.Fatalf("%v, %d in, %d out", ok, len(l.AD), len(l.DA))
	}
	if !l.OverAD[0] || l.AD[1] != 0 || l.AD[2] != -43 || l.AD[3] != madiLevelSilent || l.DA[0] != -6 {
		t.Errorf("in %v, out %v", l.AD[:4], l.DA)
	}
}
