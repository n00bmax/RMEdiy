/* The block diagram of each unit, after the one in its manual.
 *
 * A box is a socket, which has the mark and the levels it has on the unit's picture, or
 * a part, which says what the unit reports about it. What no unit reports says so. A
 * line is lit where a signal is known to come in and to go out again. */
const DIAGRAM_MADI = [["madi-opt-in", "MADI optical in"], ["madi-bnc-in", "MADI coaxial in"]];
/* The tools a drawing is made with, for one unit. */
function diagramPlan(device) {
  const slug = rigPhoto(device)?.slug, madi = madiUnitByID(device.id);
  const facts = new Map(rigFacts(device, madi).map(([name, value]) => [name, value]));
  const nodes = [], wires = [], quiet = new Set();
  const part = (id, c, r, label, says, more = {}) => {
    const known = says !== undefined && says !== null && says !== "";
    nodes.push({ id, c, r, label, says: known ? String(says) : "not reported", state: known ? "live" : "unknown", ...more });
  };
  return {
    device, slug, madi, nodes, wires, quiet, part,
    fact: (name) => facts.get(name),
    /* A thing that only is there, such as a converter: nothing to report, and no fault. */
    plain: (id, c, r, label, says = "", more = {}) => part(id, c, r, label, says, { says, state: "live", ...more }),
    hub: (id, c, r, span, label, says = "") => part(id, c, r, label, says, { says, span, kind: "hub", state: "live" }),
    socket: (id, c, r, label, ports, more = {}) => nodes.push({ id, c, r, label, kind: "socket", ports: [].concat(ports), ...diagramSocket(device, slug, madi, [].concat(ports)), ...more }),
    /* "a>b>c" is a line from a to b and one from b to c. */
    wire: (...chains) => {
      for (const chain of chains) {
        const clock = chain.startsWith("~"), ids = chain.replace("~", "").split(">");
        ids.slice(1).forEach((b, i) => wires.push({ a: ids[i], b, kind: clock ? "clock" : "audio" }));
      }
    },
  };
}
/* What is known about one or more sockets, and what opens them. */
function diagramSocket(device, slug, madi, ports) {
  return forRigUnit(device.id, () => {
    const marks = ports.map((id) => (RIG_PORTS[slug] || []).find((p) => p.id === id)).filter(Boolean).map((p) => rigMark(slug, p, device, madi));
    const keys = [...new Set(ports.flatMap((id) => [...rigSocketChannels(slug, id).flatMap(stripKeys), ...madiSocketKeys(slug, id)]))];
    const got = keys.map((k) => state.meters[k]).filter((v) => Number.isFinite(v));
    const level = got.length ? Math.max(...got) : null;
    const best = ["live", "candidate", "noted", "idle"].map((s) => marks.find((m) => m.state === s)).find(Boolean);
    const open = ports.find((id) => rigSocketKnown(slug, id));
    const loud = level !== null && level > PATH_QUIET;
    return {
      level: keys.length ? level : undefined, sides: diagramSides(keys),
      state: loud || best?.state === "live" ? "live" : { candidate: "ok", noted: "noted", idle: "off" }[best?.state] || "unknown",
      // The ADI-8 QS reports a band and no level.
      says: level === null ? (keys.length ? "no level yet" : best?.why || "not reported") : madiSocketKeys(slug, ports[0]).length && slug === "adi8qs" ? "metered by the unit" : loud ? `${formatLevel(level)} dBFS` : "silent",
      title: best?.why || "the unit does not report this socket",
      go: open && (() => { state.rigPort = { slug, unit: device.id, id: open }; if (state.view === "hardware") renderRigDetail(); else openRigDiagrams(); }),
    };
  });
}

/* ---- The ADI-2s ------------------------------------------------------- */

