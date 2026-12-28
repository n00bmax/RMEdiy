/* The lamps on the pictured devices. */

/* Front-panel LEDs, as fractions of the front photograph, measured off it.
 * The point is that a lit LED should simply look lit - the photograph already
 * shows the unlit ones, so the overlay adds a small glow exactly where the
 * lamp is and nothing else. No rings, no labels, no markers over the ones
 * that are off.
 *
 * Only lamps that can be driven from state the unit actually reports are
 * here. The ADI-8 QS's REMOTE row (AES / MIDI / OPTN) is deliberately absent:
 * nothing in the status dump says which is selected, and a lamp lit on a
 * guess is worse than a lamp left alone. Same for the individual AES and
 * ADAT ports in DIGITAL INPUT - the dump names the family, not the port.
 */
/* The ADI-6432's input state matrix.
 *
 * Four rows of lamps across the middle of the panel, and the one part of
 * this unit that says at a glance what is arriving on it. Its geometry was
 * measured off the photograph: 32 columns from x 0.337 stepping 0.010484,
 * and four rows - AES sync, AES audio, MADI sync, MADI audio.
 *
 * The MADI sync row is a single lamp rather than 32, which is not a
 * simplification but what the panel does: the unit reports one sync state
 * for the whole MADI stream, and the photograph shows one lamp at the far
 * left of that row with the rest dark. Drawing 32 there would invent 31
 * readings.
 *
 * The AES rows are 32 wide because the dump carries 32 entries each, and
 * the MADI audio row likewise - those are channel pairs, which is why 32
 * lamps cover 64 channels and the scale printed under them runs 1, 5, 9 to
 * 61 rather than 1 to 32.
 */
const ADI6432_MATRIX = {
  /* Re-measured against a render with the overlay on, which is the only
   * way to see a few pixels of drift: every row sat about 0.004 low and the
   * discs were wider than the lamps they cover, so the matrix read as a
   * second grid laid near the first rather than as the first lit up. */
  x0: 0.337, dx: 0.010494, r: 0.0027,
  rows: [
    { y: 0.2335, field: "aes_sync", label: "AES sync" },
    { y: 0.2748, field: "aes_audio", label: "AES audio" },
    { y: 0.3264, field: "madi_sync", single: true, label: "MADI sync" },
    { y: 0.3760, field: "madi_audio", label: "MADI audio" },
  ],
};
function adi6432MatrixLeds(st) {
  const out = [];
  const { x0, dx, r } = ADI6432_MATRIX;
  for (const row of ADI6432_MATRIX.rows) {
    const value = st[row.field];
    if (row.single) {
      out.push({ x: x0, y: row.y, r, tone: "green", lit: !!value,
        dark: true, why: row.label });
      continue;
    }
    if (!Array.isArray(value)) continue;
    for (let i = 0; i < Math.min(32, value.length); i++) {
      // The pair, not the channel: lamp i covers channels 2i+1 and 2i+2.
      out.push({
        x: x0 + i * dx, y: row.y, r, tone: "green", lit: !!value[i], dark: true,
        why: `${row.label} ${i * 2 + 1}/${i * 2 + 2}${value[i] ? "" : ": none"}`,
      });
    }
  }
  return out;
}
/* The ADI-8 QS's DIGITAL INPUT STATE block: four AES lamps, two ADAT and
 * one OPTN. The four AES lamps were missing while the dump has carried all
 * four since Lock/Sync 3 was decoded, so the panel showed nothing where the
 * most useful reading on the unit is.
 *
 * Lock and sync are two readings on one lamp here, because the panel has
 * one lamp per port: lit for lock, and the title says whether it is also
 * synced. A port that is locked but not synced is the state worth catching
 * - the signal is there and the clock is wrong - so it is drawn amber
 * rather than green instead of being hidden in the tooltip.
 */
