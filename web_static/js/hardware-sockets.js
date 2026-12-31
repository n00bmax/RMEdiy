/* What each socket on a pictured device is known to be doing. */

/* The label on the line between a host and a converter. Every clause is
 * something a unit actually reported; a socket type appears only when the
 * unit names it, and the line reads "socket not reported" rather than
 * picking one when it does not. */
function rigLinkText(scan, allScans) {
  const s = scan?.state;
  const t = rigTransport(scan, allScans);
  const bits = [];

  if (t.over === "MADI") bits.push("MIDI over MADI, on the channel 56 user bit");
  else if (t.over === "DIN") bits.push("MIDI over a DIN cable");
  else bits.push("MIDI, carrier not reported");

  if (s?.active_input) {
    bits.push(`${s.active_input === "Optical" ? "optical" : "coaxial"} input (the unit reports it)`);
  } else if (t.over === "MADI") {
    bits.push("socket not reported");
  }

  if (scan?.port_name) bits.push(rigPortName(scan.port_name));

  // Lock is only known for a unit that reports it. No report is not "dead".
  const lock = s ? s.madi_lock : scan?.state_8qs?.option_lock;
  const tone = lock === undefined ? null : lock ? "live" : "dead";
  return [t.over === "MADI" ? "MADI" : "MIDI", bits.join(" \u00b7 "), tone];
}
/* Whether a converter is reached over MADI or over a DIN cable, and on what
 * evidence. The port number is not evidence: ScanMADI sweeps every RME port,
 * DIN ones included, so "answered on Midi Port 3" says nothing by itself.
 *
 * Two things do. A unit that reports its own remote source, as the ADI-6432
 * does, settles its own case. And a unit that cannot
 * report it, like the ADI-8 QS, is still settled if another unit on the same
 * MIDI port says that port carries MADI-embedded MIDI, because one port
 * carries one transport.
 *
 * Anything else returns "unknown", which is the whole point: a label that
 * says optical when nobody measured optical is how today went. */
function rigTransport(scan, allScans) {
  if (!scan) return { over: null, why: "no scan for this unit" };
  const remoteOf = (s) => s.state?.midi_remote
    || s.report?.facts?.find((f) => f.name === "MIDI remote")?.value;
  const own = remoteOf(scan);
  if (own === "MADI") {
    return { over: "MADI", why: "the unit reports its remote source as MADI" };
  }
  if (own === "DIN") {
    return { over: "DIN", why: "the unit reports its remote source as the DIN sockets" };
  }
  const sibling = (allScans || []).find((o) =>
    o !== scan && o.port_name === scan.port_name && remoteOf(o) === "MADI");
  if (sibling) {
    return {
      over: "MADI",
      why: `${sibling.model} answers on the same port and reports MADI, and one port carries one transport`,
    };
  }
  return { over: null, why: "this unit does not report its remote source" };
}
/* The analogue outputs of an ADI-2 that its own switches keep silent, or "".
 * The unit shows this only as a message on its screen, so without it a socket
 * looks live and nothing comes out. */
function adiPhonesOff(portID, status) {
  if (portID !== "phones-12" || status.balanced) return "";
  return Number(adiNamed("Dual Phones", 12)?.value) === 0 ? "off until Dual Phones is on" : "";
}
function adiLineOff(status) {
  const is = (name) => Number(adiNamed(name, 12)?.value) === 1;
  // Only a Pro uses both converters for balanced phones. The ADI-2/4 does not.
  if (status.balanced && state.status.adi.id === 0x72) return "muted while the phones run balanced";
  const io = status.io;
  if (state.status.adi.id === 0x71) {
    // One converter: Line Out, Phones and IEM take turns.
    return (io.phones_1_plug || io.phones_2_plug) && adiNamed("Mute Line vs.", 12)?.value === "vs. Phones"
      ? "muted while phones are plugged in" : "";
  }
  // With a toggle set, the big knob decides, and which way it stands is not reported.
  if (adiNamed("Toggle Phones/Line", 12)?.value !== "OFF") return "";
  if (io.phones_2_plug && is("Mute Line vs. PH 3/4")) return "muted while phones 3/4 are plugged in";
  if (io.phones_1_plug && is("Dual Phones") && is("Mute Line vs. PH 1/2")) return "muted while phones 1/2 are plugged in";
  return "";
}
/* What each marked socket is doing, from what the unit reports. Returns
 * {state, why} so the title can say why a dot is lit, which matters when
 * the answer is "we cannot tell". */
/* The one test for "RMEdiy has something to show for this socket".
 *
 * There were two, and they disagreed. The marker asked
 * rigSocketChannels, which is TotalMix only, so every ADI-8 QS socket
 * came back empty and none of them got the pointer cursor - while the
 * panel knew better and opened the converter's own A/D meter anyway.
 * And the click handler asked nothing at all, so a socket with no
 * reading of any kind opened a panel whose entire content was "No
 * TotalMix channel is mapped to this socket", which is a sentence about
 * RMEdiy rather than about the rig. The mains inlet said it. */
/* The converter's own meter keys for a socket, in panel order.
 *
 * madi_levels publishes these as madi/<model>/<device>/<ad|da>/<n>,
 * model 65 being 0x41, the ADI-8 QS. The prefix was built inline in the
 * panel, which meant rigPortState could not see these meters at all and
 * marked every analogue socket on the unit "RMEdiy has no status for
 * this port" - so the eight sockets whose levels RMEdiy actually polls
 * were the eight it drew nothing on. */
