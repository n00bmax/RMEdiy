/* What the server measures in the audio that the computer plays and records, and the
 * spectrum of it. It measures while a page shows something of it, which
 * shown.js tells it. */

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
whatShows("bands", spectrumShown);

/* What the two ways to listen mean, beside the choice. */
const AUDIO_WAYS = {
  false: "Everything comes through Windows. Inputs need a recording device in Windows, switched on in the RME driver under WDM Devices.",
  true: "Uses both, each where it is better. ASIO has every input of a UFX+, all on one clock and without a Windows device. Other programs cannot change the sample rate meanwhile. If the driver does not open, Windows is used for the inputs too.",
};
function renderAudioWay() {
  $("#audio-way-says").textContent = AUDIO_WAYS[$('[name="audio.asio"]').value] || "";
}
const AUDIO_THROUGH = { "playback wasapi": "playback through Windows (WASAPI)", "inputs wasapi": "inputs through Windows (WASAPI)", "inputs asio": "inputs through ASIO",
  "playback coreaudio": "playback through macOS", "inputs coreaudio": "inputs through macOS" };
/* What Setup says about it. */
function renderAudioState(audio) {
  if (!audio) return;
  const n = audio.channels.length;
  const why = audioTrouble();
  $("#audio-mac").hidden = audio.system !== "macOS";
  $("#audio-way").hidden = $("#audio-way-says").hidden = !audio.asio;
  renderAudioWay();
  $("#audio-state").textContent = why && (audio.enabled || !audio.built) ? why
    : !audio.enabled ? "Off."
    : `${n} channel${n === 1 ? "" : "s"} can be measured. ${audio.running ? `Listening now${audio.through?.length ? `: ${audio.through.map((t) => AUDIO_THROUGH[t] || t).join(", ")}` : ""}.` : "Not listening: no open page shows one."}${audio.problem ? ` ${audio.problem}.` : ""}`;
}

/* Why there is nothing to draw, or "" when there is. */
function audioTrouble() {
  const audio = state.status?.audio;
  if (!audio) return "Waiting for RMEdiy.";
  if (!audio.built) return "This copy of RMEdiy was built without the audio measurement.";
  if (!audio.enabled) return "The audio measurement is off. Turn it on in Setup.";
  return audio.problem && !audio.channels.length ? `Cannot measure: ${audio.problem}.` : "";
}
/* More is on screen than the server measures at once. */
const AUDIO_FULL = "Too many channels are measured at once. Close another card that measures.";
const audioLeftOut = (cells) => cells.some((cell) => state.status?.audio?.left?.includes(cell));
function audioCells() {
  const known = audioKeys();
  return signalCells(allChannels().filter((c) => known.has(c.key)))
    .filter((cell) => cell.keys.every((key) => known.has(key)));
}
/* The cell a card measures: the chosen one, or while none is chosen the first that
 * plays, which it keeps, so that it does not jump at every pause. */
const measuredFound = new Map();
function measuredCell(o, cells, kind) {
  if (o.chan) return cells.find((c) => c.key === o.chan);
  const found = cells.find((c) => c.key === measuredFound.get(kind))
    || cells.find((c) => c.keys.some((key) => levelNow(key) > -60));
  if (found) measuredFound.set(kind, found.key);
  return found;
}
/* What such a card says it shows. */
const measuredName = (kind) => allChannels().find((c) => c.key === measuredFound.get(kind))?.name || "";
function measuredField(o, cells) {
  const why = audioTrouble();
  if (why) return `<p class="hint">${esc(why)}</p>`;
  const lost = o.chan && !cells.some((c) => c.key === o.chan);
  return `<label class="field"><span>Channel</span><select data-dopt="chan"><option value="">Whatever plays first</option>`
    + (lost ? `<option value="${esc(o.chan)}" selected>${esc(o.chan)}, not measured now</option>` : "")
    + cells.map((c) => `<option value="${esc(c.key)}"${o.chan === c.key ? " selected" : ""}>${esc(c.label)}${{ in: " (input)", out: " (output)" }[c.key.split("/")[0]] || ""}</option>`).join("")
    + `</select></label><p class="hint">What the computer plays, before TotalMix's faders and EQ`
    + `${state.status.audio.inputs ? ", the hardware inputs, and the outputs that have Loopback on in TotalMix" : ""}.</p>`;
}
/* An empty picture has two reasons, and they need different things done. */
const measuredSays = (bands) => (!bands ? "No measurement arrives. " : Math.max(...bands) < -100 ? "Silent now. " : "");
const SPECTRUM_SPEEDS = { live: 0, fast: 0.15, medium: 0.5, slow: 2 };     // seconds
const spectrumSpeed = (o, usual) => SPECTRUM_SPEEDS[o.speed] ?? SPECTRUM_SPEEDS[usual];
const pickField = (name, key, list, chosen) => `<label class="field"><span>${esc(name)}</span><select data-dopt="${key}">`
  + list.map(([v, n]) => `<option value="${esc(v)}"${String(chosen) === String(v) ? " selected" : ""}>${esc(n)}</option>`).join("") + `</select></label>`;
