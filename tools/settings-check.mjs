/* Does the meter settings sheet actually do anything?
 *
 * console-smoke loads app.js and paints every view, but its element stub has
 * `addEventListener() {}` - a no-op - and it never calls `wire()`. So every
 * control in the settings sheet was unverified: the ids matched, the handlers
 * were written, the functions existed, and nothing proved a click reached
 * them. A sheet whose controls are inert looks exactly like a sheet that is
 * wired correctly until someone opens it.
 *
 * This harness records listeners, fires them, and asserts the model moved.
 *
 *   node tools/settings-check.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "web_static");
const html = readFileSync(join(root, "index.html"), "utf8");
const source = readFileSync(join(root, "app.js"), "utf8");

const failures = [];
const PENDING_TOOLBARS = [];
const fail = (msg) => failures.push(msg);

function makeElement(id = "") {
  const listeners = new Map();
  const element = {
    id,
    tagName: "DIV",
    dataset: {},
    _listeners: listeners,
    _modalOpens: 0,
    style: new Proxy({}, { get: () => "", set: () => true }),
    classList: {
      _set: new Set(),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      toggle(c, on) { on ? this._set.add(c) : this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    textContent: "", innerHTML: "",
    value: "", checked: false, hidden: false, disabled: false,
    isConnected: true, children: [], options: [], selectedIndex: 0,
    clientWidth: 900, clientHeight: 400, width: 900, height: 400,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
      return true;
    },
    // Model the real contract: showModal() sets .open, and calling it on an
    // already-open dialog throws InvalidStateError. A stub that merely counts
    // calls lets a handler "pass" while the dialog never actually opens.
    open: false,
    showModal() {
      if (element.open) {
        const err = new Error("InvalidStateError");
        err.name = "InvalidStateError";
        throw err;
      }
      element.open = true;
      element._modalOpens += 1;
    },
    close() { element.open = false; },
    append() {}, appendChild() {}, remove() {}, insertAdjacentHTML() {},
    setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
    focus() {}, blur() {}, scrollIntoView() {}, click() {
      element.dispatchEvent({ type: "click", target: element });
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 400, right: 900, bottom: 400 }),
    closest() { return null; },
    querySelector: () => null,
    querySelectorAll: () => [],
    getContext: () => ctx2d,
  };
  element._parent = null;
  Object.defineProperty(element, "parentElement", {
    get() {
      if (!element._parent) {
        element._parent = { clientWidth: 900, clientHeight: 400, dataset: {}, style: new Proxy({}, { get: () => "", set: () => true }), classList: element.classList };
      }
      return element._parent;
    },
  });
  return element;
}

const ctx2d = new Proxy({}, {
  get: (_t, k) => {
    if (k === "measureText") return () => ({ width: 12 });
    if (k === "canvas") return { width: 900, height: 400 };
    if (k === "createLinearGradient") return () => ({ addColorStop() {} });
    return () => {};
  },
  set: () => true,
});

const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
const byId = new Map(ids.map((id) => [id, makeElement(id)]));
const $ = (id) => byId.get(id);

const HARNESS_BUILD = "aaaabbbbcccc";

function lookup(selector) {
  if (typeof selector !== "string") return null;
  const ctl = selector.match(/^\[data-ctl="(.+)"\]$/);
  // CSS.escape backslash-escapes every / in an OSC address, and a real
  // querySelector resolves that before matching. A stub that did not would
  // report "not found" for a control that is plainly there.
  if (ctl) return ctlNodes.get(ctl[1].replace(/\\(.)/g, "$1")) || null;
  const m = selector.match(/^#([A-Za-z0-9_-]+)$/);
  if (m) return byId.get(m[1]) || null;
  // app.js reads its own build off its script tag. Give it a versioned one, or
  // assetVersion comes out "unversioned" and the build check takes its
  // can't-compare branch - which would make the self-heal test vacuous.
  if (selector.includes("app.js")) {
    const el = makeElement();
    el.src = `http://127.0.0.1:3333/app.js?v=${HARNESS_BUILD}`;
    return el;
  }
  return makeElement();
}

const store = new Map();
const session = new Map();
let reloads = 0;
const documentStub = {
  documentElement: makeElement("html"),
  body: makeElement("body"),
  activeElement: null,
  createElement: (tag) => { const el = makeElement(); el.tagName = String(tag).toUpperCase(); return el; },
  querySelector: lookup,
  querySelectorAll: () => [],
  addEventListener() {},
};

const ctlNodes = new Map();   // data-ctl -> stub element, for the focus test
const sandbox = {
  document: documentStub,
  window: { addEventListener() {}, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener() {} }), location: { protocol: "http:", host: "127.0.0.1:3333", pathname: "/" } },
  /* A real location: href and search have to move together, because saveDash
   * rewrites the address bar through history.replaceState and loadDash reads
   * it back. A stub where the two drift apart would pass a test the browser
   * fails. */
  location: {
    protocol: "http:", host: "127.0.0.1:3333", origin: "http://127.0.0.1:3333",
    pathname: "/", hash: "", reload: () => { reloads += 1; },
    _search: "",
    get search() { return this._search; },
    set search(v) { this._search = v; },
    get href() { return `http://127.0.0.1:3333/${this._search}${this.hash}`; },
  },
  /* Named explicitly rather than through globalThis: this function is created
   * in the harness's realm and called from the sandbox's, so globalThis here
   * is Node's and not app.js's. */
  history: {
    replaceState(_s, _t, url) {
      const parsed = new URL(url, "http://127.0.0.1:3333");
      sandbox.location.search = parsed.search;
      sandbox.location.hash = parsed.hash;
    },
  },
  navigator: { userAgent: "settings-check" },
  sessionStorage: {
    getItem: (k) => (session.has(k) ? session.get(k) : null),
    setItem: (k, v) => session.set(k, String(v)),
    removeItem: (k) => session.delete(k),
  },
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
  performance: { now: () => Date.now() },
  CSS: { escape: (s) => String(s).replace(/[^\w-]/g, "\\$&") },
  // vm contexts get no Node globals: without URL, app.js's build sniffer
  // throws and reports "unknown", which silently skips the self-heal path.
  URL, URLSearchParams,
  console,
  requestAnimationFrame: () => 1,
  cancelAnimationFrame() {},
  setTimeout: (fn) => { if (typeof fn === "function") fn(); return 0; },
  clearTimeout() {}, setInterval: () => 0, clearInterval() {},
  fetch: async () => ({ ok: true, status: 200, text: async () => "{}" }),
  WebSocket: class { constructor() { this.readyState = 0; } addEventListener() {} close() {} send() {} },
  getComputedStyle: () => ({ getPropertyValue: () => "#00e5ff" }),
};
sandbox.globalThis = sandbox;
sandbox.window.document = documentStub;
const context = vm.createContext(sandbox);

