/* The cards that show a stretch of time: what the server kept arrives in the right
 * second, a gap stays a gap, and the figures are worked out from power. */
import { makeElement, makeSandbox } from "./lib/sandbox.mjs";

const failures = [];
const near = (what, got, want, by = 0.06) => { if (!(Math.abs(got - want) <= by)) failures.push(`${what}: ${got}, want ${want}`); };
const { app, sandbox } = makeSandbox(["state", "extraForm", "extraColumns", "phaseFigures", "adi2Along", "adi2Path", "drawADI2Meters", "adi2SourceNote", "eqExtra", "askForPast", "meterPercent", "levelNow", "levelPast", "keepPast", "pastOf", "pastColumns", "pastFigures", "pastBalance", "activityCells", "activityCSV", "activityLayout",
  "surroundFigures", "scopeRim", "resolveLevel", "meterOpts", "curveCards", "noteCurves", "liveBands", "curveSays", "finePeaks", "toneQuality", "widen", "finePower", "fineDB", "hzStep", "stepHz", "noteText", "wireCurve", "newBandMean", "bandLevels", "noteBands", "bandMean", "bandsLoudness", "heatRGB", "DASH_ELEMENTS", "DASH_TEMPLATES", "normaliseItem", "dashPack", "dashOverlaps", "dashOptField",
  "integratedLoudness", "addToBin", "levelsAt", "meterLevel", "rmsReading", "deviceHold", "notePreArrivals", "preTrouble", "afterEffects", "fineColumn", "fineClear", "fineAt", "noteFine", "fineCards", "currentTheme", "invalidateTheme", "ballistic", "peakFor", "overLately", "forgetPeaks", "noteArrivals", "passes", "FULL_SCALE_DB"]);
await new Promise((r) => setTimeout(r, 80));

const pack = (values) => {
  const b = Buffer.alloc(values.length * 2);
  values.forEach((v, i) => b.writeInt16LE(v === null ? -32768 : Math.round(v * 10), i * 2));
  return b.toString("base64");
};
const frame = (first, rows) => {
  const channels = {};
  let n = 0;
  for (const key in rows) { channels[key] = { rms: pack(rows[key][0]), peak: pack(rows[key][1]) }; n = rows[key][0].length; }
  return { first, last: first + n - 1, channels };
};
const show = (list) => Array.from(list, (v) => (Number.isNaN(v) ? "-" : v.toFixed(1))).join(" ");

// The longest card may ask second, just after a shorter one.
{
  const asked = [], was = sandbox.fetch, clock = sandbox.performance.now;
  let now = 500000;
  sandbox.performance.now = () => now;
  sandbox.fetch = async (path) => { asked.push(String(path)); return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({}), text: async () => "{}" }; };
  for (let i = 0; i < 3; i++) { now += 1010; app.askForPast(60); app.askForPast(1800); await new Promise((r) => setTimeout(r, 5)); }
  if (!asked.some((path) => path.includes("seconds=1800"))) failures.push(`the half hour was never asked for: ${asked}`);
  sandbox.fetch = was;
  sandbox.performance.now = clock;
  Object.assign(app.levelPast, { last: 0, first: 0, askedAt: -Infinity });
  app.levelPast.rows.clear();
}
{
  const [a, b, c] = [-65.1, -65, -64.9].map((db) => app.meterPercent(db, 90));
  if (!(a > 0 && a < b && b < c) || app.meterPercent(undefined, 90) !== 0 || app.meterPercent(app.levelNow("out/none"), 90) !== 0 || app.meterPercent(-100, 90) !== 0) failures.push("no reading lights a meter, or -65 dB does not");
}

// A channel the server no longer has: its seconds of half an hour ago must not come round.
{
  app.keepPast(frame(2000001, { "out/0": [[-20], [-10]], "out/7": [[-20], [-10]] }));
  app.keepPast(frame(2000002, { "out/0": [Array(1800).fill(-30), Array(1800).fill(-20)] }));
  if (Array.from(app.pastOf(["out/7"], "rms", 1800)).some((v) => !Number.isNaN(v))) failures.push("a channel that is gone shows levels of half an hour ago");
  Object.assign(app.levelPast, { last: 0, first: 0 });
  app.levelPast.rows.clear();
}

