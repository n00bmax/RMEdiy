/* The frequency response graph of the Room correction page: the curves REW
 * sends, how far they are from the target, and the readout under the pointer. */
const curveAt = (curve, hz) => {
  const i = Math.log2(hz / curve.start) * curve.ppo, last = curve.db.length - 1;
  if (last < 1 || !(i > -1e-6 && i < last + 1e-6)) return null;   // the ends belong to it
  const lo = clamp(Math.floor(i), 0, last - 1);
  return curve.db[lo] + (curve.db[lo + 1] - curve.db[lo]) * (i - lo);
};
/* How far a response is from the target over a range, in dB: the average (RMS)
 * and the highest peak above it. Both, because a deep dip cannot be filled and
 * can hide in the average that every peak is gone. */
function curveMiss(curve, target, from, to) {
  let sum = 0;
  let n = 0;
  let peak = -Infinity;
  for (let hz = from; hz <= to; hz *= 2 ** (1 / 48)) {
    const a = curveAt(curve, hz);
    const b = curveAt(target, hz);
    if (a === null || b === null) continue;
    sum += (a - b) ** 2;
    peak = Math.max(peak, a - b);
    n += 1;
  }
  return n ? { average: Math.sqrt(sum / n), peak } : null;
}
const roomView = { low: 20, high: 20000, pointer: null };
const ROOM_COMPARE_COLOURS = ["--group-def-1", "--group-def-2", "--group-def-3", "--group-def-4"];
const roomX = (hz, w) => (Math.log(hz / roomView.low) / Math.log(roomView.high / roomView.low)) * w;
const roomHz = (x, w) => roomView.low * (roomView.high / roomView.low) ** (x / w);
function roomTraces(rc) {
  const traces = [
    { name: "target", curve: rc.result?.target, colour: "--text-dim", width: 1 },
    { name: "before", curve: rc.beforeCurve, colour: "--warn", width: 1.5 },
    { name: "predicted", curve: rc.result?.predicted, colour: "--neon-2", width: 1.5 },
    { name: "after", curve: rc.afterCurve, colour: "--neon", width: 2 },
  ];
  // Any other measurement ticked in the list.
  [...rc.compare.values()].forEach((c, i) => traces.push({ ...c, colour: ROOM_COMPARE_COLOURS[i], width: 1.25 }));
  if (rc.room) {
    // The simulator knows the room, not the volume, so it is moved to the
    // measured level and only its shape is compared.
    const base = rc.beforeCurve || rc.result?.target;
    const mean = (c) => { let s = 0; let n = 0; for (let hz = 30; hz <= 200; hz *= 1.03) { const v = curveAt(c, hz); if (v !== null) { s += v; n += 1; } } return n ? s / n : 0; };
    const shift = base ? mean(base) - mean(rc.room) : 0;
    traces.unshift({ name: "room simulator", curve: { ...rc.room, db: rc.room.db.map((v) => v + shift) }, colour: "--ok", width: 1 });
  }
  return traces.filter((t) => t.curve?.db.length);
}
function drawRoomCorr() {
  const canvas = $("#room-corr-graph");
  const rc = roomCorr;
  if (!canvas || !rc || state.view !== "room") return;
  const w = Math.max(80, canvas.parentElement.clientWidth);
  const h = clamp(Math.round(w * 0.36), 220, 420);
  const ctx = hidpi(canvas, w, h);
  const t = theme();
  ctx.clearRect(0, 0, w, h);
  ctx.font = `11px ${CANVAS_FONT}`;
  const traces = roomTraces(rc);
  const bottom = h - 18;
  const top = 8;
  // 50 dB in view, placed on the loudest part of what is drawn.
  let peak = -Infinity;
  for (const tr of traces) for (let hz = roomView.low; hz < roomView.high; hz *= 1.03) peak = Math.max(peak, curveAt(tr.curve, hz) ?? -Infinity);
  const hi = Number.isFinite(peak) ? Math.ceil((peak + 3) / 10) * 10 : 100;
  const y = (db) => top + ((hi - db) / 50) * (bottom - top);
  const { from, to } = rc.range || roomRange();
  const x0 = clamp(roomX(Math.max(from, 1), w), 0, w);
  const x1 = clamp(roomX(Math.max(to, 1), w), 0, w);
  if (x0 < x1) {
    ctx.fillStyle = t["--line"];
    ctx.globalAlpha = 0.25;
    ctx.fillRect(x0, top, x1 - x0, bottom - top);
    ctx.globalAlpha = 1;
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = t["--line"];
  ctx.fillStyle = t["--text-dim"];
  ctx.textAlign = "center";
  let clear = -Infinity;
  for (const hz of [20, 30, 50, 100, 200, 300, 500, 1000, 2000, 5000, 10000, 20000]) {
    if (hz < roomView.low || hz > roomView.high) continue;
    const x = roomX(hz, w);
    ctx.globalAlpha = 0.4;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.globalAlpha = 1;
    const label = formatHz(hz);
    const half = ctx.measureText(label).width / 2;
    const at = clamp(x, half + 1, w - half - 1);
    if (at - half < clear + 6) continue;
    ctx.fillText(label, at, h - 4);
    clear = at + half;
  }
  ctx.textAlign = "left";
  for (let db = hi; db >= hi - 50; db -= 10) {
    ctx.globalAlpha = 0.4;
    ctx.beginPath(); ctx.moveTo(0, y(db)); ctx.lineTo(w, y(db)); ctx.stroke();
    ctx.globalAlpha = 1;
    if (traces.length && db > hi - 50 && db < hi) ctx.fillText(`${db} dB`, 4, y(db) - 3);
  }
  paintRoomLegend(traces);
  if (!traces.length) {
    ctx.textAlign = "center";
    ctx.fillText("Measure in REW or select a measurement below.", w / 2, h / 2, Math.max(1, w - 24));
    return;
  }
  ctx.save();
  ctx.beginPath(); ctx.rect(0, top, w, bottom - top); ctx.clip();
  for (const tr of traces) {
    ctx.strokeStyle = t[tr.colour] || cssVar(tr.colour);
    ctx.lineWidth = tr.width;
    ctx.beginPath();
    let open = false;
    for (let x = 0; x <= w; x += 1) {
      const v = curveAt(tr.curve, roomHz(x, w));
      if (v === null) { open = false; continue; }
      if (open) ctx.lineTo(x, y(v)); else ctx.moveTo(x, y(v));
      open = true;
    }
    ctx.stroke();
  }
  if (roomView.pointer !== null) {
    const x = clamp(roomView.pointer, 0, w);
    ctx.strokeStyle = t["--text-dim"];
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
  }
  ctx.restore();
}
/* The names beside their colours, with the level under the pointer. */
function paintRoomLegend(traces) {
  const host = $("#room-corr-legend");
  const w = $("#room-corr-graph").parentElement.clientWidth;
  const hz = roomView.pointer === null ? null : roomHz(clamp(roomView.pointer, 0, w), w);
  const html = (hz ? `<b>${esc(eqHz(hz))}</b>` : "") + traces.map((tr) => {
    const v = hz ? curveAt(tr.curve, hz) : null;
    return `<span><i style="background:var(${tr.colour})"></i>${esc(tr.name)}${v === null ? "" : ` ${v.toFixed(1)} dB`}</span>`;
  }).join("");
  if (host._html !== html) { host.innerHTML = html; host._html = html; }
}
function wireRoomGraph() {
  const canvas = $("#room-corr-graph");
  const point = (x) => { roomView.pointer = x; drawRoomCorr(); };
  canvas.addEventListener("pointermove", (e) => point(e.offsetX));
  canvas.addEventListener("pointerleave", () => point(null));
  for (const button of $$("#room-corr-span button")) {
    button.addEventListener("click", () => {
      roomView.high = Number(button.dataset.high);
      for (const b of $$("#room-corr-span button")) b.classList.toggle("is-active", b === button);
      drawRoomCorr();
    });
  }
  window.addEventListener("resize", drawRoomCorr);
}