/* What each of its modes feeds, by chapter 17 of the manual. */
const ADI2_PAGES = { Preamp: 39, "AD/DA": 40, USB: 41, "USB multichannel": 42, "Dig Thru": 44, DAC: 45 };
const ADI2_MODES = {
  "AD/DA": { main: "AES, SPDIF, analog", phones: "analog, AES, SPDIF, USB", dig: "analog input" },
  Preamp: { main: "analog input", phones: "analog, AES, SPDIF, USB", dig: "analog input" },
  "USB": { main: "USB playback 1/2", phones: "analog, AES, SPDIF, USB", dig: "USB playback 1/2", record: "analog input (two channels)" },
  "USB multichannel": { main: "USB playback 1/2", phones: "USB playback 1/2 or 3/4", dig: "playback 5/6 to AES, 7/8 to SPDIF", record: "1/2 analog, 3/4 AES, 5/6 SPDIF" },
  "Dig Thru": { main: "AES or SPDIF", phones: "analog, AES, SPDIF, USB", dig: "AES or SPDIF" },
  DAC: { main: "USB, analog, AES, SPDIF", phones: "the same as Line Out", dig: "USB playback", record: "analog input" },
};
function adi2Setting(name, address) {
  const got = adiNamed(name, address);
  const on = Object.entries(state.adiModel?.params || {}).filter(([at]) => address === undefined || at === String(address));
  const meta = on.flatMap(([, list]) => list).find((m) => m.name === name);
  return { value: got?.value, text: got ? `${got.value}${got.unit ? ` ${got.unit}` : ""}` : undefined, go: meta && (() => showADISetting(meta)) };
}
function adi2Output(p, id, r, address, eq, label) {
  const volume = adi2Setting("Volume", address), mute = adi2Setting("Mute", address), ref = adi2Setting("Ref Level", address);
  const on = adi2Setting("EQ Enable", eq).value;
  p.part(`${id}eq`, 4, r, "EQ", on === undefined ? undefined : Number(on) ? "on" : "off", { go: () => openADIEQ(eq) });
  p.part(`${id}dac`, 5, r, label, volume.text && [Number(mute.value) ? "muted" : volume.text, ref.text].filter(Boolean).join(", "),
    { go: volume.go, ...(Number(mute.value) ? { state: "bad" } : {}) });
}
function diagramADI2(p, mode) {
  const feeds = ADI2_MODES[mode], source = (a) => adi2Setting("Source", a), input = adi2Setting("SPDIF Input"), dig = adi2Setting("Digital Out Source");
  p.socket("an", 0, 0, "Analog in 1/2", ["in-l", "in-r"]);
  p.socket("aes", 0, 1, "AES in", "aes3");
  p.socket("coax", 0, 2, "SPDIF coaxial in", "aes3", { says: "on the AES breakout cable", state: "ok" });
  p.socket("opt", 0, 3, "SPDIF optical in", "spdif-in");
  p.socket("usb", 0, 4, "USB playback", "usb");
  const ref = adi2Setting("Ref Level", 0);
  p.part("adc", 1, 0, "Ref level, ADC", ref.text, { go: ref.go });
  p.part("sel", 1, 2, "SPDIF input", input.text, { go: input.go });
  p.hub("dsp", 2, 0, feeds.record ? 7 : 6, "Routing", mode === "USB multichannel" ? "USB, 6/8 channels" : mode);
  const main = source(3), phones = source(9);
  p.part("msrc", 3, 1, "Line Out source", main.text, { go: main.go, title: `${main.text}. In this mode it can be: ${feeds.main}` });
  p.part("psrc", 3, 3, "Phones 3/4 source", phones.text, { go: phones.go, title: `${phones.text}. In this mode it can be: ${feeds.phones}` });
  p.part("dsrc", 3, 5, "Digital out source", dig.text, { go: dig.go, title: `${dig.text}. Default in this mode: ${feeds.dig}` });
  adi2Output(p, "m", 1, 3, 4, "Line Out DAC");
  adi2Output(p, "p", 3, 9, 10, "Phones 3/4 DAC");
  p.socket("xlr", 6, 0, "XLR 1/2", ["out-xlr-l", "out-xlr-r"]);
  p.socket("trs", 6, 1, "TRS 1/2", ["out-trs-l", "out-trs-r"]);
  p.socket("ph1", 6, 2, "Phones 1/2", "phones-12");
  p.socket("ph3", 6, 3, "Phones 3/4", "phones-34");
  p.socket("aeso", 6, 4, "AES and coaxial out", "aes3", { says: "on the AES breakout cable", state: "ok" });
  p.socket("opto", 6, 5, "SPDIF optical out", "spdif-out");
  p.wire("an>adc>dsp", "aes>dsp", "coax>sel", "opt>sel", "sel>dsp", "usb>dsp", "dsp>msrc>meq>mdac", "mdac>xlr", "mdac>trs", "mdac>ph1", "dsp>psrc>peq>pdac>ph3", "dsp>dsrc", "dsrc>aeso", "dsrc>opto");
  // USB answers over SysEx whether it plays or not, so it counts only as Line Out's source.
  if (!/^USB/.test(main.value) && !mode.startsWith("USB")) p.quiet.add("usb");
  if (feeds.record) { p.plain("rec", 6, 6, "USB record", feeds.record, { kind: "socket", state: "ok" }); p.wire("dsp>rec"); }
}
function diagramADI2DAC(p) {
  const pick = adi2Setting("SPDIF Input"), line = adi2Setting("Ref Level", 3);
  p.socket("coax", 0, 0, "SPDIF coaxial in", "spdif-coax-in");
  p.socket("opt", 0, 1, "SPDIF optical in", "spdif-opt-in");
  p.socket("usb", 0, 2, "USB playback", "usb");
  p.part("sel", 1, 0, "SPDIF input", pick.text, { go: pick.go });
  p.hub("dsp", 2, 0, 4, "DSP", "EQ, bass and treble, loudness, crossfeed");
  p.plain("dac", 3, 1, "DAC", "one, for all outputs", { go: adi2Setting("Volume", 3).go });
  p.part("ref", 4, 0, "Line ref level", line.text, { go: line.go });
  p.plain("amp", 4, 2, "Phones amplifier", "Hi-Power or Lo-Power", { go: adi2Setting("Ref Level", 6).go });
  p.socket("rca", 5, 0, "RCA out", ["out-rca-l", "out-rca-r"]);
  p.socket("xlr", 5, 1, "XLR out", ["out-xlr-l", "out-xlr-r"]);
  p.socket("ph", 5, 2, "Phones", "phones");
  p.socket("iem", 5, 3, "IEM", "iem");
  p.wire("coax>sel", "opt>sel", "sel>dsp", "usb>dsp", "dsp>dac", "dac>ref", "dac>amp", "ref>rca", "ref>xlr", "amp>ph", "amp>iem");
}

/* The ADI-2/4 Pro SE, chapter 34.29. There is no picture of it yet, so its sockets have no marks. */
function diagramSE(p) {
  const ref = adi2Setting("Ref Level", 0), input = adi2Setting("SPDIF Input"), src = adi2Setting("SRC Mode");
  [["aes", "AES in"], ["coax", "SPDIF coaxial in"], ["opt", "SPDIF optical in"], ["usb", "USB 2.0"], ["an", "Analog in 1/2"]].forEach(([id, label], r) => p.socket(id, 0, r, label, []));
  p.part("sel", 1, 1, "SPDIF input", input.text, { go: input.go });
  p.part("adc", 1, 4, "Ref level, ADC 1/2", ref.text, { go: ref.go });
  p.plain("riaa", 1, 5, "RIAA EQ, gain, mono bass", "", { state: "ok" });
  p.hub("dsp", 2, 0, 8, "FPGA and DSP", "routing, EQ, loudness, crossfeed");
  p.part("src", 2, 8, "Sample rate converter", src.text, { go: src.go });
  const dac = (id, r, label, address) => {
    const volume = adi2Setting("Volume", address), source = adi2Setting("Source", address);
    p.part(id, 3, r, label, volume.text && [volume.text, source.text].filter(Boolean).join(", from "), { go: volume.go });
  };
  dac("d1", 0, "DAC 1/2, filter", 3);
  dac("d3", 3, "DAC 3/4, filter", 9);
  const line = adi2Setting("Ref Level", 3), ph1 = adi2Setting("Ref Level", 6), ph3 = adi2Setting("Ref Level", 9), balanced = adi2Setting("Bal. TRS Phones Mode", 12);
  p.part("r1", 4, 0, "Ref level, line driver", line.text, { go: line.go });
  p.plain("r2", 4, 1, "Ref level, line driver", "from DAC 1/2 or 3/4", { state: "ok" });
  p.part("r3", 4, 2, "Phones amplifier 1/2", ph1.text, { go: ph1.go, title: `${ph1.text}. Balanced mode: ${balanced.text || "not reported"}` });
  p.part("r4", 4, 3, "Phones amplifier 3/4", ph3.text, { go: ph3.go });
  [["xlr", "XLR 1/2"], ["trs", "TRS 1/2 (3/4)"], ["ph1", "Phones 1/2, Pentaconn"], ["ph3", "Phones 3/4, Pentaconn"], ["aeso", "AES out"], ["coaxo", "SPDIF coaxial out"], ["opto", "SPDIF optical out"]]
    .forEach(([id, label], r) => p.socket(id, 5, r, label, []));
  p.socket("trig", 5, 7, "Trigger out", [], { tone: "clock" });
  p.wire("aes>dsp", "coax>sel", "opt>sel", "sel>dsp", "usb>dsp", "an>adc>dsp", "~riaa>adc", "~dsp>src", "dsp>d1>r1>xlr", "d1>r2>trs", "d1>r3>ph1", "dsp>d3>r4>ph3", "dsp>aeso", "dsp>coaxo", "dsp>opto", "~dsp>trig");
  p.wires.push({ a: "d3", b: "r3", kind: "audio", at: 0.8 }, { a: "d3", b: "r2", kind: "audio", at: 0.8 });
}

