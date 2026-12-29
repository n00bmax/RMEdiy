/* Headless smoke test for the web console.
 *
 * `node --check` only proves app.js parses. It does not prove the functions
 * exist: an edit that updated four call sites but failed to insert the
 * function they call left the console throwing
 * "ReferenceError: ballistic is not defined" on every animation frame, while
 * every API endpoint answered perfectly and every Go test passed.
 *
 * So this stubs just enough of a browser to load app.js for real, feeds it the
 * frames the server actually sends, and drives each view's paint path. Any
 * ReferenceError, TypeError or thrown exception fails the run.
 *
 *   node tools/console-smoke.mjs
 */

import { html, source } from "./lib/console-source.mjs";
import vm from "node:vm";
import { makeStyle } from "./lib/sandbox.mjs";

const failures = [];
const fail = (where, error) => failures.push(`${where}: ${error && error.stack ? error.stack.split("\n")[0] : error}`);

/* A DOM element stub that tolerates whatever app.js does to it. Anything not
 * explicitly modelled returns another stub, so unmodelled calls are harmless
 * while real mistakes - calling something that does not exist at all - still
 * throw. */
function makeElement(id = "") {
  const children = [];
  const element = {
    id,
    tagName: "DIV",
    dataset: {},
    style: makeStyle(),
    classList: {
      _set: new Set(),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      toggle(c, on) { on ? this._set.add(c) : this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    textContent: "",
    value: "",
    checked: false,
    hidden: false,
    disabled: false,
    isConnected: true,
    children,
    options: [],
    selectedIndex: 0,
    clientWidth: 900,
    clientHeight: 400,
    width: 900,
    height: 400,
    addEventListener() {},
    removeEventListener() {},
    append(...kids) { children.push(...kids); },
    appendChild(kid) { children.push(kid); return kid; },
    replaceWith() {},
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    closest() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 400 }; },
    setPointerCapture() {},
    releasePointerCapture() {},
    getContext() { return canvasContext; },
    querySelector(sel) { return lookup(sel); },
    querySelectorAll() { return []; },
    // A canvas asks its parent for the width to size itself to.
    get parentElement() { return this._parent || (this._parent = makeElement()); },
    get nextElementSibling() { return makeElement(); },
    get previousElementSibling() { return makeElement(); },
    get innerHTML() { return this._html || ""; },
    set innerHTML(v) { this._html = v; },
  };
  return element;
}

const canvasContext = new Proxy({
  canvas: { width: 900, height: 400 },
  createLinearGradient: () => ({ addColorStop() {} }),
  measureText: () => ({ width: 10 }),
  getImageData: () => ({ data: [] }),
}, {
  get(target, prop) {
    if (prop in target) return target[prop];
    return () => {};
  },
  set() { return true; },
});

// Every id the markup declares, so querySelector("#x") finds something real.
const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
const byId = new Map(ids.map((id) => [id, makeElement(id)]));
byId.get("monitor-template").content = { firstElementChild: { cloneNode: () => makeElement() } };

