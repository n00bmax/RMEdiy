/* Do imported EQ filters land on bands that can hold them, and is everything
 * that does not fit said out loud?
 *
 *   node tools/eq-import-check.mjs
 */
import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const fail = (msg) => sandboxFailures.push(msg);
const same = (got, want, what) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fail(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
};
const { app, sandbox, $ } = makeSandbox(["roomPrepare", "state", "parseEQFilters", "fitEQFilters", "eqImportWrites", "eqNumber",
  "roomEQTarget", "adiEQTarget", "handleFrame",
  "roomCorrPlan", "curveMiss", "roomEQNow",
  "roomPlayback", "isMeasureMic", "roomSpeakers", "chooseRoomSpeaker", "switchView", "roomCorrNow"]);

// --- reading -----------------------------------------------------------------
const rew = app.parseEQFilters(`Filter Settings file

Room EQ V5.31
Equaliser: Generic
Filter  1: ON  PK       Fc    63,0 Hz   Gain  -5,0 dB  Q  4,00
Filter  2: ON  LS       Fc   105.0 Hz   Gain   3.0 dB
Filter  3: ON  PK       Fc   1,050 Hz   Gain  -2.5 dB  Q  1.41
Filter  4: OFF PK       Fc   200 Hz     Gain  -9.0 dB  Q  1.00
Filter  5: ON  None
Filter  6: ON  NO       Fc   50.0 Hz
Filter  7: ON  PK       Fc   2.5 kHz    Gain  1.0 dB  BW Oct 1.0`);
same(rew.filters.map((f) => [f.shape, f.freq, f.gain, +f.q.toFixed(2)]), [
  ["peaking", 63, -5, 4], ["lowshelf", 105, 3, 0.7], ["peaking", 1050, -2.5, 1.41], ["peaking", 2500, 1, 1.41],
], "REW text");
same(rew.skipped.length, 1, "a notch filter is reported as unsupported");
const apo = app.parseEQFilters("Preamp: -6.2 dB\nFilter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70\nFilter 2: ON HSC Fc 10000 Hz Gain -4 dB Q 0.70");
same([apo.preamp, apo.filters.map((f) => f.shape)], [-6.2, ["lowshelf", "highshelf"]], "Equalizer APO text");
same([app.eqNumber("1.234,5"), app.eqNumber("1,234.5"), app.eqNumber("-5,25")], [1234.5, 1234.5, -5.25], "number formats");

// The mixer is not on screen here, so its meters have no size to measure.
for (const id of ["strips-input", "strips-playback", "strips-output"]) $(id).clientWidth = 0;

// --- a Room EQ: nine bands, types on 1, 8 and 9 -------------------------------
const controls = [{ address: "/output/6/roomeq/enable", value: 0 }, { address: "/output/6/gain", value: 0 }];
for (let n = 1; n <= 9; n += 1) {
  for (const [role, value] of [["freq", 100 * n], ["gain", 1], ["q", 1]]) {
    controls.push({ address: `/output/6/roomeq/band${n}${role}`, value });
  }
  if ([1, 8, 9].includes(n)) controls.push({ address: `/output/6/roomeq/band${n}type`, value: 2 });
}
app.state.channels = [{ key: "out/6", type: "output", index: 6, name: "Main" }];
app.handleFrame({ type: "controls", data: controls });
const room = app.roomEQTarget("/output/6");
same(room.bands.length, 9, "Room EQ bands");

// --- room correction: what REW answers, on the bands of that output -------------
const corr = app.roomCorrPlan(room, "/output/6/roomeq/enable", [
  { type: "PK", frequency: 42, gaindB: -6, q: 6.800000000000001 },
  { type: "PK", frequency: 121, gaindB: -4.5, q: 5.6 },
  { type: "Notch", frequency: 50 },
]);
same(corr.plan.values.filter((v) => v.filter).map((v) => [v.band.label, v.freq, v.gain, v.q]),
  [["B2", 42, -6, 6.8], ["B3", 121, -4.5, 5.6]], "REW filters on bands");
