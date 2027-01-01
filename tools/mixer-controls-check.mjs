/* Checks that the mixer's controls do something, and keep doing it.
 *
 * Every other harness either never calls wire() or never builds a strip,
 * so a mixer whose faders and buttons were broken passed all of them.
 * Three faults shipped together:
 *
 * - A channels frame arrives whenever anything on the desk moves, and it
 *   rebuilt every strip. The fader being dragged was destroyed under the
 *   pointer, and every strip on the page blinked.
 * - Mute and solo toggled the button's class and left the channel alone,
 *   so the next frame put the old state back and the click after that
 *   sent the same value again. They only ever went one way.
 * - A strip's own switches passed `false` as the redraw, so every one of
 *   them threw "redraw is not a function" after the write went out.
 *
 * And with a submix chosen, an input or playback fader is that send, as in
 * TotalMix - it used to write the main destination's whatever was chosen.
 */
import { source as src } from "./lib/console-source.mjs";
import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const failures = sandboxFailures;
const fail = (msg) => failures.push(msg);
const { app, sandbox, document, byId, makeElement } = makeSandbox(
  ["bandUnder", "hzToX", "xToHz", "dbToY", "yToDB", "rulerPercent", "METER_FOOT", "setDocked", "placeStrips", "stripIsNarrow", "setRowNarrow", "dockKeys", "dockedChannels", "moveStrip", "picked", "togglePicked", "clearPicked", "channelsMeant", "pickedMenuAction", "pickedChannels", "moveFader", "clearGang", "wheelOver", "turnKnob", "openChannelEditor", "closeChannelEditor", "fxPasteWrites", "clickMatrixLabel", "controlsChanged", "trimOn", "trimShown", "paintTrimmedOutputs", "trimTop", "trimMarks", "queueTrim", "endTrimDrag", "toggleTrim", "openSendsOf", "ownGroupMute", "groupRequest", "rowStrips", "lowCutDB", "meterOpts", "moveStrip", "nudgeStrip", "saveStripOrder", "saveRailOrder", "inSavedOrder", "typeLevel", "channelNow", "buildStrips",
    "handleFrame", "setPanAngle", "wireDragOnly", "stripNodes", "selectSubmix", "updateStripValues",
    "submixCopyWrites", "faderPos", "faderDb", "paintStripMeters", "levelsAt", "state", "stripScaleMarkup",
    "chanBlocks", "refLevelNames", "bandTypeTable", "STRIP_COLOURS", "REVERB_TYPES",
    "setRowNarrow", "routeMenuMarkup", "matrixChannels", "matrixMarkup", "paintMatrixCell", "stripColour", "setFavourite", "setPinned", "setOwnColour", "stripMarkup", "visibleChannels", "refreshSilent", "stripCount", "FX_RACK", "railGroups", "groupMemberCount"]);

/* Stable strip elements. The shared stub hands back a fresh element for
 * every selector it does not know, which is right for most of the page
 * and useless here: a strip has to be the same node from one call to the
 * next, or "was it rebuilt?" cannot be asked at all. */
const strips = new Map();
const builtAt = new Map();
function stripFor(key) {
  if (strips.has(key)) return strips.get(key);
  const root = makeElement();
  const ch = channels.find((c) => c.key === key);
  Object.assign(root.dataset, { key, id: String(ch.id), bus: ch.type, submixable: "1" });
  const kids = new Map();
  root.querySelector = (sel) => {
    if (!kids.has(sel)) {
      const el = makeElement();
      for (const cls of sel.replace(/\[.*\]/, "").split(/[ .]/).filter(Boolean)) el.classList.add(cls);
      const control = sel.match(/data-control="(\w+)"/);
      if (control) el.dataset.control = control[1];
      el.closest = (q) => {
        if (q === ".strip") return root;
        if (q === "button[data-control]" && control) return el;
        if (q === ".strip-pan" && sel.startsWith(".strip-pan")) return el;
        /* The drag handler asks for every draggable control in one
           selector. Matching it as a literal string is why this harness
           broke the moment a knob was added to the list: the stub knew
           one exact selector and answered null for the new one, which
           reads as "the drag handler is not wired" rather than as "the
           stub is out of date". It is parsed now. */
        if (q.includes(",") && q.split(",").map((p) => p.trim())
            .some((p) => sel === p || sel.startsWith(p.replace(/ input$/, "")))) return el;
        return null;
      };
      // A range input has bounds, a size and focus. Without them the
      // drag handler reads NaN and silently does nothing - which looks
      // exactly like a handler that is not wired.
      if (sel === ".fader" || sel.startsWith(".strip-pan")) {
        const pan = sel.startsWith(".strip-pan");
        el.min = pan ? "-1" : "0";
        el.max = pan ? "1" : "1023";
        el.step = pan ? "0.02" : "1";
        el.getBoundingClientRect = () => ({ x: 0, y: 0, width: 24, height: 190, top: 0, bottom: 190, left: 0, right: 24 });
        el.focus = () => {};
        /* A bubbling event reaches the row, because in the page every one
         * of these lives inside #mix-rows and the handler that writes to
         * the device is delegated there. Without this the drag moves the
         * value and the write is never seen - the harness reporting a
         * fault the browser does not have. */
        el.dispatchEvent = (ev) => {
          if (ev && ev.bubbles) byId.get("mix-rows").dispatchEvent({ ...ev, target: el, stopPropagation() {} });
          return true;
        };
      }
      kids.set(sel, el);
    }
    return kids.get(sel);
  };
  strips.set(key, root);
  return root;
}
const lookup = document.querySelector;
document.querySelector = (sel) => {
  const m = typeof sel === "string" && sel.match(/^(?:#mix-rows )?\.strip\[data-key="(.+)"\]$/);
  return m ? stripFor(m[1].replace(/\\(.)/g, "$1")) : lookup(sel);
};
// A rebuild is a write of a row's markup.
let rebuilds = 0;
for (const id of ["strips-input", "strips-playback", "strips-output"]) {
  let html = "";
  Object.defineProperty(byId.get(id), "innerHTML", {
    get: () => html, set: (v) => { html = v; rebuilds += 1; },
  });
}

const calls = [];
sandbox.fetch = async (url, opts = {}) => {
  calls.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null });
  return { ok: true, status: 200, text: async () => "{}" };
};
const settle = () => new Promise((r) => setImmediate(r));
const writes = (prefix) => calls.filter((c) => c.url.startsWith(prefix));

const channels = [];
let id = 1;
for (const [type, bus] of [["input", "in"], ["playback", "pb"], ["output", "out"]]) {
  for (let i = 0; i < 2; i += 1) {
    channels.push({ id: id++, key: `${bus}/${i}`, name: `${type} ${i + 1}`, type, bus,
      index: i, level: -10, pan: 0, mute: false, solo: false, color: 0 });
  }
}
const frameOf = (patch = {}) => channels.map((c) => ({ ...c, ...(patch[c.key] || {}) }));

// Let boot()'s first refresh land, or it overwrites what is seeded here.
await settle();
app.state.controls = [];
app.state.sends = [];
app.state.status = { totalmix: { enabled: true } };
app.state.bus = "all";
app.state.controls = [{ address: "/input/0/phase", value: 0 }];
// app.js boots itself, and boot() calls wire(): calling it again here would
// register every listener twice and make each click toggle back.
const rows = byId.get("mix-rows");
const send = (type, target) => rows.dispatchEvent({ type, target, stopPropagation() {} });

app.handleFrame({ type: "channels", data: frameOf() });
const strip = (key) => app.stripNodes.get(key);
if (!strip("in/0")) { console.error("  FAIL the strips were not built"); process.exit(1); }

