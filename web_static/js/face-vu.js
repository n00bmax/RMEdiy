/* The needle meter, and the same dial for a converter that reports steps. */

/* The dial of a moving-coil meter: a flat arc as wide as the cell, turned about a point
 * at or under its foot, with the numbers outside the arc where the needle cannot cover
 * them. A lower cell gets a flatter arc and not a smaller one. */
const VU_HEAD = 17, VU_FOOT = 17;
function vuDial(x, y, w, h) {
  const big = w >= 260 && h >= 130, number = big ? 11 : 9, tick = big ? 9 : 6;
  const out = tick + number / 2 + 5;        // from the arc to the middle of a number
  const foot = y + h - (big ? 24 : VU_FOOT);
  const top = y + (big ? 24 : VU_HEAD) + number / 2 + out;
  // The end of the arc and its number have to stay above the foot.
  const drop = foot - top - number / 2;
  let spread = 52, r = 0, most = 0;
  do {
    spread -= 2;
    const cos = Math.cos((spread * Math.PI) / 180);
    r = (w / 2 - number - 5) / Math.sin((spread * Math.PI) / 180) - out;
    most = (drop - 4 * cos) / (1 - cos);
  } while (r > most && spread > 26);
  // Flatter than that is no dial any more: a very wide, low cell keeps room at its sides.
  r = Math.max(12, Math.min(r, most));
  const half = (spread * Math.PI) / 180;
  // What is left of a tall cell goes above and below in equal parts.
  const spare = Math.max(0, foot - (top + r));
  return { cx: x + w / 2, cy: top + r + spare / 2, r, foot, number, tick, out, big, a0: 1.5 * Math.PI - half, a1: 1.5 * Math.PI + half };
}
const vuAt = ({ cx, cy }, a, d) => [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
function vuLine(ctx, dial, a, from, to) {
  ctx.beginPath();
  ctx.moveTo(...vuAt(dial, a, from));
  ctx.lineTo(...vuAt(dial, a, to));
  ctx.stroke();
}
function vuArc(ctx, { cx, cy, r }, from, to, colour, alpha) {
  if (to - from < 0.002) return;
  ctx.strokeStyle = colour;
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(cx, cy, r, from, to);
  ctx.stroke();
  ctx.globalAlpha = 1;
}
/* The left dial of a pair draws the panel of both, so there is no line between them. */
function vuPanel(ctx, t, x, y, w, h, half) {
  if (half === 1) return;
  if (half === 0) w *= 2;
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  ctx.strokeStyle = t["--line"];
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
}
/* The numbers outside the arc. They come in order of how much they matter and are
 * printed while they clear those already there. Gives the ones printed. */
function vuNumbers(ctx, dial, marks) {
  const kept = [], far = dial.r + dial.out;
  ctx.font = dial.font || `${dial.number}px ${CANVAS_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const mark of marks) {
    mark.room = (textWidth(ctx, mark.label) / 2 + 2.5) / far;
    if (kept.some((k) => Math.abs(mark.a - k.a) < mark.room + k.room)) continue;
    kept.push(mark);
    ctx.fillStyle = mark.colour;
    ctx.fillText(mark.label, ...vuAt(dial, mark.a, far));
  }
  return kept;
}
/* It comes out of the foot, thicker there than at its tip. */
function vuNeedle(ctx, t, dial, a) {
  const { cx, cy, r, foot, big } = dial, start = Math.min(foot, cy), base = big ? 1.8 : 1.1;
  const [tx, ty] = vuAt(dial, a, r - (big ? 5 : 3)), bx = cx + (tx - cx) * ((cy - start) / Math.max(1, cy - ty));
  ctx.fillStyle = t["--text"];
  ctx.beginPath();
  ctx.moveTo(bx - base, start);
  ctx.lineTo(tx - 0.4, ty);
  ctx.lineTo(tx + 0.4, ty);
  ctx.lineTo(bx + base, start);
  ctx.closePath();
  ctx.fill();
  if (cy >= foot) return;
  ctx.beginPath();
  ctx.arc(cx, cy, big ? 7 : 4, 0, 2 * Math.PI);
  ctx.fill();
}
/* The foot covers where the needle turns, and carries the figure and the lamp for full
 * scale. Gives the height of its middle. */
function vuFoot(ctx, t, x, y, w, h, { cx, foot, big }, over, figure, half) {
  const middle = (foot + y + h - 3) / 2 + 0.5;
  const from = half === 1 ? x : x + 3, wide = x + w - (half === 0 ? 0 : 3) - from;
  ctx.fillStyle = t["--panel"];
  ctx.fillRect(from, foot, wide, y + h - 3 - foot);
  ctx.fillStyle = t["--line"];
  ctx.fillRect(from, foot, wide, 1);
  ctx.fillStyle = t["--meter-clip"];
  ctx.globalAlpha = over ? 1 : 0.25;
  ctx.beginPath();
  ctx.arc(x + w - 11, middle, big ? 4 : 3, 0, 2 * Math.PI);
  ctx.fill();
  ctx.globalAlpha = 1;
  if (!meterOpts.readout) return middle;
  ctx.font = `600 ${big ? 13 : 10}px ${CANVAS_FONT}`;
  ctx.textAlign = "center";
  ctx.fillStyle = t["--text"];
  ctx.fillText(figure, cx, middle);
  return middle;
}
function vuName(ctx, t, x, y, w, { big }, name, speaker) {
  const middle = y + (big ? 14 : 10);
  ctx.font = `600 ${big ? 12 : 10}px ${CANVAS_FONT}`;
  ctx.textAlign = "left";
  ctx.fillStyle = speaker.present === false ? t["--text-faint"] : t["--text"];
  const label = fitText(ctx, name, w - 18);
  ctx.fillText(label, x + 8, middle);
  if (speaker.rms) drawRMSMark(ctx, x + w - 8, middle, x + 8 + textWidth(ctx, label));
}
function drawVU(ctx, x, y, w, h, speaker, now) {
  if (meterOpts.vuDial !== "theme") return drawStudioVU(ctx, x, y, w, h, speaker, now);
  /* The needle points at the level in dBFS, on a scale printed in dBFS: the floor at the
   * left stop and full scale at the right, as on the digital ladders. A 0 VU alignment
   * made ordinary music read +6. The 300 ms integration is how the needle moves and is
   * done by the caller (resolveLevel), not here. */
  const t = theme(), LO = -meterFloor(now, "analogue"), dial = vuDial(x, y, w, h), { r, foot, number, tick, big, a0, a1 } = dial;
  const level = Number.isFinite(speaker.db) ? speaker.db : LO;
  const angle = (db) => a0 + ((clamp(db, LO, 0) - LO) / -LO) * (a1 - a0), shown = angle(level);

  ctx.save();
  vuPanel(ctx, t, x, y, w, h, speaker.half);
  // The scale, in the colours of the other faces, lit up to the needle.
  ctx.lineWidth = big ? 5 : 3;
  for (const [from, to, token] of [[LO, -20, "--meter-low"], [-20, -9, "--meter-mid"], [-9, -3, "--meter-high"], [-3, 0, "--meter-clip"]]) {
    if (to <= LO) continue;
    const start = angle(from), end = angle(to), lit = clamp(shown, start, end);
    vuArc(ctx, dial, start, lit, t[token], 1);
    vuArc(ctx, dial, lit, end, t[token], 0.28);
  }
  const marks = [0, LO, -20, -10, -40, -6, -30, -3, -60, -50, -70, -80, -90].filter((db, i, all) => db >= LO && all.indexOf(db) === i)
    .map((db) => ({ label: String(db), a: angle(db), colour: db >= -3 ? t["--meter-clip"] : t["--text-dim"] }));
  const named = vuNumbers(ctx, dial, marks);
  ctx.lineWidth = 1;
  for (const mark of marks) {
    ctx.strokeStyle = mark.colour;
    vuLine(ctx, dial, mark.a, r + 3, r + (named.includes(mark) ? tick : tick - 2));
  }
  // The highest peak lately, on the arc.
  const held = Math.max(...laneSides(speaker).map((side) => heldPeak(side, speaker, now)));
  if (held > LO) {
    ctx.strokeStyle = holdColour(t) || t["--text"];
    ctx.lineWidth = big ? 3 : 2;
    vuLine(ctx, dial, angle(held), r - (big ? 7 : 5), r + 2);
  }
  vuNeedle(ctx, t, dial, shown);
  const figure = faceText(speaker, big ? "vuBig" : "vu", level <= LO && !speaker.rms ? "--" : `${printedText(speaker.db, speaker)}${big ? " dBFS" : ""}`);
  const middle = vuFoot(ctx, t, x, y, w, h, dial, speaker.over, figure, speaker.half);

  /* The balance and the phase have the corners under the arc, which the needle does not
   * reach. A flat dial has no corners and one of them stands in its foot. */
  const { lean, phase, link } = vuMarks(speaker, now);
  const wide = Math.min(big ? 72 : 36, w * 0.24);
  if (foot - vuAt(dial, a0, r - 4)[1] - number >= 14) {
    drawBalanceMark(ctx, x + 9, foot - 9, wide, lean, LEAN_RANGE);
    drawPhaseDot(ctx, x + w - 9 - wide, foot - 9, wide, phase, link);
  } else {
    const room = Math.min(36, w / 2 - (meterOpts.readout ? 34 : 14));
    if (lean !== undefined && (speaker.half !== undefined || speaker.linked || phase === undefined)) drawBalanceMark(ctx, x + 8, middle, room, lean, LEAN_RANGE);
    else drawPhaseDot(ctx, x + 8, middle, room, phase, link);
  }
  vuName(ctx, t, x, y, w, dial, speaker.label, speaker);
  ctx.restore();
}
/* What a dial shows beside its needle: how much louder one side is, and the phase. */
function vuMarks(speaker, now) {
  const link = speaker.linked || shownLink(speaker);
  if (speaker.half !== undefined || speaker.linked) return { lean: speaker.lean, phase: speaker.phase, link };
  return { lean: leanOf(speaker, now, "analogue"), phase: speaker.phase ?? pairCorrelation(phasePair(speaker)), link };
}
/* Two linked channels with a dial each share the two as the halves of a pair do: the
 * balance on the left one, the phase on the right one. `shown` is every channel with a dial
 * in sight, because one whose partner is not there keeps both. */
function shareVuMarks(levels, shown, now) {
  for (const level of levels) {
    if (!level || level.half !== undefined || level.sides?.length === 2 || level.keys?.length > 1) continue;
    const key = level.keys?.[0] || level.key, pair = key && linkedPair(key);
    if (!pair || !pair.every((k) => shown.has(k))) continue;
    level.linked = pair;
    if (pair[0] === key) level.lean = leanOf({ key }, now, "analogue");
    else level.phase = pairCorrelation(pair);
  }
}
/* A pair on needles is two dials side by side, under one name. */
function vuHalves(level) {
  if (level.sides?.length !== 2) return [level];
  const phase = pairCorrelation(phasePair(level));
  return level.sides.map((side, i) => ({ ...side, half: i, label: i ? "R" : `${level.label} \u00b7 L`,
    ...(i ? { phase } : { lean: pairLean(level.sides) }) }));
}
/* A converter that reports steps, on a dial. Its scale is the eight steps, equally wide,
 * and the needle stands in the middle of the reported one: it never points between two. */
function drawADI8QSDial(ctx, x, y, w, h, speaker) {
  if (meterOpts.vuDial !== "theme") return drawStudioSteps(ctx, x, y, w, h, speaker);
  const t = theme(), step = adi8qsStep(speaker.raw !== undefined ? speaker.raw : speaker.db);
  const dial = vuDial(x, y, w, h), count = ADI8QS_LABELS.length, each = (dial.a1 - dial.a0) / count;
  const middleOf = (i) => dial.a0 + (i + 0.5) * each, gap = 1.2 / dial.r;
  ctx.save();
  vuPanel(ctx, t, x, y, w, h);
  ctx.lineWidth = dial.big ? 8 : 5;
  for (let i = 0; i < count; i += 1) {
    vuArc(ctx, dial, dial.a0 + i * each + gap, dial.a0 + (i + 1) * each - gap, adi8qsSegColour(t, i + 1), step >= i + 1 ? 1 : 0.22);
  }
  vuNumbers(ctx, dial, [7, 0, 2, 4, 1, 6, 3, 5].map((i) => ({ label: ADI8QS_LABELS[i], a: middleOf(i), colour: i >= 6 ? t["--meter-clip"] : t["--text-dim"] })));
  vuNeedle(ctx, t, dial, step <= 0 ? dial.a0 : middleOf(Math.min(step, count) - 1));
  const middle = vuFoot(ctx, t, x, y, w, h, dial, step >= 7, dial.big ? adi8qsBand(step) : adi8qsBandShort(step));
  const limit = adi8qsLimiter(speaker);
  if (limit > 0 && w >= 120) {
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.textAlign = "left";
    ctx.fillStyle = t["--meter-clip"];
    ctx.fillText(`lim -${limit.toFixed(0)}`, x + 8, middle);
  }
  vuName(ctx, t, x, y, w, dial, dial.big ? speaker.label : adi8qsShortName(speaker.label), speaker);
  ctx.restore();
}