const start = 1000003;
app.keepPast(frame(start, { "out/0": [[-20, -30, null], [-10, -12, -99]], "out/1": [[-20, -40, null], [-9, -20, -99]] }));
if (show(app.pastOf(["out/0"], "rms", 4)) !== "- -20.0 -30.0 -") failures.push(`one channel reads ${show(app.pastOf(["out/0"], "rms", 4))}`);
near("a pair is the mean power", app.pastOf(["out/0", "out/1"], "rms", 2)[0], -32.6);
near("a pair's peak is the higher", app.pastOf(["out/0", "out/1"], "peak", 3)[0], -9);
// Three seconds that the server did not have, for it was asleep.
app.keepPast(frame(start + 6, { "out/0": [[-25], [-15]], "out/1": [[-25], [-15]] }));
if (show(app.pastOf(["out/0"], "rms", 7)) !== "-20.0 -30.0 - - - - -25.0") failures.push(`after a break it reads ${show(app.pastOf(["out/0"], "rms", 7))}`);
if (show(app.pastOf(["out/9"], "rms", 2)) !== "- -") failures.push("a channel without a history has one");
// Asked for more than is kept: nothing may come round again from the start of the ring.
if (Array.from(app.pastOf(["out/0"], "rms", 1800, start - 500)).some((v) => !Number.isNaN(v))) failures.push("seconds before the first have a level");

const cols = app.pastColumns(Float32Array.of(-20, NaN, NaN, NaN, -30, -10), 3, "rms");
near("a column with one reading", cols[0], -20);
if (!Number.isNaN(cols[1])) failures.push("a column without a reading has a level");
near("a column is the mean power", cols[2], -12.97);
near("a column's peak", app.pastColumns(Float32Array.of(-30, -10), 1, "peak")[0], -10);
if (app.pastColumns(Float32Array.of(-30, -10), 7, "peak").some((v) => Number.isNaN(v))) failures.push("stretched, there are holes");

const f = app.pastFigures(["out/0"], 7);
near("average", f.average, -23.26);
near("highest", f.highest, -10);
near("dynamics", f.dynamics, 13.26);
near("quietest", f.quietest, -30);
if (app.pastFigures(["out/9"], 7).average !== null) failures.push("no reading has an average");

const b = app.pastBalance(["out/0", "out/1"], 7);
near("the furthest", b.most, 10);
if (!(b.average > 0.2 && b.average < 1)) failures.push(`the average difference ${b.average} is not weighted by power`);
if (!Number.isNaN(b.diff[2])) failures.push("a pause has a balance");

// The server was started anew.
app.keepPast(frame(start - 100, { "out/0": [[-50], [-40]] }));
if (show(app.pastOf(["out/0"], "rms", 3)) !== "- - -50.0") failures.push("the time before a restart was kept");

const ch = (bus, type, index, name) => ({ key: `${bus}/${index}`, bus, type, index, name });
app.state.channels = [ch("in", "input", 0, "Mic"), ch("out", "output", 0, "=Main,\"A\""), ch("out", "output", 1, "Sub")];
app.state.channelsByKey = new Map(app.state.channels.map((c) => [c.key, c]));
app.state.controls = [];
const keys = (o) => app.activityCells(o, 5, app.levelPast.last, 60).map((c) => c.key).join();
if (keys({}) !== "out/0") failures.push(`with a signal: ${keys({})}`);
if (keys({ bus: "all" }) !== "in/0,out/0,out/1") failures.push(`all: ${keys({ bus: "all" })}`);
if (keys({ bus: "in" }) !== "in/0") failures.push(`inputs: ${keys({ bus: "in" })}`);
const csv = app.activityCSV(app.activityCells({}, 5, app.levelPast.last, 60), 5, app.levelPast.last).trim().split("\r\n");
if (csv.length !== 2 || !csv[0].includes(`"'=Main,""A"" output peak"`) || !/Z,-40\.0,-50\.0$/.test(csv[1])) failures.push(`CSV: ${JSON.stringify(csv)}`);
for (const [n, h] of [[1, 60], [28, 380], [150, 200], [220, 90]]) {
  const cells = Array.from({ length: n }, (_, i) => ({ key: `${["in", "pb", "out"][Math.floor((i * 3) / n)]}/${i}`, keys: [] }));
  const shape = app.activityLayout(cells, 600, h);
  if (shape.bottom > h - 15.9) failures.push(`${n} channels in ${h} px run to ${shape.bottom}`);
}