// --- typing a level: judged from where the level is at Enter -------------
{
  let level = -10, set = null, box = null;
  const node = { replaceWith(el) { box = el; } };
  const type = (text) => {
    app.typeLevel(node, { now: () => level, min: -65, max: 6, label: "x", key: "x", apply: (db) => { set = db; } });
    Object.assign(box, { value: text, replaceWith() {} });
    return () => box.dispatchEvent({ type: "keydown", key: "Enter", preventDefault() {}, stopPropagation() {} });
  };
  const keep = app.state.canWrite;
  app.state.canWrite = true;
  let enter = type("-9");
  level = -60;
  enter();
  if (set !== null) fail("a typed level was judged from where it was when the box opened");
  enter();
  if (set !== -9) fail("the second Enter did not confirm a typed rise");
  set = null; level = -10;
  enter = type("-9");
  level = null;
  enter();
  if (set !== null) fail("a level was set on a control that had changed");
  app.state.canWrite = keep;
}
// --- the search knows which output is on cue -------------------------------
{
  const keep = app.state.controls;
  const out = (index) => ({ key: `out/${index}`, name: "x", type: "output", bus: "out", index });
  const cued = (value) => {
    app.state.controls = value === null ? [] : [{ address: "/controlroom/cuechan", value }];
    return [0, 1].map((i) => app.channelNow(out(i)).includes("cue")).join();
  };
  if (cued(0) !== "true,false" || cued(1) !== "false,true" || cued(-1) !== "false,false" || cued(null) !== "false,false") fail("the search's cue state");
  app.state.controls = keep;
}

// --- 0. the user's order -------------------------------------------------
{
  const order = () => app.rowStrips("input").map((c) => c.key).join(" ");
  const list = (n) => Array.from({ length: n }, (_, i) =>
    ({ key: `in/${i}`, name: `x${i}`, type: "input", bus: "in", index: i }));
  const fail = (what, got) => { console.error(`  FAIL ${what}: ${got}`); process.exit(1); };
  const keep = app.state.channels;
  app.state.bus = "none"; // the order alone, no strips
  app.state.channels = list(4);
  app.moveStrip("input", "in/3", "in/0", false);
  if (order() !== "in/3 in/0 in/1 in/2") fail("moving the last strip first", order());
  app.moveStrip("input", "in/3", "in/1", true);
  if (order() !== "in/0 in/1 in/3 in/2") fail("moving it after another", order());
  app.nudgeStrip(app.state.channels[3], 1);
  if (order() !== "in/0 in/1 in/2 in/3") fail("one place right", order());
  app.moveStrip("input", "in/3", "in/0", false);
  app.state.channels = list(5);
  if (order() !== "in/3 in/4 in/0 in/1 in/2") fail("a new channel follows its neighbour", order());
  app.state.channels = list(3);
  if (order() !== "in/0 in/1 in/2") fail("a channel that is gone", order());
  app.saveStripOrder("input", []);
  // The blocks of the right-hand column. One that is not on screen keeps its place.
  const rail = () => app.meterOpts.railOrder.join(" ");
  app.saveRailOrder(["groups", "fx", "status"]);
  app.saveRailOrder(["status", "groups"]);
  if (rail() !== "status groups fx") fail("a block that is not shown", rail());
  const placed = app.inSavedOrder(["c", "a"], ["a", "b", "c"]).join(" ");
  if (placed !== "c a b") fail("a block that is new", placed);
  app.saveRailOrder([]);
  if (rail() !== "") fail("the usual order", rail());
  app.state.channels = keep;
  app.state.bus = "all";
  app.buildStrips();
}

// --- 1. a value is not a rebuild -----------------------------------------
let before = rebuilds;
const levelOf = (key) => app.faderDb(Number(strip(key).fader.value));
const faderNode = strip("in/0").fader;
for (let i = 0; i < 5; i += 1) {
  app.handleFrame({ type: "channels", data: frameOf({ "in/1": { level: -20 + i, mute: i % 2 === 1 } }) });
}
if (rebuilds !== before) fail(`five value-only channels frames rebuilt the strips ${rebuilds - before} times`);
if (strip("in/0").fader !== faderNode) fail("a value-only frame replaced the fader node under the pointer");
if (levelOf("in/1") !== -16) {
  fail(`a value-only frame did not reach the fader: it reads ${levelOf("in/1")}, want -16`);
}
before = rebuilds;
app.handleFrame({ type: "channels", data: frameOf({ "in/1": { name: "Renamed" } }) });
if (rebuilds === before) fail("a renamed channel did not rebuild its strip");

// --- 2. mute and solo toggle both ways -----------------------------------
app.handleFrame({ type: "channels", data: frameOf() });
for (const control of ["mute", "solo"]) {
  calls.length = 0;
  const button = strip("pb/0")[control];
  send("click", button);
  // A frame built before the server took the write must not undo it.
  app.handleFrame({ type: "channels", data: frameOf() });
  if (!button.classList.contains("is-on")) fail(`${control}: a stale frame undid the click`);
  await settle();
  app.handleFrame({ type: "channels", data: frameOf({ "pb/0": { [control]: true } }) });
  send("click", button);
  await settle();
  const sent = writes(`/api/totalmix/channel/3/${control}`).map((c) => c.body.value);
  if (sent.join() !== "true,false") fail(`${control}: two clicks sent [${sent}], want [true,false]`);
  if (button.classList.contains("is-on")) fail(`${control}: the second click left the button on`);
  /* A switch whose state is only a class cannot be read by a screen
     reader: it announces "M, button" whether the channel is muted or
     not, which is the longest-standing complaint about TotalMix's own
     window. aria-pressed has to follow the class, both on the click
     and on the frame that confirms it. */
  if (button.getAttribute("aria-pressed") !== "false") {
    fail(`${control}: aria-pressed is ${button.getAttribute("aria-pressed")} `
      + `with the switch off, so a screen reader reads the wrong state`);
  }
  app.handleFrame({ type: "channels", data: frameOf({ "pb/0": { [control]: true } }) });
  if (button.getAttribute("aria-pressed") !== "true") {
    fail(`${control}: aria-pressed stayed `
      + `${button.getAttribute("aria-pressed")} when the desk reported it on`);
  }
  app.handleFrame({ type: "channels", data: frameOf() });
}

// --- 3. a strip switch does not throw ------------------------------------
calls.length = 0;
// Set here rather than at the top: wire()'s first refresh replaces it.
app.state.controls = [{ address: "/input/0/phase", value: 0 }, { address: "/input/1/phase", value: 0 },
  { address: "/input/0/stereo", value: 1 }];
const toggle = makeElement();
toggle.dataset.ctl = "/input/0/phase";
toggle.dataset.on = "";
toggle.closest = (q) => (q.includes("strip-sw[data-ctl]") ? toggle : q === ".strip" ? strip("in/0").root : null);
send("click", toggle);
await settle();
if (writes("/api/console/error").length) {
  fail(`a strip switch reported an error: ${JSON.stringify(writes("/api/console/error")[0].body)}`);
}
if (app.state.controls[0].value !== 1) fail("a strip switch did not reach the mirror");
if (app.state.controls[1].value !== 1) fail("phase on a stereo strip left its right half as it was");

// --- 4. a fader is the chosen submix's send ------------------------------
const drag = (key, value) => {
  const node = strip(key).fader;
  node.value = String(app.faderPos(value));
  send("input", node);
};
calls.length = 0;
drag("in/0", -20);
await settle();
if (!writes("/api/totalmix/channel/1/level").length) fail("with no submix, an input fader did not write its channel");