same(corr.notes.length, 1, "a filter TotalMix lacks is reported");
same(corr.writes.at(-1), { at: "/output/6/roomeq/enable", value: 1 }, "Room EQ is switched on last");
same(corr.writes.filter((w) => w.at.endsWith("gain") && w.value === 0).length, 7, "unused bands are made flat");
const kept = new Set(app.roomEQNow(room, "/output/6/roomeq/enable").map((w) => w.at));
same(corr.writes.filter((w) => !kept.has(w.at)), [], "undo covers every address a correction writes");
const flat = (db) => ({ start: 15, ppo: 48, db: Array(480).fill(db) });
same([app.curveMiss(flat(78), flat(75), 30, 300), app.curveMiss(flat(78), flat(75), 1, 10)], [{ average: 3, peak: 3 }, null], "distance from the target");

// --- getting ready to measure: which playback pair REW gets ----------------------
app.state.channels.push({ key: "out/10", type: "output", index: 10, name: "Phones 2" },
  { key: "pb/8", type: "playback", index: 8, name: "PH 9/10" }, { key: "pb/10", type: "playback", index: 10, name: "PH 11/12" });
app.handleFrame({ type: "controls", data: [...controls, { address: "/output/6/roomeq/enable", value: 1 },
  { address: "/mix/pb/10/10/fader", value: 0 }, { address: "/mix/pb/10/6/fader", value: -300 },
  { address: "/mix/pb/10/6/balpan", value: 0 }, { address: "/playback/10/mute", value: 1 }].filter((c, i, all) => all.findLastIndex((x) => x.address === c.address) === i) });
const devices = ["Default Device", "Speakers (RME UFX+ USB 3.0)", "Analog (9+10) (RME UFX+ USB 3.0)",
  "EXCL: Analog (11+12) (RME UFX+ USB 3.0)", "Analog (11+12) (RME UFX+ USB 3.0)", "Analog (1+2) (RME ADI-2 Pro)"];
app.state.meters = {};
same(app.roomPlayback(devices, [8, 10]).index, 10, "the last pair is used");
same(app.roomPlayback(devices, [8]).index, 8, "a pair with sound on it is not free");
same(app.roomPlayback(devices, []), null, "without a pair known to be quiet the user routes REW");
same(app.roomPlayback(["Analog (1+2) (RME ADI-2 Pro)"], [0]), null, "an ADI-2 is not a TotalMix pair");
app.state.meters = {};
same(["UMIK-1 Gain: 18dB (Umik-1)", "EXCL: Umik-1", "Analog (9+10) (RME)"].map(app.isMeasureMic), [true, false, false], "microphone names");

const plan = app.fitEQFilters(apo.filters, room.bands);
same(plan.values.map((v) => v.filter?.shape || "-").join(" "), "lowshelf - - - - - - - highshelf", "shelves on the outer bands");
const writes = app.eqImportWrites(room, plan, apo.preamp);
const at = (a) => writes.find((w) => w.at === a)?.value;
same([at("/output/6/roomeq/band1type"), at("/output/6/roomeq/band1freq"), at("/output/6/roomeq/band1gain"),
  at("/output/6/roomeq/band9type"), at("/output/6/roomeq/band9gain"), at("/output/6/gain")],
[1, 105, 5.5, 1, -4, -6.2], "Room EQ writes");
// Band 8 was a cut and band 5 had gain; neither may survive under the new curve.
same([at("/output/6/roomeq/band8type"), at("/output/6/roomeq/band8gain"), at("/output/6/roomeq/band5gain")],
  [0, 0, 0], "unused bands are made flat");

// --- an ADI-2: five bands, 4 and 5 from 200 Hz ---------------------------------
const params = [];
const add = (n, role, min, max, step, scale) => params.push(
  { band: n, role, address: 4, index: 3 + params.length, name: `Band ${n} ${role}`, min, max, step, scale });
