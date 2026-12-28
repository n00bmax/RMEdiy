/* ----------------------------------------------------------------- rig

The Rig view answers one question the rest of the console does not: what is
plugged into what, and is that link actually carrying anything.

Nothing here is configured. The topology is read off the hardware. A MADI
converter reports the MIDI port it answered on - "UFX+ Midi Port 3" - and
that port belongs to an interface RMEdiy already knows about, so the MADI
cable must run between those two units. That is the same reasoning a person
does looking at the back of the rack, and it is the only evidence there is:
MADI itself carries no "who is at the other end".

The photographs are RME's own press shots. They are shown only when the
model is the one in the picture, because an ADI-2 Pro and an ADI-2/4
Pro SE are different units and a confident picture of the wrong one is
worse than no picture.
*/

const RIG_PHOTOS = [
  { test: /6432/, slug: "adi6432", of: "ADI-6432" },
  { test: /ufx\+/, slug: "ufx", of: "Fireface UFX+" },
  { test: /adi-?8\s*qs/, slug: "adi8qs", of: "ADI-8 QS" },
  { test: /adi-?2 pro(?! se)/, slug: "adi2", of: "ADI-2 Pro FS Black Edition" },
  // From RME's press archive.
  ...[
    [/adi-?2 dac/, "adi2dac", "ADI-2 DAC"],
    [/adi-?642/, "adi642", "ADI-642"], [/adi-?648/, "adi648", "ADI-648"],
    [/dmc-?842/, "dmc842", "DMC-842"], [/micstasy/, "micstasy", "Micstasy"],
    [/octamic xtc/, "octamicxtc", "OctaMic XTC"],
    [/m-?32 ad(?! pro)/, "m32ad", "M-32 AD"], [/m-?32 da(?! pro)/, "m32da", "M-32 DA"],
    [/m-?16 ad/, "m16ad", "M-16 AD"], [/m-?16 da/, "m16da", "M-16 DA"],
    [/fireface 802(?! ?fs)/, "ff802", "Fireface 802"], [/ufx ?(ii|2)(?!i)/, "ufx2", "Fireface UFX II"],
    [/fireface ucx(?! ?(ii|2))/, "ucx", "Fireface UCX"],
    [/madiface xt(?! ?(ii|2))/, "madifacext", "MADIface XT"],
  ].map(([test, slug, of]) => ({ test, slug, of, ext: "webp" })),
];
/* Which TotalMix channels come out of which socket.
 *
 * Read off the desk rather than taken from a table of models. TotalMix
 * names a channel it has never been told about with its own default -
 * "Output 6", "Input 14" - and names the blocks it does know: "Mic 9",
 * "AES", "ADAT 1", "Phones 1", "MA 1/2". Those two together say where
 * the hardware boundaries are without anybody having to look up a
 * channel count per interface. On this UFX+ the outputs read
 *
 *   0..7   analog, defaults "Output 6", "Output 8"
 *   8..11  "Phones 1" and "Phones 2", a stereo pair each
 *   12..13 "AES"
 *   14..21 "ADAT 1".."ADAT 7/8"      - the first ADAT port
 *   22..29 "ADAT 9/10".."ADAT 15/16" - the second
 *   30..   MADI
 *
 * and the inputs the same, with "Mic 9".."Mic 12" at 8..11 for the four
 * combo jacks that are on the front rather than the back - which is why
 * the eight rear line inputs are channels 1..8 and not 5..12.
 *
 * The ranges below are those boundaries. They are per socket, not per
 * model: a unit whose names say something different gets no mapping and
 * its sockets stay unlabelled, rather than being given this one's. */
/* Eight rear lines, four mic inputs and two phones pairs: the analog side of
 * the UFX family and the 802. */