app.state.sends = [{ bus: "in", source: 0, destination: 1, level: -6, pan: 0.5 }];
app.selectSubmix(1);
if (levelOf("in/0") !== -6) {
  fail(`choosing a submix left in/0's fader at ${levelOf("in/0")}, want its send of -6`);
}
calls.length = 0;
drag("in/0", -14);
drag("out/0", -3);
await settle();
const sendWrite = writes("/api/totalmix/mix/in/0/1");
if (sendWrite.length !== 1 || sendWrite[0].body.value !== -14) {
  fail(`with submix 1 chosen, in/0's fader wrote ${JSON.stringify(calls.map((c) => c.url))}`);
}
if (!writes("/api/totalmix/channel/5/level").length) fail("an output fader stopped writing its own level");
// A source that never fed this submix still gets a fader, at the bottom.
if (levelOf("pb/1") > -64) fail("a source with no send into the submix shows a level");
app.selectSubmix(1);
if (app.state.submix !== 1) fail("a second click on the chosen output cleared it");
app.state.submix = null;
app.updateStripValues();
// The -20 written above was accepted, so that is its level now and not the -10 it had before.
if (levelOf("in/0") !== -20) fail("clearing the submix did not put the channel's own level back");

// --- a click does not move a fader; a drag does --------------------------
/* A range input jumps to wherever you press, so before this a stray click
 * on a knob threw the pan hard over and a stray click on a fader slammed
 * the level - a write to the desk from a gesture nobody meant as one, and
 * one you find out about by ear. TotalMix moves neither on a click. */
app.state.submix = null;
app.updateStripValues();
app.handleFrame({ type: "channels", data: frameOf() });
const dragNode = strip("in/0").fader;
const atStart = Number(dragNode.value);
calls.length = 0;
const down = {
  type: "pointerdown", button: 0, clientY: 300, target: dragNode,
  preventDefault() { this.defaultPrevented = true; }, stopPropagation() {},
  defaultPrevented: false,
};
rows.dispatchEvent(down);
if (!down.defaultPrevented) fail("pointerdown on a fader was not swallowed, so the browser will jump it to the click");
if (Number(dragNode.value) !== atStart) fail(`a press alone moved the fader from ${atStart} to ${dragNode.value}`);
if (calls.length) fail("a press alone wrote to the device");

sandbox.window.dispatchEvent({ type: "pointermove", clientY: 240 });
await settle();
if (Number(dragNode.value) <= atStart) {
  fail(`dragging up did not raise the fader: still ${dragNode.value}`);
}
if (!calls.length) fail("a drag did not write to the device");
sandbox.window.dispatchEvent({ type: "pointerup" });
const afterUp = Number(dragNode.value);
sandbox.window.dispatchEvent({ type: "pointermove", clientY: 100 });
if (Number(dragNode.value) !== afterUp) fail("the fader kept following the pointer after the release");

// --- an ADI-2 slider lies down: the same rule, dragged sideways ---------
{
  const sent = [], on = {};
  const slider = { min: "-114.5", max: "6", step: "0.5", value: "-60", disabled: false,
    classList: { contains: () => false }, focus() {}, getBoundingClientRect: () => ({ width: 241, height: 20 }),
    closest: (s) => (s.includes(".ctl-input") ? slider : null), dispatchEvent() { sent.push(Number(slider.value)); } };
  app.wireDragOnly({ addEventListener: (type, fn) => { on[type] = fn; } });
  let swallowed = false;
  on.pointerdown({ button: 0, clientX: 230, clientY: 10, target: slider, preventDefault() { swallowed = true; } });
  if (!swallowed || sent.length) fail("a click on an ADI-2 slider moves it, and a volume with it");
  sandbox.window.dispatchEvent({ type: "pointermove", clientX: 240, clientY: 90 });
  sandbox.window.dispatchEvent({ type: "pointerup" });
  if (sent.join() !== "-55") fail(`10 of 241 pixels moved an ADI-2 volume from -60 to ${sent.join()}, want -55`);
}

// --- a pan is coloured by the side it leans to ---------------------------
for (const [pan, side] of [[-0.4, "L"], [0.4, "R"], [0, "C"]]) {
  const knob = strip("in/0").panKnob;
  app.setPanAngle(knob, pan);
  if (knob.dataset.side !== side) fail(`a pan of ${pan} is marked ${knob.dataset.side}, not ${side}`);
}

// --- double-click centres a pan, and leaves a fader alone ----------------
{
  const pan = strip("in/0").pan;
  pan.value = "0.62";
  calls.length = 0;
  rows.dispatchEvent({ type: "dblclick", target: pan, preventDefault() {}, stopPropagation() {} });
  await settle();
  const sent = calls.find((c) => c.url.includes("/pan"));
  if (Number(pan.value) !== 0 || sent?.body.value !== 0) fail("double-clicking a pan knob did not centre it");
  const fader = strip("in/0").fader;
  const was = fader.value;
  calls.length = 0;
  rows.dispatchEvent({ type: "dblclick", target: fader, preventDefault() {}, stopPropagation() {} });
  await settle();
  if (Number(fader.value) !== app.faderPos(0) || !calls.length) fail("double-clicking a fader did not set it to 0 dB");
  rows.dispatchEvent({ type: "dblclick", target: fader, preventDefault() {}, stopPropagation() {} });
  await settle();
  if (Number(fader.value) !== 0) fail("a second double click did not close the fader");
  // From off to 0 dB is a large rise, so it is asked for twice.
  rows.dispatchEvent({ type: "dblclick", target: fader, preventDefault() {}, stopPropagation() {} });
  if (Number(fader.value) !== 0) fail("a fader jumped from off to 0 dB without asking");
  rows.dispatchEvent({ type: "dblclick", target: fader, preventDefault() {}, stopPropagation() {} });
  if (Number(fader.value) !== app.faderPos(0)) fail("the repeated double click was not taken");
  app.meterOpts.doubleClick = false;
  rows.dispatchEvent({ type: "dblclick", target: fader, preventDefault() {}, stopPropagation() {} });
  if (Number(fader.value) !== app.faderPos(0)) fail("a double click moved a fader although it is turned off");
  app.meterOpts.doubleClick = true;
  await settle();

  // A click with a key held: Ctrl puts back, Shift is left on a pan and a group on a fader.
  const click = (input, keys = {}) => {
    rows.dispatchEvent({ type: "pointerdown", target: input, button: 0, clientX: 5, clientY: 50, preventDefault() {}, ...keys });
    sandbox.window.dispatchEvent({ type: "pointerup" });
  };
  pan.value = "0.5";
  click(pan);
  if (Number(pan.value) !== 0.5) fail("a plain click moved a pan");
  for (const [keys, want] of [[{ shiftKey: true }, -1], [{ shiftKey: true, ctrlKey: true }, 1], [{ ctrlKey: true }, 0]]) {
    click(pan, keys);
    if (Number(pan.value) !== want) fail(`a click with ${Object.keys(keys)} set the pan to ${pan.value}, not ${want}`);
  }
  await settle();

  // The temporary group keeps the distance between its faders, in one step to undo.
  const seen = {};
  for (const key of ["in/0", "pb/0"]) {
    seen[key] = { ch: app.state.channelsByKey.get(key), was: app.state.channelsByKey.get(key).level };
    click(strip(key).fader, { shiftKey: true });
  }
  seen["in/0"].ch.level = -10; seen["pb/0"].ch.level = -20;
  if (strip("pb/0").root.dataset.gang !== "1" || strip("out/0").root.dataset.gang === "1") fail("the group is not marked on its faders");
  app.moveFader(strip("in/0").root, -13, 50000);
  if (Math.abs(app.faderDb(Number(strip("pb/0").fader.value)) + 23) > 0.1) fail(`the other fader of the group is at ${app.faderDb(Number(strip("pb/0").fader.value))}, not -23`);
  await settle();
  app.clearGang();
  app.moveFader(strip("in/0").root, -16, 60000);
  if (Math.abs(app.faderDb(Number(strip("pb/0").fader.value)) + 23) > 0.1) fail("a fader taken out of the group still moves");
  await settle();

  // The wheel: only one that began on the fader.
  const wheel = (target, deltaY, more = {}) => {
    let taken = false;
    app.wheelOver({ target, deltaY, deltaX: 0, preventDefault() { taken = true; }, ...more }, more.at);
    return taken;
  };
  const under = strip("in/0").fader, page = makeElement();
  under.closest = ((base) => (q) => (q.includes("#mix-rows") ? under : base(q)))(under.closest);
  page.closest = () => null;
  under.value = String(app.faderPos(-10));
  app.state.canWrite = true;
  wheel(page, 100, { at: 70000 });
  if (wheel(under, 100, { at: 70100 })) fail("scrolling the page moved the fader that came under the pointer");
  if (!wheel(under, -100, { at: 71000 }) || Math.abs(app.faderDb(Number(under.value)) + 9.5) > 0.06) fail(`one notch up from -10 is ${app.faderDb(Number(under.value))}`);
  app.meterOpts.mouseWheel = false;
  if (wheel(under, 100, { at: 72000 })) fail("the wheel moved a fader although it is turned off");
  app.meterOpts.mouseWheel = true;
  await settle();
  for (const { ch, was: level } of Object.values(seen)) ch.level = level;
}