function adi8qsDigitalInLeds(s) {
  const out = [];
  const x = [0.6082, 0.6186, 0.6289, 0.6396];
  for (let i = 0; i < 4; i++) {
    const lock = !!(s.aes_lock || [])[i];
    const sync = !!(s.aes_sync || [])[i];
    out.push({
      x: x[i], y: 0.4665, tone: lock && !sync ? "amber" : "green", lit: lock,
      why: `AES ${i + 1}: ` + (lock ? (sync ? "locked and synced" : "locked, NOT synced") : "no lock"),
    });
  }
  out.push({ x: x[0], y: 0.5775, tone: "green", lit: !!s.adat1_lock,
    why: `ADAT 1: ${s.adat1_lock ? "locked" : "no lock"}` });
  out.push({ x: x[1], y: 0.5775, tone: "green", lit: !!s.adat2_lock,
    why: `ADAT 2: ${s.adat2_lock ? "locked" : "no lock"}` });
  out.push({ x: x[0], y: 0.6938, tone: "green", lit: !!s.option_lock,
    why: `Option card: ${s.option_lock ? (s.option_sync ? "locked and synced" : "locked, NOT synced") : "no lock"}` });
  return out;
}
/* The unit's own level meter, driven by the levels it reports.
 *
 * Eight columns of seven lamps, and the scale printed beside them - 0, -1,
 * -3, -6, -12, -30, -60 - is exactly the eight-step ladder the level byte
 * encodes, which is not a coincidence: the SysEx field and the front panel
 * are the same meter. So this is the one display on any of these units that
 * can be reproduced exactly rather than approximated, and a ladder lights
 * from the bottom to the step the channel reached.
 *
 * It is drawn from the AD levels. The real panel shows input or output
 * depending on which the user has selected on it, and nothing in the dump
 * says which - so rather than guess, this is always the inputs and the
 * tooltip says so.
 */
/* Both of the unit's meters: INPUT STATE on the left, OUTPUT STATE on the
 * right. Eight columns of seven lamps each, and the scale printed beside
 * them - OVR, -1, -3, -6, -12, -30, -60 - is exactly the eight-step ladder
 * the level byte encodes. That is not a coincidence: the SysEx field and
 * the front panel are the same meter, so this is the one display on any of
 * these units that is reproduced rather than approximated.
 *
 * The first version drew one block from the AD levels. The block it had
 * measured was the output meter, so the inputs were being drawn where the
 * outputs belong and the input meter was left showing the photograph.
 */
const ADI8QS_METERS = [
  {
    side: "ad", x0: 0.2397, dx: 0.010484,
    rows: [
      { y: 0.3867, step: 7, tone: "red", label: "over" },
      { y: 0.4492, step: 6, tone: "amber", label: "-1" },
      { y: 0.5032, step: 5, tone: "green", label: "-3" },
      { y: 0.5589, step: 4, tone: "green", label: "-6" },
      { y: 0.6146, step: 3, tone: "green", label: "-12" },
      { y: 0.6737, step: 2, tone: "green", label: "-30" },
      { y: 0.7311, step: 1, tone: "green", label: "-60" },
    ],
  },
  {
    side: "da", x0: 0.6774, dx: 0.010531,
    rows: [
      { y: 0.3952, step: 7, tone: "red", label: "over" },
      { y: 0.4526, step: 6, tone: "amber", label: "-1" },
      { y: 0.5066, step: 5, tone: "green", label: "-3" },
      { y: 0.5623, step: 4, tone: "green", label: "-6" },
      { y: 0.6180, step: 3, tone: "green", label: "-12" },
      { y: 0.6737, step: 2, tone: "green", label: "-30" },
      { y: 0.7311, step: 1, tone: "green", label: "-60" },
    ],
  },
];
/* dB back to the step it came from. The server reports the lower edge of
 * each band, so this is exact rather than a nearest match - but it is
 * written as a threshold walk anyway, because a lookup keyed on an exact
 * float would break the first time anything rounded. */
/* Back to the step the converter sent, from the band edge madi_levels
 * publishes as the dB. One definition: the face and the front-panel lamps
 * both read it, and a second copy written beside the face would have
 * shadowed this one - last declaration wins, with nothing thrown. */
