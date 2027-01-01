/* The Dorrough face. */

/* The real 40-A's scale, from its manual.
 *
 * -25 dB at the first LED to +14 dB at the last, over 40 LEDs, so almost
 * exactly one per dB. This was -40 to +14 over 54 segments, which is not a
 * Dorrough.
 *
 * The spacing is uniform in dB. The manual's own words are "since the
 * desired display is to be logarithmic, the signals are fed to corresponding
 * linear/logarithmic converters" - logarithmic in amplitude, which is the
 * same thing as linear in dB, which is what evenly spaced dB markings mean.
 * There is no expansion around 0 as on some meters.
 *
 * Dorrough calls the bar PERSISTENCE and the dot PEAK, and when the two
 * agree "the last displayed LED [is] brighter than the remainder".
 */
/* The scale is dBFS, and it is the reading, not a translation of it.
 *
 * This face was drawn in VU for a while: the level was shifted by the
 * alignment reference and the readout said VU. On a 40-AES/EBU that is
 * simply wrong - it is an AES/EBU digital meter and its printed scale is
 * dBFS, 0 at the right. Shifting by 18 also made every number on screen
 * disagree with every other number in RMEdiy by 18 dB, so a channel the
 * API reported at -19.3 dBFS read -1.3 on the meter beside it. A meter
 * that has to be mentally un-shifted to be believed is worse than no
 * meter. dB is dB here.
 *
 * The top is 0 dBFS, which is where the scale ends on the hardware, and
 * the bottom is the floor setting - the same one the digital ladders and
 * the surround faces use, so all three agree about what nothing is. There
 * is no cap: a deep floor gives a long scale, which is what a deep floor
 * means, and capping it was how the Floor control came to do nothing at
 * two of its three settings.
 */
const DORROUGH_HI = 0;
function dorroughLo() {
  return Math.round(-meterFloor(undefined, "dorrough"));
}
/* The fine scale printed between the two bars: plus and minus 2 dB around R,
 * the reference. One LED is 0.1 dB from it, the next 0.2, then 0.2 each, so
 * eleven LEDs either side, which is exactly the width of the amber bands. */
const DORROUGH_FINE = [0.1, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 1.8, 2];
let dorroughFineCache = { ref: null, marks: [] };
function dorroughFineMarks() {
  const ref = vuReference();
  if (dorroughFineCache.ref === ref) return dorroughFineCache.marks;
  const text = (v) => (v < 1 ? String(v).slice(1) : v.toFixed(1));
  // In order of importance, for when there is not room for all of them.
  const steps = [10, 5, 7, 3, 8, 6, 4, 2, 9, 1, 0];
  const marks = [{ db: ref, label: "R" }, { db: DORROUGH_HI, label: "FS" }];
  for (const i of steps) {
    for (const side of [1, -1]) marks.push({ db: ref + side * (i + 1), label: text(DORROUGH_FINE[i]) });
  }
  dorroughFineCache = { ref, marks };
  return marks;
}
/* Where a level stands on the fine scale, as the LED that shows it. */
const dorroughIsFine = () => meterOpts.dorroughMode === "fine";
function dorroughFine(level, lo) {
  if (level <= lo) return lo;
  const ref = vuReference();
  const off = level - ref + 1e-6;
  if (off >= 0) return ref + DORROUGH_FINE.filter((v) => v <= off).length;
  const below = DORROUGH_FINE.findIndex((v) => -v <= off);
  return Math.max(lo, ref - (below < 0 ? DORROUGH_FINE.length + 1 : below + 1));
}
/* Ticks in dBFS: the close marks near the top where the resolution is
 * wanted, then a regular run down through the quiet end, which would
 * otherwise be a long unlabelled stretch. The step is chosen from the
 * span so a -40 floor and a -90 floor both carry a handful of marks. */
