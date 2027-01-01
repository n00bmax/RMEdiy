/* TotalMix's own RMS, read by the server from TotalMix's Network Remote. OSC
 * sends peaks only, so without this feed an average is smoothed peaks.
 *
 * A reading is a pair, the RMS and a peak. Only the RMS is drawn from here. The peak
 * is held for as long as TotalMix's Peak Hold Time says. When that is short enough for
 * a live level, the server sends it as the channel's level (level_source.go). */

const RMS_STALE_MS = 1000;
/* TotalMix already averages over 200 ms. Without a smoothing delay this fills in the
 * frames between two of its twenty readings a second. */
const RMS_GLIDE = 0.03;
let rmsShownAt = -1e9;
/* Where in a channel the levels are taken. TotalMix sends them after low cut, EQ and
 * dynamics. The server can open a second connection for the ones before, and does so
 * while a page asks. What decides something, such as an overload, the session's peaks,
 * the watches or the history, always takes them after.
 *
 * The painters run inside levelsAt, so every meter they draw has both its peak and its
 * RMS from the same place. */
let levelPoint = "post";
let prePeaks = false; // while TotalMix holds its peaks for long, only the RMS moves
let preShownAt = -1e9;
const preLive = () => performance.now() - (state.preAt || -1e9) < RMS_STALE_MS && Object.keys(state.pre || {}).length > 0;
function levelsAt(point, run, needsPeak = true) {
  if (point !== "pre") return run();
  const peaks = Boolean(state.status?.totalmix?.rms_feed?.levels);
  if (needsPeak && !peaks) return run();
  preShownAt = performance.now();
  if (!preLive()) return run();
  levelPoint = "pre";
  prePeaks = peaks;
  try { return run(); } finally { levelPoint = "post"; }
}
/* For a picture that shows a live level beside the server's history: that is kept from
 * after the effects only, so the live one has to be from there too. */
function afterEffects(run) {
  const point = levelPoint;
  levelPoint = "post";
  try { return run(); } finally { levelPoint = point; }
}
/* The peak TotalMix holds before the effects, while it holds for long. It is a mark and
 * not a level. With a short hold the marks are made here, as for every other meter. */
const preHeld = (key) => (levelPoint === "pre" && !prePeaks ? state.pre[key]?.[1] : undefined);
const prePoint = () => levelPoint === "pre";
/* The place a reading is from, before the name of whatever smooths or holds it. While
 * the feed from before the effects is on its way the meters show the other place, and
 * neither may begin from what the other left. */
const pointTag = () => (levelPoint === "pre" ? (prePeaks ? "pre|" : "preRMS|") : "");
/* Why the choice cannot be followed, or "". */
function preTrouble(needsPeak = true) {
  const feed = state.status?.totalmix?.rms_feed;
  if (!feed?.live) return "Pre FX needs TotalMix's Network Remote port in Setup. These are the levels after the effects.";
  if (needsPeak && !feed.levels) return "Peaks before the effects need TotalMix's Peak Hold Time at 0.1 s (F2, Level Meters). These are the levels after the effects.";
  return "";
}
function askForRMS() {
  rmsShownAt = performance.now();
}
whatShows("rms", (now) => now - rmsShownAt < SHOWN_MS);
whatShows("pre", (now) => now - preShownAt < SHOWN_MS);

/* An average of power, stepped once a frame per key. */
const powerAverages = new Map();
function powerAverage(key, db, tau, now) {
  const had = powerAverages.get(key);
  if (had && had.at === now) return had.db;
  const power = 10 ** (db / 10);
  const dt = had ? (now - had.at) / 1000 : Infinity;
  const value = dt > 1 ? power : towards(had.power, power, dt, tau);
  const out = { at: now, power: value, db: 10 * Math.log10(value) };
  powerAverages.set(key, out);
  return out.db;
}

/* The RMS of a channel, or of the louder of several. Null unless every one of
 * them has a reading: the caller then has OSC's peaks. */
function rmsReading(keys, now, face = "digital") {
  if (!state.status?.totalmix?.rms_feed?.port) return null;
  askForRMS();
  const pre = prePoint();
  if (!pre && rmsShownAt - state.rmsAt > RMS_STALE_MS) return null;
  let avg = -Infinity;
  const delay = delayFor(face);
  for (const key of keys) {
    const pair = (pre ? state.pre : state.rms)[key];
    if (!pair) return null;
    avg = Math.max(avg, delay > 0 ? levelAt((pre ? preRMSHist : rmsHist).get(key), pair[0], delay) : powerAverage(`${pre ? "pre" : "rms"}:${key}`, pair[0], RMS_GLIDE, now));
  }
  return { avg };
}

/* In the meter settings: what the averages come from now, and that the two speeds for
 * an average made here have nothing to do while TotalMix sends its own. */
function sayAverages() {
  const real = Boolean(state.status?.totalmix?.rms_feed?.live);
  setText($("#opt-averages"), real
    ? "Now: TotalMix sends its own RMS, averaged over 200 ms. The needles and the Dorrough\u2019s bar show it as it comes, so the two settings marked \u201cwithout RMS\u201d do nothing."
    : "Now: no RMS from TotalMix. The needles and the Dorrough\u2019s bar are estimated from peaks, at the speeds set here. TotalMix\u2019s Network Remote port in Setup brings the real one.");
  for (const id of ["#opt-avg-tau", "#opt-vu-tau"]) {
    const field = $(id)?.closest(".field");
    if (field) field.dataset.idle = real ? "1" : "0";
  }
}

/* Marks a meter that shows it, where the name leaves room. */
function drawRMSMark(ctx, right, middle, nameEnd) {
  ctx.save();
  ctx.font = `8px ${CANVAS_FONT}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const mark = prePoint() ? "RMS pre FX" : "RMS";
  if (right - textWidth(ctx, mark) > nameEnd + 4) {
    ctx.fillStyle = theme()["--text-dim"];
    ctx.fillText(mark, right, middle);
  }
  ctx.restore();
}
