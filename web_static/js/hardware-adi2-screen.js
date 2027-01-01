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
function drawADI2Analyser(ctx, w, h, now, name, keys, cell) {
  const raw = bandLevels(cell), all = state.status.audio.bands, skip = all.length - 30;
  // Its three lowest bands are filters of their own (pkg/measure/lowest.go).
  const lowest = raw && louderBands(cell.keys, state.audio.low);
  const levels = raw ? liveBands({ key: `adi2:${cell.key}`, keys: cell.keys }, [...(lowest || raw.slice(skip, skip + 3)), ...raw.slice(skip + 3)], now) : [];
  const ink = ADI2_METER[adiNamed("Meter Color", 12)?.value ?? adiNamed("Meter Color")?.value] || ADI2_METER.Cyan;
  const left = w * 0.1, right = w * 0.93, top = h * 0.11, low = h * 0.6, each = (right - left) / 30;
  lcdText(ctx, name, w * 0.5, h * 0.05, h * 0.085, "#f4f4f4", "center");
  const bar = (i, up, alpha) => { ctx.globalAlpha = alpha; ctx.fillStyle = ink; ctx.fillRect(left + i * each, low - up, each * 0.84, up); ctx.globalAlpha = 1; };
  for (let i = 0; i < 30; i += 1) bar(i, low - top, 0.32);
  const lines = (alpha) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = "#c9b214";
    for (let i = 0; i <= 6; i += 1) ctx.fillRect(left, top + ((low - top) * i) / 6 - 0.5, right - left, Math.max(0.6, h * 0.006));
    ctx.globalAlpha = 1;
  };
  lines(0.3);
  const ups = Array.from({ length: 30 }, (_, i) => clamp(1 + (levels[i] ?? -Infinity) / 60, 0, 1) * (low - top));
  ups.forEach((up, i) => bar(i, up, 1));
  ctx.save(); // the lines are bright where they cross a bar
  ctx.beginPath();
  ups.forEach((up, i) => ctx.rect(left + i * each, low - up, each * 0.84, up + 1));
  ctx.clip();
  lines(1);
  ctx.restore();
  for (let i = 0; i <= 6; i += 1) lcdText(ctx, String(-10 * i || 0), left - 2, top + ((low - top) * i) / 6, h * 0.05, "#b9b9b9", "right");
  ADI2_BANDS.forEach(([label, row], i) => lcdText(ctx, label, left + (i * 2 + 0.45) * each, h * (0.645 + row * 0.055), h * 0.05, "#9a9a9a", "center"));
  keys.slice(0, 2).forEach((key, i) => {
    const y = h * (0.735 + i * 0.075), level = lcdPeak(key, now);
    lcdText(ctx, keys.length > 1 ? "LR"[i] : "M", w * 0.025, y + h * 0.032, h * 0.065, "#f0f0f0");
    lcdBar(ctx, w * 0.075, y, w * 0.76, h * 0.06, level, ink);
    if (level) lcdText(ctx, level.held > NO_LEVEL ? level.held.toFixed(1) : "UFL", w * 0.965, y + h * 0.032, h * 0.065, "#f0f0f0", "right");
  });
}
const ADI2_METER = { Green: "#3fae3a", Cyan: "#4a9aa8", Amber: "#c79a1c", Monochrome: "#b4b4b4", Red: "#c23a30", Orange: "#d0752a" };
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
  return measured ? "The ADI-2 sends no levels, so its meters are measured on that channel."
    : `The ADI-2 sends no levels, and its spectrum cannot be measured on that channel: ${why || "the computer does not hear it."}`;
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
    if (cell) return drawADI2Analyser(ctx, w, h, now, name, keys, cell);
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
