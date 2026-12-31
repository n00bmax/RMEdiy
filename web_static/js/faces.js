/* Meter faces: digital and VU, and the one place that picks a face. */

function drawFace(ctx, x, y, w, h, speaker, now, style) {
  // The dial has no orientation to have - it is round.
  /* The converter's own ladder is not a style the user picks: every ADI-8 QS
   * channel gets it (paintFaceGrid). */
  if (style === "adi8qs-bar") return drawADI8QSBar(ctx, x, y, w, h, speaker);
  if (style === "adi8qs") return drawADI8QS(ctx, x, y, w, h, speaker, now);
  if (style === "analogue") return drawVU(ctx, x, y, w, h, speaker, now);
  if (style === "dorrough") return drawDorrough(ctx, x, y, w, h, speaker, now);
  return drawDigital(ctx, x, y, w, h, speaker, now);
}
const isVertical = () => meterOpts.orientation === "vertical";
/* The bands printed on the face, which are what the meter is read by.
 *
 * A Dorrough's scale is not a ramp from quiet to loud. It carries five
 * printed bands - the green persistence range, the gold upper persistence
 * range, the two red reference marks, the amber Normal Peak Range and the
 * red top - and knowing which band the bar has reached is the reading.
 * This face had three thresholds spread over the whole scale instead, so
 * at a -60 dB floor two thirds of it came out one flat colour with no
 * band visible anywhere.
 *
 * The anchors are the hardware's, in dBFS. The colours are this theme's,
 * so the face belongs to the rest of the console; what is copied is the
 * structure - where the bands change, and that the reference marks are a
 * hard break in the middle rather than a step in a gradient. */
/* The colour a held peak is drawn in, for every face that draws one.
 *
 * One resolver so the digital ladder, the VU and both Dorrough
 * orientations cannot disagree - a setting that moves three of the four
 * is worse than no setting, because the one it misses looks like the
 * face is broken rather than like the option did not apply. Returns null
 * for "band", meaning draw the held peak in the colour that part of the
 * scale already uses. */
const HOLD_COLOURS = {
  peak: "--meter-peak",
  clip: "--meter-clip",
  neon: "--neon",
  neon2: "--neon-2",
  text: "--text",
};
function holdColour(t) {
  const token = HOLD_COLOURS[meterOpts.holdColour];
  if (!token) return null;
  return (t && t[token]) || cssVar(token, "#b388ff");
}
function drawVU(ctx, x, y, w, h, speaker, now) {
  // Already integrated by the caller; see paintSurround().
  /* The needle points at the level TotalMix sent, in dBFS, on a scale
   * printed in dBFS. It used to subtract a 0 VU alignment (-18 dBFS) and
   * draw a -20..+3 VU face, so a -12 dBFS channel - ordinary for mastered
   * playback - read +6 VU and pinned in the red, while every other face on
   * the page said -12. A reading that has to be converted in your head
   * before it agrees with the digital ladder beside it is a wrong reading.
   * The 300 ms integration stays: that is how the needle moves, not what
   * it says. */
  const LO = -meterFloor(now);
  const db = speaker.db;
  const vu = db === -Infinity || db === undefined || db === null || Number.isNaN(db) ? LO : db;

  // The label gets a reserved band at the top and the dial is sized from what
  // is left, so the arc can never reach up into the name. Deriving the radius
  // from the full height instead put the two on the same pixels in any cell
  // shorter than about 110px, which is every cell in a four-up grid.
  const pad = 8;
  const labelBand = 18;
  const cx = x + w / 2;
  const cy = y + h - pad;
  const dialTop = y + labelBand + 4;
  const r = Math.max(10, Math.min(w / 2 - pad, cy - dialTop));

  ctx.save();
  ctx.fillStyle = cssVar("--sunken", "#05080d");
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  ctx.strokeStyle = cssVar("--line", "#16212f");
  ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);

  // The floor at the left stop, 0 dBFS at the right, across 120 degrees:
  // the same range as the digital ladders, so the two faces agree.
  const HI = 0;
  const RED = -3;
  const A0 = Math.PI * 1.17;
  const A1 = Math.PI * 1.83;
  const angleFor = (v) => A0 + ((clamp(v, LO, HI) - LO) / (HI - LO)) * (A1 - A0);

  ctx.lineWidth = 1;
  ctx.strokeStyle = cssVar("--line-hot", "#22384f");
  ctx.beginPath();
  ctx.arc(cx, cy, r, A0, A1);
  ctx.stroke();

  // the last 3 dB before full scale
  ctx.strokeStyle = cssVar("--bad", "#ff3b30");
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, angleFor(RED), A1);
  ctx.stroke();

  // Every tick gets its mark, but a small dial cannot carry every number,
  // so numbers are accepted in order of how much they matter and only while
  // they still clear the ones already placed.
  const ticks = [0, -3, -6, -10, -20, -30, -40, -50, -60, -70, -80, -90]
    .filter((t) => t >= LO);
  const bottom = ticks[ticks.length - 1];
  const priority = [0, bottom, -20, -10, -40, -6, -30, -60, -3, -50, -70, -80, -90]
    .filter((t, i, all) => ticks.includes(t) && all.indexOf(t) === i);
  const labelR = Math.max(1, r - 13);
  ctx.font = `8px ${CANVAS_FONT}`;
  // Measure the numbers rather than assuming a width: "-20" is half again as
  // wide as "0", so a single fixed gap either lets the long ones touch or
  // throws away room the short ones did not need.
  const halfArc = (tick) => (ctx.measureText(String(tick)).width / 2 + 3) / labelR;
  const keep = [];
  for (const tick of priority) {
    const a = angleFor(tick);
    const clears = keep.every((k) =>
      Math.abs(a - angleFor(k)) >= halfArc(tick) + halfArc(k));
    if (clears) keep.push(tick);
  }

  ctx.fillStyle = cssVar("--text-dim", "#7d93aa");
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const tick of ticks) {
    const a = angleFor(tick);
    const inner = r - 5;
    ctx.strokeStyle = tick >= RED ? cssVar("--bad", "#ff3b30") : cssVar("--text-faint", "#4d6076");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    ctx.stroke();
    if (keep.includes(tick)) {
      ctx.fillText(String(tick), cx + Math.cos(a) * labelR, cy + Math.sin(a) * labelR);
    }
  }

  const a = angleFor(vu);
  ctx.strokeStyle = vu >= RED ? cssVar("--bad", "#ff3b30") : cssVar("--neon", "#00e5ff");
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(a) * (r - 3), cy + Math.sin(a) * (r - 3));
  ctx.stroke();

  ctx.fillStyle = cssVar("--text", "#d8e6f2");
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.fillText(speaker.label, cx, y + labelBand / 2);
  if (speaker.rms) drawRMSMark(ctx, x + w - 7, y + labelBand / 2, cx + textWidth(ctx, speaker.label) / 2);
  ctx.restore();
}
/* The digital face: a segmented dBFS bar with peak hold, matching the rest
 * of the console. */