/* ---- Interfaces with TotalMix ----------------------------------------- */

/* What is behind each socket of the interfaces, from the first section of the chapter
 * "Diagrams" in their manuals. A row is a name, its sockets and, where there is one, the
 * part before the mixer or behind it: its name, what it reports and its channels. */
const range = (from, last) => Array.from({ length: last - from + 1 }, (_, i) => from + i);
const numbered = (side, from, last) => range(from, last).map((n) => `${side}-${n}`);
const MICS_9_12 = [["Mic / line 9–10", numbered("in", 9, 10), "Preamps, ADC 9/10", "pre", [8, 9]], ["Mic / line 11–12", numbered("in", 11, 12), "Preamps, ADC 11/12", "pre", [10, 11]]];
const PHONES_9_12 = [["Phones 9/10", "phones1", "DAC 9/10", "ref", [8]], ["Phones 11/12", "phones2", "DAC 11/12", "ref", [10]]];
const LINE_IN_8 = ["Line in 1–8", numbered("in", 1, 8), "Ref level, ADC 1–8", "ref", range(0, 7)];
const XLR_TRS = [["XLR out 1/2", numbered("out", 1, 2), "DAC 1/2, ref level", "ref", [0, 1]], ["Line out 3–8", numbered("out", 3, 8), "DAC 3–8, ref level", "ref", range(2, 7)]];
const digital8 = (way) => [[`AES ${way} 13/14`, `aes-${way}`], [`ADAT 1 ${way} 15–22`, `adat1-${way}`], [`ADAT 2 ${way} 23–30`, `adat2-${way}`]];
const MIDI_2 = [["MIDI in 1 and 2", ["midi1-in", "midi2-in"]], ["MIDI out 1 and 2", ["midi1-out", "midi2-out"]]];
const SHARED_ADAT = "ADAT 2";
const INTERFACES = {
  ufx: {
    from: ["Fireface UFX+ manual, chapter 41.1", "fface_ufxplus_e", 124], shared: SHARED_ADAT,
    into: [LINE_IN_8, ...MICS_9_12, ...digital8("in"), ["MADI optical in", "madi-opt-in"], ["Word / MADI coaxial in", "word-madi-in"]],
    out: [...XLR_TRS, ...PHONES_9_12, ...digital8("out"), ["MADI optical out", "madi-opt-out"], ["Word / MADI coaxial out", "word-madi-out"]],
    hosts: [["Thunderbolt", "tb"]], control: [MIDI_2[0], MIDI_2[1], null, ["ARC USB, remote", "remote"]],
  },
  ufx2: {
    from: ["Fireface UFX II manual, chapter 41.1", "fface_ufx2_e", 120], shared: SHARED_ADAT,
    into: [LINE_IN_8, ...MICS_9_12, ...digital8("in")], out: [...XLR_TRS, ...PHONES_9_12, ...digital8("out")],
    hosts: [], control: [["Word clock in", "word-in"], ["Word clock out", "word-out"], MIDI_2[0], MIDI_2[1], ["DURec USB", "memory"], ["ARC USB, remote", "remote"]],
  },
  ff802: {
    from: ["Fireface 802 FS manual, chapter 39.1", "fface_802_e", 109], shared: SHARED_ADAT,
    into: [LINE_IN_8, ...MICS_9_12, ...digital8("in")],
    out: [["Line out 1–8", numbered("out", 1, 8), "DAC 1–8, ref level", "ref", range(0, 7)], ...PHONES_9_12, ...digital8("out")],
    hosts: [["FireWire", ["fw800", "fw400"]]], control: [["Word clock in", "word-in"], ["Word clock out", "word-out"], ["MIDI in", "midi1-in"], ["MIDI out", "midi1-out"], null, ["Remote", "remote"]],
  },
  ucx: {
    from: ["Fireface UCX manual, chapter 40.1", "fface_ucx_e", 109], shared: "ADAT",
    into: [["Mic / line 1–2", numbered("in", 1, 2), "Preamps, ADC 1/2", "pre", [0, 1]], ["Instrument / line 3–4", numbered("in", 3, 4), "Instrument, ADC 3/4", "ref", [2, 3]],
      ["Line in 5–8", numbered("in", 5, 8), "Ref level, ADC 5–8", "ref", range(4, 7)], ["SPDIF coaxial in 9/10", "spdif-in"], ["ADAT in 11–18", "adat1-in"]],
    out: [["Line out 1–6", numbered("out", 1, 6), "DAC 1–6, ref level", "ref", range(0, 5)], ["Phones 7/8", "phones1", "DAC 7/8", "ref", [6]], ["SPDIF coaxial out 9/10", "spdif-out"], ["ADAT out 11–18", "adat1-out"]],
    hosts: [["FireWire 400", "fw400"]], control: [["Word clock in", "word-in"], ["Word clock out", "word-out"], null, ["MIDI in and out", "midi-io"], null, ["Remote", "remote"]],
  },
  // No picture of it yet, so its sockets have no marks.
  ucx2: {
    from: ["Fireface UCX II manual, chapter 41.1", "fface_ucx2_e", 119],
    into: [["Mic / line 1–2", [], "Preamps, ADC 1/2", "pre", [0, 1]], ["Instrument / line 3–4", [], "Instrument, ADC 3/4", "ref", [2, 3]], ["Line in 5–8", [], "Ref level, ADC 5–8", "ref", range(4, 7)],
      ["SPDIF coaxial in 9/10", []], ["AES in 11/12", []], ["ADAT in 13–20", []]],
    out: [["Line out 1–6", [], "DAC 1–6, ref level", "ref", range(0, 5)], ["Phones 7/8", [], "DAC 7/8", "ref", [6]], ["SPDIF coaxial out 9/10", []], ["AES out 11/12", []], ["ADAT out 13–20", []]],
    hosts: [], control: [["MIDI in", []], ["MIDI out", []], ["Word clock in or out", []], ["DURec and ARC USB", []]],
  },
};
function diagramInterface(p, spec) {
  const find = (type, index) => (state.channels || []).find((ch) => ch.type === type && ch.index === index);
  const go = (type, index) => () => { const ch = find(type, index); if (ch) goToStrip(ch); };
  const reads = {
    ref: (type, list) => {
      const all = list.map((i) => { const ch = find(type, i); return ch && refLevelNames(ch)?.[Number(ctlValue(`/${type}/${i}/reflevel`))]; });
      return all.some((v) => !v) ? undefined : new Set(all).size === 1 ? all[0] : `${all[0]}, others differ`;
    },
    pre: (type, list) => {
      const got = list.filter((i) => (ctlValue(`/input/${i}/48v`) ?? null) !== null), on = got.filter((i) => ctlOn(`/input/${i}/48v`));
      return got.length ? (on.length ? `48 V on ${on.map((i) => i + 1).join(" and ")}` : "48 V off") : undefined;
    },
  };
  const rows = Math.max(spec.into.length + spec.hosts.length + 1, spec.out.length) + Math.ceil(spec.control.length / 2);
  p.hub("tm", 2, 0, rows, "TotalMix", "digital inputs and outputs, SteadyClock, data processing");
  const draw = (list, type) => list.forEach(([label, ports, part, kind, channels], r) => {
    const id = `${type}${r}`, side = type === "input" ? 0 : 4;
    p.socket(id, side, r, label, ports);
    if (spec.shared && label.startsWith(spec.shared)) p.nodes.at(-1).title += `; this socket can carry ${spec.shared === "ADAT" ? "SPDIF" : "AES 13/14"} instead`;
    if (part) p.part(`${id}p`, side ? 3 : 1, r, part, reads[kind](type, channels), { go: go(type, channels[0]), tone: "analog" });
    const way = [id, ...(part ? [`${id}p`] : []), "tm"];
    p.wire((side ? way.reverse() : way).join(">"));
  });
  draw(spec.into, "input");
  draw(spec.out, "output");
  // What the computer plays arrives here; that the cable is in says nothing about sound.
  const host = diagramSocket(p.device, p.slug, null, ["usb"]), played = diagramBus("playback");
  p.socket("usb", 0, spec.into.length, "USB, software playback", p.slug ? "usb" : [], played.state === "live" ? { level: played.level, sides: played.sides, says: played.says, state: "live" }
    : { says: host.state === "live" ? "connected, silent" : host.says, state: host.state === "live" ? "ok" : host.state });
  p.wire("usb>tm");
  spec.hosts.forEach(([label, ports], i) => { p.socket(`h${i}`, 0, spec.into.length + 1 + i, label, ports); p.wire(`h${i}>tm`); });
  const from = rows - Math.ceil(spec.control.length / 2);
  spec.control.forEach((row, i) => {
    if (!row) return;
    p.socket(`c${i}`, i % 2 ? 4 : 0, from + (i >> 1), row[0], row[1], { tone: "clock" });
    p.wire(i % 2 ? `~tm>c${i}` : `~c${i}>tm`);
  });
  p.part("fx", 2, rows, "FX DSP", p.fact("DSP load") === undefined ? undefined : `load ${p.fact("DSP load")} %`, { go: () => switchView("mixer") });
  p.wire("~tm>fx");
}
/* All channels of one of TotalMix's rows together. */
function diagramBus(type) {
  const levels = (state.channels || []).filter((ch) => ch.type === type).map(pathLoudest), loud = levels.filter((v) => v > PATH_QUIET);
  return { kind: "socket", sides: diagramSides((state.channels || []).filter((ch) => ch.type === type).map((ch) => ch.key)), level: levels.length ? Math.max(-120, ...levels) : null, state: loud.length ? "live" : "ok",
    says: loud.length ? `${loud.length} with signal` : "silent", go: () => { switchView("mixer"); markFound($(`#mix-rows .mix-row[data-bus="${type}"]`)); } };
}
/* The way through TotalMix: the mixer overview in chapter 24.1 of the UFX+ manual, and
 * RME's diagram of the loopback mode, which has the effects in their order. */