// --- a mute must not rebuild the channels: that is seen as a flash --------
{
  const keep = app.state.controls;
  app.state.controls = [...keep, { address: "/output/0/groupflags", value: 0 }, { address: "/mutegroup/1", value: 0 }, { address: "/globalmute", value: 0 }];
  app.controlsChanged();
  const had = rebuilds;
  app.state.controls = app.state.controls.map((c) => ({ ...c, value: c.address === "/globalmute" ? 0 : 1 }));
  app.controlsChanged();
  if (rebuilds !== had) fail("muting rebuilt every channel");
  // With Global Mute off a mute does nothing, and the page says so.
  const ch = app.state.channelsByKey.get("in/0");
  ch.mute = true;
  app.updateStripValues();
  if (byId.get("mutes-idle").hidden || !strip("in/0").mute.classList.contains("is-idle")) fail("a mute without effect looks like one that works");
  app.state.controls = app.state.controls.map((c) => (c.address === "/globalmute" ? { ...c, value: 1 } : c));
  app.updateStripValues();
  if (!byId.get("mutes-idle").hidden || strip("in/0").mute.classList.contains("is-idle")) fail("a working mute is shown as idle");
  ch.mute = false;
  app.state.controls = keep;
  app.controlsChanged();
}

// --- a band's handle is picked up where it is drawn, and nowhere else -------
{
  const size = { w: 400, h: 130, range: 20 };
  const canvas = { _size: size, _bands: [{ freq: 100, gain: 6 }, { freq: 5000, gain: -12 }], getBoundingClientRect: () => ({ left: 50, top: 20 }) };
  for (const band of canvas._bands) {
    const at = { clientX: 50 + app.hzToX(band.freq, size.w), clientY: 20 + app.dbToY(band.gain, size.h, size.range) };
    if (app.bandUnder(canvas, at)?.band !== band) fail(`the handle at ${band.freq} Hz cannot be picked up`);
    const hz = app.xToHz(at.clientX - 50, size.w), db = app.yToDB(at.clientY - 20, size.h, size.range);
    if (Math.abs(hz / band.freq - 1) > 0.01 || Math.abs(db - band.gain) > 0.05) fail(`a drag that goes nowhere moves ${band.freq} Hz to ${hz} Hz, ${db} dB`);
  }
  if (app.bandUnder(canvas, { clientX: 250, clientY: 140 })) fail("a click beside the handles picks one up");
}

// --- the fader follows RME's published curve ------------------------------
for (const [db, pos] of [[6, 1023], [0, 836], [-6, 649], [-65, 0], [-300, 0]]) {
  if (app.faderPos(db) !== pos) fail(`faderPos(${db}) is ${app.faderPos(db)}, RME's curve says ${pos}`);
}
for (let db = -60; db <= 6; db += 0.5) {
  if (Math.abs(app.faderDb(app.faderPos(db)) - db) > 0.11) fail(`${db} dB comes back as ${app.faderDb(app.faderPos(db))}`);
}

// --- lookup tables against RME's Global OSC table and the UFX+ manual -----
{
  const kept = [app.state.controls, app.state.status];
  const same = (what, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${what}: ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };
  app.state.status = { totalmix: { enabled: true, device: "Fireface UFX+ (1)" } };
  same("line input levels", app.refLevelNames({ type: "input", index: 0 }), ["+4 dBu", "Lo Gain"]);
  same("output 1 levels", app.refLevelNames({ type: "output", index: 0 }), ["-10 dBV", "+4 dBu", "Hi Gain", "+24 dBu"]);
  same("output 5 levels", app.refLevelNames({ type: "output", index: 4 }), ["-10 dBV", "+4 dBu", "Hi Gain"]);
  same("phones levels", app.refLevelNames({ type: "output", index: 8 }), ["Low", "High"]);
  same("band 1 types", app.bandTypeTable(1).names, ["Peak", "Low Shelf", "High Pass", "Low Pass"]);
  for (const n of [3, 8, 9]) same(`band ${n} types`, app.bandTypeTable(n).names, ["Peak", "High Shelf", "Low Pass", "High Pass"]);
  if (app.REVERB_TYPES.length !== 15 || new Set(app.REVERB_TYPES).size !== 15) fail("TotalMix has 15 reverb types, each once");
  if (app.STRIP_COLOURS[1]) fail("colour 1 is TotalMix's default and must not tint a strip");

  const has = (address, value) => ({ address, value });
  app.state.controls = [has("/input/0/reflevel", 0), has("/input/0/gain", 0), has("/input/0/color", 3),
    has("/output/6/stereo", 1), has("/output/6/phase", 0), has("/output/7/phase", 1), has("/output/6/reflevel", 1)];
  const input = app.chanBlocks({ type: "input", index: 0, key: "in/0" }).join("");
  if (!/<option value="0" selected>\+4 dBu/.test(input)) fail("input level 0 does not read +4 dBu");
  if (!/max="12"/.test(input)) fail("a line input's gain is not limited to 12 dB");
  if (/color/.test(input)) fail("the colour is writable, but TotalMix only ever sends it");
  const out = app.chanBlocks({ type: "output", index: 6, key: "out/6" }).join("");
  if (!out.includes('data-ctl="/output/7/phase"')) fail("a stereo output has no control for its right half's phase");
  app.state.status = { totalmix: { enabled: true, device: "Fireface UCX II" } };
  if (app.refLevelNames({ type: "input", index: 0 }) !== null) fail("another device was given the UFX+'s level names");
  [app.state.controls, app.state.status] = kept;
}

