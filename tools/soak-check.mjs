/* Runs the console for thousands of frames and fails if its per-frame cost,
 * or anything it keeps, grows without bound.
 *
 * "It is responsive for a few seconds then lags" is not a rate problem and
 * not a paint problem - both of those are steady. It is something
 * accumulating, and that is invisible to every other check here, which all
 * run a handful of frames and exit. This drives the real paint loop with a
 * real meter stream and watches the numbers that should be flat.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeStyle, makeElement } from "./lib/sandbox.mjs";

const src = readFileSync("web_static/app.js", "utf8");

let rafCount = 0;
const sharedParent = { clientWidth: 900, hidden: false, dataset: {}, style: makeStyle(),
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false } };
const stub = () => ({ ...makeElement(),
  textContent: "", innerHTML: "", value: "", dataset: {}, style: makeStyle(),
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  addEventListener() {}, removeEventListener() {}, hidden: false, checked: false,
  disabled: false, width: 600, height: 300,
  querySelector: () => stub(), querySelectorAll: () => [], appendChild() {},
  closest: () => null, getContext: () => ctx2d(),
  getBoundingClientRect: () => ({ width: 600, height: 300, left: 0, top: 0 }),
  parentElement: sharedParent,
  previousElementSibling: null, nextElementSibling: null,
});
const ctx2d = () => new Proxy({}, {
  get: (_, k) => {
    if (k === "canvas") return { width: 600, height: 300 };
    if (k === "measureText") return () => ({ width: 10 });
    if (k === "createLinearGradient" || k === "createRadialGradient") {
      return () => ({ addColorStop() {} });
    }
    return () => {};
  },
  set: () => true,
});

const sandbox = {
  URLSearchParams,
  URL,
  console, performance, Math, Date, JSON, Object, Array, Number, String,
  Map, Set, RegExp, Boolean, Promise, Error, isNaN, parseFloat, parseInt,
  requestAnimationFrame: () => { rafCount += 1; return rafCount; },
  setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
  WebSocket: function () { this.addEventListener = () => {}; this.readyState = 1; this.send = () => {}; },
  CSS: { escape: (v) => String(v).replace(/[^\w-]/g, "_") },
  location: { protocol: "http:", host: "localhost", hash: "" },
  getComputedStyle: () => ({ getPropertyValue: () => "#00e5ff" }),
  addEventListener() {},
  localStorage: { getItem: () => null, setItem() {} },
  fetch: () => Promise.resolve({ ok: true, json: async () => ({}), text: async () => "{}" }),
  devicePixelRatio: 1,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
/* One node per selector, for the life of the run.
 *
 * A stub that returns a fresh object each call makes any cache keyed on a
 * DOM node look like a leak, because every lookup is a new key. A browser
 * hands back the same element every time, so the harness must too or it
 * reports growth that only exists in the harness.
 */
const nodes = new Map();
const nodeFor = (sel) => {
  if (!nodes.has(sel)) nodes.set(sel, stub());
  return nodes.get(sel);
};
sandbox.document = {
  documentElement: { dataset: {}, style: makeStyle() },
  querySelector: (sel) => nodeFor(sel), querySelectorAll: () => [],
  addEventListener() {}, createElement: () => stub(), body: nodeFor("body"),
  hidden: false,
};
vm.createContext(sandbox);
vm.runInContext(
  src + `\n;globalThis.__api = { state, frame, handleFrame, setMeterStyle,
    displayedLevels, averageLevels, vuLevels, dorroughPeaks, overCounts,
    meterOpts, channelGroups };`,
  sandbox, { filename: "app.js" },
);
const api = sandbox.__api;

// A realistic channel set: three buses, the sizes a UFX+ reports.
const channels = [];
for (const [bus, n] of [["in", 62], ["pb", 64], ["out", 70]]) {
  for (let i = 0; i < n; i += 1) {
    channels.push({ key: `${bus}/${i}`, name: `${bus} ${i + 1}`, bus, index: i, type: bus });
  }
}
api.state.channels = channels;
api.state.channelsByKey = new Map(channels.map((c) => [c.key, c]));
api.state.status = { totalmix: { enabled: true, online: true } };

