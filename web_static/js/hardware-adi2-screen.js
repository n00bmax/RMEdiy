/* The display of an ADI-2. */

/* The ADI-2 reports no levels over SysEx, so its screen carries what it
 * does report. Note that these come from the parameter model and not from
 * /api/status.adi, which holds the port numbers and the timestamps and no
 * audio settings at all - a mistake already made once on the dashboard
 * card, where every row read "-". */
function adiNamed(name, address) {
  const model = state.adiModel;
  if (!model) return null;
  const lists = address === undefined
    ? Object.values(model.params || {})
    : [model.params?.[String(address)] || []];
  for (const list of lists) {
    const meta = list.find((m) => m.name === name);
    if (!meta) continue;
    const v = displayValue(meta);
    if (v === undefined || v === null) continue;
    if (meta.options) {
      const label = meta.options[Math.round(v)];
      if (label === undefined) continue;
      return { value: label, unit: "" };
    }
    return { value: v, unit: meta.unit || "" };
  }
  return null;
}
/* The ADI-2's screen, laid out the way the unit lays it out.
 *
 * The reference is a photograph of the real display: two output blocks,
 * each with its name and big right-aligned volume, its reference level
 * under that and its bass and treble under that, over a status strip
 * reading "1/2 -32.0  3/4 -16.0  INT  44.1".
 *
 * What was here printed "ADI-2 PRO" in the strip - which the card's own
 * heading says two centimetres above - and then spent two of its three
 * body rows on CLK and RATE because the strip was not carrying them. One
 * line repeated the page and two did the strip's job.
 *
 * Which second block is shown is the unit's own answer: bit 6 of the
 * status message is "Phones 34 active", so the screen follows whichever
 * headphone output is in use rather than always naming one.
 */
function adi2PhonesName(address) {
  const dac = rigDeviceFor("adi2dac");
  if (address === 9) return dac ? "IEM" : "Phones 3/4";
  return dac ? "Phones" : "Phones 1/2";
}
function adi2Blocks() {
  const a = state.status?.adi;
  const phones = a?.device_status?.phones_34 ? 9 : 6;
  const out = [];
  for (const [name, address] of [["Main Out 1/2", 3],
    [adi2PhonesName(phones), phones]]) {
    const vol = adiNamed("Volume", address);
    if (vol === null || vol.value === undefined || vol.value === null) continue;
    const ref = adiNamed("Ref Level", address);
    /* Bass and Treble are the tone controls in the output's own EQ
     * section - address+1, which is that output's EQ L: 4 for Line Out,
     * 7 for Phones 1/2, 10 for Phones 3/4. The first version read
     * "Loudness Bass Gain" from the output section instead, which is a
     * different control on the same unit, and printed its value as the
     * tone setting: the screen said B 1.4 T 1.4 on a unit sitting at
     * 0.0. Both parameters exist, both are real, and only one of them
     * is what the hardware prints here.
     *
     * With Bass/Treble switched off the unit shows the band flat rather
     * than hiding it, so a disabled band reads 0.0. */
    const eq = address + 1;
    const on = adiNamed("Bass/Treble Enable", eq);
    const bass = adiNamed("Bass Gain", eq);
    const treble = adiNamed("Treble Gain", eq);
    const enabled = !on || Number(on.value) !== 0;
    const num = (m) => (enabled && m && m.value !== undefined && m.value !== null
      ? Number(m.value).toFixed(1) : "0.0");
    out.push({
      name,
      vol: Number(vol.value).toFixed(1),
      ref: ref && ref.value !== undefined && ref.value !== null ? String(ref.value) : "",
      tone: bass || treble ? `B ${num(bass)}  T ${num(treble)}` : "",
    });
  }
  return out;
}
/* The strip at the foot, as the unit writes it: its volumes, the clock and the rate.
 * The box round the volume that the knob controls is left out: that is not reported. */
