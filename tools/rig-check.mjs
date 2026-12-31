/* Does the Hardware page only claim what a device actually reported?
 *
 * Two faults shipped that nothing here could see. Both were silent.
 *
 * rigPortState's per-model branches were written as fall-throughs, so
 * the last `return` in each caught every socket the branch had not
 * named. On the ADI-6432 that printed "the unit reports it is listening
 * on Optical" on the mains inlet, the RS-232 port and both word clock
 * sockets; on the ADI-8 QS it marked the mains inlet, the remote
 * socket, both ADAT outputs and both analogue D-subs as candidates
 * carrying "MADI is locked and synced, on one of these two" - a reading
 * about the I64 card's two sockets, drawn on eight that are not them.
 * Every one of those was a lit ring on a photograph asserting something
 * no dump says.
 *
 * And the marker, the click handler and the panel each decided for
 * themselves whether a socket had anything behind it. They disagreed:
 * the marker asked TotalMix only, so no ADI-8 QS socket got the pointer
 * cursor while the panel happily opened the converter's own meter; and
 * the click handler asked nothing, so a socket with no reading of any
 * kind opened a panel whose whole content was "No TotalMix channel is
 * mapped to this socket".
 *
 * console-smoke paints eight views and the rig is not one of them, so
 * it also missed a plain ReferenceError in the marker loop - the page
 * rendered no device cards at all and every harness stayed green.
 *
 *   node tools/rig-check.mjs
 */

import { readFileSync } from "node:fs";
import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const failures = sandboxFailures;
const fail = (msg) => failures.push(msg);

const EXPORTS = ["usePanelMap", "rigMark", "cablesAt", "setCables", "madiLines", "inMadiOrder", "swapMadi", "setMadiOrder", "state", "RIG_PORTS", "rigPortState", "rigSocketKnown",
  "rigSocketChannels", "rigPortPanel", "rigPanel", "rigPhoto", "adi8qsSocket",
  "adi8qsMeterKeys", "adi8qsADLive", "rigScanFor", "rigDeviceFor",
  "madiFacts", "madiReportHTML", "rigDeviceCard", "usePanelMap", "RIG_PANELS",
  "RIG_SCREENS", "madiSocket", "rigSocketInfo", "RIG_PHOTOS", "rigLedsFor", "interfaceLamp", "drawLEDWindow", "handleFrame",
  "adi8qsFirst", "sharedWithQS", "onUFXPlus", "adi8qsMeterLeds", "panelLampsMarkup", "RIG_LEDS", "forRigUnit"];
const { app } = makeSandbox(EXPORTS);
const mapOf = (slug, face) => readFileSync(new URL(`../web_static/img/${slug}-${face}.svg`, import.meta.url), "utf8");
for (const { slug } of app.RIG_PHOTOS) app.usePanelMap(slug, mapOf(slug, "front"), mapOf(slug, "back"));

/* A socket that carries no signal path. Whatever a device reports, none
 * of these is ever the subject of it: a reading drawn on one is a
 * reading drawn on the wrong socket. */
const NOT_A_SIGNAL_PATH = /^(power|com|remote|word-term)$/;

/* The live rig's state, because it is the state that produced both
 * faults. A 6432 listening on Optical and locked, an 8 QS whose option
 * card is locked and synced - the two conditions the catch-alls keyed
 * on. */
const MADI = {
  "adi6432": {
    port_name: "UFX+ Midi Port 3",
    state: {
      active_input: "Optical", madi_lock: true, madi_sync: true,
      midi_remote: "MADI", aes_lock: new Array(32).fill(false),
      clock_source: "MADI", word_lock: false,
    },
  },
  "adi8qs": {
    port_name: "UFX+ Midi Port 3", madi_first: 33,
    state_8qs: {
      option_lock: true, option_sync: true, adat1_lock: false, adat2_lock: false,
      aes_lock: [false, false, false, false], digital_input: "Option card",
      clock_source: "MADI", analog_input: "Digital input",
    },
  },
};

app.state.status = { adi: { status_loaded: true } };
/* The scan records and the registry entries have to match the way the
 * page matches them - photo slug to device, device id to scan - or
 * rigScanFor returns null, every reading that depends on a device's own
 * state falls back to its default, and the harness quietly stops
 * testing the thing it was written for. That is not hypothetical: the
 * ADI-8 QS's input-selector check passed here while returning the wrong
 * answer, because the lookup found no state to read. */
