/* The colour displays of the pictured devices, drawn as the real ones look: the
 * arrangement, scales and colours are read off RME's photographs, the values are ours.
 * Whatever nothing reports is left dark or left out. */

const LCD_GREEN = "#8fdd18", LCD_YELLOW = "#f2ee12", LCD_RED = "#ee4a26";
/* One channel as a display shows it: the average where TotalMix sends one, and the
 * highest peak lately. */
function lcdLevel(key, now) {
  const values = meterValues(key, "digital");
  if (!values.length) return null;
  const peak = Math.max(...values);
  const db = rmsReading([key], now)?.avg ?? ballistic(`screen:${key}`, peak, now);
  return { db, held: Math.max(db, heldPeak({ key, db: peak }, {}, now)) };
}
/* As an ADI-2 draws it: the peak itself, as it came, and a fast fall. No average, and not
 * the short delay that evens out the other meters. */
function lcdPeak(key, now) {
  const db = state.meters[key];
  if (db === undefined) return null;
  const had = lcdPeaks.get(key), dt = had ? Math.max(0, now - had.at) / 1000 : 1;
  const shown = dt >= 1 ? db : attackRelease(had.db, db, dt, BAND_RISE, BAND_FALL);
  lcdPeaks.set(key, { at: now, db: shown });
  return { db: shown, held: Math.max(shown, heldPeak({ key, db }, {}, now)) };
}
const lcdPeaks = new Map();
const lcdColour = (held) => (held >= FULL_SCALE_DB ? LCD_RED : held > -3 ? LCD_YELLOW : LCD_GREEN);
/* 0, -6, -18 and -42 stand equally far apart: every step is twice as many dB. */
const LCD_STEPS = [0, -6, -18, -42, -90];
function lcdHeight(db) {
  for (let i = 1; i < LCD_STEPS.length; i += 1) {
    const [top, low] = [LCD_STEPS[i - 1], LCD_STEPS[i]];
    if (db >= low) return 1 - (i - 1 + (top - Math.min(db, top)) / (top - low)) / (LCD_STEPS.length - 1);
  }
  return 0;
}
function lcdText(ctx, text, x, y, size, colour, align = "left", most = undefined) {
  ctx.font = `600 ${size}px ${CANVAS_FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillStyle = colour;
  ctx.fillText(text, x, y, most);
}
/* The strip at the foot. A figure nobody reports is left out. */
function lcdMain() {
  const main = ctlValue("/controlroom/mainout"), volume = main === null ? null : ctlValue(`/output/${main}/volume`);
  return volume === null ? "" : `Main ${formatDB(volume)}`;
}
function lcdLoad(ctx, x, y, w, h) {
  const load = state.status?.totalmix?.reported?.dsp, ticks = 12, each = w / ticks;
  for (let i = 0; i < ticks; i += 1) {
    ctx.fillStyle = Number.isFinite(load) && load > (i * 100) / ticks ? LCD_GREEN : "#33343a";
    ctx.fillRect(x + i * each, y, each * 0.7, h);
  }
}
/* The UFX+ and UFX II. In hundredths of the display: where a group begins and ends, its
 * name above the inputs and above the outputs, its first channel and how many. The
 * recorder (R) has no levels here and stays dark. */
const UFX_GROUPS = [
  [10.5, 30.5, "ANALOG", "ANALOG", 0, 8], [31.5, 42, "MIC", "PH", 8, 4], [43, 47.8, "A", "A", 12, 2],
  [48.8, 68.8, "ADAT1", "ADAT1", 14, 8], [70.2, 90.5, "ADAT2", "ADAT2", 22, 8], [91.5, 96.3, "R", "R", null, 2],
];
function drawUFXScreen(ctx, w, h, now = performance.now()) {
  const X = (v) => (v / 100) * w, Y = (v) => (v / 100) * h, size = h * 0.066;
  ctx.fillStyle = "#08090b";
  ctx.fillRect(0, 0, w, h);
  for (const [bus, name, head, top, low] of [["in", "IN", 4.3, 8.5, 41.5], ["out", "OUT", 46.3, 50.5, 83.5]]) {
    const run = Y(low - top), first = Y(top) + run * 0.04, span = run * 0.96;
    lcdText(ctx, name, X(9.3), Y(head), size, "#f1f1f1", "right", X(8.5));
    for (const [from, to, inName, outName, base, count] of UFX_GROUPS) {
      const each = (X(to) - X(from)) / count, wide = Math.max(each * 0.82, Math.min(each, 1));
      lcdText(ctx, bus === "in" ? inName : outName, X((from + to) / 2), Y(head), size, "#f1f1f1", "center", X(to - from) * 0.88);
      ctx.fillStyle = "#3b3c3f";
      for (let i = 0; i < count; i += 1) ctx.fillRect(X(from) + i * each, Y(top), wide, run);
      ctx.fillStyle = "#66686c";
      for (let i = 0; i <= 8; i += 1) ctx.fillRect(X(from), first + (span * i) / 8 - 0.5, X(to) - X(from), Math.max(0.6, h * 0.004));
      for (let i = 0; base !== null && i < count; i += 1) {
        const level = lcdLevel(`${bus}/${base + i}`, now);
        if (!level) continue;
        const x = X(from) + i * each, up = span * lcdHeight(level.db);
        ctx.fillStyle = lcdColour(level.held);
        ctx.fillRect(x, first + span - up, wide, up);
        if (level.held > LCD_STEPS.at(-1)) ctx.fillRect(x, first + span * (1 - lcdHeight(level.held)) - 0.5, wide, Math.max(1, h * 0.014));
      }
    }
    [0, -6, -18, -42].forEach((db, i) => lcdText(ctx, String(db), X(9.5), first + (span * i) / 4 + 0.5, size * 0.95, "#d6d6d6", "right"));
  }
  lcdLoad(ctx, X(2.5), Y(88), X(17), Y(8.5));
  ctx.fillStyle = "#b9bbbd";
  ctx.fillRect(X(20.5), Y(87), X(78), Y(11));
  lcdText(ctx, lcdMain(), X(23.5), Y(92.8), h * 0.085, "#ffffff");
}
/* The MADIface XT: every input above, every output below, three rows each. */
function drawXTScreen(ctx, w, h, now = performance.now()) {
  const X = (v) => (v / 100) * w, Y = (v) => (v / 100) * h;
  ctx.fillStyle = "#05060a";
  ctx.fillRect(0, 0, w, h);
  for (const [bus, top] of [["in", 3], ["out", 43]]) {
    const keys = state.channels.filter((c) => c.key.startsWith(`${bus}/`)).map((c) => c.key);
    const row = Math.max(64, Math.ceil(keys.length / 3)), each = X(95) / row;
    for (let r = 0; r < 3; r += 1) {
      const y = Y(top + r * 12.2), run = Y(10.5);
      for (let i = 0; i < row; i += 1) {
        ctx.fillStyle = "#1c1b26";
        ctx.fillRect(X(2.5) + i * each, y, each * 0.6, run);
        const level = keys[r * row + i] && lcdLevel(keys[r * row + i], now);
        if (!level) continue;
        const up = run * lcdHeight(level.db);
        ctx.fillStyle = level.held >= FULL_SCALE_DB ? LCD_RED : level.held > -3 ? "#ece27a" : "#22b14c";
        ctx.fillRect(X(2.5) + i * each, y + run - up, each * 0.6, up);
      }
    }
  }
  ctx.fillStyle = "#c9ccd6";
  ctx.fillRect(X(2), Y(40.6), X(96), Math.max(0.6, h * 0.004));
  lcdLoad(ctx, X(2), Y(83), X(16), Y(8));
  ctx.fillStyle = "#2f6fd6";
  ctx.fillRect(X(21), Y(81.5), X(77), Y(11));
  lcdText(ctx, lcdMain(), X(24), Y(87.3), h * 0.085, "#ffffff");
}
/* The UCX: the gain of its two microphones and their levels. */
function drawUCXScreen(ctx, w, h, now = performance.now()) {
  const X = (v) => (v / 100) * w, Y = (v) => (v / 100) * h, size = h * 0.085;
  ctx.fillStyle = "#08090b";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#a30505";
  ctx.fillRect(X(5), Y(4), X(92), Y(12));
  lcdText(ctx, "Mic Gain 1/2", X(51), Y(10.3), size, "#ffffff", "center");
  ctx.fillStyle = "#efefef";
  ctx.fillRect(X(5), Y(16), X(92), Y(45));
  [0, 1].forEach((i) => {
    const y = 25 + i * 20, gain = ctlValue(`/input/${i}/gain`), level = lcdLevel(`in/${i}`, now);
    lcdText(ctx, `Mic ${i + 1} Gain`, X(7), Y(y), size * 0.85, "#6a6a6a");
    if (gain !== null) lcdText(ctx, `${Math.round(gain)} dB`, X(85), Y(y), size * 0.85, "#202020", "right");
    ctx.fillStyle = "#777777";
    ctx.fillRect(X(7), Y(y + 6), X(78), Y(6.5));
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(X(7) + 1, Y(y + 6) + 1, X(78) - 2, Y(6.5) - 2);
    ctx.fillStyle = "#b00808";
    ctx.fillRect(X(7) + 1, Y(y + 6) + 1, (X(78) - 2) * clamp((gain ?? 0) / 65, 0, 1), Y(6.5) - 2);
    const at = 65 + i * 10;
    lcdText(ctx, String(i + 1), X(8), Y(at + 3.8), size * 0.75, "#dcdcdc");
    lcdBar(ctx, X(12), Y(at), X(70), Y(7.5), level, "#1d9a35");
    if (level) lcdText(ctx, level.held > NO_LEVEL ? level.held.toFixed(1) : "UFL", X(97), Y(at + 3.8), size * 0.75, "#dcdcdc", "right");
  });
  ctx.fillStyle = "#4b4d50";
  ctx.fillRect(X(5), Y(86), X(92), Y(10));
  const phones = ctlValue("/output/6/volume");
  if (phones !== null) lcdText(ctx, `Ph ${formatDB(phones)}`, X(7), Y(91.3), size * 0.85, "#eeeeee");
}
/* A lying bar with its peak mark, down to -60 dB. */
function lcdBar(ctx, x, y, w, h, level, colour) {
  const at = (db) => clamp(1 + db / 60, 0, 1) * w;
  ctx.fillStyle = "#1c1c1c";
  ctx.fillRect(x, y, w, h);
  if (!level) return;
  ctx.fillStyle = colour;
  ctx.fillRect(x, y, at(level.db), h);
  if (level.held <= -60) return;
  ctx.fillStyle = level.held >= FULL_SCALE_DB ? "#ff2020" : level.held > -6 ? "#cc1c1c" : "#c3b51a";
  ctx.fillRect(x + Math.min(at(level.held), w - 2) - 1, y, Math.max(1.5, w * 0.014), h);
}
