/* One channel in full, after DIGICheck's Totalyser: the Analyser card. And the Stereo
 * balance card. Both show the last minutes from the server's history beside what is
 * there now. */

function paintAnalyser(now, canvas, o = {}) {
  const cell = pastCell(o);
  if (!cell) {
    dashPlaceholder(canvas, o.chan ? "This channel is not there now." : "No main output reported. Choose a channel in Options.");
    return;
  }
  dashPlaceholder(canvas, null);
  const seconds = pastSeconds(o);
  askForPast(seconds);
  const width = hostWidth(canvas, 480), height = hostHeight(canvas, 260);
  const ctx = hidpi(canvas, width, height), t = theme(), floor = meterFloor(now), pair = cell.keys.length === 2;
  ctx.clearRect(0, 0, width, height);
  const sides = cell.keys.map((key) => {
    const peak = ballistic(`an:${key}`, levelNow(key), now);
    return { key, peak, held: state.peakHold ? peakFor(`an:${key}`, heldFrom(key, peak, now), now) : null, rms: rmsReading([key], now)?.avg };
  });
  const figures = height >= 130 ? 36 : 0, track = pair && height >= 190 ? 26 : 0;
  const top = 6, bottom = height - figures - track - 16, run = bottom - top;
  const bar = clamp(width * 0.03, 8, 22), meters = sides.length * (bar + 3) + 6, left = 26, plot = width - left - meters - 8;
  const y = (db) => bottom - (meterPercent(db, floor) / 100) * run;

  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  let lastLabel = -Infinity;
  for (let db = 0; db >= -floor; db -= 10) {
    ctx.fillStyle = t["--line"];
    ctx.fillRect(left, Math.round(y(db)), plot, 1);
    if (y(db) - lastLabel < 12) continue;
    lastLabel = y(db);
    ctx.fillStyle = t["--text-dim"];
    ctx.fillText(String(db), left - 5, y(db));
  }
  const past = analyserPast(canvas, cell, seconds, Math.max(10, Math.floor(plot)));
  drawAnalyserPast(ctx, past, left, y, bottom, floor, t);
  drawPastAxis(ctx, left, plot, bottom + 12, seconds, levelPast.last);

  sides.forEach((s, i) => {
    const x = left + plot + 14 + i * (bar + 3), level = s.rms ?? s.peak;
    ctx.fillStyle = t["--meter-track"];
    ctx.fillRect(x, top, bar, run);
    ctx.fillStyle = meterGradient(ctx, 0, bottom, 0, top, t);
    ctx.fillRect(x, y(level), bar, bottom - y(level));
    // Over an average the live peak is a line of its own, and the held one another.
    if (s.rms !== undefined && s.peak > -floor) { ctx.fillStyle = t["--text"]; ctx.fillRect(x, y(s.peak) - 1, bar, 2); }
    if (s.held !== null && s.held > -floor) { ctx.fillStyle = holdColour(t) || t["--meter-peak"]; ctx.fillRect(x, y(s.held) - 1, bar, 2); }
    ctx.fillStyle = t["--text-dim"];
    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    if (pair) ctx.fillText(i ? "R" : "L", x + bar / 2, bottom + 12);
  });
  const means = sides.map((s) => (s.rms === undefined ? undefined : powerAverage(`balance:${s.key}`, s.rms, BALANCE_TAU, now)));
  const lean = pair && means.every((m) => m !== undefined) && Math.max(...means) > PAST_QUIET ? means[0] - means[1] : null;
  if (track) drawBalanceTrack(ctx, left, bottom + 28, width - left - 8, lean, 12, t);
  if (figures) drawFigures(ctx, 0, height - 30, width, heldFigures(canvas, () => analyserFigures(past.figures, sides, lean, pair)), t);
}
function analyserFigures(f, sides, lean, pair) {
  const rms = sides.every((s) => s.rms !== undefined) ? dbOf(sides.reduce((sum, s) => sum + powerOf(s.rms), 0) / sides.length) : null;
  return [["Peak now", formatLevel(Math.max(...sides.map((s) => s.peak)))], ["RMS now", rms === null ? "--" : formatLevel(rms)],
    ["Highest", loudText(f.highest)], ["Headroom", f.highest === null ? "--" : Math.max(0, -f.highest).toFixed(1)],
    ["Average", loudText(f.average)], ["Dynamics", loudText(f.dynamics)],
    ...(pair ? [["Louder side", lean === null ? "--" : differenceText("L", "R", -lean)]] : []),
    ["Loudest second", loudText(f.loudest)], ["Quietest second", loudText(f.quietest)]];
}
/* Figures change ten times a second, or nobody can read them. */
const figuresShown = new WeakMap();
function heldFigures(canvas, read) {
  if (textFrame || !figuresShown.has(canvas)) figuresShown.set(canvas, read());
  return figuresShown.get(canvas);
}
/* As many as there is room for, the most useful first. */
function drawFigures(ctx, x, y, width, list, t) {
  const n = Math.min(list.length, Math.max(1, Math.floor(width / 84))), step = width / n;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  list.slice(0, n).forEach(([name, value], i) => {
    ctx.fillStyle = t["--text-dim"];
    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.fillText(name, x + i * step, y + 9);
    ctx.fillStyle = t["--text"];
    ctx.font = `600 14px ${CANVAS_FONT}`;
    ctx.fillText(value, x + i * step, y + 26);
  });
}
/* Worked out once a second, not once a frame. */
const pastKept = new WeakMap();
function keptPast(canvas, keys, seconds, columns, work) {
  const signature = `${levelPast.last}|${levelPast.first}|${keys}|${seconds}|${columns}`;
  let kept = pastKept.get(canvas);
  if (kept?.signature !== signature) pastKept.set(canvas, kept = { signature, ...work() });
  return kept;
}
const analyserPast = (canvas, cell, seconds, columns) => keptPast(canvas, cell.keys, seconds, columns, () => ({
  figures: pastFigures(cell.keys, seconds),
  rms: pastColumns(pastOf(cell.keys, "rms", seconds), columns, "rms"), peak: pastColumns(pastOf(cell.keys, "peak", seconds), columns, "peak") }));