/* The other converters, each with one synced input and one flashing lamp. The
 * decoders themselves are tested in Go, against the same picture table. */
const REPORTS = { adi642: ["ADI-642", 0x62], adi648: ["ADI-648", 0x64], dmc842: ["DMC-842", 0x42],
  micstasy: ["Micstasy", 0x68], octamicxtc: ["OctaMic XTC", 0x69], m32ad: ["M-32 AD", 0x32],
  m32da: ["M-32 DA", 0x32], m16ad: ["M-16 AD", 0x32], m16da: ["M-16 DA", 0x32] };
Object.entries(REPORTS).forEach(([slug, [model, id]], i) => {
  const lamp = app.RIG_PANELS[slug].lamps[0].id;
  MADI[slug] = { model, model_id: id, device_id: i, port_name: "UFX+ Midi Port 4", report: {
    panel: { [lamp]: "flash" }, displays: ["76.5", "", "-8.5"],
    sockets: { "word-in": { state: "live", why: "locked and synced" }, "in-2": { state: "idle", why: "no lock" } } } };
});
const INTERFACES = { ufx2: "Fireface UFX II", ff802: "Fireface 802", ucx: "Fireface UCX", madifacext: "MADIface XT" };
app.state.meters = { "in/0": -12, "madi/104/3/ad/0": -12, "madi/104/3/ad/1": -12 };
app.state.madi = {
  devices: [
    ...Object.keys(REPORTS).map((slug) => MADI[slug]),
    { model_id: 99, device_id: 0, ...MADI.adi6432 },
    { model_id: 65, device_id: 4, ...MADI.adi8qs },
  ],
};
app.state.devices = [
  ...Object.keys(REPORTS).map((slug) => ({ id: `madi-${MADI[slug].model_id}-${MADI[slug].device_id}`,
    kind: "madi", model: MADI[slug].model, name: MADI[slug].model })),
  ...Object.values(INTERFACES).map((model) => ({ id: model, kind: "totalmix", model, name: model })),
  { id: "dac", kind: "adi2", model: "ADI-2 DAC", name: "ADI-2 DAC" },
  { id: "madi-99-0", kind: "madi", model: "ADI-6432", name: "ADI-6432" },
  { id: "madi-65-4", kind: "madi", model: "ADI-8 QS", name: "ADI-8 QS" },
  { id: "adi2", kind: "adi2", model: "ADI-2 Pro", name: "ADI-2 Pro" },
  { id: "ufx", kind: "totalmix", model: "Fireface UFX+", name: "Fireface UFX+" },
];
if (!app.rigScanFor("adi8qs")?.state_8qs) {
  fail("rigScanFor(adi8qs) found no scan - the harness is not modelling the "
     + "registry, so nothing below tests what it claims to");
}
app.state.channelsByKey = new Map([
  ["out/0", { key: "out/0", bus: "out", index: 0, name: "Front L", mute: false, fader: -6 }],
  ["in/0", { key: "in/0", bus: "in", index: 0, name: "Front L (AV", mute: false, fader: 0 }],
]);
app.state.channels = [...app.state.channelsByKey.values()];
app.state.rigConns = true;

let marked = 0;
let clickable = 0;
let examined = 0;

for (const slug of Object.keys(app.RIG_PORTS)) {
  const madi = MADI[slug] || null;
  for (const port of app.RIG_PORTS[slug]) {
    examined += 1;
    let got;
    try {
      got = app.rigPortState(slug, port, null, madi);
    } catch (error) {
      fail(`rigPortState threw on ${slug}/${port.id}: ${error.message}`);
      continue;
    }
    const tone = got?.state;
    if (!tone) { fail(`rigPortState returned nothing for ${slug}/${port.id}`); continue; }
    if (tone === "unknown") continue;
    marked += 1;

    // 1. A mark with no reason is a dot. The tooltip is the whole point
    //    of marking a socket rather than leaving the photograph alone.
    if (!got.why) fail(`${slug}/${port.id} is marked "${tone}" with no reason given`);

    // 2. The catch-all regression. A mains inlet is not a signal path,
    //    so nothing a converter reports can be about it.
    if (NOT_A_SIGNAL_PATH.test(port.id)) {
      fail(`${slug}/${port.id} is marked "${tone}" - "${got.why}". `
         + "A mains inlet, RS-232 port or word-clock terminator carries no "
         + "signal RMEdiy reads, so this is a reading drawn on the wrong socket");
    }

    // 3. The three deciders have to agree: a socket is clickable exactly
    //    when there is a panel behind it.
    const known = app.rigSocketKnown(slug, port.id);
    if (known) clickable += 1;
    let panel = null;
    try {
      app.state.rigPort = { slug, id: port.id };
      panel = app.rigPortPanel(slug, port.id);
    } catch (error) {
      fail(`rigPortPanel threw on ${slug}/${port.id}: ${error.message}`);
      continue;
    }
    if (known && !panel) {
      fail(`${slug}/${port.id} is marked clickable and opens nothing`);
    }
    if (!known && panel) {
      fail(`${slug}/${port.id} opens a panel but is not marked clickable - `
         + "the cursor says it is inert and it is not");
    }
  }
}
app.state.rigPort = null;

