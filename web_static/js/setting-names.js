/* An OSC address and its value, as a person would name them. */
const SETTING_LEAVES = {
  volume: "level", fader: "level", balpan: "pan", fxreturn: "FX return", fxsend: "FX send", enable: "on",
  "48v": "48 V", mainout: "main out", cuechan: "cue", externalin: "external in", speakerb: "speaker B",
};
const SETTING_BLOCKS = { eq: "EQ", roomeq: "Room EQ", lowcut: "Low cut", dynamics: "Dynamics", autolevel: "Auto level" };
const SETTING_BUSES = { input: ["in", "Input"], playback: ["pb", "Playback"], output: ["out", "Output"], in: ["in", "Input"], pb: ["pb", "Playback"] };
const SETTING_DESK = { controlroom: "Control room", reverb: "Reverb", echo: "Echo", mutegroup: "Mute group", sologroup: "Solo group", fadergroup: "Fader group" };
function settingChannel(bus, n) {
  const [short, word] = SETTING_BUSES[bus];
  return (state.channels || []).find((c) => c.key === `${short}/${n}`)?.name || `${word} ${Number(n) + 1}`;
}
function settingWord(leaf) {
  return SETTING_LEAVES[leaf] || leaf.replace(/^band(\d)(\w+)$/, "band $1 $2");
}
function settingName(address) {
  const [, area, a, b, c, d] = address.split("/");
  if (area === "mix") return { channel: `${settingChannel(a, b)} to ${settingChannel("output", c)}`, setting: settingWord(d) };
  if (SETTING_BUSES[area]) {
    return { channel: settingChannel(area, a), setting: c ? `${SETTING_BLOCKS[b] || b} ${settingWord(c)}` : settingWord(b) };
  }
  if (area === "snapshot") return { channel: `Snapshot ${b}`, setting: "loaded" };
  if (/group$/.test(area)) return { channel: `${SETTING_DESK[area]} ${a}`, setting: "on" };
  if (SETTING_DESK[area]) return { channel: SETTING_DESK[area], setting: settingWord(a) };
  return { channel: "Desk", setting: { globalmute: "global mute", globalsolo: "global solo" }[area] || area };
}
function settingValue(address, v) {
  const leaf = address.split("/").pop();
  if (/^(volume|fader|fxreturn|fxsend)$/.test(leaf)) return `${formatDB(v)} dB`;
  if (address.startsWith("/snapshot/")) return { 0: "no", 2: "active", 3: "changed since" }[v] ?? String(v);
  if (/^(mute|solo|enable|phase|48v|instrument|loopback|dim|mono|talkback|speakerb|globalmute|globalsolo)$/.test(leaf) || /group\/\d$/.test(address)) return v > 0.5 ? "on" : "off";
  if (leaf === "balpan") return Math.abs(v) < 0.005 ? "C" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`;
  if (/^(mainout|mainoutb|cuechan|phones\d)$/.test(leaf)) return v < 0 ? "none" : settingChannel("output", v);
  return String(Math.round(v * 100) / 100);
}
