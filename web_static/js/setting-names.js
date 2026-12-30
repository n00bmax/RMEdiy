/* An OSC address and its value, as a person would name them. A switch for the
 * whole of something has no setting name: "Fader group 1", "on". */
const SETTING_LEAVES = {
  volume: "level", fader: "level", balpan: "pan", fxreturn: "FX return", fxsend: "FX send", enable: "",
  "48v": "48 V", mainout: "main out", cuechan: "cue", externalin: "external in", speakerb: "speaker B",
  mainoutb: "main out B", talkchannel: "talkback input", extinchannel: "external in input", extingain: "external in gain",
  dimreduction: "dim amount", recallvolume: "recall level", mainmono: "mono", linkab: "link A/B", mutefx: "mute FX",
  talkbacksel: "talkback to here", msproc: "M/S", reflevel: "reference level",
};
const SETTING_BLOCKS = { eq: "EQ", roomeq: "Room EQ", lowcut: "Low cut", dynamics: "Dynamics", autolevel: "Auto level" };
const SETTING_BUSES = { input: ["in", "Input"], playback: ["pb", "Playback"], output: ["out", "Output"], in: ["in", "Input"], pb: ["pb", "Playback"] };
const SETTING_DESK = { controlroom: "Control room", reverb: "Reverb", echo: "Echo", mutegroup: "Mute group", sologroup: "Solo group", fadergroup: "Fader group" };
// known, when given, remembers the names for a run through the whole mirror.
function settingChannel(bus, n, known) {
  const [short, word] = SETTING_BUSES[bus];
  const key = `${short}/${n}`;
  if (known?.has(key)) return known.get(key);
  const name = (state.channels || []).find((c) => c.key === key)?.name || `${word} ${Number(n) + 1}`;
  known?.set(key, name);
  return name;
}
function settingWord(leaf) {
  return SETTING_LEAVES[leaf] ?? leaf.replace(/^band(\d)(\w+)$/, "band $1 $2");
}
function settingName(address, known) {
  const [, area, a, b, c, d] = address.split("/");
  if (area === "mix") return { channel: `${settingChannel(a, b, known)} to ${settingChannel("output", c, known)}`, setting: settingWord(d) };
  if (SETTING_BUSES[area]) {
    return { channel: settingChannel(area, a, known), setting: c ? `${SETTING_BLOCKS[b] || b} ${settingWord(c)}`.trim() : settingWord(b) };
  }
  if (area === "snapshot") return { channel: `Snapshot ${b}${snapshotName(b) && ` ${snapshotName(b)}`}`, setting: "loaded" };
  if (/group$/.test(area)) return { channel: `${SETTING_DESK[area]} ${a}`, setting: "" };
  if (SETTING_DESK[area]) return { channel: SETTING_DESK[area], setting: settingWord(a) };
  return { channel: "Desk", setting: { globalmute: "global mute", globalsolo: "global solo" }[area] || area };
}
function settingValue(address, v) {
  const leaf = address.split("/").pop();
  if (/^(volume|fader|fxreturn|fxsend|dimreduction|recallvolume|extingain|gain|band\dgain|headroom|maxgain|compthres|expthres)$/.test(leaf)) return `${formatDB(v)} dB`;
  if (address.startsWith("/snapshot/")) return { 0: "no", 2: "active", 3: "changed since" }[v] ?? String(v);
  if (/^(mute|solo|enable|phase|48v|instrument|loopback|dim|mono|mainmono|talkback|talkbacksel|speakerb|externalin|linkab|mutefx|msproc|stereo|autoset|globalmute|globalsolo)$/.test(leaf) || /group\/\d$/.test(address)) return v > 0.5 ? "on" : "off";
  if (leaf === "balpan") return Math.abs(v) < 0.005 ? "C" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`;
  if (/^(mainout|mainoutb|cuechan|phones\d)$/.test(leaf)) return v < 0 ? "none" : settingChannel("output", v);
  if (/^(talkchannel|extinchannel)$/.test(leaf)) return v < 0 ? "none" : settingChannel("input", v);
  if (/^band\dfreq$/.test(leaf) || address.endsWith("/lowcut/freq")) return eqHz(Math.round(v));
  return String(Math.round(v * 100) / 100);
}
