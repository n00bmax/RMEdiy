/* The recall window: what the ticks leave in the list, and what is sent. The
 * server decides again for itself, tested in Go. */
import { makeSandbox } from "./lib/sandbox.mjs";

const failures = [];
const fail = (m) => failures.push(m);
const { app, sandbox } = makeSandbox(["state", "scopeOf", "draggedAlong", "sceneChoiceMarkup", "loadSceneFile", "SCENE_KINDS"]);
app.state.canWrite = true;
app.state.channels = [{ key: "out/6", type: "output", index: 6, name: "Main" }, { key: "out/8", type: "output", index: 8, name: "Phones <1>" }];

const at = (output, kind, groups = 0) => ({ address: `/output/${output}/x`, now: 0, scene: 1, output, kind, groups });
const changes = [at(6, "level", 4096), at(6, "eq"), at(8, "level", 4096), at(8, "mute"), at(8, "mix")];
const skip = (kinds = [], outputs = []) => ({ kinds: new Set(kinds), outputs: new Set(outputs) });
const none = new Set();

if (app.scopeOf(changes, skip(), none).left.length !== 5) fail("with every tick set, something is left out");
if (app.scopeOf(changes, skip(["level"]), none).left.length !== 3) fail("leaving out levels leaves some in");
if (app.scopeOf(changes, skip([], [6]), none).left.some((c) => c.output === 6)) fail("an output without a tick is still recalled");
if (app.scopeOf(changes, skip(), new Set([8])).left.some((c) => c.output === 8)) fail("a protected output is still recalled");
if (app.scopeOf(changes, skip([], [6]), none).kinds.get("level") !== 1) fail("the count beside a kind includes outputs that are left out");

const groups = { 6: 4096, 8: 4096 };
const dragged = (s, locked) => app.draggedAlong(app.scopeOf(changes, s, locked).left, new Set([...s.outputs, ...locked]), groups);
if (dragged(skip(), new Set([6])).join() !== "6") fail("a protected output in the same fader group is not named");
if (dragged(skip(["level"]), new Set([6])).length) fail("a warning without any level being recalled");

const html = app.sceneChoiceMarkup(changes, skip(["mute"], [6]), new Set([8]));
if (html.includes("<1>")) fail("a channel's name is not escaped");
if (!/value="mute"(?! checked)/.test(html) || !/value="level" checked/.test(html)) fail("the ticks do not show the choice");
if (/data-scope="outputs" value="8"/.test(html)) fail("a protected output can be ticked");

const file = (o) => ({ text: async () => (typeof o === "string" ? o : JSON.stringify(o)) });
for (const bad of ["not json", {}, { kind: "adi" }]) {
  let refused = false;
  try { await app.loadSceneFile(file(bad)); } catch { refused = true; }
  if (!refused) fail(`a file that is not a scene was taken: ${JSON.stringify(bad)}`);
}
let asked = 0, sent = 0;
sandbox.askYes = async () => { asked += 1; return false; };
sandbox.fetch = async (path, o) => { if (o?.method === "POST") sent += 1; return { ok: true, status: 200, text: async () => "{}" }; };
app.state.status = { totalmix: { device: "Fireface UFX+", online: true } };
await app.loadSceneFile(file({ kind: "rmediy-scene", name: "A", device: "Fireface UCX II", values: {} }));
if (asked !== 1 || sent) fail("a scene of another interface is added without asking");

if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
console.log("scene check passed");