/* Several seconds in a pixel give the one furthest out. */
function balancePast(canvas, keys, seconds, columns) {
  return keptPast(canvas, keys, seconds, columns, () => {
    const past = pastBalance(keys, seconds), step = seconds / columns, at = new Float32Array(columns).fill(NaN);
    for (let x = 0; x < columns; x++) {
      for (let i = Math.floor(x * step); i < Math.max(Math.floor(x * step) + 1, Math.floor((x + 1) * step)); i++) {
        const v = past.diff[i];
        if (!Number.isNaN(v) && !(Math.abs(v) <= Math.abs(at[x]))) at[x] = v;
      }
    }
    return { average: past.average, most: past.most, at };
  });
}
/* The average as an area and the peaks as a line over it. */
function drawAnalyserPast(ctx, past, x, y, bottom, floor, t) {
  ctx.fillStyle = t["--neon"];
  ctx.globalAlpha = 0.4;
  past.rms.forEach((db, i) => { if (db > -floor) ctx.fillRect(x + i, y(db), 1, bottom - y(db)); });
  ctx.globalAlpha = 1;
  ctx.strokeStyle = t["--meter-peak"];
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  let open = false;
  past.peak.forEach((db, i) => {
    if (Number.isNaN(db)) { open = false; return; }
    if (open) ctx.lineTo(x + i, y(db)); else ctx.moveTo(x + i, y(db));
    open = true;
  });
  ctx.stroke();
}
/* The balance in a small place: a bar from the centre to the louder side. A bar, so that
 * it is not taken for the phase, which is a dot. */