const sp = (id, angle, mean) => ({ id, angle, db: mean, mean, present: true });
const equal = [["L", -30], ["R", 30], ["C", 0], ["SL", -110], ["SR", 110]].map(([id, a]) => sp(id, a, -20));
const figures = app.surroundFigures(equal, 60);
if (figures.some((x) => x?.[1] !== "equal")) failures.push(`equal speakers: ${JSON.stringify(figures)}`);
equal[3].mean = equal[4].mean = -26;
if (app.surroundFigures(equal, 60)[1][1] !== "Front +6.0 dB") failures.push(`quieter rear: ${app.surroundFigures(equal, 60)[1][1]}`);
if (app.surroundFigures([sp("L", -30, -20), sp("R", 30, -23)], 60)[1] !== null) failures.push("stereo has a rear");

// Output 4 is the sub of the page's 5.1 and the right rear speaker of a quad card.
if (app.resolveLevel({ id: "SR", key: "out/3", angle: 135, db: -20 }, 0, "digital").lfe) failures.push("a quad's fourth speaker is taken for a sub");

const canvas = {};
app.meterOpts.scopeFit = true;
if (app.scopeRim(canvas, -35, 60, 0) !== -30) failures.push("the rim does not fit the level");
app.scopeRim(canvas, -4, 60, 10);
if (app.scopeRim(canvas, -4, 60, 3000) !== 0) failures.push("the rim does not open for a loud passage");
if (app.scopeRim(canvas, -35, 60, 6000) !== 0) failures.push("the rim closes at once");
app.scopeRim(canvas, -35, 60, 8100);
if (app.scopeRim(canvas, -35, 60, 12000) !== -30) failures.push("the rim stays open");
app.meterOpts.scopeFit = false;
if (app.scopeRim(canvas, -35, 60, 13000) !== 0) failures.push("switched off, the rim is not 0 dBFS");

// Live bands: up at once, and down by the clock however many cards draw them.
{
  const cell = { key: "live/0", keys: ["live/0"] }, t = 5e6;
  app.liveBands(cell, [-60, -10], t);
  const up = app.liveBands(cell, [-10, -60], t + 100), again = app.liveBands(cell, [-10, -60], t + 100);
  if (up[0] < -11.5) fail(`a live band took its time to rise: ${up[0]}`);
  if (Math.abs(up[1] + 16) > 0.01 || again[1] !== up[1]) fail(`a live band fell to ${up[1]} and ${again[1]}, expected -16 both times`);
}
const at = sandbox.performance.now(), heard = (l, r) => app.noteBands({ bands: { x: l, y: r } }, at);
const early = app.newBandMean({ key: "x", keys: ["x"] });
heard([-20, -40]);
const mean = app.newBandMean({ key: "x", keys: ["x"] });
heard([-20, -40]);
heard([-90, -95]);
heard([-30, -40]);
near("the seconds in the average, without the pause", mean.total.n - mean.n, 0.1);
near("the average band", app.bandMean(mean)[0], -22.6);
near("a card that began earlier", app.bandMean(early)[0], -21.55);
app.state.status = { audio: { bands: [100, 1000] } };
app.state.audio = { bands: { l: [-20, -60], r: [-20, -30] } };
app.state.audioAt = Infinity; // just arrived
near("mono in one band of a pair", app.bandLevels({ keys: ["l", "r"] })?.[0], -20);
near("sound on one side only", app.bandLevels({ keys: ["l", "r"] })?.[1], -30);
near("two equal bands together", app.bandsLoudness([-20, -20]), -17);
if (app.heatRGB(0).join() === app.heatRGB(1).join() || app.heatRGB(NaN) === undefined && app.heatRGB(2) === undefined) failures.push("the colours do not tell levels apart");