// --- hide silent follows the meters, not the faders -----------------------
{
  const realNow = sandbox.performance.now;
  let t = 1e6;
  sandbox.performance.now = () => t;
  const shown = () => ["input", "playback", "output"].flatMap((b) => app.visibleChannels(b)).map((c) => c.key).join(" ");
  const meters = async (data) => {
    for (let i = 0; i < 4; i += 1) { t += 200; app.handleFrame({ type: "meters", data }); }
    t += 200;
    app.refreshSilent();
  };
  app.state.hideSilent = true;
  await meters({ "in/0": -20, "out/1": -30, "in/1": -99 });
  if (shown() !== "in/0 out/1") fail(`hide silent shows "${shown()}", want the two channels with signal`);
  if (!/^0 of [12]$/.test(app.stripCount("input", 0))) fail(`the row count reads "${app.stripCount("input", 0)}"`);
  await meters({ "in/0": -99, "out/1": -30, "in/1": -20 });
  if (shown() !== "in/0 in/1 out/1") fail(`a channel that just went quiet, or just started, is wrong: "${shown()}"`);
  t += 11000;
  await meters({ "in/0": -99, "out/1": -30, "in/1": -20 });
  if (shown() !== "in/1 out/1") fail(`a channel silent for 11 s is still shown: "${shown()}"`);
  // Include loopbacks: a quiet input stays while the output looped into it plays.
  app.handleFrame({ type: "controls", data: [{ address: "/output/1/loopback", value: 1 }] });
  // A narrow channel has no buttons, so both ends of a loopback carry a sign of their own.
  const signed = (type, index) => /strip-loop/.test(app.stripMarkup({ key: `${type}/${index}`, type, index, name: "x", level: 0 }));
  if (!signed("output", 1) || !signed("input", 1) || signed("output", 0) || signed("playback", 1)) fail("the loopback sign is on the wrong channels");
  for (const [on, want] of [[false, "out/1"], [true, "in/1 out/1"]]) {
    app.meterOpts.mixerSilentLoops = on;
    t += 11000;
    await meters({ "in/0": -99, "out/1": -30, "in/1": -99 });
    if (shown() !== want) fail(`hide silent with loopbacks ${on} shows "${shown()}", want "${want}"`);
  }
  app.meterOpts.mixerSilentLoops = false;
  app.state.hideSilent = false;
  // Show only the feeds: sources that send into the chosen output, and every output.
  {
    const sends = app.state.sends;
    const submix = app.state.submix;
    const all = shown().split(" ");
    app.state.sends = [
      { bus: "in", source: 0, destination: 1, level: -6 },
      { bus: "in", source: 1, destination: 1, level: -300 },
    ];
    app.state.submix = 1;
    app.meterOpts.mixerFeeds = "only";
    const want = all.filter((k) => k === "in/0" || k.startsWith("out/")).join(" ");
    if (shown() !== want) fail(`only the feeds shows "${shown()}", want "${want}"`);
    app.state.submix = null;
    if (shown() !== all.join(" ")) fail("with no output chosen, only the feeds hides something");
    app.meterOpts.mixerFeeds = "mark";
    app.state.sends = sends;
    app.state.submix = submix;
  }
  // The low cut: 3 dB down at its frequency, 6 dB an octave for each step.
  for (const order of [1, 2, 3, 4]) {
    const at = app.lowCutDB(80, order, 80);
    if (Math.abs(at + 3.01) > 0.02) fail(`a ${order * 6} dB low cut is ${at.toFixed(2)} dB at its frequency`);
    const octave = app.lowCutDB(80, order, 1) - app.lowCutDB(80, order, 0.5);
    if (Math.abs(octave - order * 6.02) > 0.05) fail(`a ${order * 6} dB low cut falls ${octave.toFixed(2)} dB an octave`);
  }
  sandbox.performance.now = realNow;
}