const RIG_ANALOG_12 = {
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => [
    [`in-${n}`, ["in", n - 1, 1]], [`out-${n}`, ["out", n - 1, 1]]])),
  ...Object.fromEntries([9, 10, 11, 12].map((n) => [`in-${n}`, ["in", n - 1, 1]])),
  phones1: ["out", 8, 2], phones2: ["out", 10, 2],
};
/* `total` is the channel count these digital sockets hold for. ADAT carries
 * fewer channels at double speed and everything after it moves, so with any
 * other count the digital sockets are left alone. From each manual's chapter
 * on channels. */
const RIG_DIGITAL_30 = {
  total: 30,
  "aes-out": ["out", 12, 2], "aes-in": ["in", 12, 2],
  "adat1-out": ["out", 14, 8], "adat1-in": ["in", 14, 8],
  "adat2-out": ["out", 22, 8], "adat2-in": ["in", 22, 8],
};
const RIG_DIGITAL = {
  ff802: RIG_DIGITAL_30,
  ufx2: RIG_DIGITAL_30,
  ucx: {
    total: 18, "spdif-in": ["in", 8, 2], "spdif-out": ["out", 8, 2],
    "adat1-in": ["in", 10, 8], "adat1-out": ["out", 10, 8],
  },
};
const RIG_SOCKET_CHANNELS = {
  ff802: RIG_ANALOG_12,
  ufx2: RIG_ANALOG_12,
  ucx: {
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`in-${n}`, ["in", n - 1, 1]])),
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`out-${n}`, ["out", n - 1, 1]])),
    phones1: ["out", 6, 2],
  },
  // Its manual does not say where AES and MADI start in the list.
  madifacext: {
    "in-1": ["in", 0, 1], "in-2": ["in", 1, 1],
    "out-1": ["out", 0, 1], "out-2": ["out", 1, 1], phones1: ["out", 2, 2],
  },
  ufx: {
    ...RIG_ANALOG_12,
    "aes-out": ["out", 12, 2], "aes-in": ["in", 12, 2],
    "adat1-out": ["out", 14, 8], "adat2-out": ["out", 22, 8],
    "adat1-in": ["in", 14, 8], "adat2-in": ["in", 22, 8],
    "madi-opt-out": ["out", 30, 64], "madi-opt-in": ["in", 30, 64],
  },
  /* The ADI-6432's AES breakouts, which are TotalMix channels like any
   * other socket on the desk.
   *
   * These were skipped on the grounds that nothing reports where a
   * converter's analogue sockets land - the rule written for the ADI-8
   * QS, whose eight A/D channels sit somewhere inside a block of eight
   * and the unit does not say where. The 6432 is not that case. It is a
   * 1:1 breakout: it converts all 64 MADI channels to AES and back, the
   * panel prints the block under each connector ("Channel 1-8" and so
   * on), and the mapping is the identity. The two facts needed to turn
   * that into a TotalMix channel are both confirmed - the panel's own
   * legend, and that the UFX+ numbers MADI from index 30, which
   * TotalMix settles itself by naming in/62 "MA 33/34".
   *
   * Each connector is AES I/O, so it carries both directions: the AES
   * outputs are the desk's MADI sends and the AES inputs are its MADI
   * returns.
   *
   * An ADI-8 QS on the same line replaces one block of eight. The socket
   * that carries it says so. */
  adi6432: {
    "aes-1-4": [["out", 30, 8], ["in", 30, 8]],
    "aes-5-8": [["out", 38, 8], ["in", 38, 8]],
    "aes-9-12": [["out", 46, 8], ["in", 46, 8]],
    "aes-13-16": [["out", 54, 8], ["in", 54, 8]],
    "aes-17-20": [["out", 62, 8], ["in", 62, 8]],
    "aes-21-24": [["out", 70, 8], ["in", 70, 8]],
    "aes-25-28": [["out", 78, 8], ["in", 78, 8]],
    "aes-29-32": [["out", 86, 8], ["in", 86, 8]],
  },
};
/* The ADI-8 QS has no TotalMix channels: it sits at the far end of a MADI
 * cable. A socket here has the converter's own A/D or D/A meter, which it sends
 * in reply to 11h. The MADI block it fills follows from its panel ID, which the
 * server works out (madi_first). */
