/* The ADI-8 QS does not report a level. It reports which of eight bands a
 * channel is in, and drawing that on a continuous scale misrepresents it
 * twice over: the bar lands on an exact number the converter never sent,
 * and the bands are nothing like evenly spaced, so equal steps of the
 * hardware come out as wildly unequal lengths of bar.
 *
 * Chapter 19.2's table: bits 0-2 are the level as eight thresholds and
 * bits 3-5 are limiter gain reduction, A/D channels only. Each step means
 * "below this threshold", so what the unit is saying about step 3 is
 * "somewhere between -12 and -6 dBFS" - a range, not a reading. This face
 * draws the range and prints it as one, because a meter that turns a band
 * into a number is the same mistake as a meter that overstates.
 *
 * The segments are the front panel's own: seven plus OVR, equal width, so
 * one step of the hardware is one segment here. That is the whole point of
 * giving it its own face rather than reusing the dB ladders. */
const ADI8QS_EDGES = [null, -60, -30, -12, -6, -3, -1, 0];
const ADI8QS_LABELS = ["-60", "-30", "-12", "-6", "-3", "-1", "0", "OVR"];
function adi8qsBand(step) {
  if (step <= 0) return "below -60 dBFS";
  if (step >= 7) return "over 0 dBFS";
  return `${ADI8QS_EDGES[step]} to ${ADI8QS_EDGES[step + 1]} dBFS`;
}
/* The same for a narrow column. */
function adi8qsBandShort(step) {
  if (step <= 0) return "< -60";
  return step >= 7 ? "over" : `${ADI8QS_EDGES[step]}…${ADI8QS_EDGES[step + 1]}`;
}
function adi8qsSegColour(t, i) {
  if (i >= 7) return t["--meter-clip"];
  if (i >= 5) return t["--meter-high"];
  if (i >= 3) return t["--meter-mid"];
  return t["--meter-low"];
}
/* The eight steps lying down, lit up to the one the unit reports. */
function adi8qsSegments(ctx, t, step, x, y, segW, gap, h) {
  for (let i = 0; i < ADI8QS_LABELS.length; i += 1) {
    ctx.fillStyle = adi8qsSegColour(t, i + 1);
    ctx.globalAlpha = step >= i + 1 ? 1 : 0.22;
    ctx.fillRect(x + i * segW, y, Math.max(1, segW - gap), h);
  }
  ctx.globalAlpha = 1;
}
/* The limiter's own reading, on the key madi_levels publishes beside the level.
 * It is A/D only - the table says so - so a D/A channel has none. */
function adi8qsLimiter(speaker) {
  const values = speaker.key?.includes("/ad/") ? meterValues(speaker.key.replace("/ad/", "/gr/")) : [];
  return values.length ? Math.max(...values) : null;
}
const adi8qsShortName = (label) => label.replace(/ \u00b7 MADI \d+$/, "").replace(/^ADI-(?=8 QS )/, "");
/* The same ladder as a row of the digital face: name, bar and figure in one line,
 * where the bars around it have theirs. The steps stay steps, because a bar that
 * ends between two of them would be a level the unit never sent. */
