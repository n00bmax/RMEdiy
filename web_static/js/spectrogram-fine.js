/* The spectrogram in 48 steps an octave (internal/measure/fine.go). Low tones are listened to for
 * longer than high ones. A long window tells what was in its middle, so each range is
 * drawn at that moment: the bass at the right edge comes a little after the treble. */
const FINE = { from: 20, per: 48, steps: 480 };
const FINE_GAP_MS = 500;        // longer without a slice is a gap in the picture
const fineShownAt = new Map();
const fineCards = new Map();    // canvas -> its picture
function fineShown(now) {
  for (const [key, at] of fineShownAt) if (now - at > SHOWN_MS) fineShownAt.delete(key);
  return [...fineShownAt.keys()].sort();
}
whatShows("fine", fineShown);
const fineBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
/* The colour of each of the 256 values: half decibels above -127. A step holds a sixteenth
 * of a band's width, and with it 12 dB less of anything but a tone. The colours make up
 * for that, so both pictures are about as bright. */
const FINE_LIFT = 12;
function fineColours(floor) {
  return Array.from({ length: 256 }, (_, v) => (v ? heatRGB(clamp((v / 2 - 127 + FINE_LIFT + floor) / floor, 0, 1)) : heatRGB(0)));
}
/* Every slice counts, however often the card is drawn: a column is the mean power of
 * all that fell into it. A pair shows the louder side, as the other analysers do. */