// Every template holds only what exists, in places that do not overlap.
for (const t of app.DASH_TEMPLATES) {
  const items = t.items.map(app.normaliseItem);
  if (items.some((i) => !i)) failures.push(`${t.name} names an element that does not exist`);
  const before = JSON.stringify(items.map((i) => [i.x, i.y]));
  if (JSON.stringify(app.dashPack(items).map((i) => [i.x, i.y])) !== before) failures.push(`${t.name} does not lie as it is written`);
}
// An option without a field would leave an empty sheet, with no error.
for (const [type, spec] of Object.entries(app.DASH_ELEMENTS)) {
  for (const kind of spec.opts || []) if (kind !== "link" && app.dashOptField(kind, { t: type, o: {} }) === "") failures.push(`${type}: no field for ${kind}`);
}

// These draw something that moves. At the rate of the figures they look late.
for (const type of ["stereo", "spectrum"]) {
  const host = makeElement();
  host.querySelector = () => makeElement();
  if (!app.DASH_ELEMENTS[type].mount(host, {}).everyFrame) failures.push(`${type} is not drawn on every frame`);
}

// A long measurement keeps few numbers, and reads the same as one that keeps them all.
{
  const bins = new Map(), every = [];
  let seed = 7;
  const add = (db) => {
    const power = 10 ** ((db + 0.691) / 10), key = Math.floor(10 * Math.log10(power));
    const bin = bins.get(key) || { power: 0, n: 0, low: Infinity, high: 0, all: [], fine: null };
    bin.power += power; bin.n += 1; bin.low = Math.min(bin.low, power); bin.high = Math.max(bin.high, power);
    app.addToBin(bin, power);
    bins.set(key, bin);
    every.push(power);
  };
  for (let i = 0; i < 60000; i++) { seed = (seed * 16807) % 2147483647; add(-45 + 30 * (seed / 2147483647)); }
  const over = (gate) => { const some = every.filter((p) => p > gate); return some.reduce((a, b) => a + b, 0) / some.length; };
  const exact = 10 * Math.log10(over(over(0) / 10)) , got = app.integratedLoudness(bins);
  const offset = got - exact; // the display's own constant, the same for every list
  if (!(Math.abs(offset) < 0.002 || Math.abs(Math.abs(offset) - 0.691) < 0.002)) failures.push(`an hour and a half reads ${got}, one by one it is ${exact}`);
  let kept = 0;
  for (const b of bins.values()) kept += b.all.length + (b.fine?.size || 0);
  if (kept > 40000) failures.push(`${kept} numbers are kept of ${every.length}`);
}