const EXPORTS = ["state", "meterOpts", "wire", "ballisticPresetName", "BALLISTIC_PRESETS",
  "BALLISTIC_DEFAULTS", "loadMeterOpts", "saveMeterOpts", "METER_OPTS_KEY",
  "checkBuild", "assetVersion", "BUILD_KEY",
  "displayValue", "surroundState", "surroundSpeakers", "surroundKeyFor", "surroundIsPatched",
  "surroundLevels", "setSurroundPatch", "clearSurroundPatch",
  "setMeterStyle", "activeFloor", "meterFloor",
  "dashLayout", "dashLink", "loadDash", "saveDash", "DASH_DEFAULT", "DASH_ELEMENTS",
  "dashBoards", "dashBoard", "newBoard", "dashItem", "normaliseItem", "dashChannels",
  "dashPack", "dashOverlaps", "DASH_COLS", "DASH_FACES",
  "reportError", "captureFocus", "restoreFocus", "dashOptField", "resetChanOrder"];
const epilogue = `\nglobalThis.__app = { ${EXPORTS.map((n) => `${n}: typeof ${n} === "undefined" ? undefined : ${n}`).join(", ")} };`;

try {
  vm.runInContext(source + epilogue, context, { filename: "app.js" });
} catch (error) {
  console.error("loading app.js failed:", error);
  process.exit(1);
}