// --- the channel panel's own controls are wired -------------------------
/* The panel became a grid item in the mixer row rather than a dialog, and
 * the wiring stayed behind on #channel-editor, the dialog it replaced. So
 * every switch, select and knob in it was rendered, correctly addressed,
 * and connected to nothing: a click wrote no value and raised no error,
 * and the control sprang back on the next frame - which looks exactly
 * like a write the device refused.
 *
 * This is a source check, not a drive, and the reason is worth knowing
 * before anyone tries to "improve" it into one. The panel is written
 * with innerHTML and the sandbox cannot query inside that, so every
 * node inside it comes back as a stub: the strips are testable above
 * only because app.js caches its own nodes in stripNodes, and the
 * panel's are not cached anywhere. A drive written here would find a
 * stub, assert against it, and pass whatever the code did - which is
 * the failure mode this file has recorded six times already.
 *
 * So what is asserted is that the function which renders the panel
 * hands it to wireControlHost. That is false on the committed bug and
 * true on the fix. The behaviour itself was checked against a browser
 * and the live desk: /input/0/mute moved 0 to 1 from the panel. */
{
  const at = src.indexOf("function renderChannelEditor(");
  if (at < 0) {
    fail("renderChannelEditor is gone; the channel panel test needs updating");
  } else {
    const next = src.indexOf("\nfunction ", at + 1);
    const body = src.slice(at, next < 0 ? src.length : next);
    if (!/wireControlHost\s*\(/.test(body)) {
      fail("renderChannelEditor does not call wireControlHost, so the channel "
        + "panel's switches, selects and knobs write nothing");
    }
  }
}

// --- groups follow the desk ----------------------------------------------
/* Recorded from a UFX+: pressing mute group 1 in TotalMix sends
 * /mutegroup/1 1 and nothing else. The members' own mute addresses do not
 * move, so a strip that reads only its own shows it playing. The console
 * used to write the members and light the button from them, and could never
 * agree with the desk in either direction. */
{
  const at = (address, value) => ({ address, value });
  const mirror = (group, own = 0, sourceGroup = 0) => [
    at("/mutegroup/1", group), at("/mutegroup/2", 0), at("/sologroup/1", 0), at("/fadergroup/1", 0),
    at("/output/0/groupflags", 0x1002), at("/output/1/groupflags", 0x1004), at("/output/0/mute", own),
    at("/mix/in/0/0/groupflags", sourceGroup), at("/mix/in/0/1/groupflags", 0),
  ];
  const look = (key) => {
    const b = strip(key).mute;
    return `${b.classList.contains("is-on") ? "lit" : "dark"}${b.classList.contains("is-by-group") ? " by group" : ""} g${b.dataset.g || "-"}`;
  };
  const expect = (key, want, when) => {
    if (look(key) !== want) fail(`${when}: ${key} mute is "${look(key)}", want "${want}"`);
  };
  const slot = () => app.railGroups().match(/<button[^>]*data-ctl="\/mutegroup\/1"[^>]*>/)?.[0] || "";
  app.handleFrame({ type: "channels", data: frameOf() });
  app.handleFrame({ type: "controls", data: mirror(0) });
  expect("out/0", "dark g1", "group off");
  if (!slot().includes('data-on="0"')) fail("the M1 button is lit while the group is off");
  app.handleFrame({ type: "controls_patch", data: [at("/mutegroup/1", 1)] });
  expect("out/0", "lit by group g1", "M1 pressed in TotalMix");
  expect("out/1", "dark g2", "M1 pressed in TotalMix, a member of M2");
  if (!slot().includes('data-on="1"')) fail("the M1 button stayed dark when TotalMix turned the group on");
  app.handleFrame({ type: "controls_patch", data: [at("/mutegroup/1", 0)] });
  expect("out/0", "dark g1", "M1 released in TotalMix");
  // The channel's own mute stays its own.
  app.handleFrame({ type: "channels", data: frameOf({ "out/0": { mute: true } }) });
  expect("out/0", "lit g1", "own mute with the group off");
  app.handleFrame({ type: "channels", data: frameOf() });
  // A source is in a group for one submix, not for all of them.
  app.handleFrame({ type: "controls", data: mirror(1, 0, 2) });
  if (app.groupMemberCount("mute", 1) !== 2) fail(`mute group 1 counts ${app.groupMemberCount("mute", 1)} members, want 2`);
  app.state.submix = null;
  app.selectSubmix(0);
  expect("in/0", "lit by group g1", "a source in the submix its group was made in");
  app.selectSubmix(1);
  expect("in/0", "dark g-", "the same source in another submix");
  app.state.submix = null;
  app.updateStripValues();

  // Pressing it here writes the group and leaves the members alone.
  app.handleFrame({ type: "controls", data: mirror(0) });
  if (/gkind/.test(src)) fail("group slots have a click path of their own again; they are plain toggles");
}

// --- a submix copy takes the mix and nothing else ---------------------------
{
  const at = (address, value) => ({ address, value });
  app.handleFrame({ type: "controls", data: [
    at("/mix/in/0/0/fader", -6), at("/mix/in/0/0/balpan", 0.5), at("/mix/in/0/0/solo", 1),
    at("/mix/in/0/1/fader", -20), at("/mix/in/0/1/balpan", 0), at("/mix/in/0/1/solo", 0),
    at("/mix/pb/1/0/fader", -300), at("/mix/pb/1/1/fader", -3),
  ] });
  const copy = app.submixCopyWrites(0, 1);
  const flat = (w) => w.map((x) => `${x.address}=${x.value}`).join(" ");
  const want = "/mix/in/0/1/fader=-6 /mix/in/0/1/balpan=0.5 /mix/pb/1/1/fader=-300";
  if (flat(copy) !== want) fail(`a submix copy would write [${flat(copy)}], want [${want}]`);
}

// --- the meters learn that a row's strips changed width
{
  app.setRowNarrow("input", true);
  const told = [...app.stripNodes.values()].filter((n) => n.bus === "input");
  if (!told.length || told.some((n) => !n.narrow)) fail("narrowing a row leaves its meters at the wide size");
  app.setRowNarrow("input", false);
  if (told.some((n) => n.narrow)) fail("widening a row leaves its meters at the narrow size");
}

// --- the matrix lists what is routed and shows each send's own level
{
  const kept = app.state.sends;
  app.state.sends = [{ bus: "in", source: 0, destination: 0, level: -6 }, { bus: "pb", source: 0, destination: 0, level: -300 }];
  const { sources, outputs } = app.matrixChannels();
  if (sources.map((c) => c.key).join() !== "in/0" || outputs.map((c) => c.key).join() !== "out/0") {
    fail(`the matrix lists [${sources.map((c) => c.key)}] into [${outputs.map((c) => c.key)}], want in/0 into out/0`);
  }
  if (!app.matrixMarkup({ sources, outputs }).includes('data-send="in/0/0"')) fail("the matrix has no cell for in/0 into out/0");
  const cell = makeElement();
  app.paintMatrixCell(cell, -6);
  if (cell.textContent !== "-6.0" || cell.dataset.on !== "1") fail("an open send is not shown in the matrix");
  app.paintMatrixCell(cell, -300);
  if (cell.textContent !== "" || cell.dataset.on !== "0") fail("a closed send is shown as open");
  app.state.sends = kept;
}

// --- a strip's routing menu ticks the outputs it feeds and marks the one shown
{
  const kept = [app.state.sends, app.state.submix];
  app.state.sends = [{ bus: "in", source: 0, destination: 0, level: -6 }, { bus: "in", source: 0, destination: 1, level: -300 }];
  app.state.submix = 1;
  const items = app.routeMenuMarkup(app.state.channelsByKey.get("in/0")).split("<li ").slice(1);
  const at = (i) => items.find((h) => h.includes(`data-route="${i}"`)) || "";
  if (!at(0).includes('data-open="1"') || !at(0).includes("-6.0")) fail("the routing menu does not tick an output the channel feeds");
  if (at(0).includes("aria-current") || at(1) && (!at(1).includes("aria-current") || at(1).includes('data-open="1"'))) {
    fail("the routing menu marks the wrong output as the one shown");
  }
  [app.state.sends, app.state.submix] = kept;
}

// --- a named group is muted when all of it is, and M mutes the rest first --
{
  const two = app.state.channels.slice(0, 2);
  const was = two.map((ch) => ch.mute);
  const g = { members: [...two.map((ch) => ch.key), "out/999"] };
  const says = (...mutes) => {
    two.forEach((ch, i) => { ch.mute = mutes[i]; });
    return `${app.ownGroupMute(g)} ${app.groupRequest(g, "mute").mute}`;
  };
  for (const [mutes, want] of [[[false, false], "none true"], [[true, false], "some true"], [[true, true], "all false"]]) {
    if (says(...mutes) !== want) fail(`a group with mutes ${mutes} reads "${says(...mutes)}", want "${want}"`);
  }
  if (app.groupRequest(g, "down").db !== -1) fail("a group's minus does not lower it");
  two.forEach((ch, i) => { ch.mute = was[i]; });
}

// --- favourites and own colours are this browser's, and change no other channel
{
  const ch = app.state.channels[0];
  const before = app.stripColour(ch);
  app.setFavourite(ch, true);
  app.setOwnColour(ch, "#123456");
  app.meterOpts.mixerFavourites = true;
  const shown = app.visibleChannels("all").map((c) => c.key);
  if (shown.join() !== ch.key) fail(`Favourites only shows [${shown}], want [${ch.key}]`);
  if (app.stripColour(ch) !== "#123456") fail("a chosen channel colour is not used");
  if (!app.stripMarkup(ch).includes("--strip-colour:#123456")) fail("the strip is not drawn in its chosen colour");
  app.meterOpts.mixerFavourites = false;
  app.setFavourite(ch, false);
  app.setOwnColour(ch, "");
  if (app.stripColour(ch) !== before) fail("clearing a chosen colour does not bring TotalMix's back");
}

// --- several channels at once: what is pressed for one is done to all of them
{
  const [a, b, c] = app.state.channels;
  app.togglePicked(a.key); app.togglePicked(b.key);
  if (app.channelsMeant(a).length !== 2 || app.channelsMeant(c).length !== 1) fail("the menu is for the wrong channels");
  app.setFavourite(a, true);
  app.pickedMenuAction("favourite", app.pickedChannels());
  if (app.meterOpts.favourites.slice().sort().join() !== [a.key, b.key].sort().join()) fail(`favourites after one press: ${app.meterOpts.favourites}`);
  app.setOwnColour(app.pickedChannels(), "#abcdef");
  if ([a, b, c].map(app.stripColour).filter((x) => x === "#abcdef").length !== 2) fail("a colour went to the wrong channels");
  app.setOwnColour(app.pickedChannels(), "");
  app.pickedMenuAction("favourite", app.pickedChannels());
  if (app.meterOpts.favourites.length) fail("a second press does not take the favourites off");
  app.clearPicked();
  if (app.channelsMeant(a).length !== 1) fail("the selection was not cleared");
}

// --- a meter goes on below the fader's end, down to -100
{
  const at = [6, 0, -40, -60, -65, -70, -85, -99].map(app.rulerPercent);
  if (at[0] !== 100 || at.some((v, i) => i && v >= at[i - 1]) || at.at(-1) <= 0) fail(`the ruler reads ${at}`);
  if (app.rulerPercent(-65) !== app.METER_FOOT || app.rulerPercent(-200) !== 0) fail("the meter does not go on where the fader ends");
}

// --- the control room block follows TotalMix until channels are chosen for it
{
  const kept = app.state.controls;
  const outs = app.state.channels.filter((c) => c.type === "output"), first = app.state.channels.find((c) => c.type === "input");
  app.state.controls = [...kept, { address: "/controlroom/mainout", value: outs[0].index }, { address: "/controlroom/phones1", value: outs.at(-1).index }, { address: "/controlroom/phones2", value: -1 }];
  if (app.dockKeys().join() !== [outs.at(-1).key, outs[0].key].join()) fail(`the block holds [${app.dockKeys()}]`);
  app.setDocked(first, true);
  if (app.dockKeys().length !== 3 || !app.stripNodes.get(first.key)?.dock) fail("an added channel is not in the block");
  app.moveStrip("input", first.key, outs[0].key, false);
  if (app.dockKeys()[1] !== first.key) fail(`moved within the block: [${app.dockKeys()}]`);
  // Its width is its own, whatever the rows have.
  app.setRowNarrow("input", true);
  if (app.stripIsNarrow(first)) fail("narrowing the inputs narrowed a channel in the control room");
  app.meterOpts.dockNarrow = true;
  app.setRowNarrow("input", false);
  if (!app.stripIsNarrow(first)) fail("the control room cannot be narrowed alone");
  app.meterOpts.dockNarrow = false;
  // Several are dropped at once, then one goes back to its row and one is fixed at its start.
  const ins = [...app.stripNodes.keys()].filter((k) => k !== outs[0].key && k !== outs.at(-1).key).slice(0, 2);
  if (ins.length < 2) fail("the check has too few channels");
  app.setDocked(first, false);
  app.placeStrips("dock", ins, outs[0].key, false);
  if (app.dockKeys().join() !== [outs.at(-1).key, ...ins, outs[0].key].join()) fail(`two dropped in: [${app.dockKeys()}]`);
  app.placeStrips("pinned", [ins[1]]);
  if (app.dockKeys().includes(ins[1]) || !app.stripNodes.get(ins[1])?.pinned) fail("a channel dragged to the fixed ones is not there");
  app.setPinned(app.state.channelsByKey.get(ins[1]), false);
  app.setDocked(first, false);
  if (app.dockKeys().includes(first.key) || app.stripNodes.get(first.key)?.dock) fail("a channel taken out is still in the block");
  app.meterOpts.dock = null;
  app.state.controls = kept;
}

// --- a pinned strip stays, whatever the filters hide
{
  const ch = app.state.channels.at(-1);
  app.setPinned(ch, true);
  app.state.search = "no channel has this name";
  const shown = app.visibleChannels("all").map((c) => c.key);
  if (shown.join() !== ch.key) fail(`a search hides the pinned strip: [${shown}], want [${ch.key}]`);
  if (!app.stripNodes.get(ch.key)?.pinned) fail("the pinned strip is not drawn apart from its row");
  app.state.search = "";
  app.setPinned(ch, false);
  if (app.stripNodes.get(ch.key)?.pinned) fail("an unpinned strip did not go back to its row");
}

// --- the bar stands at its own number on the printed ruler ----------------
{
  const nodes = { lanes: 1, loops: 0, levels: [], texts: [], meter: makeElement(), root: makeElement() };
  const kept = new Map(app.stripNodes);
  app.stripNodes.clear();
  const meters = app.state.meters;
  for (const db of [0, -6, -10, -20, -40]) {
    app.state.meters = { [`out/9${-db}`]: db };
    app.stripNodes.clear();
    app.stripNodes.set(`out/9${-db}`, Object.assign(nodes, { keys: [`out/9${-db}`] }));
    app.paintStripMeters(1);
    const lit = nodes.levels[0] / 1000;
    const line = new RegExp(`\\* ([\\d.]+)\\)"[^>]*>${Math.abs(db)}<`).exec(app.stripScaleMarkup());
    if (!line) fail(`the ruler prints no ${db}`);
    else if (Math.abs(lit - Number(line[1])) > 0.002) fail(`${db} dB lights ${lit.toFixed(3)} of the bar, the ruler has it at ${line[1]}`);
  }
  // Peak, RMS or both, on the one ruler.
  // The mark in RMS mode: the held peak, and before the effects the one TotalMix holds there.
  const key = "out/97", sw = app.state.rms, status = app.state.status;
  app.state.status = { totalmix: { rms_feed: { port: 7009, live: true } } };
  app.state.meters = { [key]: -10 };
  app.stripNodes.clear();
  app.stripNodes.set(key, Object.assign(nodes, { keys: [key] }));
  for (const [mode, bar, soft] of [["peak", -10, -1], ["rms", -20, -1], ["both", -20, -10]]) {
    app.meterOpts.mixerMeters = mode;
    app.state.rms = { [key]: [-20, -10] };
    for (let i = 0; i < 60; i += 1) { app.state.rmsAt = sandbox.performance.now(); app.paintStripMeters(5000 + i * 100); }
    const at = (db) => Math.round(Number(new RegExp(`\\* ([\\d.]+)\\)"[^>]*>${Math.abs(db)}<`).exec(app.stripScaleMarkup())[1]) * 1000);
    const got = [nodes.levels[0], nodes.soft?.[0] ?? -1], want = [at(bar), soft === -1 ? -1 : at(soft)];
    if (got.some((v, i) => Math.abs(v - want[i]) > 3)) fail(`meters on ${mode}: bar and peak at ${got}, want ${want}`);
  }
  app.meterOpts.mixerMeters = "rms";
  const pct = (db) => Math.round(Number(new RegExp(`\\* ([\\d.]+)\\)"[^>]*>${Math.abs(db)}<`).exec(app.stripScaleMarkup())[1]) * 1000);
  const hold = app.state.peakHold;
  app.state.peakHold = true;
  app.paintStripMeters(20000);
  if (Math.abs(nodes.levels[1] - pct(-10)) > 3) fail(`on RMS the held peak is at ${nodes.levels[1]}, want ${pct(-10)}`);
  app.state.pre = { [key]: [-40, -6] };
  app.state.preAt = sandbox.performance.now();
  app.levelsAt("pre", () => app.paintStripMeters(20100), false);
  if (Math.abs(nodes.levels[0] - pct(-40)) > 3 || Math.abs(nodes.levels[1] - pct(-6)) > 3) fail(`before the effects: bar and mark at ${nodes.levels.slice(0, 2)}, want ${pct(-40)},${pct(-6)}`);
  app.state.peakHold = false;
  app.levelsAt("pre", () => app.paintStripMeters(20200), false);
  if (nodes.levels[1] !== -1) fail("with peak hold off there is still a mark");
  app.state.peakHold = hold;
  app.state.pre = {};
  app.meterOpts.mixerMeters = "peak";
  // The balance of a pair is by the RMS, also with peak bars, and a mono channel has none.
  const pair = Object.assign({}, nodes, { keys: ["out/97", "out/98"], lanes: 2, levels: [], texts: [] });
  app.state.meters = { "out/97": -10, "out/98": -10 };
  app.state.rms = { "out/97": [-20, -10], "out/98": [-24, -10] };
  app.state.rmsAt = sandbox.performance.now();
  app.stripNodes.set(key, pair);
  app.meterOpts.mixerBalance = false;
  app.paintStripMeters(21000);
  if (pair.lean !== undefined) fail("switched off, the mixer works out a balance");
  app.meterOpts.mixerBalance = true;
  app.paintStripMeters(21100);
  if (pair.lean !== 4) fail(`a left side 4 dB louder gives a balance of ${pair.lean}`);
  app.stripNodes.set(key, Object.assign(nodes, { keys: [key] }));
  app.paintStripMeters(21200);
  if (nodes.lean !== undefined) fail("a mono channel has a balance");
  app.meterOpts.mixerBalance = false;
  app.state.rms = sw;
  app.state.status = status;
  app.state.meters = meters;
  app.stripNodes.clear();
  for (const [k, v] of kept) app.stripNodes.set(k, v);
}

// --- Trim: one fader, every open send --------------------------------------
{
  const keep = { status: app.state.status, sends: app.state.sends, canWrite: app.state.canWrite, submix: app.state.submix };
  const level = (destination, db) => ({ bus: "pb", source: 0, destination, level: db, pan: 0 });
  const ch = app.state.channelsByKey.get("pb/0"), other = app.state.channelsByKey.get("pb/1");
  app.state.canWrite = true;
  app.state.sends = [level(0, -10), level(2, -4), level(4, -300), level(6, -65)];
  app.meterOpts.trimmed = ["pb/0"];
  app.state.status = { totalmix: { enabled: true, online: true } };
  if (app.trimOn(ch)) fail("Trim is on without the Network Remote port");
  app.state.status.totalmix.rms_feed = { port: 7009, live: true };
  if (!app.trimOn(ch) || app.trimOn(other) || app.trimOn(app.state.channelsByKey.get("out/0"))) fail("Trim is on for the wrong channels");
  if (app.trimTop("pb/0") !== -4 || app.openSendsOf("pb/0").length !== 2) fail(`the fader stands at ${app.trimTop("pb/0")}, not at the highest open send`);
  app.state.submix = 0;
  const marks = app.trimMarks(ch);
  if (marks.length !== 2 || !marks[0][1] || marks[1][1]) fail(`the marks are ${JSON.stringify(marks)}`);

  // The outputs it moves are marked, and only those.
  const marked = () => ["out/0", "out/1", "out/2"].filter((key) => strip(key)?.root.dataset.trimmed === "1").join();
  app.paintTrimmedOutputs();
  const fed = ["out/0", "out/1", "out/2"].filter((key) => strip(key) && ["out/0", "out/2"].includes(key)).join();
  if (app.trimShown() !== ch || !fed || marked() !== fed) fail(`Trim marks ${marked() || "no output"}, not ${fed}`);
  app.meterOpts.trimmed = ["pb/0", "pb/1"];
  app.paintTrimmedOutputs();
  if (marked()) fail("with two channels on Trim, outputs are marked before either is chosen");
  app.meterOpts.trimmed = ["pb/0"];

  const answers = sandbox.fetch;
  let refuse = false;
  sandbox.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (String(url) !== "/api/totalmix/trim") return answers(url, opts);
    calls.push({ url: String(url), body, step: opts.headers?.["X-RMEdiy-Step"] });
    if (refuse) return { ok: false, status: 409, text: async () => '{"error":"no"}' };
    // Output 2 is set to No Trim.
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, sends: { 0: -10 + body.by, 2: -4 } }) };
  };
  const from = calls.length;
  await app.queueTrim(ch, -6, 1000);
  await app.queueTrim(ch, -9, 1100);
  const sent = calls.slice(from).filter((c) => c.url === "/api/totalmix/trim");
  if (sent.map((c) => c.body.by).join() !== "-2,-5") fail(`a drag sent ${sent.map((c) => c.body.by).join()}, not how far it is from its start`);
  if (!sent[0].step || sent[0].step !== sent[1].step || sent[0].body.drag !== sent[0].step) fail("one drag is not one step to undo");
  if (app.state.sends[0].level !== -15 || app.state.sends[1].level !== -4) fail("the sends do not show what TotalMix answered");
  // Reported by TotalMix before our own answer: the marks must not count that twice.
  app.endTrimDrag();
  app.queueTrim(ch, -12, 5000);
  const early = app.trimMarks(ch, -12);
  app.state.sends[0].level -= 8;
  if (JSON.stringify(app.trimMarks(ch, -12)) !== JSON.stringify(early)) fail("the marks jump when TotalMix's report comes before the answer");
  await settle();
  Object.assign(app.state.sends[0], { level: -15 });
  app.state.pending.delete("pb/0");
  if (app.state.sends[2].level !== -300) fail("a closed send was opened");
  refuse = true;
  app.endTrimDrag();
  await app.queueTrim(ch, -20, 9000);
  if (app.state.sends[0].level !== -15 || app.state.pending.has("pb/0")) fail("a refused trim is shown as done");
  if (calls.findLast((c) => c.url === "/api/totalmix/trim").body.drag === sent[0].step) fail("a new drag goes on with the old one");
  sandbox.fetch = answers;

  // Off for one channel while all are on: the others stay.
  app.meterOpts.trimAll = true;
  app.toggleTrim(ch);
  if (app.trimOn(ch) || !app.trimOn(other)) fail("switching one channel off changed the others");
  Object.assign(app.meterOpts, { trimAll: false, trimmed: [] });
  Object.assign(app.state, keep);
}

