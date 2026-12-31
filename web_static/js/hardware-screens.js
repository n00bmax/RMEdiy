/* The displays on the pictured devices, and meters in their panels. */

/* The display on the front of the unit, drawn live.
 *
 * Both photographs were taken with the screen on, so the Hardware page showed a
 * UFX+ whose meters were frozen on whatever RME's studio was playing when
 * the shot was taken, and an ADI-2 reading "Main Output 1/2  -4.2  AES
 * 44.1" for a unit set to something else. A still photograph of a display
 * is the one part of a product shot that is actively wrong, and it is
 * wrong in the most convincing way there is: a screen full of plausible
 * numbers is exactly what a working screen looks like.
 *
 * RMEdiy has the real numbers for both - TotalMix's level stream for the
 * UFX+, the SysEx parameter model for the ADI-2 - so the screen area is
 * covered with a canvas and painted from them. The rectangles are measured
 * off each photograph at the zoom it needed, as fractions of the image, so
 * they hold at any render size.
 *
 * A field with no reading behind it is left blank rather than filled with
 * something plausible, which is the entire reason this exists.
 */
const SCREEN_MONO = 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace';
const RIG_SCREENS = {
  mixer: drawUFXScreen,
  adi2: drawADI2Screen,
  leds: drawLEDWindow,
  digits: drawDigits,
  octamic: drawOctaMicScreen,
  blank: drawBlankScreen,
};
const SCREEN_TITLES = {
  leds: "levels, from the unit",
  digits: "gain, from the unit",
  blank: "display: not reported",
};
/* A block of meter LEDs: one column a channel, one row a threshold. A row
 * named "lim" is the limiter's lamp. */
function drawLEDWindow(ctx, w, h, now, spec, scan) {
  ctx.fillStyle = "#05060a";
  ctx.fillRect(0, 0, w, h);
  const size = Math.max(1, Math.min(3, h * spec.dy * 0.55));
  const wide = spec.count === 1 ? size * 1.6 : size;
  for (let c = 0; c < spec.count; c += 1) {
    const base = `madi/${madiKeyOf(scan)}`;
    const lv = meterValues(`${base}/${spec.side}/${spec.from + c}`);
    const db = lv.length ? Math.max(...lv) : NO_LEVEL;
    const reduction = Number(state.meters?.[`${base}/gr/${spec.from + c}`]) || 0;
    spec.rows.forEach((row, r) => {
      const lit = row === "lim" ? reduction > 0 : db >= row;
      const [on, off] = row === "lim" ? ["#4d6bff", "#141a33"] : row === 0 ? ["#ff4a42", "#2b1010"]
        : row === -1 ? ["#ffd24d", "#2b2410"] : ["#35e06c", "#0d2414"];
      ctx.fillStyle = lit ? on : off;
      ctx.fillRect(w * (spec.x0 + c * spec.dx) - wide / 2, h * (spec.y0 + r * spec.dy) - size / 2, wide, size);
    });
  }
}
/* A seven-segment gain display. Segments a to g, as the bits of each digit. */
const SEVEN = { 0: 63, 1: 6, 2: 91, 3: 79, 4: 102, 5: 109, 6: 125, 7: 7, 8: 127, 9: 111, "-": 64 };
function drawDigits(ctx, w, h, now, spec, scan) {
  drawBlankScreen(ctx, w, h);
  const text = scan?.report?.displays?.[spec.n] || "";
  const digits = [...text.replace(".", "")];
  const point = text.indexOf(".") - 1;
  const dh = h * 0.68;
  const dw = Math.min(dh * 0.5, (w * 0.86) / Math.max(1, digits.length) * 0.7);
  const step = dw * 1.45;
  const left = (w - step * digits.length + step - dw) / 2;
  ctx.strokeStyle = "#2dff62";
  ctx.fillStyle = "#2dff62";
  ctx.lineWidth = Math.max(1, dw * 0.17);
  digits.forEach((ch, i) => {
    const on = SEVEN[ch] || 0;
    const x = left + i * step;
    const y = (h - dh) / 2;
    const m = dh / 2;
    const seg = [[0, 0, dw, 0], [dw, 0, dw, m], [dw, m, dw, dh], [0, dh, dw, dh], [0, m, 0, dh], [0, 0, 0, m], [0, m, dw, m]];
    ctx.beginPath();
    seg.forEach(([x1, y1, x2, y2], bit) => {
      if (on >> bit & 1) { ctx.moveTo(x + x1, y + y1); ctx.lineTo(x + x2, y + y2); }
    });
    ctx.stroke();
    if (i === point) ctx.fillRect(x + dw * 1.12, y + dh - ctx.lineWidth / 2, ctx.lineWidth, ctx.lineWidth);
  });
}
function drawBlankScreen(ctx, w, h) {
  ctx.fillStyle = "#0b0d0c";
  ctx.fillRect(0, 0, w, h);
}
// The OctaMic XTC's display: each mic's gain, which its dump carries.
function drawOctaMicScreen(ctx, w, h, now, spec, scan) {
  drawBlankScreen(ctx, w, h);
  const rows = scan?.report?.table?.rows || [];
  ctx.textBaseline = "middle";
  ctx.font = `${Math.max(6, h * 0.12)}px ${SCREEN_MONO}`;
  rows.forEach((row, i) => {
    const x = i < 4 ? 0.04 : 0.53;
    const y = h * (0.16 + (i % 4) * 0.225);
    ctx.textAlign = "left";
    ctx.fillStyle = "#6f7782";
    ctx.fillText(row[0], w * x, y);
    ctx.textAlign = "right";
    ctx.fillStyle = "#e8eef6";
    ctx.fillText(row[1], w * (x + 0.43), y);
  });
}
// Canvases to repaint while the Hardware page is open. Rebuilt by renderRig,
// because the cards are rebuilt wholesale and a canvas from the previous
// render is detached and would be painted into nothing.
let rigScreens = [];
// Canvases on the Hardware page driven by the shared meter painter.
let rigMeters = [];
/* The cards are rebuilt wholesale, so a canvas from before is detached and
 * painting into it is painting into nothing. */