// 4. The whole marker loop runs. This is the ReferenceError catch: an
//    edit that drops a variable the loop still reads renders no cards at
//    all, and every other harness stays green.
for (const slug of Object.keys(app.RIG_PORTS)) {
  const madi = MADI[slug] || null;
  const photo = { slug, of: slug };
  for (const face of ["front", "back"]) {
    try {
      app.rigPanel(photo, face, null, madi);
    } catch (error) {
      fail(`rigPanel threw rendering ${slug} ${face}: ${error.message}`);
    }
  }
}

// Every picture has its sockets placed, every lamp table draws, and a lamp
// nothing reports is dark and says so.
for (const { slug } of app.RIG_PHOTOS) {
  const panel = { ...app.RIG_PANELS[slug], ports: app.RIG_PORTS[slug] };
  if (!panel.ports?.length) { fail(`${slug} has a picture and no sockets`); continue; }
  if (!panel.ports.some((p) => p.face === "front") && /^(ufx|adi2|ucx|ff802|micstasy)/.test(slug)) fail(`${slug} has no front sockets`);
  const ids = new Set();
  for (const p of panel.ports) {
    if (!p.label || !(p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1) || !(p.r > 0 || (p.w > 0 && p.h > 0))) fail(`${slug}/${p.id} is badly placed`);
    if (ids.has(p.id)) fail(`${slug}/${p.id} is placed twice`);
    ids.add(p.id);
  }
  for (const s of panel.screens || []) if (!app.RIG_SCREENS[s.draw]) fail(`${slug} has a display nothing draws: ${s.draw}`);
  for (const l of app.rigLedsFor(slug, MADI[slug])) {
    if (/not reported/.test(l.why) && l.lit) fail(`${slug} lamp ${l.id} is lit and not reported`);
    if ((!l.why || !(l.x > 0 && l.x < 1 && l.y > 0 && l.y < 1))) fail(`${slug} lamp ${l.id} is badly placed`);
  }
}
if (!app.rigLedsFor("dmc842", MADI.dmc842)[0].flash) fail("a flashing lamp does not flash");
/* OPTN is lit by the unit's answers over MADI, and by nothing else. */
{
  const unit = app.state.devices.find((d) => d.id === "madi-65-4");
  const optn = () => app.rigLedsFor("adi8qs", MADI.adi8qs).find((l) => l.id === "remote-optn").lit;
  if (optn()) fail("OPTN is lit on a unit that does not answer");
  unit.online = true;
  if (!optn()) fail("OPTN is dark on a unit that answers over MADI");
  const port = MADI.adi6432.state.midi_remote;
  MADI.adi6432.state.midi_remote = "Off";
  if (optn()) fail("OPTN is lit where nothing says the port is MADI");
  MADI.adi6432.state.midi_remote = port;
  delete unit.online;
}
/* A unit that stopped answering shows nothing it said before. */
{
  const unit = app.state.devices.find((d) => d.id === "madi-99-0");
  const lit = () => app.rigLedsFor("adi6432", MADI.adi6432).filter((l) => l.lit).length;
  if (!lit()) fail("the ADI-6432 has no lit lamp to test with");
  unit.online = false;
  if (lit()) fail("lamps stay lit on a unit that does not answer");
  if (app.rigPortState("adi6432", { id: "madi-opt-in" }, unit, MADI.adi6432).state !== "unknown") fail("a socket keeps its mark on a unit that does not answer");
  delete unit.online;
}
/* Word clock is read only while it is the clock, and then by its lock. */
{
  const at = (st) => app.rigPortState("adi8qs", { id: "word-in" }, null, { state_8qs: { ...MADI.adi8qs.state_8qs, ...st } }).state;
  if (at({}) !== "unknown" || at({ clock_source: "Word clock", word_lock: false }) !== "idle"
    || at({ clock_source: "Word clock", word_lock: true }) !== "live") fail("the word clock socket does not follow the lock");
}
/* The converter's own block, and MADI numbers only where they are known. */
{
  if (app.adi8qsFirst() !== 33 || !app.sharedWithQS(17)) fail("the ADI-8 QS block does not follow its panel ID");
  MADI.adi8qs.madi_first = app.state.madi.devices.at(-1).madi_first = 1;
  if (!app.sharedWithQS(1) || app.sharedWithQS(17)) fail("the ADI-8 QS block is fixed at 33");
  MADI.adi8qs.madi_first = app.state.madi.devices.at(-1).madi_first = 33;
  if (!app.onUFXPlus("adi6432")) fail("the ADI-6432 is not found behind the UFX+");
  app.state.madi.devices.find((d) => d.model_id === 99).port_name = "MADIface XT Midi Port 1";
  if (app.onUFXPlus("adi6432")) fail("UFX+ channel numbers are used behind another interface");
  app.state.madi.devices.find((d) => d.model_id === 99).port_name = "UFX+ Midi Port 3";
}
if (!app.interfaceLamp("ucx", "sig-1", "signal").lit) fail("the UCX signal lamp ignores the level");
{ // Micstasy: input 1 is metered, input 2 is reported idle, so only one has a meter.
  const metered = (id) => app.madiSocket("micstasy", id) !== null;
  if (!metered("in-1") || metered("in-2")) fail("a converter socket's meter does not follow what the unit reports");
}
{ // ADAT moves with the sample rate, so it is mapped only at the full count.
  const outs = (n) => Array.from({ length: n }, (_, index) => ({ key: `out/${index}`, bus: "out", index, name: `O${index}` }));
  const keep = [app.state.channels, app.state.channelsByKey];
  for (const [n, want] of [[30, 8], [22, 0]]) {
    app.state.channels = outs(n);
    app.state.channelsByKey = new Map(app.state.channels.map((c) => [c.key, c]));
    const got = app.rigSocketChannels("ff802", "adat1-out").length;
    if (got !== want) fail(`Fireface 802 ADAT 1 out has ${got} channels with ${n} outputs, want ${want}`);
  }
  [app.state.channels, app.state.channelsByKey] = keep;
}