let dorroughTickCache = { lo: null, ticks: [] };
function dorroughTicks() {
  const lo = dorroughLo();
  if (dorroughTickCache.lo === lo) return dorroughTickCache.ticks;
  const ticks = [0, -3, -6, -10, -14, -18, -20].filter((v) => v >= lo);
  const extent = -20 - lo;
  const step = extent <= 0 ? 10 : extent <= 20 ? 5 : extent <= 45 ? 10 : 20;
  for (let v = -20 - step; v > lo; v -= step) ticks.push(v);
  /* The end of the scale is always marked, but the regular run may have
   * already put a tick within a couple of dB of it, and two labels that
   * close collide at any width. The nearer one gives way. */
  const lowest = Math.min(...ticks);
  if (lowest - lo >= 4) ticks.push(lo);
  else ticks[ticks.indexOf(lowest)] = lo;
  ticks.sort((a, b) => a - b);
  dorroughTickCache = { lo, ticks };
  return ticks;
}
const dorroughPeaks = new Map();
// dorroughPeak is a fast-attack, held, then slowly falling peak - the
// floating segment. Separate from the shared peakFor() because it has its
// own hold and fall independent of the ladders'.
function dorroughPeak(key, value, now) {
  key = pointTag() + key;
  const held = dorroughPeaks.get(key);
  if (!held || value >= held.value) {
    dorroughPeaks.set(key, { value, at: now });
    return value;
  }
  if (now - held.at < peakHoldMs()) return held.value;
  const dt = (now - held.at - peakHoldMs()) / 1000;
  const fallen = held.value - peakFallDbS() * dt;
  if (fallen <= value) {
    dorroughPeaks.set(key, { value, at: now });
    return value;
  }
  return fallen;
}
/* The per-lane values a Dorrough face draws: one entry for a mono
 * channel, one per side for a stereo pair.
 *
 * It exists because the two faces each built this by hand and drifted.
 * The horizontal one wrote its mono lane as `[{ avg, peak }]` and left
 * `hold` out, so `holdAt` came back null and the held maximum was never
 * drawn - on a mono channel the white marker simply did not appear, and
 * what was on screen was the live peak in its band colour, which is
 * indistinguishable from a peak hold that is working and happens to sit
 * on the peak. The vertical face had it. Nothing threw, and no harness
 * compares one face against the other.
 *
 * `own` is the value the caller already resolved for its readout, passed
 * in rather than recomputed: dorroughValues advances a hold ballistic
 * keyed per channel, so calling it twice in a frame would halve the hold
 * time the same way two painters sharing an integrator halve a time
 * constant. */
function dorroughSides(speaker, now, own) {
  const sides = speaker.sides && speaker.sides.length > 1 ? speaker.sides : null;
  const lanes = sides ? sides.map((side) => dorroughValues(side, now)) : [own];
  if (!dorroughIsFine()) return lanes;
  return lanes.map(({ lo, avg, peak, hold, key, rms }) => ({
    lo, key, rms, avg: dorroughFine(avg, lo), peak: dorroughFine(peak, lo),
    hold: hold === null ? null : dorroughFine(hold, lo),
  }));
}
/* The afterglow round the dot. One LED is the peak; the ones it has just left
 * fade out behind it, and the ones either side of it catch some of its light.
 * Kept per channel and faded by the clock, so a channel on two cards does not
 * fade twice as fast. */
const DORROUGH_GLOW_MS = 70;
const DORROUGH_SPILL = [1, 0.4, 0.16];
const dorroughGlows = new Map();   // key -> { at, dot, led: Map(dB -> 0..1) }
function dorroughGlow(key, dotAt, now) {
  let g = dorroughGlows.get(key);
  if (!g) dorroughGlows.set(key, g = { at: now, dot: null, led: new Map() });
  const fade = Math.exp(-Math.max(0, now - g.at) / DORROUGH_GLOW_MS);
  for (const [db, v] of g.led) {
    if (v * fade < 0.04) g.led.delete(db); else g.led.set(db, v * fade);
  }
  if (dotAt !== null) {
    // Falling, it passes through every LED on the way; rising, it jumps.
    if (g.dot !== null) for (let db = Math.min(g.dot, dotAt + 6); db > dotAt; db -= 1) g.led.set(db, Math.max(g.led.get(db) || 0, 0.7));
    g.led.set(dotAt, 1);
  }
  g.at = now;
  g.dot = dotAt;
  const glow = (db) => Math.max(g.led.get(db) || 0, dotAt === null ? 0 : DORROUGH_SPILL[Math.abs(db - dotAt)] || 0);
  glow.lit = g.led;   // the LEDs that still glow, so that nobody has to ask for all of them
  return glow;
}
/* Count display segments, including on the fine scale. Resolve once per lane. */
const DORROUGH_GAP_MAX = 12;
function dorroughGapWidth(value = meterOpts.dorroughGap) {
  return clamp(Math.round(Number(value) || 0), 0, DORROUGH_GAP_MAX);
}
/* The bands lie symmetrically about the reference: three LEDs on it, ten of
 * amber either side, red above and green below. On a 380-D set to -20 that
 * is red from -8, amber -9 to -18, the marks at -19 to -21, amber to -31. */
function dorroughZone(db) {
  const off = db - vuReference();
  if (Math.abs(off) <= 1) return "ref";
  if (off >= 12) return "top";
  if (off > 0) return "range";
  if (off >= -11) return "upper";
  return "low";
}
function dorroughColour(db) {
  const t = theme();
  switch (dorroughZone(db)) {
    case "ref": return t["--meter-clip"];
    case "top": return t["--meter-clip"];
    case "range": return t["--meter-high"];
    case "upper": return t["--meter-mid"];
    default: return t["--meter-low"];
  }
}
/* How bright a segment is drawn. An unlit segment keeps its own band's
 * colour knocked back rather than going flat grey - that is what makes
 * the bands readable before the bar ever reaches them, and it is how the
 * hardware looks with the signal low: dark olive through the peak range
 * and dark red across the top, not an empty trough. */