function drawADI2Strip(ctx, w, h, dac) {
  const y = h * 0.94, size = h * 0.077;
  ctx.fillStyle = "#3d3d3f";
  ctx.fillRect(0, h * 0.885, w, h * 0.115);
  const volume = (address) => adiNamed("Volume", address)?.value;
  const said = (dac ? [["VOL", volume(3), " dB"]] : [["1/2", volume(3), ""], ["3/4", volume(9), ""]]).filter(([, v]) => v !== undefined);
  said.forEach(([name, v, unit], i) => {
    lcdText(ctx, name, w * (0.015 + i * 0.3), y, size, "#a2a2a2");
    lcdText(ctx, Number(v).toFixed(1) + unit, w * ((dac ? 0.42 : 0.265) + i * 0.3), y, size, "#ffffff", "right");
  });
  const io = state.status?.adi?.device_status?.io, clock = adiNamed("Clock Source", 12)?.value;
  if (clock !== undefined) lcdText(ctx, String(clock).slice(0, 5), w * 0.79, y, size, "#a2a2a2", "right");
  const rate = io?.rate || adiNamed("Sample Rate", 12)?.value;
  if (rate) lcdText(ctx, (parseFloat(rate) || 0).toFixed(1), w * 0.985, y, size, "#ffffff", "right");
}
/* The analyser the unit starts with. RMEdiy gets no levels from an ADI-2, so this is the
 * channel the user said feeds it, and only where that is measured. */
const ADI2_BANDS = [["25", 1], ["40", 0], ["63", 1], ["100", 0], ["160", 1], ["250", 0], ["400", 1], ["630", 0], ["1k", 1], ["1k6", 0], ["2k5", 1], ["4k", 0], ["6k3", 1], ["10k", 0], ["16k", 1]];
function drawADI2Analyser(ctx, w, h, now, name, keys, cell, address) {
  const raw = bandLevels(cell), all = state.status.audio.bands, skip = all.length - 30;
  // Its three lowest bands are filters of their own (pkg/measure/lowest.go).
  const lowest = raw && louderBands(cell.keys, state.audio.low);
  const levels = raw ? liveBands({ key: `adi2:${cell.key}`, keys: cell.keys }, [...(lowest || raw.slice(skip, skip + 3)), ...raw.slice(skip + 3)], now) : [];
  const ink = ADI2_METER[adiNamed("Meter Color", 12)?.value ?? adiNamed("Meter Color")?.value] || ADI2_METER.Cyan;
  const left = w * 0.1, right = w * 0.93, top = h * 0.11, low = h * 0.6, each = (right - left) / 30;
  lcdText(ctx, name, w * 0.5, h * 0.05, h * 0.085, "#f4f4f4", "center");
  const bar = (i, up, alpha) => { ctx.globalAlpha = alpha; ctx.fillStyle = ink; ctx.fillRect(left + i * each, low - up, each * 0.78, up); ctx.globalAlpha = 1; };
  for (let i = 0; i < 30; i += 1) bar(i, low - top, 0.38);
  const ups = Array.from({ length: 30 }, (_, i) => clamp(1 + (levels[i] ?? -Infinity) / 60, 0, 1) * (low - top));
  ups.forEach((up, i) => bar(i, up, 1));
  // Smooth bars. The unit's own rows of dots turn into coarse blocks at this size.
  const ten = (low - top) / 6, line = Math.max(0.5, h * 0.008);
  const lines = (alpha) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = "#f2f228";
    for (let i = 0; i <= 6; i += 1) ctx.fillRect(left, top + ten * i - line / 2, right - left, line);
    ctx.globalAlpha = 1;
  };
  ctx.save(); // the yellow lines are interrupted like the bars, and bright where they cross one
  ctx.beginPath();
  for (let i = 0; i < 30; i += 1) ctx.rect(left + i * each, top - line, each * 0.78, low - top + 2 * line);
  ctx.clip();
  lines(0.42);
  ctx.beginPath();
  ups.forEach((up, i) => ctx.rect(left + i * each, low - up, each * 0.78, up + line));
  ctx.clip();
  lines(1);
  ctx.restore();
  for (let i = 0; i <= 6; i += 1) lcdText(ctx, String(-10 * i || 0), left - 2, top + ten * i, h * 0.05, "#b9b9b9", "right");
  ADI2_BANDS.forEach(([label, row], i) => lcdText(ctx, label, left + (i * 2 + 0.45) * each, h * (0.645 + row * 0.055), h * 0.05, "#9a9a9a", "center"));
  drawADI2Meters(ctx, w, h, now, keys, ink, adi2Path(address));
}
/* Where the unit's lying meters are on their scale. It is not an even one: read off the
 * marks and figures in eleven pictures of the display in RME's manual. */
