/* The studio dial of the needle meter: a lit, printed face in a dark frame. It is drawn on
 * a plate of 480 by 281 and scaled as one piece, so its proportions are the same at every
 * size. A cell of another shape gets more face around the dial and never a stretched one.
 * The colours are the instrument's own and no theme changes them. The yellow light, the
 * black frame, the thick red end and the PEAK lamp are those of TEAC's MB-20. */
const STUDIO = { ink: "#24211a", red: "#c92c1a", blue: "#147385", soft: "#5a4d2c80", dim: "#66582f", foot: "#101113" };
const PLATE = { w: 480, face: 225, foot: 56, pivot: 305, r: 224, half: 0.96 };
const PLATE_RATIO = 0.585;      // height to width of a cell, frame included
const PLATE_MOST = 560;         // wider than that a dial is only bigger, not easier to read
/* On the hardware's own scale, as on TEAC's MB-20, the needle moves with the voltage from
 * -20 to +3 around the reference level. Otherwise the scale is printed in dBFS. */
const vuHardware = () => meterOpts.vuDial === "vu";
const VU_TOP = 10 ** (3 / 20);

function studioDial(x, y, w, h, half) {
  const edge = clamp(Math.min(w * 0.022, h * 0.04), 3, 9);
  const left = half === 1 ? 0 : edge, right = half === 0 ? 0 : edge;   // no frame inside a pair
  const fx = x + left, fy = y + edge, fw = w - left - right, fh = h - edge * 2;
  const foot = Math.max(16, fh * 0.2), faceH = fh - foot;
  const s = Math.min((w - edge * 2) / PLATE.w, faceH / PLATE.face);
  const cx = fx + fw / 2, top = fy + (faceH - PLATE.face * s) / 2;
  const number = Math.max(8.5, 14 * s), tick = Math.max(4, 15 * s), full = s >= 0.6;
  return { x, y, w, h, half, edge, fx, fy, fw, fh, faceH, s, cx, top, full, number, tick, footTop: fy + faceH, foot,
    cy: top + PLATE.pivot * s, r: PLATE.r * s, out: tick + number / 2 + 2.5, font: `bold ${number}px Arial, sans-serif`,
    a0: 1.5 * Math.PI - PLATE.half, a1: 1.5 * Math.PI + PLATE.half,
    px: (v) => cx + (v - PLATE.w / 2) * s, py: (v) => top + v * s };
}
/* On whole pixels of the screen: a seam between two would show as a line in a pair. */
function studioSnap(x, y, w, h) {
  const dpr = screenScale(), on = (v) => Math.round(v * dpr) / dpr;
  return [on(x), on(y), on(x + w) - on(x), on(y + h) - on(y)];
}
function studioText(ctx, text, x, y, font, colour, align = "center") {
  ctx.font = font;
  ctx.fillStyle = colour;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
}
function studioPlate(ctx, d) {
  const corner = Math.min(12, d.edge * 1.4), [l, r] = [d.half === 1 ? 0 : 1, d.half === 0 ? 0 : 1];
  const fill = (style, x, y, w, h, radius) => {
    ctx.fillStyle = style;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, [l * radius, r * radius, r * radius, l * radius]);
    ctx.fill();
  };
  const metal = ctx.createLinearGradient(0, d.y, 0, d.y + d.h);
  metal.addColorStop(0, "#3c3e40");
  metal.addColorStop(0.03, "#292b2d");
  metal.addColorStop(0.15, "#1b1c1e");
  metal.addColorStop(1, "#111213");
  fill(metal, d.x, d.y, d.w, d.h, corner);
  const lip = Math.min(2, d.edge / 2);
  fill("#0c0f12", d.fx - l * lip, d.fy - lip, d.fw + (l + r) * lip, d.fh + lip * 2, corner * 0.6);
  // A pair is one plate with one lamp behind it, so nothing gets darker where the halves meet.
  const alone = d.half === undefined, lamp = alone ? d.cx : d.half ? d.fx : d.fx + d.fw;
  const reach = alone ? Math.max(278 * d.s, d.fw * 0.56) : d.fw * 1.1;
  const light = ctx.createRadialGradient(lamp, d.py(74), 10 * d.s, lamp, d.py(80), reach);
  light.addColorStop(0, "#fff7cf");
  light.addColorStop(0.62, "#f7e5a0");
  light.addColorStop(1, "#bf9f52");
  const shade = ctx.createLinearGradient(0, d.fy, 0, d.footTop);
  for (const [at, colour] of [[0, "#23170772"], [0.06, "#24180412"], [0.22, "#23170700"], [0.85, "#23170700"], [1, "#25190126"]]) shade.addColorStop(at, colour);
  for (const style of [light, shade]) {
    ctx.fillStyle = style;
    ctx.fillRect(d.fx, d.fy, d.fw, d.faceH);
  }
}
/* The marks of a scale: where each stands, and which get a number first. */
function studioScale(LO) {
  const span = 2 * PLATE.half, from = 1.5 * Math.PI - PLATE.half, ref = vuReference();
  if (vuHardware()) {
    const at = (vu) => from + clamp(10 ** (vu / 20) / VU_TOP, 0, 1) * span;
    return { at, needle: (db) => at(db - ref), red: 0, names: [0, 3, -20, -10, -5, -3, -7, -1, 1, 2], fine: () => [-15, -9, -8, -6, -4, -2, -0.5, 0.5, 1.5, 2.5],
      label: (n) => String(Math.abs(n)), under: `0 VU = ${ref} dBFS` };
  }
  const at = (db) => from + ((clamp(db, LO, 0) - LO) / -LO) * span;
  const names = [0, LO, ref, -30, -40, -6, -12, -50, -9, -3, -24, -60, -70, -80].filter((n, i, all) => n >= LO && all.indexOf(n) === i);
  return { at, needle: at, red: -3, ref, names, label: (n) => (n < 0 ? `\u2212${-n}` : "0"), under: "dBFS",
    fine: (r) => { const step = [1, 2, 5].find((n) => (n * span * r) / -LO >= 3.4) || 10; return Array.from({ length: Math.floor(-LO / step) + 1 }, (_, i) => -i * step); } };
}
function studioFace(ctx, d, scale) {
  studioPlate(ctx, d);
  const { s, r } = d, colour = (n) => (n >= scale.red && (n > 0 || scale.red < 0) ? STUDIO.red : n === scale.ref ? STUDIO.blue : STUDIO.ink);
  const arc = (from, to, radius, width, ink) => { ctx.lineWidth = width; vuArc(ctx, { ...d, r: radius }, from, to, ink, 1); };
  arc(d.a0, scale.at(scale.red), r, Math.max(1.2, 2.5 * s), STUDIO.ink);
  const band = Math.max(3, 7 * s);
  arc(scale.at(scale.red), d.a1, r + band / 2 - 0.6, band, STUDIO.red);
  if (d.full) arc(d.a0, d.a1, r - 6 * s, 0.8, STUDIO.soft);
  ctx.lineWidth = Math.max(0.7, s);
  for (const n of scale.fine(r)) {
    ctx.strokeStyle = colour(n);
    vuLine(ctx, d, scale.at(n), r + s, r + (n % 5 === 0 ? 0.68 : 0.42) * d.tick);
  }
  const named = vuNumbers(ctx, d, scale.names.map((n) => ({ n, label: scale.label(n), a: scale.at(n), colour: colour(n) })));
  ctx.lineWidth = Math.max(1.2, 2 * s);
  for (const { n } of named) { ctx.strokeStyle = colour(n); vuLine(ctx, d, scale.at(n), r + s, r + d.tick); }
  if (scale.ref > -Infinity) {
    ctx.strokeStyle = STUDIO.blue;
    ctx.lineWidth = Math.max(1.4, 2.4 * s);
    vuLine(ctx, d, scale.at(scale.ref), r - 17 * s, r);
  }
  studioText(ctx, "VU", d.cx, d.py(143), `600 ${Math.max(11, 28 * s)}px Arial, Helvetica, sans-serif`, STUDIO.ink);
  if (d.full) studioText(ctx, scale.under, d.cx, d.py(167), `bold ${Math.max(8.5, 12 * s)}px Arial, sans-serif`, STUDIO.dim);
}
/* The face does not change from frame to frame, so it is drawn once for each size. By its
 * size in pixels of the screen and not by its place: studioSnap puts every dial on whole
 * pixels, so one picture fits all of them. */