function drawADI8QSBar(ctx, x, y, w, h, speaker) {
  const t = theme();
  const step = adi8qsStep(speaker.raw !== undefined ? speaker.raw : speaker.db);
  const { barX, barW, barY, barH, midY, padX, nameW } = digitalRow(x, y, w, h, 52);
  ctx.save();
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(barX, barY, barW, barH);
  adi8qsSegments(ctx, t, step, barX + 1, barY + 1, (barW - 1) / ADI8QS_LABELS.length, 1, barH - 2);
  ctx.strokeStyle = t["--line"];
  ctx.lineWidth = 1;
  ctx.strokeRect(barX, barY, barW, barH);
  const gr = adi8qsLimiter(speaker);
  if (gr > 0) {
    ctx.fillStyle = t["--meter-clip"];
    ctx.fillRect(barX, barY + barH + 2, barW * Math.min(7, Math.max(1, Math.round(gr))) / 7, 2);
  }
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  ctx.fillText(fitText(ctx, adi8qsShortName(speaker.label), nameW - 6), x + padX, midY);
  if (meterOpts.readout) {
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.textAlign = "right";
    ctx.fillStyle = t["--text-dim"];
    ctx.fillText(adi8qsBandShort(step), x + w - padX, midY);
  }
  ctx.restore();
}
function drawADI8QS(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);

  const step = adi8qsStep(speaker.raw !== undefined ? speaker.raw : speaker.db);
  const gr = adi8qsLimiter(speaker);

  ctx.font = `600 10px ${CANVAS_FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  // A cell sized for another face can be narrow: the name and band are then short.
  const short = w < 240;
  const name = short ? adi8qsShortName(speaker.label) : speaker.label;
  const words = short ? adi8qsBandShort(step) : adi8qsBand(step);
  if (w < 120 && h > w) return drawADI8QSUpright(ctx, x, y, w, h, name.replace(/^8 QS /, ""), step, words, t);
  const note = gr ? `${words}  lim -${gr.toFixed(0)}` : words;
  ctx.font = `10px ${CANVAS_FONT}`;
  const noteW = ctx.measureText(note).width + 10;
  ctx.font = `600 10px ${CANVAS_FONT}`;
  ctx.fillText(fitText(ctx, name, w - 16 - noteW), x + 8, y + 6);

  ctx.textAlign = "right";
  ctx.fillStyle = t["--text-dim"];
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.fillText(note, x + w - 8, y + 6);

  const left = x + 8;
  const span = Math.max(16, w - 16);
  // In a cell as tall as a dial the ladder grows and stands in its middle.
  const barH = h >= 96 ? Math.min(44, h * 0.28) : Math.max(7, Math.min(14, h - 40));
  const barY = h >= 96 ? y + (h - barH) / 2 : y + 22;
  const segW = span / ADI8QS_LABELS.length;
  const gap = segW > 6 ? 2 : 1;
  adi8qsSegments(ctx, t, step, left, barY, segW, gap, barH);

  /* The limiter row, under the level and only where there is one. The
   * panel's limiter lamps are a separate column of LEDs, not part of the
   * level ladder, and merging them would make a limited channel read as a
   * louder one. */
  let below = barY + barH;
  if (gr !== null && gr > 0 && h >= 52) {
    const grY = barY + barH + 3;
    const grH = h >= 96 ? 6 : Math.max(3, Math.min(5, h - barH - 36));
    const steps = Math.min(7, Math.max(1, Math.round(gr)));
    for (let i = 0; i < 7; i += 1) {
      ctx.fillStyle = t["--meter-clip"];
      ctx.globalAlpha = i < steps ? 0.85 : 0.14;
      ctx.fillRect(left + i * segW, grY, Math.max(1, segW - gap), grH);
    }
    ctx.globalAlpha = 1;
    below = grY + grH;
  }

  // The thresholds, printed under the segments they belong to. They are the
  // panel's own legend and they are what makes the uneven bands readable.
  /* Directly under the bar, not at the bottom of the cell. Pinned to the
   * cell it left a band of empty panel between the segments and the
   * numbers that name them, which reads as two unrelated rows rather than
   * as one meter with a scale. */
  if (h >= 44 && segW >= 18) {
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.fillStyle = t["--text-faint"];
    const ty = Math.min(below + 4, y + h - 12);
    for (let i = 0; i < ADI8QS_LABELS.length; i += 1) {
      ctx.fillText(ADI8QS_LABELS[i], left + i * segW + (segW - gap) / 2, ty);
    }
  }
}
/* The same eight segments standing up, as they do on the unit itself. */
function drawADI8QSUpright(ctx, x, y, w, h, name, step, words, t) {
  const count = ADI8QS_LABELS.length;
  const top = y + 21, segH = (h - 44) / count, barW = Math.min(16, w - 12);
  for (let i = 0; i < count; i += 1) {
    ctx.fillStyle = adi8qsSegColour(t, i + 1);
    ctx.globalAlpha = step >= i + 1 ? 1 : 0.22;
    ctx.fillRect(x + (w - barW) / 2, top + (count - 1 - i) * segH, barW, Math.max(1, segH - 2));
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = "center";
  ctx.font = `600 10px ${CANVAS_FONT}`;
  ctx.fillStyle = t["--text"];
  ctx.fillText(fitText(ctx, name, w - 6), x + w / 2, y + 6);
  ctx.font = `9px ${CANVAS_FONT}`;
  ctx.fillStyle = t["--text-dim"];
  ctx.fillText(fitText(ctx, words, w - 6), x + w / 2, y + h - 16);
}
