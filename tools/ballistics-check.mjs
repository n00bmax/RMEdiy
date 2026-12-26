/* Measures the meter chain's effective time constant.
 *
 * "Less responsive than TotalMix" was measured, not guessed: a screen
 * recording with both on it gave TotalMix an effective tau of 453 ms and
 * RMEdiy 4590 ms - ten times slower. That is the number this script keeps
 * honest, by driving the real ballistics with a level stream at the rate
 * TotalMix actually sends and fitting tau to the output the same way.
 *
 * It fails if a face drifts far from the target, so a change to the
 * ballistics cannot quietly make the meters sluggish again.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeStyle } from "./lib/sandbox.mjs";

const TARGET_MS = 453;   // measured from TotalMix's own meters
const MAX_MS = 900;      // twice the target is already visibly behind

const src = readFileSync("web_static/app.js", "utf8");
const ctx = {
  console, performance, Math, Date, JSON, Object, Array, Number, String, Map, Set,
  requestAnimationFrame: () => 0,
  setInterval: () => 0, clearInterval: () => {},
  setTimeout: () => 0, clearTimeout: () => {},
  WebSocket: function () { this.addEventListener = () => {}; this.readyState = 0; },
  CSS: { escape: (v) => v },
  location: { protocol: "http:", host: "localhost", hash: "" },
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  addEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
  fetch: () => Promise.resolve({ ok: true, json: async () => ({}) }),
};
ctx.URLSearchParams = URLSearchParams;
ctx.URL = URL;
ctx.location = { protocol: "http:", host: "127.0.0.1:3333", pathname: "/", search: "", hash: "", href: "http://127.0.0.1:3333/" };
ctx.window = ctx;
ctx.globalThis = ctx;
// app.js boots itself at the end of the file, so the stubs have to be
// complete enough for wire() to run rather than just for the maths.
const stubNode = () => ({
  addEventListener: () => {}, removeEventListener: () => {},
  classList: { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false },
  dataset: {}, style: makeStyle(), value: "", checked: false, textContent: "", innerHTML: "",
  hidden: false, querySelector: () => stubNode(), querySelectorAll: () => [],
  appendChild: () => {}, getContext: () => null, getBoundingClientRect: () => ({ width: 0, height: 0, left: 0, top: 0 }),
  parentElement: null, previousElementSibling: null, nextElementSibling: null,
});
ctx.document = {
  documentElement: { dataset: {}, style: makeStyle() },
  querySelector: () => stubNode(),
  querySelectorAll: () => [],
  addEventListener: () => {},
  createElement: () => stubNode(),
  body: stubNode(),
};
vm.createContext(ctx);
vm.runInContext(src + "\n;globalThis.__api = { ballistic, vuBallistic, resolveLevel, state, surroundState, meterOpts, BALLISTIC_PRESETS, BALLISTIC_DEFAULTS, setFrameAt: (t) => { lastFrameAt = t; } };", ctx);
const api = ctx.__api;

/* Step response, which is what a time constant actually means.
 *
 * A first attempt fitted tau from the lag-1 autocorrelation of the output
 * while driving it with a square wave. That measures the *input's* period,
 * not the filter's: a perfectly instant meter following a 1 Hz square comes
 * out looking enormously slow. Driving a single step and timing the response
 * is unambiguous.
 *
 * Levels are stepped at the rate TotalMix actually sends, so the source's
 * own quantisation is part of the measurement. That rate is 20 Hz with Peak
 * Hold off and the bandwidth limiter at none - measured on a UFX+ at 20.1,
 * 20.8 and 21.2 Hz. It used to say 4 Hz here, which was the rate through
 * those two throttles, and it mattered: a ballistic measured against a
 * source that steps five times slower than the real one is being asked a
 * question nobody has.
 */
const FPS = 60;
const DATA_HZ = 20;
const HI = -12;
const LO = -32;

// Run one step and return ms to cover 63% of it - one time constant.
function stepTime(style, from, to) {
  const key = `t${Math.random()}`;
  let now = 0;
  let shown = from;
  const settle = FPS * 3;
  const frames = FPS * 6;
  const every = Math.round(FPS / DATA_HZ);

  for (let i = 0; i < settle; i += 1) {
    now += 1000 / FPS;
    api.setFrameAt(now - 1000 / FPS);
    shown = api.resolveLevel({ key, db: from, label: "T", present: true }, now, style).db;
  }
  const start = shown === -Infinity ? LO : shown;
  const goal = start + (to - start) * 0.63;
  const startedAt = now;
  let source = from;

  for (let i = 0; i < frames; i += 1) {
    now += 1000 / FPS;
    if (i % every === 0) source = to;
    api.setFrameAt(now - 1000 / FPS);
    const v = api.resolveLevel({ key, db: source, label: "T", present: true }, now, style).db;
    shown = v === -Infinity ? LO : v;
    const reached = to > start ? shown >= goal : shown <= goal;
    if (reached) return now - startedAt;
  }
  return Infinity;
}

let failed = false;
console.log("  step response, 63% of a 20 dB step (TotalMix's own meters measure ~453 ms):");
for (const style of ["digital", "analogue", "dorrough"]) {
  const attack = stepTime(style, LO, HI);
  const release = stepTime(style, HI, LO);
  const worst = Math.max(attack, release);
  const limit = style === "analogue" ? 1200 : MAX_MS;
  const verdict = worst <= limit ? "ok" : "TOO SLOW";
  if (worst > limit) failed = true;
  const f = (v) => (Number.isFinite(v) ? `${v.toFixed(0)} ms`.padStart(7) : "   never");
  console.log(`  ${style.padEnd(9)} attack ${f(attack)}   release ${f(release)}   limit ${limit} ms  ${verdict}`);
}
/* The settings have to actually reach the integrators.
 *
 * Exposing five constants in a dialog is worth nothing if the dialog writes
 * somewhere the maths does not read - and that failure is silent, because
 * the meters keep working perfectly at their old speed. So the presets are
 * measured, and Fast must come out faster than Slow by a wide margin on
 * every face. */
console.log("\n  the Response presets must change what is measured:");
const measured = {};
for (const preset of ["fast", "standard", "slow"]) {
  Object.assign(api.meterOpts, api.BALLISTIC_PRESETS[preset]);
  measured[preset] = {};
  const parts = [];
  for (const style of ["digital", "analogue", "dorrough"]) {
    const attack = stepTime(style, LO, HI);
    measured[preset][style] = attack;
    parts.push(`${style} ${Number.isFinite(attack) ? `${attack.toFixed(0)} ms` : "never"}`);
  }
  console.log(`  ${preset.padEnd(9)} ${parts.join("   ")}`);
}
Object.assign(api.meterOpts, api.BALLISTIC_DEFAULTS);

for (const style of ["digital", "analogue", "dorrough"]) {
  const fast = measured.fast[style];
  const slow = measured.slow[style];
  if (!(Number.isFinite(fast) && Number.isFinite(slow) && slow > fast * 1.5)) {
    failed = true;
    console.error(`  FAIL ${style}: Fast (${fast}) is not clearly quicker than Slow (${slow}) - ` +
      "the setting is not reaching the integrator");
  }
}

if (failed) {
  console.error("\nA face is slower than its limit, or a ballistics setting is not wired");
  console.error("through. A meter that lags reads as broken even when the paint loop is fine.");
  process.exit(1);
}
console.log("\nballistics check passed");
