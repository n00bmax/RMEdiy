/* Checks that choosing a submix means what TotalMix means by it.
 *
 * The first version put a Submix dropdown in the toolbar and then dimmed
 * every strip that was not feeding the chosen output - outputs included. So
 * picking "Main" dimmed all the other outputs, as though they were sources
 * that had failed to route somewhere, and the output you had actually chosen
 * looked no different from the rest. Nothing threw; it just did not mean
 * anything.
 *
 * In TotalMix you click an output and the two rows above show what they send
 * into it. This asserts exactly that: the chosen output is marked selected,
 * no output is ever marked routed, and a source is lit if and only if it has
 * a live send into the chosen output.
 */
import { source as src } from "./lib/console-source.mjs";
import vm from "node:vm";
import { makeStyle, makeElement } from "./lib/sandbox.mjs";


const channels = [];
let id = 1;
/* Six outputs, not four. The matrix names 0, 1 and 2 as destinations, and
 * by the pairing rule that makes out/2 the leader of a pair with out/3 -
 * which leaves no output that both has a strip of its own and is not a
 * destination, the case the unselectable mark exists for. out/4 is it. */
for (const [type, bus, n] of [["input", "in", 4], ["playback", "pb", 4], ["output", "out", 6]]) {
  for (let i = 0; i < n; i += 1) {
    channels.push({ id: id++, key: `${bus}/${i}`, name: `${type} ${i + 1}`,
      type, bus, index: i, level: -10, pan: 0, mute: false, solo: false, color: 0 });
  }
}
// in/0 and pb/2 feed output 1; in/1 is routed but closed; output 3 is not a
// submix destination at all.
const sends = [
  { bus: "in", source: 0, destination: 1, level: -6,    pan: 0 },
  { bus: "in", source: 1, destination: 1, level: -650,  pan: 0 },
  { bus: "pb", source: 2, destination: 1, level: -12,   pan: 0 },
  { bus: "in", source: 0, destination: 0, level: -3,    pan: 0 },
  /* The case that actually shipped broken. A fader pulled to the bottom of
     its travel reports -65.0, not -300, and the old test (level > -200) let
     every one of them through - 52 of them on the live desk, so most of the
     mixer lit up for whichever submix you picked. -64 is one step above the
     bottom and must still count as open, or the fix overshoots. */
  { bus: "in", source: 3, destination: 1, level: -65,   pan: 0 },
  { bus: "in", source: 4, destination: 1, level: -64,   pan: 0 },
  { bus: "pb", source: 0, destination: 2, level: -3,    pan: 0 },
];

/* Stable nodes, one per selector, pre-seeded with the dataset the real
 * markup would carry - the harness never parses the HTML string buildStrips
 * writes, so it has to supply what that HTML would have said. */
const nodes = new Map();
function nodeFor(sel) {
  if (nodes.has(sel)) return nodes.get(sel);
  /* Built from the shared stub rather than written out here. A literal
   * is how a harness comes to disagree with what a browser does: this
   * one had no setAttribute, so an ordinary aria write crashed the test
   * and worked on the page. Only what this check needs differently is
   * overridden. */
  const node = Object.assign(makeElement(), {
    querySelector: () => nodeFor(`${sel} *`),
    getContext: () => makeElement().getContext(),
    getBoundingClientRect: () => ({ width: 100, height: 100, left: 0, top: 0 }),
  });
  const m = /\.strip\[data-key="([^"]+)"\]/.exec(sel);
  if (m) {
    const ch = channels.find((c) => c.key === m[1]);
    if (ch) { node.dataset.key = ch.key; node.dataset.bus = ch.type; node.dataset.id = String(ch.id); }
  }
  /* The shared stub exposes parentElement as a getter over _parent, so
   * the parent is set through that - and it is a stub element itself,
   * not another literal, for the reason above. */
  const parent = makeElement();
  parent.clientWidth = 900;
  node._parent = parent;
  nodes.set(sel, node);
  return node;
}

