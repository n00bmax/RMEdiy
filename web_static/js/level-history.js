/* The last half hour of every channel, second by second, as the server kept it:
 * the mean of TotalMix's RMS and the highest peak. The server records with no page
 * open. Every card that shows a stretch of time reads it from here. */

const PAST_SECONDS = 1800;
const PAST_NONE = -32768;
/* Under this a second counts as a pause, in averages and in balances. */
const PAST_QUIET = -70;
const levelPast = { rows: new Map(), first: 0, last: 0, wanted: 0, fetched: 0, askedAt: -Infinity, busy: false };

function pastRow(key) {
  let row = levelPast.rows.get(key);
  if (!row) levelPast.rows.set(key, row = { rms: new Float32Array(PAST_SECONDS).fill(NaN), peak: new Float32Array(PAST_SECONDS).fill(NaN) });
  return row;
}
function unpackLevels(text) {
  const raw = atob(text), out = new Float32Array(raw.length / 2);
  for (let i = 0; i < out.length; i++) {
    const v = ((raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8)) << 16) >> 16;
    out[i] = v === PAST_NONE ? NaN : v / 10;
  }
  return out;
}
function keepPast(data) {
  // The server was started anew, or its clock was set back.
  if (data.last < levelPast.last || !levelPast.last) { levelPast.rows.clear(); levelPast.first = data.first; }
  // What lies between the last answer and this one was not kept.
  else if (data.first > levelPast.last + 1) {
    for (const row of levelPast.rows.values()) {
      for (let s = Math.max(levelPast.last + 1, data.first - PAST_SECONDS); s < data.first; s++) row.rms[s % PAST_SECONDS] = row.peak[s % PAST_SECONDS] = NaN;
    }
  }
  levelPast.first = Math.min(levelPast.first, data.first);
  for (const key in data.channels) {
    const row = pastRow(key);
    for (const what of ["rms", "peak"]) unpackLevels(data.channels[key][what]).forEach((v, i) => { row[what][(data.first + i) % PAST_SECONDS] = v; });
  }
  // One the server has nothing of would show what stood in these places half an hour ago.
  for (const [key, row] of levelPast.rows) {
    if (!data.channels[key]) for (let s = Math.max(data.first, data.last - PAST_SECONDS + 1); s <= data.last; s++) row.rms[s % PAST_SECONDS] = row.peak[s % PAST_SECONDS] = NaN;
  }
  levelPast.last = data.last;
}
/* Called by whatever draws history, as often as it draws. */
async function askForPast(seconds) {
  const now = performance.now();
  // Noted first: the longest card may always be the one that asks second.
  levelPast.wanted = Math.max(levelPast.wanted, seconds);
  if (levelPast.busy || now - levelPast.askedAt < 1000) return;
  levelPast.askedAt = now;
  const want = levelPast.wanted, more = want > levelPast.fetched;
  levelPast.busy = true;
  try {
    const data = await request(`/api/levels/history?${more || !levelPast.last ? `seconds=${want}` : `since=${levelPast.last}`}`);
    if (more) { levelPast.last = 0; levelPast.fetched = want; }
    if (data?.channels) keepPast(data);
  } catch { /* it is asked for again in a second */ } finally { levelPast.busy = false; }
}
/* One value for each of the last `seconds` seconds, oldest first, NaN where nothing
 * was reported. A pair is the mean power of both sides, or the higher peak. */
function pastOf(keys, what, seconds, to = levelPast.last) {
  const out = new Float32Array(seconds).fill(NaN);
  const rows = keys.map((key) => levelPast.rows.get(key));
  if (!rows.length || !rows.every(Boolean)) return out;
  for (let i = 0; i < seconds; i++) {
    const s = to - seconds + 1 + i;
    if (s < levelPast.first || s > levelPast.last || s <= levelPast.last - PAST_SECONDS) continue;
    const sides = rows.map((row) => row[what][s % PAST_SECONDS]);
    out[i] = sides.length === 1 ? sides[0] : what === "peak" ? Math.max(...sides) : dbOf(sides.reduce((sum, db) => sum + powerOf(db), 0) / sides.length);
  }
  return out;
}
/* The same squeezed or stretched to a number of columns. Several seconds in one
 * column give their mean power, or their highest peak, and a missing second only
 * leaves a gap when all of them are missing. */