const ADI2_SCALE = [[3, 1], [-0.3, 0.96], [-3, 0.853], [-6.5, 0.714], [-8.2, 0.68], [-20.3, 0.457], [-29, 0.367], [-66, 0]];
function adi2Along(db) {
  if (db >= 3) return 1;
  const i = ADI2_SCALE.findIndex(([at]) => db >= at);
  if (i < 1) return 0;
  const [[high, far], [deep, near]] = [ADI2_SCALE[i - 1], ADI2_SCALE[i]];
  return near + (db - deep) / (high - deep) * (far - near);
}
/* What the unit does between its input and that meter. It sends no level, so Post is the
 * level that goes in with the unit's own volume, mute and dim. What its effects add is not in it. */
function adi2Path(address) {
  const value = (name, at = address) => adiNamed(name, at)?.value, on = (name, at) => ["ON", "On", "1", 1, true].includes(value(name, at));
  const mode = value("Hor. Meter", 12) || "Post-FX", volume = Number(value("Volume"));
  const known = Number.isFinite(volume), ref = /^([+-]?\d+) dBu$/.exec(value("Ref Level") || "");
  return {
    mode, known, pre: mode === "Pre-FX", dual: mode === "Dual",
    gain: on("Mute") ? -Infinity : volume - (on("Dim") ? 20 : 0),
    dbu: mode === "Post-FX dBu" && ref ? Number(ref[1]) : 0,
    effects: [["EQ Enable", address + 1, "EQ"], ["Bass/Treble Enable", address + 1, "Bass/Treble"], ["Loudness Enable", address, "Loudness"], ["Crossfeed", address, "Crossfeed"]]
      .filter(([name, at]) => !["OFF", "Off", "0", 0, undefined].includes(value(name, at))).map(([, , says]) => says),
  };
}
/* One lying bar, smooth, as it looks on the unit. Its end turns amber, then red. */
function adi2Bar(ctx, x, y, w, h, level, ink) {
  const to = adi2Along(level) * w;
  if (to <= 0) return;
  for (const [from, until, colour] of [[0, 0.7, ink], [0.7, 0.78, "#d0c814"], [0.78, 1, "#d01414"]]) {
    if (to <= from * w) break;
    ctx.fillStyle = colour;
    ctx.fillRect(x + from * w, y, Math.min(to, until * w) - from * w, h);
  }
}
/* The held peak of a bar. */
function adi2Mark(ctx, x, y, w, h, level, ink) {
  const at = adi2Along(level) * w, thick = Math.max(1.5, w * 0.012);
  if (at <= 0) return;
  ctx.fillStyle = at > 0.78 * w ? "#e01818" : at > 0.7 * w ? "#d8d014" : ink;
  ctx.fillRect(x + Math.min(at, w) - thick, y, thick, h);
}
/* The two meters under the analyser, by the unit's own setting "Hor. Meter": what comes in
 * (Pre), what goes out (Post), or both. In Dual the bar is Pre, the thin lines above and
 * below it are Post, and so are the figures. Each has its own held peak. The manual words it the other way round; this
 * is how it looks on a unit. */
