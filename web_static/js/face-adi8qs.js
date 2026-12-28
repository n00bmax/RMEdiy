/* A moving-coil VU face: the arc, the scale, and a needle. */
/* Dorrough-style loudness meter.
 *
 * The thing a Dorrough 40-A does that a VU and a PPM cannot do separately is
 * show both at once on one scale: a solid bar for the average, and a single
 * floating segment running ahead of it for the peak. The gap between the two
 * is the crest factor, read at a glance - a wide gap is a peaky, dynamic
 * signal, a narrow one is something squashed.
 *
 * So the bar uses the VU integration and the floating segment uses the peak
 * ballistics with a hold, which is exactly the pairing the hardware makes.
 * The scale is the 40-A's: -40 to +14 around a 0 reference, with 0 VU at
 * -18 dBFS like the rest of this console. */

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
function adi8qsSegColour(t, i) {
  if (i >= 7) return t["--meter-clip"];
  if (i >= 5) return t["--meter-high"];
  if (i >= 3) return t["--meter-mid"];
  return t["--meter-low"];
}
function drawADI8QS(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);

  const step = adi8qsStep(speaker.raw !== undefined ? speaker.raw : speaker.db);
  /* The limiter's own reading, on the key madi_levels publishes beside the
   * level. It is A/D only - the table says so - so a D/A channel simply has
   * no gr key and the row is not drawn, rather than drawn empty. */
  const grKey = speaker.key && speaker.key.includes("/ad/")
    ? speaker.key.replace("/ad/", "/gr/") : null;
  const grValues = grKey ? meterValues(grKey) : [];
  const gr = grValues.length ? Math.max(...grValues) : null;

  ctx.font = `600 10px ${CANVAS_FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  ctx.fillText(speaker.label, x + 8, y + 6);

  ctx.textAlign = "right";
  ctx.fillStyle = t["--text-dim"];
  ctx.font = `10px ${CANVAS_FONT}`;
  const note = gr ? `${adi8qsBand(step)}  lim -${gr.toFixed(0)}` : adi8qsBand(step);
  ctx.fillText(note, x + w - 8, y + 6);

  const left = x + 8;
  const span = Math.max(16, w - 16);
  const barY = y + 22;
  const barH = Math.max(7, Math.min(14, h - 40));
  const segW = span / ADI8QS_LABELS.length;
  const gap = segW > 6 ? 2 : 1;
  for (let i = 0; i < ADI8QS_LABELS.length; i += 1) {
    const lit = step >= i + 1;
    ctx.fillStyle = adi8qsSegColour(t, i + 1);
    ctx.globalAlpha = lit ? 1 : 0.22;
    ctx.fillRect(left + i * segW, barY, Math.max(1, segW - gap), barH);
  }
  ctx.globalAlpha = 1;

  /* The limiter row, under the level and only where there is one. The
   * panel's limiter lamps are a separate column of LEDs, not part of the
   * level ladder, and merging them would make a limited channel read as a
   * louder one. */
  let below = barY + barH;
  if (gr !== null && gr > 0 && h >= 52) {
    const grY = barY + barH + 3;
    const grH = Math.max(3, Math.min(5, h - barH - 36));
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
