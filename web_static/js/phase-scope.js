/* How the two sides of a pair belong together: the Phase card for dashboards.
 * A picture of the samples, with mono standing upright, and the correlation under
 * it. The samples come from the audio Windows has (audio.js). */

const phaseAt = new Map();    // cell -> when a card drew it
const phaseData = new Map();  // cell -> { at, ll, rr, lr, trail: [points, ...], gain }
const PHASE_TRAIL = 4;
const PHASE_TAU = 0.3;
function phaseWanted(now) {
  for (const [id, at] of phaseAt) if (now - at > SHOWN_MS) { phaseAt.delete(id); phaseData.delete(id); }
  return [...phaseAt.keys()].sort();
}
function notePhase(frame, now) {
  for (const id in frame || {}) {
    if (!phaseAt.has(id)) continue;
    const f = frame[id], had = phaseData.get(id);
    const k = had ? 1 - Math.exp(-Math.min(1, (now - had.at) / 1000) / PHASE_TAU) : 1;
    const mix = (name) => (had ? had[name] + (f[name] - had[name]) * k : f[name]);
    phaseData.set(id, { at: now, ll: mix("ll"), rr: mix("rr"), lr: mix("lr"), trail: [f.p, ...(had?.trail || [])].slice(0, PHASE_TRAIL), gain: had?.gain || 0 });
  }
}
/* From +1, both sides the same, through 0, nothing in common, to -1, one side
 * turned round. Null while there is no signal on both sides. */
function correlationOf(d) {
  const quiet = powerOf(-70);
  return d && d.ll > quiet && d.rr > quiet ? clamp(d.lr / Math.sqrt(d.ll * d.rr), -1, 1) : null;
}
function phaseCells() {
  return audioCells().filter((cell) => cell.keys.length === 2);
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
  const c = correlationOf(d), left = 20, run = width - 40, y = height - foot + 14;
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(left, y - 3, run, 6);
  ctx.fillStyle = t["--line"];
  ctx.fillRect(left + run / 2 - 0.5, y - 6, 1, 12);
  if (c !== null) {
    const at = left + ((c + 1) / 2) * run;
    ctx.fillStyle = c < 0 ? t["--bad"] : t["--neon"];
    ctx.fillRect(Math.min(at, left + run / 2), y - 1.5, Math.abs(at - left - run / 2), 3);
    ctx.beginPath();
    ctx.arc(at, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = t["--text-dim"];
  ctx.fillText("\u22121", left, y + 15);
  ctx.fillText("+1", left + run, y + 15);
  ctx.fillStyle = c !== null && c < 0 ? t["--bad"] : t["--text"];
  ctx.fillText(c === null ? "no signal on both sides" : `correlation ${c < 0 ? "\u2212" : "+"}${Math.abs(c).toFixed(2)}`, cx, y + 15);
}