function drawADI2Meters(ctx, w, h, now, keys, ink, path) {
  const x = w * 0.075, wide = w * 0.755, high = h * 0.06;
  keys.slice(0, 2).forEach((key, i) => {
    const y = h * (0.735 + i * 0.075), went = lcdPeak(key, now), edge = path.dual ? Math.max(high * 0.17, 1 / screenScale()) : 0;
    lcdText(ctx, keys.length > 1 ? "LR"[i] : "M", w * 0.025, y + h * 0.032, h * 0.065, "#f0f0f0");
    ctx.fillStyle = "#181818";
    ctx.fillRect(x, y, wide, high);
    if (!went) return;
    const after = (db) => (path.pre || !path.known || db <= NO_LEVEL ? db : db + path.gain), held = after(went.held);
    const inner = path.dual ? edge + Math.max(high * 0.06, 0.5 / screenScale()) : 0;
    adi2Bar(ctx, x, y + inner, wide, high - 2 * inner, path.dual ? went.db : after(went.db), ink);
    if (path.dual) for (const at of [y, y + high - edge]) adi2Bar(ctx, x, at, wide, edge, after(went.db), ink);
    adi2Mark(ctx, x, y + inner, wide, high - 2 * inner, path.dual ? went.held : held, ink);
    if (path.dual) for (const at of [y, y + high - edge]) adi2Mark(ctx, x, at, wide, edge, held, ink);
    lcdText(ctx, held > -119 ? (held + path.dbu).toFixed(1) : "UFL", w * 0.965, y + h * 0.032, h * 0.065, "#f0f0f0", "right");
  });
}
const ADI2_METER = { Green: "#28d828", Cyan: "#14d6dc", Amber: "#eeb414", Monochrome: "#dcdcdc", Red: "#ee3a2e", Orange: "#f08a2c" };
/* The two outputs the display can show, the headphones being those in use. */
function adi2Outputs() {
  const phones = state.status?.adi?.device_status?.phones_34 ? 9 : 6;
  return [[3, rigDeviceFor("adi2dac") ? "Line Out" : "Main Output 1/2"], [phones, adi2PhonesName(phones)]];
}
/* The output whose source is shown: the one with a source, else the main one. */
const adi2Fed = () => adi2Outputs().find(([address]) => overviewMonitor.feedKeys(`adi:${address}`).length) || adi2Outputs()[0];
/* Where the picture on the display comes from, in words: the unit sends no levels. */
function adi2SourceNote() {
  const [address] = adi2Fed(), keys = overviewMonitor.feedKeys(`adi:${address}`);
  if (!keys.length) return "The ADI-2 sends no levels. Choose what feeds it, and its meters are measured there.";
  const why = audioTrouble(), measured = !why && audioCells().some((c) => keys.every((k) => c.keys.includes(k)));
  if (!measured) return `The ADI-2 sends no levels, and its spectrum cannot be measured on that channel: ${why || "the computer does not hear it."}`;
  const path = adi2Path(address);
  if (path.pre || !path.known) return "The ADI-2 sends no levels, so its meters are measured on that channel.";
  return `The ADI-2 sends no levels. ${path.dual ? "The bars are that channel (Pre), and the thin lines are" : "Its meters are"} the same with the unit's volume (Post)`
    + `${path.effects.length ? `, without what its ${path.effects.join(" and ")} adds` : ""}.`;
}
function drawADI2Screen(ctx, w, h, now) {
  ctx.fillStyle = "#050607";
  ctx.fillRect(0, 0, w, h);
  const loaded = state.status?.adi?.status_loaded, dac = Boolean(rigDeviceFor("adi2dac"));
  if (!loaded) {
    lcdText(ctx, "no reply", w / 2, h * 0.45, h * 0.1, "#8a8f96", "center");
    return;
  }
  drawADI2Strip(ctx, w, h, dac);
  for (const [address, name] of adi2Outputs()) {
    const keys = audioTrouble() ? [] : overviewMonitor.feedKeys(`adi:${address}`);
    const cell = keys.length && audioCells().find((c) => keys.every((k) => c.keys.includes(k)));
    if (cell) return drawADI2Analyser(ctx, w, h, now, name, keys, cell, address);
  }
  // Without a source: the unit's other page, with what it does report.
  const blocks = adi2Blocks(), slot = (h * 0.885) / Math.max(1, blocks.length);
  blocks.forEach((b, n) => {
    const top = n * slot;
    lcdText(ctx, b.name, w * 0.03, top + slot * 0.21, slot * 0.24, "#e8eef6");
    lcdText(ctx, b.vol, w * 0.97, top + slot * 0.52, slot * 0.44, "#79d7e4", "right");
    if (b.ref) lcdText(ctx, b.ref, w * 0.03, top + slot * 0.52, slot * 0.2, "#8a8f96");
    if (b.tone) lcdText(ctx, b.tone, w * 0.03, top + slot * 0.8, slot * 0.2, "#8a8f96");
  });
}
