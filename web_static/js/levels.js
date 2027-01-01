/* From a reported level to the one drawn: arrival delay, attack and release, held peaks, floors. */

/* Meter ballistics.
 *
 * TotalMix sends a level when it changes, about 20 times a second per channel
 * once its Peak Hold and bandwidth limiter are both off. Drawing that
 * directly still steps, because the page paints three times per update, so
 * the displayed value is integrated every animation frame and the motion
 * stays smooth however often the device speaks.
 *
 * The integration matters less than it did. These constants were chosen when
 * the source was throttled to 2-4 Hz and the ballistics were carrying the
 * display across 400 ms gaps; now the release at 48 dB/s is quicker than the
 * fall TotalMix itself sends (17 dB/s), so on an ordinary decay the bar
 * simply tracks the source and the release never binds. It still earns its
 * place for a step change, for classic mode, and for a host that has gone
 * quiet. Measured against TotalMix's own meters, which have an effective
 * time constant of 453 ms from a screen recording with both in frame.
 * tools/ballistics-check.mjs keeps this honest and drives at the real rate. */
const releaseDbS = () => meterOpts.peakReleaseDbS;
const peakAttackS = () => meterOpts.peakAttackMs / 1000;
const displayedLevels = new Map();
let lastFrameAt = 0;
function frameShown(now) { lastFrameAt = now; }
/* Peak ballistics.
 *
 * The rise used to be instantaneous. That is what a sample-accurate PPM does,
 * but the levels here land only about seven times a second, so an instant
 * rise meant the bar sat still for five frames and then jumped - the stutter
 * that reads as lag even though the paint loop is running fine. A real PPM
 * has an integration time of around 10 ms, so a short attack is the more
 * faithful behaviour as well as the smoother one: the rise now spreads over
 * two or three frames instead of landing in one.
 *
 * Both edges are time-based, so the shape is the same at any frame rate. */
/* Each integrator steps a key at most once per frame.
 *
 * The step is the time since the last *frame*, not since this key was last
 * advanced, so a second call for the same key in the same frame applied the
 * whole step again: twice the attack, twice the release, twice the
 * integration. Nothing has to be wrong for that to happen - a meter wall
 * and a surround card showing the same channel do it, and so do two
 * surround cards with overlapping speakers. The meter then responds at a
 * speed that depends on how many cards happen to show it. A repeat call in
 * the same frame now returns the value the first one produced. */
const steppedAt = new Map();
/* A meter that was not drawn for a while starts again at the level there is now. It
 * would otherwise fall from where it was left, on a page just opened. */
const AWAY_MS = 1000;
function steppedThisFrame(tag, key, now, kept) {
  const k = tag + key, last = steppedAt.get(k);
  if (last === now) return true;
  if (now - last > AWAY_MS) kept.delete(key);
  steppedAt.set(k, now);
  stepSeconds = last === undefined ? 0 : (now - last) / 1000;
  return false;
}
/* How long ago the meter asked for last was stepped. Its own time and not the page's: after
 * a slow frame, or one it was not drawn in, it has to fall for all of it. */
let stepSeconds = 0;
function ballistic(key, target, now) {
  if (target === undefined || target === null) return null;
  key = pointTag() + key;
  if (steppedThisFrame("p|", key, now, displayedLevels) && displayedLevels.has(key)) return displayedLevels.get(key);
  const dt = stepSeconds;
  const previous = displayedLevels.get(key);
  if (previous === undefined || dt <= 0) {
    displayedLevels.set(key, target);
    return target;
  }
  const value = attackRelease(previous, target, dt, peakAttackS(), releaseDbS());
  displayedLevels.set(key, value);
  return value;
}
/* A jitter buffer for the level stream.
 *
 * TotalMix sends about 20 Hz per channel, but not evenly: measured on the
 * live UFX+, the median gap is 42 ms and one in ten is 83 ms or more, up to
 * 160 ms - a missed beat or two roughly once a second. Drawn on arrival, a
 * missed beat is the bar standing still and then jumping, which is the
 * stutter, and no paint rate or ballistic can hide it because the reading
 * simply is not there yet. The page was fine throughout: 59 fps, 5 ms paint.
 *
 * So each reading is kept with the time it arrived, and the faces are drawn
 * a face's delay (delayFor) in the past, on the straight line between the two real
 * readings either side. Every reading the device sent is still drawn,
 * exactly, just later; nothing beyond the line between two of them is
 * invented. A gap longer than the delay still holds, because there is
 * nothing to draw towards. */