for (let n = 1; n <= 5; n += 1) {
  if (n === 1 || n === 5) add(n, "type", 0, n === 1 ? 3 : 2, 1, 1);
  add(n, "gain", -12, 12, 0.5, 2);
  add(n, "freq", n > 3 ? 200 : 20, 20000, 1, 1);
  add(n, "q", 0.5, n > 3 ? 5 : 9.9, 0.1, 10);
}
app.state.adiModel = { sections: [{ address: 4, name: "Line Out EQ L", kind: "eq" }], params: { 4: params } };
const adi = app.adiEQTarget(4);
const f = (shape, freq, gain, q = 1) => ({ shape, freq, gain, q });
const lows = app.fitEQFilters([f("peaking", 40, -3), f("peaking", 60, -4), f("peaking", 90, -5), f("peaking", 1000, 2)], adi.bands);
for (const v of lows.values) {
  if (v.filter && v.freq < v.band.freq[0]) fail(`${v.band.label} was given ${v.freq} Hz, below its range`);
}
same(lows.left.length, 0, "three low peaks and one high all fit an ADI-2");
const many = app.fitEQFilters([1, 2, 3, 4, 5, 6, 7].map((g) => f("peaking", 300 * g, g)), adi.bands);
same(many.left.map((x) => x.f.gain).sort(), [1, 2], "the smallest gains are the ones left out");
const loud = app.fitEQFilters([f("peaking", 500, 15, 12)], adi.bands);
same([loud.limited.length, loud.values.find((v) => v.filter).gain], [2, 12], "out of range values are limited and listed");
const cut = app.fitEQFilters([f("highshelf", 8000, 3), f("highshelf", 12000, 2)], adi.bands);
same([cut.left.length, cut.values[4].type], [1, 1], "a second high shelf has nowhere to go and says so");

// --- the Room correction page -------------------------------------------------
app.state.channels = [{ key: "out/6", type: "output", index: 6, name: "Main" }, { key: "out/7", type: "output", index: 7, name: "Output 8" }];
app.handleFrame({ type: "controls", data: [...controls, { address: "/output/6/stereo", value: 1 }, { address: "/output/7/roomeq/enable", value: 0 }] });
same(app.roomSpeakers().map((s) => [s.name, s.prefix, s.enable]), [
  ["Main L", "/output/6", "/output/6/roomeq/enable"], ["Main R", "/output/7", "/output/6/roomeq/enable"]], "a pair is two speakers with one switch");
app.switchView("room");
app.chooseRoomSpeaker("/output/7");
same(app.roomCorrNow().prefix, "/output/7", "the speaker chosen");
const roomChannels = app.state.channels, roomControls = app.state.controls;
app.roomCorrNow().rew = { available: true, prepared: true, measurements: [] };
app.switchView("mixer");
await new Promise((r) => setImmediate(r));
same(app.roomCorrNow().rew.prepared, true, "leaving the page touches nothing of another page");
app.state.channels = roomChannels;
app.state.controls = roomControls;
app.switchView("room");
Object.assign(app.roomCorrNow(), { prepared: true, session: "mine" });
app.switchView("mixer");
await new Promise((r) => setImmediate(r));
same(app.roomCorrNow().prepared, false, "leaving the page puts the routing back");

// A refused Prepare leaves the page's earlier routing as it is, and still its own.
{
  const was = sandbox.fetch;
  const answer = (status, body) => ({ ok: status < 400, status, statusText: "", text: async () => JSON.stringify(body) });
  const rc = app.roomCorrNow();
  for (const [status, keeps] of [[409, true], [502, false]]) {
    Object.assign(rc, { session: "mine", prepared: true, rew: { available: true, prepared: true, measurements: [] } });
    let sent = null;
    sandbox.fetch = async (path, o) => {
      if (o?.method === "POST") { sent = JSON.parse(o.body); return answer(status, { error: "no" }); }
      return answer(200, { outputs: [], inputs: [], quiet_playbacks: [], level: -12, level_unit: "dBFS", calibrations: [] });
    };
    let failed = "";
    await app.roomPrepare(rc).catch((err) => { failed = err.message; });
    same([failed, sent?.replaces], ["no", "mine"], `Prepare answered with ${status}`);
    same(rc.session === "mine", keeps, `after ${status} the page still has its session`);
  }
  sandbox.fetch = was;
}

if (sandboxFailures.length) {
  sandboxFailures.forEach((x) => console.error("  FAIL " + x));
  process.exit(1);
}
console.log("eq import check passed: REW and APO text, locale numbers, band limits, flat leftovers, nothing dropped silently");