function drawBalanceMark(ctx, x, middle, width, lean, range) {
  if (lean === undefined || width < PHASE_DOT_MIN) return;
  const t = theme(), half = width / 2, long = lean === null ? 0 : (clamp(lean, -range, range) / range) * half;
  ctx.fillStyle = t["--line"];
  ctx.fillRect(x, middle - 1.5, width, 3);
  ctx.fillStyle = t["--neon-2"];
  ctx.fillRect(x + half - Math.max(0, long), middle - 2.5, Math.abs(long), 5);
  // Its end is marked, so a pair in balance does not look like one without a reading.
  if (lean !== null) ctx.fillRect(x + clamp(half - long - 1.5, 0, width - 3), middle - 3.5, 3, 7);
  ctx.fillStyle = t["--line-hot"];
  if (lean === null) ctx.fillRect(x + half - 0.5, middle - 4, 1, 8);
}
/* How much louder the left of two sides is, in dB, as drawn. Null while both are
 * silent, undefined where there are no two sides or the marks are off. */
const LEAN_RANGE = 6;
function pairLean(sides) {
  if (!meterOpts.balanceMarks || sides?.length !== 2) return undefined;
  const [a, b] = sides.map((side) => Math.max(NO_LEVEL, side.dbTrue ?? side.db ?? NO_LEVEL));
  return Math.max(a, b) <= -meterFloor() ? null : a - b;
}
/* The same for whatever a meter shows: a pair, or one of two channels that are linked. */
function leanOf(speaker, now, face) {
  if (speaker.sides?.length === 2) return pairLean(speaker.sides);
  const pair = meterOpts.balanceMarks && linkedPair(speaker.key);
  return pair ? pairLean(pair.map((key) => ({ db: meanLevel(key, face, now) }))) : undefined;
}
/* Left and right with the louder one marked. lean is how much louder the left is. */
function drawBalanceTrack(ctx, x, y, width, lean, range, t) {
  const mid = x + width / 2, at = lean === null ? mid : mid - (clamp(lean, -range, range) / range) * (width / 2 - 16);
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.fillStyle = t["--text-dim"];
  ctx.textAlign = "left";
  ctx.fillText("L", x, y);
  ctx.textAlign = "right";
  ctx.fillText("R", x + width, y);
  drawBalanceMark(ctx, x + 14, y, width - 28, lean, range);
  ctx.fillStyle = lean === null ? t["--text-faint"] : t["--neon-2"];
  ctx.beginPath();
  ctx.arc(at, y, 4, 0, Math.PI * 2);
  ctx.fill();
}

