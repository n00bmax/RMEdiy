/* How the two sides of a pair belong together: the Phase card for dashboards.
 * A picture of the samples, with mono standing upright, and the correlation under
 * it. The samples come from the audio Windows has (audio.js). */

const phaseAt = new Map();    // cell -> when a card drew it
const phaseData = new Map();  // cell -> { at, ll, rr, lr, f, mix, trail: [points, ...], gain }
const PHASE_TRAIL = 4;
const PHASE_TAU = 0.2;
function phaseWanted(now) {
  for (const [id, at] of phaseAt) if (now - at > SHOWN_MS) { phaseAt.delete(id); phaseData.delete(id); }
  return [...phaseAt.keys()].sort();
}
/* The newest reading of a pair, smoothed towards on every frame drawn: twenty readings
 * a second would be seen as steps. */
const glideSides = (d, now) => (d.mix = mixSides(d.mix, d.f, now));
function mixSides(had, f, now) {
  const k = had ? 1 - Math.exp(-Math.min(1, (now - had.at) / 1000) / PHASE_TAU) : 1;
  const mix = (name) => (had ? had[name] + (f[name] - had[name]) * k : f[name]);
  return { at: now, ll: mix("ll"), rr: mix("rr"), lr: mix("lr") };
}
function notePhase(frame, now) {
  for (const id in frame || {}) {
    if (!phaseAt.has(id)) continue;
    const f = frame[id], had = phaseData.get(id);
    phaseData.set(id, { at: now, f, mix: had?.mix, trail: [f.p, ...(had?.trail || [])].slice(0, PHASE_TRAIL), gain: had?.gain || 0 });
  }
}
/* From +1, both sides the same, through 0, nothing in common, to -1, one side
 * turned round. One side alone has nothing in common with silence. Null while both
 * are silent. */
function correlationOf(d) {
  const quiet = powerOf(-70);
  if (!d || Math.max(d.ll, d.rr) <= quiet) return null;
  return Math.min(d.ll, d.rr) > quiet ? clamp(d.lr / Math.sqrt(d.ll * d.rr), -1, 1) : 0;
}
/* Red is for sides that work against each other. A little below 0 is common in wide
 * stereo, so the colour waits for more than that. */
const phaseColour = (t, c) => t[c < -0.1 ? "--bad" : "--neon"];
/* The phase dots: on a Dorrough pair, and between two speakers. They need the
 * correlation only, so a whole wall of pairs can have one. */
const sidesAt = new Map();
const sidesData = new Map();
function sidesWanted(now) {
  for (const [id, at] of sidesAt) if (now - at > SHOWN_MS) { sidesAt.delete(id); sidesData.delete(id); }
  return [...sidesAt.keys()].sort();
}
function noteSides(frame, now) {
  for (const id in frame || {}) if (sidesAt.has(id)) sidesData.set(id, { at: now, f: frame[id], mix: sidesData.get(id)?.mix });
}
/* Undefined where the pair cannot be measured, null while it is silent. */
function pairCorrelation(keys) {
  if (!meterOpts.phaseDots || keys.length !== 2 || audioTrouble() || !keys.every((key) => audioKeys().has(key))) return undefined;
  const now = performance.now(), id = cellID({ keys });
  sidesAt.set(id, now);
  const d = sidesData.get(id);
  return d && now - d.at < AUDIO_STALE_MS ? correlationOf(glideSides(d, now)) : null;
}
/* From -1 to +1 with the dot on it; no dot while the pair is silent. Nothing
 * where nothing is measured, or in a place too narrow to read it. */
const PHASE_DOT_MIN = 14;
function drawPhaseDot(ctx, x, middle, width, c) {
  if (c === undefined || width < PHASE_DOT_MIN) return;
  const t = theme();
  ctx.fillStyle = t["--line"];
  ctx.fillRect(x, middle - 1.5, width, 3);
  ctx.fillStyle = t["--line-hot"];
  ctx.fillRect(x + width / 2 - 0.5, middle - 4, 1, 8);
  if (c === null) return;
  ctx.fillStyle = phaseColour(t, c);
  ctx.beginPath();
  ctx.arc(x + 3 + ((c + 1) / 2) * (width - 6), middle, 3, 0, Math.PI * 2);
  ctx.fill();
}
const correlationText = (c) => (c === null ? "--" : `${c < 0 ? "\u2212" : "+"}${Math.abs(c).toFixed(2)}`);
/* Two mono channels whose names belong together, such as AN 1 and AN 2 or Front L and
 * Front R, are a left and a right as well. Null for any other channel. */
