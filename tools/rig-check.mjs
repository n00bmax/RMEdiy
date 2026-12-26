/* Does the Rig page only claim what a device actually reported?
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

import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const failures = sandboxFailures;
const fail = (msg) => failures.push(msg);

const EXPORTS = ["state", "RIG_PORTS", "rigPortState", "rigSocketKnown",
  "rigSocketChannels", "rigPortPanel", "rigPanel", "rigPhoto", "adi8qsSocket",
  "adi8qsMeterKeys", "adi8qsADLive", "rigScanFor", "rigDeviceFor",
  "madiFacts", "madiReportHTML", "rigDeviceCard"];
const { app } = makeSandbox(EXPORTS);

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
    port_name: "UFX+ Midi Port 3",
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
app.state.madi = {
  devices: [
    { model_id: 99, device_id: 0, ...MADI.adi6432 },
    { model_id: 65, device_id: 4, ...MADI.adi8qs },
  ],
};
app.state.devices = [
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
  if (app.rigSocketKnown("adi8qs", id)) {
    fail(`${id} is clickable while the A/D is out of circuit`);
  }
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

if (!marked) fail("no socket on any device is marked - the page would be blank");
if (!clickable) fail("no socket is clickable - nothing on the page opens");

if (failures.length) {
  failures.forEach((f) => console.error("  FAIL " + f));
  process.exit(1);
}
console.log(`rig check passed: ${examined} sockets examined, ${marked} marked, `
  + `${clickable} clickable, every mark backed by a reading`);