function diagramTotalMix(p) {
  const of = (type) => (state.channels || []).filter((ch) => ch.type === type);
  const on = (type, ...names) => of(type).filter((ch) => names.some((n) => ctlOn(`/${type}/${ch.index}/${n}/enable`))).length;
  const used = (n) => (n ? `on for ${n}` : "off everywhere");
  const mixer = () => switchView("mixer"), muted = (type) => { const n = of(type).filter((ch) => ch.mute).length; return n ? `, ${n} muted` : ""; };
  const known = of("output").length > 0, late = of("output").filter((ch) => Number(ctlValue(`/output/${ch.index}/delay`)) > 0).length;
  const fx = ["reverb", "echo"].filter((n) => ctlOn(`/${n}/enable`)), looped = of("output").filter((ch) => ctlOn(`/output/${ch.index}/loopback`));
  const part = (id, c, r, label, says, more = {}) => p.part(id, c, r, label, known ? says : undefined, { go: mixer, ...more });
  p.plain("in", 0, 0, "Hardware inputs", "", diagramBus("input"));
  part("ieq", 1, 0, "Low cut, EQ", used(on("input", "eq", "lowcut")));
  part("idyn", 2, 0, "Dynamics, auto level", used(on("input", "dynamics", "autolevel")));
  part("isend", 3, 0, "Mute, send, pan", `for each submix${muted("input")}`);
  p.part("rsel", 2, 1, "EQ+D for Record", undefined, { title: "a switch in the driver's settings, which no one can read from here" });
  p.plain("rec", 2, 2, "Record channels", "an input, or an output looped back", { state: "ok" });
  p.plain("soft", 1, 2, "Audio software", "", { state: "ok" });
  p.plain("pb", 1, 3, "Software playback", "", diagramBus("playback"));
  part("psend", 3, 3, "Mute, send, pan", `for each submix${muted("playback")}`);
  part("fx", 3, 4, "Reverb, echo, FX return", fx.length ? `${fx.join(" and ")} on` : "off", { state: fx.length ? "live" : "off" });
  p.hub("mix", 4, 0, 5, "Submixes", "one for each output");
  part("oeq", 5, 0, "Low cut, EQ", used(on("output", "eq", "lowcut")));
  part("room", 6, 0, "Room EQ, delay, Vol. Cal", `${used(on("output", "roomeq"))}${late ? `, delay on ${late}` : ""}`);
  part("odyn", 7, 0, "Dynamics, auto level", used(on("output", "dynamics", "autolevel")));
  part("vol", 8, 0, "Mute, level", `the output's fader${muted("output")}`);
  p.plain("out", 9, 0, "Hardware outputs", "", diagramBus("output"));
  part("loop", 8, 1, "Loopback", looped.length ? looped.map((ch) => ch.name).join(", ") : "off", { state: looped.length ? "live" : "off" });
  p.wire("in>ieq>idyn>isend>mix", "idyn>rsel>rec>soft>pb>psend>mix", "fx>mix>oeq>room>odyn>vol>out", "vol>loop");
  p.wires.push({ a: "in", b: "rsel", kind: "audio", gapOf: 1 }, { a: "loop", b: "rec", kind: "audio", under: 5 });
}