/* How bright a segment is. The unlit figure is the one that decides
 * whether the face reads as a meter at all.
 *
 * It was 0.26, and against a dark theme that is not "off" - it is
 * "dimmer". So the whole scale sat there in full colour at a third
 * strength, the lit part was distinguished only by being brighter, and
 * the eye had to find a brightness edge instead of the end of a shape.
 * Put beside TotalMix's own meters, where everything above the bar is
 * plain background, the difference is the entire reason theirs reads
 * better: a bar against nothing, not a bar against a dim copy of
 * itself.
 *
 * It is also what swallowed the floating dot. The gap between the bar
 * and the peak is already dark on the hardware, whatever its width -
 * punching one segment out of a scale that is lit end to end cannot
 * produce that, and a dot sitting in a run of 0.26 neighbours is not
 * floating. At 0.10 the span between them goes to near-background.
 *
 * The three reference marks are a little brighter when unlit, as a landmark,
 * but plainly unlit: on a 380-D they are dim until the bar reaches them. */
function dorroughAlpha(db, lit, brightest) {
  if (brightest) return 1;
  if (lit) return 0.92;
  return dorroughZone(db) === "ref" ? 0.28 : 0.1;
}
/* What the Dorrough is showing, independent of which way it is pointing.
 *
 * Three readings, which is what the instrument is for. From the technical
 * manual, Operation / Peak Display Functions: "By default, average and
 * instantaneous peak are always displayed, however, the maximum peak can
 * be turned on or off and has two modes" - 3-second auto reset, or hold
 * until reset.
 *
 * So the held maximum is the optional one and the instantaneous peak is
 * not. This face had them the wrong way round: one floating segment that
 * was the held peak when peak hold was on and the instantaneous peak when
 * it was off, so turning hold on *replaced* the live peak rather than
 * adding a mark beside it. The gap between average and live peak is the
 * crest factor and is the whole reason the meter exists; losing it to a
 * setting is losing the instrument.
 *
 *   avg     the bar: received peaks, smoothed. Not an average of the signal
 *   peak    instantaneous, always drawn
 *   hold    the held maximum, only when peak hold is on, null otherwise
 */
function dorroughValues(speaker, now) {
  const lo = dorroughLo();
  const avgDB = speaker.db;
  const avg = avgDB === -Infinity ? lo : avgDB;
  /* Beside a real RMS the maximum is held here: TotalMix's own hold keeps to its
   * own times, so it hung above a dot that had long moved on. */
  const heldOver = (level) => {
    if (!state.peakHold) return null;
    // A pair's is the higher of its two marks. Held for itself it could end before one of them.
    if (speaker.sides?.length > 1) return Math.max(...speaker.sides.map((side) => dorroughValues(side, now).hold));
    return (speaker.rms ? undefined : deviceHold(speaker.key, level, speaker.lfe)) ?? dorroughPeak(`dor:${holdKey(speaker)}`, level, now);
  };
  // One reading, so no dot: a peak at the bottom of the scale is not drawn.
  if (dorroughIsLevel()) return { lo, avg, peak: lo, hold: heldOver(Math.max(avg, speaker.top ?? lo, lo)) };
  /* speaker.peak is the detector resolveLevel ran; speaker.raw is the bare
   * sample, kept as the fallback for a caller that hands this face a level
   * it resolved itself. */
  const src = speaker.peak !== undefined && speaker.peak !== null
    ? speaker.peak
    : (speaker.raw === undefined ? speaker.db : speaker.raw);
  /* The peak can never read below the average it is drawn beside. The two
   * marks are fed the same level but through different time constants -
   * the peak falls at the Peak release setting, the bar at the Dorrough
   * average - and nothing says the first is the slower of the two. With
   * the defaults it is not: 267 ms against 300 ms, so on a decay the bar
   * overtakes the dot and the face prints "avg -10.7  pk -11.1", a
   * negative crest factor, which is the one reading this display exists
   * to show and cannot produce. Clamping here rather than forcing the
   * two constants into a fixed order keeps both settings free. */
  const peak = Math.max(src ?? lo, avg, lo);
  /* Without the RMS feed the bar is the average of OSC's readings and nothing
   * more. Those are peaks, so it sits closer to the dot than on a meter fed
   * with audio. An offset copied from one was tried and taken out: it is a
   * property of the music, not a constant, so the bar would be made up. */
  if (!speaker.rms) return { lo, avg, peak, hold: heldOver(peak), key: holdKey(speaker) };
  /* When TotalMix gives only the RMS before the channel's EQ, OSC's peak after it can
   * be the lower one. Then it is drawn where it is, inside the bar. */
  const read = Math.max(src ?? lo, lo);
  return { lo, avg, peak: read, hold: heldOver(read), key: holdKey(speaker), rms: true };
}
/* The tick list in drawing order: most important first, so a crowded
 * scale thins from the middle and keeps its ends. Sorted once per scale
 * rather than once per cell - it was re-sorting a fresh copy of the array
 * for every channel on the wall. */