function adi8qsMeterKeys(portID) {
  const sock = adi8qsLiveSocket(portID);
  if (!sock) return [];
  const unit = madiKeyOf(rigScanFor("adi8qs"));
  const keys = [];
  for (let i = sock.from; i < sock.from + sock.count; i += 1) {
    keys.push(`madi/${unit}/${sock.side}/${i}`);
  }
  return keys;
}
/* The channels a converter meters itself on a socket: {side, from, count}.
 * An input the unit says is not in use has none. */
function madiSocket(slug, portID) {
  if (slug === "adi8qs") return adi8qsLiveSocket(portID);
  const scan = rigScanFor(slug);
  if (!scan?.report || scan.report.sockets?.[portID]?.state === "idle") return null;
  let m = /^(in|inst|out)-(\d+)$/.exec(portID);
  let got = m && { side: m[1] === "out" ? "da" : "ad", from: Number(m[2]) - 1, count: 1 };
  m = /^dsub-(in|out)-(\d+)$/.exec(portID);
  if (m) got = { side: m[1] === "out" ? "da" : "ad", from: Number(m[2]) - 1, count: 8 };
  m = slug === "octamicxtc" && /^phones(\d)$/.exec(portID);
  if (m) got = { side: "da", from: (Number(m[1]) - 1) * 2, count: 2 };
  if (!got) return null;
  const key = `madi/${madiKeyOf(scan)}/${got.side}/${got.from}`;
  return state.meters?.[key] === undefined ? null : got;
}
function madiSocketKeys(slug, portID) {
  if (slug === "adi8qs") return adi8qsMeterKeys(portID);
  const sock = madiSocket(slug, portID);
  const scan = sock && rigScanFor(slug);
  return sock ? Array.from({ length: sock.count },
    (_, i) => `madi/${madiKeyOf(scan)}/${sock.side}/${sock.from + i}`) : [];
}
function rigSocketKnown(slug, portID) {
  return rigSocketChannels(slug, portID).length > 0 || madiSocket(slug, portID) !== null
    || rigSocketInfo(slug, portID) !== null;
}
/* What is known about a socket that has no meter: {why, rows}, or null. The
 * sentence is the one its mark carries, the rows are the settings and readings
 * that belong to that socket. */
function rigSocketInfo(slug, portID) {
  const port = (RIG_PORTS[slug] || []).find((x) => x.id === portID);
  if (!port) return null;
  const madi = rigScanFor(slug);
  const got = rigMark(slug, port, rigDeviceFor(slug), madi);
  if (got.state === "unknown" || !got.why) return null;
  const rows = slug === "adi2" || slug === "adi2dac" ? adiSocketRows(portID)
    : madi ? madiSocketRows(madi, portID) : [];
  return { why: got.why, rows };
}
/* A converter's own facts that are about this kind of socket. */
function madiSocketRows(madi, portID) {
  const about = /^madi/.test(portID) ? /madi|active input|format|redundancy|^lock$/i
    : /^word/.test(portID) ? /clock|word/i
    : /^midi/.test(portID) ? /remote/i
    : /^(in|inst|analog-in|dsub-in)/.test(portID) ? /analog in|limiter|trim/i
    : /^(out|analog-out|dsub-out)/.test(portID) ? /analog out|^level$/i
    : /^(aes|adat)/.test(portID) ? /digital|aes|adat/i : null;
  return about ? madiFacts(madi).filter(([name]) => about.test(name)) : [];
}
/* The settings and readings behind one ADI-2 socket. A name the connected
 * model does not have is left out. */
