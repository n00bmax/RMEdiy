/* Does an ADI-2 backup go back as it was, and refuse what it should not write?
 *
 *   node tools/adi-backup-check.mjs
 */
import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const same = (got, want, what) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    sandboxFailures.push(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
};
const { app } = makeSandbox(["state", "adiBackupData", "adiRestorePlan"]);
const p = (address, index, name, min, max, scale = 1, extra = {}) => (
  { address, index, name, min, max, step: 1, scale, kind: "number", ...extra });
app.state.adiModel = {
  device: "ADI-2 Pro",
  sections: [{ address: 3, name: "Line Out" }, { address: 4, name: "Line Out EQ L" }, { address: 12, name: "Device" }],
  params: {
    3: [p(3, 2, "Ref Level", 0, 3, 1, { options: ["+4", "+13", "+19", "+24"] }), p(3, 12, "Volume", -114.5, 6, 10), p(3, 15, "Mute", 0, 1)],
    4: [p(4, 4, "Band 1 Gain", -12, 12, 2), p(4, 28, "EQ Preset Select", 0, 20)],
    12: [p(12, 6, "Basic Mode", 0, 4)],
  },
};
const desk = (ref, volume, gain, preset, mode) => {
  app.state.adiStatus = { 3: { 2: ref, 12: volume }, 4: { 4: gain, 28: preset }, 12: { 6: mode } };
};
desk(1, -300, -3, 2, 1);
const data = app.adiBackupData();
same(data.settings.map((s) => [s.name, s.value]), [["Ref Level", 1], ["Volume", -30], ["Band 1 Gain", -1.5],
  ["EQ Preset Select", 2], ["Basic Mode", 1]], "a backup holds what is reported, in display units");
const text = JSON.stringify(data);
const names = (plan) => plan.changes.map((c) => c.meta.name);
same(names(app.adiRestorePlan(text, true)), [], "nothing to do when nothing changed");
desk(3, -100, 8, 5, 2);
const quiet = app.adiRestorePlan(text, false);
same(names(quiet), ["Basic Mode", "Ref Level", "Band 1 Gain"], "device first, no preset load, volume left alone");
same(quiet.skipped, ["Line Out Volume: left at -10"], "and it says the volume was left");
same(quiet.changes.map((c) => c.value), [1, 1, -1.5], "the saved values");
same(names(app.adiRestorePlan(text, true)).at(-1), "Volume", "volume goes last when asked for");
const refuse = (what, t) => {
  try { app.adiRestorePlan(t, false); } catch { return; }
  sandboxFailures.push(`${what} was accepted`);
};
refuse("text that is not JSON", "hello");
refuse("another JSON file", "{}");
refuse("a backup from another model", JSON.stringify({ ...data, device: "ADI-2 DAC" }));
const bad = { ...data, settings: [{ address: 4, index: 4, section: "x", name: "Band 1 Gain", value: 60 },
  { address: 4, index: 4, section: "x", name: "Band 1 Gain", value: null }, { address: 99, index: 1, section: "x", name: "?", value: 0 }] };
same([names(app.adiRestorePlan(JSON.stringify(bad), true)).length, app.adiRestorePlan(JSON.stringify(bad), true).skipped.length],
  [0, 3], "values out of range, missing or unknown are not written");

if (sandboxFailures.length) {
  sandboxFailures.forEach((x) => console.error("  FAIL " + x));
  process.exit(1);
}
console.log("adi backup check passed: round trip, order, preset and volume guards, bad files refused");