const speedField = (o, usual) => pickField("Speed", "speed", [["live", "Live: up at once, down fast"], ["fast", "Fast, 0.15 s"], ["medium", "Medium, 0.5 s"], ["slow", "Slow, 2 s"]], SPECTRUM_SPEEDS[o.speed] !== undefined ? o.speed : usual);
const spectrumLabel = (hz) => (hz >= 1000 ? `${+(hz / 1000).toFixed(2)}k` : String(hz));
/* The bands of a cell as they arrived last, or null while there are none. Asking is
 * also what makes the server measure them. A pair is one picture: in each band the
 * louder side, as RME's analysers do it. A sum would show mono sound 6 dB too high, and
 * nothing at all when one side is reversed. */
function bandLevels(cell) {
  const at = performance.now();
  for (const key of cell.keys) audioBandsAt.set(key, at);
  return audioIsFresh() ? louderBands(cell.keys, state.audio.bands) : null;
}
function louderBands(keys, bands) {
  const sides = keys.map((key) => bands?.[key]);
  return sides.length && sides.every(Boolean) ? sides[0].map((_, i) => Math.max(...sides.map((s) => s[i]))) : null;
}
/* As on an ADI-2: a band goes up almost at once, and comes down quickly enough to show each beat.
 * RME gives no figures, so both are ours: at 120 dB a second it only flickered. */
const BAND_FALL = 60, BAND_RISE = 0.025; // dB a second, and seconds
const liveShown = new Map();
function liveBands(cell, levels, now) {
  const id = measuredKey(cell), had = liveShown.get(id), dt = had ? (now - had.at) / 1000 : 1;
  const shown = dt >= 1 ? levels : levels.map((db, i) => attackRelease(had.shown[i], db, dt, BAND_RISE, BAND_FALL));
  liveShown.set(id, { at: now, shown });
  return shown;
}
const smoothBands = (cell, levels, now, tau = SPECTRUM_SPEEDS.fast) => (tau === 0 ? liveBands(cell, levels, now) : levels.map((db, i) => powerAverage(`band:${measuredKey(cell)}:${tau}:${i}`, db, tau, now)));

/* The long average of a card, and the one reference that all cards share. The
 * reference stays in this browser, so a sound can be compared with yesterday's. */
const SPECTRUM_REF = "rmediy.spectrumReference";
let spectrumRef;
function spectrumReference() {
  if (spectrumRef === undefined) {
    try { spectrumRef = JSON.parse(localStorage.getItem(SPECTRUM_REF)); } catch { spectrumRef = null; }
    if (!Array.isArray(spectrumRef?.levels)) spectrumRef = null;
  }
  return spectrumRef;
}
function keepSpectrumReference(ref) {
  spectrumRef = ref;
  try { if (ref) localStorage.setItem(SPECTRUM_REF, JSON.stringify(ref)); else localStorage.removeItem(SPECTRUM_REF); } catch { /* private mode */ }
}
/* A channel, and where it is measured: from another place it is another sound. */
const measuredKey = (cell) => `${cell.key}|${measuredElsewhere(cell.keys)}`;
/* The bands are added up as they arrive. A card that is drawn ten times a second would
 * otherwise see every other reading, and its average would be of those only.
 * Pauses are left out, so a break between two songs does not pull it down. A frame
 * counts for as long as it lasted. */
const bandTotals = new Map();
function bandTotal(cell) {
  const id = measuredKey(cell), at = performance.now();
  if (!bandTotals.has(id)) bandTotals.set(id, { keys: cell.keys, power: [], n: 0 });
  return Object.assign(bandTotals.get(id), { at });
}
function noteBands(audio, now) {
  for (const total of bandTotals.values()) {
    const levels = now - total.at < SHOWN_MS && louderBands(total.keys, audio.bands);
    if (!levels || Math.max(...levels) < LOUD_GATE) continue;
    const seconds = audio.s || 0.05;
    total.n += seconds;
    levels.forEach((db, i) => { total.power[i] = (total.power[i] || 0) + powerOf(db) * seconds; });
  }
}
/* An average begins where the total stands now, and is what was added since. */
function newBandMean(cell) {
  const total = bandTotal(cell);
  return { key: measuredKey(cell), total, n: total.n, power: [...total.power], since: Date.now() };
}
function bandMean(mean) {
  const seconds = mean.total.n - mean.n;
  return seconds > 1e-6 ? mean.total.power.map((p, i) => dbOf(Math.max(0, p - (mean.power[i] || 0)) / seconds)) : null;
}
/* How far the reference has to move to be as loud as the average, so that only the
 * shape is compared: a louder one always seems better. */
