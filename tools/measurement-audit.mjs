// Offline probes of the actual embedded console. Assertions check invariants.
// Other lines report measured behaviour, including known problems, for comparison.
import { makeSandbox } from "./lib/sandbox.mjs";
import assert from "node:assert/strict";
const { app: a, sandbox, $ } = makeSandbox([
  "state", "meterOpts", "BALLISTIC_PRESETS", "frameShown", "noteMeterArrivals", "meterLevel", "resolveLevel",
  "dorroughValues", "dorroughPeak", "peakFor", "vuBallistic", "meterPercent", "lfeTrimmed", "printedLevel",
  "correlationOf", "mixSides", "powerAverage", "loudFigures", "noteRMSFrame", "noteLoudness", "integratedLoudness",
  "surroundFigures", "levelLean", "scopeRim", "passes", "bandLevels", "autoFloor", "measuredTogether", "dorroughFine",
  "noteRMSArrivals", "pastBalance", "pastFigures", "keepPast", "session", "noteSession", "deviceHold", "signalCells",
  "drawDorroughLeds", "dorroughSides", "faderPos", "faderDb", "adi8qsStep", "formatLevel", "formatDB", "ballistic", "countOver",
  "biquad", "magnitudeDB", "lowCutDB", "curveAt", "curveMiss", "hzToX", "xToHz", "rmsReading",
  "newBandMean", "noteBandMean", "bandMean", "smoothBands", "levelsAt", "notePreArrivals", "heldPeak",
  "FULL_SCALE_DB", "forgetPeaks", "preHeld", "prePoint", "phaseAt", "phaseData", "notePhase", "glideSides",
  "dorroughLo", "levelAt"
]);
await new Promise(r => setTimeout(r, 80));
let now = 10000, id = 0;
sandbox.performance.now = () => now;
const noteRMS = a.noteRMSArrivals;
const { state: s, meterOpts: m } = a;
s.channels = []; s.sends = []; s.controls = [];
const defaultMode = m.dorroughMode;
const round = v => Number(v.toFixed(3));
const near = (got, want, eps = 1e-6) => assert.ok(Math.abs(got - want) < eps, got + " vs " + want);
const db = p => 10 * Math.log10(p);
const power = x => 10 ** (x / 10);
const row = (...v) => console.log(...v);
const reset = () => { Object.assign(m, a.BALLISTIC_PRESETS.standard, { dorroughMode: "loudness", holdSource: "local", lfeTrim: 10, autoScale: false }); s.peakHold = true; s.meterFloor = 60; };
reset();
// 20 Hz snapshots timed independently of drawing. Record the first 63% crossing
// after the arriving step, including any presentation buffer. No audio-hardware lag.
function step(face, mode, rms, up, fps, impulseMs = 0) {
  m.dorroughMode = mode;
  const key = "pb/" + (++id), from = up ? -32 : -12, to = up ? -12 : -32;
  const start = now + 4000, dt = 1000 / fps;
  s.status = { totalmix: { rms_feed: rms ? { port: 7009, levels: true, post_fx: true } : {} }, audio: {} };
  let crossed = null, top = -Infinity, next = -4000;
  for (let i = -4 * fps; i <= 3 * fps; i++) {
    const elapsed = i * dt;
    now = start + elapsed;
    while (next <= elapsed + .00001) {
      const v = next < 0 || impulseMs && next >= impulseMs ? from : to;
      s.meters = { [key]: v }; a.noteMeterArrivals(s.meters, start + next);
      s.rms = { [key]: [v, v] }; s.rmsAt = start + next;
      if (rms) noteRMS(s.rms, s.rmsAt);
      next += 50;
    }
    a.frameShown(now - dt);
    const raw = a.meterLevel(key, face);
    const f = a.resolveLevel({ key, db: raw, present: true }, now, face);
    const v = impulseMs ? f.peak ?? f.db : f.db;
    if (elapsed >= 0 && crossed === null && (v - from) / (to - from) >= .63) crossed = elapsed;
    top = Math.max(top, v);
  }
  return round(impulseMs ? top : crossed ?? Infinity);
}
row("Default Dorrough mode", defaultMode, "RMS buffer", !!noteRMS);
for (const [face, mode, rms] of [["digital", "level", false], ["dorrough", "level", true], ["dorrough", "loudness", false], ["dorrough", "loudness", true], ["dorrough", "fine", true], ["analogue", "level", false], ["analogue", "level", true]]) {
  const values = [30, 60, 120].map(fps => [true, false].map(up => step(face, mode, rms, up, fps)).join("/"));
  row("Step ms 30/60/120 fps", face, mode, rms ? "Remote" : "OSC", ...values);
}
for (const [preset, opts] of Object.entries(a.BALLISTIC_PRESETS)) {
  Object.assign(m, opts);
  row("Preset", preset, "digital rise/fall", step("digital", "level", false, true, 60), step("digital", "level", false, false, 60),
    "VU fallback/Remote", step("analogue", "level", false, true, 60), step("analogue", "level", true, true, 60),
    "Dorrough fallback/Remote", step("dorrough", "loudness", false, true, 60), step("dorrough", "loudness", true, true, 60));
}
reset();
for (const ms of [50, 100, 150]) {
  row(ms + " ms peak at -12, 15/20/30/60/120 fps", ...[15, 20, 30, 60, 120].map(f => step("dorrough", "loudness", true, true, f, ms)));
}
reset();
let t99, amp300;
a.frameShown(now - 1);
a.vuBallistic("unit", null, now);
for (let i = 1; i <= 1600; i++) {
  now++; a.frameShown(now - 1);
  const amp = 10 ** (a.vuBallistic("unit", 0, now) / 20);
  if (i === 300) amp300 = amp;
  if (!t99 && amp >= .99) t99 = i;
}
row("VU linear amplitude at 300 ms", round(amp300), "99% at", t99);
for (const face of ["digital", "dorrough", "analogue"]) {
  for (const remote of [false, true]) {
    const key = "pb/" + (++id), right = "pb/" + (++id), keys = [key, right];
    s.status = { totalmix: { rms_feed: remote ? { port: 7009 } : {} } };
    s.meters = { [key]: -54, [right]: -6 }; s.rms = { [key]: [-60, -54], [right]: [-12, -6] };
    let val;
    for (let i = 0; i < 200; i++) {
      a.frameShown(now); now += 20; s.rmsAt = now;
      val = a.resolveLevel({ key, keys, db: -6, present: true }, now, face);
    }
    row("Stereo raw -54/-6 RMS -60/-12", face, remote ? "Remote" : "OSC", "levels", ...val.sides.map(x => round(x.db)), "peaks", ...val.sides.map(x => x.peak ?? "--"));
    if (face === "dorrough") {
      const own = a.dorroughValues(val, now);
      const lanes = a.dorroughSides(val, now, own);
      row("Stereo lane holds after pair", ...lanes.map(v => v.hold));
    }
  }
}
s.status = {}; s.meters = {};
for (const fall of [6, 22, 40]) {
  m.peakFallDbS = fall;
  const result = [a.peakFor, a.dorroughPeak].map(fn => {
    const key = "hold" + (++id);
    fn(key, -1, now);
    near(fn(key, -80, now + m.holdMs), -1);
    return -1 - fn(key, -80, now + m.holdMs + 1000);
  });
  row("Hold fall setting", fall, "digital and Dorrough dB/s", ...result);
}
reset();
m.holdSource = "device"; s.holdsAt = now; s.holds = { "pb/0": -2 };
near(a.deviceHold("pb/0", -9), -2);
now += 3001; assert.equal(a.deviceHold("pb/0", -9), undefined);
reset();
const inside = a.dorroughValues({ key: "inside", rms: true, db: -18, peak: -35 }, now);
row("Dorrough -18/-35", inside.avg, inside.peak, inside.hold);
for (const rms of [true, false]) {
  const mask = [0, 1, 5, 12].map(width => {
    m.dorroughGap = width;
    const leds = {};
    const ctx = { fillRect(x) { leds[x / 4 - 40] = this.globalAlpha; } };
    a.drawDorroughLeds(ctx, {}, { lo: -40, avg: -12, peak: -12, hold: null, key: "led" + (++id), rms }, false, 0, 4, 0, 12, now);
    return Object.keys(leds).filter(k => Number(k) < -12 && leds[k] <= .1).length;
  });
  row("Dark LEDs for setting 0/1/5/12", rms ? "Remote" : "fallback", mask);
}
a.peakFor("reset", -2, now); a.dorroughPeak("reset", -2, now);
$("reset-peaks").dispatchEvent({ type: "click" });
row("Hold after Reset peaks, digital and Dorrough", a.peakFor("reset", -45, now + 100), a.dorroughPeak("reset", -45, now + 100));
a.frameShown(now - 16); a.ballistic("away", -1, now);
now += 5000; a.frameShown(now - 16);
row("Digital after 5 s off view, now -50", a.ballistic("away", -50, now));
row("Fine scale -60,-40,-21,-20,-18,-16,-14,0", ...[-60, -40, -21, -20, -18, -16, -14, 0].map(v => a.dorroughFine(v, -60)));
const clipped = a.dorroughValues({ key: "sub", rms: true, lfe: true, db: -8, peak: a.lfeTrimmed(-4, true) }, now);
row("LFE -4 dBFS, +10 dB drawn, numeric peak after scale clamp", a.printedLevel(clipped.peak, { lfe: true }));
row("Scale -65.1/-65/-64.9 at floor 90", ...[-65.1, -65, -64.9].map(x => round(a.meterPercent(x, 90))));
for (const floor of [40, 60, 90]) {
  let last = 0;
  for (let i = -floor * 10; i <= 0; i++) {
    const p = a.meterPercent(i / 10, floor);
    assert.ok(p + 1e-6 >= last && p <= 100); last = p;
  }
  near(last, 100);
}
let times = [];
for (const v of [-36.9, -37.1, -36.9, -37.1]) { now += 510; s.meters = { one: v }; times.push(a.autoFloor(now)) }
row("Auto floor for +/-0.1 dB about -37", ...times);
const sp = (id, angle, db, present = true) => ({ id, angle, db, present });
s.meterFloor = 90;
row("Balance -70/-80 at 90 dB floor", JSON.stringify(a.surroundFigures([sp("L", -30, -70), sp("R", 30, -80)], 90)));
row("Dot -70/-80 and silence at 90 dB floor", a.levelLean([sp("L", -30, -70), sp("R", 30, -80)], 90), a.levelLean([sp("L", -30, -100), sp("R", 30, -100)], 90));
const canvas = {}; a.scopeRim(canvas, -50, 60, now);
row("Rim after rise to -1", ...[16, 150, 300, 1000].map(dt => round(a.scopeRim(canvas, -1, 60, now + dt))));
for (const x of [-1, 0, 1]) near(a.correlationOf({ ll: 1, rr: .25, lr: .5 * x }), x);
near(a.mixSides({ at: 0, ll: 0, rr: 0, lr: 0 }, { ll: 1, rr: 1, lr: 1 }, 200).lr, 1 - Math.exp(-1));
near(a.powerAverage("p", 0, .15, now), 0);
near(a.powerAverage("p", -20, .15, now + 150), db(.01 + .99 * Math.exp(-1)));
s.status = { audio: { channels: ["out/0", "out/14", "out/15"], assigned: { "out/0": "out/14" }, devices: [null, ["out/14", "out/15"]] } };
row("Duplicate and separate channels", a.measuredTogether(["out/0", "out/14"]), a.measuredTogether(["out/0", "out/15"]));
s.audio = { bands: { l: [0], r: [-20] } }; s.audioAt = now; s.status.audio.bands = [1000];
// Since 9c5a57c a stereo band shows its louder side. Exercise both directions.
near(a.bandLevels({ keys: ["l", "r"] })[0], 0);
s.audio.bands = { l: [-21, -3], r: [-7, -37] };
s.status.audio.bands = [250, 1000];
assert.deepEqual(Array.from(a.bandLevels({ keys: ["l", "r"] })), [-7, -3]);
const card = { cells: new Map() }, cell = { keys: ["pb/0"] };
const figures = () => a.loudFigures(card, cell, now);
let n = 0;
const feed = (value, dt = 100) => {
  now += dt; figures();
  n += dt / 100;
  a.noteLoudness({ "pb/0": { n, run: 1, p: [-9], b: [value] } }, now);
  return figures();
};
figures();
a.noteLoudness({ "pb/0": { n: 0, run: 1, p: [], b: [] } }, now);
for (let i = 0; i < 30; i++)feed(-23);
near(figures().lufs, -23); near(figures().short, -23);
row("Short-term after 900 ms hole, then -60", feed(-60, 900).short, "missed", figures().missed);
a.noteRMSFrame({ "pb/0": [-40, -1] }, now);
row("New session with old Remote hold -1, RMS -40, dynamics", figures().dynamics);
// Short device holds can still overlap the start of the local card.
const formerStatus = s.status;
s.status = { ...s.status, totalmix: { rms_feed: { levels: true, port: 7009, post_fx: true } } };
const recentCard = { cells: new Map() }, recentCell = { keys: ["pb/22"] };
a.loudFigures(recentCard, recentCell, now);
a.noteRMSFrame({ "pb/22": [-40, -1] }, now);
row("New session with short Remote hold -1, RMS -40, dynamics", a.loudFigures(recentCard, recentCell, now).dynamics);
s.status = formerStatus;
// Exercise the fresh bank used at handover, then the older protocol as a control.
const switched = { cells: new Map() }, switchedCell = { keys: ["pb/21"] };
const readSwitch = () => a.loudFigures(switched, switchedCell, now);
readSwitch();
a.noteLoudness({ "pb/21": { n: 0, run: 8, b: [], p: [] } }, now);
now += 100;
a.noteLoudness({ "pb/21": { n: 1, run: 8, b: [-35], p: [-30] } }, now);
row("Before switch", JSON.stringify(readSwitch()));
a.noteLoudness({ "pb/21": { n: 0, run: 10, b: [], p: [] } }, now);
row("Switch to fresh bank", JSON.stringify(readSwitch()));
a.noteLoudness({ "pb/21": { n: 50, run: 9, b: Array(5).fill(-10), p: Array(5).fill(-1) } }, now);
row("Legacy control, switching to a populated bank", JSON.stringify(readSwitch()));
const bins = new Map();
const second = { cells: new Map() }, testCell = { keys: ["pb/13"] };
let seq = 0;
a.loudFigures(second, testCell, now);
a.noteLoudness({ "pb/13": { n: 0, run: 2, p: [], b: [] } }, now);
for (const level of [-4.01, ...Array(13).fill(-30.04)]) {
  now += 100;
  a.loudFigures(second, testCell, now);
  a.noteLoudness({ "pb/13": { n: ++seq, run: 2, p: [-1], b: [level] } }, now);
}
const high = (power(-4.01) + 3 * power(-30.04)) / 4;
row("Near-gate 14 tenths, high block, gate, low block, integrated", round(db(high)), round(db((high + 10 * power(-30.04)) / 11) - 10), -30.04, round(a.loudFigures(second, testCell, now).lufs));
const bin = (level, count) => ({ n: count, all: Array(count).fill(power(level)), low: power(level), high: power(level), power: power(level) * count });
for (const [db, n] of [[-10, 1], [-30, 10]]) bins.set(db * 10, bin(db,n));
row("Relative gate equality (-10 x1, -30 x10), strict result -10, displayed", a.integratedLoudness(bins));
bins.delete(-300);
bins.set(-330, bin(-33, 10));
near(a.integratedLoudness(bins), -10);
const threshold = new Set();
row("Rearm at -3.05", ...[0, -3.05, 0, -3.1, 0].map(v => a.passes(threshold, "test", v, -.05)));
s.channels = [8, 9].map(index => ({ key: "pb/" + index, bus: "pb", type: "playback", index, name: "Playback " + index }));
m.pairOverrides = { "pb/8": "stereo" };
row("Pair key", JSON.stringify(a.signalCells(s.channels)));
for (const v of [0, -1, 0, -1, 0]) a.noteSession({ "pb/8": v }, Date.now());
row("0/-1/0/-1/0 session count and event rows", a.session.byKey.get("pb/8").full, a.session.events.filter(e => e.key === "pb/8").length);
row("Meter and fader formatting -75", a.formatLevel(-75), a.formatDB(-75));
row("Overview near-clip count at -0.1", a.countOver("pb/30", -.1));
let worst = 0;
for (let i = -650; i <= 60; i++)worst = Math.max(worst, Math.abs(a.faderDb(a.faderPos(i / 10)) - i / 10));
row("Fader round-trip worst dB", round(worst));
[-144, -60, -30, -12, -6, -3, -1, 0].forEach((level, i) => assert.equal(a.adi8qsStep(level), i));
const pack = levels => { const bytes = Buffer.alloc(2 * levels.length); levels.forEach((v, i) => bytes.writeInt16LE(v === null ? -32768 : Math.round(10 * v), 2 * i)); return bytes.toString("base64"); };
const history = (rms, peak) => ({ rms: pack(rms), peak: pack(peak) });
a.keepPast({ first: 100, last: 102, channels: { l: history([-20, null, -30], [-10, null, -20]), r: history([-30, null, -40], [-15, null, -25]) } });
near(a.pastBalance(["l", "r"], 3).average, 10);
const historyPair = a.pastFigures(["l", "r"], 3);
near(historyPair.average, db((.01 + .001 + .001 + .0001) / 4), 1e-4);
near(historyPair.highest, -10);
row("History 10 dB balance with gap; pair RMS, max", round(historyPair.average), historyPair.highest);
// A run of equal packets ending with a step. At 100 ms in the past both
// streams were actually -40. Interpolation should preserve that observation.
s.status = { totalmix: { rms_feed: { port: 7009 } } };
for (const v of [-40, -40, -40, -40, -10]) {
  now += 50;
  s.meters = { test: v }; s.rms = { test: [v, v] }; s.rmsAt = now;
  a.noteMeterArrivals(s.meters, now); noteRMS(s.rms, now);
}
row("100 ms lookback after -40/-40/-40/-40/-10, OSC fallback vs RMS", a.meterLevel("test", "dorrough"), a.rmsReading(["test"], now, "dorrough").avg);
// Candidate: keep the timestamp of the last equal snapshot as a second
// anchor. This preserves the old value until the final 50 ms interval.
const anchors = { t: [now - 200, now - 50, now], v: [-40, -40, -10] };
near(a.levelAt(anchors, -10, 100), -40);
near(a.levelAt(anchors, -10, 25), -25);
s.status.totalmix.rms_feed.levels = true;
for (const v of [-40, -40, -40, -40, -10]) {
  now += 50;
  s.meters = { fresh: v };
  a.noteMeterArrivals(s.meters, now);
}
row("100 ms lookback for steady Remote peak", a.meterLevel("fresh", "dorrough"));