function lookup(selector) {
  if (typeof selector !== "string") return null;
  const id = selector.match(/^#([A-Za-z0-9_-]+)$/);
  if (id) return byId.get(id[1]) || null;
  return makeElement();
}

const documentStub = {
  documentElement: makeElement("html"),
  body: makeElement("body"),
  activeElement: null,
  createElement: (tag) => {
    const el = makeElement();
    el.tagName = String(tag).toUpperCase();
    return el;
  },
  querySelector: lookup,
  querySelectorAll: (selector) => {
    // Class selectors used by the renderers return a small, realistic set.
    if (/^\.(tab|view)$/.test(selector) || selector.includes("button")) {
      return [makeElement(), makeElement()];
    }
    return [];
  },
  addEventListener() {},
};

let frameCount = 0;
const sandbox = {
  URLSearchParams,
  URL,
  document: documentStub,
  window: {
    addEventListener() {},
    devicePixelRatio: 1,
    location: { protocol: "http:", host: "127.0.0.1:3333", pathname: "/", search: "", hash: "", href: "http://127.0.0.1:3333/" },
  },
  location: { protocol: "http:", host: "127.0.0.1:3333", pathname: "/", search: "", hash: "", href: "http://127.0.0.1:3333/" },
  navigator: { userAgent: "smoke" },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  performance: { now: () => Date.now() },
  CSS: { escape: (s) => String(s).replace(/[^\w-]/g, "\\$&") },
  console,
  // The paint loop is driven manually below rather than free-running.
  requestAnimationFrame: (fn) => { if (frameCount < 1) { frameCount += 1; fn(performance.now()); } return 1; },
  cancelAnimationFrame() {},
  setTimeout: () => 0,
  clearTimeout() {},
  setInterval: () => 0,
  clearInterval() {},
  fetch: async () => ({ ok: true, status: 200, text: async () => "{}" }),
  WebSocket: class { constructor() { this.readyState = 0; } addEventListener() {} close() {} send() {} },
  getComputedStyle: () => ({ getPropertyValue: () => "#00e5ff" }),
};
sandbox.globalThis = sandbox;
sandbox.window.document = documentStub;

const context = vm.createContext(sandbox);

/* Top-level `const` and `let` are lexical bindings, not properties of the
 * context, so the harness cannot reach `state` without asking for it. This
 * epilogue runs in the same scope as the script and hands the internals out. */
const EXPORTS = ["state", "handleFrame", "frame", "renderStatus", "renderControls",
  "overviewMonitor",
  "buildStrips", "renderOverviewMeters", "updateADIValues", "meterPercent", "ballistic",
  "renderDeviceQuick", "initRegionPicker", "drawRegion", "markSource", "clampRegion",
  "getConfigValue", "setConfigValue",
  "paintSurround", "initSurround", "setMeterStyle", "hostWidth", "theme", "drawDorrough", "drawFace", "paintSignalVU", "dorroughPeak", "surroundLevels", "vuBallistic", "drawVU", "drawDigital",
  "renderDevice", "openDevice", "buildSubmixOptions", "applySubmixHighlight", "stripColour",
  "meterOpts", "meterGrid", "autoFloor", "meterFloor", "loadMeterOpts", "saveMeterOpts",
  "signalCells", "channelGroups", "resolveLevel", "barLanes"];
const epilogue = `\nglobalThis.__app = { ${EXPORTS.map((n) => `${n}: typeof ${n} === "undefined" ? undefined : ${n}`).join(", ")} };`;

try {
  vm.runInContext(source + epilogue, context, { filename: "app.js" });
} catch (error) {
  fail("loading app.js", error);
}

const app = context.__app || {};

// Anything the console relies on but never defined is the failure that
// started this: four call sites and no function.
for (const name of EXPORTS) {
  if (app[name] === undefined) fail(`identifier "${name}"`, "is not defined in app.js");
}

/* Frames exactly as the server sends them, including the shapes that have
 * caused trouble: classic stereo meter keys, a device-reported name, a
 * matrix send, and a mode mismatch. */
const channels = [
  { id: 0, key: "in/0", name: "Front L (AV", type: "input", bus: "in", index: 0, level: -12, pan: 0, mute: false, solo: false, color: 3 },
  { id: 1, key: "in/1", name: "Front R (AV", type: "input", bus: "in", index: 1, level: -12, pan: 0, mute: true, solo: false, color: 3 },
  { id: 500, key: "pb/0", name: "Playback 1", type: "playback", bus: "pb", index: 0, level: 0, pan: -1, mute: false, solo: false },
  { id: 1000, key: "out/0", name: "Main", type: "output", bus: "out", index: 0, level: -6, pan: 0, mute: false, solo: false, color: 6 },
];

const frames = [
  { type: "status", data: {
      adi: { name: "ADI-2 PRO", midi_port_in: 5, midi_port_out: 6, status_loaded: true, parameter_sets: 12 },
      totalmix: { enabled: true, online: true, mode: "global", observed_mode: "global", host: "127.0.0.1", port: 7001, listen_port: 9001, meters: true, master: -14.5, device: "Fireface UFX+ (1)" },
      meter_sync: { enabled: false, available: true, refresh_rate: 500, detected: { hex: "#ff7686" }, mapped_name: "Orange" },
      server: { port: "3333", auth: true, clients: 1 },
      auth: { mode: "apikey" },
  } },
  { type: "channels", data: channels },
  { type: "sends", data: [
      { bus: "in", source: 0, destination: 0, level: 0, pan: 0, solo: false, group_flags: 0 },
      { bus: "pb", source: 0, destination: 0, level: -300, pan: -1, solo: false, group_flags: 0 },
  ] },
  { type: "controls", data: [{ address: "/input/0/name", value: "Front L (AV", type: "string", matched: "name 0" }] },
  { type: "adi", data: { 3: { 12: -145, 15: 0 }, 12: { 33: 3 } } },
  // Global dB keys and classic L/R keys, which are scaled differently.
  { type: "meters", data: { "in/0": -22.5, "in/1": -99, "pb/0": -6, "out/0": -0.1, "out/0L": -3, "out/0R": -4 } },
];

// A device for the detail view to render, as /api/devices returns it.
if (app.state) {
  app.state.devices = [
    { id: "adi2", kind: "adi2", name: "ADI-2 PRO", model: "ADI-2 PRO", transport: "MIDI in 5 / out 6", status: "sync", online: true, detail: "12 parameter sets" },
    { id: "totalmix-1", primary: true, kind: "totalmix", name: "Fireface UFX+ (1)", model: "Fireface UFX+", transport: "OSC", status: "global", online: true, detail: "190 channels",
      extra: { mode: "global", observed_mode: "global", host: "127.0.0.1", port: 7001, listen_port: 9001, parse_errors: 0, master: -14.5, reported: { dsp: 4 } } },
    { id: "madi-99-0", kind: "madi", name: "ADI-6432", model: "ADI-6432", transport: "MIDI on UFX+ Midi Port 3", status: "found", online: true, detail: "device id 0" },
  ];
  app.state.madi = { devices: [{ model: "ADI-6432", model_id: 99, device_id: 0, port_name: "UFX+ Midi Port 3 2",
    first_seen: new Date().toISOString(), parameters: { 0: 80, 1: 52, 2: 52, 4: 18, 5: 15, 7: 4, 9: 8 } }] };
  app.state.deviceId = "madi-99-0";
}

const handleFrame = app.handleFrame;
if (typeof handleFrame !== "function") {
  fail("handleFrame", "not defined");
} else {
  for (const frame of frames) {
    try { handleFrame(frame); } catch (error) { fail(`handleFrame(${frame.type})`, error); }
  }
}

try {
  const { state, overviewMonitor } = app;
  const original = { status: state.status, controls: state.controls };
  const clock = byId.get("monitor-clock"), snapshot = byId.get("monitor-snapshot");
  state.status = { adi: { device_status: { seen: true, io: { rate: "96 kHz", clock: "AES" } } },
    totalmix: { online: true } };
  state.controls = [{ address: "/snapshot/load/4", value: 3 }];
  overviewMonitor.updateContext(true);
  if (clock.hidden || !clock.textContent.includes("96 kHz") || snapshot.hidden ||
      snapshot.textContent !== "Snapshot 4 · modified") throw Error("missing device context");
  overviewMonitor.updateContext(false);
  if (!clock.hidden || !snapshot.hidden) throw Error("stale device context");
  state.status.adi.device_status.seen = false;
  state.controls = [{ address: "/snapshot/load/4", value: 0 }];
  overviewMonitor.updateContext(true);
  if (!clock.hidden || !snapshot.hidden) throw Error("unreported device context");
  Object.assign(state, original);
} catch (error) { fail("Overview context", error); }

// Pin the DAC and the desk at once. A different upstream pair for the
// DAC must leave both the desk's meter keys and its write target alone.
try {
  const { state, overviewMonitor } = app;
  const { model: monitor, update: updateMonitor, value: monitorValue, key: monitorKey } = overviewMonitor;
  const original = { adiModel: state.adiModel, controls: state.controls, channels: state.channels };
  state.channels = [...state.channels, { ...state.channels.find((c) => c.key === "out/0"), id: 1001, key: "out/1", name: "Output 2", index: 1 }];
  state.adiModel = { sections: [{ address: 3, name: "Line Out" }],
    params: { 3: [{ address: 3, index: 12, name: "Volume", min: -114.5, max: 6, step: 0.5, scale: 10 }] } };
  state.controls = [{ address: "/controlroom/mainout", value: 0 }, { address: "/output/0/stereo", value: 1 }];
  updateMonitor();
  const [dac, desk] = monitor.cards;
  if (monitor.layout !== "grouped" || monitor.cards.length !== 2 ||
      dac.cells.length !== 0 || !dac.unfed || desk.cells.length !== 2 || dac.canvas === desk.canvas ||
      monitorValue(dac.target, "volume") !== -14.5 ||
      monitorValue(desk.target, "volume") !== -6 || monitorKey(dac.target, "volume") === monitorKey(desk.target, "volume")) {
    throw Error("independent monitor readouts");
  }
  // Wiring is asked, never guessed: a DAC shows a level only once told its source.
  monitor.feeds[dac.target.id] = "ch:out/0";
  updateMonitor();
  if (!dac.cells.length || dac.unfed || dac.cells[0].keys[0] !== "out/0") throw Error("chosen meter source not used");
  monitor.feeds[dac.target.id] = "removed";
  updateMonitor();
  if (dac.cells.length || desk.cells.map(c => c.keys[0]).join() !== "out/0,out/1") {
    throw Error("meter source leaked between outputs");
  }
  monitor.layout = "split";
  updateMonitor();
  if (monitor.cards[0] === dac || monitor.cards[0].cells.length || monitor.cards[1].cells.length !== 2) {
    throw Error("switching layout did not preserve the selected meter sources");
  }
  monitor.layout = "grouped";
  monitor.selected = [desk.target.id];
  updateMonitor();
  if (monitor.cards.length !== 1 || monitor.cards[0].target.output.id !== 1000) throw Error("wrong pinned output");
  // Any channel can have a control, and it shows and names itself.
  monitor.selected = state.channels.map((c) => "ch:" + c.key);
  updateMonitor();
  if (!monitor.cards.length) throw Error("no channel controls");
  for (const { target, cells } of monitor.cards) {
    if (cells[0]?.keys[0] !== target.channel) throw Error(target.channel + " shows another channel's level");
  }
  // Undo takes back the last change: a drag as one, and each control its own.
  const mayWrite = state.canWrite;
  state.canWrite = true;
  monitor.selected = ["adi:3", "tm:" + state.devices.find((d) => d.kind === "totalmix" && d.primary).id];
  updateMonitor();
  const [unit, main] = monitor.cards;
  for (const card of [unit, main]) card.input.isConnected = true;
  const sent = (card, field) => state.pending.get(monitorKey(card.target, field));
  for (const db of [-15, -15.5, -16]) overviewMonitor.write(unit, "volume", db);
  overviewMonitor.write(main, "volume", -9);
  overviewMonitor.undo();
  if (sent(main, "volume") !== -6 || sent(unit, "volume") !== -16) throw Error("undo did not take back the last change alone");
  overviewMonitor.undo();
  if (sent(unit, "volume") !== -14.5) throw Error(`undo of a drag sent ${sent(unit, "volume")}, not where it began`);
  // A large rise is confirmed, also when it is an undo.
  overviewMonitor.write(main, "volume", -40);
  overviewMonitor.undo();
  if (sent(main, "volume") !== -40) throw Error("undo raised the volume by 34 dB without asking");
  overviewMonitor.undo();
  if (sent(main, "volume") !== -6) throw Error("a confirmed undo was not sent");
  state.canWrite = mayWrite;
  state.pending.clear();
  // A source belongs to one interface, by its id. An older note has its name.
  const desk0 = state.devices.find((d) => d.kind === "totalmix" && d.primary);
  const keptDevices = state.devices;
  monitor.selected = ["adi:3"];
  monitor.feeds["adi:3"] = "ch:out/0";
  const fed = (on) => { monitor.feedOn["adi:3"] = on; updateMonitor(); return monitor.cards[0].cells.length > 0; };
  if (!fed(desk0.name) || monitor.feedOn["adi:3"] !== desk0.id) throw Error("a source kept by name was not carried over");
  state.devices = [...keptDevices, { ...desk0, id: "second", primary: false }];
  if (fed(desk0.name)) throw Error("a name two interfaces share was taken for one of them");
  if (fed("second") || !fed(desk0.id)) throw Error("a source followed the wrong interface");
  // The main out of a second desk has one meter when it is mono, two when not.
  const out = { ...state.channels.find((c) => c.key === "out/0") };
  const meters = (stereo) => {
    overviewMonitor.setPairs({ second: { online: true, output: out, stereo } });
    updateMonitor();
    return overviewMonitor.targets().find((t) => t.id === "tm:second").keys.length;
  };
  if (meters(false) !== 1 || meters(true) !== 2 || meters(undefined) !== 2) throw Error("second desk's main meters");
  overviewMonitor.setPairs({});
  state.devices = keptDevices;
  monitor.feedOn = {};
  Object.assign(state, original);
  monitor.selected = null;
  monitor.feeds = {};
  updateMonitor();
} catch (error) { fail("Overview monitors", error); }

// Drive every view's paint path, which is where the missing function hid.
const views = ["overview", "mixer", "meters", "surround", "eq", "osc", "setup", "device"];
for (const view of views) {
  try {
    app.state.view = view;
    Object.keys(app.state.dirty).forEach((k) => { app.state.dirty[k] = true; });
    frameCount = 0;
    app.frame(performance.now());
    // A second frame exercises the ballistics decay path.
    frameCount = 0;
    app.frame(performance.now() + 16);
  } catch (error) {
    fail(`frame while on "${view}"`, error);
  }
}

// Both meter faces. The analogue face is a separate canvas path, so a view
// painted only in its default style leaves half the renderer untested - the
// analogue Main Out meter would have shipped unexercised.
for (const style of ["analogue", "dorrough", "digital"]) {
  try {
    app.setMeterStyle(style);
    if (app.state.meterStyle !== style) {
      fail(`setMeterStyle("${style}")`, `state.meterStyle is "${app.state.meterStyle}"`);
    }
    for (const view of ["overview", "surround"]) {
      app.state.view = view;
      Object.keys(app.state.dirty).forEach((k) => { app.state.dirty[k] = true; });
      frameCount = 0;
      app.frame(performance.now());
      frameCount = 0;
      app.frame(performance.now() + 16);
    }
  } catch (error) {
    fail(`painting in "${style}" style`, error);
  }
}

/* The meter settings change which branch each face takes, so every
 * combination gets painted. Upright digital in particular has no DOM form at
 * all - it routes through the canvas wall - so a run in the default
 * orientation never touches drawDigitalV from the Signal panel, and auto
 * scale replaces the floor every face reads. */
let optCombos = 0;
for (const orientation of ["horizontal", "vertical"]) {
  for (const autoScale of [false, true]) {
    for (const readout of [true, false]) {
      for (const style of ["digital", "analogue", "dorrough"]) {
        app.meterOpts.orientation = orientation;
        app.meterOpts.autoScale = autoScale;
        app.meterOpts.readout = readout;
        try {
          app.setMeterStyle(style);
          for (const view of ["overview", "surround", "meters"]) {
            app.state.view = view;
            Object.keys(app.state.dirty).forEach((k) => { app.state.dirty[k] = true; });
            frameCount = 0;
            app.frame(performance.now());
            frameCount = 0;
            app.frame(performance.now() + 16);
          }
          optCombos += 1;
        } catch (error) {
          fail(`painting ${style}/${orientation} autoScale=${autoScale} readout=${readout}`, error);
        }
      }
    }
  }
}
// Column overrides change the cell geometry, which is its own branch.
for (const columns of [0, 1, 2, 4, 8]) {
  app.meterOpts.columns = columns;
  try {
    for (const style of ["digital", "dorrough"]) {
      app.setMeterStyle(style);
      app.state.view = "surround";
      Object.keys(app.state.dirty).forEach((k) => { app.state.dirty[k] = true; });
      frameCount = 0;
      app.frame(performance.now());
    }
  } catch (error) {
    fail(`painting with columns=${columns}`, error);
  }
}
app.meterOpts.columns = 0;
app.meterOpts.orientation = "horizontal";
app.meterOpts.autoScale = false;
app.meterOpts.readout = true;

// Renderers called directly by event handlers rather than the paint loop.
for (const name of ["renderStatus", "renderControls", "buildStrips", "renderOverviewMeters",
  "updateADIValues", "renderDevice", "buildSubmixOptions", "applySubmixHighlight"]) {
  const fn = app[name];
  if (typeof fn !== "function") { fail(name, "not defined"); continue; }
  try { fn(); } catch (error) { fail(name, error); }
}

if (failures.length) {
  console.error(`console smoke test FAILED (${failures.length}):`);
  for (const line of failures) console.error("  " + line);
  process.exit(1);
}
console.log(`console smoke test passed: ${views.length} views painted, ${frames.length} frame types handled, ${optCombos} meter-option combinations`);

/* A stereo pair is one cell holding two mono meters, the way TotalMix draws
 * it. The canvas faces used to walk the raw channel list, so "Spotify" and
 * "Playback 64" came out as two separate faces while the mixer strips showed
 * the single strip they really are. */
{
  const app = sandbox.__app;
  if (!app.signalCells || !app.barLanes) {
    fail("stereo cells", "signalCells/barLanes are not exported - renamed or removed?");
  } else {
    app.state.channels = [
      { key: "pb/62", bus: "pb", type: "playback", index: 62, name: "Spotify" },
      { key: "pb/63", bus: "pb", type: "playback", index: 63, name: "Playback 64" },
      { key: "out/0", bus: "out", type: "output", index: 0, name: "Front L" },
      { key: "out/1", bus: "out", type: "output", index: 1, name: "Front R" },
    ];
    app.state.channelsByKey = new Map(app.state.channels.map((c) => [c.key, c]));
    // The matrix addresses a stereo pair only at its even index; two monos are
    // each addressed. That is the whole stereo signal - there is no flag.
    app.state.sends = [
      { bus: "pb", source: 62, destination: 0, fader: -3 },
      { bus: "out", source: 0, destination: 0, fader: 0 },
      { bus: "out", source: 1, destination: 1, fader: 0 },
    ];
    app.meterOpts.stereo = true;
    app.meterOpts.pairOverrides = {};

    const cells = app.signalCells(app.state.channels);
    const spotify = cells.find((c) => c.keys.includes("pb/62"));
    if (!spotify) {
      fail("stereo cells", "Spotify produced no cell");
    } else if (spotify.keys.length !== 2) {
      fail("stereo cells",
        `Spotify should be one cell of two keys, got ${spotify.keys.length}: ${spotify.keys}`);
    } else if (cells.some((c) => c.keys.length === 1 && c.keys[0] === "pb/63")) {
      fail("stereo cells", "Playback 64 was drawn as its own cell as well as inside the pair");
    }
    // Front L and Front R are discrete speaker feeds: two cells, not one.
    const fronts = cells.filter((c) => c.keys.some((k) => k === "out/0" || k === "out/1"));
    if (fronts.length !== 2) {
      fail("stereo cells", `Front L/R are two mono feeds but produced ${fronts.length} cell(s)`);
    }

    const lanes = app.barLanes(10, 30, 2);
    if (lanes.length !== 2 || lanes[0].start >= lanes[1].start ||
        lanes[0].start + lanes[0].extent > lanes[1].start) {
      fail("stereo cells", `barLanes produced overlapping or unordered lanes: ${JSON.stringify(lanes)}`);
    }
  }
}

if (failures.length) {
  console.error(`console smoke FAILED (${failures.length}):`);
  failures.forEach((f) => console.error("  - " + f));
  process.exit(1);
}
