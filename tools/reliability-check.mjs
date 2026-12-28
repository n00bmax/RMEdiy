/* One value, one truth: a setting reads the same wherever it is shown, a device
 * that is away is not called live, and a preset cannot jump loud by accident.
 *
 *   node tools/reliability-check.mjs
 */
import { makeSandbox, sandboxFailures as failures } from "./lib/sandbox.mjs";

const { app } = makeSandbox(["state", "adiControls", "showADIValue", "updateADIValues",
  "riseAllowed", "linkParts", "handleFrame", "setMainDestination", "noteSession", "session", "meterOpts"]);
const fail = (m) => failures.push(m);

{
  const meta = { address: 3, index: 12, name: "Volume", unit: "dB", scale: 10, step: 0.5, min: -114.5, max: 6 };
  const control = () => ({ meta, kind: "number", row: { isConnected: true, dataset: {} },
    input: { value: "", dataset: {} }, readout: { textContent: "" } });
  const both = [control(), control()];
  for (const c of both) app.adiControls.add(c);
  app.showADIValue(meta, -20);
  if (both.some((c) => c.input.value !== "-20")) fail("a dragged ADI-2 value reached only one of its two controls");
  app.state.adiStatus = { 3: { 12: -345 } };
  app.updateADIValues();
  if (both.some((c) => !c.readout.textContent.includes("34.5"))) fail("a reported ADI-2 value reached only one of its two controls");
  both[0].row.isConnected = false;
  app.updateADIValues();
  if (app.adiControls.has(both[0]) || !app.adiControls.has(both[1])) fail("the wrong control was dropped with its page");
  app.adiControls.clear();
}
{
  const { riseAllowed } = app;
  if (!riseAllowed("a", -20, -60, 0)) fail("going down was held back");
  if (!riseAllowed("a", -20, -10, 0)) fail("a small step up was held back");
  if (riseAllowed("a", -60, 0, 1000)) fail("60 dB up went straight out");
  if (!riseAllowed("a", -60, 0, 2000)) fail("the second press was refused");
  if (riseAllowed("a", -60, 0, 3000)) fail("one confirmation covered two jumps");
  if (riseAllowed("b", -60, 0, 3500)) fail("a confirmation for one output covered another");
  if (riseAllowed("b", -60, 0, 9000)) fail("an old confirmation still counts");
}
{
  const devices = [{ name: "UFX+", online: false, status: "no reply" }, { name: "ADI-2", online: true },
    { name: "none", status: "absent" }];
  const up = app.linkParts(true, devices);
  if (up.length !== 3 || up[1].up || !up[2].up) fail("the connection list does not show each device's own state");
  if (app.linkParts(false, devices).length !== 1) fail("devices are listed as connected while the page itself is not");
}
{
  const status = (totalmix) => app.handleFrame({ type: "status", data: { adi: {}, server: {}, totalmix } });
  app.state.mainDestination = undefined;
  status({ enabled: true, online: false });
  if (app.state.mainDestination !== undefined) fail("a main destination was assumed before TotalMix reported one");
  status({ enabled: true, online: true, main_destination: 0 });
  if (app.state.mainDestination !== 0) fail("TotalMix started late and the page never learned its main output");
}
{
  const { session, noteSession, meterOpts } = app;
  meterOpts.alarmDb = "-12";
  for (const [i, db] of [-20, -10, -11, -13, -10, -16, -9, 0, 0].entries()) noteSession({ "out/900": db }, i);
  const s = session.byKey.get("out/900");
  if (s.max !== 0 || s.at !== 7 || s.full !== 1) fail(`session maximum reads ${s.max} at ${s.at}, full scale ${s.full} times, want 0 at 7, once`);
  const passed = session.events.filter((e) => e.key === "out/900").map((e) => e.at).join();
  if (passed !== "6,1") fail(`-12 dB was passed at [${passed}], want [6,1]: once each time, after falling 3 dB`);
  meterOpts.alarmDb = "";
}
if (failures.length) { console.error(failures.map((f) => "FAIL " + f).join("\n")); process.exit(1); }
console.log("ok   settings, levels and connections read the same everywhere");