const meterHist = new Map();     // key -> { t: [], v: [] }, oldest first
const METER_HIST_LEN = 8;
// The Dorrough face in level mode is a digital meter in every way but looks.
const dorroughIsLevel = () => meterOpts.dorroughMode === "level";
const levelFace = (face) => (face === "dorrough" && dorroughIsLevel() ? "digital" : face);
function delayFor(asked) {
  const face = levelFace(asked);
  const ms = face === "analogue" ? meterOpts.delayAnalogue
    : face === "dorrough" ? meterOpts.delayDorrough
    : meterOpts.delayDigital;
  return Number(ms) > 0 ? Number(ms) : 0;
}
/* The RMS goes through the same buffer as the peak beside it, so that both are drawn
 * as they were at the same moment. */
const rmsHist = new Map();
const levelsAreRemote = () => !!state.status?.totalmix?.rms_feed?.levels;
const noteMeterArrivals = (data, t) => noteArrivals(meterHist, data, t, (v) => v, levelsAreRemote());
const preHist = new Map(), preRMSHist = new Map();
function notePreArrivals(data, t) {
  noteArrivals(preHist, data, t, (pair) => pair[1], true);
  noteArrivals(preRMSHist, data, t, (pair) => pair[0], true);
}
const noteRMSArrivals = (data, t) => noteArrivals(rmsHist, data, t, (pair) => pair[0], true);
/* A steady feed reports every channel twenty times a second, so a level that did not
 * change was measured to be the same until 50 ms ago. OSC says nothing then, or misses
 * a beat, and which of the two cannot be told: the way to the next reading is taken to
 * be 100 ms long at most, or a sudden rise would be drawn long before it came. */
function noteArrivals(hist, data, t, of, steady) {
  for (const key in data) {
    const v = of(data[key]);
    if (typeof v !== "number" || key.startsWith("madi/")) continue;
    let h = hist.get(key);
    if (!h) { h = { t: [], v: [] }; hist.set(key, h); }
    // The snapshot repeats a channel nothing new arrived for. A long pause was a level
    // holding, not a slow ramp towards the next one.
    noteReading(h, v, t, steady ? 50 : 100, METER_HIST_LEN);
  }
  for (const key of hist.keys()) if (!(key in data)) hist.delete(key);
}
function meterLevel(key, face = "digital") {
  if (key.startsWith("monitor/")) return overviewMonitor.level(key);
  // One that was never heard stays without a level, before the effects too.
  if (prePoint() && prePeaks && !key.startsWith("madi/")) {
    const pre = state.meters[key] !== undefined && state.pre[key];
    return pre ? levelAt(preHist.get(key), pre[1], delayFor(face)) : undefined;
  }
  return levelAt(meterHist.get(key), state.meters[key], delayFor(face));
}
/* A reading as it was `delay` ms ago, on the line between two that arrived. */
function levelAt(h, latest, delay) {
  if (latest === undefined || !h || !(delay > 0)) return latest;
  return readingAt(h, performance.now() - delay);
}
/* The highest reading whose moment was passed since the last frame drawn, or -Infinity.
 * A meter looks at the level once a frame, so a peak shorter than that fell between two
 * looks and was shown lower, by how much depending on the screen. */
