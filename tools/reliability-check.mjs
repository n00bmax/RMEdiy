/* One value, one truth: a setting reads the same wherever it is shown, a device
 * that is away is not called live, and a preset cannot jump loud by accident.
 *
 *   node tools/reliability-check.mjs
 */
import { makeSandbox, sandboxFailures as failures } from "./lib/sandbox.mjs";

const { app, sandbox } = makeSandbox(["state", "adiControls", "showADIValue", "updateADIValues",
  "riseAllowed", "pageHealth", "easeDrawing", "measureFace", "dorroughMeasure", "roomFirstMissing", "readLevel", "linkParts", "handleFrame", "setMainDestination", "noteSession", "session", "meterOpts", "historyOf", "alarmFor",
  "mainOutKeys", "countOver", "formatLevel", "formatValue", "resolveLevel", "totalMixMeters", "signalCells", "queueSend", "queueSendLevel", "patchSends",
  "paintFaceGrid", "paintBalance", "invalidateWidths", "forgetPeaks", "peakFor", "dorroughPeak", "autoFloor", "dorroughValues", "printedText", "curveAt"]);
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
  if (!riseAllowed("a", -20, -60, -65, 0)) fail("going down was held back");
  if (!riseAllowed("a", -20, -10, -65, 0)) fail("a small step up was held back");
  if (riseAllowed("a", -60, 0, -65, 1000)) fail("60 dB up went straight out");
  if (!riseAllowed("a", -60, 0, -65, 2000)) fail("the second press was refused");
  if (riseAllowed("a", -60, 0, -65, 3000)) fail("one confirmation covered two jumps");
  if (riseAllowed("b", -60, 0, -65, 3500)) fail("a confirmation for one output covered another");
  if (riseAllowed("b", -60, 0, -65, 9000)) fail("an old confirmation still counts");
  if (riseAllowed("adi", -110, -60, -114.5, 20000)) fail("50 dB up on an ADI-2 was taken for 5");
  if (!riseAllowed("tm", -300, -60, -65, 30000)) fail("a fader that was off counts as below its own range");
  if (app.readLevel("off", -114.5, 6, false) !== null) fail("an ADI-2 was set to its lowest volume by typing off");
  if (app.readLevel("off", -65, 6) !== -65) fail("off does not close a fader");
}
{
  const devices = [{ name: "UFX+", online: false, status: "no reply" }, { name: "ADI-2", online: true },
    { name: "none", status: "absent" }];
  // Less sharp drawing needs three slow reports, and stays only where it helped.
  for (const [after, want] of [[50, true], [21, false]]) {
    const e = {}, run = (...list) => list.map((fps) => app.easeDrawing(e, "meters", fps, 60)).at(-1);
    run(20);
    if (run(20, 20, 50, 20, 20)) fail("drawn less sharply after two slow reports");
    if (!run(20)) fail("three slow reports changed nothing");
    if (run(after, after, after, after) !== want) fail(`less sharp drawing ${want ? "was taken back though it helped" : "stayed though it did not help"}`);
    if (app.easeDrawing(e, "mixer", 20, 60)) fail("another page does not start sharp");
  }
  const health = app.pageHealth(true, 9000, null).map((r) => r[1]);
  if (health[0] !== "connected" || !/9 s ago/.test(health[1]) || !/not measured/.test(health[2])) fail(`a page without new levels says: ${health.join(" | ")}`);
  if (app.pageHealth(false, 10, null)[1][1] !== "not known") fail("levels are called arriving while RMEdiy does not answer");
  const miss = app.roomFirstMissing([{ name: "REW", state: "ok", says: "answers", fix: "" }, { name: "Microphone", state: "bad", says: "none found", fix: "Plug it in." }, { name: "Quiet", state: "bad", says: "x", fix: "" }]);
  if (miss !== "Microphone: none found. Plug it in.") fail(`beside Prepare stands: ${miss}`);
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
  const passed = session.events.filter((e) => e.key === "out/900" && !e.clip).map((e) => e.at).join();
  if (passed !== "6,1") fail(`-12 dB was passed at [${passed}], want [6,1]: once each time, after falling 3 dB`);
  const clips = session.events.filter((e) => e.key === "out/900" && e.clip).map((e) => e.at).join();
  if (clips !== "7") fail(`full scale is listed at [${clips}], want once, at 7`);
  // One channel's own level, or none, wins over the one for all.
  meterOpts.alarms = { "out/901": "-30", "out/902": "off" };
  noteSession({ "out/901": -25, "out/902": -3, "out/903": -25 }, 5000);
  const own = session.events.filter((e) => e.at === 5000).map((e) => e.key).join();
  if (own !== "out/901") fail(`with a level of their own [${own}] passed, want out/901 only`);
  meterOpts.alarmDb = ""; meterOpts.alarms = {};
  // The history keeps the highest level of each second, and a gap stays a gap.
  noteSession({ "out/901": -40 }, 5900);
  noteSession({ "out/901": -10 }, 8000);
  const past = app.historyOf("out/901", 5, 8000).join();
  if (past !== "-Infinity,-25,-Infinity,-Infinity,-10") fail(`the peak history reads [${past}]`);
}
{ // The Main Out card meters what the control room calls Main.
  const { state } = app;
  state.channels = [0, 1, 6, 7].map((index) => ({ key: `out/${index}`, bus: "out", type: "output", index, name: `Out ${index}` }));
  state.channelsByKey = new Map(state.channels.map((c) => [c.key, c]));
  state.mainDestination = 0;
  state.controls = [{ address: "/output/6/stereo", value: 1 }, { address: "/output/0/stereo", value: 0 }];
  if (app.mainOutKeys().join() !== "out/0") fail(`before the control room is known, Main Out is [${app.mainOutKeys()}]`);
  state.controls = [...state.controls, { address: "/controlroom/mainout", value: 6 }];
  if (app.mainOutKeys().join() !== "out/6,out/7") fail(`Main Out is [${app.mainOutKeys()}], want out/6,out/7`);
  // One over is one, however many frames it lasts.
  const overs = [0, 0, 0, -20, 0, 0].map((db) => app.countOver("out/0", db)).at(-1);
  if (overs !== 2) fail(`two overs were counted as ${overs}`);
}
{
  // Below the end of the faders a level is still a level; -65 is one of them.
  const level = [-65, -70.2, -99, -12].map(app.formatLevel).join();
  // Each side of a pair moves by its own level.
  for (const style of ["digital", "dorrough", "analogue"]) {
    app.state.meters = { "pb/8": -54, "pb/9": -6 };
    let pair;
    for (let t = 1000; t < 3000; t += 16) pair = app.resolveLevel({ key: "pb/8", keys: ["pb/8", "pb/9"], db: -6 }, t, style);
    if (Math.abs(pair.sides[0].db + 54) > 1) fail(`${style}: the left side reads ${pair.sides[0].db} beside a loud right one`);
  }
  // A meter that was out of sight starts at the level there is.
  app.resolveLevel({ key: "pb/20", db: -1 }, 10000);
  const back = app.resolveLevel({ key: "pb/20", db: -50 }, 15000).db;
  if (back !== -50) fail(`a meter that was out of sight falls from ${back}`);
  // Reset forgets the held peak of every face.
  for (const hold of [app.peakFor, app.dorroughPeak]) {
    hold("reset", -2, 20000);
    app.forgetPeaks();
    if (hold("reset", -45, 20016) !== -45) fail("a held peak outlived Reset peaks");
  }
  // A level at the edge of a scale does not switch it to and fro.
  const floors = [-36.9, -37.1, -36.9, -37.1].map((db, i) => {
    app.state.meters = { "out/0": db };
    return app.autoFloor(30000 + i * 600);
  });
  if (new Set(floors.slice(1)).size !== 1) fail(`the automatic scale goes ${floors}`);
  if (level !== "-65.0,-70.2,-∞,-12.0") fail(`levels are printed as ${level}`);
  if (app.formatValue({ unit: "Hz" }, 1000) !== "1 kHz") fail("1000 Hz is not printed as 1 kHz");
  // A converter reports a band, so nothing between two bands may be drawn.
  const key = "madi/65/4/da/0";
  app.resolveLevel({ key, db: -60 }, 0);
  const next = app.resolveLevel({ key, db: -12 }, 16);
  if (next.db !== -12 || next.peak !== -12) fail(`a converter's bar is drawn at ${next.db}, a level it never sent`);
  app.state.meters = { "out/0": -20, "madi/65/4/da/0": -12 };
  if (app.totalMixMeters() !== 1) fail("a converter's level counts as one of TotalMix");
  // The right side of a pair has only a generated name.
  const { state } = app;
  state.channels = [{ key: "in/62", bus: "in", type: "input", index: 62, name: "MA 33/34" }, { key: "in/63", bus: "in", type: "input", index: 63, name: "Input 64" }];
  state.channelsByKey = new Map(state.channels.map((c) => [c.key, c]));
  state.controls = [{ address: "/input/62/stereo", value: 1 }];
  const names = app.signalCells(state.channels).map((c) => c.label).join();
  if (names !== "MA 33/34") fail(`a pair is named ${names}`);
  // Finish the sandbox's boot requests before replacing its transport.
  await new Promise(setImmediate);
  state.controls = [];
  const send = { bus: "pb", source: 0, destination: 0, level: -36 };
  const sendKey = "mx:pb/0/0";
  const reply = (ok) => ({ ok, status: ok ? 200 : 503, text: async () => ok ? "{}" : '{"error":"offline"}' });
  app.state.sends = [send];
  sandbox.fetch = async () => reply(false);
  const refused = app.queueSendLevel(sendKey, send, -29);
  if (app.state.pending.get(sendKey) !== -29 || send.level !== -36) fail("pending and accepted levels were mixed");
  await refused;
  if (app.state.pending.has(sendKey) || send.level !== -36) fail("a refused send changed the level");
  const requests = [];
  sandbox.fetch = async (path, init) => {
    if (path === "/api/undo") return reply(true);
    requests.push([path, JSON.parse(init.body).value]);
    return reply(requests.length === 1);
  };
  await Promise.all([-35, -34, -33].map(db => app.queueSendLevel(sendKey, send, db, "?device=ufx")));
  if (send.level !== -35 || app.state.pending.has(sendKey) || requests.map(r => r[1]).join() !== "-35,-33"
      || requests[0][0] !== "/api/totalmix/mix/pb/0/0?device=ufx") fail("the last accepted send was lost during a drag");
  sandbox.fetch = async () => reply(true);
  const late = app.queueSendLevel(sendKey, send, -28);
  app.patchSends([{ ...send, level: -44 }]);
  await late;
  if (app.state.sends[0].level !== -44) fail("a late HTTP reply replaced newer desk feedback");
  // Pan and level are two writes: neither may drop the other, and a refused pan goes back.
  const both = { bus: "pb", source: 1, destination: 0, level: -20, pan: 0 };
  const seen = [];
  sandbox.fetch = async (path, init) => {
    if (init?.body) seen.push(JSON.parse(init.body).value);
    return reply(path !== "/api/totalmix/control");
  };
  await Promise.all([app.queueSendLevel("pb/1", both, -10),
    app.queueSend("pb/1:pan", both, "pan", 0.5, "/api/totalmix/control", { value: 0.5 }, "Pan")]);
  if (!seen.includes(-10) || !seen.includes(0.5)) fail("moving pan and level together lost one of them");
  if (both.level !== -10 || both.pan !== 0) fail(`a refused pan stayed at ${both.pan}`);
}
{
  // A dash card is taller than its rows, so what an earlier frame drew lower down has to go too.
  const cleared = [];
  const ctx = new Proxy({}, { get: (_, k) => (k === "clearRect" ? (x, y, w, h) => cleared.push(h)
    : k === "measureText" ? () => ({ width: 10 }) : /Gradient$/.test(k) ? () => ({ addColorStop() {} }) : () => {}), set: () => true });
  const canvas = { dataset: { dash: "1" }, style: {}, className: "", getContext: () => ctx, parentElement: { clientWidth: 600, clientHeight: 400 } };
  const levels = ["L", "R"].map((id, i) => ({ id, label: id, key: `out/${i}`, db: -30, raw: -30, present: true }));
  app.paintFaceGrid(100, canvas, levels, "digital");
  app.paintBalance(100, levels, canvas, "stereo");
  if (cleared.length < 2 || cleared.some((h) => h < 400)) fail(`a card 400 high clears only ${cleared} of itself`);
}
{
  // The trim lifts an LFE's marks past the top of the scale, never its figures.
  const { dorroughMode, lfeTrim } = app.meterOpts, held = app.state.peakHold;
  Object.assign(app.meterOpts, { dorroughMode: "loudness", lfeTrim: 10 });
  app.state.peakHold = true;
  const v = app.dorroughValues({ key: "out/3", lfe: true, db: -2, peak: 6, raw: -4 }, 500);
  const said = [v.peak, v.hold].map((db) => app.printedText(db, { lfe: true })).join();
  if (said !== "-4.0,-4.0") fail(`an LFE peak of -4 is printed as ${said}`);
  Object.assign(app.meterOpts, { dorroughMode, lfeTrim });
  app.state.peakHold = held;
}
{
  const curve = { start: 100, ppo: 1, db: [0, 1, 2, 3] };
  const read = [100, 141.42135, 800, 99, 810].map((hz) => app.curveAt(curve, hz)?.toFixed(2)).join();
  if (read !== "0.00,0.50,3.00,,") fail(`a REW curve reads ${read} at its ends`);
}
if (failures.length) { console.error(failures.map((f) => "FAIL " + f).join("\n")); process.exit(1); }
console.log("ok   settings, levels and connections read the same everywhere");