let dorroughRankCache = { lo: null, ticks: [] };
function dorroughTicksByRank() {
  const lo = dorroughLo();
  if (dorroughRankCache.lo === lo) return dorroughRankCache.ticks;
  const rank = (v) => (v === 0 ? 0 : v % 20 === 0 ? 1 : v % 10 === 0 ? 2 : 3);
  const ticks = [...dorroughTicks()].sort((a, b) => rank(a) - rank(b));
  dorroughRankCache = { lo, ticks };
  return ticks;
}
function drawDorrough(ctx, x, y, w, h, speaker, now) {
  return isVertical()
    ? drawDorroughV(ctx, x, y, w, h, speaker, now)
    : drawDorroughH(ctx, x, y, w, h, speaker, now);
}
const dorroughLed = (db) => Math.min(Math.floor(db), DORROUGH_HI);
const dorroughDotAt = (v) => (v.peak > v.lo ? dorroughLed(v.peak) : null);
/* Everything about a channel that goes on from frame to frame: its held peaks and its
 * afterglow. A meter out of view is measured and not drawn. */
function dorroughMeasure(speaker, now) {
  const own = dorroughValues(speaker, now), lanes = dorroughSides(speaker, now, own);
  for (const v of lanes) v.glow = dorroughIsLevel() ? null : dorroughGlow(v.key, dorroughDotAt(v), now);
  return { own, lanes, phase: pairCorrelation(phasePair(speaker)), lean: leanOf(speaker, now, "dorrough") };
}
/* Where the LEDs of a bar are, from its start. Up the page the first one is at the far end. */
function dorroughRow(lo, step, overview) {
  const size = Math.abs(step), gap = overview ? Math.max(1, Math.round(size * 0.2)) : (size > 3 ? 1 : 0);
  const len = Math.max(1, size - gap), long = (DORROUGH_HI - lo + 1) * size;
  const at = (db) => {
    const from = step < 0 ? long - (db - lo + 1) * size : (db - lo) * size;
    return overview ? [Math.round(from), Math.max(1, Math.round(from + size) - Math.round(from) - gap)] : [from, len];
  };
  return { size, gap, long, at };
}
/* The bar with every LED out, or every LED lit, as a picture. A lit bar is a piece of it. */
function drawDorroughStrip(ctx, t, lo, step, upright, start, across, thick, overview, lit, from, to) {
  const { long, at } = dorroughRow(lo, step, overview), part = from === undefined ? undefined
    : upright ? { x: 0, y: from, w: thick, h: to - from } : { x: from, y: 0, w: to - from, h: thick };
  drawPicture(ctx, `leds|${lit}|${overview}|${lo}|${step.toFixed(3)}|${upright}|${vuReference()}`,
    upright ? across : start, upright ? start : across, upright ? thick : long, upright ? long : thick, (on) => {
      on.fillStyle = t["--sunken"];
      on.fillRect(0, 0, long + thick, long + thick);
      for (let db = lo; db <= DORROUGH_HI; db += 1) {
        const [x, len] = at(db);
        on.fillStyle = dorroughColour(db);
        on.globalAlpha = dorroughAlpha(db, lit, false);
        if (upright) on.fillRect(0, x, thick, len); else on.fillRect(x, 0, len, thick);
      }
      on.globalAlpha = 1;
    }, part);
}
/* One bar of LEDs, for either orientation. `at` is where the first LED
 * starts, `step` is signed: up the page is negative.
 *
 * The LEDs that are simply lit or out come from the two pictures. Only the few that stand
 * out are drawn: the top of the bar, the dot, the held mark, the gaps and the afterglow.
 * With `based` the unlit ones are there already, as part of the face. */