const passed = new Map();
function topSince(key, face, now) {
  const id = `${face}|${key}|${levelPoint}`, had = passed.get(id);
  if (had?.now === now) return had.top;
  const at = performance.now() - delayFor(face);
  let top = -Infinity;
  if (had && at - had.at < AWAY_MS) {
    for (const k of [key, `${key}L`, `${key}R`]) {
      const h = (prePoint() && prePeaks && preHist.get(k)) || meterHist.get(k);
      if (h) top = Math.max(top, highestBetween(h, had.at, at));
    }
  }
  passed.set(id, { now, at, top });
  return top;
}
/* What a held mark is taken from: the bar, or a peak too short for it. */
const heldFrom = (key, db, now) => Math.max(db, topSince(key, "digital", now));
/* Under which name a meter holds its peak. The louder of a pair is held apart from its
 * left side, and a sub with its display trim apart from the same channel without. */
const holdKey = (s) => `${s.key}${s.keys?.length > 1 ? "+" : ""}${s.lfe ? "*" : ""}`;
function meterValues(key, face = "digital") {
  const l = meterLevel(`${key}L`, face);
  const r = meterLevel(`${key}R`, face);
  if (l !== undefined || r !== undefined) return [l ?? NO_LEVEL, r ?? NO_LEVEL];
  const mono = meterLevel(key, face);
  return mono === undefined ? [] : [mono];
}
/* What a channel has now, the louder of two, or NO_LEVEL. */
function levelNow(key) {
  const values = meterValues(key);
  return values.length ? Math.max(...values) : NO_LEVEL;
}
/* TotalMix's own held peak for a meter key, when there is one to use.
 *
 * A second remote slot with Peak Hold on sends TotalMix's held peaks, and
 * the server forwards them as the holds frame while that slot is talking.
 * Undefined means "hold it yourself": the setting says local, the slot is
 * not set up, it has gone quiet, or it has nothing for this key. Never
 * below what is on screen, because the bar is drawn a smoothing delay late
 * and a hold the bar has not reached yet would otherwise sit under it. */
const HOLD_FEED_STALE_MS = 3000;
function deviceHold(meterKey, shownDb, isLfe = false) {
  if (prePoint() || meterOpts.holdSource === "local" || !meterKey || !state.holds) return undefined;
  if (!(performance.now() - (state.holdsAt || 0) < HOLD_FEED_STALE_MS)) return undefined;
  const held = state.holds[meterKey];
  if (typeof held !== "number") return undefined;
  const shown = lfeTrimmed(held, isLfe);
  return shownDb > shown ? shownDb : shown;
}
function holdFeedLive() {
  return meterOpts.holdSource !== "local" && !!state.holds &&
    Object.keys(state.holds).length > 0 &&
    performance.now() - (state.holdsAt || 0) < HOLD_FEED_STALE_MS;
}
/* Every held peak on the page, whichever face holds it. */
function forgetPeaks() {
  displayedLevels.clear();
  state.peaks.clear();
  passed.clear();
  oversSeen.clear();
  dorroughPeaks.clear();
}
function peakFor(key, db, now) {
  key = pointTag() + key;
  const { held, shown } = holdStep(state.peaks.get(key), db, now, peakHoldMs(), peakFallDbS());
  state.peaks.set(key, held);
  return shown;
}
/* "Active" holds for a few seconds after the signal stops.
 *
 * The test used to be the instantaneous level against the floor,
 * re-run twice a second, so a channel left the list the moment a track
 * ended or a vocal paused and rejoined half a second later. On music
 * that is several rebuilds a minute, and a rebuild is the whole
 * overview list relaying out - which reads as the page stuttering
 * rather than as a filter doing its job, and is why "the active meters
 * keep switching" and "the front page lags" are one fault.
 *
 * So the floor decides when a channel becomes active and a hold decides
 * when it stops being: it drops out only after it has been quiet for
 * meterOpts.activeHold seconds without a break. The hold is a setting
 * because how long a gap should be tolerated is a property of the
 * material - a few seconds between tracks, far longer between takes. */