/* 0. Document order. The harness builds its id map from the whole file, so it
 *    cannot see this by construction - and neither can the browser tell you,
 *    because a null lookup inside `if (el)` throws nothing. A plain <script>
 *    runs the instant the parser reaches it, so every element below it is
 *    absent when the script queries the DOM. The settings dialog sat one line
 *    below the script tag and its entire binding block was skipped in silence.
 */
{
  const tag = html.match(/<script\b[^>]*\bsrc=["'][^"']*app\.js[^"']*["'][^>]*>/);
  if (!tag) {
    fail("no <script src=...app.js> in index.html");
  } else {
    const deferred = /\bdefer\b/.test(tag[0]) || /\btype=["']module["']/.test(tag[0]);
    const below = [...html.slice(html.indexOf(tag[0]) + tag[0].length).matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
    if (!deferred && below.length) {
      fail(`app.js is loaded without defer and ${below.length} element(s) are declared below it ` +
           `(${below.slice(0, 5).join(", ")}${below.length > 5 ? ", …" : ""}) - ` +
           `they will not exist when the script runs, and any \`if (el)\` guard will skip silently`);
    }
  }
}
if (failures.length) { failures.forEach((f) => console.error("  FAIL " + f)); process.exit(1); }

/* 0b. A segmented toolbar's `is-active` button must match the state default it
 *     drives, or the control lies: the mixer marked "All rows" active while
 *     state.bus was "input", so the toolbar claimed three rows and one
 *     rendered. Nothing throws; the page is simply wrong from the first
 *     paint, and only a click "fixes" it. */
const TOOLBARS = [
  ["bus-filter", "bus"],         // the mixer's three rows
  ["signal-filter", "signalBus"], // the overview Signal panel
  ["meter-filter", "meterBus"],   // the Meters tab
];
{
  for (const [id, field] of TOOLBARS) {
    const block = html.match(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</div>`));
    if (!block) { fail(`toolbar #${id} is not in index.html`); continue; }
    const active = block[1].match(/<button[^>]*class="[^"]*is-active[^"]*"[^>]*data-bus="([^"]+)"/);
    if (!active) { fail(`toolbar #${id} marks no button is-active`); continue; }
    PENDING_TOOLBARS.push([id, field, active[1]]);
  }
}

const app = sandbox.__app;
for (const [id, field, marked] of PENDING_TOOLBARS) {
  if (app.state[field] !== marked) {
    fail(`#${id} marks "${marked}" active but state.${field} defaults to ` +
         `"${app.state[field]}" - the toolbar and the first paint disagree`);
  }
}
for (const name of EXPORTS) {
  if (app[name] === undefined) fail(`app.js does not export ${name} (renamed or removed?)`);
}
if (failures.length) { failures.forEach((f) => console.error("  FAIL " + f)); process.exit(1); }

// A realistic channel set, so buildStrips() has something to build.
app.state.channels = [
  { key: "out/0", bus: "out", index: 0, name: "Front L", mute: false, fader: -6 },
  { key: "out/1", bus: "out", index: 1, name: "Front R", mute: false, fader: -6 },
  { key: "pb/62", bus: "pb", index: 62, name: "Spotify", mute: false, fader: 0 },
];
app.state.channelsByKey = new Map(app.state.channels.map((c) => [c.key, c]));
app.state.sends = [{ bus: "pb", source: 62, destination: 0, fader: -3 }];

try {
  app.wire();
} catch (error) {
  console.error("  FAIL wire() threw:", error.stack.split("\n").slice(0, 3).join("\n"));
  process.exit(1);
}

const fire = (id, type) => {
  const node = $(id);
  if (!node) { fail(`#${id} is not in index.html`); return false; }
  if (!node._listeners.get(type)?.length) { fail(`#${id} has no "${type}" listener - the control is inert`); return false; }
  node.dispatchEvent({ type, target: node });
  return true;
};

/* 1. The gear opens the sheet. */
for (const opener of ["meter-settings-open", "surround-settings-open"]) {
  const before = $("meter-settings")._modalOpens;
  if (fire(opener, "click") && $("meter-settings")._modalOpens === before) {
    fail(`#${opener} click did not open the sheet`);
  }
}

/* 1b. Clicking the gear twice must still open it: a dialog left `open` makes
 *     showModal() throw InvalidStateError and the button dead forever. */
{
  const sheetEl = $("meter-settings");
  sheetEl.open = true;           // as if a previous open was never closed
  const before = sheetEl._modalOpens;
  fire("meter-settings-open", "click");
  if (sheetEl._modalOpens === before) fail("a second click could not reopen the sheet");
  if (!sheetEl.open) fail("the sheet is not open after clicking the gear");
  sheetEl.close();
}

/* 2. Every control is bound and moves the model. */
const CASES = [
  ["opt-orientation", "change", "vertical", () => app.meterOpts.orientation === "vertical"],
  ["opt-columns", "change", "4", () => app.meterOpts.columns === 4],
  ["opt-reference", "change", "-20", () => app.meterOpts.reference === -20],
  ["opt-hold-ms", "change", "3000", () => app.meterOpts.holdMs === 3000],
  ["opt-floor", "change", "90", () => Math.abs(app.state.meterFloor) === 90],
  ["opt-lfe-trim", "change", "6", () => app.meterOpts.lfeTrim === 6],
  ["opt-peak-attack", "change", "5", () => app.meterOpts.peakAttackMs === 5],
  ["opt-peak-release", "change", "90", () => app.meterOpts.peakReleaseDbS === 90],
  ["opt-avg-tau", "change", "60", () => app.meterOpts.avgTauMs === 60],
  ["opt-vu-tau", "change", "150", () => app.meterOpts.vuTauMs === 150],
  ["opt-peak-fall", "change", "40", () => app.meterOpts.peakFallDbS === 40],
];
for (const [id, type, value, ok] of CASES) {
  const node = $(id);
  if (!node) { fail(`#${id} is not in index.html`); continue; }
  node.value = value;
  if (!fire(id, type)) continue;
  if (!ok()) fail(`#${id} set to ${value} but the model did not follow`);
}

const CHECKS = [
  ["opt-auto-scale", true, () => app.meterOpts.autoScale === true],
  ["opt-readout", false, () => app.meterOpts.readout === false],
  ["opt-stereo", false, () => app.meterOpts.stereo === false],
  ["opt-peak-hold", false, () => app.state.peakHold === false],
  ["opt-floor-per-face", true, () => app.meterOpts.floorPerFace === true],
];
for (const [id, value, ok] of CHECKS) {
  const node = $(id);
  if (!node) { fail(`#${id} is not in index.html`); continue; }
  node.checked = value;
  if (!fire(id, "change")) continue;
  if (!ok()) fail(`#${id} toggled to ${value} but the model did not follow`);
}

/* 3. The Response preset: the whole point of a preset is that choosing it
 *    sticks. Selecting "fast" must apply all five numbers AND leave the
 *    select reading "fast" afterwards, because syncOptForm() rewrites it. */
for (const name of ["fast", "slow", "standard"]) {
  const node = $("opt-ballistics-preset");
  node.value = name;
  if (!fire("opt-ballistics-preset", "change")) break;
  const preset = app.BALLISTIC_PRESETS[name];
  const wrong = Object.keys(preset).filter((k) => app.meterOpts[k] !== preset[k]);
  if (wrong.length) fail(`preset "${name}" did not apply ${wrong.join(", ")}`);
  if (app.ballisticPresetName() !== name) {
    fail(`preset "${name}" applied but ballisticPresetName() reports "${app.ballisticPresetName()}"`);
  }
  if (node.value !== name) {
    fail(`preset "${name}" chosen but the select snapped back to "${node.value}"`);
  }
}

/* 4. It persists. A setting that resets on reload is not a setting. */
const raw = store.get(app.METER_OPTS_KEY);
if (!raw) {
  fail(`nothing was written to localStorage["${app.METER_OPTS_KEY}"]`);
} else {
  const saved = JSON.parse(raw);
  for (const k of ["peakAttackMs", "vuTauMs", "orientation", "columns", "reference"]) {
    if (saved[k] === undefined) fail(`localStorage copy is missing ${k}`);
  }
}

/* 5. Reset restores the defaults. */
if (fire("opt-reset", "click")) {
  const wrong = Object.keys(app.BALLISTIC_DEFAULTS)
    .filter((k) => app.meterOpts[k] !== app.BALLISTIC_DEFAULTS[k]);
  if (wrong.length) fail(`reset left ${wrong.join(", ")} at a non-default value`);
}

/* 6. A page whose build the server has moved past reloads itself - once.
 *    Without this, rebuilding the binary leaves every open page running the
 *    old JavaScript and looking perfectly healthy. */
{
  reloads = 0;
  session.clear();
  if (app.assetVersion !== HARNESS_BUILD) {
    fail(`app.js read its build as "${app.assetVersion}", expected "${HARNESS_BUILD}" - ` +
         `the version-sniffing code changed shape`);
  }
  app.checkBuild(app.assetVersion);
  if (reloads !== 0) fail("checkBuild reloaded on a matching build");

  app.checkBuild("deadbeefcafe");
  if (reloads !== 1) fail(`checkBuild did not reload on a new build (reloads=${reloads})`);

  // Second sighting of the same server build: the reload clearly did not take,
  // so it must warn rather than spin.
  app.checkBuild("deadbeefcafe");
  if (reloads !== 1) fail(`checkBuild reloaded again for the same build - reload loop (reloads=${reloads})`);

  // A different new build is a fresh event and may reload again.
  app.checkBuild("0123456789ab");
  if (reloads !== 2) fail("checkBuild ignored a second, different build");

  if (!session.get(app.BUILD_KEY)) fail("checkBuild did not record the build it reloaded for");
}

/* ------------------------------------------------- EQ: pending beats shadow */
/* The ADI-2 does not echo a parameter it was told to change, so the shadow
 * holds the old value until our own write lands. paintEQ rebuilds the curve
 * from displayValue on every frame of a drag, so without this the handle
 * snapped back to the device's last word between frames and fought you. */
{
  const meta = { address: 4, index: 11, scale: 1 };
  app.state.adiStatus = { 4: { 11: 1000 } };
  app.state.pending.clear();

  if (app.displayValue(meta) !== 1000) {
    fail(`with nothing pending, displayValue should read the shadow (got ${app.displayValue(meta)})`);
  }
  app.state.pending.set("4.11", 2500);
  if (app.displayValue(meta) !== 2500) {
    fail(`a pending write must win over the shadow (got ${app.displayValue(meta)})`);
  }
  app.state.pending.delete("4.11");
  if (app.displayValue(meta) !== 1000) {
    fail("once the write clears, displayValue must go back to the shadow");
  }
  // A write with no single numeric value must not mask the shadow.
  app.state.pending.set("4.11", undefined);
  if (app.displayValue(meta) !== 1000) {
    fail("a valueless pending write should not hide the shadow");
  }
  app.state.pending.clear();
}

/* --------------------------------------------- the surround speaker patch */
/* The surround view used to read channel base+n in the layout's own order,
 * with no way to say otherwise. A wrong guess there is not visibly wrong -
 * the scope draws a plausible shape from whatever channels it is handed - so
 * this asserts the mapping is actually consulted rather than just stored. */
{
  const key = (speakerID) => {
    const speakers = app.surroundSpeakers();
    const i = speakers.findIndex((sp) => sp.id === speakerID);
    if (i < 0) { fail(`no ${speakerID} in the ${app.surroundState.layout} layout`); return null; }
    return app.surroundKeyFor(speakers[i], i);
  };

  app.surroundState.layout = "5.1";
  app.surroundState.bus = "out";
  app.surroundState.base = 0;
  app.meterOpts.surroundPatch = {};

  // Default: positional, exactly as before.
  if (key("L") !== "out/0") fail(`default L should be out/0, got ${key("L")}`);
  if (key("SL") !== "out/4") fail(`default SL should be out/4, got ${key("SL")}`);
  if (app.surroundIsPatched()) fail("an empty patch should not count as patched");

  // A patched speaker reads where it was told, and only that speaker moves.
  app.setSurroundPatch("SL", "out/8");
  if (key("SL") !== "out/8") fail(`patched SL should read out/8, got ${key("SL")}`);
  if (key("L") !== "out/0") fail(`patching SL moved L to ${key("L")}`);
  if (!app.surroundIsPatched()) fail("a set patch should count as patched");

  // It must reach the levels, not just the resolver.
  app.state.meters = { "out/0": -12, "out/4": -40, "out/8": -3 };
  const sl = app.surroundLevels(0).find((sp) => sp.id === "SL");
  if (!sl || sl.key !== "out/8" || sl.db !== -3) {
    fail(`surroundLevels ignored the patch: key=${sl && sl.key}, db=${sl && sl.db}`);
  }

  // Each layout keeps its own, so switching does not discard the other.
  app.surroundState.layout = "7.1";
  if (key("SL") !== "out/4") fail(`7.1 should not inherit the 5.1 patch, got ${key("SL")}`);
  app.surroundState.layout = "5.1";
  if (key("SL") !== "out/8") fail("switching away and back lost the 5.1 patch");

  // Clearing one speaker returns it to positional without clearing the rest.
  app.setSurroundPatch("L", "out/9");
  app.setSurroundPatch("SL", "");
  if (key("SL") !== "out/4") fail(`clearing SL should restore out/4, got ${key("SL")}`);
  if (key("L") !== "out/9") fail("clearing SL also cleared L");

  // And the whole-layout reset drops back to positional everywhere.
  app.clearSurroundPatch();
  if (key("L") !== "out/0" || app.surroundIsPatched()) fail("reset did not restore the default");

  // It has to persist, or it is lost on the next load like any other setting.
  app.setSurroundPatch("C", "pb/62");
  const saved = JSON.parse(store.get(app.METER_OPTS_KEY) || "{}");
  if (saved.surroundPatch?.["5.1"]?.C !== "pb/62") {
    fail("the patch did not reach localStorage");
  }
  app.clearSurroundPatch();
}

/* Per-face floors have to actually separate. The checkbox moving a flag
 * proves nothing: what matters is that setting the floor on one face leaves
 * the other's alone, and that switching back shows the first one again. */
{
  const floorNode = $("opt-floor");
  const perFace = $("opt-floor-per-face");
  perFace.checked = true; fire("opt-floor-per-face", "change");

  app.setMeterStyle("digital");
  floorNode.value = "90"; fire("opt-floor", "change");
  app.setMeterStyle("analogue");
  floorNode.value = "40"; fire("opt-floor", "change");

  if (app.meterOpts.floorBy.digital !== 90) {
    fail(`per-face floor: digital kept ${app.meterOpts.floorBy.digital}, want 90`);
  }
  if (app.meterOpts.floorBy.analogue !== 40) {
    fail(`per-face floor: analogue kept ${app.meterOpts.floorBy.analogue}, want 40`);
  }
  app.setMeterStyle("digital");
  if (Number(floorNode.value) !== 90) {
    fail(`per-face floor: switching back showed ${floorNode.value}, want 90`);
  }

  // Shared again: one number for every face, and it is the one on screen.
  perFace.checked = false; fire("opt-floor-per-face", "change");
  app.setMeterStyle("analogue");
  const shared = Number(floorNode.value);
  app.setMeterStyle("dorrough");
  if (Number(floorNode.value) !== shared) {
    fail(`shared floor: the faces disagree (${shared} vs ${floorNode.value})`);
  }
}

/* ---- the dash layout -----------------------------------------------------
 *
 * Four behaviours that all looked fine on screen and were not:
 *  - unticking every panel must mean empty, not a silent fall back to the
 *    defaults while the picker shows nothing ticked;
 *  - a layout edited on a ?panels= link must survive a reload, which means
 *    the parameter has to go when the user chooses;
 *  - a copied link must carry the panels and not this page's own query;
 *  - a reporter called from the frame loop must not be able to flood.
 */
{
  const { dashLayout, dashLink, loadDash, saveDash, dashBoards, dashBoard,
    newBoard, normaliseItem, dashChannels, dashPack, dashOverlaps,
    DASH_DEFAULT, DASH_ELEMENTS, state } = app;

  state.dashBoards = null;
  state.dashId = null;
  if (dashLayout().map((i) => i.t).join() !== DASH_DEFAULT.join()) {
    fail(`dash: never chosen should give the defaults, got ${JSON.stringify(dashLayout())}`);
  }

  /* A card must follow the page's meter settings unless it was told not to.
   *
   * Face and columns are the only two a card can override, and both have to
   * default to "follow", or placing an element silently pins it to whatever
   * happened to be first in the list - and then changing the face in the
   * settings sheet moves the overview and leaves the dash behind, which is
   * exactly the "settings are not consistent" complaint. Everything else -
   * floor, peak hold, ballistics, LFE trim - has no per-card control at all
   * and reaches the dash through paintMeterCells, so the guard here is that
   * nobody adds one. */
  if (app.DASH_FACES[0][0] !== "") {
    fail("dash: the first meter-face option must be the empty follow-the-page value");
  }
  for (const [name, el] of Object.entries(DASH_ELEMENTS)) {
    const o = normaliseItem({ t: name })?.o || {};
    if (o.face) fail(`dash: ${name} defaults to face "${o.face}" instead of following the page`);
    if (o.cols) fail(`dash: ${name} defaults to ${o.cols} columns instead of fitting the width`);
  }
  for (const kind of ["floor", "peakHold", "lfeTrim", "ballistics", "vuRef"]) {
    if (app.dashOptField(kind, { o: {} }) !== "") {
      fail(`dash: ${kind} has a per-card control; it belongs in the settings sheet only`);
    }
  }

  // An element the build no longer has must be dropped, not rendered as a
  // hole: paintDash indexes the layout, so a null would take the frame down.
  if (normaliseItem({ t: "nonsense" }) !== null) fail("dash: an unknown element must be dropped");
  if (normaliseItem("scope")?.t !== "scope") fail("dash: the old string form must still load");

  // Width and position are clamped at both ends. Dragging clamps too, but a
  // hand-edited link does not go through it.
  if (normaliseItem({ t: "scope", x: 0, y: 0, w: 99 }).w !== 12) fail("dash: width must clamp to 12");
  if (normaliseItem({ t: "scope", x: 0, y: 0, w: 0 }).w !== 1) fail("dash: width must clamp to 1");
  if (normaliseItem({ t: "scope", x: 99, y: 0 }).x !== 11) fail("dash: x must clamp to the last column");
  if (normaliseItem({ t: "scope", x: 0, y: 0, w: "x" }).w !== DASH_ELEMENTS.scope.w) {
    fail("dash: an unparseable width must fall back to the element's own");
  }

  // A board saved before the grid had positions: w was on a six column
  // scale, so it doubles, and the item is left for the packer to place.
  const old = normaliseItem({ t: "scope", w: 3 });
  if (old.w !== 6) fail(`dash: a legacy width of 3 should become 6, got ${old.w}`);
  if (old.y < 999) fail("dash: a legacy item must be left unplaced for the packer");

  // The packer is what closed the gaps: cards flow across and wrap rather
  // than stacking in one column, and nothing may overlap afterwards.
  const packed = dashPack([
    { t: "scope", x: 0, y: 9999, w: 4, h: 9 },
    { t: "main", x: 0, y: 9999, w: 4, h: 6 },
    { t: "adi", x: 0, y: 9999, w: 4, h: 5 },
    { t: "note", x: 0, y: 9999, w: 4, h: 3 },
  ]);
  if (packed.filter((i) => i.y === 0).length !== 3) {
    fail(`dash: three 4-wide cards must share the top row, got ${JSON.stringify(packed)}`);
  }
  for (const a of packed) {
    for (const b of packed) {
      if (a !== b && dashOverlaps(a, b)) fail(`dash: ${a.t} and ${b.t} overlap after packing`);
    }
  }
  // normaliseItem runs twice on the real path - loadDash, then dashLayout -
  // and the second pass must leave "not placed yet" alone. With the ceiling
  // one below the sentinel it became row 999 instead, which reads as a real
  // position, so the packer kept every card in column 0 however wide the
  // page was. Testing a renormalised *packed* layout does not catch this:
  // its rows are small, so the ceiling never bites. The input has to be an
  // item that is still unplaced.
  const twice = [{ t: "main", w: 2 }, { t: "adi", w: 2 }].map(normaliseItem).map(normaliseItem);
  dashPack(twice);
  if (twice.some((it) => it.y !== 0)) {
    fail(`dash: a second normalise must leave an unplaced item unplaced, got ${JSON.stringify(twice.map((i) => [i.x, i.y]))}`);
  }

  // And a layout that is already placed must survive a round trip unmoved.
  const again = packed.map(normaliseItem);
  if (again.some((it, i) => it.x !== packed[i].x || it.y !== packed[i].y)) {
    fail(`dash: a second pass moved a placed layout: ${JSON.stringify(again.map((i) => [i.x, i.y]))}`);
  }

  // Several named boards, which is the whole point: one page per job.
  state.dashBoards = [newBoard("Overview", ["main"]), newBoard("Surround", ["scope"])];
  state.dashId = state.dashBoards[1].id;
  if (dashBoard().name !== "Surround") fail(`dash: the active board is ${dashBoard().name}`);
  if (dashLayout().map((i) => i.t).join() !== "scope") {
    fail(`dash: the active board's items are ${JSON.stringify(dashLayout())}`);
  }
  state.dashId = "gone";
  if (dashBoard().name !== "Overview") {
    fail("dash: an id that names no board must fall back to the first, not crash");
  }
  state.dashId = state.dashBoards[1].id;

  // A meter card names its channels by key, in the order chosen - the order
  // is the point, so it must not come back sorted by the device's own.
  state.channels = [{ key: "out/2", name: "C" }, { key: "out/0", name: "L" },
    { key: "out/1", name: "R" }];
  const picked = dashChannels("out/0,out/1,out/2");
  if (picked.map((c) => c.name).join() !== "L,R,C") {
    fail(`dash: a channel list must keep its order, got ${picked.map((c) => c.name)}`);
  }
  if (dashChannels("out/0,missing").length !== 1) {
    fail("dash: a channel that is gone must be skipped, not left as a hole");
  }

  // The stray query has to be there, or building the link from location.href
  // gives the same answer and the assertion cannot fail.
  sandbox.location.search = "?embed=1&shot=console-dash.png";
  const link = dashLink();
  const embedLink = dashLink(true);
  sandbox.location.search = "";
  if (!link.includes("dash=") || !link.endsWith("#dash")) fail(`dash: link is ${link}`);
  if (link.includes("embed=1") || link.includes("shot=")) {
    fail(`dash: a copied link carries this page's own query: ${link}`);
  }
  if (!embedLink.includes("embed=1")) fail("dash: the embed link must set embed=1");
  // The link carries the board itself, because an id means nothing in
  // somebody else's browser.
  const carried = JSON.parse(decodeURIComponent(new URL(link).searchParams.get("dash")));
  if (carried.name !== "Surround" || carried.items[0].t !== "scope") {
    fail(`dash: the link does not carry the board: ${JSON.stringify(carried)}`);
  }

  // The URL wins at boot, and then stops winning once a choice is saved.
  sandbox.location.search = "?panels=faces,scope";
  loadDash();
  if (dashLayout().map((i) => i.t).join() !== "faces,scope") {
    fail(`dash: ?panels= should win at boot, got ${JSON.stringify(dashLayout())}`);
  }
  sandbox.location.search = `?dash=${encodeURIComponent(JSON.stringify(
    { name: "Shared", items: [{ t: "meters", w: 4, o: { chans: "out/0,out/1" } }] }))}`;
  loadDash();
  if (dashBoard().name !== "Shared" || dashLayout()[0].o.chans !== "out/0,out/1") {
    fail(`dash: ?dash= should restore a whole board, got ${JSON.stringify(dashBoard())}`);
  }
  dashBoard().items = [normaliseItem("main")];
  saveDash();
  if (sandbox.location.search.includes("panels=") || sandbox.location.search.includes("dash=")) {
    fail("dash: saving a layout must drop the link's query or the edit is lost on reload");
  }
  loadDash();
  if (dashLayout().map((i) => i.t).join() !== "main") {
    fail(`dash: the saved layout should survive a reload, got ${JSON.stringify(dashLayout())}`);
  }
  // The single-board form this replaced has to keep loading.
  sandbox.localStorage.removeItem("rmediy.dashboards");
  sandbox.localStorage.setItem("rmediy.dash", JSON.stringify(["scope", "faces"]));
  loadDash();
  if (dashLayout().map((i) => i.t).join() !== "scope,faces") {
    fail(`dash: an existing single-board layout must be kept, got ${JSON.stringify(dashLayout())}`);
  }
  sandbox.localStorage.removeItem("rmediy.dash");
  sandbox.location.search = "";

  /* The picker's order is frozen while the sheet is open. It used to re-sort
   * on every tick, hoisting the channel just chosen to the top - so the
   * second of eight clicks landed on whatever had slid under the cursor, and
   * picking eight channels in a row was not actually possible. */
  const { dashOptField } = app;
  if (dashOptField) {
    app.resetChanOrder();
    state.channels = [{ key: "out/9", name: "Zulu" }, { key: "out/0", name: "Alpha" },
      { key: "out/1", name: "Bravo" }];
    const item = { t: "meters", w: 3, h: 2, o: { chans: "" } };
    const first = dashOptField("chans", item);
    const order = (html) => [...html.matchAll(/data-dchan="([^"]+)"/g)].map((m) => m[1]).join();
    const before = order(first);
    item.o.chans = "out/1";                       // as if Bravo was just ticked
    const after = order(dashOptField("chans", item));
    if (after !== before) {
      fail(`dash: the channel list re-sorted under the cursor: ${before} -> ${after}`);
    }
    // A fresh open does hoist the chosen ones, which is what makes a saved
    // selection readable.
    app.resetChanOrder();
    const reopened = order(dashOptField("chans", item));
    if (!reopened.startsWith("out/1")) {
      fail(`dash: reopening should list the chosen first, got ${reopened}`);
    }
    app.resetChanOrder();
  }
}

{
  // A frame-loop reporter repeating the same fault must send once, not 60
  // times a second, while a different fault is never suppressed.
  let sent = 0;
  const realFetch = sandbox.fetch;
  sandbox.fetch = (...a) => { if (String(a[0]).includes("console/error")) sent += 1;
    return Promise.resolve({ ok: true, json: async () => ({}) }); };
  for (let i = 0; i < 120; i += 1) app.reportError("dash-paint", "scope: boom");
  if (sent !== 1) fail(`reportError: sent ${sent} copies of one message, want 1`);
  app.reportError("dash-paint", "faces: different boom");
  if (sent !== 2) fail(`reportError: a different message was suppressed (sent ${sent})`);
  sandbox.fetch = realFetch;
}

/* ---- focus survives a control write --------------------------------------
 *
 * Both control hosts redraw by replacing innerHTML, which destroys the node
 * the write came from. Without this, setting an EQ frequency and pressing
 * Enter put the caret back at the top of the document, and the next Tab
 * started from the beginning of the page.
 */
{
  const { captureFocus, restoreFocus } = app;
  const address = "/output/0/eq/band1freq";

  const before = { dataset: { ctl: address }, selectionStart: 2, selectionEnd: 2,
    focus() { this.focused = true; }, setSelectionRange(a, b) { this.range = [a, b]; } };
  sandbox.document.activeElement = before;
  const at = captureFocus();
  if (!at || at.address !== address || at.start !== 2) {
    fail(`captureFocus = ${JSON.stringify(at)}, want the address and caret`);
  }

  // The rebuild: a new node at the same address, which is the only identity
  // that survives innerHTML being replaced.
  let focused = false, range = null;
  ctlNodes.set(address, { dataset: { ctl: address },
    focus() { focused = true; }, setSelectionRange(a, b) { range = [a, b]; } });
  restoreFocus(at);
  if (!focused) fail("restoreFocus: the rebuilt control was never focused");
  if (!range || range[0] !== 2) fail(`restoreFocus: caret = ${JSON.stringify(range)}, want [2,2]`);

  // A control that did not come back must not throw.
  ctlNodes.delete(address);
  restoreFocus(at);
  // Nothing focused is fine; a toggle has no caret and must also be safe.
  sandbox.document.activeElement = { dataset: {}, tagName: "BODY" };
  if (captureFocus() !== null) fail("captureFocus: a node with no data-ctl should give null");
  sandbox.document.activeElement = null;
  if (captureFocus() !== null) fail("captureFocus: no active element should give null");
}

if (failures.length) {
  console.error(`settings check FAILED (${failures.length}):`);
  failures.forEach((f) => console.error("  - " + f));
  process.exit(1);
}
console.log(`settings check passed: sheet opens, ${CASES.length + CHECKS.length} controls bound, presets stick, settings persist, stale page self-heals`);