function adi8qsStep(db) {
  if (db === undefined || db === null) return 0;
  if (db >= 0) return 7;
  if (db >= -1) return 6;
  if (db >= -3) return 5;
  if (db >= -6) return 4;
  if (db >= -12) return 3;
  if (db >= -30) return 2;
  if (db >= -60) return 1;
  return 0;
}
/* The unit's two meter settings, done here as its manual describes them (8.3
 * and 8.4), because it sends the levels and the settings but not which lamps
 * are lit. Peak hold keeps the highest lamp on, for good or for three seconds.
 * GR auto shows gain reduction from the top down while the limiter works. The
 * holds start when the page does, so an older one on the unit is not here. */
const adi8qsHeld = new Map();
const ADI8QS_AUTO_RESET_MS = 3000;
function adi8qsHold(key, step, mode, now) {
  if (mode !== "Auto reset" && mode !== "Manual") { adi8qsHeld.delete(key); return 0; }
  const held = adi8qsHeld.get(key);
  if (!held || step >= held.step || (mode === "Auto reset" && now - held.at > ADI8QS_AUTO_RESET_MS)) {
    adi8qsHeld.set(key, { step, at: now });
    return step;
  }
  return held.step;
}
/* Lamps lit by gain reduction. The server sends each step's lower edge in dB. */
const ADI8QS_GR = [1, 3, 6, 9, 12, 15];
const adi8qsGRLamps = (db) => (db > 0 ? 1 + ADI8QS_GR.filter((edge) => db >= edge).length : 0);
function adi8qsMeterLeds(madi, s = {}, now = performance.now()) {
  // Keyed on the unit that is actually there, not on the ids this rig
  // happens to use: a second ADI-8 QS answers on a different device id and
  // would otherwise draw the first one's levels.
  const model = madi?.model_id ?? 0x41;
  const device = madi?.device_id ?? 0;
  const out = [];
  for (const block of ADI8QS_METERS) {
    for (let ch = 0; ch < 8; ch++) {
      const values = meterValues(`madi/${model}/${device}/${block.side}/${ch}`);
      const step = values.length ? adi8qsStep(Math.max(...values)) : 0;
      const held = adi8qsHold(`${model}/${device}/${block.side}/${ch}`, step, s.peak_hold, now);
      const gr = block.side === "ad" && s.gr_auto
        ? adi8qsGRLamps(state.meters[`madi/${model}/${device}/gr/${ch}`]) : 0;
      for (const row of block.rows) {
        out.push({
          x: block.x0 + ch * block.dx, y: row.y, r: 0.0030, tone: row.tone,
          dark: true,
          lit: gr ? row.step > 7 - gr : step >= row.step || held === row.step,
          why: `${block.side === "ad" ? "In" : "Out"} ${ch + 1} ${gr ? "gain reduction" : row.label}`,
        });
      }
    }
  }
  return out;
}
/* The Fireface UFX+'s front panel.
 *
 * Three of its lamp groups can be read and two cannot, and saying which is
 * which is the point of mapping it at all.
 *
 * The four MIC/LINE strips are readable. TotalMix mirrors /input/N/48v and
 * /input/N/instrument for exactly four channels - the unit's four combo
 * inputs - and the level stream gives each one a signal. They are
 * zero-based and offset: the panel's channel 9 is /input/8, whose name
 * comes back as "Mic 9", which is how the offset was confirmed rather than
 * assumed.
 *
 * The STATE block cannot be read at all. There is no clock or sync address
 * anywhere in a 21,069-entry mirror off a live UFX+ - /status carries
 * connection, device and dsp and nothing else - so WC, AES, ADAT and MADI
 * lock, and the five MIDI lamps beside them, are unknown. The press
 * photograph has all ten lit, which would have the page assert that every
 * input on the unit is locked. They are drawn knocked back and labelled
 * instead, the same rule the 6432's ERROR columns follow: an unknown shown
 * as unknown beats a photograph's guess shown as a reading.
 *
 * TRS is the same case per channel. The lamp means a jack rather than an
 * XLR is in the combo socket, which is a property of the connector and is
 * not in the mirror; the Inst switch next to it is a different setting and
 * using it here would be wrong in a way nobody would notice. */