/* ---- Converters -------------------------------------------------------- */

/* The word clock, its sockets and the clock the unit runs on. */
function diagramClock(p, c0, c1, c2, r, clock = p.fact("clock")) {
  p.socket("wi", c0, r, "Word clock in", "word-in");
  p.part("clk", c1, r, "SteadyClock", clock);
  p.socket("wo", c2, r, "Word clock out", "word-out");
  p.wire("~wi>clk>wo");
}
function diagramMADIIn(p, c, r, to) {
  DIAGRAM_MADI.forEach(([id, label], i) => { p.socket(id, c, r + i, label, id === "madi-bnc-in" && p.slug === "adi8qs" ? "madi-coax-in" : id); });
  p.part("safe", c + 1, r, "MADI input", p.fact("MADI input"));
  p.wire("madi-opt-in>safe", "madi-bnc-in>safe", `safe>${to}`);
}
function diagramMADIOut(p, c, r, from) {
  const coax = p.slug === "adi8qs" ? "madi-coax-out" : "madi-bnc-out";
  p.socket("moo", c, r, "MADI optical out", "madi-opt-out");
  p.socket("moc", c, r + 1, "MADI coaxial out", coax);
  p.wire(`${from}>moo`, `${from}>moc`);
}
const numbered8 = (side) => [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `${side}-${n}`);
function diagramADI8QS(p) {
  p.socket("trsi", 0, 0, "Analog in, TRS", numbered8("in"));
  p.socket("dsi", 0, 1, "Analog in, D-sub", "analog-in-dsub");
  p.part("ref", 1, 0, "Reference level", p.fact("analog in"));
  p.part("lim", 2, 0, "Limiter, ADC", p.fact("limiter") && `limiter ${p.fact("limiter").toLowerCase()}`);
  p.hub("dap", 3, 0, 7, "Digital processing", p.fact("digital in") && `digital in: ${p.fact("digital in")}`);
  p.part("lev", 4, 0, "Trim, global level", p.fact("trim") && `trim ${p.fact("trim")}, ${p.fact("level")}`);
  p.part("dac", 5, 0, "DAC, ref level", p.fact("analog out"));
  p.socket("trso", 6, 0, "Analog out, TRS", numbered8("out"));
  p.socket("dso", 6, 1, "Analog out, D-sub", "analog-out-dsub");
  diagramMADIIn(p, 0, 2, "dap");
  [["adat-in-main", "ADAT in main"], ["adat-in-aux", "ADAT in aux"], ["aes-io", "AES in"]].forEach(([id, label], i) => { p.socket(`i${id}`, 0, i + 4, label, id); p.wire(`i${id}>dap`); });
  [["adat-out-main", "ADAT out main"], ["adat-out-aux", "ADAT out aux"]].forEach(([id, label], i) => { p.socket(`o${id}`, 6, i + 4, label, id); p.wire(`dap>o${id}`); });
  // Its one AES socket carries both directions, and the lock is that of the input.
  p.socket("aeso", 6, 6, "AES out", "aes-io", { says: "on the same socket", state: "ok" });
  p.wire("trsi>ref", "dsi>ref", "ref>lim>dap>lev>dac", "dac>trso", "dac>dso", "dap>aeso");
  diagramMADIOut(p, 6, 2, "dap");
  diagramClock(p, 0, 3, 6, 7);
}
function diagramADI6432(p) {
  const pairs = [["aes-1-4", "aes-5-8"], ["aes-9-12", "aes-13-16"], ["aes-17-20", "aes-21-24"], ["aes-25-28", "aes-29-32"]];
  const both = { says: "on the same sockets", state: "ok" };
  p.part("dsi", 1, 1, "Sample rate", p.fact("clock")?.split(" · ")[1]);
  p.hub("proc", 2, 0, 6, "Format conversion", p.fact("format"));
  p.plain("dso", 3, 1, "AES encoder");
  pairs.forEach((ports, i) => {
    const from = i * 8 + 1, label = `${from}–${from + 7}`;
    p.socket(`i${i}`, 0, i, `AES in ${label}`, ports);
    p.socket(`o${i}`, 4, i, `AES out ${label}`, ports, both);
    p.wire(`i${i}>dsi`, `dso>o${i}`);
  });
  p.wire("dsi>proc>dso");
  diagramMADIIn(p, 0, 4, "proc");
  diagramMADIOut(p, 4, 4, "proc");
  diagramClock(p, 0, 2, 4, 6);
  p.socket("mi", 0, 7, "MIDI in", "midi-in");
  p.part("rem", 2, 7, "MIDI, remote", p.fact("MIDI remote"));
  p.socket("mo", 4, 7, "MIDI out", "midi-out");
  p.wire("~mi>rem>mo");
}
function diagramADI642(p) {
  p.socket("ai", 0, 0, "AES in 1–8", [1, 2, 3, 4].map((n) => `aes-in-${n}`));
  p.part("ds", 1, 0, "Sample rate", p.fact("AES in"));
  p.hub("mx", 2, 0, 3, "Matrix", p.fact("routing") || "patches any input to any output");
  p.part("dl", 3, 0, "Delay compensation", p.fact("delay comp"));
  p.socket("ao", 4, 0, "AES out 1–8", [1, 2, 3, 4].map((n) => `aes-out-${n}`));
  p.wire("ai>ds>mx>dl>ao");
  diagramMADIIn(p, 0, 1, "mx");
  diagramMADIOut(p, 4, 1, "mx");
  diagramClock(p, 0, 2, 4, 3);
}
function diagramADI648(p) {
  p.socket("ai", 0, 0, "ADAT in 1–8", [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `adat-in-${n}`));
  p.hub("mx", 2, 0, 3, "Routing matrix", p.fact("matrix"));
  p.socket("ao", 3, 0, "ADAT out 1–8", [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `adat-out-${n}`));
  p.wire("ai>mx>ao");
  diagramMADIIn(p, 0, 1, "mx");
  diagramMADIOut(p, 3, 1, "mx");
  diagramClock(p, 0, 2, 3, 3);
}
/* The digital sockets the eight channel preamps share. MADI is on the option card. */
function diagramPreampIO(p, c, from, r = 1) {
  DIAGRAM_MADI.forEach(([id, label], i) => { p.socket(id, 0, i + 2, label, id); p.wire(`${id}>${from}`); });
  [["adat-out-main", "ADAT out main"], ["adat-out-aux", "ADAT out aux"], ["aes-io", "AES out"], ["madi-opt-out", "MADI optical out"], ["madi-bnc-out", "MADI coaxial out"]]
    .filter(([id]) => (RIG_PORTS[p.slug] || []).some((port) => port.id === id))
    .forEach(([id, label], i) => { p.socket(`o${id}`, c, r + i, label, id); p.wire(`${from}>o${id}`); });
}
function diagramMicstasy(p) {
  p.socket("xlr", 0, 0, "Mic / line, XLR", numbered8("in"));
  p.socket("inst", 0, 1, "Instrument, TRS", numbered8("inst"));
  p.plain("pre", 1, 0, "Pad, gain", "in the channel table");
  p.plain("lc", 2, 0, "Low cut, phase, ADC");
  p.hub("dap", 3, 0, 6, "Digital processing", p.fact("digital out") && `digital out: ${p.fact("digital out")}`);
  p.part("ref", 4, 0, "Analog out level", p.fact("analog out"));
  p.socket("ao", 5, 0, "Analog out", numbered8("out"));
  p.wire("xlr>pre", "inst>pre", "pre>lc>dap>ref>ao");
  diagramPreampIO(p, 5, "dap");
  diagramClock(p, 0, 3, 5, 6);
}
function diagramOctaMic(p) {
  p.socket("a", 0, 0, "Mic / line 1–4", [1, 2, 3, 4].map((n) => `in-${n}`));
  p.socket("b", 0, 1, "Mic / instrument 5–8", [5, 6, 7, 8].map((n) => `in-${n}`));
  p.plain("pa", 1, 0, "Pad, gain, ADC");
  p.plain("pb", 1, 1, "Mic or instrument, gain, ADC");
  p.hub("dap", 2, 0, 6, "Digital processing", "routing in the unit's table");
  p.socket("ad", 0, 2, "ADAT in", "adat-in-1");
  p.socket("ae", 0, 3, "AES in", "aes-io");
  p.socket("mi", 0, 4, "MADI optical in", "madi-opt-in");
  p.socket("us", 0, 5, "USB", "usb");
  p.part("ph", 3, 0, "DAC, phones", p.fact("phones 1"));
  p.socket("po", 4, 0, "Phones 1 and 2", ["phones1", "phones2"]);
  p.socket("d1", 4, 1, "ADAT out", ["adat-out-1", "adat-out-2"]);
  p.socket("eo", 4, 2, "AES out", "aes-io", { says: "on the same socket", state: "ok" });
  p.socket("mo", 4, 3, "MADI optical out", "madi-opt-out");
  p.wire("a>pa>dap", "b>pb>dap", "ad>dap", "ae>dap", "mi>dap", "us>dap", "dap>ph>po", "dap>d1", "dap>eo", "dap>mo");
  diagramClock(p, 0, 2, 4, 6);
}
function diagramDMC(p) {
  p.socket("mic", 0, 0, "Digital mics, AES42", numbered8("in"));
  p.part("gain", 1, 0, "Gain", p.fact("gain sets") && `set by: ${p.fact("gain sets")}`);
  p.plain("src", 2, 0, "SRC, stereo, M/S", "in the channel table");
  p.hub("dap", 3, 0, 6, "Digital processing", p.fact("digital out") && `digital out: ${p.fact("digital out")}`);
  p.part("dac", 4, 0, "DAC, ref level", p.fact("analog out"));
  p.socket("ao", 5, 0, "Analog out", numbered8("out"));
  p.wire("mic>gain>src>dap>dac>ao");
  diagramPreampIO(p, 5, "dap");
  diagramClock(p, 0, 3, 5, 6);
}
const numberedPorts = (p, test) => (RIG_PORTS[p.slug] || []).map((port) => port.id).filter((id) => test.test(id));
function diagramMAD(p) {
  p.socket("trs", 0, 0, "Analog in, TRS", numberedPorts(p, /^in-\d+$/));
  p.socket("ds", 0, 1, "Analog in, D-sub", numberedPorts(p, /^dsub-in/));
  p.part("ref", 1, 0, "Reference level", p.fact("analog level"));
  p.part("lim", 2, 0, "Limiter, ADC", p.fact("limiter") && `limiter ${p.fact("limiter")}`);
  p.hub("dap", 3, 0, 4, "Digital processing", p.fact("MADI channels from") && `MADI from channel ${p.fact("MADI channels from")}`);
  p.socket("ad", 4, 0, "ADAT out 1–4", numberedPorts(p, /^adat-out/));
  p.wire("trs>ref", "ds>ref", "ref>lim>dap>ad");
  diagramMADIIn(p, 0, 2, "dap");
  diagramMADIOut(p, 4, 1, "dap");
  diagramClock(p, 0, 3, 4, 4);
}
function diagramMDA(p) {
  diagramMADIIn(p, 0, 0, "dap");
  p.socket("ad", 0, 2, "ADAT in 1–4", numberedPorts(p, /^adat-in/));
  p.hub("dap", 2, 0, 4, "Digital processing", p.fact("source") && `source: ${p.fact("source")}`);
  p.part("dac", 3, 0, "DAC, ref level", p.fact("analog level"));
  p.socket("trs", 4, 0, "Analog out, TRS", numberedPorts(p, /^out-\d+$/));
  p.socket("ds", 4, 1, "Analog out, D-sub", numberedPorts(p, /^dsub-out/));
  p.wire("ad>dap>dac", "dac>trs", "dac>ds");
  diagramMADIOut(p, 4, 2, "dap");
  diagramClock(p, 0, 2, 4, 4);
}