const activeSince = new Map();
function channelIsActive(ch, now) {
  const values = meterValues(ch.key);
  if (!values.length) return false;
  if (Math.max(...values) > signalFloor(now)) {
    activeSince.set(ch.key, now);
    return true;
  }
  const last = activeSince.get(ch.key);
  if (last === undefined) return false;
  const hold = Math.max(0, Number(meterOpts.activeHold) || 0) * 1000;
  if (now - last < hold) return true;
  // Dropped for good: forget it rather than keeping a row per channel
  // the desk has ever passed signal on.
  activeSince.delete(ch.key);
  return false;
}
/* Resolve one channel's raw level into what its face should show.
 *
 * Called exactly once per channel per frame - the ballistics are keyed in a
 * shared map, so calling twice advances the integrator twice and silently
 * halves the time constant. Every painter takes resolved levels rather than
 * resolving its own.
 *
 * `db` is what the face draws. `raw` is kept alongside because a Dorrough
 * needs both: the bar is the VU average and the floating segment is the true
 * peak, and the gap between them is the only reason to have the display.
 */
// Which meter keys are currently an LFE. The trim has to be applied in
// resolveLevel - the one place a raw level becomes a displayed one - or the
// same channel reads one way in the scope and another in the meter faces
// beside it, which is exactly what happened: the scope added the trim at its
// own draw site and nothing else did. The flat walls have no speaker table,
// so they need the mapping resolved to keys.
let lfeKeyCache = new Set(), lfeKeySig = null, lfeKeyPatch = null;
function lfeKeys() {
  const patch = meterOpts.surroundPatch?.[surroundState.layout] || null;
  const sig = `${surroundState.layout}|${surroundState.bus}|${surroundState.base}`;
  if (sig !== lfeKeySig || patch !== lfeKeyPatch) {
    lfeKeySig = sig;
    lfeKeyPatch = patch;
    lfeKeyCache = new Set(surroundSpeakers()
      .map((sp, i) => (sp.lfe ? surroundKeyFor(sp, i) : null))
      .filter(Boolean));
  }
  return lfeKeyCache;
}
function resolveLevel(speaker, now, asked) {
  const style = levelFace(asked);
  const raw = speaker.db;
  // A speaker knows whether it is the sub. The same channel can be SR on one card and the LFE on another.
  const isLfe = speaker.angle !== undefined ? !!speaker.lfe : !!speaker.lfe || lfeKeys().has(speaker.key);
  /* A converter reports a band and nothing between two bands, so a bar on its
   * way from one to the next would show a level it never sent. */
  if (String(speaker.key).startsWith("madi/")) return { ...speaker, raw, db: raw, dbTrue: raw, peak: raw, lfe: isLfe };
  /* The louder of two sides is a signal of its own. Under the left one's key it lifted
   * the left side to the right one's level. */
  const id = speaker.keys?.length > 1 ? `${speaker.key}+` : speaker.key;
  const topOf = (keys) => Math.max(...keys.map((key) => topSince(key, style, now)));
  // The dot reaches every reading, however short and however rarely it is drawn.
  const dot = (name, level, top) => {
    const shown = Math.max(ballistic(name, level, now) ?? NO_LEVEL, top);
    displayedLevels.set(pointTag() + name, shown);
    return shown;
  };
  const top = topOf(speaker.keys?.length ? speaker.keys : [speaker.key]);
  let db;
  let peak;
  /* TotalMix's own RMS, where the server reads it. A level shown as a level stays
   * the peak in state.meters, and so does the peak beside an RMS. */
  const averages = style === "analogue" || (style === "dorrough" && !dorroughIsLevel());
  const real = averages && speaker.key ? rmsReading(speaker.keys?.length ? speaker.keys : [speaker.key], now, style) : null;
  if (style === "analogue") {
    // A real VU integrates the signal, not its level.
    db = real?.avg ?? vuBallistic(`vu:${id}`, raw, now);
  } else if (style === "dorrough") {
    db = real?.avg ?? averageBallistic(`avg:${id}`, raw, now);
    /* The Dorrough's second reading is an instantaneous *peak*, which on
     * the hardware is a detector - fast attack, defined release - not the
     * bare sample. Drawn from the bare sample it sat below the average
     * whenever the signal was decaying, because the average is an
     * integrator and lags above a falling level: the face printed
     * "avg -48.1  pk -48.5", a negative crest factor, which cannot
     * happen on a peak meter. Same detector the digital ladders use, on
     * its own key so two faces over one channel never advance each
     * other's integrator - the fault paintSurround was built to avoid.
     * Resolved here because resolveLevel is the one place a raw level
     * becomes a displayed one, once per channel per frame. */
    peak = dot(`dpk:${id}`, raw, top);
  } else {
    db = ballistic(`pk:${id}`, raw, now) ?? NO_LEVEL;
  }
  // A stereo cell is two mono meters side by side, the way TotalMix draws it -
  // not one bar showing the louder half. Each side integrates under its own
  // key, so they move independently.
  let sides;
  if (speaker.keys && speaker.keys.length > 1) {
    sides = speaker.keys.map((key, i) => {
      const values = meterValues(key, style);
      const sraw = values.length ? Math.max(...values) : undefined;
      const input = sraw === undefined ? NO_LEVEL : sraw;
      const own = real && rmsReading([key], now, style), stop = topOf([key]);
      let sdb = own?.avg;
      let speak;
      if (style === "dorrough") {
        sdb ??= averageBallistic(`avg:${key}`, input, now);
        speak = dot(`dpk:${key}`, input, stop);
      } else if (style === "analogue") {
        sdb ??= vuBallistic(`vu:${key}`, input, now);
      } else {
        sdb = ballistic(`pk:${key}`, input, now) ?? NO_LEVEL;
      }
      return { key, lfe: isLfe, rms: !!own, raw: input, over: overLately(key, Math.max(input, stop), now), db: lfeTrimmed(sdb, isLfe), dbTrue: sdb,
        peak: speak === undefined ? undefined : lfeTrimmed(speak, isLfe), top: lfeTrimmed(stop, isLfe),
        present: sraw !== undefined, side: i ? "R" : "L" };
    });
  }
  /* The trim shifts only what is drawn. dbTrue stays the real level, which
   * is what the numeric readouts print, and they say the trim is on.
   *
   * It has to move the peak with the bar. It did not, so on the one
   * channel it applies to - the LFE - the Dorrough's persistence bar sat
   * 10 dB above its own peak dot, which is impossible on a peak meter,
   * and at a quiet moment the untrimmed dot fell off the bottom of the
   * scale and the face printed "avg -41.4  pk --". That is what the
   * subwoofer looking wrong and jumpy was: not the data, which arrives
   * at 21 Hz with no stalls, but two marks on one channel being drawn
   * against different scales. */
  return {
    ...speaker, raw, over: overLately(id, Math.max(raw ?? NO_LEVEL, top), now), db: lfeTrimmed(db, isLfe), dbTrue: db, lfe: isLfe, sides, rms: !!real,
    peak: peak === undefined ? undefined : lfeTrimmed(peak, isLfe), top: lfeTrimmed(top, isLfe),
  };
}
/* What the bar or needle of a channel stands at, for one that is compared with another
 * and may not be on the page itself. It shares its smoothing with a meter that is. */
