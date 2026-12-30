/* The spectrum of what Windows plays and records, measured by the server. It
 * measures while a page shows one, which sayWhatIsShown (rms.js) tells it. */

const AUDIO_STALE_MS = 400;
let audioKeyList = null;
let audioKeySet = new Set();
/* The channels that can be measured now, as the server lists them. */
function audioKeys() {
  const list = state.status?.audio?.channels;
  if (list !== audioKeyList) {
    audioKeyList = list;
    audioKeySet = new Set(list || []);
  }
  return audioKeySet;
}
const audioIsFresh = () => performance.now() - (state.audioAt || -1e9) < AUDIO_STALE_MS;

/* The channels whose spectrum was drawn lately. */
const audioBandsAt = new Map();
function spectrumShown(now) {
  for (const [key, at] of audioBandsAt) if (now - at > SHOWN_MS) audioBandsAt.delete(key);
  return [...audioBandsAt.keys()].sort();
}

/* What Setup says about it. */
function renderAudioState(audio) {
  if (!audio) return;
  const n = audio.channels.length;
  const why = audioTrouble();
  $("#audio-state").textContent = why && (audio.enabled || !audio.built) ? why
    : !audio.enabled ? "Off."
    : `${n} channel${n === 1 ? "" : "s"} can be measured. ${audio.running ? "Listening now." : "Not listening: no open page shows one."}${audio.problem ? ` ${audio.problem}.` : ""}`;
}

/* Why there is nothing to draw, or "" when there is. */
function audioTrouble() {
  const audio = state.status?.audio;
  if (!audio) return "Waiting for RMEdiy.";
  if (!audio.built) return "This copy of RMEdiy was built without the spectrum.";
  if (!audio.enabled) return "The spectrum is off. Turn it on in Setup.";
  return audio.problem && !audio.channels.length ? `Cannot measure: ${audio.problem}.` : "";
}
function audioCells() {
  const known = audioKeys();
  return signalCells(allChannels().filter((c) => known.has(c.key)))
    .filter((cell) => cell.keys.every((key) => known.has(key)));
}
function spectrumField(o) {
  const why = audioTrouble();
  if (why) return `<p class="hint">${esc(why)}</p>`;
  const cells = audioCells();
  const lost = o.chan && !cells.some((c) => c.key === o.chan);
  return `<label class="field"><span>Channel</span><select data-dopt="chan"><option value="">Choose a channel</option>`
    + (lost ? `<option value="${esc(o.chan)}" selected>${esc(o.chan)}, not measured now</option>` : "")
    + cells.map((c) => `<option value="${esc(c.key)}"${o.chan === c.key ? " selected" : ""}>${esc(c.label)}${{ in: " (input)", out: " (output)" }[c.key.split("/")[0]] || ""}</option>`).join("")
    + `</select></label><p class="hint">What Windows plays, before TotalMix's faders and EQ`
    + `${state.status.audio.inputs ? ", the hardware inputs, and the outputs that have Loopback on in TotalMix" : ""}.</p>`;
}
const SPECTRUM_TAU = 0.15;
const spectrumLabel = (hz) => (hz >= 1000 ? `${+(hz / 1000).toFixed(2)}k` : String(hz));
function paintSpectrum(now, canvas, o = {}) {
  const why = audioTrouble();
  const cell = why ? null : audioCells().find((c) => c.key === o.chan);
  if (!cell) {
    dashPlaceholder(canvas, why || (o.chan ? "This channel cannot be measured now." : "No channel chosen yet - open Options."));
    return;
  }
  const at = performance.now();
  for (const key of cell.keys) audioBandsAt.set(key, at);
  dashPlaceholder(canvas, null);
  const centres = state.status.audio.bands;
  const sides = audioIsFresh() ? cell.keys.map((key) => state.audio?.[key]) : [];
  const live = sides.length > 0 && sides.every(Boolean);
  /* A pair is one picture: the mean of both sides' power. */
  const levels = centres.map((_, i) => (live
    ? powerAverage(`band:${cell.key}:${i}`, 10 * Math.log10(sides.reduce((sum, s) => sum + 10 ** (s[i] / 10), 0) / sides.length), SPECTRUM_TAU, now)
    : -Infinity));
  drawSpectrum(canvas, levels, centres, cell.key, now);
}
function drawSpectrum(canvas, levels, centres, key, now) {
  const width = hostWidth(canvas, 300);
  const height = hostHeight(canvas, 220);
  const ctx = hidpi(canvas, width, height);
  const t = theme();
  const floor = -meterFloor(now);
  const left = 28, top = 8, bottom = height - 18;
  const run = bottom - top;
  const pitch = (width - left - 6) / centres.length;
  const bar = Math.max(1, pitch - (pitch > 6 ? 2 : 1));
  const yFor = (db) => bottom - ((clamp(db, floor, 0) - floor) / -floor) * run;
  ctx.clearRect(0, 0, width, height);
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";
  for (let db = 0; db >= floor; db -= run < 110 ? 20 : 10) {
    const y = Math.round(yFor(db)) + 0.5;
    ctx.strokeStyle = t["--line"];
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(width - 6, y);
    ctx.stroke();
    ctx.fillStyle = t["--text-dim"];
    ctx.fillText(String(db), left - 6, y);
  }
  const colour = meterGradient(ctx, 0, bottom, 0, top, t);
  levels.forEach((db, i) => {
    const x = left + i * pitch + (pitch - bar) / 2;
    const held = state.peakHold ? dorroughPeak(`band:${key}:${i}`, Math.max(db, floor), now) : floor;
    const mark = held > floor ? bottom - yFor(held) : null;
    const lit = barBelowPeak(bottom - yFor(db), mark, run);
    if (lit > 0) {
      ctx.fillStyle = colour;
      ctx.fillRect(x, bottom - lit, bar, lit);
    }
    if (mark !== null) {
      ctx.fillStyle = holdColour(t) || colour;
      ctx.fillRect(x, bottom - mark, bar, 2);
    }
  });
  ctx.fillStyle = t["--text-dim"];
  ctx.textAlign = "center";
  /* Every band, every second or every third: an even row, not whatever fits. */
  const names = centres.map(spectrumLabel);
  const step = Math.ceil((Math.max(...names.map((s) => textWidth(ctx, s))) + 6) / pitch);
  for (let i = 0; i < names.length; i += step) {
    const half = textWidth(ctx, names[i]) / 2;
    ctx.fillText(names[i], Math.min(left + (i + 0.5) * pitch, width - half - 1), height - 7);
  }
}