/* ---- Which unit has which ---------------------------------------------- */

/* `from` is where RME drew it: the manual and chapter, its PDF and the page in that. */
const UNIT_DIAGRAMS = {
  adi2: { from: (mode) => ["ADI-2 Pro manual, chapter 17", "adi2profsr_e", ADI2_PAGES[mode]], modes: Object.keys(ADI2_MODES), draw: diagramADI2 },
  adi2dac: { from: ["ADI-2 DAC manual, chapter 31.16", "adi2dacr_e", 72], draw: diagramADI2DAC },
  adi24: { from: ["ADI-2/4 Pro SE manual, chapter 34.29", "adi24pro_e", 110], draw: diagramSE },
  ...Object.fromEntries(Object.entries(INTERFACES).map(([slug, spec]) => [slug, {
    from: spec.from, modes: ["The unit", "TotalMix"], draw: (p, mode) => (mode === "TotalMix" ? diagramTotalMix(p) : diagramInterface(p, spec)),
  }])),
  adi8qs: { from: ["ADI-8 QS manual, chapter 18", "adi8qs_e", 56], draw: diagramADI8QS },
  adi6432: { from: ["ADI-6432 manual, chapter 16", "adi6432_e", 39], draw: diagramADI6432 },
  adi642: { from: ["ADI-642 manual, chapter 15", "adi642_e", 38], draw: diagramADI642 },
  adi648: { from: ["ADI-648 manual, chapter 14", "adi648_2_e", 27], draw: diagramADI648 },
  micstasy: { from: ["Micstasy manual, chapter 19", "micstasy_e", 55], draw: diagramMicstasy },
  octamicxtc: { from: ["OctaMic XTC manual, chapter 28", "octamicxtc_e", 71], draw: diagramOctaMic },
  dmc842: { from: ["DMC-842 manual, chapter 20", "dmc842_e", 51], draw: diagramDMC },
  m32ad: { from: ["M-32 AD manual, chapter 17", "m32ad_e", 40], draw: diagramMAD }, m16ad: { from: ["M-16 AD manual, chapter 18", "m32ad_e", 41], draw: diagramMAD },
  m32da: { from: ["M-32 DA manual, chapter 17", "m32da_e", 40], draw: diagramMDA }, m16da: { from: ["M-16 DA manual, chapter 18", "m32da_e", 41], draw: diagramMDA },
};
/* Any other interface with TotalMix has TotalMix's own. */
const TOTALMIX_FROM = ["Fireface UFX+ manual, chapter 25, and RME's TotalMix diagram of 2024", "fface_ufxplus_e", 57];
function diagramSource(kind, mode) {
  const [name, file, page] = mode === "TotalMix" ? TOTALMIX_FROM : typeof kind.from === "function" ? kind.from(mode) : kind.from;
  return `Drawn after: <a href="https://rme-audio.de/downloads/${file}.pdf#page=${page}" target="_blank" rel="noopener noreferrer">${esc(name)}, page ${page}</a>. `;
}
const DIAGRAM_NAMES = [[/adi-?2\/4/i, "adi24"], [/ucx ?(ii|2)/i, "ucx2"]];
const unitDiagram = (device) => UNIT_DIAGRAMS[rigPhoto(device)?.slug || DIAGRAM_NAMES.find(([test]) => test.test(`${device.model || ""} ${device.name || ""}`))?.[1]]
  || (device.kind === "totalmix" ? { from: TOTALMIX_FROM, draw: diagramTotalMix } : null);
