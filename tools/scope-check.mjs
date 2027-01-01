/* Checks that the surround scope's outline is a simple closed curve.
 *
 * The scope connected its samples in channel order. For 7.1 that is
 * L(-30) R(30) C(0) SL(-90) SR(90) RL(-150) RR(150), a path that crosses
 * itself four times, so the display was a star of intersecting lines rather
 * than an outline of where the energy is. Nothing threw, every other check
 * passed, and on a quiet mix the tangle is small enough to look like noise.
 *
 * So this records the path, flattens its beziers, and fails if any two
 * non-adjacent segments cross. A self-intersecting polygon is never a
 * correct rendering of a radial plot, whatever the levels happen to be.
 */
import { source as src } from "./lib/console-source.mjs";
import vm from "node:vm";
import { makeStyle, makeElement, makeSandbox } from "./lib/sandbox.mjs";


/* Records the path instead of rasterising it, flattening each bezier into
 * line segments so the test does not have to solve curve intersection. */
function pathRecorder() {
  /* Grouped by subpath. The spokes and the ring ticks all radiate from the
   * centre, so pooling every segment in the frame would report them crossing
   * each other - true, and entirely intended. The invariant is per path:
   * each one beginPath() opens must be simple on its own. */
  const groups = [];
  let segs = [];
  let cur = null;
  let start = null;

  const bez = (p0, c1, c2, p3, steps = 12) => {
    const out = [];
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      out.push({
        x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y,
      });
    }
    return out;
  };

  const flush = () => { if (segs.length) groups.push(segs); segs = []; };

  return {
    groups,
    finish() { flush(); return groups; },
    reset() { groups.length = 0; segs = []; cur = null; start = null; },
    ctx: {
      canvas: { width: 900, height: 900 },
      font: "10px monospace", textAlign: "start", textBaseline: "alphabetic",
      lineWidth: 1, fillStyle: "", strokeStyle: "", globalAlpha: 1,
      save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
      setTransform() {}, clip() {}, clearRect() {}, fillRect() {},
      strokeRect() {}, fillText() {}, strokeText() {}, arc() {}, ellipse() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      measureText: (t) => ({ width: String(t).length * 6 }),
      setLineDash() {}, stroke() {}, fill() {},
      beginPath() { flush(); cur = null; start = null; },
      moveTo(x, y) { cur = { x, y }; start = { x, y }; },
      lineTo(x, y) {
        if (cur) segs.push([cur, { x, y }]);
        cur = { x, y };
      },
      bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
        if (!cur) { cur = { x, y }; return; }
        let prev = cur;
        for (const pt of bez(cur, { x: c1x, y: c1y }, { x: c2x, y: c2y }, { x, y })) {
          segs.push([prev, pt]);
          prev = pt;
        }
        cur = { x, y };
      },
      closePath() {
        if (cur && start) segs.push([cur, start]);
        cur = start;
      },
    },
  };
}

/* Proper segment crossing: shared endpoints and collinear touching do not
 * count, only a genuine crossing of the interiors. */