{ // An ADI-2 has no meters, so its sockets open on their settings instead.
  const keep = [app.state.status, app.state.adiModel];
  app.state.adiModel = { params: { 0: [{ address: 0, index: 1, name: "Ref Level", kind: "enum", options: ["+4 dBu"], scale: 0 }] } };
  app.state.status = { adi: { status_loaded: true, midi_port_in: 5, midi_port_out: 6, device_status: { seen: true, io: {
    clock: "INT", rate: "48 kHz", spdif_source: "Optical", phones_1_plug: true,
    aes: { lock: false }, spdif: { lock: true, sync_state: "synced", rate: "44.1 kHz", bits_24: true } } } } };
  const text = (id) => JSON.stringify(app.rigSocketInfo("adi2", id));
  if (!/44\.1 kHz/.test(text("spdif-in"))) fail(`the optical input opens without its rate: ${text("spdif-in")}`);
  if (/44\.1 kHz/.test(text("aes3"))) fail("the breakout shows the optical input's signal");
  if (!/plugged in/i.test(text("phones-12"))) fail("the phones socket does not say it is plugged in");
  if (!/in 5, out 6/.test(text("usb"))) fail("USB opens without its ports");
  if (app.rigSocketInfo("adi2", "power")) fail("the power inlet opens a panel");
  [app.state.status, app.state.adiModel] = keep;
}
// Every lamp needs an id: one without is drawn once and never refreshed.
/* The unit's settings arrive as a frame, and the lamps have to follow it. They
 * were read once when the page opened, so a key pressed on the unit changed
 * nothing on its picture. */
{
  const { state, handleFrame, rigLedsFor, rigScanFor, adi8qsMeterLeds } = app;
  const before = state.madi;
  const lit = (why) => rigLedsFor("adi8qs", rigScanFor("adi8qs")).some((l) => l.lit && l.why.startsWith(why));
  const send = (over) => handleFrame({ type: "madi", data: { ...before, devices: before.devices.map((d) =>
    (d.model_id === 65 ? { ...d, state_8qs: { ...d.state_8qs, ...over } } : d)) } });
  for (const ref of ["+4 dBu", "+13 dBu", "+24 dBu"]) {
    send({ analog_input: ref });
    if (!lit(`input ${ref}`)) fail(`the ADI-8 QS was set to ${ref} and its picture does not show it`);
  }
  for (const [mode, want] of [["Off", ""], ["Manual", "hold-on"], ["Auto reset", "hold-ar"]]) {
    send({ peak_hold: mode });
    const on = rigLedsFor("adi8qs", rigScanFor("adi8qs")).filter((l) => l.lit && l.id.startsWith("hold-")).map((l) => l.id).join();
    if (on !== want) fail(`peak hold ${mode} lights "${on}", want "${want}"`);
  }
  const unit = { model_id: 65, device_id: 4 };
  const column = (s, now) => Object.values(adi8qsMeterLeds(unit, s, now)).filter((l) => /^In 1 /.test(l.why) && l.lit).length;
  const meters = state.meters;
  const at = (db, gr = 0) => { state.meters = { "madi/65/4/ad/0": db, "madi/65/4/gr/0": gr }; };
  at(-3); column({ peak_hold: "Manual" }, 1000);
  at(-60);
  if (column({ peak_hold: "Manual" }, 60000) !== 2) fail("peak hold ON lost the held lamp");
  if (column({ peak_hold: "Off" }, 60001) !== 1) fail("peak hold off still holds a lamp");
  at(-3); column({ peak_hold: "Auto reset" }, 70000);
  at(-60);
  if (column({ peak_hold: "Auto reset" }, 72000) !== 2) fail("auto reset let go early");
  if (column({ peak_hold: "Auto reset" }, 73500) !== 1) fail("auto reset never let go");
  at(-3, 3);
  if (column({ gr_auto: true }, 80000) !== 3) fail("GR auto does not show the gain reduction");
  if (column({ gr_auto: false }, 80000) !== 5) fail("the level is not shown with GR auto off");
  state.meters = meters;
  handleFrame({ type: "madi", data: before });
}
for (const slug of ["adi8qs", "adi6432"]) {
  const lamps = app.rigLedsFor(slug, app.rigScanFor(slug));
  if (lamps.length < 100 || new Set(lamps.map((l) => l.id)).size !== lamps.length) fail(`${slug} has a lamp that cannot be refreshed`);
  // A reading whose lamp is not on the map would be dropped without a word.
  const placed = new Set(lamps.map((l) => l.id));
  const unit = app.rigScanFor(slug);
  for (const id of Object.keys(app.RIG_LEDS[slug](slug === "adi8qs" ? unit.state_8qs : unit.state, unit))) {
    if (!placed.has(id)) fail(`${slug} reports lamp ${id}, which is not on its map`);
  }
  const drawn = app.panelLampsMarkup(slug, lamps);
  if ((drawn.match(/data-lamp=/g) || []).length !== lamps.length || /NaN|undefined/.test(drawn)) fail(`${slug}'s lamps do not draw`);
}