/* The mode an ADI-2 reports. With Auto it does not say which one it chose. */
function diagramMode(kind) {
  if (!kind.modes) return "";
  if (kind !== UNIT_DIAGRAMS.adi2) return kind.modes[0];
  const set = adi2Setting("Basic Mode").value;
  return kind.modes.includes(set) ? set : "USB";
}
/* Another mode than the one that is set is drawn without a signal in it. */
const modeIsSet = (mode) => adi2Setting("Basic Mode").value === mode.split(" ")[0];
function diagramNote(kind, mode) {
  const set = kind === UNIT_DIAGRAMS.adi2 ? adi2Setting("Basic Mode").value : null;
  const says = [];
  if (set === "Auto") says.push("The unit is set to Auto and does not report which mode it chose.");
  else if (set && !modeIsSet(mode)) says.push(`The unit is set to ${set}, so no signal is shown here.`);
  if (mode.startsWith("USB")) says.push("Whether USB runs with two channels or more is not reported.");
  return says.join(" ");
}
/* Lights the lines a signal runs through: one that comes from a socket carrying
 * something, and goes on to one that does. */
function lightDiagram({ nodes, wires, quiet }) {
  const byID = new Map(nodes.map((n) => [n.id, n])), audio = wires.filter((w) => w.kind !== "clock");
  const runs = (id, near, far) => {
    const node = byID.get(id);
    if (quiet.has(id) || node.state === "bad" || node.state === "off") return false;
    if (node.kind === "socket") return node.state === "live";
    const on = audio.filter((w) => w[near] === id);
    return (node.kind === "hub" && far === "b") || !on.length || on.some((w) => runs(w[far], near, far));
  };
  for (const w of wires) w.live = w.kind !== "clock" && runs(w.a, "b", "a") && runs(w.b, "a", "b");
}
/* What a box is for, which is its colour. Only the sockets and parts that say so. */
const DIAGRAM_TONES = [["analog", "Analog"], ["digital", "Digital"], ["computer", "Computer"], ["effects", "Effects"], ["level", "Mute and level"], ["routing", "Routing"], ["clock", "Clock and control"]];
function toneOf(n) {
  if (n.tone) return n.tone;
  const name = n.label;
  if (n.kind === "hub" || /source|matrix|^sends?$|SPDIF input|MADI input|record$|loopback/i.test(name)) return /^USB/.test(name) ? "computer" : "routing";
  if (/USB|Thunderbolt|FireWire|software|record/i.test(name)) return "computer";
  if (/word|clock|MIDI|remote|trigger/i.test(name)) return "clock";
  if (/^EQ|, EQ|low cut|dynamics|reverb|FX|delay|DSP|effects|SRC|RIAA|sample rate|trim/i.test(name)) return "effects";
  if (/mute|send|^level|output level/i.test(name)) return "level";
  if (/AES|ADAT|MADI|SPDIF|digital/i.test(name)) return "digital";
  return /hardware (in|out)puts/i.test(name) ? "" : "analog";
}
function diagramLegend(nodes) {
  const used = new Set(nodes.map((n) => n.tone));
  return DIAGRAM_TONES.filter(([tone]) => used.has(tone)).map(([tone, name]) => `<span data-tone="${tone}">${name}</span>`).join("");
}
/* One unit's diagram with its choice of drawing. Gives back what updates it. */
function mountUnitDiagram(host, find) {
  let chosen = null, shown = "", draw = null;
  host.addEventListener("click", (event) => {
    const mode = event.target.closest("[data-diagram]")?.dataset.diagram;
    if (mode) { chosen = mode; update(); }
  });
  function update() {
    const device = find(), kind = device && unitDiagram(device);
    const mode = kind ? chosen || diagramMode(kind) : "";
    const sig = device ? JSON.stringify([device.id, device.name, device.online, Boolean(kind), mode]) : "none";
    if (sig !== shown || !host.firstElementChild) {
      shown = sig;
      const pick = kind?.modes ? `<div class="segmented" role="group" aria-label="Drawing">${kind.modes.map((m) =>
        `<button type="button" data-diagram="${esc(m)}" class="${m === mode ? "is-active" : ""}" aria-pressed="${m === mode}">${esc(m)}</button>`).join("")}</div>` : "";
      host.innerHTML = device ? `<header class="bd-head"><h3>${esc(device.name || device.model)}</h3><span class="hint">${device.online ? "answering" : "not answering"}</span>${pick}</header>`
        + `<div></div><div class="bd-legend"></div><p class="hint bd-note">${kind ? diagramSource(kind, mode) : "There is no drawing for this unit."}<span></span></p>` : '<p class="hint">No device yet.</p>';
      draw = kind ? mountDiagram(host.children[1], `Block diagram of ${device.name || device.model}`) : null;
    }
    if (!draw) return;
    const p = diagramPlan(device);
    kind.draw(p, mode);
    if (!device.online) for (const n of p.nodes) Object.assign(n, { state: "off", says: n.says && "not answering", level: n.level === undefined ? undefined : null, sides: undefined });
    if (kind !== UNIT_DIAGRAMS.adi2 || modeIsSet(mode)) lightDiagram(p);
    for (const n of p.nodes) n.tone = toneOf(n);
    const legend = diagramLegend(p.nodes), key = host.children[2];
    if (key.dataset.for !== legend) { key.dataset.for = legend; key.innerHTML = legend; }
    draw({ cols: Math.max(...p.nodes.map((n) => n.c)) + 1, nodes: p.nodes, wires: p.wires, min: 96 });
    setText(host.lastElementChild.lastElementChild, diagramNote(kind, mode));
  }
  return update;
}