// Before the effects, the level and its RMS both come from there, and nothing else changes.
{
  const { state, meterOpts } = app, was = { meters: state.meters, rms: state.rms, status: state.status };
  let now = 900000;
  const clock = sandbox.performance.now;
  sandbox.performance.now = () => now;
  state.meters = { "out/3": -62, "madi/65/4/ad/0": -12 };
  state.rms = { "out/3": [-70, -62] };
  state.rmsAt = now;
  state.status = { totalmix: { rms_feed: { port: 7009, live: true, levels: true } } };
  const both = () => [app.meterLevel("out/3", "digital"), app.rmsReading(["out/3"], now, "digital")?.avg].map((v) => Math.round(v)).join();
  const pre = () => app.levelsAt("pre", both);
  if (pre() !== "-62,-70") failures.push(`without a feed from before the effects it reads ${pre()}`);
  state.pre = { "out/3": [-64, -56], "out/9": [-20, -10] };
  state.preAt = now;
  app.notePreArrivals(state.pre, now);
  if (pre() !== "-56,-64") failures.push(`before the effects it reads ${pre()}`);
  if (both() !== "-62,-70") failures.push(`after them it reads ${both()}`);
  if (app.levelsAt("pre", () => app.meterLevel("madi/65/4/ad/0", "digital")) !== -12) failures.push("a converter lost its level");
  if (app.levelsAt("pre", () => app.meterLevel("out/9", "digital")) !== undefined) failures.push("a channel that was never heard has a level");
  try { app.levelsAt("pre", () => { throw new Error("x"); }); } catch { /* a painter that fails */ }
  if (both() !== "-62,-70") failures.push("a painter that fails leaves every meter before the effects");
  now += 5000;
  state.rmsAt = now;
  if (pre() !== "-62,-70") failures.push(`a feed that stopped still reads ${pre()}`);
  // Peaks that are held for long do not move. The RMS does.
  state.preAt = now;
  state.status = { totalmix: { rms_feed: { port: 7009, live: true, levels: false } } };
  if (pre() !== "-62,-70") failures.push(`with held peaks a meter that needs them reads ${pre()}`);
  const average = app.levelsAt("pre", both, false);
  if (average !== "-62,-64") failures.push(`with held peaks the RMS alone reads ${average}`);
  if (app.preTrouble(false)) failures.push("the RMS alone needs no short hold");
  if (!/0\.1 s/.test(app.preTrouble())) failures.push("nothing says what Pre FX needs");
  state.status.totalmix.rms_feed.levels = true;
  if (app.preTrouble()) failures.push("it complains without a reason");
  sandbox.performance.now = clock;
  Object.assign(state, was, { pre: {} });
}

// The fine spectrogram: each range at the moment its window is centred on, a column is the
// mean power of its slices, and what is ahead of the newest one is cleared.
{
  const drawn = [], cleared = [];
  const pen = { createImageData: (w, h) => ({ data: new Uint8ClampedArray(4 * w * h) }), putImageData: (image, x, y) => drawn.push({ x, y, h: image.data.length / 4, image }), clearRect: (x) => cleared.push(x) };
  const s = { at: 100000, keys: ["pb/0", "pb/1"], seconds: 60, pen, zones: [], cleared: null, colours: Array.from({ length: 256 }, (_, v) => [v, 0, 0]) };
  const side = (v) => ({ v: Buffer.from(new Uint8Array(480).fill(v)).toString("base64"), ends: [100, 480], late: [0.7, 0.05] });
  app.fineCards.clear();
  app.fineCards.set({ isConnected: true }, s);
  app.noteFine({ fine: { "pb/0": side(100), "pb/1": side(140) } }, 100000);
  const [bass, treble] = drawn;
  if (drawn.length !== 2 || bass.x !== app.fineAt(s, 99300) % 600 || treble.x !== app.fineAt(s, 99950) % 600) failures.push(`the ranges are drawn at ${drawn.map((d) => d.x)}`);
  if (bass.y !== 380 || bass.h !== 100 || treble.y !== 0 || treble.h !== 380) failures.push("the ranges are not on top of each other");
  if (bass.image.data[0] !== 140) failures.push("a pair does not show its louder side");
  app.noteFine({ fine: { "pb/0": side(0), "pb/1": side(0) } }, 100020);
  s.at = 90000;
  app.noteFine({ fine: { "pb/0": side(9), "pb/1": side(9) } }, 100040);
  if (app.fineCards.size !== 1) failures.push("a pause in drawing wipes the spectrogram");
  s.at = 100020;
  if (app.currentTheme() !== (app.invalidateTheme(), app.currentTheme())) failures.push("a new window size wipes the spectrogram");
  // Half the time at 140 and half the time silent is 3 dB, six steps, less.
  if (drawn.at(-1).x === treble.x && drawn.at(-1).image.data[0] !== 134) failures.push(`a column is no mean of the power: ${drawn.at(-1).image.data[0]}`);
  app.noteFine({ fine: { "pb/0": side(9) } }, 100050);
  if (drawn.length !== 4) failures.push("half a pair is drawn as if it were the pair");
  app.fineClear(s, 1000);
  if (cleared.length !== 600) failures.push(`${cleared.length} columns are cleared at first`);
  app.fineClear(s, 1002);
  if (cleared.length !== 602) failures.push("the newest columns keep what was there one width ago");
  app.fineCards.clear();
}