// 5. The converter's meters are the reason its analogue sockets are
//    clickable at all, so the keys have to be real ones - and the A/D
//    only exists when the INPUT selector has it in circuit.
const AD_IN = ["in-1", "in-8", "analog-in-dsub"];
const DA_OUT = ["out-1", "out-8", "analog-out-dsub"];
for (const id of DA_OUT) {
  const keys = app.adi8qsMeterKeys(id);
  if (!keys.length) fail(`adi8qsMeterKeys(${id}) is empty - the D/A runs whatever the input selector says`);
  for (const k of keys) {
    if (!/^madi\/\d+\/\d+\/(ad|da)\/\d+$/.test(k)) {
      fail(`adi8qsMeterKeys(${id}) produced "${k}", which is not a madi meter key`);
    }
  }
}
/* With "Digital input" selected the unit is a digital patch and its A/D
 * is not converting anything, so an analogue-input socket must carry no
 * meter and must not open one. Both states are checked, because the
 * first version read the selector and nothing tested that it had. */
if (app.adi8qsADLive()) fail('adi8qsADLive() is true while the unit reports "Digital input"');
for (const id of AD_IN) {
  if (app.adi8qsMeterKeys(id).length) {
    fail(`${id} is metered from the A/D while the INPUT selector is on Digital input`);
  }
  // It still opens, to say why there is no meter.
  if (!app.rigSocketInfo("adi8qs", id)) fail(`${id} does not open to say why it is dark`);
  const { state: tone, why } = app.rigPortState("adi8qs",
    app.RIG_PORTS.adi8qs.find((x) => x.id === id), null, app.rigScanFor("adi8qs"));
  if (tone === "live") fail(`${id} is marked live while the A/D is out of circuit`);
  if (!/digital input/i.test(why || "")) {
    fail(`${id} does not say why it is dark - it reads "${why}"`);
  }
}
// Switch the selector back and the A/D returns, or the gate is a
// one-way door that hides the sockets for good.
app.rigScanFor("adi8qs").state_8qs.analog_input = "Analog input";
if (!app.adi8qsADLive()) fail("adi8qsADLive() stayed false after the selector moved to Analog input");
for (const id of AD_IN) {
  if (!app.adi8qsMeterKeys(id).length) fail(`${id} has no A/D meter with the selector on Analog input`);
}
app.rigScanFor("adi8qs").state_8qs.analog_input = "Digital input";