const BALANCE_RANGES = [1, 3, 6, 12];
const balanceRange = (o) => (BALANCE_RANGES.includes(Number(o.range)) ? Number(o.range) : 6);
function rangeField(o) {
  return `<label class="field"><span>Scale</span><select data-dopt="range">${BALANCE_RANGES.map((r) =>
    `<option value="${r}"${balanceRange(o) === r ? " selected" : ""}>\u00b1${r} dB</option>`).join("")}</select></label>`;
}
function mountStereoBalance(host, o) {
  host.innerHTML = `<div class="card-plot"><canvas data-fill="1" role="img" aria-label="The difference between left and right over time"></canvas></div>`
    + `<div class="card-foot"><button type="button" class="chip" data-act="watch" title="RMEdiy tells you when one side stays louder, with no page open">Watch it</button><span class="hint"></span></div>`;
  const canvas = $("canvas", host), note = $(".hint", host), watch = $('[data-act="watch"]', host);
  watchSize(canvas.parentElement);
  watch.addEventListener("click", () => { const cell = pastCell(o, true); if (cell) watchBalance(cell); });
  let cell, rms;
  const update = () => {
    if (textFrame || cell === undefined) { cell = pastCell(o, true) || null; rms = pastHasRMS(); }
    if (!textFrame) { if (cell && rms) drawStereoBalance(canvas, cell, pastSeconds(o), balanceRange(o)); return; }
    setText(note, !rms ? "Needs TotalMix's RMS: set the Network Remote port in Setup." : !cell ? "Choose a pair in Options." : `${cell.label}, by TotalMix's RMS`);
    watch.disabled = !cell || !rms || !state.canWrite;
    canvas.hidden = !cell || !rms;
    if (!canvas.hidden) drawStereoBalance(canvas, cell, pastSeconds(o), balanceRange(o));
  };
  update.everyFrame = true;
  return update;
}
function drawStereoBalance(canvas, cell, seconds, range) {
  askForPast(seconds);
  const now = performance.now(), t = theme(), width = hostWidth(canvas, 320), height = hostHeight(canvas, 200), ctx = hidpi(canvas, width, height);
  ctx.clearRect(0, 0, width, height);
  const means = cell.keys.map((key) => { const r = rmsReading([key], now); return r && powerAverage(`balance:${key}`, r.avg, BALANCE_TAU, now); });
  const lean = means.every((m) => m !== null) && Math.max(...means) > PAST_QUIET ? means[0] - means[1] : null;
  const left = 26, plot = width - left;
  const past = balancePast(canvas, cell.keys, seconds, Math.max(10, Math.floor(plot)));
  drawBalanceTrack(ctx, 0, 10, width, lean, range, t);
  const said = (v) => (v === null ? "--" : differenceText("L", "R", -v));
  drawFigures(ctx, 0, 22, Math.min(width, 420), heldFigures(canvas, () => [["Now", said(lean)], [`Average of ${seconds / 60} min`, said(past.average)], ["Furthest", said(past.most)]]), t);
  const top = 62, bottom = height - 16, mid = (top + bottom) / 2;
  if (bottom - top < 30) return;
  const y = (v) => mid - (clamp(v, -range, range) / range) * ((bottom - top) / 2);
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  for (const v of [range, range / 2, 0, -range / 2, -range]) {
    ctx.fillStyle = v ? t["--line"] : t["--line-hot"];
    ctx.fillRect(left, Math.round(y(v)), plot, 1);
    if (Math.abs(v) === range / 2 && bottom - top < 90) continue;
    ctx.fillStyle = t["--text-dim"];
    ctx.textAlign = "right";
    ctx.fillText(v ? `${v > 0 ? "L" : "R"} ${Math.abs(v)}` : "0", left - 4, clamp(y(v), top + 5, bottom - 5));
  }
  ctx.fillStyle = t["--neon"];
  for (let x = 0; x < past.at.length; x++) {
    const v = past.at[x];
    if (Number.isNaN(v)) continue;
    const at = y(v);
    ctx.globalAlpha = 0.35;
    ctx.fillRect(left + x, Math.min(at, mid), 1, Math.abs(at - mid));
    ctx.globalAlpha = 1;
    ctx.fillRect(left + x, at - 1, 1, 2);
  }
  drawPastAxis(ctx, left, plot, height - 3, seconds, levelPast.last);
}
async function watchBalance(cell) {
  const pick = (name, list, chosen) => `<select name="${name}">${list.map(([v, n]) => `<option value="${v}"${v === chosen ? " selected" : ""}>${n}</option>`).join("")}</select>`;
  const answer = await askForm(`Watch the balance of ${cell.label}`,
    `<label class="field"><span>Tell when one side is louder by</span>${pick("db", [1, 2, 3, 6].map((v) => [v, `${v} dB`]), 3)}</label>`
    + `<label class="field"><span>On average for</span>${pick("seconds", WATCH_SECONDS.filter(([s]) => s >= 10), 60)}</label>`, "Watch",
    "It is listed on the Meters page and is a sensor in Home Assistant. Pauses do not count.");
  if (answer) saveWatch({ name: cell.label, channels: cell.keys, kind: "balance", db: Number(answer.db), seconds: Number(answer.seconds) });
}