function adiSocketRows(portID) {
  const io = state.status?.adi?.device_status?.seen ? state.status.adi.device_status.io : null;
  const set = (address, names) => names.flatMap((name) => {
    const meta = (state.adiModel?.params?.[String(address)] || []).find((m) => m.name === name);
    const value = meta && displayValue(meta);
    return value === undefined ? [] : [[name, formatValue(meta, value)]];
  });
  const input = (name, i) => (!i?.lock ? [[name, "no lock"]] : [
    [name, { src: "locked, SRC on", synced: "locked and synced", unsteady: "sync drops out" }[i.sync_state] || "locked, not synced"],
    ...(i.rate ? [[`${name} rate`, i.rate]] : []),
    [`${name} format`, [adiInputKind(i), i.bits_24 && "24 bit", i.emphasis && "emphasis"].filter(Boolean).join(", ")],
  ]);
  const OUTPUT = ["Source", "Volume", "Mute", "Dim", "Ref Level", "Auto Ref Level", "Balance", "Mono", "Width",
    "Polarity", "Crossfeed", "DA Filter", "De-Emphasis", "Loudness Enable", "Lock Volume", "Loopback to USB"];
  const clock = io ? [["Clock", [io.clock, io.rate].filter(Boolean).join(", ")]] : [];

  if (/^out-/.test(portID)) {
    const rear = /^out-trs/.test(portID) && String(adiNamed("Rear TRS Source", 3)?.value ?? "").toLowerCase().startsWith("ph");
    const ref = !rear && adiNamed("Ref Level", 3)?.value;
    const note = /^out-trs/.test(portID) && ref === "+24 dBu" ? [["At these jacks", "+19 dBu, their highest level"]]
      : /^out-xlr/.test(portID) && ref && state.status.adi.id === 0x71 ? [["At the XLRs", "6 dB above the Ref Level"]] : [];
    return [...set(rear ? 9 : 3, OUTPUT), ...note, ...clock];
  }
  const phones = { "phones-12": 6, phones: 6, "phones-34": 9, iem: 9 }[portID];
  if (phones) return [...set(phones, OUTPUT), ...set(12, ["Dual Phones", "Bal. TRS Phones Mode"]), ...clock];
  if (portID === "in-l" || portID === "in-r") {
    return [...set(0, ["Ref Level", "Auto Ref Level", portID === "in-l" ? "Trim Gain Left" : "Trim Gain Right",
      "Phase Invert", "M/S-Proc", "AD Filter", "AD Conversion", "DC Filter"]), ...clock];
  }
  if (/^(spdif-.*in|aes3)$/.test(portID)) {
    const optical = io?.spdif_source === "Optical";
    return [
      ...(portID === "aes3" ? input("AES", io?.aes) : []),
      ...((portID === "aes3" || portID === "spdif-coax-in") === !optical ? input("SPDIF", io?.spdif) : []),
      ...set(12, ["SPDIF Input", "SRC Mode", "SRC Gain dig."]), ...clock];
  }
  if (portID === "spdif-out") return [...set(12, ["Digital Out Source", "Optical Out Source"]), ...clock];
  if (portID === "usb") {
    const a = state.status.adi;
    return [["MIDI ports", `in ${a.midi_port_in}, out ${a.midi_port_out}`], ["Last reply", rigAgo(a.last_update)],
      ...[[3, "Line Out"], [6, "Phones 1/2"], [9, "Phones 3/4"]].flatMap(([address, name]) =>
        set(address, ["Loopback to USB"]).map(([, value]) => [`${name} loopback`, value])), ...clock];
  }
  return clock;
}
function rigInfoHTML({ why, rows }) {
  return `<p class="hint">${esc(why.charAt(0).toUpperCase() + why.slice(1))}</p>`
    + rows.map(([name, value, tone]) => devField(name, value ?? "--", tone)).join("");
}
// Keeps the open panel's readings current without rebuilding it.
function refreshRigInfo() {
  const box = $("#rig-detail .rig-info");
  if (!box || !state.rigPort) return;
  const info = forRigUnit(state.rigPort.unit, () => rigSocketInfo(state.rigPort.slug, state.rigPort.id));
  const html = info ? rigInfoHTML(info) : "";
  if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
}
/* A converter looks at its word clock input only while that is its clock. */
function wordClockState(s) {
  if (!String(s.clock_source || "").startsWith("Word")) return { state: "unknown", why: "word clock is not the clock source" };
  return s.word_lock ? { state: "live", why: "the clock source, locked" }
    : { state: "idle", why: "the clock source, without a valid signal" };
}
/* The UFX+'s MIDI Port 3 is its optical MADI port and Port 4 the coaxial one
 * (manual, 21.4), so the port a converter answers on names the socket pair. */
