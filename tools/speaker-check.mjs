/* Speaker sets in the console: what a set is said to be doing, what a press
 * sends, and what the editor saves. The switching itself is tested in Go. */
import { makeSandbox } from "./lib/sandbox.mjs";

const failures = [];
const fail = (m) => failures.push(m);
const { app, sandbox } = makeSandbox(["setSpeakerColour", "meterOpts", "state", "handleFrame", "setSpeakers", "speakerState", "speakerSet", "chooseSpeakers", "speakerSwitching", "sendSpeakerLevel",
  "pressSpeakers", "speakerPanelMarkup", "balanceTrims", "selectSubmix", "sendsChanged", "speakersForLayout", "speakerDraftResult", "speakerEditorMarkup", "chooseSpeakerTarget", "speakerPatch", "speakerTrims", "speakerGroups", "trimsMarkup", "surroundState", "meterOpts", "reportMarkup", "noteSession"]);
const sent = [];
let reply = { ok: true };
sandbox.fetch = async (path, o = {}) => {
  if (o.method && o.method !== "GET") sent.push({ path, headers: o.headers, body: JSON.parse(o.body) });
  return { ok: true, status: 200, text: async () => JSON.stringify(path.includes("/speakers/act") ? reply : {}) };
};
const settle = () => new Promise((r) => setTimeout(r, 80));
await settle();
const out = (index, level, mute) => ({ key: `out/${index}`, type: "output", index, name: index === 6 ? "Main <B>" : `Out ${index}`, level, mute });
const desk = (...list) => { app.state.channels = list; app.state.channelsByKey = new Map(list.map((c) => [c.key, c])); };
app.state.canWrite = true;
app.state.controls = [];
app.state.status = { totalmix: { online: true } };
desk(out(0, -20, false), out(3, -26, false), out(6, -30, true));
const view = { sets: [
  { id: "a", name: "Studio", layout: "5.1", ref: -10, speakers: [{ target: "ch:out/3", role: "LFE", trim: 0 }, { target: "ch:out/0", role: "L", trim: -2 }] },
  { id: "b", name: "Near", speakers: [{ target: "ch:out/6", trim: 0 }] }], match: true, dim_db: 20, selected: "a", dim: null };
app.handleFrame({ type: "speakers", data: view });
const now = (id = "a") => app.speakerState(app.speakerSet(id));

if (now().level !== -18 || !now().playing || now().sub !== true) fail(`read from the wrong output: ${JSON.stringify(now())}`);
if (!now("b").muted) fail("a muted set is not said to be muted");
desk(out(0, -20, false), out(3, -26, true), out(6, -30, false));
if (now().playing || !now().says.includes("Near")) fail("another set that is open too is not said");
if (now().sub !== false) fail("a muted subwoofer reads as on");
desk(out(0, -20, true), out(3, -26, true), out(6, -30, true));
if (!now().muted) fail("muted in TotalMix, but the set is not shown as muted");
app.state.status.totalmix.online = false;
if (now().playing || now().muted || now().level !== undefined) fail("a set of a device that does not answer has readings");
app.state.status.totalmix.online = true;

// A dim is over once a level is not where it was left.
desk(out(0, -40, false), out(3, -46, false), out(6, -30, true));
app.setSpeakers({ ...view, dim: { set: "a", after: { "ch:out/0": -40, "ch:out/3": -46 } } });
if (!now().dimmed) fail("a dimmed set is not shown as dimmed");
desk(out(0, -25, false), out(3, -46, false), out(6, -30, true));
if (now().dimmed) fail("still dimmed after the level was moved");