function drawDorroughLeds(ctx, t, v, upright, at, step, across, thick, now, overview = false, based = false) {
  const row = dorroughRow(v.lo, step, overview), pictured = canPicture() && v.key !== dorroughExampleKey;
  const topLit = Math.floor(v.avg);
  // The top LED is for everything above it. An LFE with its trim can be there, and its
  // figure still needs the level as it is.
  const dotAt = dorroughDotAt(v), holdAt = v.hold !== null && v.hold > v.lo ? dorroughLed(v.hold) : null;
  const levelOnly = dorroughIsLevel();
  const glow = v.glow !== undefined ? v.glow : levelOnly ? null : dorroughGlow(v.key, dotAt, now);
  /* Only the bar may give way. A nearby hold must never erase the live dot.
   * Without a dot the bar is the live level, so it gives way by one LED only:
   * more would leave it standing still whenever it is near its held peak. A real
   * RMS keeps its own distance, so there one LED is enough as well. */
  const width = levelOnly ? 0 : v.rms ? Math.min(1, dorroughGapWidth()) : dorroughGapWidth();
  const dotStart = dotAt === null ? null : dotAt - width;
  // A mark inside the bar has a dark LED on either side, or it could not be told from it.
  const inBar = (at, db) => at !== null && at < topLit && db === at + 1;
  const holdStart = holdAt === null ? null : levelOnly ? holdAt - 1 : Math.max(holdAt - width, (dotAt ?? topLit) + 1);
  const on = v.avg > v.lo, run = pictured && on ? Math.min(topLit - 1, DORROUGH_HI) : v.lo - 1;
  let start = step < 0 ? at - row.long : at, first = v.lo, last = DORROUGH_HI;
  if (pictured) {
    start = onPixel(start);
    across = onPixel(across);
    const strip = (lit, from, to) => drawDorroughStrip(ctx, t, v.lo, step, upright, start, across, thick, overview, lit, from, to);
    if (!based) strip(false);
    if (run >= v.lo) {
      const [from, len] = row.at(run);
      if (step < 0) strip(true, from - row.gap / 2, row.long); else strip(true, 0, from + len + row.gap / 2);
    }
    first = last = clamp(topLit, v.lo, DORROUGH_HI);
    const reach = (from, to) => { first = Math.max(v.lo, Math.min(first, from)); last = Math.min(DORROUGH_HI, Math.max(last, to)); };
    if (dotAt !== null) reach(Math.min(dotStart, dotAt - 2), dotAt + 2);
    if (holdAt !== null) reach(Math.min(holdStart, holdAt), holdAt + 1);
    if (glow) for (const db of glow.lit.keys()) reach(db, db);
  }
  for (let db = first; db <= last; db += 1) {
    const isDot = dotAt === db;
    const isHold = holdAt === db && !isDot;
    const gapped = (dotStart !== null && db >= dotStart && db < dotAt) ||
      (holdStart !== null && db >= holdStart && db < holdAt) || (v.rms && (inBar(dotAt, db) || inBar(holdAt, db)));
    const lit = db <= topLit && on;
    const held = isHold ? holdColour(t) : null;
    let alpha = held ? 0.9 : dorroughAlpha(db, lit, isDot || isHold || (lit && db === topLit));
    // Apply the mask after considering both markers. Neither afterglow
    // nor the brighter reference LEDs should fill the separation back in.
    if (gapped && !isHold && !isDot) alpha = 0.1;
    else if (glow && !held && !isDot) alpha = Math.max(alpha, 0.65 * glow(db));
    if (pictured && !held && alpha === dorroughAlpha(db, db <= run, false)) continue;
    const [from, len] = row.at(db), x = upright ? across : start + from, y = upright ? start + from : across;
    const w = upright ? thick : len, h = upright ? len : thick;
    if (pictured) {   // over what the picture has there
      ctx.globalAlpha = 1;
      ctx.fillStyle = t["--sunken"];
      ctx.fillRect(x, y, w, h);
    }
    ctx.fillStyle = held || dorroughColour(db);
    ctx.globalAlpha = alpha;
    ctx.fillRect(x, y, w, h);
  }
  ctx.globalAlpha = 1;
}
/* A stationary example in LED coordinates. Its glow never shares a key
 * with a real channel or advances a peak detector. */
const dorroughExampleKey = Symbol("Dorrough gap example");
function drawDorroughGapExample(canvas) {
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const lane = { key: dorroughExampleKey, lo: -39, avg: -12, peak: -12, hold: state.peakHold ? -4 : null };
  drawDorroughLeds(ctx, theme(), lane, false, 0, canvas.width / 40, 0, canvas.height, 0, true);
}
/* The labels that fit, the important ones first. */
/* Worked out once for each size and font: it was the same answer in every frame. */
const dorroughFits = new WeakMap();   // by the list of marks, or an old list would answer for a new one
function dorroughFit(marks, pos, half) {
  if (!marks.length) return marks;
  const ends = [marks[0], marks.at(-1)].map((m) => Math.round(pos(m.db) * 10));
  const id = `${ends}|${Math.round(half(marks[0].label) * 100)}`;
  if (!dorroughFits.has(marks)) dorroughFits.set(marks, new Map());
  const known = dorroughFits.get(marks);
  let fits = known.get(id);
  if (fits) return fits;
  const taken = [];
  fits = marks.filter((m) => {
    const p = pos(m.db), s = half(m.label);
    if (taken.some((o) => p - s < o[1] && p + s > o[0])) return false;
    taken.push([p - s, p + s]);
    return true;
  });
  if (known.size > 300) known.clear();
  known.set(id, fits);
  return fits;
}
/* The main scale, or the fine one where that is what the bar shows and there
 * is no column between two bars to print it in. */
let dorroughMainCache = { ticks: null, marks: [] };
function dorroughMainMarks() {
  if (dorroughIsFine()) return dorroughFineMarks();
  const ticks = dorroughTicksByRank();
  // The same objects each time: what fits is remembered by them.
  if (dorroughMainCache.ticks !== ticks) dorroughMainCache = { ticks, marks: ticks.map((db) => ({ db, label: String(db) })) };
  return dorroughMainCache.marks;
}
const dorroughIsPair = (speaker) => !!(speaker.sides && speaker.sides.length > 1);
function dorroughPanel(ctx, t, x, y, w, h) {
  ctx.fillStyle = t["--sunken"];
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  ctx.strokeStyle = t["--line"];
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
}
/* An RMS under the scale is still a reading. Printed as "--" it blinked on every
 * beat of a channel that sits at the bottom of the scale. */