function madiPortState(n, name) {
  const all = state.madi?.devices || [];
  const here = all.filter((d) => new RegExp(`Port ${n}\\b`).test(d.port_name || "") && rigTransport(d, all).over === "MADI");
  return here.length ? { state: "live", why: `${here.map((d) => d.model).join(" and ")} on MIDI Port ${n}, the ${name} MADI port` }
    : { state: "idle", why: `no converter answers on the ${name} MADI port` };
}
function rigPortState(slug, port, device, madi) {
  const s6432 = madi?.state;
  const s8qs = madi?.state_8qs;
  const out = /-out$/.test(port.id);
  // What a unit said before it stopped answering says nothing about now.
  if (device?.online === false && device.kind !== "totalmix") {
    return port.id === "usb" ? { state: "idle", why: "the unit does not answer" }
      : { state: "unknown", why: "the unit does not answer" };
  }

  /* A socket with TotalMix channels on it is never unknown.
   *
   * The note below is from when the only evidence about a UFX+ socket
   * was the shape of the rig around it, so 29 of its 32 sockets were
   * drawn as "RMEdiy cannot tell" and then dropped. That was true of the
   * cable - nothing reports whether one is plugged in - but not of the
   * socket: the desk says what channel comes out of it, what that
   * channel is called, what level it is at and what is feeding it. That
   * is more than enough to mark it and let it be clicked.
   *
   * Live means the channel is passing something, so the ring tracks
   * signal rather than cabling and never claims a cable is there. An
   * unmuted channel sitting silent is a candidate; a muted one is left
   * as a plain mark. */
  const chans = rigSocketChannels(slug, port.id);
  if (chans.length) {
    let best = -Infinity;
    let anyOpen = false;
    for (const ch of chans) {
      if (!ch.mute) anyOpen = true;
      best = Math.max(best, ...meterValues(ch.key));
    }
    // The right side of a pair has only a generated name, so a pair is named once.
    const all = signalCells(chans).map((c) => c.label);
    const names = all.slice(0, 3).join(", ") + (all.length > 3 ? ` and ${all.length - 3} more` : "");
    if (best > -60) {
      return { state: "live", why: `${names} - passing ${formatDB(best)}` };
    }
    if (anyOpen) return { state: "candidate", why: `${names} - open, silent` };
    return { state: "idle", why: `${names} - muted` };
  }

  /* A socket the converter meters itself, same rule as a TotalMix one.
   *
   * The ADI-8 QS is on the far end of a MADI cable and TotalMix has
   * never heard of it, so rigSocketChannels is empty for all sixteen of
   * its analogue sockets - but the unit answers 11h with a level per
   * A/D and D/A channel, which is a better reading than most of this
   * panel has. It is eight steps rather than a continuous level, so
   * "passing" is any step above the bottom one. */
  if (slug === "adi8qs") {
    if (adi8qsSocket(port.id)?.side === "ad" && !adi8qsADLive()) {
      // Worth saying rather than leaving blank: this is the answer to
      // "why is nothing coming in on my analogue inputs".
      return {
        state: "idle",
        why: "the INPUT selector is on Digital input, so the A/D is out of "
          + "circuit and these sockets feed nothing",
      };
    }
  }
  const own = madiSocketKeys(slug, port.id);
  if (own.length) {
    const best = Math.max(...own.map((k) => Math.max(NO_LEVEL, ...meterValues(k))));
    const what = madiSocket(slug, port.id).side === "ad" ? "A/D" : "D/A";
    if (best > -100) return { state: "live", why: `${what} - passing ${formatDB(best)}` };
    return { state: "candidate", why: `${what} - the unit reports silence` };
  }
  // Every other converter says for itself which sockets it has a reading for.
  if (madi?.report) {
    const got = madi.report.sockets?.[port.id];
    return got ? { state: got.state, why: got.why }
      : { state: "unknown", why: "the unit reports nothing about this socket" };
  }

  /* The UFX+ is the host, so what RMEdiy knows about it is not a status dump
   * but the shape of the rig it sits in. Three sockets can be spoken for
   * with evidence, and the rest cannot - and saying so is the point of the
   * exercise, because the alternative is 32 markers that all mean "there is
   * a socket here", which the photograph already says. */
  /* The ADI-2 Pro. Its SysEx dump says which digital input is selected
   * and whether the unit is answering, and that is all the evidence there
   * is - nothing reports whether a cable is in a socket. So USB is live
   * when the unit answers, the selected digital input is a candidate, and
   * the analogue sockets stay unknown rather than being drawn as though
   * the device had confirmed them. */
  if (slug === "adi2" || slug === "adi2dac") {
    const a = state.status?.adi;
    if (!a?.status_loaded) return { state: "unknown" };
    if (port.id === "usb") {
      return { state: "live", why: "the unit is answering SysEx over USB" };
    }
    // Lock comes from the unit's status message. A clock set to SPDIF says
    // nothing about whether a signal is there.
    const io = a.device_status?.seen ? a.device_status.io : null;
    const plugged = { "phones-12": ["phones_1_plug", 6], phones: ["phones_1_plug", 6],
      "phones-34": ["phones_2_plug", 9], iem: ["phones_2_plug", 9] }[port.id];
    if (plugged) {
      if (!io) return { state: "unknown" };
      if (!io[plugged[0]]) return { state: "idle", why: "nothing plugged in" };
      const off = adiPhonesOff(port.id, a.device_status);
      if (off) return { state: "idle", why: `plugged in \u00b7 ${off}` };
      const vol = adiNamed("Volume", plugged[1])?.value;
      return { state: "live", why: `plugged in${vol === undefined || vol === null ? "" : ` \u00b7 ${vol} dB`}` };
    }
    if (port.id === "spdif-coax-in" || port.id === "spdif-opt-in") {
      if (!io) return { state: "unknown" };
      const mine = io.spdif_source === (port.id === "spdif-opt-in" ? "Optical" : "Coax");
      if (!mine) return { state: "idle", why: "the unit is using the other SPDIF input" };
      return io.spdif.lock ? { state: "live", why: `SPDIF ${adiInputText(io.spdif)}` }
        : { state: "idle", why: "no signal locked" };
    }
    if (port.id === "spdif-in" || port.id === "aes3") {
      if (!io) return { state: "unknown" };
      const optical = io.spdif_source === "Optical";
      const mine = port.id === "spdif-in"
        ? [optical && ["SPDIF", io.spdif]]
        // The breakout cable carries AES and coaxial SPDIF.
        : [["AES", io.aes], !optical && ["coaxial SPDIF", io.spdif]];
      const locked = mine.filter((m) => m && m[1].lock);
      if (locked.length) {
        return { state: "live", why: locked.map(([n, i]) => `${n} ${adiInputText(i)}`).join(" \u00b7 ") };
      }
      if (port.id === "spdif-in" && io.adat) return { state: "live", why: "ADAT signal detected" };
      if (port.id === "spdif-in" && !optical) return { state: "idle", why: "the unit is using the coaxial input" };
      return { state: "idle", why: "no signal locked" };
    }

    /* The analogue outputs, from the parameters the unit really reports.
     *
     * The XLR and TRS pairs are not the same output. Line Out always
     * feeds the XLRs; the rear TRS pair is switchable and the unit says
     * which way it is set, in "Rear TRS Source" - Line 1/2 or Ph. 3/4.
     * That one parameter is the whole reason these four sockets can be
     * marked at all, and it is documented rather than inferred.
     *
     * Not read: the status message's "active output" and "active line
     * output". RME's table names the fields and not their values. */
    const lineOff = () => (io ? adiLineOff(a.device_status) : "");
    const lineOutLabel = (what) => {
      const source = adiNamed("Source", 3)?.value;
      const vol = adiNamed("Volume", 3);
      const muted = Number(adiNamed("Mute", 3)?.value) === 1;
      const bits = [what];
      if (source) bits.push(`fed from ${source}`);
      if (vol && vol.value !== undefined && vol.value !== null) bits.push(`${vol.value} dB`);
      if (muted) bits.push("muted");
      const off = lineOff();
      if (off) bits.push(off);
      return bits.join(" \u00b7 ");
    };

    if (port.id === "out-xlr-l" || port.id === "out-xlr-r") {
      const muted = Number(adiNamed("Mute", 3)?.value) === 1 || lineOff();
      return { state: muted ? "idle" : "live", why: lineOutLabel("Line Out, on the XLRs") };
    }
    if (port.id === "out-rca-l" || port.id === "out-rca-r") {
      const muted = Number(adiNamed("Mute", 3)?.value) === 1 || lineOff();
      return { state: muted ? "idle" : "live", why: lineOutLabel("Line Out, on the RCAs") };
    }
    if (port.id === "out-trs-l" || port.id === "out-trs-r") {
      const trs = String(adiNamed("Rear TRS Source", 3)?.value ?? "");
      // Only the ADI-2/4 has the switch. On an ADI-2 Pro the TRS pair is
      // always Line Out 1/2 (manual, 21.2), so no switch is an answer too.
      const switchable = !state.adiModel
        || (state.adiModel.params?.["3"] || []).some((m) => m.name === "Rear TRS Source");
      if (!trs && switchable) return { state: "unknown" };
      if (trs.toLowerCase().startsWith("ph")) {
        const vol = adiNamed("Volume", 9);
        const bits = ["Phones 3/4, switched to the rear TRS jacks"];
        if (vol && vol.value !== undefined && vol.value !== null) bits.push(`${vol.value} dB`);
        return { state: "live", why: bits.join(" \u00b7 ") };
      }
      const muted = Number(adiNamed("Mute", 3)?.value) === 1 || lineOff();
      return { state: muted ? "idle" : "live", why: lineOutLabel("Line Out, on the rear TRS jacks") };
    }

    /* The analogue inputs are in circuit when something is listening to
     * them. The three outputs each name their own source, so "Analog"
     * anywhere means the A/D is feeding something. */
    if (port.id === "in-l" || port.id === "in-r") {
      const listeners = [[3, "Line Out"], [6, "Phones 1/2"], [9, "Phones 3/4"]]
        .filter(([addr]) => String(adiNamed("Source", addr)?.value ?? "").toLowerCase() === "analog")
        .map(([, name]) => name);
      if (!listeners.length) {
        // An output on Auto takes it in Preamp mode, and USB records it in every
        // mode, unless a loopback to 1/2 is there instead (manual, 17).
        if (adiNamed("Basic Mode", 12)?.value === "Preamp") return { state: "live", why: "feeding Line Out, in Preamp mode" };
        const loop = [3, 6, 9].some((addr) => / 1\/2/.test(adiNamed("Loopback to USB", addr)?.value ?? ""));
        return loop ? { state: "idle", why: "no output is set to Analog, and a loopback takes its place on USB" }
          : { state: "candidate", why: "available for recording over USB; no output is set to Analog" };
      }
      return { state: "live", why: `feeding ${listeners.join(" and ")}` };
    }

    if (port.id === "spdif-out") {
      const dig = adiNamed("Digital Out Source", 12)?.value;
      if (!dig) return { state: "unknown" };
      const rate = adiNamed("Sample Rate", 12)?.value ?? "";
      if (/^(352|384|705|768)/.test(rate)) return { state: "idle", why: `the digital outputs stop at 192 kHz, and the unit runs at ${rate}` };
      return { state: "live", why: dig === "Main Out" ? "carrying Line Out, with its EQ and volume" : "carrying what the Basic Mode sends to the digital outputs" };
    }

    /* Everything else - the mains inlet - has no reading, and an arm
     * that ends in a bare return prints its last sentence on whatever
     * it did not test for. */
    return { state: "unknown" };
  }

  if (RIG_INTERFACES[slug] && slug !== "ufx") {
    const { host } = RIG_INTERFACES[slug];
    if (host.includes(port.id)) {
      if (!rigHostUp(slug)) return { state: "idle", why: "no host connection" };
      return host.length === 1
        ? { state: "live", why: "TotalMix is reachable, so the host link is up" }
        : { state: "candidate", why: "a host is connected; which of its connections it uses is not reported" };
    }
    return { state: "unknown", why: "RMEdiy has no reading for this socket" };
  }

  if (slug === "ufx") {
    if (port.id === "usb") {
      return rigHostUp(slug) ? { state: "live", why: "a host is connected" }
        : { state: "idle", why: "no host connection" };
    }
    if (port.id === "madi-opt-out" || port.id === "madi-opt-in") {
      return madiPortState(3, "optical");
    }
    if (port.id === "word-madi-out" || port.id === "word-madi-in") {
      const got = madiPortState(4, "coaxial");
      return got.state === "live" ? got : { state: "unknown", why: "whether this BNC is set to word clock or MADI is not reported" };
    }
    if (/^midi1-/.test(port.id)) {
      return { state: "unknown", why: "RMEdiy cannot see what is plugged in here" };
    }
    // Every other socket is a real socket RMEdiy has no reading for. The
    // photograph already shows it is there.
    return { state: "unknown", why: "RMEdiy has no reading for this socket" };
  }

  if (/^midi-/.test(port.id)) {
    // The unit converts between these sockets and MADI whatever the remote
    // source is (ADI-6432 manual, 12.1), so they are never called unused.
    const passes = out ? "MIDI from the MADI input comes out here" : "MIDI fed in here goes out over MADI";
    if (!out && s6432?.midi_in_din) return { state: "live", why: "MIDI is arriving here" };
    const { over } = rigTransport(madi, state.madi?.devices);
    if (over === "DIN") return { state: "live", why: "remote is on the DIN sockets" };
    if (over === "MADI") return { state: "idle", why: `remote control runs over MADI; ${passes}` };
    return { state: "unknown", why: "RMEdiy cannot see what is plugged in here" };
  }

  /* The AES breakouts carry real evidence, which is unusual on a rear
   * panel: the 6432 reports lock and audio per AES port, and the panel
   * prints which four ports each D-sub carries. So a connector is live
   * when one of its four is locked, and says how many - which is the one
   * thing you want to know when a channel has gone missing and you are
   * standing behind the rack deciding which cable to pull. */
  const aesRange = /^aes-(\d+)-(\d+)$/.exec(port.id);
  if (aesRange && (s6432 || s8qs)) {
    const lock = (s6432 || s8qs).aes_lock || [];
    const first = Number(aesRange[1]) - 1;
    const last = Number(aesRange[2]) - 1;
    // 9.2: 32 AES channels at double speed and 16 at quad, on the first ports.
    const ports = { "Double Speed": 16, "Quad Speed": 8 }[s6432?.clock_range];
    if (ports && first >= ports) return { state: "idle", why: `not used above 48 kHz: ${s6432.clock_range} has AES 1 to ${ports}` };
    const slice = lock.slice(first, last + 1);
    const n = slice.filter(Boolean).length;
    if (!slice.length) return { state: "unknown", why: "the unit reports no lock for these ports" };
    if (!n) return { state: "idle", why: "none of these AES ports is locked" };
    return {
      state: "live",
      why: `${n} of ${slice.length} AES ports on this connector are locked`,
    };
  }

  if (slug === "adi8qs" && s8qs) {
    if (port.id === "aes-io") {
      const n = (s8qs.aes_lock || []).filter(Boolean).length;
      if (!n) return { state: "idle", why: "no AES port is locked" };
      return { state: "live", why: `${n} AES port(s) locked` };
    }
    if (port.id === "adat-in-main") {
      return s8qs.adat1_lock
        ? { state: "live", why: "ADAT 1 is locked" }
        : { state: "idle", why: "ADAT 1 reports no lock" };
    }
    if (port.id === "adat-in-aux") {
      return s8qs.adat2_lock
        ? { state: "live", why: "ADAT 2 is locked" }
        : { state: "idle", why: "ADAT 2 reports no lock" };
    }
    if (port.id === "word-in") {
      // The clock section says whether word clock is the reference; it
      // does not say whether a cable is in the socket when it is not.
      return wordClockState(s8qs);
    }
  }

  /* Scoped to the MADI inputs, because it used to be the fall-through.
   *
   * "The unit reports it is listening on Optical" is a true sentence
   * about madi-bnc-in and a meaningless one about the mains inlet, the
   * RS-232 port and the word clock sockets - which is where it was
   * being printed, in an idle ring, on a photograph. Each of those got
   * a mark asserting something the dump says nothing about. A reading
   * that is about one socket has to be tested against that socket. */
  if (slug === "adi6432" && s6432 && port.id === "word-in") return wordClockState(s6432);
  if (slug === "adi6432" && s6432 && /^madi-(opt|bnc)-(in|out)$/.test(port.id)) {
    if (out) {
      // The dump has nothing about the outputs. A downstream unit reporting
      // lock is the only evidence they carry anything, and it still does not
      // say which of the two sockets the cable is in.
      return { state: "unknown", why: "the unit reports no state for its outputs" };
    }
    const chosen = s6432.active_input === "Optical" ? "madi-opt-in" : "madi-bnc-in";
    if (port.id !== chosen) {
      return { state: "idle", why: `the unit reports it is listening on ${s6432.active_input}` };
    }
    if (!s6432.madi_lock) return { state: "idle", why: "selected by the unit, but nothing is locked" };
    return {
      state: "live",
      why: `the unit reports this input selected and locked${s6432.madi_sync ? " and synced" : ", but NOT synced"}`,
    };
  }

  /* Scoped for the same reason. As the fall-through this marked the
   * mains inlet, the remote socket, both ADAT outputs and both analogue
   * D-subs as candidates carrying "MADI is locked and synced, on one of
   * these two" - a reading about the I64 card's two sockets, printed on
   * eight that are not them. */
  if (slug === "adi8qs" && s8qs && /^madi-(opt|coax)-(in|out)$/.test(port.id)) {
    if (out) return { state: "unknown", why: "the unit reports no state for its outputs" };
    if (!s8qs.option_lock) return { state: "idle", why: "the MADI input reports no lock" };
    // The card picks between its two inputs by itself and does not report
    // which, so naming one would be a guess dressed up as a reading. Marking
    // both says the true thing - the signal is arriving on one of these -
    // which is more use than marking neither.
    return {
      state: "candidate",
      why: `MADI is locked${s8qs.option_sync ? " and synced" : ", but NOT synced"}`
        + ", on one of these two - the I64 card does not report which",
    };
  }

  return { state: "unknown", why: "RMEdiy has no status for this port" };
}
// One face of one device: the photograph, plus the socket markers if it is
// the rear. The markers are a percentage of the photograph, so their
// containing block has to be the photograph and nothing else. They used to
// sit on .rig-shot, which carries 10px of padding, so every position was a
// percentage of a box 20px wider than the picture inside it - a drift that
// is nearly nothing at the left edge and half a socket by the right, which
// is what made the coaxial markers sit on their labels while the optical
// ones looked fine.
const numbersOf = (list) => (list || []).flatMap((v, i) => (v ? [i + 1] : [])).join(", ");
/* Four AES inputs: which are locked, and which of those are not in sync. */
function aesLockText(lock, sync) {
  if (!numbersOf(lock)) return "no lock";
  const loose = numbersOf(lock.map((on, i) => on && !sync?.[i]));
  return `${numbersOf(lock)} locked${loose ? `, ${loose} not synced` : ""}`;
}
/* The named facts a MADI converter reports. RME publish the parameter table
 * for both of these models - the ADI-6432's in its manual's MIDI appendix and
 * the ADI-8 QS's in chapter 19.3 - so the values are decoded rather than
 * listed by index. One list, read by the Rig tab and by the device panel, so
 * the two cannot drift apart. */