// What one place in the channel left behind is nothing to the other, and a card with
// history in it is always after the effects.
{
  const { state } = app, clock = sandbox.performance.now, was = { pre: state.pre, preAt: state.preAt, status: state.status, peakHold: state.peakHold };
  let now = 900000;
  sandbox.performance.now = () => now;
  state.peakHold = true;
  state.preAt = now;
  state.pre = { "out/0": [-50, -45] };
  state.status = { totalmix: { rms_feed: { port: 7009, live: true, levels: true } } };
  app.peakFor("t:hold", -5, now);
  now += 20;
  state.preAt = now;
  const pre = app.levelsAt("pre", () => app.peakFor("t:hold", -45, now));
  near("a mark before the effects begins from its own level", pre, -45, 0.5);
  if (!(app.peakFor("t:hold", -45, now) > -10)) failures.push("the mark after the effects was lost");
  if (app.levelsAt("pre", () => app.overLately("t:over", 0, now)) !== true) failures.push("full scale before the effects lights no lamp");
  if (app.overLately("t:over", -20, now)) failures.push("the lamp after the effects was lit by the level before them");
  const place = () => (app.meterLevel("out/none", "digital"), app.levelsAt("pre", () => app.afterEffects(() => app.overLately("t:over", -20, now))));
  if (place()) failures.push("a card with history shows the place before the effects");
  // The lamp goes by the level and not by the hold, and goes out by itself.
  state.peakHold = false;
  if (!app.overLately("t:lamp", 0, now) || !app.overLately("t:lamp", -30, now + 1000)) failures.push("the lamp needs peak hold");
  if (app.overLately("t:lamp", -30, now + 1700)) failures.push("the lamp stays on");
  app.overLately("t:lamp", 0, now);
  app.forgetPeaks();
  if (app.overLately("t:lamp", -30, now + 10)) failures.push("Reset leaves the lamp on");
  sandbox.performance.now = clock;
  Object.assign(state, was);
}