const dorroughFigure = (db, lo, speaker) => (db <= lo && !speaker.rms ? "--" : printedText(db, speaker));
/* Upright, for a row of channels side by side. A pair is drawn as the
 * hardware is: a scale down each outside edge and the fine scale between the
 * bars. The text stays horizontal; rotated labels are unreadable at 8px. */
function dorroughUpright(x, y, w, h, lo, count) {
  const centre = count === 2 && w >= 90 ? 18 : 0, top = y + 19, bottom = y + h - (meterOpts.readout ? 13 : 3);
  // One bar keeps its width in a wall of pairs, centred in the wider cell.
  const room = centre ? w : Math.min(w, 62), left = x + (w - room) / 2 + (centre ? 5 : 7), scaleW = w >= 46 ? 20 : 0;
  const barX = left + (centre ? scaleW : 0), barW = Math.max(6, room - (centre ? 10 + 2 * scaleW : 14 + scaleW));
  return { centre, bottom, scaleW, barX, barW, segH: Math.max(1, bottom - top) / (DORROUGH_HI - lo + 1), lane: barLanes(barX, barW, count, centre || 2) };
}
/* What stays: the panel, the scales, and the LEDs that are out. */
function drawDorroughFaceV(ctx, t, x, y, w, h, lo, count) {
  const { centre, bottom, scaleW, barX, barW, segH, lane } = dorroughUpright(x, y, w, h, lo, count);
  const posFor = (db) => bottom - (clamp(db, lo, DORROUGH_HI) - lo + 0.5) * segH;
  dorroughPanel(ctx, t, x, y, w, h);
  for (const { start, extent } of lane) drawDorroughStrip(ctx, t, lo, -segH, true, onPixel(bottom - segH * (DORROUGH_HI - lo + 1)), onPixel(start), extent, false, false);
  ctx.textBaseline = "middle";
  ctx.font = `8px ${CANVAS_FONT}`;
  if (centre) {
    ctx.textAlign = "center";
    ctx.fillStyle = dorroughIsFine() ? t["--text"] : t["--text-faint"];
    const mid = barX + barW / 2;
    for (const m of dorroughFit(dorroughFineMarks(), posFor, () => 4.5)) ctx.fillText(m.label, mid, posFor(m.db));
  }
  // On the fine scale the outer one would be a second, wrong answer.
  if (scaleW && !(centre && dorroughIsFine())) {
    for (const m of dorroughFit(dorroughMainMarks(), posFor, () => 4.5)) {
      const py = posFor(m.db);
      ctx.strokeStyle = ctx.fillStyle = m.db >= 0 ? t["--meter-clip"] : t["--text-faint"];
      for (const side of centre ? [-1, 1] : [1]) {
        const edge = side > 0 ? barX + barW : barX;
        ctx.beginPath();
        ctx.moveTo(edge + side, py);
        ctx.lineTo(edge + side * 4, py);
        ctx.stroke();
        ctx.textAlign = side > 0 ? "left" : "right";
        ctx.fillText(m.label, edge + side * 6, py);
      }
    }
  }
}
const dorroughFaceName = (way, lo, count) => `dorrough|${way}|${lo}|${count}|${vuReference()}|${dorroughIsFine()}|${meterOpts.readout}`;
function drawDorroughV(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  const { own, lanes, phase, lean } = dorroughMeasure(speaker, now);
  const { lo, avg, peak } = own;
  if (canPicture()) [x, y, w, h] = studioSnap(x, y, w, h);
  const { bottom, barX, barW, segH, lane } = dorroughUpright(x, y, w, h, lo, lanes.length);

  ctx.save();
  if (!drawPicture(ctx, dorroughFaceName("up", lo, lanes.length), x, y, w, h, (on) => drawDorroughFaceV(on, t, 0, 0, w, h, lo, lanes.length))) {
    drawDorroughFaceV(ctx, t, x, y, w, h, lo, lanes.length);
  }
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  ctx.fillText(speaker.label, x + w / 2, y + 10);
  if (speaker.rms && !dorroughIsLevel()) drawRMSMark(ctx, x + w - 5, y + 10, x + w / 2 + textWidth(ctx, speaker.label) / 2);

  // At the foot beside the figure, or without one beside the name.
  if (phase !== undefined || lean !== undefined) {
    const beside = meterOpts.readout ? 26 : textWidth(ctx, speaker.label);
    const foot = meterOpts.readout ? y + h - 7 : y + 10, middle = meterOpts.readout ? barX + barW / 2 : x + w / 2;
    const before = middle - x - beside / 2 - 9, after = x + w - middle - beside / 2 - 9;
    // One bar has its figure left of the middle, and the room right of it.
    if (after > before + 1) drawPhaseDot(ctx, x + w - 5 - Math.min(40, after), foot, Math.min(40, after), phase, shownLink(speaker));
    else {
      drawBalanceMark(ctx, x + 5, foot, Math.min(40, before), lean, LEAN_RANGE);
      drawPhaseDot(ctx, x + w - 5 - Math.min(40, after), foot, Math.min(40, after), phase, shownLink(speaker));
    }
  }
  lanes.forEach((v, i) => drawDorroughLeds(ctx, t, v, true, bottom, -segH, lane[i].start, lane[i].extent, now, false, true));

  if (meterOpts.readout) {
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.fillStyle = t["--text-dim"];
    const shown = dorroughIsLevel() || speaker.rms ? avg : peak; // what the mark above says
    // Under the bar, not the cell: at the 62px an upright cell is, the
    // cell's centre puts the number under the scale's bottom label.
    ctx.fillText(faceText(speaker, "dor", dorroughFigure(shown, lo, speaker)), barX + barW / 2, y + h - 7);
  }
  ctx.restore();
}
// Both sides share one scale. Size the LEDs from their horizontal pitch
// so they keep a similar aspect ratio as the panel or floor changes.
function drawMonitorPair(canvas, width, levels, now) {
  const t = theme();
  const left = 34;
  const right = width - (width < 410 ? 54 : 82);
  const lo = dorroughLo();
  const step = (right - left) / (DORROUGH_HI - lo + 1);
  const thick = clamp(Math.round(step * 2.5), 15, 40);
  const space = 30;
  const height = 2 * thick + space + 36;
  const ctx = hidpi(canvas, width, height);
  ctx.clearRect(0, 0, width, height);
  dorroughPanel(ctx, t, 0, 0, width, height);
  ctx.textBaseline = "middle";
  levels.forEach((level, i) => {
    const y = 18 + i * (thick + space);
    const v = dorroughValues(level, now);
    const [lane] = dorroughSides(level, now, v);
    drawDorroughLeds(ctx, t, lane, false, left, step, y, thick, now, true);
    ctx.font = `600 13px ${CANVAS_FONT}`;
    ctx.fillStyle = t["--text"];
    ctx.textAlign = "center";
    ctx.fillText(level.label, 17, y + thick / 2);
    const db = dorroughIsLevel() || v.rms ? v.avg : v.peak;
    ctx.fillStyle = db >= 0 ? t["--meter-clip"] : t["--text"];
    ctx.textAlign = "right";
    ctx.fillText(faceText(level, "dorL", db <= lo ? "--" : printedText(db, level)), width - 12, y + thick / 2);
    if (level.rms && !dorroughIsLevel()) drawRMSMark(ctx, width - 12, y + thick / 2 + 12, right);
  });
  const phase = pairCorrelation(levels.map((level) => (level.keys ? level.keys[0] : level.key))), lean = pairLean(levels);
  const both = phase !== undefined && lean !== undefined, middle = (left + right) / 2;
  if (lean !== undefined) {
    const wide = Math.min(188, both ? (right - left) / 2 - 20 : right - left);
    drawBalanceTrack(ctx, both ? middle - 20 - wide : middle - wide / 2, height - 9, wide, lean, LEAN_RANGE, t);
  }
  if (phase !== undefined) {
    const wide = Math.min(160, (both ? (right - left) / 2 : right - left) - 60), from = both ? middle + 30 : middle - wide / 2;
    drawPhaseDot(ctx, from, height - 9, wide, phase);
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.fillStyle = t["--text-dim"];
    ctx.textAlign = "right";
    ctx.fillText("\u22121", from - 5, height - 9);
    ctx.textAlign = "left";
    ctx.fillText("+1", from + wide + 5, height - 9);
    ctx.textAlign = "right";
  }
  ctx.font = `11px ${CANVAS_FONT}`;
  ctx.fillStyle = t["--text-dim"];
  ctx.fillText("dBFS", width - 12, height / 2);
  ctx.textAlign = "center";
  const position = (db) => left + (db - lo + 0.5) * step;
  const marks = dorroughMainMarks().filter((m) => m.db >= lo && m.db <= DORROUGH_HI);
  for (const m of dorroughFit(marks, position, (s) => textWidth(ctx, s) / 2 + 3)) {
    const x = Math.round(position(m.db));
    ctx.fillStyle = m.db === 0 ? t["--meter-clip"] : t["--text-dim"];
    ctx.fillText(m.label, x, height / 2);
    ctx.fillRect(x, 20 + thick, 1, 4);
    ctx.fillRect(x, 18 + thick + space - 6, 1, 4);
  }
}
/* Lying down. L is over R, with the fine scale between them. */
function dorroughLying(x, y, w, h, lo, count) {
  const centre = count === 2 && h >= 74 ? 11 : 0, left = x + 10, right = x + w - 10, barY = y + 22;
  const barH = centre ? 20 + centre : Math.max(8, Math.min(16, h - 42));
  return { centre, left, right, barY, barH, segW: Math.max(1, right - left) / (DORROUGH_HI - lo + 1), lane: barLanes(barY, barH, count, centre || 1) };
}
function drawDorroughFaceH(ctx, t, x, y, w, h, lo, count) {
  const { centre, left, barY, barH, segW, lane } = dorroughLying(x, y, w, h, lo, count);
  const posFor = (db) => left + (clamp(db, lo, DORROUGH_HI) - lo + 0.5) * segW;
  dorroughPanel(ctx, t, x, y, w, h);
  for (const { start, extent } of lane) drawDorroughStrip(ctx, t, lo, segW, false, onPixel(left), onPixel(start), extent, false, false);
  ctx.textBaseline = "middle";
  ctx.font = `8px ${CANVAS_FONT}`;
  ctx.textAlign = "center";
  const half = (label) => textWidth(ctx, label) / 2 + 2;
  if (centre) {
    ctx.fillStyle = dorroughIsFine() ? t["--text"] : t["--text-faint"];
    for (const m of dorroughFit(dorroughFineMarks(), posFor, half)) {
      ctx.fillText(m.label, posFor(m.db), barY + barH / 2);
    }
  }
  ctx.textBaseline = "top";
  if (!(centre && dorroughIsFine())) {
    const marks = dorroughMainMarks();
    const fits = new Set(dorroughFit(marks, posFor, half));
    for (const m of marks) {
      const px = posFor(m.db);
      ctx.strokeStyle = ctx.fillStyle = m.db >= 0 ? t["--meter-clip"] : t["--text-faint"];
      ctx.beginPath();
      ctx.moveTo(px, barY + barH + 1);
      ctx.lineTo(px, barY + barH + 4);
      ctx.stroke();
      if (fits.has(m)) ctx.fillText(m.label, px, barY + barH + 5);
    }
  }
}
function drawDorroughH(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  const { own, lanes, phase, lean } = dorroughMeasure(speaker, now);
  const { lo, avg, peak } = own;
  if (canPicture()) [x, y, w, h] = studioSnap(x, y, w, h);
  const { left, right, segW, lane } = dorroughLying(x, y, w, h, lo, lanes.length);

  ctx.save();
  if (!drawPicture(ctx, dorroughFaceName("flat", lo, lanes.length), x, y, w, h, (on) => drawDorroughFaceH(on, t, 0, 0, w, h, lo, lanes.length))) {
    drawDorroughFaceH(ctx, t, x, y, w, h, lo, lanes.length);
  }

  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  const labelY = y + 12;
  ctx.fillText(speaker.label, left, labelY);
  ctx.textAlign = "right";
  ctx.font = `9px ${CANVAS_FONT}`;
  ctx.fillStyle = t["--text-dim"];
  const figure = (v) => (v <= lo ? "--" : printedText(v, speaker));   // those are cut off at the scale
  // Smoothed peaks would pass for an average that nobody measured, so the
  // bar has a figure only where it is TotalMix's RMS.
  const says = (level, top, held) => (dorroughIsLevel() ? `${level} dBFS`
    : `${speaker.rms ? `rms ${level}  ` : ""}pk ${top}${held === null ? "" : `  hold ${held}`} dBFS`);
  ctx.fillText(faceText(speaker, "dorH", says(dorroughIsLevel() ? figure(avg) : dorroughFigure(avg, lo, speaker), figure(peak), own.hold === null ? null : figure(own.hold))), right, labelY);
  if (phase !== undefined || lean !== undefined) {
    // Left of the longest figures there can be, so it does not move with them.
    const end = right - textWidth(ctx, says("-88.8", "-88.8", own.hold === null ? null : "-88.8")) - 10;
    ctx.font = `10px ${CANVAS_FONT}`;
    const name = textWidth(ctx, speaker.label) + 10, room = end - left - name, other = linkText(speaker);
    const both = phase !== undefined && lean !== undefined;
    const wide = Math.min(60, both ? (room - 10) / 2 : room), used = both && wide >= PHASE_DOT_MIN ? 2 * wide + 10 : wide;
    // Too narrow for both, the phase has the place: the bars show the balance as well.
    if (both && wide < PHASE_DOT_MIN) drawPhaseDot(ctx, end - Math.min(60, room), labelY, Math.min(60, room), phase, shownLink(speaker));
    else {
      drawBalanceMark(ctx, end - used, labelY, wide, lean, LEAN_RANGE);
      drawPhaseDot(ctx, end - wide, labelY, wide, phase, shownLink(speaker));
    }
    if (other && textWidth(ctx, other) + 8 < room - used) {
      ctx.textAlign = "left";
      ctx.fillStyle = t["--text-faint"];
      ctx.fillText(other, left + name, labelY);
    }
  }

  lanes.forEach((v, i) => drawDorroughLeds(ctx, t, v, false, left, segW, lane[i].start, lane[i].extent, now, false, true));
  ctx.restore();
}
