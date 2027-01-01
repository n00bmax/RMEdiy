/* Meter faces: digital and VU, and the one place that picks a face. */

function drawFace(ctx, x, y, w, h, speaker, now, style) {
  // The dial has no orientation to have - it is round.
  /* The converter's own ladder is not a style the user picks: every ADI-8 QS
   * channel gets it (paintFaceGrid). */
  if (style === "adi8qs-dial") return drawADI8QSDial(ctx, x, y, w, h, speaker);
  if (style === "adi8qs-bar") return drawADI8QSBar(ctx, x, y, w, h, speaker);
  if (style === "adi8qs") return drawADI8QS(ctx, x, y, w, h, speaker, now);
  if (style === "analogue") return drawVU(ctx, x, y, w, h, speaker, now);
  if (style === "dorrough") return drawDorrough(ctx, x, y, w, h, speaker, now);
  return drawDigital(ctx, x, y, w, h, speaker, now);
}
/* What a face shows of a channel, in figures: the same reading at the same moment, so a
 * number never runs ahead of its bar. The sub's display trim is not in them. Without
 * TotalMix's RMS there is none, because smoothed peaks are not an average. */
function shownFigures(speaker, now, style) {
  const printed = (db) => (db > -99 ? printedLevel(db, speaker) : NO_LEVEL);
  const sides = laneSides(speaker);
  // A digital bar shows the peak, so its RMS is read for the figure alone.
  const read = speaker.rms ? speaker.dbTrue : style === "digital" ? rmsReading(speaker.keys?.length ? speaker.keys : [speaker.key], now, style)?.avg : undefined;
  const rms = read === undefined ? null : Math.max(NO_LEVEL, read);
  if (style === "dorrough") {
    const v = dorroughValues(speaker, now);
    // The marks stop at the bottom of the scale, and a figure does not: below it the hold is read for itself.
    const hold = v.hold === null ? null : printed(v.hold > v.lo ? v.hold : Math.max(...sides.map((side) => heldPeak(side, speaker, now))));
    return { peak: printed(dorroughIsLevel() ? speaker.db : speaker.peak ?? speaker.raw), rms, hold };
  }
  // A needle has no peak of its own, so its figure is the reading it was drawn from.
  const tops = sides.map((side) => (style === "analogue" ? Math.max(side.raw ?? NO_LEVEL, printedLevel(side.top ?? NO_LEVEL, speaker)) : printedLevel(side.db, speaker)));
  const held = state.peakHold ? printed(Math.max(...sides.map((side) => heldPeak(side, speaker, now)))) : null;
  return { peak: Math.max(...tops), rms, hold: held };
}
/* A meter out of view is not drawn, but it is measured: its held peaks, its afterglow and
 * its balance go on, and are right when it comes back. */
function measureFace(speaker, now, style) {
  if (style === "dorrough") { dorroughMeasure(speaker, now); return; }
  for (const side of laneSides(speaker)) heldPeak(side, speaker, now);
  if (style === "analogue") vuMarks(speaker, now);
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
/* The held peak of a cell, the higher one of a pair. NO_LEVEL with peak hold off. */
function heldPeak(side, speaker, now) {
  if (!state.peakHold) return NO_LEVEL;
  return deviceHold(side.key, side.db, speaker.lfe) ?? peakFor(`sur:${holdKey(side)}`, Math.max(side.db, side.top ?? side.db), now);
}
const laneSides = (speaker) => (speaker.sides?.length > 1 ? speaker.sides : [speaker]);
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
function digitalRow(x, y, w, h, figureW = 44, name = null) {
  const padX = 8;
  // Where the name stands above the meter the bar has its place, but for L and R.
  const nameW = name === null || name.length > 2 ? Math.min(88, Math.max(34, w * 0.28)) : name ? 18 : 2;
  const barW = Math.max(12, w - padX * 2 - nameW - (meterOpts.readout ? figureW : 0));
  const scaled = h >= 50;   // the Overview's outputs carry their own scale
  const barH = scaled ? 22 : Math.max(7, Math.min(14, h - 10));
  const barY = scaled ? y + 6 : y + (h - barH) / 2;
  return { padX, nameW, barX: x + padX + nameW, barW, scaled, barH, barY, midY: barY + barH / 2 };
}
function drawDigitalH(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  const floor = meterFloor(now, "digital");
  const { padX, nameW, barX, barW, scaled, barH, barY, midY } = digitalRow(x, y, w, h, 44, h >= 50 ? speaker.label || "" : null);

  ctx.save();
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(barX, barY, barW, barH);
  ctx.strokeStyle = t["--line"];
  ctx.lineWidth = 1;
  ctx.strokeRect(barX, barY, barW, barH);

  // Horizontal: the lanes stack, so a stereo cell is L over R.
  const sides = laneSides(speaker);
  const lanes = barLanes(barY, barH, sides.length, 1);
  const fillStyle = meterGradient(ctx, barX, 0, barX + barW, 0, t);
  sides.forEach((side, si) => {
    const { start: ly, extent: lh } = lanes[si];
    const peak = heldPeak(side, speaker, now);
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
    ctx.fillText(faceText(speaker, "dig", printedText(speaker.db, speaker)), x + w - padX, midY);
  }
  if (scaled) {
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.fillStyle = t["--text-faint"];
    let free = Infinity;   // from 0 down, each number where there is room
    for (const db of SIGNAL_TICKS.toReversed()) {
      if (db < -floor) continue;
      const tx = barX + (meterPercent(db, floor) / 100) * barW;
      ctx.fillRect(tx, barY + barH + 2, 1, 3);
      const half = textWidth(ctx, String(db)) / 2 + 2;
      if (tx + half > free) continue;
      ctx.fillText(String(db), tx, barY + barH + 12);
      free = tx - half;
    }
  }
  ctx.restore();
}
function drawDigitalV(ctx, x, y, w, h, speaker, now) {
  const pad = 8;
  const floor = meterFloor(now, "digital");
  const barW = Math.min(26, w - pad * 4);
  const bx = x + (w - barW) / 2;
  const by = y + 22;
  const bh = h - 44;

  ctx.save();
  ctx.fillStyle = cssVar("--meter-track", "#070c12");
  ctx.fillRect(bx, by, barW, bh);
  ctx.strokeStyle = cssVar("--line", "#16212f");
  ctx.strokeRect(bx, by, barW, bh);

  const sides = laneSides(speaker);
  const lanes = barLanes(bx, barW, sides.length);
  // Bottom to top, so the gradient's clip end is at the top of the track.
  const fillStyle = meterGradient(ctx, 0, by + bh, 0, by, theme());
  sides.forEach((side, s) => {
    const { start: lx, extent: lw } = lanes[s];
    const peak = heldPeak(side, speaker, now);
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
  ctx.fillText(faceText(speaker, "dig", printedText(speaker.db, speaker)), x + w / 2, y + h - 10);
  ctx.restore();
}