function noteFine(audio, now) {
  for (const [canvas, s] of fineCards) {
    if (!canvas.isConnected) { fineCards.delete(canvas); continue; }
    // Not drawn for a moment, such as behind another tab. The past stays, with a gap.
    if (now - s.at > SHOWN_MS) continue;
    const sides = s.keys.map((key) => audio.fine?.[key]);
    if (!sides.every(Boolean)) continue;
    const values = sides.map((side) => fineBytes(side.v)), { ends, late } = sides[0];
    const loud = Array.from({ length: FINE.steps }, (_, i) => Math.max(...values.map((v) => v[i])));
    let from = 0;
    ends.forEach((to, zone) => {
      fineColumn(s, zone, from, to, loud, now - late[zone] * 1000);
      from = to;
    });
  }
}
const fineAt = (s, ms) => Math.floor((ms / 1000 / s.seconds) * SPECTRO_COLUMNS);
function fineColumn(s, zone, from, to, loud, ms) {
  const column = fineAt(s, ms), z = s.zones[zone] ||= { column: null, power: new Float64Array(FINE.steps), n: 0, ms };
  const first = z.column === null || ms - z.ms > FINE_GAP_MS ? column : z.column;
  if (column !== z.column) { z.power.fill(0); z.n = 0; }
  z.n += 1;
  z.column = column;
  z.ms = ms;
  const image = s.pen.createImageData(1, to - from);
  for (let i = from; i < to; i++) {
    if (loud[i]) z.power[i] += 10 ** (loud[i] / 20);     // half decibels
    const v = z.power[i] ? Math.max(0, Math.round(20 * Math.log10(z.power[i] / z.n))) : 0, at = 4 * (to - 1 - i);
    const [r, g, b] = s.colours[v];
    image.data[at] = r;
    image.data[at + 1] = g;
    image.data[at + 2] = b;
    image.data[at + 3] = 255;
  }
  // On a fast scale one slice is wider than a column.
  for (let c = Math.min(first + 1, column); c <= column; c++) s.pen.putImageData(image, ((c % SPECTRO_COLUMNS) + SPECTRO_COLUMNS) % SPECTRO_COLUMNS, FINE.steps - to);
}
/* What stands ahead of the newest column is from one whole width ago. */
function fineClear(s, column) {
  for (let c = Math.max(s.cleared === null ? column - SPECTRO_COLUMNS + 1 : s.cleared + 1, column - SPECTRO_COLUMNS + 1); c <= column; c++) s.pen.clearRect(c % SPECTRO_COLUMNS, 0, 1, FINE.steps);
  s.cleared = column;
}
function paintFineSpectrogram(now, canvas, o = {}) {
  const why = audioTrouble(), cell = why ? null : measuredCell(o, audioCells(), "spectrogram");
  if (!cell) {
    dashPlaceholder(canvas, why || (o.chan ? "This channel cannot be measured now." : "Nothing plays right now."));
    return;
  }
  const at = performance.now(), seconds = pastSeconds(o), floor = meterFloor(now);
  for (const key of cell.keys) fineShownAt.set(key, at);
  const there = audioIsFresh() && cell.keys.every((key) => state.audio.fine?.[key]);
  dashPlaceholder(canvas, !there && audioLeftOut(cell.keys) ? AUDIO_FULL : null);
  const signature = `${measuredKey(cell)}|${seconds}|${floor}|${currentTheme()}`;
  let s = fineCards.get(canvas);
  if (s?.signature !== signature) {
    const sheet = document.createElement("canvas");
    sheet.width = SPECTRO_COLUMNS;
    sheet.height = FINE.steps;
    s = { signature, keys: cell.keys, seconds, sheet, pen: sheet.getContext("2d"), zones: [], cleared: null, colours: fineColours(floor) };
    fineCards.set(canvas, s);
  }
  s.at = at;
  const column = fineAt(s, at);
  fineClear(s, column);

  const width = hostWidth(canvas, 400), height = hostHeight(canvas, 220), ctx = hidpi(canvas, width, height), t = theme();
  const left = 30, plot = width - left, run = height - 16, cut = (column + 1) % SPECTRO_COLUMNS, first = (SPECTRO_COLUMNS - cut) / SPECTRO_COLUMNS;
  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(s.sheet, cut, 0, SPECTRO_COLUMNS - cut, FINE.steps, left, 0, plot * first, run);
  if (cut) ctx.drawImage(s.sheet, 0, 0, cut, FINE.steps, left + plot * first, 0, plot * (1 - first), run);
  const y = (hz) => run * (1 - (FINE.per * Math.log2(hz / FINE.from)) / FINE.steps);
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillStyle = t["--text-dim"];
  let lowest = Infinity;
  for (const hz of [30, 50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
    if (lowest - y(hz) < 12) continue;
    lowest = y(hz);
    ctx.fillText(spectrumLabel(hz), left - 5, y(hz));
    ctx.fillRect(left - 3, Math.round(y(hz)), 3, 1);
  }
  finePointer(ctx, canvas, s, column, { left, plot, run, seconds });
  drawPastAxis(ctx, left, plot, height - 3, seconds, levelPast.last);
}
/* Under the mouse: the frequency, and the note. */
const fineMouse = new WeakMap();
const FINE_NOTES = ["C", "C\u266f", "D", "D\u266f", "E", "F", "F\u266f", "G", "G\u266f", "A", "A\u266f", "B"];
function finePointer(ctx, canvas, s, column, { left, plot, run }) {
  if (!fineMouse.has(canvas)) {
    fineMouse.set(canvas, null);
    canvas.addEventListener("pointermove", (e) => fineMouse.set(canvas, [e.offsetX, e.offsetY]));
    canvas.addEventListener("pointerleave", () => fineMouse.set(canvas, null));
  }
  const at = fineMouse.get(canvas);
  if (!at || at[0] < left || at[1] >= run) return;
  const hz = FINE.from * 2 ** (((1 - at[1] / run) * FINE.steps) / FINE.per), midi = Math.round(69 + 12 * Math.log2(hz / 440));
  const text = `${hz < 1000 ? hz.toFixed(hz < 100 ? 1 : 0) + " Hz" : (hz / 1000).toFixed(2) + " kHz"} \u00b7 ${FINE_NOTES[midi % 12]}${Math.floor(midi / 12) - 1}`;
  const t = theme();
  ctx.fillStyle = t["--text"];
  ctx.globalAlpha = 0.45;
  ctx.fillRect(left, at[1], plot, 1);
  ctx.fillRect(at[0], 0, 1, run);
  ctx.globalAlpha = 1;
  ctx.font = `11px ${CANVAS_FONT}`;
  const wide = textWidth(ctx, text) + 12, x = Math.min(at[0] + 8, left + plot - wide), top = at[1] > 26 ? at[1] - 24 : at[1] + 8;
  ctx.fillStyle = t["--panel"];
  ctx.fillRect(x, top, wide, 18);
  ctx.fillStyle = t["--text"];
  ctx.textAlign = "left";
  ctx.fillText(text, x + 6, top + 9);
}
