/* The lamps on the pictured devices. */

/* What each lamp on a pictured panel is doing, by the lamp's id on that panel's
 * map (panel-map.js). Only what a unit reports lights a lamp: one nothing
 * reports is dark and says so. */

/* The ADI-6432's input state matrix: AES sync, AES audio, MADI sync and MADI
 * audio. A lamp is a pair of channels, so 32 of them cover 64. MADI sync is one
 * lamp, because the unit reports one state for the whole stream. */
function adi6432MatrixLeds(st, on, led) {
  led.sync("madi-sync", st.madi_lock ?? st.madi_sync, st.madi_sync, "MADI sync");
  (st.aes_sync || []).slice(0, 32).forEach((sync, i) =>
    led.sync(`aes-sync-${i + 1}`, st.aes_lock?.[i] ?? sync, sync, `AES ${i * 2 + 1}/${i * 2 + 2}`));
  for (const [row, label] of [["aes_audio", "AES audio"], ["madi_audio", "MADI audio"]]) {
    (st[row] || []).slice(0, 32).forEach((lit, i) => {
      on[`${row.replace("_", "-")}-${i + 1}`] = { lit: !!lit, why: `${label} ${i * 2 + 1}/${i * 2 + 2}${lit ? "" : ": none"}` };
    });
  }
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
function adi8qsDigitalInLeds(s, led) {
  for (let i = 0; i < 4; i++) led.sync(`in-aes-${i + 1}`, s.aes_lock?.[i], s.aes_sync?.[i], `AES ${i + 1}`);
  for (const n of [1, 2]) led.sync(`in-adat-${n}`, s[`adat${n}_lock`], s[`adat${n}_sync`], `ADAT ${n}`);
  led.sync("in-optn", s.option_lock, s.option_sync, "Option card");
  // Digital patch mode uses all of them at once: a lamp is steady with a valid
  // signal and flashes without one (manual, 9.16).
  if (!s.patch?.length) return;
  for (const id of Object.keys(led.on).filter((k) => k.startsWith("in-"))) {
    if (!led.on[id].lit) led(id, true, `${led.on[id].why}, wanted by the digital patch`, true);
  }
}
/* The unit's two meters: INPUT STATE on the left, OUTPUT STATE on the right.
 * Eight columns of seven lamps, and the scale printed beside them is the
 * eight-step ladder the level byte encodes, so this is the unit's own meter
 * and not an approximation. */
const ADI8QS_STEPS = ["-60", "-30", "-12", "-6", "-3", "-1", "over"];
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
  const unit = madiKeyOf(madi);
  const out = {};
  for (const [side, name] of [["ad", "In"], ["da", "Out"]]) {
    for (let ch = 0; ch < 8; ch++) {
      const values = meterValues(`madi/${unit}/${side}/${ch}`);
      const step = values.length ? adi8qsStep(Math.max(...values)) : 0;
      const held = adi8qsHold(`${unit}/${side}/${ch}`, step, s.peak_hold, now);
      const gr = side === "ad" && s.gr_auto
        ? adi8qsGRLamps(state.meters[`madi/${unit}/gr/${ch}`]) : 0;
      ADI8QS_STEPS.forEach((label, i) => {
        out[`meter-${side}-${ch + 1}-${i + 1}`] = {
          lit: gr ? i + 1 > 7 - gr : step > i || held === i + 1,
          why: `${name} ${ch + 1} ${gr ? "gain reduction" : label}`,
        };
      });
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
  const channel = /^(sig|clip|48v|trs)-(\d+)$/.exec(id);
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
    if (kind === "trs") {
      const inst = ctlValue(`/input/${src}/instrument`);
      return { lit: inst === 1, why: `${label}: ${inst === null || inst === undefined ? "not reported" : inst === 1 ? "in use" : "off"}` };
    }
    const lv = meterValues(`in/${src}`);
    const db = lv.length ? Math.max(...lv) : NO_LEVEL;
    const lit = kind === "clip" ? db >= 0 : db > -60;
    // The UFX+ has one lamp for both: green for signal, red for overload.
    const over = slug === "ufx" && kind === "sig" && db >= 0;
    return { lit, ...(over && { tone: "red" }), why: `${label}: ${lit ? `${db.toFixed(1)} dB${over ? ", overload" : ""}` : "off"}` };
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
    const lv = meterValues(`madi/${madiKeyOf(scan)}/ad/${Number(sig[1]) - 1}`);
    const db = lv.length ? Math.max(...lv) : null;
    const over = db !== null && db >= 0; // one lamp in two colours, manual 8.1
    return { lit: db !== null && db > -60, ...(over && { tone: "red" }), why: `${label}: ${db === null ? "not reported" : formatDB(db)}` };
  }
  const got = scan?.report?.panel?.[id];
  if (!got) return { lit: false, why: `${label}: not reported` };
  return { lit: got !== "off", flash: got === "flash", why: `${label}: ${got === "flash" ? "flashing" : got}` };
}
/* Collects a unit's lamps. A flashing lamp is lit too. */
function lampSet() {
  const on = {};
  const led = (id, lit, why, flash) => {
    on[id] = { lit: !!(lit || flash), flash: !!flash, why: lit || flash || /not reported/.test(why) ? why : `${why}: off` };
  };
  // Every RME converter does these two alike: a clock lamp flashes while its
  // source is missing, a sync lamp while its input is locked and not in sync.
  led.clock = (id, chosen, lock, why) => led(id, chosen, chosen && !lock ? `${why}, no valid signal` : why, chosen && !lock);
  led.sync = (id, lock, sync, name) => {
    led(id, lock, name, lock && !sync);
    on[id].why = `${name}: ${lock ? (sync ? "locked and synced" : "locked, NOT synced") : "no lock"}`;
  };
  led.on = on;
  return { on, led };
}
const RIG_LEDS = {
  /* The ADI-6432, by chapters 4.1, 8 and 9.1 of its manual. */
  adi6432: (st) => {
    if (!st) return {};
    const { on, led } = lampSet();
    adi6432MatrixLeds(st, on, led);
    // MADI INPUT: which socket, and what the stream looks like
    // In redundancy mode the chosen input flashes and the one in use is steady.
    for (const [id, name] of [["in-bnc", "BNC"], ["in-opt", "Optical"]]) {
      const chosen = st.madi_input === name;
      led(id, chosen !== !!st.redundancy, `MADI input: ${name}${st.redundancy ? (chosen ? ", failed" : ", in use instead") : ""}`,
        chosen && st.redundancy);
    }
    led("in-64ch", st.madi_in_64ch, "MADI in: 64 channel");
    led("in-96k", st.madi_in_96k_frame, "MADI in: 96k frame");
    /* MADI and AES INPUT show ERROR while no valid signal is there, whatever
     * the clock is. The word clock lamps work only while it is the clock. */
    const clk = String(st.clock_source || "");
    const word = clk.startsWith("Word");
    const aes = (st.aes_lock || []).some(Boolean);
    led("in-error", st.madi_lock === false, "MADI in: no valid signal");
    led("aes-error", st.aes_lock && !aes, "AES in: no valid signal on any input");
    led("aes-qs", st.aes_in_192k, "AES in: quad speed");
    led("aes-ds", st.aes_in_96k, "AES in: double speed");
    led("word-error", word && !st.word_lock, "word clock: no valid signal");
    led("word-qs", word && st.word_192k, "word clock: quad speed");
    led("word-ds", word && st.word_96k, "word clock: double speed");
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
    const internal = clk.startsWith("Internal");
    const fromInput = clk === "AES" || clk === "MADI";
    led.clock("clock-aes", clk === "AES", aes, "clock reference: AES");
    led.clock("clock-madi", clk === "MADI", st.madi_lock, "clock reference: MADI");
    led("clock-input", fromInput, "clock: from a digital input");
    led.clock("clock-wck", word, st.word_lock, "clock: word clock");
    led("clock-int", internal, "clock: internal");
    led("clock-48", internal && clk.includes("48"), "internal rate: 48 kHz");
    led("clock-441", internal && clk.includes("44.1"), "internal rate: 44.1 kHz");
    led("speed-qs", st.clock_range === "Quad Speed", "quad speed");
    led("speed-ds", st.clock_range === "Double Speed", "double speed");
    // MADI OUTPUT
    led("frame-96k", st.madi_frame === "96k", "MADI out: 96k frame");
    led("frame-48k", st.madi_frame === "48k", "MADI out: 48k frame");
    led("format-64", st.madi_format === "64ch", "MADI out: 64 channel");
    led("format-56", st.madi_format === "56ch", "MADI out: 56 channel");
    // REMOTE, MIDI INPUT, COM, LOCK KEYS
    led("remote-din", st.midi_remote === "DIN", "remote: DIN");
    led("remote-madi", st.midi_remote === "MADI", "remote: MADI");
    led("midi-din", st.midi_in_din, "MIDI in: DIN");
    led("midi-madi", st.midi_in_madi, "MIDI in: MADI");
    led("com-rx", st.com_rx, "COM: RX");
    led("com-tx", st.com_tx, "COM: TX");
    led("lock-keys", st.lock_keys, "keys locked");
    return on;
  },

  adi8qs: (s, madi) => {
    if (!s) return {};
    const { on, led } = lampSet();
    Object.assign(on, adi8qsMeterLeds(madi, s));
    adi8qsDigitalInLeds(s, led);

    // CLOCK - exactly one of six, from clock_source.
    const clk = s.clock_source;
    led.clock("clock-optn", clk === "Option card", s.option_lock, "clock: Option card");
    led.clock("clock-aes", clk === "AES", (s.aes_lock || []).some(Boolean), "clock: AES");
    led.clock("clock-adat", clk === "ADAT", s.adat1_lock || s.adat2_lock, "clock: ADAT");
    led.clock("clock-wck", clk === "Word clock", s.word_lock, "clock: word clock");
    led("clock-48", clk === "Internal 48 kHz", "clock: internal 48 kHz");
    led("clock-441", clk === "Internal 44.1 kHz", "clock: internal 44.1 kHz");

    // STATE - lit only above single speed, which is what the panel does.
    led("speed-qs", s.clock_range === "Quad Speed", "quad speed");
    led("speed-ds", s.clock_range === "Double Speed", "double speed");

    // INPUT reference, and DIG when the analog inputs are off.
    const ain = s.analog_input;
    led("level-in-24", ain === "+24 dBu", "input +24 dBu");
    led("level-in-19", ain === "+19 dBu", "input +19 dBu");
    led("level-in-13", ain === "+13 dBu", "input +13 dBu");
    led("level-in-4", ain === "+4 dBu", "input +4 dBu");
    led("level-in-dig", ain === "Digital input", "input: digital");

    /* LIMITER. The analogue lamp is blue on this panel, not amber - it is
     * the one lamp on either unit that is not in the green/amber/red
     * family, and drawing it amber left a blue ring showing round it. */
    const lim = s.limiter || "";
    led("limiter-ana", lim.includes("Analog"), `limiter: ${lim}`);
    led("limiter-dig", lim.includes("Digital") || lim === "Analog + digital", `limiter: ${lim}`);

    /* METER and REMOTE.
     *
     * Peak hold is in the dump - Off, Auto reset, Manual or Reset - so the
     * PH block is read rather than left to the photograph, and GR AUTO is
     * Setup 4's display mode. REMOTE is not in the dump. remoteOnOptn says
     * what can be known of it. */
    const ph = s.peak_hold || "";
    // Two modes, one lamp each (manual, 8.4): ON holds for good, AR for 3 seconds.
    led("hold-on", ph === "Manual", `peak hold: ${ph || "not reported"}`);
    led("hold-ar", ph === "Auto reset", "peak hold: auto reset");
    led("gr-auto", s.gr_auto === true, `gain-reduction meter, auto: ${s.gr_auto ? "on" : "off"}`);
    const optn = remoteOnOptn("adi8qs");
    led("remote-optn", optn, optn ? "remote: OPTN. Not reported, but the unit answers requests that reach it over MADI"
      : "remote: OPTN: not reported");
    led("remote-midi", false, optn ? "remote: MIDI" : "remote: MIDI: not reported");

    // OUTPUT reference
    const aout = s.analog_output;
    led("level-out-24", aout === "+24 dBu", "output +24 dBu");
    // Manual 11.2: +24 lights both, because the TRS sockets stay at +19.
    led("level-out-19", aout === "+19 dBu" || aout === "+24 dBu",
      aout === "+24 dBu" ? "output +19 dBu on the TRS sockets, +24 dBu on the D-sub" : "output +19 dBu");
    led("level-out-13", aout === "+13 dBu", "output +13 dBu");
    led("level-out-4", aout === "+4 dBu", "output +4 dBu");
    return on;
  },
};
/* Whether a unit has REMOTE on OPTN. The ADI-8 QS, Micstasy and DMC-842 do not
 * report that key, but they take requests only from the source chosen there
 * (ADI-8 QS manual, 10.2), and over MADI only with OPTN alone. So a unit that
 * keeps answering over MADI is on OPTN. */
function remoteOnOptn(slug) {
  return Boolean(rigDeviceFor(slug)?.online)
    && rigTransport(rigScanFor(slug), state.madi?.devices).over === "MADI";
}
/* Every lamp on a unit's map, with what it is doing. */
function rigLedsFor(slug, madi) {
  if (rigDeviceFor(slug)?.online === false && !RIG_INTERFACES[slug]) {
    return (RIG_PANELS[slug]?.lamps || []).map((lamp) => ({ ...lamp, lit: false, why: `${lamp.label}: the unit does not answer` }));
  }
  const own = RIG_LEDS[slug]?.(slug === "adi8qs" ? madi?.state_8qs : madi?.state, madi);
  return (RIG_PANELS[slug]?.lamps || []).map((lamp) => {
    const { id, label } = lamp;
    if (own) return { ...lamp, ...(own[id] || { lit: false, why: `${label}: not reported` }) };
    if (id === "remote-optn" && remoteOnOptn(slug)) {
      return { ...lamp, lit: true, why: "OPTN, because the unit answers over MADI; the key itself is not reported" };
    }
    return { ...lamp, ...(RIG_INTERFACES[slug] ? interfaceLamp(slug, id, label) : converterLamp(madi, id, label)) };
  });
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
  refreshRigMarks($$("#rig-chain .rig-port"));
  refreshRigInfo();
}
function refreshRigMarks(dots) {
  for (const dot of dots) {
    const slug = dot.dataset.slug;
    const port = (RIG_PORTS[slug] || []).find((x) => x.id === dot.dataset.port);
    if (!port) continue;
    const { state: tone, why } =
      forRigUnit(dot.dataset.unit, () => rigMark(slug, port, rigDeviceFor(slug), rigScanFor(slug)));
    if (tone === "unknown") { dot.hidden = true; continue; }
    dot.hidden = false;
    if (dot.dataset.tone !== tone) dot.dataset.tone = tone;
    const label = [`${port.label}${why ? ` - ${why}` : ""}`, ...cablesAt(slug, port.id).map((c) => `cable ${c}, noted by you`)].join("\n");
    if (dot.title !== label) dot.title = label;
    const has = forRigUnit(dot.dataset.unit, () => rigSocketKnown(slug, port.id)) ? "1" : "";
    if ((dot.dataset.has || "") !== has) {
      if (has) dot.dataset.has = "1";
      else dot.removeAttribute("data-has");
    }
  }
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
  if (rigLampsFrame === state.meters) return;
  rigLampsFrame = state.meters;
  updatePanelLamps($$("#rig-chain .rig-led[data-lamp]"));
}
function updatePanelLamps(elements) {
  const lamps = new Map();
  for (const el of elements) {
    const { slug, unit, lamp } = el.dataset;
    if (!lamps.has(unit)) {
      lamps.set(unit, forRigUnit(unit, () => new Map(rigLedsFor(slug, rigScanFor(slug)).map((l) => [l.id, l]))));
    }
    const l = lamps.get(unit).get(lamp);
    if (!l) continue;
    const lit = l.lit ? "1" : "0";
    if (el.dataset.lit !== lit) el.dataset.lit = lit;
    if (!!el.dataset.flash !== !!l.flash) {
      if (l.flash) el.dataset.flash = "1"; else delete el.dataset.flash;
    }
    if (el.dataset.tone !== l.tone) el.dataset.tone = l.tone;
    const title = el.firstElementChild;
    if (title.textContent !== l.why) title.textContent = l.why;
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