function meanLevel(key, asked, now) {
  const face = levelFace(asked), level = Math.max(NO_LEVEL, ...meterValues(key, face));
  if (face === "digital") return ballistic(`pk:${key}`, level, now) ?? NO_LEVEL;
  return rmsReading([key], now, face)?.avg ?? (face === "analogue" ? vuBallistic : averageBallistic)(`${face === "analogue" ? "vu" : "avg"}:${key}`, level, now);
}
/* Full scale lately, for the lamp on a face. By the level the device sent: neither the
 * sub's display trim nor a peak hold that is switched off may change it. */
const OVER_LAMP_MS = 1500;
const oversSeen = new Map();
function overLately(key, db, now) {
  key = pointTag() + key;
  if (db >= FULL_SCALE_DB) oversSeen.set(key, now);
  return now - (oversSeen.get(key) ?? -1e9) < OVER_LAMP_MS;
}
/* A flat offset, the same at every level, so the sub moves exactly as its
 * data does - one dB of signal is one dB of bar.
 *
 * Two earlier versions each made the sub stutter. All or nothing at
 * -65 jumped ten dB every time the level crossed it, and a sub's peak
 * reading is a sawtooth that decays through -65 after every note. Fading the
 * trim in over -65..-55 removed the jump but drew every dB in that band as
 * two, which is where a quiet sub lives, and it looked worse.
 *
 * Only "no data" is exempt: a channel with no reading resolves to exactly
 * NO_LEVEL, and lifting that would float an LFE that is not there onto the
 * scale. A real reading below -65 is lifted like any other and simply stays
 * under the floor. */
