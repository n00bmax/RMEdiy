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
  "adi8qsMeterKeys"];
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
app.state.madi = { devices: Object.values(MADI) };
app.state.devices = [{ id: "madi-65-4" }];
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
//    clickable at all, so the keys have to be real ones.
for (const id of ["in-1", "out-8", "analog-in-dsub"]) {
  const keys = app.adi8qsMeterKeys(id);
  if (!keys.length) fail(`adi8qsMeterKeys(${id}) is empty - the socket cannot be metered`);
  for (const k of keys) {
    if (!/^madi\/\d+\/\d+\/(ad|da)\/\d+$/.test(k)) {
      fail(`adi8qsMeterKeys(${id}) produced "${k}", which is not a madi meter key`);
    }
  }
}

if (!marked) fail("no socket on any device is marked - the page would be blank");
if (!clickable) fail("no socket is clickable - nothing on the page opens");

if (failures.length) {
  failures.forEach((f) => console.error("  FAIL " + f));
  process.exit(1);
}
console.log(`rig check passed: ${examined} sockets examined, ${marked} marked, `
  + `${clickable} clickable, every mark backed by a reading`);