function monoPair(key) {
  const [bus, n] = key.split("/"), first = n - (n % 2);
  const pair = [`${bus}/${first}`, `${bus}/${first + 1}`], names = pair.map((k) => state.channelsByKey.get(k)?.name);
  if (!names[0] || !names[1] || pair.some((k) => channelGroups().byKey.get(k)?.stereo)) return null;
  const [l, r] = names.map((name) => name.trim().match(/^(.*?)(\d+|L|R|Left|Right)$/i));
  if (!l || !r || l[1] !== r[1]) return null;
  const ends = `${l[2]} ${r[2]}`.toLowerCase();
  return ends === "l r" || ends === "left right" || (l[2] % 2 === 1 && Number(r[2]) === Number(l[2]) + 1) ? pair : null;
}
/* The two channels whose phase belongs on a meter. */
const phasePair = (speaker) => (speaker.sides?.length === 2 ? speaker.sides.map((s) => s.key) : monoPair(speaker.key) || []);
function phaseCells() {
  const known = audioKeys(), cells = audioCells();
  return cells.flatMap((cell) => {
    if (cell.keys.length === 2) return [cell];
    const pair = monoPair(cell.key);
    if (pair?.[0] !== cell.key || !known.has(pair[1])) return [];
    return [{ key: cell.key, keys: pair, label: pair.map((k) => cells.find((c) => c.key === k)?.label || k).join(" and ") }];
  });
}
function paintPhase(canvas, o = {}) {
  const why = audioTrouble(), now = performance.now();
  const cell = why ? null : measuredCell(o, phaseCells(), "phase");
  if (!cell) {
    dashPlaceholder(canvas, why || (o.chan ? "This pair cannot be measured now." : "No pair plays right now."));
    return;
  }
  dashPlaceholder(canvas, null);
  const id = cellID(cell);
  phaseAt.set(id, now);
  const d = phaseData.get(id);
  drawPhase(canvas, d && now - d.at < AUDIO_STALE_MS ? d : null);
}
function drawPhase(canvas, d) {
  const width = hostWidth(canvas, 260), height = hostHeight(canvas, 260);
  const ctx = hidpi(canvas, width, height), t = theme();
  const foot = 40, r = Math.max(20, Math.min(width / 2 - 20, (height - foot) / 2 - 12));
  const cx = width / 2, cy = (height - foot) / 2 + 4;
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = t["--line"];
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  for (const [x, y] of [[0, 1], [1, 0], [Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]]) {
    ctx.moveTo(cx - x * r, cy - y * r);
    ctx.lineTo(cx + x * r, cy + y * r);
  }
  ctx.stroke();
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillStyle = t["--text-dim"];
  const rim = (r + 9) * Math.SQRT1_2;
  ctx.fillText("L", cx - rim, cy - rim);
  ctx.fillText("R", cx + rim, cy - rim);
  if (d) {
    // The picture fills the circle whatever the level: it is about the shape.
    const top = Math.max(1, ...d.trail.flat().map(Math.abs)) * Math.SQRT2;
    d.gain = d.gain && 1 / top > d.gain ? d.gain + (1 / top - d.gain) * 0.05 : 1 / top;
    ctx.fillStyle = t["--neon"];
    d.trail.forEach((points, age) => {
      ctx.globalAlpha = 0.75 * (1 - age / PHASE_TRAIL);
      for (let i = 0; i + 1 < points.length; i += 2) {
        const x = (points[i + 1] - points[i]) * Math.SQRT1_2 * d.gain, y = (points[i + 1] + points[i]) * Math.SQRT1_2 * d.gain;
        ctx.fillRect(cx + x * r - 0.75, cy - y * r - 0.75, 1.5, 1.5);
      }
    });
    ctx.globalAlpha = 1;
  }
  const c = d ? correlationOf(glideSides(d, performance.now())) : null, left = 20, run = width - 40, y = height - foot + 14;
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(left, y - 3, run, 6);
  ctx.fillStyle = t["--line"];
  ctx.fillRect(left + run / 2 - 0.5, y - 6, 1, 12);
  if (c !== null) {
    const at = left + ((c + 1) / 2) * run;
    ctx.fillStyle = phaseColour(t, c);
    ctx.fillRect(Math.min(at, left + run / 2), y - 1.5, Math.abs(at - left - run / 2), 3);
    ctx.beginPath();
    ctx.arc(at, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = t["--text-dim"];
  ctx.fillText("\u22121", left, y + 15);
  ctx.fillText("+1", left + run, y + 15);
  ctx.fillStyle = c !== null && c < -0.1 ? t["--bad"] : t["--text"];
  ctx.fillText(c === null ? "no signal" : `correlation ${correlationText(c)}`, cx, y + 15);
}
