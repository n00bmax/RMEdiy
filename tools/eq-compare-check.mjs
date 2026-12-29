/* Does A/B on the ADI-2's EQ write only what differs, and come back exactly?
 *
 *   node tools/eq-compare-check.mjs
 */
import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const same = (got, want, what) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    sandboxFailures.push(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
};
const { app } = makeSandbox(["state", "eqCurveNow", "eqCurveChanges", "eqSlots", "eqBefore", "toggleEQBypass", "eqBypassed", "chooseEQSlot", "loadEQCurve", "undoEQLoad"]);
const p = (address, index, name, min, max, scale, band) => (
  { address, index, name, min, max, step: 1, scale, kind: "number", ...(band ? { band, role: name.split(" ").pop().toLowerCase() } : {}) });
const eq = (address) => [p(address, 2, "EQ Enable", 0, 1, 1), p(address, 4, "Band 1 Gain", -12, 12, 2, 1),
  p(address, 5, "Band 1 Freq", 20, 20000, 1, 1), p(address, 28, "EQ Preset Select", 0, 22, 1)];
app.state.adiModel = { device: "ADI-2 Pro", sections: [], params: { 4: eq(4), 7: eq(7) } };
app.state.adiStatus = { 4: { 2: 1, 4: -6, 5: 100, 28: 3 }, 7: { 2: 0, 4: 0, 5: 100, 28: 0 } };
const a = app.eqCurveNow(4);
same(a, { 2: 1, 4: -3, 5: 100 }, "a curve holds the bands and switches, not the preset");
same(app.eqCurveChanges(4, a), [], "the curve that is playing needs no write");
const writes = (address, curve) => app.eqCurveChanges(address, curve).map((c) => [c.meta.address, c.meta.index, c.value]);
same(writes(7, a), [[7, 2, 1], [7, 4, -3]], "another output gets only the differences, at its own address");
app.state.adiStatus[4] = { 2: 1, 4: 8, 5: 250, 28: 3 };
same(writes(4, a), [[4, 4, -3], [4, 5, 100]], "going back restores every changed band");
same(writes(4, { 4: 60, 5: null, 99: 1 }), [], "values out of range, missing or unknown are not written");
app.state.adiStatus[4] = { 4: 8 };
same(writes(4, a), [[4, 4, -3]], "a setting the unit does not report is not written");

// The switch is on the left address only and works on both sides.
app.state.adiModel = { device: "ADI-2 Pro", sections: [{ address: 3, eq_left: 4, eq_right: 5 }],
  params: { 4: eq(4), 5: eq(5).filter((m) => m.index === 4 || m.index === 5) } };
app.state.adiStatus = { 4: { 2: 1, 4: 0, 5: 100, 28: 3 }, 5: { 2: 0, 4: 2, 5: 200 } };
same(app.eqCurveNow(5), { 2: 1, 4: 1, 5: 200 }, "the right side shows its own bands and the shared switch");
same(writes(5, { 2: 0, 4: 3 }), [[5, 4, 3], [4, 2, 0]], "the shared switch is written where the unit keeps it");

// The line behind the curve is the other of A and B, and only while it differs.
same(app.eqBefore(4), null, "nothing to compare with yet");
Object.assign(app.eqSlots(4), { A: app.eqCurveNow(4), B: { 2: 1, 4: 6, 5: 100 } });
same([app.eqBefore(4).name, app.eqBefore(4).bands.map((b) => b.gain)], ["Compared with B", [6]], "B is drawn behind A");
app.eqSlots(4).B = { 2: 0, 4: 6, 5: 100 };
same(app.eqBefore(4).bands, [], "an EQ that was off is a flat line");
app.state.adiStatus[4][2] = 0;
same(app.eqBefore(4).bands.length, 1, "with both off their shapes are compared");
app.state.adiStatus[4][2] = 1;
app.eqSlots(4).B = app.eqCurveNow(4);
same(app.eqBefore(4), null, "the same curve is not drawn twice");

// Bypass switches off what was on, and only that comes back.
const shared = (enable) => { app.state.adiStatus = { 4: { 2: enable, 4: 0, 5: 100, 28: 3 }, 5: { 4: 2, 5: 200 } }; };
app.state.canWrite = true;
shared(1);
const off = app.toggleEQBypass(5);
shared(0);
await off;
same([app.eqBypassed(4), app.eqBypassed(5)], [{ 2: 1 }, { 2: 1 }], "both sides know they are bypassed");
const on = app.toggleEQBypass(4);
shared(1);
await on;
same(app.eqBypassed(5), null, "restored from the other side");

// Without a confirmation nothing is taken as done, and what was there is kept.
const model = { device: "ADI-2 Pro", sections: [], params: { 7: eq(7) } };
// Held in place: the page asks its stubbed server for a model while this waits.
Object.defineProperty(app.state, "adiModel", { get: () => model, set() {} });
const play = (gain) => { app.state.adiStatus = { 7: { 2: 1, 4: gain * 2, 5: 100, 28: 0 } }; };
const gains = (s) => [s.on, s.pending, s.A?.[4], s.B?.[4]];
const slots = app.eqSlots(7);
play(1);
await app.chooseEQSlot(7, "B");
play(5);
await app.chooseEQSlot(7, "A");
same(gains(slots), ["B", "A", 1, 5], "an unconfirmed switch does not select A");
play(3); // half way between the two
await app.chooseEQSlot(7, "A");
same(gains(slots), ["B", "A", 1, 5], "trying again keeps both curves");
play(1); // the unit answers late
await app.chooseEQSlot(7, "A");
same(gains(slots), ["A", null, 1, 5], "a late confirmation selects A");
await app.loadEQCurve(7, { 4: 6 }, "x");
play(4);
await app.loadEQCurve(7, { 4: 6 }, "x");
same(slots.undo?.[4], 1, "a second try keeps the curve from before the first");
await app.undoEQLoad(7);
same(slots.undo?.[4], 1, "Undo stays until it is confirmed");
play(1);
await app.undoEQLoad(7);
same(slots.undo, null, "Undo is over once confirmed");

if (sandboxFailures.length) {
  sandboxFailures.forEach((x) => console.error("  FAIL " + x));
  process.exit(1);
}
console.log("eq compare check passed: differences only, exact return, presets and bad values left alone");