/* The interfaces TotalMix drives. `ports` is how the driver names the unit's
 * MIDI ports, `host` the sockets that can carry the host. */
const RIG_INTERFACES = {
  ufx: { ports: /ufx\+\s*midi/i, host: ["usb"] },
  ufx2: { ports: /ufx ?(ii|2)\b.*midi/i, host: ["usb"] },
  ff802: { ports: /802.*midi/i, host: ["usb", "fw400", "fw800"] },
  ucx: { ports: /ucx\b(?! ?(ii|2)).*midi/i, host: ["usb", "fw400"] },
  madifacext: { ports: /madiface xt.*midi/i, host: ["usb", "pcie"] },
};
/* Two proofs of a host link. The driver lists the unit's MIDI ports only while
 * it is connected, and TotalMix answers only while it runs. */
function rigHostUp(slug) {
  return midiPortsPresent(RIG_INTERFACES[slug].ports) || !!state.status?.totalmix?.online;
}
/* One lamp on an interface: {lit, why}. A lamp TotalMix has no address for is
 * dark and says so, because the picture shows most of them lit. */
function interfaceLamp(slug, id, label) {
  const channel = /^(sig|clip|48v)-(\d+)$/.exec(id);
  if (channel) {
    const [, kind, number] = channel;
    const src = Number(number) - 1;
    if (kind === "48v") {
      const on = ctlValue(`/input/${src}/48v`);
      const inst = slug === "ff802" ? ctlValue(`/input/${src}/instrument`) : null;
      if (on === null || on === undefined) return { lit: false, why: `${label}: not reported` };
      if (on !== 1 && inst === 1) return { lit: true, why: `channel ${number}: instrument` };
      return { lit: on === 1, why: `${label} ${on === 1 ? "on" : "off"}` };
    }
    const lv = meterValues(`in/${src}`);
    const db = lv.length ? Math.max(...lv) : MIN_DB;
    const lit = kind === "clip" ? db >= 0 : db > -60;
    return { lit, why: `${label}: ${lit ? `${db.toFixed(1)} dB` : "off"}` };
  }
  if (id.startsWith("host-")) {
    const up = rigHostUp(slug);
    if (id === "host-err") return { lit: !up, why: up ? "host connected" : "no host connection" };
    if (up && RIG_INTERFACES[slug].host.length > 1) {
      return { lit: false, why: `${label}: a host is connected, by which link is not reported` };
    }
    return { lit: up, why: up ? "host connected" : "no host connection" };
  }
  if (slug === "ufx" && id === "lock-madi") {
    // MIDI embedded in MADI only arrives over a locked input.
    const port = (state.madi?.devices || []).map((d) => d.port_name || "").find((n) => /port\s*[34]/i.test(n));
    if (port) return { lit: true, why: `MADI: locked, a converter answers over it on ${rigPortName(port)}` };
  }
  return { lit: false, why: `${label}: not reported` };
}
/* A converter's lamps, as its own dump gives them. The signal lamps are not in
 * the dump and come from its levels. */