const bandsLoudness = (levels) => dbOf(levels.reduce((sum, db) => sum + powerOf(db), 0));
function mountSpectrum(host, o) {
  host.innerHTML = `<div class="card-plot"><canvas data-fill="1" role="img" aria-label="Spectrum" title="31 bands, each a third of an octave wide. At 44.1 and 48 kHz the last one, 20 kHz, ends early, because the audio ends there."></canvas></div>`
    + `<div class="card-foot"><button type="button" class="chip" data-act="again">Start again</button><button type="button" class="chip" data-act="ref"></button><span class="hint"></span></div>`;
  const canvas = $("canvas", host), note = $(".hint", host), foot = $(".card-foot", host), refButton = $('[data-act="ref"]', host);
  watchSize(canvas.parentElement);
  let mean = null, name = "";
  host.addEventListener("click", (event) => {
    const act = event.target.closest("[data-act]")?.dataset.act;
    if (act === "again") mean = null;
    if (act !== "ref") return;
    const levels = mean && bandMean(mean);
    keepSpectrumReference(spectrumReference() ? null : levels && { name, at: Date.now(), levels: levels.map((db) => Math.round(Math.max(db, -150) * 10) / 10) });
  });
  const update = (now) => {
    const why = audioTrouble(), cell = why ? null : measuredCell(o, audioCells(), "spectrum");
    foot.hidden = !cell;
    if (!cell) {
      dashPlaceholder(canvas, why || (o.chan ? "This channel cannot be measured now." : "Nothing plays right now."));
      return;
    }
    const centres = state.status.audio.bands, raw = bandLevels(cell);
    dashPlaceholder(canvas, !raw && audioLeftOut(cell.keys) ? AUDIO_FULL : null);
    name = cell.label;
    bandTotal(cell);
    if (mean?.key !== measuredKey(cell)) mean = newBandMean(cell);
    const average = bandMean(mean), ref = spectrumReference()?.levels.length === centres.length ? spectrumReference() : null;
    const shift = ref && average && o.ref !== "as" ? bandsLoudness(average) - bandsLoudness(ref.levels) : 0;
    drawSpectrum(canvas, raw ? smoothBands(cell, raw, now, spectrumSpeed(o, "live")) : centres.map(() => -Infinity), centres, cell.key, now,
      [ref && { levels: ref.levels.map((db) => db + shift), colour: "--neon-2" }, average && { levels: average, colour: "--text" }]);
    if (!textFrame) return;
    setText(refButton, ref ? "Remove the reference" : "Keep as reference");
    refButton.disabled = !ref && !average;
    setText(note, `${measuredSays(raw)}${average ? `Line: average since ${clockTime(mean.since)}.` : ""}${ref ? ` Reference: ${ref.name}, ${new Date(ref.at).toLocaleDateString()}${shift ? `, moved ${signedText(shift)} dB to the same loudness` : ""}.` : ""}`);
  };
  update.everyFrame = true;
  return update;
}
const referenceField = (o) => `${speedField(o, "live")}<label class="field"><span>Reference</span><select data-dopt="ref"><option value="">At the same overall level</option><option value="as"${o.ref === "as" ? " selected" : ""}>As it was measured</option></select></label>`;
/* The spectrum of a TotalMix channel, to stand behind its EQ curve. Null where it
 * cannot be measured. */
function spectrumBehind(ch, now) {
  if (audioTrouble()) return null;
  const cell = audioCells().find((c) => c.keys.includes(ch.key)), raw = cell && bandLevels(cell);
  if (!raw) return null;
  return { hz: state.status.audio.bands, levels: smoothBands(cell, raw, now), floor: 80,
    note: measuredElsewhere(cell.keys) ? `spectrum of ${measuredElsewhere(cell.keys)}` : { pb: "spectrum before the EQ", out: "spectrum of the output", in: "spectrum as recorded" }[ch.key.split("/")[0]] || "spectrum" };
}
function drawSpectrum(canvas, levels, centres, key, now, lines = []) {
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
  for (const line of lines.filter(Boolean)) {
    ctx.strokeStyle = t[line.colour];
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    line.levels.forEach((db, i) => { const x = left + (i + 0.5) * pitch; if (i) ctx.lineTo(x, yFor(db)); else ctx.moveTo(x, yFor(db)); });
    ctx.stroke();
  }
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
