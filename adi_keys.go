package main

// The actions a remapped key can carry, in the order of RME's Remap Keys
// sheet (static/MIDITable_ADI-2_261030.ods). The wire value is the position.

var keyActionsDAC = []string{
	"Default", "Setup 1", "Setup 2", "Setup 3", "Setup 4",
	"Setup 5", "Setup 6", "Setup 7", "Setup 8", "Setup 9",
	"Mono", "Mono to L", "Mute", "Loudness", "EQ enable",
	"B/T enable", "EQ+B/T+Ld", "Toggle Ph/Line", "Polarity", "AutoDark",
	"Dim", "Toggle View", "Crossfeed 1", "Crossfeed 2", "Crossfeed 3",
	"Crossfeed 4", "Crossfeed 5", "DA SD Sharp", "DA SD Slow", "DA Sharp",
	"DA Slow", "DA NOS", "DA SD LD (Brickwall)", "EQ Preset 1", "EQ Preset 2",
	"EQ Preset 3", "EQ Preset 4", "EQ Preset 5", "EQ Preset 6", "EQ Preset 7",
	"EQ Preset 8", "EQ Preset 9",
}

var keyActionsSE = []string{
	"Default", "Setup 1", "Setup 2", "Setup 3", "Setup 4",
	"Setup 5", "Setup 6", "Setup 7", "Setup 8", "Setup 9",
	"Mono 1/2", "Mono 3/4", "Mono 1/2 to L", "Mono 3/4 to L", "Mute 1/2",
	"Mute 3/4", "Mute all", "Loudness 1/2", "Loudness 3/4", "EQ In 1/2",
	"EQ Out 1/2", "EQ Out 3/4", "B/T Out 1/2", "B/T Out 3/4", "EQ+B/T+Ld 1/2",
	"EQ+B/T+Ld 3/4", "Toggle Ph/Line", "EQ+B/T+Ld 1-4", "Polarity", "Crossfeed 1",
	"Crossfeed 2", "Crossfeed 3", "Crossfeed 4", "Crossfeed 5", "DA SD Sharp",
	"DA SD Slow", "DA Sharp", "DA Slow", "DA SD LD", "Brickwall",
	"DA NOS", "Toggle View", "DIM", "Mono all", "Mono all to L",
	"Loudness all", "EQ Out all", "BT all", "Source AES", "Source SPDIF c",
	"Source Optical", "Source Analog", "Source USB 1/2", "AutoDark", "EQ Preset 1",
	"EQ Preset 2", "EQ Preset 3", "EQ Preset 4", "EQ Preset 5", "EQ Preset 6",
	"EQ Preset 7", "EQ Preset 8", "EQ Preset 9", "RIAA Mode +", "RIAA Mode -",
	"RIAA Mono Bass",
}

var keyActionsPro = []string{
	"Default", "Setup 1", "Setup 2", "Setup 3", "Setup 4",
	"Setup 5", "Setup 6", "Setup 7", "Setup 8", "Setup 9",
	"Mono 1/2", "Mono 3/4", "Mono 1/2 to L", "Mono 3/4 to L", "Mute 1/2",
	"Mute 3/4", "Mute all", "Loudness 1/2", "Loudness 3/4", "EQ In 1/2",
	"EQ Out 1/2", "EQ Out 3/4", "B/T Out 1/2", "B/T Out 3/4", "EQ+B/T+Ld 1/2",
	"EQ+B/T+Ld 3/4", "Toggle Ph/Line", "EQ+B/T+Ld 1-4", "Polarity", "Crossfeed 1",
	"Crossfeed 2", "Crossfeed 3", "Crossfeed 4", "Crossfeed 5", "DA SD Sharp",
	"DA SD Slow", "DA Sharp", "DA Slow", "DA NOS", "DA SD LD",
	"Toggle View", "DIM", "Mono all", "Mono all to L", "Loudness all",
	"EQ Out all", "BT all", "Source AES", "Source SPDIF c", "Source Optical",
	"Source Analog", "Source USB 1/2", "AutoDark", "EQ Preset 1", "EQ Preset 2",
	"EQ Preset 3", "EQ Preset 4", "EQ Preset 5", "EQ Preset 6", "EQ Preset 7",
	"EQ Preset 8", "EQ Preset 9",
}
