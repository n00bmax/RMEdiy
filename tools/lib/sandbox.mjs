/* A CSSStyleDeclaration, as much of one as a harness needs.
 *
 * It is exported because every harness needs the same one and the bare
 * `style: {}` they each carried is not it: `style.getPropertyValue(...)`
 * is `undefined` there, so a perfectly ordinary DOM read throws in the
 * harness and works in the browser. That has now invented a failure three
 * times - a parentElement with no dataset, a style with no setProperty,
 * and this - each time in a different copy of the same stub. There is one
 * copy.
 *
 * Custom properties are kept rather than discarded, because a harness that
 * reads one back should see what was written. */
export function makeStyle() {
  const props = new Map();
  return new Proxy({
    setProperty(name, value) { props.set(name, String(value)); },
    getPropertyValue(name) { return props.get(name) ?? ""; },
    removeProperty(name) { props.delete(name); },
  }, {
    get: (t, k) => (k in t ? t[k] : (props.get(k) ?? "")),
    set: (t, k, v) => { props.set(k, String(v)); return true; },
  });
}

export function tokenColour(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
  return `#${(h & 0xffffff).toString(16).padStart(6, "0")}`;
}

/* The browser stub every console harness runs app.js inside.
 *
 * settings-check built this and it was 200 lines of it; rig-check then
 * needed the same thing, and a second copy of a stub is how two
 * harnesses come to disagree about what a browser does. The lesson is
 * already written down for the renderers - one implementation of each
 * element, driven by a spec - and it applies to the things that test
 * them.
 *
 * makeSandbox(exports) runs web_static/app.js in a vm context and hands
 * back the named bindings plus the stub itself, so a harness asserts
 * against the real code rather than a transcription of it.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "web_static");
const html = readFileSync(join(root, "index.html"), "utf8");
const source = readFileSync(join(root, "app.js"), "utf8");

/* The failure list is the harness's, not the stub's. Each harness
 * passes its own `fail` in, so one of them cannot swallow another's. */
const failures = [];
const PENDING_TOOLBARS = [];
const fail = (msg) => failures.push(msg);
export const sandboxFailures = failures;

export function makeElement(id = "") {
  const listeners = new Map();
  const element = {
    id,
    tagName: "DIV",
    dataset: {},
    _listeners: listeners,
    _modalOpens: 0,
    /* A real CSSStyleDeclaration answers setProperty, so the stub has
     * to. Without it `lamp.style.setProperty("--led-size", ...)` throws
     * only in the harness - which invents a failure the browser does
     * not have, and is the same trap as the parentElement that had no
     * dataset. Custom properties are kept, because a harness that
     * reads one back should see what was written. */
    style: makeStyle(),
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
    /* Real attribute storage, not three no-ops. A setAttribute that
       discards and a getAttribute that always answers null make any
       check of an attribute vacuous - a test for aria-pressed passes
       whatever the code does - and a harness that writes its own
       element literal instead of taking this one gets a crash where
       the browser is fine. Both have now happened. */
    setAttribute(name, value) { element._attrs[String(name)] = String(value); },
    removeAttribute(name) { delete element._attrs[String(name)]; },
    getAttribute(name) {
      const v = element._attrs[String(name)];
      return v === undefined ? null : v;
    },
    hasAttribute(name) { return element._attrs[String(name)] !== undefined; },
    focus() {}, blur() {}, scrollIntoView() {}, click() {
      element.dispatchEvent({ type: "click", target: element });
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 400, right: 900, bottom: 400 }),
    closest() { return null; },
    querySelector: () => null,
    querySelectorAll: () => [],
    getContext: () => ctx2d,
  };
  element._attrs = {};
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

const selectorNodes = new Map();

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
  /* The same selector returns the same element, as a real document does.
     It used to mint a fresh stub on every call, which quietly made any
     assertion about an element found this way impossible: code under
     test would set a property on one object and the check would read a
     different one, so the property was always absent and the check
     always "failed" - or, worse, always passed where the test was for
     absence. That is how an unwired channel panel got through; app.js
     marked the stub it was handed and the harness inspected another.

     Keyed on the selector text, which is the best a stub can do without
     parsing CSS, and is enough: the harnesses look an element up by one
     spelling. */
  let el = selectorNodes.get(selector);
  if (!el) { el = makeElement(); selectorNodes.set(selector, el); }
  return el;
}

const store = new Map();
const session = new Map();
const reloads = { n: 0 };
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
  /* The window records its listeners rather than swallowing them.
   *
   * A no-op addEventListener means any behaviour built on window-level
   * events is untestable by construction, and the harness cannot tell
   * that from behaviour that works. The drag handling on the faders is
   * exactly that shape: the pointerdown is on the strip, but the move
   * and the release are on the window, so with a no-op stub a drag can
   * be started in a test and never finished. */
  window: {
    _listeners: new Map(),
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = this._listeners.get(type) || [];
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    dispatchEvent(ev) {
      for (const fn of [...(this._listeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
    devicePixelRatio: 1, innerHeight: 900, innerWidth: 1440,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    location: { protocol: "http:", host: "127.0.0.1:3333", pathname: "/" },
  },
  /* A real location: href and search have to move together, because saveDash
   * rewrites the address bar through history.replaceState and loadDash reads
   * it back. A stub where the two drift apart would pass a test the browser
   * fails. */
  location: {
    protocol: "http:", host: "127.0.0.1:3333", origin: "http://127.0.0.1:3333",
    pathname: "/", hash: "", reload: () => { reloads.n += 1; },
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
  /* Enough of an Event for code that constructs one to re-dispatch, which
     is what the drag handling does: it writes the value and then fires the
     same input event a real drag would, so everything downstream of it is
     unchanged. Without the constructor that line throws and the whole
     gesture is untestable. */
  Event: class { constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; } },
  /* A distinct colour per token, not one colour for all of them.
   *
   * This returned "#00e5ff" for every custom property, which made every
   * colour-dependent assertion in every harness vacuously true: a face
   * that painted its held peak in the same colour as the segment beside
   * it was indistinguishable from one that painted it correctly, because
   * both came back as the same string. Hashing the name keeps it
   * deterministic while making two different tokens two different
   * colours, which is the only property such a check needs. */
  getComputedStyle: () => ({ getPropertyValue: tokenColour }),
};
sandbox.globalThis = sandbox;
sandbox.window.document = documentStub;
const context = vm.createContext(sandbox);


export function makeSandbox(names) {
  const epilogue = `\nglobalThis.__app = { ${names
    .map((n) => `${n}: typeof ${n} === "undefined" ? undefined : ${n}`).join(", ")} };`;
  try {
    vm.runInContext(source + epilogue, context, { filename: "app.js" });
  } catch (error) {
    console.error("loading app.js failed:", error);
    process.exit(1);
  }
  const app = sandbox.__app;
  for (const name of names) {
    if (app[name] === undefined) {
      throw new Error(`app.js does not define ${name} - the harness cannot test it`);
    }
  }
  return { app, sandbox, document: documentStub, $, byId, makeElement, html, source,
           store, session, ctlNodes, PENDING_TOOLBARS, HARNESS_BUILD, reloads };
}