function madiFacts(madi) {
  const s8 = madi?.state_8qs;
  if (s8) {
    // Where this unit's eight channels sit in the 64 channel MADI stream,
    // and the ID as the front panel shows it - which is one more than the
    // number on the wire, so printing the wire value alone sends somebody
    // looking at the wrong setting.
    const block = madi.madi_first
      ? [["MADI block", `ch ${madi.madi_first}-${madi.madi_last} (panel ID ${madi.panel_id})`]]
      : [];
    return [
      ...block,
      ["clock", `${s8.clock_source} · ${s8.clock_range}`],
      ["digital in", s8.digital_input],
      ["analog in", s8.analog_input],
      ["analog out", s8.analog_output],
      ["limiter", s8.limiter === "Off" ? "Off" : `${s8.limiter} · drive ${s8.limiter_drive}`],
      ["level", s8.level_enabled
        ? `out ${s8.output_level}${s8.output_dim ? ", dimmed" : ""} · stored ${s8.reference_level}`
        : "global level off, fixed at 0 dB"],
      ["trim", s8.trim_enabled ? "on" : "off"],
      ["digital to digital", s8.digital_to_digital],
      // Reported only while something is patched; see internal/converters/adi8qs.go.
      ...(s8.patch || []).map((p) => [`${p.output} out`, `from ${p.source}`]),
      ["delay comp", s8.delay_compensation ? "on" : "off"],
      ["auto device", s8.auto_device ? "on" : "off"],
      // Lock without sync is the state worth seeing: a signal is present and
      // will not play cleanly, and one "connected" flag cannot say that.
      ["MADI input", s8.option_lock
        ? `locked${s8.option_sync ? " and synced" : ", NOT synced - check the clock source"}`
        : "no lock"],
      ["AES in", aesLockText(s8.aes_lock, s8.aes_sync)],
      ["muted outputs", numbersOf(s8.mute_outputs) || "none"],
      ...(s8.lock_keys ? [["keys", "locked"]] : []),
      ...(numbersOf(s8.trim_in) ? [["trimmed inputs", numbersOf(s8.trim_in)]] : []),
    ];
  }
  const s6 = madi?.state;
  if (s6) {
    return [
      ["MADI input", s6.madi_input],
      ["active input", s6.active_input],
      ["format", `${s6.madi_format} · ${s6.madi_frame} frame`],
      ["clock", `${s6.clock_source} · ${s6.clock_range}`],
      ["MIDI remote", s6.midi_remote],
      ["redundancy", s6.redundancy ? "on" : "off"],
      ["lock", s6.madi_lock
        ? `locked${s6.madi_sync ? " and synced" : ", NOT synced - check the clock source"}`
        : "no lock"],
      ...(s6.lock_keys ? [["keys", "locked"]] : []),
    ];
  }
  // Every other model describes itself; see internal/converters/report.go.
  const block = madi?.madi_first
    ? [["MADI block", `ch ${madi.madi_first}-${madi.madi_last} (panel ID ${madi.panel_id})`]]
    : [];
  return madi?.report ? [...block, ...(madi.report.facts || []).map((f) => [f.name, f.value, f.state])] : [];
}
/* The channel table and routing of a report, for the Hardware page and the device
 * page alike. */
