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
import { readFileSync } from "node:fs";
import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const failures = sandboxFailures;
const fail = (msg) => failures.push(msg);
const { app, sandbox, document, byId, makeElement } = makeSandbox(
  ["state", "handleFrame", "stripNodes", "selectSubmix", "updateStripValues",
    "submixCopyWrites", "submixUndoFor"]);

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
        el.min = pan ? "-1" : "-65";
        el.max = pan ? "1" : "6";
        el.step = pan ? "0.02" : "0.5";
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
  const m = typeof sel === "string" && sel.match(/^\.strip\[data-key="(.+)"\]$/);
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

// --- 1. a value is not a rebuild -----------------------------------------
let before = rebuilds;
const faderNode = strip("in/0").fader;
for (let i = 0; i < 5; i += 1) {
  app.handleFrame({ type: "channels", data: frameOf({ "in/1": { level: -20 + i, mute: i % 2 === 1 } }) });
}
if (rebuilds !== before) fail(`five value-only channels frames rebuilt the strips ${rebuilds - before} times`);
if (strip("in/0").fader !== faderNode) fail("a value-only frame replaced the fader node under the pointer");
if (Number(strip("in/1").fader.value) !== -16) {
  fail(`a value-only frame did not reach the fader: it reads ${strip("in/1").fader.value}, want -16`);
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
app.state.controls = [{ address: "/input/0/phase", value: 0 }];
const toggle = makeElement();
toggle.dataset.toggle = "/input/0/phase";
toggle.dataset.on = "";
toggle.closest = (q) => (q === "button[data-toggle]" ? toggle : q === ".strip" ? strip("in/0").root : null);
send("click", toggle);
await settle();
if (writes("/api/console/error").length) {
  fail(`a strip switch reported an error: ${JSON.stringify(writes("/api/console/error")[0].body)}`);
}
if (app.state.controls[0].value !== 1) fail("a strip switch did not reach the mirror");

// --- 4. a fader is the chosen submix's send ------------------------------
const drag = (key, value) => {
  const node = strip(key).fader;
  node.value = String(value);
  send("input", node);
};
calls.length = 0;
drag("in/0", -20);
await settle();
if (!writes("/api/totalmix/channel/1/level").length) fail("with no submix, an input fader did not write its channel");

app.state.sends = [{ bus: "in", source: 0, destination: 1, level: -6, pan: 0.5 }];
app.selectSubmix(1);
if (Number(strip("in/0").fader.value) !== -6) {
  fail(`choosing a submix left in/0's fader at ${strip("in/0").fader.value}, want its send of -6`);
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
if (Number(strip("pb/1").fader.value) > -64) fail("a source with no send into the submix shows a level");
app.selectSubmix(1);
if (Number(strip("in/0").fader.value) !== -10) fail("clearing the submix did not put the channel's own level back");

// --- a click does not move a fader; a drag does --------------------------
/* A range input jumps to wherever you press, so before this a stray click
 * on a knob threw the pan hard over and a stray click on a fader slammed
 * the level - a write to the desk from a gesture nobody meant as one, and
 * one you find out about by ear. TotalMix moves neither on a click. */
app.selectSubmix(null);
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
  const src = readFileSync(new URL("../web_static/app.js", import.meta.url), "utf8");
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

// --- a submix copy takes the mix and nothing else, and can be undone -------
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
  const undo = "/mix/in/0/1/fader=-20 /mix/in/0/1/balpan=0 /mix/pb/1/1/fader=-3";
  if (flat(app.submixUndoFor(copy)) !== undo) {
    fail(`undoing it would write [${flat(app.submixUndoFor(copy))}], want [${undo}]`);
  }
}

if (failures.length) {
  failures.forEach((f) => console.error("  FAIL " + f));
  process.exit(1);
}
console.log("mixer controls check passed: no rebuild on a value, mute and solo both ways, switches, submix faders, drag-only knobs, a wired channel panel, aria-pressed on the switches, submix copy and undo");