function lfeTrimmed(db, isLfe) {
  const trim = meterOpts.lfeTrim || 0;
  if (!isLfe || !trim || !(db > NO_LEVEL)) return db;
  return db + trim;
}
/* The level to print. The trim moves the marks on the face, never a figure:
 * a number is read as what the device reported. */
function printedLevel(db, speaker) {
  return speaker.lfe && db > NO_LEVEL ? db - (meterOpts.lfeTrim || 0) : db;
}
const printedText = (db, speaker) => (!(db > -99) ? "--" : printedLevel(db, speaker).toFixed(1));
/* The same on a face, where `mark` says which of its figures it is. */
const faceText = (speaker, mark, text) => steadyText(`${mark}|${pointTag()}${holdKey(speaker)}`, text);
/* Split a bar run into one lane per side. Two mono meters in a stereo cell
 * share the cell's bar rectangle rather than each getting a full-width one,
 * so a stereo strip stays the same width as a mono strip beside it. */
function barLanes(start, extent, count, gap = 2) {
  if (count <= 1) return [{ start, extent }];
  const lane = (extent - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, i) => ({ start: start + i * (lane + gap), extent: lane }));
}
/* The Dorrough average.
 *
 * Not a VU. Integrating amplitude and then taking the logarithm, as a VU
 * does, is very slow in dB terms near the bottom of the scale - measured at
 * the time against a throttled 4 Hz level stream it came out at an effective
 * 1736 ms, against TotalMix's own 453 ms, and that is what made the display
 * feel dead. The conclusion holds at 20 Hz; only the source rate has moved.
 *
 * A Dorrough is a fast, readable loudness display, so this smooths in the dB
 * domain instead, where the response is symmetric and the time constant means
 * what it says. */
const averageTau = () => meterOpts.avgTauMs / 1000;
const averageLevels = new Map();
function averageBallistic(key, db, now) {
  key = pointTag() + key;
  if (steppedThisFrame("a|", key, now, averageLevels) && averageLevels.has(key)) return averageLevels.get(key);
  const dt = stepSeconds;
  const target = db === undefined || db === null ? NO_LEVEL : db;
  const previous = averageLevels.get(key);
  if (previous === undefined || dt <= 0) {
    averageLevels.set(key, target);
    return target;
  }
  const value = towards(previous, target, dt, averageTau());
  averageLevels.set(key, value);
  return value;
}
/* VU ballistics, for the analogue style.
 *
 * A VU meter is not a peak meter: it integrates, reaching 99% of a step in
 * about 300 ms, and it falls at the same rate. That lag is the whole point -
 * it reads loudness rather than peaks - so it is modelled as a first-order
 * lag on the linear amplitude, not on dB. 99% in 300 ms is a time constant of
 * 65 ms. It was 300 ms here at first, and the needle took 1.4 s. */
const vuTau = () => meterOpts.vuTauMs / 1000;
// 0 VU in dBFS. -18 is the EBU alignment and the usual default; -20 is
// SMPTE, and some broadcast chains use -14. A setting, read per frame.
const vuReference = () => meterOpts.reference;
const vuLevels = new Map();
function vuBallistic(key, db, now) {
  key = pointTag() + key;
  if (steppedThisFrame("v|", key, now, vuLevels) && vuLevels.has(key)) {
    const held = vuLevels.get(key);
    return held <= 0 ? -Infinity : 20 * Math.log10(held);
  }
  const dt = stepSeconds;
  const target = db === undefined || db === null ? 0 : Math.pow(10, db / 20);
  const previous = vuLevels.get(key) ?? target;
  const value = dt > 0 ? towards(previous, target, dt, vuTau()) : previous;
  vuLevels.set(key, value);
  return value <= 0 ? -Infinity : 20 * Math.log10(value);
}