{ // Levels that differ from the trims, and the group that ties them.
  desk(out(0, -20, false), out(3, -35, false), out(6, -30, true));
  app.setSpeakers(view);
  const set = () => app.speakerSet("a"), trims = () => app.speakerTrims(set());
  if (trims()?.apart.length !== 1 || Math.abs(trims().apart[0].by - 17) > 0.01 || trims().tied.length) fail(`trims: ${JSON.stringify(trims()?.apart.map((m) => m.by))}`);
  const flags = [{ address: "/output/0/groupflags", value: 4096 }, { address: "/output/3/groupflags", value: 4096 }];
  app.state.controls = [...flags, { address: "/fadergroup/1", value: 0 }];
  if (trims().tied.length || app.speakerGroups(set()).size) fail("a group that is off is said to tie the outputs");
  app.state.controls = [...flags, { address: "/fadergroup/1", value: 1 }];
  const window_ = app.trimsMarkup(set());
  if (trims().tied.join() !== "1" || !/data-trims="restore"[^>]* disabled/.test(window_) || !window_.includes('data-trims="group"')) fail("the trims could be restored against a group");
  desk(out(0, -20, false), out(3, -18, false), out(6, -30, true));
  if (trims().apart.length || app.trimsMarkup(set()).includes("data-trims")) fail("levels that match the trims are said to differ");
  if (!app.speakerGroups(set()).has(1)) fail("a group that is on is not shown");
  // The server's plan is what the window shows, and at the top all stay below it.
  if (!app.trimsMarkup(set(), new Map([["ch:out/0", -24], ["ch:out/3", -22]])).includes("-24.0")) fail("the window does not show the server's plan");
  desk(out(0, 5, false), out(3, 0, false), out(6, -30, true));
  if (trims().rows.some((o) => o.to > 6)) fail(`a trim goes past the top: ${trims().rows.map((o) => o.to)}`);
  // What no trim can hold is named and not cut to fit.
  desk(out(0, -5, false), out(3, -60, false), out(6, -30, true));
  const kept = app.balanceTrims(trims());
  if (kept.trims.has("ch:out/3") || !kept.left[0]?.startsWith("Out 3") || !kept.trims.has("ch:out/0")) fail(`saving an impossible balance: ${JSON.stringify(kept.left)}`);
  desk(out(0, -5, false), out(3, -65, false), out(6, -30, true));
  if (!app.balanceTrims(trims()).left[0]?.includes("off")) fail("an output that is off gets a trim");
  // A speaker at its lowest level is off: the level is read from another one.
  desk(out(0, -65, false), out(3, -18, false), out(6, -30, true));
  if (now().level !== -18) fail(`the level is read from an output that is off: ${now().level}`);
  app.state.controls = [];
}
// The first press asks when it would be much louder, the second one confirms.
sent.length = 0;
reply = { ok: false, rise: 18 };
await app.chooseSpeakers("b", performance.now());
await app.chooseSpeakers("b", performance.now());
if (app.speakerSwitching("b") !== "ask") fail("the button does not say that a second press is wanted");
if (sent.length !== 2 || sent[0].body.confirm || !sent[1].body.confirm) fail(`confirming sent ${JSON.stringify(sent.map((s) => s.body))}`);
if (!sent[0].headers["X-RMEdiy-Step"]) fail("a switch is not one step of undo");
reply = { ok: true };
await app.chooseSpeakers("a", performance.now());
if (sent[2].body.confirm) fail("a press on another set counts as the second one");
if (app.speakerSwitching("a")) fail(`after the switch the button still says ${app.speakerSwitching("a")}`);
{ // While it runs a second press does nothing, and a refusal stays on the button.
  const answer = sandbox.fetch, before = sent.length;
  const running = app.chooseSpeakers("a");
  if (app.speakerSwitching("a") !== "busy") fail("a running switch is not shown");
  await app.chooseSpeakers("b");
  await running;
  if (sent.length !== before + 1) fail("a press during a switch was sent");
  sandbox.fetch = async () => ({ ok: false, status: 409, text: async () => '{"error":"not answering"}' });
  await app.chooseSpeakers("a");
  if (app.speakerSwitching("a") !== "failed") fail("a refused switch is not shown as failed");
  sandbox.fetch = answer;
}

// A drag is one step of undo, and a later one is another.
sent.length = 0;
app.sendSpeakerLevel(-20, 1000); await settle();
app.sendSpeakerLevel(-21, 1200); await settle();
app.sendSpeakerLevel(-22, 5000); await settle();
const steps = sent.map((s) => s.headers["X-RMEdiy-Step"]);
if (sent.length !== 3 || steps[0] !== steps[1] || steps[1] === steps[2]) fail(`drag steps: ${steps}`);
sent.length = 0;
app.pressSpeakers("mute"); await settle();
if (sent[0]?.body.mute !== true || sent[0]?.body.set !== "a") fail(`mute sent ${JSON.stringify(sent[0]?.body)}`);
sent.length = 0;
app.state.canWrite = false;
await app.chooseSpeakers("b"); app.sendSpeakerLevel(-5); await settle();
if (sent.length) fail("a viewer's press was sent");
app.state.canWrite = true;