function pastColumns(values, columns, what) {
  const out = new Float32Array(columns).fill(NaN), n = values.length;
  for (let x = 0; x < columns; x++) {
    const from = Math.floor((x / columns) * n), to = Math.max(from + 1, Math.floor(((x + 1) / columns) * n));
    let sum = 0, count = 0, top = -Infinity;
    for (let i = from; i < to; i++) {
      if (Number.isNaN(values[i])) continue;
      count += 1;
      sum += powerOf(values[i]);
      top = Math.max(top, values[i]);
    }
    if (count) out[x] = what === "peak" ? top : dbOf(sum / count);
  }
  return out;
}
/* What a stretch amounts to, with the pauses left out. */
function pastFigures(keys, seconds, to = levelPast.last) {
  const rms = pastOf(keys, "rms", seconds, to), peak = pastOf(keys, "peak", seconds, to);
  let power = 0, n = 0, loudest = -Infinity, quietest = Infinity, top = -Infinity;
  for (let i = 0; i < seconds; i++) {
    if (peak[i] > top) top = peak[i];
    if (!(rms[i] >= PAST_QUIET)) continue;
    power += powerOf(rms[i]);
    n += 1;
    loudest = Math.max(loudest, rms[i]);
    quietest = Math.min(quietest, rms[i]);
  }
  const average = n ? dbOf(power / n) : null, highest = top > -90 ? top : null;
  return { average, highest, loudest: n ? loudest : null, quietest: n ? quietest : null,
    dynamics: average === null || highest === null ? null : highest - average };
}
/* How much louder the first side was than the second, in dB, second by second. NaN
 * in a pause: silence has no sides. */
function pastBalance([a, b], seconds, to = levelPast.last) {
  const left = pastOf([a], "rms", seconds, to), right = pastOf([b], "rms", seconds, to);
  const diff = new Float32Array(seconds).fill(NaN);
  let l = 0, r = 0, most = 0;
  for (let i = 0; i < seconds; i++) {
    if (!(Math.max(left[i], right[i]) >= PAST_QUIET)) continue;
    diff[i] = left[i] - right[i];
    l += powerOf(left[i]);
    r += powerOf(right[i]);
    if (Math.abs(diff[i]) > Math.abs(most)) most = diff[i];
  }
  return { diff, average: l && r ? dbOf(l) - dbOf(r) : null, most: l && r ? most : null };
}
const pastTime = (second) => clockTime(second * 1000);

/* ---- what these cards have in common ---- */
const PAST_MINUTES = [1, 5, 10, 30];
const pastSeconds = (o) => (PAST_MINUTES.includes(Number(o.minutes)) ? Number(o.minutes) : 5) * 60;
function minutesField(o) {
  return `<label class="field"><span>Time shown</span><select data-dopt="minutes">${PAST_MINUTES.map((m) =>
    `<option value="${m}"${pastSeconds(o) === m * 60 ? " selected" : ""}>${m} minute${m === 1 ? "" : "s"}</option>`).join("")}</select></label>`;
}
/* One channel or pair of TotalMix. Unset is the main output. */
const pastCells = (pairs) => signalCells(allChannels().filter((ch) => !isADI8QSKey(ch.key))).filter((c) => !pairs || c.keys.length === 2);
function pastCell(o, pairs = false) {
  const key = o.chan || mainOutKeys()[0];
  return key ? pastCells(pairs).find((c) => c.keys.includes(key)) : undefined;
}
const CELL_BUS = { in: "input", pb: "playback", out: "output" };
function cellField(o, pairs) {
  return `<label class="field"><span>${pairs ? "Pair" : "Channel"}</span><select data-dopt="chan"><option value="">The main output</option>`
    + pastCells(pairs).map((c) => `<option value="${esc(c.key)}"${o.chan === c.key ? " selected" : ""}>${esc(c.label)} (${CELL_BUS[c.key.split("/")[0]]})</option>`).join("") + "</select></label>";
}
/* The time axis under a graph. */
function drawPastAxis(ctx, x, width, y, seconds, to) {
  ctx.fillStyle = theme()["--text-dim"];
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillText(`${seconds / 60} min ago`, x, y);
  ctx.textAlign = "right";
  ctx.fillText(to === levelPast.last ? "now" : pastTime(to), x + width, y);
}

/* From quiet to full scale, through the colours of the meters. Built once for a
 * theme: 256 steps as red, green and blue. */
let heatTable = null;
coloured.push(() => { heatTable = null; });
function heatRGB(fraction) {
  if (!heatTable) {
    const t = theme();
    const rgb = (hex) => { const h = hex.replace("#", ""), f = h.length === 3 ? [...h].map((c) => c + c).join("") : h; return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) || 0); };
    const stops = [[0, "--meter-track"], [0.55, "--meter-low"], [0.75, "--meter-mid"], [0.9, "--meter-high"], [1, "--meter-clip"]].map(([at, name]) => [at, rgb(t[name])]);
    heatTable = Array.from({ length: 256 }, (_, i) => {
      const f = i / 255, k = Math.max(1, stops.findIndex(([at]) => at >= f));
      const [a, from] = stops[k - 1], [b, to] = stops[k];
      return from.map((v, c) => Math.round(v + ((to[c] - v) * (f - a)) / (b - a)));
    });
  }
  return heatTable[Math.round(clamp(fraction, 0, 1) * 255)];
}
const heatCSS = (fraction) => `rgb(${heatRGB(fraction).join(",")})`;