function converterLamp(scan, id, label) {
  const sig = /^sig-(\d+)$/.exec(id);
  if (sig) {
    const lv = meterValues(`madi/${scan?.model_id}/${scan?.device_id}/ad/${Number(sig[1]) - 1}`);
    const db = lv.length ? Math.max(...lv) : null;
    return { lit: db !== null && db > -60, why: `${label}: ${db === null ? "not reported" : formatDB(db)}` };
  }
  const got = scan?.report?.panel?.[id];
  if (!got) return { lit: false, why: `${label}: not reported` };
  return { lit: got !== "off", flash: got === "flash", why: `${label}: ${got === "flash" ? "flashing" : got}` };
}
const RIG_LEDS = {
  /* The status lamps along the bottom of the ADI-6432, plus its matrix.
   * Only lamps the dump can drive are here - there is no ERROR field in it,
   * so the ERROR lamps in each group are absent rather than drawn dark,
   * which would be a claim that there is no error. */
  adi6432: (st) => {
    if (!st) return [];
    const on = [];
    // Every lamp, lit or not. These are RME press photographs and a press
    // photograph has the whole panel lit at once, so drawing only what is
    // on leaves every lamp RMEdiy reports as OFF still glowing underneath -
    // the panel then claims a clock source this unit is not using, and the
    // one lamp genuinely on has nothing to set it apart.
    const led = (x, y, lit, tone, why) =>
      on.push({ x, y, tone, lit: !!lit, why: lit ? why : `${why}: off` });
    on.push(...adi6432MatrixLeds(st));
    // MADI INPUT: which socket, and what the stream looks like
    led(0.1221, 0.6820, st.madi_input === "BNC", "green", "MADI input: BNC");
    led(0.1221, 0.7376, st.madi_input === "Optical", "green", "MADI input: optical");
    led(0.1694, 0.7376, st.madi_in_64ch, "green", "MADI in: 64 channel");
    led(0.1694, 0.7938, st.madi_in_96k_frame, "amber", "MADI in: 96k frame");
    /* The STATE columns. These were left undrawn, so each showed whatever
     * the press photograph had lit - which included a bright red ERROR on
     * WORD INPUT, on a unit reporting no error at all. A false alarm is the
     * worst thing a status panel can show, so every lamp in these columns
     * is drawn even where the dump has no field for it: an ERROR we cannot
     * read is knocked back and says so, which suppresses the photograph's
     * claim without making one of our own. */
    /* An ERROR lamp is about the input the unit is *using*. A desk with
     * nothing in its word clock socket is not in error, it simply is not
     * clocked from word clock - and `!word_lock` alone said it was, which
     * put a bright red ERROR on a healthy unit. That is the same false
     * alarm this block was written to remove, arriving by the other door.
     * So a missing lock is only an error on the input the clock section
     * has selected. */
    const ref = String(st.clock_source || "");
    led(0.1694, 0.6820, ref === "MADI" && st.madi_lock === false, "red",
      "MADI in: no lock on the selected clock source");
    led(0.2270, 0.6820, false, "red", "AES in error: not reported");
    led(0.2270, 0.7376, st.aes_in_192k, "amber", "AES in: quad speed");
    led(0.2270, 0.7938, st.aes_in_96k, "amber", "AES in: double speed");
    led(0.2998, 0.6820, ref.startsWith("Word") && !st.word_lock, "red",
      "word clock: selected as the clock source, no lock");
    led(0.2998, 0.7376, st.word_192k, "amber", "word clock: quad speed");
    led(0.2998, 0.7938, st.word_96k, "amber", "word clock: double speed");
    // CLOCK SECTION
    /* The clock section is three choices, not five lamps.
     *
     * AES or MADI says which digital input is the reference; INPUT, WCK or
     * INT says where the clock comes from; 48 or 44.1 is the internal rate
     * when it is internal. The first version compared clock_source against
     * "Input", "Word" and "Internal" - none of which it ever reports, since
     * the values are "Word clock" and "Internal 48 kHz" - so three of the
     * five were dark whatever the unit said, and 48 and 44.1 were not drawn
     * at all, which left the photograph's own lamps showing: both rates lit
     * at once, which the hardware cannot do. */
    const clk = String(st.clock_source || "");
    const internal = clk.startsWith("Internal");
    const fromInput = clk === "AES" || clk === "MADI";
    led(0.3611, 0.6820, clk === "AES", "green", "clock reference: AES");
    led(0.3611, 0.7376, clk === "MADI", "green", "clock reference: MADI");
    led(0.3980, 0.6820, fromInput, "green", "clock: from a digital input");
    led(0.3980, 0.7376, clk.startsWith("Word"), "green", "clock: word clock");
    led(0.3980, 0.7938, internal, "green", "clock: internal");
    led(0.4530, 0.6820, internal && clk.includes("48"), "green",
      "internal rate: 48 kHz");
    led(0.4530, 0.7376, internal && clk.includes("44.1"), "green",
      "internal rate: 44.1 kHz");
    led(0.4912, 0.6820, st.clock_range === "Quad Speed", "amber", "quad speed");
    led(0.4912, 0.7376, st.clock_range === "Double Speed", "amber", "double speed");
    // MADI OUTPUT
    led(0.5493, 0.6820, st.madi_frame === "96k", "green", "MADI out: 96k frame");
    led(0.5493, 0.7376, st.madi_frame === "48k", "green", "MADI out: 48k frame");
    led(0.5939, 0.6820, st.madi_format === "64ch", "green", "MADI out: 64 channel");
    led(0.5939, 0.7376, st.madi_format === "56ch", "green", "MADI out: 56 channel");
    // REMOTE, MIDI INPUT, COM, LOCK KEYS
    led(0.6530, 0.6820, st.midi_remote === "DIN", "green", "remote: DIN");
    led(0.6530, 0.7376, st.midi_remote === "MADI", "green", "remote: MADI");
    led(0.7143, 0.6820, st.midi_in_din, "green", "MIDI in: DIN");
    led(0.7143, 0.7376, st.midi_in_madi, "green", "MIDI in: MADI");
    led(0.7773, 0.6820, st.com_rx, "amber", "COM: RX");
    led(0.7773, 0.7376, st.com_tx, "amber", "COM: TX");
    led(0.8386, 0.7093, st.lock_keys, "red", "keys locked");
    return on;
  },

  adi8qs: (s, madi) => {
    if (!s) return [];
    const on = [];
    on.push(...adi8qsDigitalInLeds(s));
    on.push(...adi8qsMeterLeds(madi, s));
    // Every lamp, lit or not. These are RME press photographs and a press
    // photograph has the whole panel lit at once, so drawing only what is
    // on leaves every lamp RMEdiy reports as OFF still glowing underneath -
    // the panel then claims a clock source this unit is not using, and the
    // one lamp genuinely on has nothing to set it apart.
    const led = (x, y, lit, tone, why) =>
      on.push({ x, y, tone, lit: !!lit, why: lit ? why : `${why}: off` });

    // CLOCK - exactly one of six, from clock_source.
    const clk = s.clock_source;
    led(0.4746, 0.4651, clk === "Option card", "green", "clock: Option card");
    led(0.4746, 0.5795, clk === "AES", "green", "clock: AES");
    led(0.4746, 0.6938, clk === "ADAT", "green", "clock: ADAT");
    led(0.5061, 0.4651, clk === "Word clock", "green", "clock: word clock");
    led(0.5061, 0.5775, clk === "Internal 48 kHz", "green", "clock: internal 48 kHz");
    led(0.5061, 0.6938, clk === "Internal 44.1 kHz", "green", "clock: internal 44.1 kHz");

    // STATE - lit only above single speed, which is what the panel does.
    led(0.5593, 0.4651, s.clock_range === "Quad Speed", "amber", "quad speed");
    led(0.5593, 0.5814, s.clock_range === "Double Speed", "amber", "double speed");

    // INPUT reference, and DIG when the analog inputs are off.
    const ain = s.analog_input;
    led(0.1229, 0.3915, ain === "+24 dBu", "green", "input +24 dBu");
    led(0.1229, 0.5039, ain === "+19 dBu", "green", "input +19 dBu");
    led(0.1229, 0.6202, ain === "+13 dBu", "green", "input +13 dBu");
    led(0.1229, 0.7364, ain === "+4 dBu", "green", "input +4 dBu");
    led(0.1489, 0.3915, ain === "Digital input", "green", "input: digital");

    /* LIMITER. The analogue lamp is blue on this panel, not amber - it is
     * the one lamp on either unit that is not in the green/amber/red
     * family, and drawing it amber left a blue ring showing round it. */
    const lim = s.limiter || "";
    led(0.1896, 0.4651, lim.includes("Analog"), "blue", `limiter: ${lim}`);
    led(0.1896, 0.5814, lim.includes("Digital") || lim === "Analog + digital",
      "amber", `limiter: ${lim}`);

    /* METER and REMOTE.
     *
     * Peak hold is in the dump - Off, Auto reset, Manual or Reset - so the
     * PH block is read rather than left to the photograph, and GR AUTO is
     * Setup 4's display mode. The three REMOTE lamps are not: nothing in the parameter
     * dump says which remote source the unit is listening to, which is
     * awkward because that setting is the whole reason this unit answers
     * at all (it has to be OPTN alone). They are still drawn, knocked back
     * and labelled "not reported", because the press photograph has
     * some of them lit and leaving them uncovered would have the page
     * assert a setting nobody read. An unknown shown as unknown is the
     * only honest option. */
    const ph = s.peak_hold || "";
    led(0.3854, 0.4651, ph && ph !== "Off", "green", `peak hold: ${ph || "not reported"}`);
    led(0.3854, 0.5775, ph === "Auto reset", "green", "peak hold: auto reset");
    led(0.3502, 0.4651, s.gr_auto === true, "green", `gain-reduction meter, auto: ${s.gr_auto ? "on" : "off"}`);
    led(0.4268, 0.4651, false, "green", "remote: MIDI: not reported");
    led(0.4271, 0.5775, false, "green", "remote: Option card: not reported");

    // OUTPUT reference
    const aout = s.analog_output;
    led(0.8311, 0.3915, aout === "+24 dBu", "green", "output +24 dBu");
    led(0.8311, 0.5078, aout === "+19 dBu", "green", "output +19 dBu");
    led(0.8311, 0.6202, aout === "+13 dBu", "green", "output +13 dBu");
    led(0.8311, 0.7364, aout === "+4 dBu", "green", "output +4 dBu");
    return on;
  },
};
/* What an unlit lamp looks like is a property of the photograph.
 *
 * One flat off-colour cannot serve both units. The ADI-8 QS was shot under
 * enough light that its dark lamps read as a visible forest green
 * (#21602b) and its unlit amber and blue ones as plain grey; the ADI-6432
 * was shot darker, so an unlit green there is nearly black (#002806) and
 * an unlit amber is olive. Drawing the QS's lamps in the 6432's near-black
 * put a row of holes next to the photograph's own off lamps, which is what
 * "the unlit ones look off" meant: the reference is the lamps already in
 * that same picture, and nothing else.
 *
 * The diameter is measured the same way, by tools/portfind, because a disc
 * narrower than the lamp underneath leaves a bright ring of the
 * photograph's own glow around an off lamp - which reads as half-lit.
 * `off` is drawn 1.2x oversize with a feathered rim for the same reason:
 * it has to cover the glow, and a hard edge at that size would be a
 * visible disc of its own. */