const adi8qsFirst = () => rigScanFor("adi8qs")?.madi_first || 0;
const UFX_MADI_BASE = 30; // on a UFX+, MADI channel 1 is in/30 and out/30
/* Whether a converter hangs off a UFX+. Other interfaces number MADI otherwise. */
function onUFXPlus(slug) {
  const carrier = rigCarrier(rigScanFor(slug)?.port_name, state.devices || []);
  return Boolean(carrier) && rigPhoto(carrier)?.slug === "ufx";
}
/* Whether an AES connector of the ADI-6432 carries the ADI-8 QS's block. */
const sharedWithQS = (firstPort) => adi8qsFirst() > 0 && (firstPort - 1) * 2 + 1 === adi8qsFirst();
/* The desk strips that block lands on, by TotalMix's names. A stereo pair is
 * addressed only at its even index, so it is up to four strips. */
function adi8qsDeskStrips() {
  if (!adi8qsFirst() || !onUFXPlus("adi8qs")) return "";
  const first = UFX_MADI_BASE + adi8qsFirst() - 1;
  const names = [];
  for (let i = first; i < first + 8; i += 2) {
    const ch = state.channelsByKey?.get(`in/${i}`);
    if (ch) names.push(ch.name);
  }
  return names.join(", ");
}
function adi8qsSocket(portID) {
  let m = /^(in|out)-([1-8])$/.exec(portID);
  if (m) {
    const side = m[1] === "in" ? "ad" : "da";
    const i = Number(m[2]) - 1;
    return { side, from: i, count: 1 };
  }
  m = /^analog-(in|out)-dsub$/.exec(portID);
  if (m) return { side: m[1] === "in" ? "ad" : "da", from: 0, count: 8 };
  return null;
}
/* Whether the unit's A/D is actually in circuit.
 *
 * The INPUT selector chooses what feeds the unit's MADI block, and with
 * "Digital input" chosen that is the AES or ADAT input, not the A/D -
 * the unit is a digital patch and the analogue inputs are out of the
 * path. RMEdiy was marking all eight of them from the 11h level reply
 * anyway, and opening an "Analog inputs" meter on them, which is a
 * reading about a converter that is not converting anything. The D/A
 * side is unaffected: MADI to analogue out runs whatever the input
 * selector is doing. */
function adi8qsADLive() {
  const st = rigScanFor("adi8qs")?.state_8qs;
  if (!st || st.analog_input === undefined) return true;
  return !String(st.analog_input).toLowerCase().includes("digital");
}
// The side of the converter a socket is on, or null when that side is
// not in circuit.
function adi8qsLiveSocket(portID) {
  const sock = adi8qsSocket(portID);
  if (!sock) return null;
  if (sock.side === "ad" && !adi8qsADLive()) return null;
  return sock;
}
/* The channels on a socket, as channel records, skipping any the desk
 * has not mentioned - a MADI range is declared 64 wide and the desk may
 * report fewer. */
function rigSocketChannels(slug, portID) {
  let spec = RIG_SOCKET_CHANNELS[slug]?.[portID];
  const digital = RIG_DIGITAL[slug]?.[portID];
  if (!spec && digital) {
    const count = (state.channels || []).filter((c) => c.bus === "out").length;
    if (count === RIG_DIGITAL[slug].total) spec = digital;
  }
  if (!spec || (slug === "adi6432" && !onUFXPlus(slug))) return [];
  // One block, or several: an AES breakout carries a send block and a
  // return block on the same connector.
  const blocks = Array.isArray(spec[0]) ? spec : [spec];
  const out = [];
  for (const [bus, from, count] of blocks) {
    for (let i = from; i < from + count; i++) {
      const ch = state.channelsByKey?.get(`${bus}/${i}`);
      if (ch) out.push(ch);
    }
  }
  return out;
}