// The Spectrum analyser: a tone is named where it is and as loud as it is, at any width.
{
  const power = new Float64Array(480), put = (hz, db) => {
    const at = app.hzStep(hz), i = Math.floor(at - 0.5), part = at - 0.5 - i;   // between two steps
    power[i] += 10 ** (db / 10) * (1 - part);
    power[i + 1] += 10 ** (db / 10) * part;
  };
  put(440, -20);
  put(880, -60);
  put(1320, -80);
  for (const wide of [4, 8, 16]) near(`a tone at ${wide} steps`, app.fineDB(Math.max(...app.widen(power, wide))), -20, 0.02);
  near("noise over twice the width", app.fineDB(app.widen(new Float64Array(480).fill(1e-6), 8)[200]) - app.fineDB(app.widen(new Float64Array(480).fill(1e-6), 4)[200]), 3.01, 0.01);
  const [a, b] = app.finePeaks(power, 5, -90);
  near("the strongest tone", a.hz, 440, 0.5);
  near("its level", a.db, -20, 0.02);
  near("the second", b.hz, 880, 1);
  if (app.noteText(440) !== "A4" || app.noteText(27.5) !== "A0" || app.noteText(61.7) !== "B1") failures.push(`notes: ${app.noteText(440)} ${app.noteText(27.5)} ${app.noteText(61.7)}`);
  near("overtones", 100 * app.toneQuality(power).overtones, 1.005, 0.01);
  if (app.finePeaks(new Float64Array(480).fill(1e-6), 5, -90).length) failures.push("an even noise has tones with names");
  put(700, -18);
  if (app.toneQuality(power) !== null) failures.push("two tones are taken for a test tone");

  // Each slice counts, frozen stays as it is, and half a pair is no pair.
  const canvas = { isConnected: true }, c = { at: 2000, keys: ["pb/0", "pb/1"], tau: 0.5, wide: 1, power: [], shown: [], cursors: [], holding: true };
  const side = (v) => ({ v: Buffer.from(new Uint8Array(480).fill(v)).toString("base64") });
  app.curveCards.clear();
  app.curveCards.set(canvas, c);
  app.noteCurves({ fine: { "pb/0": side(200), "pb/1": side(100) } }, 2000);
  near("left at once", app.fineDB(c.shown[0][5]), -27, 0.01);
  app.noteCurves({ fine: { "pb/0": side(0), "pb/1": side(100) } }, 2500);
  near("left after one time constant", app.fineDB(c.shown[0][5]), -27 - 4.34, 0.02);
  near("the highest is kept", app.fineDB(c.top[0][5]), -27, 0.01);
  app.noteCurves({ fine: { "pb/0": side(200) } }, 2550);
  c.frozen = true;
  app.noteCurves({ fine: { "pb/0": side(200), "pb/1": side(200) } }, 2600);
  near("frozen", app.fineDB(c.shown[1][5]), -77, 0.02);
  c.cursors = [48, 96];
  if (!/^40\.0 Hz .* 80\.0 Hz .*1\.00 octaves$/.test(app.curveSays(c))) failures.push(`two cursors read: ${app.curveSays(c)}`);
  app.curveCards.clear();

  // A click sets a cursor, a third one begins anew, and a drag looks closer.
  const on = {}, sheet = Object.assign(makeElement(), { addEventListener: (what, run) => { on[what] = run; } });
  Object.assign(c, { view: [0, 480], cursors: [], drag: null });
  app.wireCurve(sheet, c);
  const go = (from, to = from) => { on.pointerdown({ button: 0, offsetX: from }); on.pointermove({ offsetX: to, offsetY: 5 }); on.pointerup({}); };
  go(100); go(200);
  if (c.cursors.length !== 2 || !(c.cursors[0] < c.cursors[1])) failures.push(`cursors ${c.cursors}`);
  go(150);
  if (c.cursors.length !== 1) failures.push("a third click does not begin anew");
  go(220, 120);
  if (!(c.view[0] > 0 && c.view[1] < 480 && c.view[0] < c.view[1])) failures.push(`zoomed to ${c.view}`);
  on.dblclick();
  if (c.view[0] !== 0 || c.cursors.length) failures.push("a double click does not show all of it");
}

