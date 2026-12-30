/* The cards that show a stretch of time: what the server kept arrives in the right
 * second, a gap stays a gap, and the figures are worked out from power. */
import { makeElement, makeSandbox } from "./lib/sandbox.mjs";

const failures = [];
const near = (what, got, want, by = 0.06) => { if (!(Math.abs(got - want) <= by)) failures.push(`${what}: ${got}, want ${want}`); };
const { app, sandbox } = makeSandbox(["state", "askForPast", "meterPercent", "levelNow", "levelPast", "keepPast", "pastOf", "pastColumns", "pastFigures", "pastBalance", "activityCells", "activityCSV", "activityLayout",
  "surroundFigures", "scopeRim", "resolveLevel", "meterOpts", "newBandMean", "noteBandMean", "bandMean", "bandsLoudness", "heatRGB", "DASH_ELEMENTS", "DASH_TEMPLATES", "normaliseItem", "dashPack", "dashOverlaps", "dashOptField"]);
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

const mean = app.newBandMean("x", 2);
app.state.audioAt = 1; app.noteBandMean(mean, [-20, -40]); app.noteBandMean(mean, [-20, -40]);
app.state.audioAt = 2; app.noteBandMean(mean, [-90, -95]);
app.state.audioAt = 3; app.noteBandMean(mean, [-30, -40]);
near("the seconds in the average, without the repeat and the pause", mean.n, 0.1);
near("the average band", app.bandMean(mean)[0], -22.6);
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

if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
console.log("analysis check passed");
process.exit(0);