// widthCache is a WeakMap now and has no size to read; it cannot retain
// anything the page has dropped, which is the property that mattered.
const COLLECTIONS = ["displayedLevels", "averageLevels", "vuLevels", "dorroughPeaks",
  "overCounts"];
const sizes = () => Object.fromEntries(
  COLLECTIONS.map((n) => [n, api[n]?.size ?? 0]).concat([["peaks", api.state.peaks.size]]));

const FRAMES = 4000;
const BUCKET = 500;
let t = 1000;
const buckets = [];
let bucketStart = process.hrtime.bigint();

for (const style of ["digital", "dorrough"]) {
  api.setMeterStyle(style);
  for (const view of ["overview", "surround"]) {
    api.state.view = view;
    for (let f = 0; f < FRAMES; f += 1) {
      // A fresh meter snapshot, at the ~4 Hz per channel the desk delivers.
      if (f % 4 === 0) {
        const meters = {};
        for (const c of channels) {
          meters[c.key] = -60 + 50 * Math.abs(Math.sin((f + c.index) / 23));
        }
        api.handleFrame({ type: "meters", meters });
      }
      t += 16.7;
      api.frame(t);
      if ((f + 1) % BUCKET === 0) {
        const nowNs = process.hrtime.bigint();
        buckets.push({
          style, view, upto: f + 1,
          msPerFrame: Number(nowNs - bucketStart) / 1e6 / BUCKET,
          ...sizes(),
        });
        bucketStart = nowNs;
      }
    }
  }
}

console.log(`  ${buckets.length} buckets of ${BUCKET} frames\n`);
const head = ["style/view", "upto", "ms/frame", ...COLLECTIONS, "peaks"];
console.log("  " + head.map((h) => h.padEnd(h === "style/view" ? 20 : 15)).join(""));
for (const b of buckets) {
  const row = [`${b.style}/${b.view}`, String(b.upto), b.msPerFrame.toFixed(3),
    ...COLLECTIONS.map((c) => String(b[c])), String(b.peaks)];
  console.log("  " + row.map((v, i) => v.padEnd(i === 0 ? 20 : 15)).join(""));
}

// Fail on growth: the last bucket of a run must not be meaningfully slower
// than its second bucket, and nothing it keeps may still be growing.
let bad = 0;
const byRun = new Map();
for (const b of buckets) {
  const k = `${b.style}/${b.view}`;
  if (!byRun.has(k)) byRun.set(k, []);
  byRun.get(k).push(b);
}
for (const [run, list] of byRun) {
  if (list.length < 3) continue;
  const early = list[1];
  const late = list[list.length - 1];
  /* A ratio alone is not a measurement at this scale. A frame that costs
   * 0.17 ms and later costs 0.28 ms is 1.7x "slower" and is noise - on a
   * shared CI runner the scheduler moves it that far between samples, and
   * the check failed on a commit that only touched Markdown. The absolute
   * floor is what makes it mean something: a frame still under SLOW_MS is
   * two orders of magnitude inside the 16.7 ms budget whatever the ratio
   * did, and a real accumulation walks past it rather than wobbling.
   *
   * The retained-collection assertions below stay strict, because those
   * are counts rather than times and they are what actually catches a
   * leak. This one only catches work that grows with frame number. */
  const SLOW_MS = 2;
  const ratio = late.msPerFrame / Math.max(early.msPerFrame, 1e-6);
  if (ratio > 1.6 && late.msPerFrame > SLOW_MS) {
    bad += 1;
    console.error(`\n  FAIL ${run}: frame cost grew ${ratio.toFixed(2)}x ` +
      `(${early.msPerFrame.toFixed(3)} -> ${late.msPerFrame.toFixed(3)} ms)`);
  }
  for (const c of [...COLLECTIONS, "peaks"]) {
    if (late[c] > early[c]) {
      bad += 1;
      console.error(`\n  FAIL ${run}: ${c} still growing at frame ${late.upto} ` +
        `(${early[c]} -> ${late[c]})`);
    }
  }
}

if (bad) { console.error(`\nsoak check FAILED: ${bad} problems`); process.exit(1); }
console.log("\nsoak check passed: frame cost and retained state are both flat");