// Calculated EQ and REW previews. No filters are sent to hardware.
for (const hz of [20, 100, 1000, 5000, 16000, 20000]) {
  near(a.xToHz(a.hzToX(hz, 721), 721), hz);
  for (const gain of [-12, 0, 6]) {
    for (const type of ["peaking", "lowshelf", "highshelf"]) {
      near(a.magnitudeDB(a.biquad(type, hz, gain, .707), hz), type === "peaking" ? gain : gain / 2);
    }
  }
  for (const type of ["highpass", "lowpass"]) {
    near(a.magnitudeDB(a.biquad(type, hz, 0, Math.SQRT1_2), hz), db(.5));
  }
}
for (const slope of [1, 2, 3, 4]) near(a.lowCutDB(80, slope, 80), db(.5));
const target = { start: 100, ppo: 1, db: [0, 0, 0, 0] };
near(a.curveAt({ ...target, db: [1, 3, 5, 7] }, 100 * Math.SQRT2), 2);
near(a.curveMiss({ ...target, db: [-3, -3, -3, -3] }, target, 100, 400).average, 3);
row("Room curve at last exact sample, expected 0", a.curveAt(target, 800));
// Reproduce a channel displayed before/after effects as the pre feed starts.
reset();
const fx = "out/60";
s.status = { totalmix: { rms_feed: { port: 7009, levels: true, live: true } } };
s.meters = { [fx]: -3 };
s.pre = { [fx]: [-44, -40] };
s.rms = { [fx]: [-6, -3] };
s.rmsAt = now;
a.noteMeterArrivals(s.meters, now);
const readPoint = () => a.levelsAt("pre", () => {
  const raw = a.meterLevel(fx, "digital");
  const x = a.resolveLevel({ key: fx, db: raw }, now, "digital");
  return [a.prePoint(), raw, round(x.db), a.heldPeak(x, x, now)];
});
a.forgetPeaks();
s.preAt = now - 2000;
a.frameShown(now - 16);
const pending = readPoint();
a.frameShown(now); now += 16;
s.preAt = now;
a.notePreArrivals(s.pre, now);
row("Pre unavailable -> live [isPre, source, digital, held]", pending, readPoint());
a.forgetPeaks();
row("Pre after clearing the old point", readPoint());
s.status.totalmix.rms_feed.levels = false;
row("Long hold, mixer RMS [isPre, RMS, mark, ordinary peak]", a.levelsAt("pre", () =>
  [a.prePoint(), a.rmsReading([fx], now).avg, a.preHeld(fx), a.meterLevel(fx)], false));
