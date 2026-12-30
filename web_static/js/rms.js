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
/* What was drawn lately is what the page asks for. */
const SHOWN_MS = 1500;
let rmsShownAt = -1e9;
let shownSaid = "";
function sayWhatIsShown() {
  const now = performance.now();
  const shown = JSON.stringify({ shown: { rms: now - rmsShownAt < SHOWN_MS, bands: spectrumShown(now), loud: loudnessWanted(now), phase: phaseWanted(now), sides: sidesWanted(now) } });
  if (shown === shownSaid || liveSocket?.readyState !== 1) return;
  shownSaid = shown;
  liveSocket.send(shown);
}
/* A new connection knows nothing of what the last one was told. */
function shownAnew() {
  shownSaid = "";
}
function askForRMS() {
  rmsShownAt = performance.now();
}
function wireShown() {
  setInterval(sayWhatIsShown, 500);
}

/* An average of power, stepped once a frame per key. */
const powerAverages = new Map();
function powerAverage(key, db, tau, now) {
  const had = powerAverages.get(key);
  if (had && had.at === now) return had.db;
  const power = 10 ** (db / 10);
  const dt = had ? (now - had.at) / 1000 : Infinity;
  const value = dt > 1 ? power : had.power + (power - had.power) * (1 - Math.exp(-dt / tau));
  const out = { at: now, power: value, db: 10 * Math.log10(value) };
  powerAverages.set(key, out);
  return out.db;
}

/* The RMS of a channel, or of the louder of several. Null unless every one of
 * them has a reading: the caller then has OSC's peaks. */
function rmsReading(keys, now, face = "digital") {
  if (!state.status?.totalmix?.rms_feed?.port) return null;
  askForRMS();
  if (rmsShownAt - state.rmsAt > RMS_STALE_MS) return null;
  let avg = -Infinity;
  const delay = delayFor(face);
  for (const key of keys) {
    const pair = state.rms[key];
    if (!pair) return null;
    avg = Math.max(avg, delay > 0 ? levelAt(rmsHist.get(key), pair[0], delay) : powerAverage(`rms:${key}`, pair[0], RMS_GLIDE, now));
  }
  return { avg };
}

/* Marks a meter that shows it, where the name leaves room. */
function drawRMSMark(ctx, right, middle, nameEnd) {
  ctx.save();
  ctx.font = `8px ${CANVAS_FONT}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  if (right - textWidth(ctx, "RMS") > nameEnd + 4) {
    ctx.fillStyle = theme()["--text-dim"];
    ctx.fillText("RMS", right, middle);
  }
  ctx.restore();
}