/* A unit with no photograph and no front panel of its own is drawn from its
 * report: facts as chips, then lamps, channel table and routing. */
const report = {
  facts: [{ name: "clock", value: "MADI // Single Speed" }, { name: "MADI", value: "locked, NOT synced", state: "bad" }],
  lamps: [{ name: "AES lock", tone: "lock", on: [true, false] }],
  table: { columns: ["Mic", "Gain"], rows: [["1", "+20.5 dB"]] },
  routing: [{ name: "MADI out 1-8", value: "AES in 1-8" }],
};
const unit = { model: "Micstasy", model_id: 104, device_id: 0, report, madi_first: 1, madi_last: 8, panel_id: 1 };
const facts = app.madiFacts(unit);
if (facts.length !== 3 || facts[2][2] !== "bad") fail(`a report's facts came out as ${JSON.stringify(facts)}`);
const html = app.madiReportHTML(report);
for (const want of ["+20.5 dB", "MADI out 1-8", "AES in 1-8"]) {
  if (!html.includes(want)) fail(`a report is drawn without "${want}"`);
}
try {
  app.rigDeviceCard({ id: "madi-104-0", kind: "madi", name: "Micstasy", model: "Micstasy", online: true }, unit);
} catch (error) {
  fail(`rigDeviceCard threw on a report: ${error.message}`);
}

// Lamps that light together, flash, or depend on another setting, by the manuals.
{
  const lamps = (slug, st) => {
    const all = app.RIG_LEDS[slug](st, null);
    return (id) => (all[id].flash ? "flash" : all[id].lit ? "on" : "off");
  };
  const expect = (what, got, want) => { if (got !== want) fail(`${what} is ${got}, not ${want}`); };
  let l = lamps("adi8qs", { analog_input: "+24 dBu", analog_output: "+24 dBu", clock_source: "Word clock", aes_lock: [true], aes_sync: [false] });
  expect("ADI-8 QS output +19 at +24", l("level-out-19"), "on");
  expect("ADI-8 QS output +24 at +24", l("level-out-24"), "on");
  expect("ADI-8 QS input +19 at +24", l("level-in-19"), "off");
  expect("ADI-8 QS word clock lamp without a clock", l("clock-wck"), "flash");
  expect("ADI-8 QS AES 1 locked, not synced", l("in-aes-1"), "flash");
  const none = new Array(32).fill(false);
  l = lamps("adi6432", { clock_source: "MADI", madi_input: "Optical", redundancy: true, madi_lock: true, madi_sync: true, word_96k: true, aes_lock: none, aes_sync: none });
  expect("ADI-6432 AES error with no AES input", l("aes-error"), "on");
  expect("ADI-6432 MADI error with MADI locked", l("in-error"), "off");
  expect("ADI-6432 word clock error on MADI clock", l("word-error"), "off");
  expect("ADI-6432 word clock DS on MADI clock", l("word-ds"), "off");
  expect("ADI-6432 chosen input in redundancy mode", l("in-opt"), "flash");
  expect("ADI-6432 input in use in redundancy mode", l("in-bnc"), "on");
  l = lamps("adi6432", { clock_source: "AES", madi_lock: false, aes_lock: [true, ...none.slice(1)], aes_sync: none });
  expect("ADI-6432 AES error with one input locked", l("aes-error"), "off");
  expect("ADI-6432 MADI error without a signal", l("in-error"), "on");
  expect("ADI-6432 AES 1 locked, not synced", l("aes-sync-1"), "flash");
}