function studioCached(ctx, d, name, draw) {
  if (!drawPicture(ctx, `studio|${name}|${d.half}`, d.x, d.y, d.w, d.h, (on) => draw(on, studioDial(0, 0, d.w, d.h, d.half)))) draw(ctx, d);
}
function studioNeedle(ctx, d, a) {
  // From its axis, which lies under the foot, cut off where the foot begins.
  const [tx, ty] = vuAt(d, a, d.r - 4 * d.s), end = Math.min(d.footTop, d.cy), k = (d.cy - end) / (d.cy - ty);
  const bx = d.cx + (tx - d.cx) * k, base = Math.max(1, 4 * d.s * (1 - k)), tip = Math.max(0.4, 0.65 * d.s);
  const pointer = (off, colour) => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.moveTo(bx - base + off, end);
    ctx.lineTo(tx - tip + off, ty + off);
    ctx.lineTo(tx + tip + off, ty + off);
    ctx.lineTo(bx + base + off, end);
    ctx.fill();
  };
  pointer(Math.max(1.5, 3 * d.s), "#43291135");
  pointer(0, STUDIO.ink);
}
/* The held peak: a red triangle under the arc. */
function studioHeld(ctx, d, a) {
  ctx.fillStyle = STUDIO.red;
  ctx.beginPath();
  ctx.moveTo(...vuAt(d, a, d.r - 2 * d.s));
  ctx.lineTo(...vuAt(d, a - 0.034, d.r - 20 * d.s));
  ctx.lineTo(...vuAt(d, a + 0.034, d.r - 20 * d.s));
  ctx.closePath();
  ctx.fill();
}
/* The foot with the cover over the coil, which hides where the needle turns. */
function studioFootPlate(ctx, d) {
  const { s, footTop: top, full } = d, bottom = d.fy + d.fh;
  const metal = ctx.createLinearGradient(0, d.py(200), 0, top + 4 * s);
  metal.addColorStop(0, "#3a3c3e");
  metal.addColorStop(0.15, "#1d1f21");
  metal.addColorStop(1, STUDIO.foot);
  ctx.fillStyle = metal;
  ctx.fillRect(d.fx, top, d.fw, bottom - top);
  ctx.beginPath();
  ctx.moveTo(d.px(162), top + 0.5);
  ctx.quadraticCurveTo(d.cx, top - 51 * s, d.px(318), top + 0.5);
  ctx.fill();
  if (full) for (const side of [-37, 37]) {
    const sx = d.cx + side * s, sy = top - 6 * s;
    for (const [radius, colour] of [[5, "#090c10"], [4, "#66696a"], [3.4, "#303338"]]) {
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.arc(sx, sy, radius * s, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.strokeStyle = "#0c0f10";
    ctx.lineWidth = 1.3 * s;
    ctx.beginPath();
    ctx.moveTo(sx - 2.5 * s, sy + 0.5 * s);
    ctx.lineTo(sx + 2.5 * s, sy - 0.5 * s);
    ctx.stroke();
  }
}
/* The lamp for full scale. Out, it is part of the face. */
function studioLamp(ctx, d, over) {
  const { s, full } = d;
  const lamp = Math.max(2.5, 6 * s), lampX = d.fx + d.fw - Math.max(8, 26 * s), lampY = d.fy + Math.max(8, 24 * s);
  if (full) studioText(ctx, "PEAK", lampX, lampY + 14 * s, `bold ${Math.max(7, 8.5 * s)}px Arial, sans-serif`, STUDIO.ink);
  ctx.fillStyle = over ? "#ff2f1c" : "#7d3324";
  if (over) { ctx.shadowColor = "#ff2f1c"; ctx.shadowBlur = lamp * 2; }
  ctx.beginPath();
  ctx.arc(lampX, lampY, lamp, 0, 2 * Math.PI);
  ctx.fill();
  ctx.shadowBlur = 0;
}
/* `held` is left out where nothing is held. */
function studioFoot(ctx, d, { name, tag, figure, held, over, faint }) {
  const { s, footTop: top, full } = d, middle = top + d.foot / 2 + 0.5;
  const from = onPixel(Math.max(d.y, top - 56 * s)) - d.y;
  if (!drawPicture(ctx, `studio|foot|${d.h}|${d.half}`, d.x, d.y + from, d.w, d.h - from, (on) => studioFootPlate(on, studioDial(0, -from, d.w, d.h, d.half)))) studioFootPlate(ctx, d);
  if (over) studioCached(ctx, d, "lamp", (on, at) => studioLamp(on, at, true));
  const ink = faint ? "#7d858d" : "#ecf0f3", nameX = d.fx + Math.max(5, 17 * s), readout = meterOpts.readout && figure;
  const mono = (size) => `bold ${size}px Consolas, ui-monospace, monospace`, small = `bold ${Math.max(9, 12 * s)}px Arial, sans-serif`;
  let edge = d.fx + d.fw - Math.max(5, 14 * s);
  if (full && readout) {
    if (held !== undefined) {
      studioText(ctx, held, edge - 4 * s, middle, mono(22 * s), parseFloat(held) >= -3 ? "#ff9479" : "#e6e9eb", "right");
      edge -= 4 * s + textWidth(ctx, "-88.8") + 9 * s;
      studioText(ctx, "HOLD", edge, middle, small, "#b9c0c8", "right");
      edge -= textWidth(ctx, "HOLD") + 20 * s;
    }
    studioText(ctx, figure, edge, middle, mono(24 * s), "#ffda99", "right");
    edge -= textWidth(ctx, figure.length > 5 ? figure : "-88.8") + 9 * s;
    if (tag) {
      studioText(ctx, tag, edge, middle, small, "#b9c0c8", "right");
      edge -= textWidth(ctx, tag);
    }
    edge -= 10 * s;
  } else if (readout) {
    studioText(ctx, figure, edge, middle, mono(Math.max(10.5, 24 * s)), "#ffda99", "right");
    edge -= textWidth(ctx, figure) + 6;
  }
  ctx.font = `600 ${clamp(17 * s, 10, 17)}px ${CANVAS_FONT}`;
  studioText(ctx, fitText(ctx, name, edge - nameX), nameX, middle, ctx.font, ink, "left");
}
/* A flat edgewise meter in a lower corner of the face, after Hoyt's 685: a straight
 * scale, with an upright red pointer that comes up out of the foot. It is printed on the
 * face, with nothing behind it. One shows the balance of a pair, L to R, the other its
 * phase, from opposite to alike. `share` is -1 to 1, and null while there is no reading:
 * the scale is then there without a pointer. */
function studioEdgewise(ctx, d, corner, share, { marks, name, bad }) {
  const w = d.full ? 84 * d.s : Math.max(34, 112 * d.s), h = d.full ? 40 * d.s : Math.max(13, 30 * d.s);
  const x = corner ? d.px(PLATE.w - 5) - w : d.px(5), y = d.footTop - h;
  const pad = w * 0.11, at = (v) => x + w / 2 + v * (w / 2 - pad), line = y + h * (d.full ? 0.72 : 0.6), thick = Math.max(1, 1.3 * d.s);
  if (bad) {
    ctx.fillStyle = STUDIO.red;
    ctx.fillRect(at(-1), line - thick, at(0) - at(-1), Math.max(thick, h * 0.1));
  }
  for (const v of d.full ? [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1] : [-1, -0.5, 0, 0.5, 1]) {
    const tall = h * (v % 1 === 0 ? 0.2 : 0.12);
    ctx.fillStyle = bad && v < 0 ? STUDIO.red : STUDIO.ink;
    ctx.fillRect(at(v) - thick / 2, line - tall, thick, tall);
  }
  ctx.fillStyle = STUDIO.ink;
  ctx.fillRect(at(bad ? 0 : -1), line - thick, at(1) - at(bad ? 0 : -1), thick);
  if (d.full) {
    const font = `bold ${Math.max(7, 8.5 * d.s)}px Arial, sans-serif`;
    marks.forEach((text, i) => studioText(ctx, text, at(i - 1), y + h * 0.4, font, bad && !i ? STUDIO.red : STUDIO.ink));
    studioText(ctx, name, x + w / 2, y + h * 0.13, `${Math.max(6, 6.5 * d.s)}px Arial, sans-serif`, STUDIO.dim);
  }
  if (!Number.isFinite(share)) return;
  const wide = Math.max(1.5, 2 * d.s), to = at(clamp(share, -1, 1)) - wide / 2, tip = line - h * (d.full ? 0.2 : 0.34);
  ctx.fillStyle = "#43291140";
  ctx.fillRect(to + wide, tip + 1, wide * 0.6, d.footTop - tip);
  ctx.fillStyle = "#e8371f";
  ctx.fillRect(to, tip, wide, d.footTop - tip + 1);
}
function studioBalance(ctx, d, lean) {
  // Positive is louder on the left, and the pointer goes there.
  studioEdgewise(ctx, d, 0, lean === null ? null : -lean / LEAN_RANGE, { marks: ["L", "0", "R"], name: "BALANCE" });
}
function studioPhase(ctx, d, phase, pair) {
  const w = Math.max(34, (d.full ? 84 : 112) * d.s), h = Math.max(13, 40 * d.s);
  notePhaseSpot(ctx, { x: d.px(PLATE.w - 5) - w, y: d.footTop - h, w, h }, pair);
  studioEdgewise(ctx, d, 1, phase, { marks: ["\u22121", "0", "+1"], name: "PHASE", bad: true });
}
function drawStudioVU(ctx, x, y, w, h, speaker, now) {
  const LO = -meterFloor(now, "analogue"), d = studioDial(...studioSnap(x, y, w, h), speaker.half), scale = studioScale(LO);
  const level = Number.isFinite(speaker.db) ? speaker.db : LO;
  const held = Math.max(...laneSides(speaker).map((side) => heldPeak(side, speaker, now)));
  ctx.save();
  studioCached(ctx, d, `${meterOpts.vuDial}|${LO}|${vuReference()}`, (on, at) => { studioFace(on, at, scale); studioLamp(on, at, false); });
  const { lean, phase, link } = vuMarks(speaker, now);
  if (lean !== undefined) studioBalance(ctx, d, lean);
  if (phase !== undefined) studioPhase(ctx, d, phase, link);
  if (held > LO && !vuHardware()) studioHeld(ctx, d, scale.at(held));
  studioNeedle(ctx, d, scale.needle(level));
  studioFoot(ctx, d, { name: speaker.label, tag: speaker.rms ? (prePoint() ? "PRE" : "RMS") : "", over: speaker.over, faint: speaker.present === false,
    figure: faceText(speaker, "vu", level <= LO && !speaker.rms ? "--" : printedText(speaker.db, speaker)),
    held: state.peakHold ? faceText(speaker, "vuHeld", held > LO ? printedText(held, speaker) : "--") : undefined });
  ctx.restore();
}
/* A converter that reports steps: they are equally wide, and the needle stands in the
 * middle of the one reported. */
function drawStudioSteps(ctx, x, y, w, h, speaker) {
  const step = adi8qsStep(speaker.raw !== undefined ? speaker.raw : speaker.db), d = studioDial(...studioSnap(x, y, w, h));
  const count = ADI8QS_LABELS.length, each = (d.a1 - d.a0) / count, middleOf = (i) => d.a0 + (i + 0.5) * each, gap = 1.2 / d.r;
  const colour = (i) => (i >= 6 ? STUDIO.red : i >= 4 ? "#c9820c" : "#4f7f35");
  ctx.save();
  studioCached(ctx, d, "steps", (on, at) => {
    studioPlate(on, at);
    studioLamp(on, at, false);
    vuNumbers(on, at, [7, 0, 2, 4, 1, 6, 3, 5].map((i) => ({ label: ADI8QS_LABELS[i], a: middleOf(i), colour: i >= 6 ? STUDIO.red : STUDIO.ink })));
  });
  ctx.lineWidth = Math.max(4, 9 * d.s);
  for (let i = 0; i < count; i += 1) vuArc(ctx, d, d.a0 + i * each + gap, d.a0 + (i + 1) * each - gap, colour(i), step >= i + 1 ? 1 : 0.2);
  studioNeedle(ctx, { ...d, r: d.r - 5 * d.s }, step <= 0 ? d.a0 : middleOf(Math.min(step, count) - 1));
  const limit = adi8qsLimiter(speaker);
  studioFoot(ctx, d, { name: d.full ? speaker.label : adi8qsShortName(speaker.label), over: step >= 7, faint: speaker.present === false,
    figure: limit > 0 && d.full ? `lim -${limit.toFixed(0)}` : d.full ? adi8qsBand(step) : adi8qsBandShort(step) });
  ctx.restore();
}