// The analogue lamp currently receives the held number in drawing coordinates.
for (const hold of [true, false]) {
  s.peakHold = hold;
  const sub = { key: "out/77", lfe: true, db: -12, top: hold ? 6 : 10 };
  const v = a.heldPeak(sub, sub, now);
  row("LFE actual peak, local hold, lamp input, lit", sub.top - m.lfeTrim, hold, v, v >= a.FULL_SCALE_DB);
}
reset();
// A browser that paints once per 100 ms sees only every second 50 ms packet.
const allBands = a.newBandMean("all", 1), drawn = a.newBandMean("drawn", 1);
s.audio = { s: .05 };
for (let i = 0; i < 20; ++i) {
  now += 50;
  s.audioAt = now;
  const levels = [i % 2 ? -40 : -10];
  a.noteBandMean(allBands, levels);
  if (i % 2) a.noteBandMean(drawn, levels);
}
row("Spectrum 20 Hz all vs 10 Hz paints", round(a.bandMean(allBands)[0]), round(a.bandMean(drawn)[0]));
near(a.bandMean(allBands)[0], db((power(-10) + power(-40)) / 2));
const changed = { key: "out/41", keys: ["out/41"] };
const initial = a.smoothBands(changed, [-1], now);
now += 50;
row("Spectrum same key after source change -1 -> -60", initial[0], round(a.smoothBands(changed, [-60], now)[0]));
// Reopen a live phase plot on the same pair with a reversed signal after stale data.
const ph = "pb/42,pb/43";
a.phaseAt.set(ph, now);
for (const sign of [1, -1]) {
  a.notePhase({ [ph]: { ll: .1, rr: .1, lr: .1 * sign, p: [5000, 5000 * sign] } }, now);
  const d = a.phaseData.get(ph);
  row("Phase after gap, input sign, correlation, visible frames", sign, round(a.correlationOf(a.glideSides(d, now))), d.trail.length);
  now += 700;
}
m.floorPerFace = true;
m.autoScale = false;
m.floorBy = { digital: 90, dorrough: 40 };
s.meterStyle = "digital";
row("Dorrough scale with a digital page, set to 40", a.dorroughLo());
row("All reference assertions passed. Reported edge cases require interpretation.");