function dropRigScreens() { rigScreens = []; }
function dropDetachedRigMeters() {
  if (rigMeters.some((m) => !m.canvas.isConnected)) rigMeters = rigMeters.filter((m) => m.canvas.isConnected);
}
/* A screen's size is measured once per layout, not per paint. Reading
 * clientWidth straight after hidpi() has written the canvas's style forces
 * a synchronous layout, and that ran every frame for each screen. The cache
 * is the one invalidateWidths() drops on resize, theme and view changes. */
function screenSize(canvas) {
  let size = screenSizes.get(canvas);
  if (!size) {
    size = { w: canvas.clientWidth, h: canvas.clientHeight };
    screenSizes.set(canvas, size);
  }
  return size;
}
function paintRigScreens(now = performance.now()) {
  for (const { canvas, spec, slug, unit } of rigScreens) {
    if (!canvas.isConnected) continue;
    const { w, h } = screenSize(canvas);
    if (w < 4 || h < 4) continue;
    const ctx = hidpi(canvas, w, h);
    forRigUnit(unit, () => RIG_SCREENS[spec.draw](ctx, w, h, now, spec, rigScanFor(slug)));
  }
}
// The UFX+'s screen is two meter blocks - inputs above outputs - over a
// status strip. Ours is the same, fed from the OSC level stream.
function drawUFXScreen(ctx, w, h, now = performance.now()) {
  ctx.fillStyle = "#07090b";
  ctx.fillRect(0, 0, w, h);

  const strip = Math.max(8, h * 0.12);
  const blockH = (h - strip) / 2;
  drawScreenMeters(ctx, 0, 0, w, blockH, screenLevels("in", now), "IN");
  drawScreenMeters(ctx, 0, blockH, w, blockH, screenLevels("out", now), "OUT");

  const t = state.status?.totalmix;
  ctx.fillStyle = "#c9ced6";
  ctx.fillRect(0, h - strip, w, strip);
  ctx.fillStyle = "#13161a";
  ctx.font = `${Math.max(6, strip * 0.62)}px ${SCREEN_MONO}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const bits = [];
  if (t?.reported?.dsp !== undefined) bits.push(`DSP ${t.reported.dsp}%`);
  if (t?.online !== undefined) bits.push(t.online ? "OSC" : "OFFLINE");
  ctx.fillText(bits.join("  "), 3, h - strip / 2);
}
// The first 32 of a bus, in index order, stopping at the first gap. The
// hardware screen shows a fixed set of blocks; this shows what is there.
/* The UFX+ screen's bars, read the way every other meter is: through the
 * jitter buffer and a ballistic. They read state.meters raw, so they moved
 * in TotalMix's uneven steps - a bar standing still for a missed update and
 * then jumping - while the meters beside them on the same page were
 * smoothed. That was the stutter on the Hardware page. */
function screenLevels(bus, now = performance.now()) {
  const out = [];
  for (let i = 0; i < 32; i++) {
    const key = `${bus}/${i}`;
    if (state.meters?.[key] === undefined) break;
    const values = meterValues(key, "digital");
    const raw = values.length ? Math.max(...values) : NO_LEVEL;
    out.push(ballistic(`screen:${key}`, raw, now));
  }
  return out;
}
function drawScreenMeters(ctx, x, y, w, h, levels, label) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const head = Math.max(5, h * 0.18);
  ctx.fillStyle = "#6f7782";
  ctx.font = `${Math.max(5, head * 0.78)}px ${SCREEN_MONO}`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText(label, x + 2, y + 1);
  if (levels.length) {
    const floor = signalFloor();
    const top = y + head;
    const barH = Math.max(2, h - head - 2);
    const gap = levels.length > 24 ? 0 : 1;
    const barW = Math.max(1, (w - 4) / levels.length - gap);
    levels.forEach((db, i) => {
      const frac = Math.max(0, Math.min(1, (db - floor) / (MAX_DB - floor)));
      const bh = frac * barH;
      ctx.fillStyle = db >= -0.5 ? "#ff5050" : db >= -6 ? "#ffd24d" : "#4ddc6a";
      ctx.fillRect(x + 2 + i * (barW + gap), top + barH - bh, barW, bh);
    });
  }
  ctx.restore();
}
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
/* The strip: clock source, rate and basic mode, in the unit's shorthand.
 * Anything the device has not reported is left out rather than filled
 * in, so a short strip means a quiet device and never a guessed one. */
function adi2StatusBar() {
  const bits = [];
  for (const name of ["Clock Source", "Sample Rate", "Basic Mode"]) {
    const got = adiNamed(name, 12);
    if (got === null || got.value === undefined || got.value === null) continue;
    bits.push(String(got.value).replace(/\s*kHz$/i, "k"));
  }
  return bits.length ? bits.join("  ") : "no reply";
}
function drawADI2Screen(ctx, w, h) {
  ctx.fillStyle = "#07090b";
  ctx.fillRect(0, 0, w, h);
  const a = state.status?.adi;
  const strip = Math.max(9, h * 0.16);
  ctx.textBaseline = "middle";

  const blocks = a?.status_loaded ? adi2Blocks() : [];
  if (!blocks.length) {
    ctx.textAlign = "center";
    ctx.fillStyle = "#6f7782";
    ctx.font = `${Math.max(7, h * 0.14)}px ${SCREEN_MONO}`;
    ctx.fillText(a?.status_loaded ? "no values yet" : "no reply", w / 2, h * 0.4);
  }

  const body = h - strip;
  const slot = body / Math.max(1, blocks.length);
  blocks.forEach((b, n) => {
    const top = n * slot;
    ctx.textAlign = "left";
    ctx.fillStyle = "#e8eef6";
    ctx.font = `${Math.max(6, slot * 0.26)}px ${SCREEN_MONO}`;
    ctx.fillText(b.name, 4, top + slot * 0.21);
    // The volume is the number you are looking for, so it is the one
    // drawn big - as it is on the unit.
    ctx.textAlign = "right";
    ctx.fillStyle = "#79d7e4";
    ctx.font = `${Math.max(9, slot * 0.46)}px ${SCREEN_MONO}`;
    ctx.fillText(b.vol, w - 4, top + slot * 0.52);
    ctx.textAlign = "left";
    ctx.fillStyle = "#6f7782";
    ctx.font = `${Math.max(5, slot * 0.21)}px ${SCREEN_MONO}`;
    if (b.ref) ctx.fillText(b.ref, 4, top + slot * 0.52);
    if (b.tone) ctx.fillText(b.tone, 4, top + slot * 0.80);
  });

  ctx.fillStyle = "#c9ced6";
  ctx.fillRect(0, h - strip, w, strip);
  ctx.fillStyle = "#13161a";
  ctx.textAlign = "left";
  ctx.font = `${Math.max(6, strip * 0.58)}px ${SCREEN_MONO}`;
  ctx.fillText(adi2StatusBar(), 4, h - strip / 2);
}