// `off` is what tools/portfind/lamps-off.mjs paints an unlit lamp with, a dark
// tint of its own colour, and `offDark` the same inside a black window.
const RIG_LED_STYLE = {
  adi6432: {
    size: 0.0071,
    off: { green: "#002806", amber: "#8d881b", red: "#55201e", blue: "#1b3a52" },
    offDark: "#070714",
  },
  adi8qs: {
    size: 0.0064,
    /* Sampled off this photograph's own unlit lamps and then taken down
       to about 60% of that. The sampled #21602b is right beside the
       picture's lamps at 4x and wrong at the size the page actually draws
       them: a flat disc of mid-green with no specular highlight reads as
       a lamp dimly on, and four unlocked AES ports looked locked. The
       photograph's lamp has shading to tell you it is dark; a disc has
       only its value. */
    off: { green: "#153c1b", amber: "#3b3c3a", red: "#3b3331", blue: "#2f3a40" },
    offDark: "#080605",
  },
};
// The state a model's lamps are driven from. Kept separate from the table
// above so a model whose photograph has no mapping yet simply draws nothing.
function rigLedsFor(slug, madi) {
  const table = RIG_PANELS[slug]?.lamps;
  if (table) {
    return table.at.map(([id, x, y, tone, label, off]) => ({
      id, x, y, tone, off,
      ...(RIG_INTERFACES[slug] ? interfaceLamp(slug, id, label) : converterLamp(madi, id, label)),
    }));
  }
  const fn = RIG_LEDS[slug];
  if (!fn) return [];
  const lamps = slug === "adi8qs" ? fn(madi?.state_8qs, madi) : fn(madi?.state);
  // These two list every lamp in a fixed order, so its place is its id. A lamp
  // without one is drawn once and never refreshed.
  return lamps.map((l, i) => ({ id: `lamp-${i}`, ...l }));
}
/* Re-read every socket marker's state on the frame, in place.
 *
 * The tones were decided in renderRig and then left alone, and renderRig
 * runs on the device poll and on a toolbar click - so a marker whose
 * reading is a live meter was a snapshot from up to several seconds ago
 * and only moved when something else happened to rebuild the page. On
 * the ADI-2, whose markers hang off the SysEx dump, that meant turning
 * Show connections on and seeing nothing change until a poll landed.
 *
 * Rebuilding the cards every frame is not the answer - the comment on
 * the delegated click listener says why - so this walks the markers that
 * are already there and writes the three attributes that can move. A
 * marker that drops to "unknown" is hidden rather than removed, so the
 * set of nodes stays put and nothing relayouts. */