// The editor.
const set = { name: "x", layout: "", speakers: [{ target: "ch:out/6", role: "", trim: -3 }, { target: "ch:out/3", role: "LFE", trim: 1 }] };
const rows = app.speakersForLayout(set, "5.1");
if (rows.length !== 6 || rows[0].target !== "ch:out/6" || rows[0].trim !== -3 || rows.find((r) => r.role === "LFE").target !== "ch:out/3") fail(`the layout lost what was chosen: ${JSON.stringify(rows)}`);
if (new Set(rows.filter((r) => r.target).map((r) => r.target)).size !== rows.filter((r) => r.target).length) fail("the layout uses an output twice");
const saved = app.speakerDraftResult({ sets: [{ id: "", name: " Hi-Fi ", layout: "5.1", speakers: rows.map((r, i) => (i ? { ...r, target: "" } : r)) }], match: false, dim_db: 12 });
if (saved.sets[0].name !== "Hi-Fi" || saved.sets[0].speakers.length !== 1 || saved.dim_db !== 12) fail(`saved ${JSON.stringify(saved)}`);
for (const bad of [{ name: "", speakers: [{ target: "adi:3" }] }, { name: "A", speakers: [{ target: "" }] }, { name: "A", speakers: [{ target: "adi:3" }, { target: "adi:3" }] }]) {
  let refused = false;
  try { app.speakerDraftResult({ sets: [bad], match: false, dim_db: 20 }); } catch { refused = true; }
  if (!refused) fail(`saved a set that cannot work: ${JSON.stringify(bad)}`);
}
{ // A stereo output also drives the other side, and that row says so.
  const set = { name: "S", layout: "stereo", speakers: [{ role: "L", target: "", trim: 0 }, { role: "R", target: "adi:3", trim: 0 }] };
  app.chooseSpeakerTarget(set, 0, "adi:6");
  if (set.speakers[1].target) fail("the right speaker kept an output although the left one's is stereo");
  const html = app.speakerEditorMarkup({ sets: [set], at: 0 });
  if (!html.includes("right side") || (html.match(/data-spk-target/g) || []).length !== 1) fail("the covered speaker still asks for an output");
  set.speakers[0].swap = true;
  if (!app.speakerEditorMarkup({ sets: [set], at: 0 }).includes("left side")) fail("a swapped pair does not say so");
  if (!app.speakerDraftResult({ sets: [set], match: false, dim_db: 20 }).sets[0].speakers[0].swap) fail("the swap is not saved");
  desk({ key: "out/4", type: "output", index: 4, name: "Rear" }, { key: "out/5", type: "output", index: 5, name: "Output 6" });
  app.state.controls = [{ address: "/output/4/stereo", value: 1 }];
  for (const [role, swap, L, R] of [["SL", false, 4, 5], ["SL", true, 5, 4], ["SR", false, 4, 5], ["SR", true, 5, 4]]) {
    const got = app.speakerPatch({ speakers: [{ role, target: "ch:out/4", swap }] });
    if (got.SL !== `out/${L}` || got.SR !== `out/${R}`) fail(`${role} swapped ${swap} goes to ${JSON.stringify(got)}`);
  }
  app.chooseSpeakerTarget(set, 0, "");
  if ((app.speakerEditorMarkup({ sets: [set], at: 0 }).match(/data-spk-target/g) || []).length !== 2) fail("the right speaker cannot be chosen again");
}
app.setSpeakers({ ...view, sets: [{ ...view.sets[0], name: "<i>" }] });
if (app.speakerPanelMarkup().includes("<i>")) fail("a set's name is not escaped");

// The mixer shows the mix of the speakers that were chosen, if it is set to.
{
  app.state.sends = [{ bus: "in", source: 0, destination: 0, level: 0 }, { bus: "in", source: 0, destination: 6, level: 0 }];
  app.state.submix = 0;
  app.setSpeakers({ ...view, selected: "a" });
  app.setSpeakers({ ...view, selected: "b" });
  if (app.state.submix !== 0) fail("the mixer followed without being asked to");
  app.meterOpts.mixerFollows = true;
  app.setSpeakers({ ...view, selected: "a" });
  app.setSpeakers({ ...view, selected: "b" });
  if (app.state.submix !== 6) fail("the mixer does not follow the chosen speakers");
  app.setSpeakers({ ...view, selected: "a", sets: [{ ...view.sets[0], name: "<i>" }] });
  // After loading, the set can be there before the routing is. A later pick stays.
  const sends = app.state.sends;
  app.state.sends = [];
  app.setSpeakers({ ...view, selected: "b" }); app.selectSubmix(6); app.setSpeakers({ ...view, selected: "a" });
  app.state.sends = sends;
  app.sendsChanged();
  if (app.state.submix !== 0) fail("the mixer does not follow once the routing is there");
  app.selectSubmix(6);
  app.sendsChanged(); app.setSpeakers({ ...view, selected: "a", sets: [{ ...view.sets[0], name: "<i>" }] });
  if (app.state.submix !== 6) fail("a mix picked by hand was taken away");
  app.meterOpts.mixerFollows = false;
}

// The report has what was reported and what was heard, and escapes names.
{
  desk(out(0, -20, false), out(3, -26, false));
  app.noteSession({ "out/0": -12.5, "out/3": -120 });
  const text = app.reportMarkup(new Date(2026, 0, 2, 3, 4));
  if (!text.includes("Speakers: &lt;i&gt;") || text.includes("<i>")) fail("the report does not escape a set's name");
  if (!text.includes("-12.5 dBFS") || !text.includes("Outputs with a signal")) fail("the report misses a level that was heard");
  if (/<td>Out 3<\/td><td>Output/.test(text)) fail("the report lists a silent output as heard");
  app.state.status.totalmix.online = false;
  if (!app.reportMarkup().includes("TotalMix is not answering")) fail("the report passes old figures off as present ones");
}

// A set keeps its own colour, and can go back to the theme's.
{
  app.setSpeakers(view);
  const set = view.sets[0];
  app.setSpeakerColour(set.id, "#ff7a1f");
  if (!app.speakerPanelMarkup().includes('style="--dial:#ff7a1f"')) fail("a speaker set does not take its colour");
  app.setSpeakerColour(set.id, "");
  if (app.speakerPanelMarkup().includes("--dial:") || set.id in app.meterOpts.speakerColours) fail("a speaker set keeps a colour that was taken away");
}

if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
console.log("speaker check passed");
process.exit(0);