// --- the wheel on a knob, effects from one channel to another, a matrix label ---
{
  const knob = (unit, min, max, step, value) => ({ min, max, step, value, dispatchEvent() {}, closest: () => ({ dataset: { unit } }) });
  for (const [k, up, fine, want] of [[knob("dB", -20, 20, 0.5, 0), 1, false, 0.5], [knob("dB", -20, 20, 0.5, 20), 1, false, 20],
    [knob("Hz", 20, 20000, 1, 20), 1, true, 21], [knob("", 0.4, 9.9, 0.1, 1), -1, true, 0.9]]) {
    app.turnKnob(k, up, fine);
    if (Number(k.value) !== want) fail(`the wheel turned a knob to ${k.value}, want ${want}`);
  }
  app.handleFrame({ type: "controls", data: [
    { address: "/input/0/eq/enable", value: 1 }, { address: "/output/0/eq/enable", value: 0 },
    { address: "/input/0/dynamics/expthres", value: -99 }, { address: "/output/0/dynamics/expthres", value: -70 },
    { address: "/input/0/autolevel/enable", value: 1 }, { address: "/input/0/gain", value: 12 }, { address: "/output/0/gain", value: 0 },
    { address: "/input/0/phase", value: 0 }] });
  const got = app.fxPasteWrites(app.state.channelsByKey.get("in/0"), app.state.channelsByKey.get("out/0"))
    .map((w) => `${w.address}=${w.value}`).join(" ");
  if (got !== "/output/0/eq/enable=1 /output/0/dynamics/expthres=-99") fail(`pasting effects writes "${got}"`);
  const th = { dataset: { key: "in/0" }, closest: () => th };
  const click = async (type, keys = {}) => { calls.length = 0; app.clickMatrixLabel({ type, target: th, ...keys }); await settle(); };
  await click("click");
  if (calls.length) fail("a plain click on a matrix label changed something");
  await click("click", { ctrlKey: true });
  if (!calls.some((c) => /\/mute$/.test(c.url))) fail("Ctrl+click on a matrix label did not mute the line");
  await click("click", { shiftKey: true });
  if (!calls.some((c) => c.body?.address === "/input/0/phase" && c.body.value === 1)) fail("Shift+click on a matrix label did not turn the phase");
}

// --- opening a channel's page redraws the channels and keeps the marks ---
{
  // The browser makes new nodes here; the stub hands back the old ones, so they are cleared.
  const marks = app.stripNodes.get("out/0").root.dataset;
  const clear = () => { delete marks.selected; delete marks.submixable; };
  app.state.sends = [{ source: 0, input: true, destination: 0, level: 0 }];
  app.selectSubmix(0);
  clear();
  app.openChannelEditor("in/0", "eq");
  if (marks.selected !== "1" || marks.submixable !== "1") fail("opening a channel's page took the mark off the selected output");
  clear();
  app.closeChannelEditor();
  if (marks.selected !== "1") fail("closing a channel's page took the mark off the selected output");
}

if (failures.length) {
  failures.forEach((f) => console.error("  FAIL " + f));
  process.exit(1);
}
console.log("mixer controls check passed: no rebuild on a value, mute and solo both ways, switches, submix faders, drag-only knobs, a wired channel panel, aria-pressed on the switches, submix copy and undo, groups follow the desk");