// Figures in spare height: a table where it fits, else a line, and a line always when asked for.
{
  const { extraForm, extraColumns, phaseFigures } = app;
  const got = [[200, 4, 2, false], [60, 4, 2, false], [20, 4, 2, false], [20, 4, 2, true], [200, 0, 0, true]].map((a) => extraForm(...a)).join();
  if (got !== "table,line,,line,") failures.push(`extra figures take the forms ${got}`);
  const cols = extraColumns(["Name", "Volume", "RMS"], [["A", "", "-3"], ["B", "", "--"]]);
  if (cols.head.join() !== "Name,RMS" || cols.rows[1].join() !== "B,--") failures.push(`columns ${JSON.stringify(cols)}`);
  const mono = (mix) => phaseFigures({ mix, past: [] }, 1000)[3][1];
  if (mono({ ll: 0.1, rr: 0.1, lr: 0.1 }) !== "0.0 dB") failures.push(`the same on both sides loses ${mono({ ll: 0.1, rr: 0.1, lr: 0.1 })} in mono`);
  if (mono({ ll: 0.1, rr: 0.1, lr: 0 }) !== "3.0 dB") failures.push("unrelated sides do not lose 3 dB in mono");
  if (mono({ ll: 0.1, rr: 0.1, lr: -0.1 }) !== "over 40 dB") failures.push("a reversed side does not vanish in mono");
}
// The ADI-2's lying meters: RME's own scale, and the unit's choice of Pre, Post or both.
{
  const { adi2Along, adi2Path, state } = app;
  for (const [db, at] of [[-0.3, 0.96], [-3, 0.853], [-6.5, 0.714], [-20.3, 0.457], [-29, 0.367]]) near(`the display at ${db} dB`, adi2Along(db), at, 0.015);
  for (let db = -80; db < 6; db += 0.5) if (adi2Along(db + 0.5) < adi2Along(db)) failures.push(`the display's scale goes back at ${db}`);
  if (adi2Along(-90) !== 0 || adi2Along(20) !== 1) failures.push("the display's scale has no ends");
  const had = state.adiModel, set = (values) => Object.entries(values).forEach(([at, v]) => state.pending.set(at, v));
  const at = (address, index, name, options) => ({ address, index, name, options });
  state.adiModel = { params: { 3: [at(3, 2, "Ref Level", ["+4 dBu", "+13 dBu"]), at(3, 12, "Volume"), at(3, 15, "Mute"), at(3, 16, "Dim")],
    4: [at(4, 2, "EQ Enable")], 12: [at(12, 34, "Hor. Meter", ["Post-FX", "Pre-FX", "Dual", "Post-FX dBu"])] } };
  set({ "3.2": 1, "3.12": -12, "3.15": 0, "3.16": 0, "4.2": 0, "12.34": 2 });
  const dual = adi2Path(3);
  if (!dual.dual || dual.pre || dual.gain !== -12 || dual.dbu !== 0 || dual.effects.length) failures.push(`Dual gives ${JSON.stringify(dual)}`);
  // In Dual the bar with its held peak is what comes in, the thin lines with theirs what goes out.
  const rects = [], ctx = new Proxy({}, { get: (o, k) => o[k] ?? (k === "fillRect" ? (x, y, w, h) => rects.push({ x, y, w, h }) : k === "measureText" ? () => ({ width: 5 }) : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
  const meters = state.meters;
  state.meters = { "out/99": -20 };
  for (const now of [5000, 5050]) { rects.length = 0; app.drawADI2Meters(ctx, 1000, 1000, now, ["out/99"], "#fff", dual); }
  state.meters = meters;
  const ends = (test) => [...new Set(rects.filter((r) => r.w < 700 && test(r.h)).map((r) => ((r.x + r.w - 75) / 755).toFixed(2)))].join();
  if (ends((h) => h > 20) !== adi2Along(-20).toFixed(2)) failures.push(`Dual: the bar and its held peak end at ${ends((h) => h > 20)}, want ${adi2Along(-20).toFixed(2)}`);
  if (ends((h) => h < 20) !== adi2Along(-32).toFixed(2)) failures.push(`Dual: the thin lines and their held peaks end at ${ends((h) => h < 20)}, want ${adi2Along(-32).toFixed(2)}`);
  if (rects.filter((r) => r.w < 20).length !== 3) failures.push("Dual: not one held peak on the bar and one on each thin line");
  set({ "12.34": 1 });
  if (!adi2Path(3).pre) failures.push("Pre-FX is not followed");
  set({ "12.34": 3, "3.16": 1, "4.2": 1 });
  const dbu = adi2Path(3);
  if (dbu.dbu !== 13 || dbu.gain !== -32 || dbu.effects.join() !== "EQ") failures.push(`Post-FX dBu with Dim and EQ gives ${JSON.stringify(dbu)}`);
  set({ "3.15": 1 });
  if (adi2Path(3).gain !== -Infinity) failures.push("a muted output still has a Post level");
  for (const key of ["3.2", "3.12", "3.15", "3.16", "4.2", "12.34"]) state.pending.delete(key);
  state.adiModel = had;
}

if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
console.log("analysis check passed");
process.exit(0);