function crosses(a, b) {
  const d = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const [p1, p2] = a;
  const [p3, p4] = b;
  const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
  const EPS = 1e-9;
  if (Math.abs(d1) < EPS || Math.abs(d2) < EPS || Math.abs(d3) < EPS || Math.abs(d4) < EPS) {
    return false;
  }
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

const rec = pathRecorder();
// A stub stands in for an element, so it carries what an element carries.
// Without dataset, hostHeight()'s test for a dash canvas threw here and
// nowhere in a browser - a harness-only failure, which is the trap this
// file's own comment warns about.
const canvas = { width: 420, height: 420, style: makeStyle(), dataset: {},
  parentElement: { clientWidth: 380, clientHeight: 380 },
  getContext: () => rec.ctx };

const stubNode = () => makeElement();

const sandbox = {
  URLSearchParams,
  URL,
  console, performance, Math, Date, JSON, Object, Array, Number, String, Map, Set,
  requestAnimationFrame: () => 0,
  setInterval: () => 0, clearInterval: () => {},
  setTimeout: () => 0, clearTimeout: () => {},
  WebSocket: function () { this.addEventListener = () => {}; this.readyState = 0; },
  CSS: { escape: (v) => v },
  location: { protocol: "http:", host: "localhost", hash: "" },
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  addEventListener: () => {},
  navigator: {}, localStorage: { getItem: () => null, setItem: () => {} },
  fetch: () => Promise.resolve({ ok: true, json: async () => ({}) }),
  devicePixelRatio: 1,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.document = {
  documentElement: { dataset: {}, style: makeStyle() },
  querySelector: (sel) => (sel === "#surround-scope" ? canvas : stubNode()),
  querySelectorAll: () => [],
  addEventListener: () => {},
  createElement: () => stubNode(),
  body: stubNode(),
};
vm.createContext(sandbox);
vm.runInContext(
  src + "\n;globalThis.__api = { paintSurroundScope, SURROUND_LAYOUTS, state };",
  sandbox, { filename: "app.js" },
);
const api = sandbox.__api;
if (typeof api.paintSurroundScope !== "function") {
  console.error("scope-check: app.js does not export paintSurroundScope");
  process.exit(1);
}

/* Level sets chosen to be awkward: equal everywhere is symmetric and would
 * hide an ordering fault, so these are lopsided, and one puts the rear pair
 * far above the fronts - the case that tangled worst. */
const CASES = {
  "quiet mix":    [-52, -48, -58, -70, -55, -54, -60, -57],
  "front heavy":  [-8, -10, -14, -30, -46, -44, -50, -52],
  "rears loud":   [-44, -46, -50, -30, -9, -11, -7, -12],
  "one hot":      [-60, -60, -60, -60, -60, -6, -60, -60],
};

let failures = 0;
for (const [layout, speakers] of Object.entries(api.SURROUND_LAYOUTS)) {
  for (const [name, dbs] of Object.entries(CASES)) {
    const levels = speakers.map((sp, i) => ({
      ...sp, key: `out/${i}`, db: dbs[i % dbs.length], present: true, raw: dbs[i % dbs.length],
    }));
    rec.reset();
    api.paintSurroundScope(1000, levels);

    const paths = rec.finish();
    // The outline is the longest path in the frame; the spokes and ticks are
    // one segment each, and the rings are arcs, which are not recorded.
    const outline = paths.reduce((a, b) => (b.length > a.length ? b : a), []);
    if (outline.length < 10) {
      failures++;
      console.error(`  FAIL  ${layout} / ${name}: the outline has ${outline.length} segments and encloses nothing`);
    }
    let hits = 0;
    for (let i = 0; i < outline.length; i++) {
      for (let j = i + 2; j < outline.length; j++) {
        if (crosses(outline[i], outline[j])) hits++;
      }
    }
    if (hits) {
      failures++;
      console.error(
        `  FAIL  ${layout} / ${name}: outline crosses itself ` +
        `(${hits} crossing${hits === 1 ? "" : "s"} across ${outline.length} segments)`);
    } else {
      console.log(`  ok    ${layout.padEnd(7)} ${name.padEnd(12)} ${String(outline.length).padStart(3)} segments, simple`);
    }
  }
}

// The mark names a speaker only when it clearly leads.
const { app } = makeSandbox(["loudestSpeaker", "levelLean", "overallLevel", "differenceText", "SURROUND_LAYOUTS"]);
const scope = {};
const mark = (levels) => app.loudestSpeaker(scope, Object.entries(levels).map(([id, db]) => ({ id, db, present: true })), 60)?.id ?? null;
for (const [levels, want, why] of [
  [{ L: -30.4, R: -32.4, SL: -30.7 }, null, "nearly equal speakers"],
  [{ L: -34, R: -34, C: -30 }, "C", "a centre that leads"],
  [{ L: -31, R: -34, C: -30 }, "C", "a lead that got smaller"],
  [{ L: -30.2, R: -34, C: -30 }, null, "a lead that is gone"],
  [{ L: -90, R: -90 }, null, "silence"],
]) {
  const got = mark(levels);
  if (got !== want) { failures++; console.error(`  FAIL  ${why}: marked ${got}, not ${want}`); }
}

for (const [diff, want] of [[2.4, "SL +2.4 dB"], [-2.4, "L +2.4 dB"], [0.02, "equal"]]) {
  if (app.differenceText("L", "SL", diff) !== want) { failures++; console.error(`  FAIL  a difference of ${diff} reads ${app.differenceText("L", "SL", diff)}`); }
}
// The dot: in the centre when all are equal, on a speaker that plays alone.
for (const [name, layout] of Object.entries(app.SURROUND_LAYOUTS)) {
  const spokes = layout.filter((sp) => !sp.lfe);
  const lean = (db) => app.levelLean(spokes.map((sp) => ({ ...sp, present: true, db: db(sp) })), 60);
  const even = lean(() => -20);
  if (Math.hypot(even.x, even.y) > 1e-9) { failures++; console.error(`  FAIL  ${name}: equal levels put the dot at ${even.x}, ${even.y}`); }
  for (const sp of spokes) {
    const one = lean((s) => (s === sp ? -20 : -90)), rad = (sp.angle * Math.PI) / 180;
    const want = name === "stereo" ? [Math.sign(sp.angle), 0] : [Math.sin(rad), Math.cos(rad)];
    if (Math.hypot(one.x - want[0], one.y - want[1]) > 1e-9) { failures++; console.error(`  FAIL  ${name}: ${sp.id} alone puts the dot at ${one.x}, ${one.y}`); }
  }
  if (lean(() => -90) !== null) { failures++; console.error(`  FAIL  ${name}: silence has a direction`); }
}

// The overall level adds powers: two equal speakers are 3 dB more, and the sub does not count.
{
  const sp = (db, lfe = false, present = true) => ({ db, lfe, present });
  for (const [list, want, why] of [
    [[sp(-20), sp(-90)], -20, "one speaker alone"], [[sp(-20), sp(-20)], -16.99, "two equal speakers"],
    [[sp(-20), sp(-3, true)], -20, "a loud sub"], [[sp(-20), sp(-3, false, false)], -20, "a speaker without a level"],
    [[sp(-90), sp(-90)], null, "silence"],
  ]) {
    const got = app.overallLevel(list, 60);
    if (want === null ? got !== null : !(Math.abs(got - want) < 0.01)) { failures++; console.error(`  FAIL  ${why}: overall ${got}, not ${want}`); }
  }
}

if (failures) {
  console.error(`\nscope check FAILED: ${failures} case${failures === 1 ? "" : "s"}`);
  process.exit(1);
}
console.log("\nscope check passed: the outline is a simple closed curve in every layout");