function refreshRigTones() {
  if (!state.rigConns) return;
  for (const dot of $$("#rig-chain .rig-port")) {
    const slug = dot.dataset.slug;
    const port = (RIG_PORTS[slug] || []).find((x) => x.id === dot.dataset.port);
    if (!port) continue;
    const { state: tone, why } =
      rigPortState(slug, port, rigDeviceFor(slug), rigScanFor(slug));
    if (tone === "unknown") { dot.hidden = true; continue; }
    dot.hidden = false;
    if (dot.dataset.tone !== tone) dot.dataset.tone = tone;
    const label = `${port.label}${why ? ` - ${why}` : ""}`;
    if (dot.title !== label) dot.title = label;
    const has = rigSocketKnown(slug, port.id) ? "1" : "";
    if ((dot.dataset.has || "") !== has) {
      if (has) dot.dataset.has = "1";
      else dot.removeAttribute("data-has");
    }
  }
  refreshRigInfo();
}
/* The front lamps, from the reading that is in now. Some of them are meters,
 * so this runs with every meter frame and not with the sockets above. */
let rigLampsFrame = null;
/* A converter's settings changed. The lamps follow at once; the page around
 * them only while it is the one on screen. */
function madiChanged() {
  rigLampsFrame = null;
  state.dirty.overview = true;
  if (state.view === "hardware") renderRig();
}
function refreshRigLamps() {
  if (!state.rigConns || rigLampsFrame === state.meters) return;
  rigLampsFrame = state.meters;
  updatePanelLamps($$("#rig-chain .rig-led[data-lamp]"));
}
function updatePanelLamps(elements) {
  const lamps = new Map();
  for (const el of elements) {
    const { slug, lamp } = el.dataset;
    if (!lamps.has(slug)) {
      lamps.set(slug, new Map(rigLedsFor(slug, rigScanFor(slug)).map((l) => [l.id, l])));
    }
    const l = lamps.get(slug).get(lamp);
    if (!l) continue;
    const lit = l.lit ? "1" : "0";
    if (el.dataset.lit !== lit) el.dataset.lit = lit;
    if (!!el.dataset.flash !== !!l.flash) {
      if (l.flash) el.dataset.flash = "1"; else delete el.dataset.flash;
    }
    if (el.title !== l.why) el.title = l.why;
  }
}
/* Lock and routing change over seconds, so twice a second is plenty. */
let rigTonesAt = 0;
function refreshRigTonesNow(now) {
  if (now - rigTonesAt < 500) return;
  rigTonesAt = now;
  refreshRigTones();
}
function paintRigMeters(now) {
  dropDetachedRigMeters();
  for (const m of rigMeters) {
    /* A canvas may name its own face. The ADI-8 QS reports eight bands
     * rather than a level, so its meters are drawn as the converter's own
     * ladder whatever face the rest of the console is set to - a style is
     * a display choice, and this is what the hardware sends. */
    paintMeterCells(now, m.canvas, m.cells, m.style || state.meterStyle,
      { forceCols: 1, minWidth: 180, fallbackWidth: 300, fillHeight: m.fill || 0 });
  }
}