const sandbox = {
  URLSearchParams,
  URL,
  console, performance, Math, Date, JSON, Object, Array, Number, String, Map, Set,
  RegExp, Boolean, Promise, Error, isNaN, parseFloat, parseInt,
  requestAnimationFrame: () => 0, setInterval: () => 0, clearInterval() {},
  setTimeout: () => 0, clearTimeout() {},
  WebSocket: function () { this.addEventListener = () => {}; this.readyState = 1; },
  CSS: { escape: (v) => String(v) },
  location: { protocol: "http:", host: "localhost", hash: "" },
  getComputedStyle: () => ({ getPropertyValue: () => "#00e5ff" }),
  addEventListener() {}, navigator: {}, localStorage: { getItem: () => null, setItem() {} },
  fetch: () => Promise.resolve({ ok: true, json: async () => ({}), text: async () => "{}" }),
  devicePixelRatio: 1,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.document = {
  documentElement: { dataset: {}, style: makeStyle() },
  querySelector: (sel) => nodeFor(sel), querySelectorAll: () => [],
  addEventListener() {}, createElement: () => nodeFor("new"), body: nodeFor("body"),
};
vm.createContext(sandbox);
vm.runInContext(
  src + "\n;globalThis.__api = { state, buildStrips, buildSubmixOptions, applySubmixHighlight, selectSubmix, stripNodes };",
  sandbox, { filename: "app.js" },
);
const api = sandbox.__api;

api.state.channels = channels;
api.state.channelsByKey = new Map(channels.map((c) => [c.key, c]));
api.state.sends = sends;
api.state.status = { totalmix: { enabled: true } };
api.state.bus = "all";
api.buildStrips();
api.buildSubmixOptions();

const fail = [];
const strip = (key) => api.stripNodes.get(key);

// --- nothing chosen -------------------------------------------------------
api.state.submix = null;
api.applySubmixHighlight();
if (nodeFor("#mix-rows").dataset.submix !== "0") fail.push("with no submix, the rows should not be in submix mode");
for (const [key, n] of api.stripNodes) {
  if (n.root.dataset.routed === "1") fail.push(`${key} is lit with no submix chosen`);
}

// --- output 1 chosen ------------------------------------------------------
api.selectSubmix(1);
if (api.state.submix !== 1) fail.push("clicking output 1 did not select it");
if (nodeFor("#mix-rows").dataset.submix !== "1") fail.push("the rows are not in submix mode");

// in/1 is at -650 (off), in/3 sits exactly at the fader's bottom and is
// closed; in/4 is one step above it and is open.
const expectLit = new Set(["in/0", "pb/2", "in/4"]);
for (const [key, n] of api.stripNodes) {
  const ch = api.state.channelsByKey.get(key);
  const lit = n.root.dataset.routed === "1";
  const selected = n.root.dataset.selected === "1";
  if (ch.type === "output") {
    if (lit) fail.push(`${key}: an output must never be marked routed into the submix`);
    const shouldSelect = ch.index === 1;
    if (selected !== shouldSelect) {
      fail.push(`${key}: selected=${selected}, expected ${shouldSelect}`);
    }
  } else {
    if (selected) fail.push(`${key}: only an output can be the selected submix`);
    if (lit !== expectLit.has(key)) {
      fail.push(`${key}: routed=${lit}, expected ${expectLit.has(key)}`);
    }
  }
}

// --- one output is always chosen -----------------------------------------
api.selectSubmix(1);
if (api.state.submix !== 1) fail.push("clicking the chosen output again cleared it");
api.state.sends = sends.filter((s) => s.destination !== 1);
api.buildSubmixOptions();
if (api.state.submix === null || api.state.submix === 1) fail.push(`with the chosen output gone, ${api.state.submix} is shown`);
api.state.sends = sends;
api.buildSubmixOptions();
if (api.state.submix !== 1) fail.push("the chosen output was not taken again when it came back");

// --- an output the matrix never names is not selectable ------------------
/* out/4, not out/3. The matrix names 0, 1 and 2 as destinations, so by the
 * pairing rule out/2 is addressed and out/3 is not: they are one stereo
 * strip and out/3 has none of its own. out/4 is a mono strip that the
 * matrix never names, which is the case this is about. */
if (strip("out/4")?.root.dataset.submixable !== "0") {
  fail.push("out/4 is not a submix destination and should be marked unselectable");
}

// --- a pair is one strip, as it is in TotalMix ---------------------------
/* The right half of a pair has no address in the matrix, so a strip for it
 * would carry a fader that writes nothing and a meter copied from the left
 * half - indistinguishable from a working strip. */
if (strip("out/3")) {
  fail.push("out/3 is the right half of a stereo pair and must not have a strip of its own");
}
if (!strip("out/2")) {
  fail.push("out/2 leads a stereo pair and should have the strip");
}
if (strip("out/2")?.keys?.join(",") !== "out/2,out/3") {
  fail.push(`out/2's strip should meter both halves, got ${strip("out/2")?.keys}`);
}
if (strip("out/1")?.root.dataset.submixable !== "1") {
  fail.push("out/1 is a submix destination and should be selectable");
}

if (fail.length) {
  for (const f of fail) console.error(`  FAIL ${f}`);
  console.error(`\nmixer check FAILED: ${fail.length} problems`);
  process.exit(1);
}
console.log(`mixer check passed: ${api.stripNodes.size} strips, submix selection and highlight correct`);