function drawDigital(ctx, x, y, w, h, speaker, now) {
  return isVertical()
    ? drawDigitalV(ctx, x, y, w, h, speaker, now)
    : drawDigitalH(ctx, x, y, w, h, speaker, now);
}
/* A horizontal ladder, matching the Signal list's rows: name, bar, number.
 * The same segmented fill as upright, so the two read as one meter turned
 * on its side rather than as two different instruments. */
/* The digital face is a continuous bar.
 *
 * It used to be drawn as 28 or 32 discrete blocks, which quantises the
 * reading to about 2 dB a step at a -60 floor - coarser than the data, and
 * the gaps throw away a fifth of the bar. The colour zones are kept, as a
 * gradient, because they are what makes a glance readable. The stops match
 * the CSS on the DOM ladder so the two faces of the same meter agree. */
function meterGradient(ctx, x0, y0, x1, y1, t) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, t["--meter-low"]);
  g.addColorStop(0.52, t["--meter-low"]);
  g.addColorStop(0.72, t["--meter-mid"]);
  g.addColorStop(0.88, t["--meter-high"]);
  g.addColorStop(1, t["--meter-clip"]);
  return g;
}
/* Where the name, the bar and the figure of one row are. */
function digitalRow(x, y, w, h, figureW = 44) {
  const padX = 8;
  const nameW = Math.min(88, Math.max(34, w * 0.28));
  const barW = Math.max(12, w - padX * 2 - nameW - (meterOpts.readout ? figureW : 0));
  const scaled = h >= 50;   // the Overview's outputs carry their own scale
  const barH = scaled ? 22 : Math.max(7, Math.min(14, h - 10));
  const barY = scaled ? y + 6 : y + (h - barH) / 2;
  return { padX, nameW, barX: x + padX + nameW, barW, scaled, barH, barY, midY: barY + barH / 2 };
}
function drawDigitalH(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  const floor = meterFloor(now);
  const { padX, nameW, barX, barW, scaled, barH, barY, midY } = digitalRow(x, y, w, h);

  ctx.save();
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(barX, barY, barW, barH);
  ctx.strokeStyle = t["--line"];
  ctx.lineWidth = 1;
  ctx.strokeRect(barX, barY, barW, barH);

  // Horizontal: the lanes stack, so a stereo cell is L over R.
  const sides = speaker.sides && speaker.sides.length > 1 ? speaker.sides : [speaker];
  const lanes = barLanes(barY, barH, sides.length, 1);
  const fillStyle = meterGradient(ctx, barX, 0, barX + barW, 0, t);
  sides.forEach((side, si) => {
    const { start: ly, extent: lh } = lanes[si];
    const peak = !state.peakHold ? NO_LEVEL
      : deviceHold(side.key, side.db, speaker.lfe) ?? peakFor(`sur:${holdKey(side)}`, Math.max(side.db, side.top ?? side.db), now);
    const mark = peak > -floor ? (meterPercent(peak, floor) / 100) * barW : null;
    const run = barBelowPeak((meterPercent(side.db, floor) / 100) * barW, mark, barW);
    if (run > 0.5) {
      ctx.fillStyle = fillStyle;
      ctx.fillRect(barX + 1, ly + 1, Math.max(1, run - 2), Math.max(1, lh - 2));
    }
    if (mark !== null) {
      ctx.fillStyle = holdColour(t) || t["--meter-high"];
      ctx.fillRect(barX + mark - 1, ly, 2, lh);
    }
  });

  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  ctx.fillText(fitText(ctx, speaker.label, nameW - 6), x + padX, midY);
  if (meterOpts.readout) {
    ctx.font = `${scaled ? 11 : 9}px ${CANVAS_FONT}`;
    ctx.textAlign = "right";
    ctx.fillStyle = t["--text-dim"];
    ctx.fillText(printedText(speaker.db, speaker), x + w - padX, midY);
  }
  if (scaled) {
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.fillStyle = t["--text-faint"];
    for (const db of SIGNAL_TICKS) {
      if (db < -floor) continue;
      const tx = barX + (meterPercent(db, floor) / 100) * barW;
      ctx.fillRect(tx, barY + barH + 2, 1, 3);
      ctx.fillText(String(db), tx, barY + barH + 12);
    }
  }
  ctx.restore();
}
function drawDigitalV(ctx, x, y, w, h, speaker, now) {
  const pad = 8;
  const floor = meterFloor(now);
  const barW = Math.min(26, w - pad * 4);
  const bx = x + (w - barW) / 2;
  const by = y + 22;
  const bh = h - 44;

  ctx.save();
  ctx.fillStyle = cssVar("--meter-track", "#070c12");
  ctx.fillRect(bx, by, barW, bh);
  ctx.strokeStyle = cssVar("--line", "#16212f");
  ctx.strokeRect(bx, by, barW, bh);

  const sides = speaker.sides && speaker.sides.length > 1 ? speaker.sides : [speaker];
  const lanes = barLanes(bx, barW, sides.length);
  // Bottom to top, so the gradient's clip end is at the top of the track.
  const fillStyle = meterGradient(ctx, 0, by + bh, 0, by, theme());
  sides.forEach((side, s) => {
    const { start: lx, extent: lw } = lanes[s];
    const peak = !state.peakHold ? NO_LEVEL
      : deviceHold(side.key, side.db, speaker.lfe) ?? peakFor(`sur:${holdKey(side)}`, Math.max(side.db, side.top ?? side.db), now);
    const mark = peak > -floor ? (meterPercent(peak, floor) / 100) * bh : null;
    const run = barBelowPeak((meterPercent(side.db, floor) / 100) * bh, mark, bh);
    if (run > 0.5) {
      ctx.fillStyle = fillStyle;
      ctx.fillRect(lx + 1, by + bh - run + 1, Math.max(1, lw - 2), Math.max(1, run - 2));
    }
    if (mark !== null) {
      ctx.fillStyle = holdColour(null) || cssVar("--meter-high", "#ffffff");
      ctx.fillRect(lx, by + bh - mark - 1, lw, 2);
    }
  });

  ctx.fillStyle = cssVar("--text", "#d8e6f2");
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // A narrow cell takes a smaller name before a shortened one.
  if (ctx.measureText(speaker.label).width > w) ctx.font = `8px ${CANVAS_FONT}`;
  ctx.fillText(fitText(ctx, speaker.label, w + 2), x + w / 2, y + 11);
  ctx.fillStyle = cssVar("--text-dim", "#7d93aa");
  ctx.font = `9px ${CANVAS_FONT}`;
  ctx.fillText(printedText(speaker.db, speaker), x + w / 2, y + h - 10);
  ctx.restore();
}