function madiReportHTML(report) {
  let html = "";
  if (report?.table) {
    const cells = (row, tag) => row.map((c) => `<${tag}>${esc(c)}</${tag}>`).join("");
    html += `<div class="report-scroll"><table class="report-table"><thead><tr>${cells(report.table.columns, "th")}</tr></thead>` +
      `<tbody>${report.table.rows.map((r) => `<tr>${cells(r, "td")}</tr>`).join("")}</tbody></table></div>`;
  }
  if (report?.routing?.length) {
    html += `<h5 class="report-head">Routing</h5><div class="report-routes">${report.routing.map(
      (r) => `<div><span>${esc(r.name)}</span><b>${esc(r.value)}</b></div>`).join("")}</div>`;
  }
  return html;
}
/* The server itself. Its readings are chips, like every device's under it; a
 * stale or cached page is one running code older than the server's. */
function rigHostCard() {
  const st = state.serverStats;
  const card = document.createElement("article");
  card.className = "rig-node rig-node--host";
  const hub = st?.hub || {};
  const src = st?.source || {};
  const sent = hub.frames_sent || 0;
  const drop = hub.frames_dropped || 0;
  const dropPct = sent ? (100 * drop) / sent : 0;
  const old = (st?.stale_pages || 0) + (st?.cached_pages || 0);
  const facts = !st ? [] : [
    ["uptime", st.uptime_seconds === undefined ? "--" : rigDuration(st.uptime_seconds)],
    ["build", st.asset_version || "--"],
    ["clients", `${hub.clients ?? 0}, ${hub.browser_clients ?? hub.browser ?? 0} in browsers`],
    ["outdated pages", String(old), old ? "bad" : ""],
    ["meters", String(src.meter_keys ?? 0)],
    ["level messages", String(src.level_messages ?? "--")],
    ["frames sent", String(sent)],
    ["frames dropped", `${drop} (${dropPct.toFixed(1)}%)`, dropPct >= 20 ? "bad" : ""],
  ];
  card.innerHTML = `<header><h3>RMEdiy server</h3><span class="hint">${esc(location.host)}</span>`
    + `<div class="rig-pills">${facts.map(([k, v, tone]) =>
      `<span class="rig-pill"${tone ? ` data-tone="${tone}"` : ""}><b>${esc(k)}</b>${esc(v)}</span>`).join("")}</div></header>`;
  return card;
}
function rigDuration(secs) {
  const s = Math.max(0, Math.round(secs));
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}
/* One digital input of the ADI-2, as the unit reports it. */
function adiInputKind(input) {
  return input.adat ? "ADAT" : input.dsd ? "DSD" : input.non_audio ? "bitstream" : "PCM";
}
function adiInputText(input) {
  if (!input?.lock) return "no lock";
  if (input.non_audio && !input.adat) return "locked, a bitstream, which the unit mutes";
  const bits = [{ src: "locked, SRC on", synced: "locked and synced", unsteady: "locked, sync drops out" }[input.sync_state] || "locked, NOT synced"];
  if (input.rate) bits.push(input.rate);
  bits.push(adiInputKind(input));
  if (input.bits_24) bits.push("24 bit");
  if (input.emphasis) bits.push("emphasis");
  return bits.join(", ");
}
function adiIOFacts(status, dac) {
  const io = status?.seen ? status.io : null;
  if (!io) return [];
  return [
    ["clock", [io.clock, io.rate].filter(Boolean).join(" · ")],
    ...(dac ? [] : [["AES in", adiInputText(io.aes)]]),
    [`SPDIF in, ${String(io.spdif_source).toLowerCase()}`, adiInputText(io.spdif)],
    ...(io.adat && !io.spdif?.adat ? [["optical in", "ADAT detected"]] : []),
    [dac ? "phones socket" : "phones 1/2 socket", io.phones_1_plug ? "plugged in" : "empty"],
    // The DAC has one headphone amp to report and no AES input.
    ...(dac ? [] : [["phones 3/4 socket", io.phones_2_plug ? "plugged in" : "empty"]]),
    ...(io.penta_plug ? [["Pentaconn socket", "plugged in"]] : []),
    ...(status.balanced ? [["phones", "balanced"]] : []),
    // The unit drops these by itself and shows them in brackets (8.8).
    ...(status.dsd_decode ? [["effects", "off while DSD plays"]]
      : /^(352|384|705|768)/.test(adiNamed("Sample Rate", 12)?.value ?? "")
        ? [["effects", "Bass/Treble and Loudness off above 192 kHz"]] : []),
    ...(io.faults || []).map((f) => ["fault", f]),
  ];
}
function rigFacts(device, madi) {
  if (device.kind === "madi") return madiFacts(madi);
  if (device.kind === "network") return netFacts(netUnitByID(device.id));

  if (device.kind === "adi2") {
    const a = state.status?.adi;
    if (!a || !a.name) return [];
    return [
      ["model", a.name],
      ["MIDI ports", `in ${a.midi_port_in} / out ${a.midi_port_out}`],
      ["parameter sets", a.status_loaded ? String(a.parameter_sets) : "not loaded"],
      ["last reply", rigAgo(a.last_update)],
      ["last change", rigAgo(a.last_change)],
      ...adiIOFacts(a.device_status, a.id === 0x71),
    ];
  }

  if (device.kind === "totalmix") {
    const t = state.status?.totalmix;
    if (!t) return [];
    const chans = (state.channels || []).length;
    const metered = totalMixMeters();
    const rows = [
      ["device", t.reported?.device || t.device || t.name || "--"],
      ["OSC", `${t.host}:${t.port} <- :${t.listen_port}`],
      // A mode mismatch is the single most common reason nothing works, so
      // it is said outright rather than left to be compared by eye.
      ["mode", t.mode_mismatch
        ? `${t.observed_mode} on the wire, ${t.mode} configured`
        : t.observed_mode || t.mode],
      ["channels", `${chans} known · ${metered} metered`],

      ["controls mirrored", t.controls_dropped
        ? `${t.controls} (${t.controls_dropped} refused)`
        : String(t.controls ?? "--")],
      ["last feedback", rigAgo(t.last_feedback)],
    ];
    if (t.reported?.dsp !== undefined) rows.push(["DSP load", String(t.reported.dsp)]);
    if (t.parse_errors) rows.push(["parse errors", String(t.parse_errors)]);
    return rows;
  }

  return [];
}
