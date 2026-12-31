/* The console's half of undo: what it sends with a write, what it says about a
 * step, and when it asks. The list itself is the server's, tested in Go. */
import { makeSandbox } from "./lib/sandbox.mjs";

const failures = [];
const fail = (m) => failures.push(m);
const { app, sandbox, $ } = makeSandbox([
  "state", "handleFrame", "queueWrite", "sendControl", "newStep", "request", "runUndo", "undoSteps", "undoText",
  "undoKey", "undoPage", "offerUndo", "putBackMarkup", "refreshUndo",
]);

const sent = [];
let server = { undo: [], redo: [] };
let replies = [];
sandbox.fetch = async (path, options = {}) => {
  sent.push({ path, method: options.method || "GET", headers: options.headers || {}, body: options.body ? JSON.parse(options.body) : null });
  const body = path === "/api/undo" ? (options.method === "POST" ? replies.shift() || { ok: true } : server) : {};
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
};
const writes = () => sent.filter((s) => s.method === "POST");
const undoPosts = () => writes().filter((s) => s.path === "/api/undo");

// --- a write says which browser it came from, and only a write that counts --
await app.queueWrite("a", "/api/totalmix/channel/1000/level?device=ufx", { value: -9 }, "Level", 0);
await app.sendControl("/controlroom/dim", 1);
const step = app.newStep("Scene Führung");
await app.request("/api/scenes/s1/recall", { method: "POST", step });
await app.request("/api/rew/session", { method: "POST", body: "{}" });
const [level, dim, scene, rew] = writes();
if (!level.headers["X-RMEdiy-Page"] || level.headers["X-RMEdiy-Page"] !== dim.headers["X-RMEdiy-Page"]) fail("a write does not name its page");
if (level.headers["X-RMEdiy-Step"]) fail("a single write names a step, so a drag would not be one");
if (scene.headers["X-RMEdiy-Step"] !== step.id || decodeURIComponent(scene.headers["X-RMEdiy-Label"]) !== "Scene Führung") fail("a grouped write does not name its step");
if (/[^\x20-\x7e]/.test(scene.headers["X-RMEdiy-Label"])) fail("the label would not go into a header");
if (rew.headers["X-RMEdiy-Page"]) fail("REW's own routing is recorded for undo, and it puts that back itself");

// The page has asked its stubbed server for channels by now, so they are set here.
app.state.canWrite = true;
app.state.channels = [{ key: "out/0", type: "output", index: 0, name: "Main" }, { key: "in/0", type: "input", index: 0, name: "Mic" }];
app.state.adiModel = { sections: [{ address: 3, name: "Line Out" }], params: { 3: [{ address: 3, index: 12, name: "Volume", min: -114.5, max: 6, step: 0.5, unit: "dB" }] } };

// --- what a step is called -------------------------------------------------
const main = { id: "a1", at: "2026-12-28T10:00:00Z", count: 1, changes: [{ device: "ufx", address: "/output/0/volume", from: -18.2, to: -12 }] };
const adi = { id: "a2", at: main.at, count: 1, changes: [{ address: "3.12", from: -20, to: -40 }] };
if (app.undoText(main, false) !== "Main level back to -18.2 dB") fail(`a level reads "${app.undoText(main, false)}"`);
if (app.undoText(main, true) !== "Main level to -12.0 dB") fail(`a redo reads "${app.undoText(main, true)}"`);
if (!/^Line Out Volume back to -20/.test(app.undoText(adi, false))) fail(`an ADI-2 setting reads "${app.undoText(adi, false)}"`);
if (app.undoText({ ...main, count: 34, label: "Scene A" }, false) !== "Scene A, 34 settings") fail("a scene is not named");

// --- the buttons -----------------------------------------------------------
server = { undo: [main, adi], redo: [] };
await app.refreshUndo();
if ($("undo").disabled || !$("undo").title.includes("Main level back to -18.2 dB")) fail("the button does not name the next step");
if (!$("redo").disabled) fail("Redo is offered with nothing to redo");
app.offerUndo("#submix-undo", { id: "a1" });
if ($("submix-undo").hidden) fail("the button beside the control is hidden for the last step");
server = { undo: [adi, main], redo: [] };
await app.refreshUndo();
if (!$("submix-undo").hidden) fail("the button beside a control would take back another step");
app.state.canWrite = false;
await app.runUndo();
if (undoPosts().length) fail("a viewer can undo");
app.state.canWrite = true;

// --- asking first ----------------------------------------------------------
let asked = [];
let answer = false;
sandbox.askYes = async (title, ok, { note }) => { asked.push(note); return answer; };
server = { undo: [main], redo: [] };
const changed = { ok: false, count: 1, confirm: [{ why: "changed", device: "ufx", address: "/output/0/volume", from: -30, to: -18.2 }] };
replies = [changed];
await app.runUndo();
if (asked.length !== 1 || !/changed since/.test(asked[0]) || !/-30\.0 dB/.test(asked[0])) fail(`changed since: asked ${JSON.stringify(asked)}`);
if (undoPosts().some((p) => p.body.confirm)) fail("a refused question was carried out");
answer = true;
replies = [changed];
await app.runUndo();
if (undoPosts().at(-1).body.confirm !== true || undoPosts().at(-1).body.step !== "a1") fail("a confirmed undo was not sent");
asked = [];
const rise = { ok: false, count: 1, confirm: [{ why: "rise", device: "ufx", address: "/output/0/volume", from: -50, to: -18.2 }] };
const before = undoPosts().length;
replies = [rise];
await app.runUndo();
if (undoPosts().length !== before + 1 || asked.length) fail("a large rise went out on the first press, or asked in a window");
replies = [rise];
await app.runUndo();
if (undoPosts().at(-1).body.confirm !== true) fail("the second press did not carry out the rise");

// --- keys ------------------------------------------------------------------
const key = (k, more = {}) => app.undoKey({ key: k, ctrlKey: true, target: { tagName: "BODY" }, ...more });
if (key("z") !== "undo" || key("Z", { shiftKey: true }) !== "redo" || key("y") !== "redo") fail("the keys do not match");
if (key("z", { target: { tagName: "INPUT", type: "text" } })) fail("Ctrl+Z is taken from a text field");
if (key("z", { target: { tagName: "INPUT", type: "range" } }) !== "undo") fail("Ctrl+Z does nothing on a fader");
if (key("z", { repeat: true }) || key("z", { ctrlKey: false })) fail("a held key or a plain z undoes");

// The mixer is not on screen here, so its meters have no size to measure.
for (const id of ["strips-input", "strips-playback", "strips-output"]) $(id).clientWidth = 0;

// --- one line of the history -----------------------------------------------
app.handleFrame({ type: "controls", data: [{ address: "/output/0/volume", value: -12 }] });
const line = { address: "/output/0/volume", from: -20, to: -12, by: "TotalMix" };
if (!app.putBackMarkup(line, 0)) fail("a change from TotalMix cannot be put back");
if (app.putBackMarkup({ ...line, from: -12 }, 0)) fail("Put back is offered where nothing differs");
if (app.putBackMarkup({ address: "/snapshot/load/2", from: 0, to: 2 }, 0)) fail("a snapshot is offered to be put back");

if (failures.length) { failures.forEach((f) => console.error("  FAIL " + f)); process.exit(1); }
console.log("undo check passed: writes named, steps in words, questions asked, keys, single lines put back");