/* What the ADI-8 QS and ADI-6432 manuals add: patch mode flashes every input it
 * wants, and AES stops at 16 and then 8 channels as the rate goes up. */
{
  const st = { digital_input: "Option card", option_lock: true, option_sync: true, aes_lock: [], clock_source: "MADI" };
  const lamp = (s, id) => { const l = app.RIG_LEDS.adi8qs(s, null)[id]; return l.flash ? "flash" : l.lit ? "on" : "off"; };
  if (lamp(st, "in-aes-1") !== "off") fail("an unused AES input flashes without patch mode");
  if (lamp({ ...st, patch: ["AES 1"] }, "in-aes-1") !== "flash") fail("patch mode does not flash an input without a signal");
  if (lamp({ ...st, patch: ["AES 1"] }, "in-optn") !== "on") fail("patch mode flashes an input that has its signal");
  const scan = app.rigScanFor("adi6432");
  const keep = { ...scan.state };
  Object.assign(scan.state, { clock_range: "Quad Speed", aes_lock: new Array(32).fill(true) });
  const dsub = app.RIG_PORTS.adi6432.filter((p) => /^aes/.test(p.id));
  const now = dsub.map((p) => app.rigPortState("adi6432", p, app.rigDeviceFor("adi6432"), scan)).filter((s) => /not used above 48/.test(s.why || ""));
  if (dsub.length && now.length < dsub.length / 2) fail(`at quad speed ${now.length} of ${dsub.length} AES sockets say they are not used`);
  scan.state = keep;
  for (const id of ["midi-in", "midi-out"]) {
    const port = app.RIG_PORTS.adi6432.find((p) => p.id === id);
    if (port && /unused|not in use/.test(app.rigPortState("adi6432", port, app.rigDeviceFor("adi6432"), scan).why || "")) fail(`${id} is called unused though it passes MIDI`);
  }
}

/* The outputs an ADI-2 keeps silent by its own rules. */
{
  const keep = [app.state.status, app.state.adiModel, app.state.adiStatus];
  const params = (set) => ({ 12: Object.entries(set).map(([name, value], i) => (
    typeof value === "string" ? { address: 12, index: i, name, kind: "enum", options: [value], scale: 1 }
      : { address: 12, index: i, name, kind: "toggle", scale: 1, on: value })) });
  const at = (id, set, io, more = {}) => {
    app.state.adiModel = { params: params(set) };
    app.state.adiStatus = { 12: Object.fromEntries(app.state.adiModel.params[12].map((p) => [p.index, p.on ?? 0])) };
    app.state.status = { adi: { id: 0x72, status_loaded: true, device_status: { seen: true, io, ...more } } };
    const got = app.rigPortState("adi2", app.RIG_PORTS.adi2.find((p) => p.id === id), app.rigDeviceFor("adi2"), null);
    return `${got.state}: ${got.why || ""}`;
  };
  const off = { "Toggle Phones/Line": "OFF" };
  const expect = (what, got, want) => { if (!want.test(got)) fail(`${what}: ${got}`); };
  expect("phones 1/2 with Dual Phones off", at("phones-12", { ...off, "Dual Phones": 0 }, { phones_1_plug: true }), /^idle: .*Dual Phones/);
  expect("phones 1/2 with Dual Phones on", at("phones-12", { ...off, "Dual Phones": 1 }, { phones_1_plug: true }), /^live/);
  const xlr = app.RIG_PORTS.adi2.find((p) => /^out-xlr/.test(p.id)).id;
  const mute34 = { ...off, "Mute Line vs. PH 3/4": 1, "Dual Phones": 0 };
  expect("Line Out with phones 3/4 plugged", at(xlr, mute34, { phones_2_plug: true }), /^idle: .*phones 3\/4/);
  expect("Line Out with no phones", at(xlr, mute34, {}), /^live/);
  expect("Line Out where a toggle decides", at(xlr, { ...mute34, "Toggle Phones/Line": "Ph 3/4" }, { phones_2_plug: true }), /^live/);
  expect("Line Out with balanced phones", at(xlr, off, {}, { balanced: true }), /^idle: .*balanced/);
  [app.state.status, app.state.adiModel, app.state.adiStatus] = keep;
}