/* ---- The page and the card --------------------------------------------- */

let rigDiagrams = [];
function showRigDiagrams(host, devices) {
  const ids = devices.filter((d) => d.status !== "absent").map((d) => d.id);
  if (host.dataset.view !== "diagrams" || rigDiagrams.map((x) => x.id).join() !== ids.join()) {
    host.dataset.view = "diagrams";
    rigDiagrams = ids.map((id) => {
      const card = document.createElement("article");
      card.className = "panel bd-unit";
      return { id, card, update: mountUnitDiagram(card, () => (state.devices || []).find((d) => d.id === id)) };
    });
    host.replaceChildren(...rigDiagrams.map((x) => x.card));
  }
  for (const x of rigDiagrams) x.update();
}
/* Only what is in view, ten times a second. */
function paintRigDiagrams() {
  if (!textFrame || rigView() !== "diagrams") return;
  for (const x of rigDiagrams) if (inView(x.card)) x.update();
}
function openRigDiagrams() {
  setRigView("diagrams");
  switchView("hardware");
}
function diagramField(o) {
  return `<label class="field"><span>Device</span><select data-dopt="unit"><option value="">The first one</option>${
    (state.devices || []).filter((d) => d.status !== "absent" && unitDiagram(d)).map((d) => `<option value="${esc(d.id)}"${d.id === o.unit ? " selected" : ""}>${esc(d.name)}</option>`).join("")}</select></label>`;
}
function mountDiagramCard(host, o) {
  const box = document.createElement("div");
  box.className = "bd-card";
  host.replaceChildren(box);
  return mountUnitDiagram(box, () => {
    const all = (state.devices || []).filter((d) => d.status !== "absent" && unitDiagram(d));
    return o.unit ? all.find((d) => d.id === o.unit) : all[0];
  });
}
