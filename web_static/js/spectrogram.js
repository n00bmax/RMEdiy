/* The spectrum over time, after DIGICheck's Spectroscope: low tones at the bottom, the
 * newest at the right, the colour is the level. It holds what was drawn since the card
 * was opened: the server keeps no spectrum. */
const SPECTRO_COLUMNS = 600;
const spectrograms = new WeakMap();
let spectroTheme = 0;
coloured.push(() => { spectroTheme += 1; });
function paintSpectrogram(now, canvas, o = {}) {
  const why = audioTrouble(), cell = why ? null : measuredCell(o, audioCells(), "spectrogram");
  if (!cell) {
    dashPlaceholder(canvas, why || (o.chan ? "This channel cannot be measured now." : "Nothing plays right now."));
    return;
  }
  const seconds = pastSeconds(o), centres = state.status.audio.bands, floor = meterFloor(now), levels = bandLevels(cell);
  dashPlaceholder(canvas, !levels && audioLeftOut(cell.keys) ? AUDIO_FULL : null);
  const signature = `${measuredKey(cell)}|${seconds}|${floor}|${spectroTheme}`;
  let s = spectrograms.get(canvas);
  if (s?.signature !== signature) {
    const sheet = document.createElement("canvas");
    sheet.width = SPECTRO_COLUMNS;
    sheet.height = centres.length;
    s = { signature, sheet, pen: sheet.getContext("2d"), last: null, mean: null };
    spectrograms.set(canvas, s);
  }
  const column = Math.floor((now / 1000 / seconds) * SPECTRO_COLUMNS);
  // A column is the mean of everything that came while it was the newest one.
  if (s.last !== column) s.mean = newBandMean("", centres.length);
  noteBandMean(s.mean, levels);
  // Time in which nothing was drawn, as behind another tab, stays empty.
  const missed = s.last !== null && (column - s.last) * seconds > 0.5 * SPECTRO_COLUMNS;
  for (let c = Math.max(s.last === null ? column : Math.min(s.last + 1, column), column - SPECTRO_COLUMNS + 1); c <= column; c++) {
    const x = c % SPECTRO_COLUMNS;
    s.pen.clearRect(x, 0, 1, centres.length);
    if (levels && (!missed || c === column)) (bandMean(s.mean) || levels).forEach((db, i) => { s.pen.fillStyle = heatCSS((db + floor) / floor); s.pen.fillRect(x, centres.length - 1 - i, 1, 1); });
  }
  s.last = column;

  const width = hostWidth(canvas, 400), height = hostHeight(canvas, 220), ctx = hidpi(canvas, width, height), t = theme();
  const left = 30, plot = width - left, run = height - 16, cut = (column + 1) % SPECTRO_COLUMNS, first = (SPECTRO_COLUMNS - cut) / SPECTRO_COLUMNS;
  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(s.sheet, cut, 0, SPECTRO_COLUMNS - cut, centres.length, left, 0, plot * first, run);
  if (cut) ctx.drawImage(s.sheet, 0, 0, cut, centres.length, left + plot * first, 0, plot * (1 - first), run);
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillStyle = t["--text-dim"];
  const step = Math.ceil(13 / (run / centres.length));
  for (let i = 1; i < centres.length; i += step) ctx.fillText(spectrumLabel(centres[i]), left - 5, run - (i + 0.5) * (run / centres.length));
  drawPastAxis(ctx, left, plot, height - 3, seconds, levelPast.last);
}