// Two converters on one MADI port are one line; on two ports, or over DIN, two.
{
  const on = (id, port, over = "MADI") => ({ conv: { id }, scan: { port_name: port }, link: [over] });
  const lines = (...units) => app.madiLines(units).map((l) => l.map((u) => u.conv.id).join("+")).join();
  if (lines(on("a", "p3"), on("b", "p3")) !== "a+b") fail("two converters on one MADI port are not one line");
  if (lines(on("a", "p3"), on("b", "p4")) !== "a,b") fail("converters on two MADI ports share a line");
  if (lines(on("a", "p1", "MIDI"), on("b", "p1", "MIDI")) !== "a,b") fail("converters on a DIN port are drawn as a MADI line");
  const pair = [{ id: "a" }, { id: "b" }];
  try { app.swapMadi(pair, 0); } catch { /* the page itself is not drawn here */ }
  const order = (places) => app.inMadiOrder(pair, (d) => ({ line_position: places[d.id] })).map((d) => d.id).join();
  if (order({ a: 1, b: 2 }) !== "b,a") fail("the user's own order does not win over the measured one");
  app.setMadiOrder([]);
  if (order({ a: 2, b: 1 }) !== "b,a") fail("a measured order is not used");
}

if (!marked) fail("no socket on any device is marked - the page would be blank");
// A noted cable marks a socket without a reading, and never replaces one.
app.usePanelMap("one", `<svg viewBox="0 0 10 10"><g id="sockets"></g></svg>`, `<svg viewBox="0 0 10 10"><g id="sockets"><circle id="plug" cx="1" cy="1" r="1"><title>PLUG</title></circle></g></svg>`);
const plug = app.RIG_PORTS.one[0];
if (app.rigMark("one", plug, null, null).state !== "unknown") fail("a socket nobody noted is marked");
app.setCables([{ from: { unit: "one", socket: "plug" }, to: { name: "Left speaker" } }, { from: { unit: "ufx", socket: "usb" }, to: { name: "PC" } }]);
if (app.rigMark("one", plug, null, null).state !== "noted") fail("a noted cable does not mark its socket");
if (app.cablesAt("one", "plug").join() !== "to Left speaker") fail(`the socket says ${app.cablesAt("one", "plug")}`);
if (app.rigMark("ufx", { id: "usb", label: "USB" }, null, null).state === "noted") fail("a note replaced a reading");
app.setCables([]);

/* Two converters of one model: each picture shows its own, in whatever order they are. */
{
  const first = app.state.devices.find((d) => d.id === "madi-99-0");
  const other = { ...first, id: "madi-99-1", name: "Second" };
  const scan = { ...MADI.adi6432, model_id: 99, device_id: 1, state: { ...MADI.adi6432.state, active_input: "Coaxial" } };
  app.state.devices.push(other);
  app.state.madi.devices.push(scan);
  const inUse = (id) => app.forRigUnit(id, () => app.rigScanFor("adi6432"))?.state.active_input;
  for (const turn of ["as they came", "the other way round"]) {
    const got = [inUse("madi-99-0"), inUse("madi-99-1")].join();
    if (got !== "Optical,Coaxial") fail(`two ADI-6432, ${turn}: they show ${got}`);
    app.state.devices.reverse();
    app.state.madi.devices.reverse();
  }
  if (app.rigDeviceFor("adi6432")?.id !== "madi-99-0") fail("outside a picture, another unit is meant than before");
  const lamps = app.panelLampsMarkup("adi6432", app.rigLedsFor("adi6432", scan), "madi-99-1");
  if (!lamps.includes("madi-99-1")) fail("the lamps do not say whose they are");
  app.state.devices.splice(app.state.devices.indexOf(other), 1);
  app.state.madi.devices.splice(app.state.madi.devices.indexOf(scan), 1);
}

if (!clickable) fail("no socket is clickable - nothing on the page opens");

if (failures.length) {
  failures.forEach((f) => console.error("  FAIL " + f));
  process.exit(1);
}
console.log(`rig check passed: ${examined} sockets examined, ${marked} marked, `
  + `${clickable} clickable, every mark backed by a reading`);
