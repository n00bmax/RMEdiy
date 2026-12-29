/* "Why is there no sound?": each thing that can stop it is named, nothing is
 * written, and nothing is said about what no device reports. */
import { makeSandbox } from "./lib/sandbox.mjs";

const failures = [];
const { app, sandbox } = makeSandbox(["state", "pathSteps", "pathCause", "pathFeeding", "pathFedBy", "overviewMonitor", "setCables"]);
let writes = 0;
sandbox.fetch = async (path, o = {}) => { if (o.method && o.method !== "GET") writes += 1; return { ok: true, status: 200, text: async () => "{}" }; };
await new Promise((r) => setTimeout(r, 80));

const channel = (type, bus, index, name) => ({ key: `${bus}/${index}`, bus, type, index, name, level: -10, mute: false });
let src, other, out, mainB;
function desk(controls = {}, change = () => {}) {
  src = channel("playback", "pb", 0, "Music");
  other = channel("input", "in", 0, "Mic");
  out = channel("output", "out", 0, "Main");
  mainB = channel("output", "out", 2, "Near");
  app.state.status = { totalmix: { online: true } };
  app.state.channels = [other, src, out, mainB];
  app.state.channelsByKey = new Map(app.state.channels.map((c) => [c.key, c]));
  app.state.sends = [{ bus: "pb", source: 0, destination: 0, level: -5 }, { bus: "in", source: 0, destination: 0, level: -5 }];
  app.state.meters = { "pb/0": -20, "in/0": -99, "out/0": -30 };
  change();
  app.state.controls = Object.entries({ "/controlroom/mainout": 0, "/controlroom/mainoutb": 2, ...controls }).map(([address, value]) => ({ address, value }));
  return app.pathSteps(src, out);
}
function expect(what, steps, pattern) {
  const cause = app.pathCause(steps);
  if (pattern ? !pattern.test(cause?.cause || "") : cause) failures.push(`${what}: said ${JSON.stringify(cause?.cause)}`);
}
expect("all is well", desk(), null);
expect("TotalMix is gone", desk({}, () => { app.state.status.totalmix.online = false; }), /TotalMix does not answer/);
expect("nothing plays", desk({}, () => { app.state.meters["pb/0"] = -99; }), /Nothing is playing on Music/);
expect("source muted", desk({}, () => { src.mute = true; }), /Music is muted/);
expect("send closed", desk({}, () => { app.state.sends[0].level = -300; }), /send from Music into Main is all the way down/);
expect("no send", desk({}, () => { app.state.sends = []; }), /send from Music into Main is all the way down/);
expect("send faint", desk({}, () => { app.state.sends[0].level = -58; }), /very low/);
expect("a stop comes before something faint", desk({}, () => { app.state.sends[0].level = -58; out.mute = true; }), /Main is muted/);
expect("another source soloed", desk({ "/mix/in/0/0/solo": 1 }), /Mic is soloed/);
expect("both soloed", desk({ "/mix/in/0/0/solo": 1, "/mix/pb/0/0/solo": 1 }), null);
expect("soloed in another submix", desk({ "/mix/in/0/2/solo": 1 }), null);
expect("output down", desk({}, () => { out.level = -65; }), /level of Main is all the way down/);
// The group has to be read for this send, whatever submix is in view.
app.state.submix = 2;
expect("mute group", desk({ "/mix/pb/0/0/groupflags": 1 << 2, "/mutegroup/2": 1 }), /Mute group 2 mutes Music/);
expect("mute group of another submix", desk({ "/mix/pb/0/2/groupflags": 1 << 2, "/mutegroup/2": 1 }), null);
app.state.submix = null;
expect("mute group that is off", desk({ "/output/0/groupflags": 1 << 1, "/mutegroup/1": 0 }), null);
expect("speaker B", desk({ "/controlroom/speakerb": 1 }), /goes to Main B/);
expect("external in", desk({ "/controlroom/externalin": 1 }), /replaces the mix/);
expect("dim", desk({ "/controlroom/dim": 1, "/controlroom/dimreduction": -20 }), /Dim is on/);
expect("silent for no reported reason", desk({}, () => { app.state.meters["out/0"] = -99; }), /nothing reported here explains it/);

const both = desk({}, () => { app.state.meters["in/0"] = -30; });
if (!both.some((s) => s.says.includes("other sources"))) failures.push("a level made by two sources is said to be this one's");
if (app.pathFeeding(out)[0].key !== "in/0" && app.pathFeeding(out)[0].key !== "pb/0") failures.push("no source is found for an output");
desk();
if (app.pathFeeding(out)[0].key !== "pb/0") failures.push("the loudest source does not come first");
if (app.pathFedBy(src).map((c) => c.index).join() !== "0") failures.push("a closed send counts as feeding an output");

app.overviewMonitor.model.feeds["adi:3"] = "ch:out/0";
const adi = desk().find((s) => s.noted);
if (!adi || !/noted by you/.test(adi.noted) || adi.says !== "not answering") failures.push(`an ADI-2 that does not answer: ${JSON.stringify(adi)}`);
if (writes) failures.push(`${writes} writes were sent`);

if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
console.log("signal path check passed");
process.exit(0);
