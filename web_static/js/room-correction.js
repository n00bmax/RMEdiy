/* ---- Room correction with REW --------------------------------------------
 *
 * REW measures and works out the filters, RMEdiy moves them to the Room EQ of
 * one output and shows what changed. A sweep over REW's API needs REW Pro, so
 * the user presses Measure in REW and the new measurement is picked up here.
 *
 * Nothing is written to the desk without a button press, and what was there
 * before the first write is kept in the browser until Undo. */
const ROOM_UNDO_KEY = "rmediy.roomeq.undo";
let roomCorr = null;
const roomUndoAll = () => {
  try { return JSON.parse(localStorage.getItem(ROOM_UNDO_KEY)) || {}; } catch { return {}; }
};
function setRoomUndo(prefix, writes) {
  const all = roomUndoAll();
  if (writes) all[prefix] = writes; else delete all[prefix];
  localStorage.setItem(ROOM_UNDO_KEY, JSON.stringify(all));
}
/* Everything a correction may touch, as it is now. */
function roomEQNow(target, enable) {
  const at = target.bands.flatMap((b) => [b.at.type, b.at.freq, b.at.q, b.at.gain]);
  return [...at, enable].map((a) => ({ at: a, value: ctlValue(a) })).filter((w) => w.value !== null);
}
const REW_SHAPES = { PK: "peaking", LS: "lowshelf", HS: "highshelf" };
/* REW's filters on TotalMix's bands, with the Room EQ switched on last. */
function roomCorrPlan(target, enable, filters) {
  const usable = filters.filter((f) => REW_SHAPES[f.type] && f.frequency > 0);
  const plan = fitEQFilters(usable.map((f) => ({
    shape: REW_SHAPES[f.type], freq: f.frequency, gain: f.gaindB || 0, q: f.q || 0.7,
  })), target.bands);
  const notes = [
    ...filters.filter((f) => !usable.includes(f)).map((f) => `Left out: RMEdiy cannot write REW's ${f.type} filter`),
    ...plan.left.map(({ f, why }) => `Left out ${EQ_SHAPE_NAMES[f.shape]} at ${eqHz(f.freq)}: ${why}`),
    ...plan.limited,
  ];
  return { plan, notes, writes: [...eqImportWrites(target, plan, null), { at: enable, value: 1 }] };
}
const curveAt = (curve, hz) => {
  const i = Math.log2(hz / curve.start) * curve.ppo;
  const lo = Math.floor(i);
  if (lo < 0 || lo + 1 >= curve.db.length) return null;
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
/* ---- getting ready to measure ----
 *
 * REW gets its own playback pair, routed to the one speaker and nowhere else.
 * Which Windows device is which pair is read from the names: "Analog (11+12)"
 * is the playback whose name ends in 11/12 at index 10. Where no pair matches
 * both ways, the user routes REW by hand. */
const isMeasureMic = (name) => /umik|minidsp|dayton|omnimic|umm-?6/i.test(name) && !name.startsWith("EXCL:");
function roomPlayback(outputs) {
  const pairs = [];
  for (const device of outputs) {
    const m = device.match(/^Analog \((\d+)\+(\d+)\) \(RME (?!ADI)/);
    if (!m || outputs.filter((d) => d === device).length !== 1) continue;
    const index = Number(m[1]) - 1;
    const ch = state.channels.find((c) => c.type === "playback" && c.index === index);
    if (ch && ch.name.endsWith(` ${m[1]}/${m[2]}`)) pairs.push({ device, index, name: ch.name, key: ch.key });
  }
  // The last pair is the least likely to be in use; one with sound on it is not free.
  return pairs.reverse().find((p) => (state.meters[p.key] ?? -120) < -90) || null;
}
/* The server routes the pair, keeps what was there, and puts it back when this
 * window closes or the page goes away. */
async function roomPrepare(rc) {
  const audio = rc.audio;
  if (audio.level_unit !== "dBFS") throw new Error("set REW's sweep level to dBFS in its Measure window");
  const want = { input: $("#room-corr-mic").value, cal: $("#room-corr-cal").value };
  const playback = roomPlayback(audio.outputs);
  if (playback) {
    want.output = playback.device;
    // One side only: a mono speaker would get the sum of both.
    want.channel = rc.prefix === rc.enable.replace(/\/roomeq\/enable$/, "") ? "L" : "R";
  }
  const level = clamp(Number($("#room-corr-level").value) || 0, -60, 0);
  const send = clamp(Math.round((level - audio.level) * 10) / 10, -60, 0);
  rc.ready = "";
  const got = await request("/api/rew/session", {
    method: "POST",
    body: JSON.stringify({ enable: rc.enable, playback: playback ? playback.index : -1, send, audio: want }),
  });
  rc.prepared = true;
  rc.eqWasOn = got.eq_was_on;
  const real = +(audio.level + send).toFixed(1);
  rc.ready = !playback ? "REW is set up. Route its sound to this speaker in TotalMix, then press Measure in REW."
    : `Ready. REW plays through ${playback.name} to this speaker${got.also.length
      ? ` and to ${got.also.join(", ")}, which TotalMix has linked to it,` : " only,"} at ${real} dBFS`
      + `${Math.abs(real - level) > 0.05 ? ", as near as REW's own level allows" : ""}. Press Measure in REW.`;
}
async function roomPutBack(rc) {
  await request("/api/rew/session", { method: "DELETE" });
  if (rc) { rc.prepared = false; rc.ready = ""; }
}
const roomKeep = (rc) => request("/api/rew/session", { method: "PUT", body: JSON.stringify({ corrected: rc.written }) });
async function loadRoomAudio(rc) {
  try { rc.audio = await request("/api/rew/audio"); rc.audioError = ""; } catch (err) { rc.audio = null; rc.audioError = err.message; }
  if (rc !== roomCorr || !rc.audio) return;
  const fill = (id, list, chosen, none) => {
    const html = (chosen ? "" : `<option value="">${none}</option>`)
      + list.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    const el = $(id);
    if (el._html === html) return;
    const keep = el.value;
    el.innerHTML = html; el._html = html;
    el.value = keep && list.includes(keep) ? keep : chosen;
  };
  const inputs = rc.audio.inputs.filter((n) => !n.startsWith("EXCL:"));
  fill("#room-corr-mic", inputs, inputs.find(isMeasureMic) || "", "choose the microphone");
  const cals = [...rc.audio.calibrations].sort((a, b) => a.length - b.length);
  fill("#room-corr-cal", cals, cals.find((n) => !/90deg/i.test(n)) || "", "none found, load it in REW");
}
function openRoomCorr(prefix, enable) {
  const sheet = $("#room-corr");
  const target = roomEQTarget(prefix);
  if (!sheet || !target.bands.length) return;
  clearInterval(roomCorr?.timer);
  roomCorr = {
    prefix, enable, target, rew: null, seen: null, busy: false,
    before: "", after: "", written: false, result: null, plan: null, afterCurve: null, room: null,
    audio: null, audioError: "", ready: "", prepared: false, eqWasOn: false,
  };
  $("#room-corr-title").textContent = `Room correction of ${target.name.replace(/^Room EQ of /, "")}`;
  $("#room-corr-room").checked = false;
  // Below its own low cut a speaker is meant to be quiet, not corrected.
  const strip = enable.replace(/\/roomeq\/enable$/, "");
  $("#room-corr-from").value = ctlOn(`${strip}/lowcut/enable`)
    ? Math.max(30, Math.round(ctlValue(`${strip}/lowcut/freq`) ?? 30)) : 30;
  if (sheet.open) sheet.close();
  sheet.showModal();
  paintRoomCorr();
  pollRoomCorr();
  roomCorr.timer = setInterval(pollRoomCorr, 1500);
}
async function pollRoomCorr() {
  const rc = roomCorr;
  if (!rc || rc.polling) return;
  rc.polling = true;
  try {
    rc.rew = await request("/api/rew");
  } catch (err) {
    rc.rew = { available: false, reason: err.message };
  } finally {
    rc.polling = false;
  }
  if (rc !== roomCorr) return;
  if (rc.prepared && !rc.busy) {
    const still = await roomKeep(rc).catch(() => null);
    if (still && !still.active && !rc.busy) { rc.prepared = false; rc.ready = ""; }
    if (rc !== roomCorr) return;
  }
  if (rc.rew.available) {
    const ids = rc.rew.measurements.map((m) => m.uuid);
    const fresh = rc.seen ? ids.filter((id) => !rc.seen.includes(id)).pop() : null;
    rc.seen = ids;
    for (const slot of ["before", "after"]) if (rc[slot] && !ids.includes(rc[slot])) setRoomMeasurement(slot, "");
    // A new sweep belongs to the step the user is on.
    if (fresh) {
      setRoomMeasurement(rc.written ? "after" : "before", fresh);
      if (!rc.written) roomTask("The calculation", roomCalculate);
    }
    // A microphone plugged in later shows up here.
    if (!rc.audio || !rc.audio.inputs.some(isMeasureMic)) await loadRoomAudio(rc);
    if (rc !== roomCorr) return;
  }
  paintRoomCorr();
}
function setRoomMeasurement(slot, id) {
  const rc = roomCorr;
  if (rc[slot] === id) return;
  rc[slot] = id;
  if (slot === "before") {
    rc.result = null; rc.plan = null;
    if (id) loadRoomCurve(id, "measured").then((c) => { if (rc.before === id) { rc.beforeCurve = c; paintRoomCorr(); } });
    else rc.beforeCurve = null;
  } else {
    rc.afterCurve = null;
    if (id) loadRoomCurve(id, "measured").then((c) => { if (rc.after === id) { rc.afterCurve = c; paintRoomCorr(); } });
  }
}
async function loadRoomCurve(id, kind) {
  try { return await request(`/api/rew/measurements/${id}/${kind}`); } catch (err) {
    notify(`Reading the measurement failed: ${err.message}`, "error");
    return null;
  }
}
const roomRange = () => ({
  from: Math.round(Number($("#room-corr-from").value)),
  to: Math.round(Number($("#room-corr-to").value)),
  boost: Math.round(Number($("#room-corr-boost").value)),
});
async function roomTask(what, run) {
  const rc = roomCorr;
  if (!rc || rc.busy) return;
  rc.busy = true;
  paintRoomCorr();
  try { await run(rc); } catch (err) { notify(`${what} failed: ${err.message}`, "error"); } finally {
    rc.busy = false;
    if (rc === roomCorr) paintRoomCorr();
  }
}
/* The first write keeps what was there; later ones must not replace it. */
async function roomWrite(rc, writes) {
  if (!roomUndoAll()[rc.prefix]) {
    // Prepare may have switched the Room EQ off; it was on before that.
    setRoomUndo(rc.prefix, roomEQNow(rc.target, rc.enable)
      .map((w) => (rc.eqWasOn && w.at === rc.enable ? { at: w.at, value: 1 } : w)));
  }
  await rc.target.write(writes);
}
/* Outputs with a signal, so a sweep that reaches the wrong speaker shows. */
function roomPlaying() {
  return state.channels.filter((c) => c.type === "output" && (state.meters[c.key] ?? -120) > -60).map((c) => c.name);
}
function paintRoomCorr() {
  const rc = roomCorr;
  if (!rc || !$("#room-corr")?.open) return;
  const rew = rc.rew;
  const up = Boolean(rew?.available);
  const say = (id, text) => { const el = $(id); if (el.textContent !== text) el.textContent = text; };
  say("#room-corr-status", !rew ? "Looking for REW" : !up ? rew.reason
    : [rew.version, `input: ${rew.input || "not reported"}`,
      rew.calibration ? `calibration: ${rew.calibration.split(/[\\/]/).pop()}` : "no microphone calibration file loaded"].join(" · "));
  $("#room-corr-status").dataset.warn = rew && (!up || !rew.calibration) ? "1" : "0";

  const on = ctlOn(rc.enable);
  const mic = $("#room-corr-mic").value;
  $("#room-corr-prepare").disabled = !rc.audio || !mic || rc.busy || !state.canWrite;
  $("#room-corr-putback").hidden = !(rc.prepared || rew?.prepared);
  $("#room-corr-putback").disabled = rc.busy || !state.canWrite;
  const strip = rc.enable.replace(/\/roomeq\/enable$/, "");
  say("#room-corr-ready", rc.audioError || (ctlOn(`${strip}/mute`) ? "This output is muted in TotalMix, so a sweep would be silent."
    : rc.ready || (rc.audio && !mic ? "REW lists no measurement microphone. Plug it in; if it does not appear, restart REW." : "")));
  say("#room-corr-eq", on ? "Room EQ is on" : "Room EQ is off");
  const playing = roomPlaying();
  say("#room-corr-playing", playing.length ? `Outputs with a signal now: ${playing.join(", ")}` : "No output has a signal now");

  const list = up ? rew.measurements : [];
  for (const slot of ["before", "after"]) {
    const select = $(`#room-corr-${slot}`);
    const html = `<option value="">${list.length ? "choose a measurement" : "no measurements in REW"}</option>`
      + list.map((m) => `<option value="${esc(m.uuid)}">${esc(`${m.index}: ${m.title}`)}</option>`).join("");
    if (select._html !== html) { select.innerHTML = html; select._html = html; }
    if (select.value !== rc[slot]) select.value = rc[slot];
    select.disabled = !list.length;
  }
  $("#room-corr-calc").disabled = !rc.before || rc.busy || !state.canWrite;
  say("#room-corr-calc", rc.busy ? "Working" : "Calculate");
  $("#room-corr-write").disabled = !rc.plan || rc.busy || !state.canWrite;
  $("#room-corr-undo").hidden = !roomUndoAll()[rc.prefix];
  $("#room-corr-undo").disabled = rc.busy || !state.canWrite;

  const out = $("#room-corr-filters");
  const html = !rc.plan ? "" : `<table>${rc.plan.plan.values.filter((v) => v.filter).map((v) => `<tr><th>${v.band.label}</th>`
    + `<td>${EQ_SHAPE_NAMES[v.filter.shape]}</td><td>${eqHz(v.freq)}</td><td>${v.gain.toFixed(1)} dB</td>`
    + `<td>Q ${v.q.toFixed(1)}</td></tr>`).join("") || "<tr><td>REW found nothing to correct in this range</td></tr>"}</table>`
    + (rc.plan.notes.length ? `<ul>${rc.plan.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : "");
  if (out._html !== html) { out.innerHTML = html; out._html = html; }

  const { from, to } = rc.range || roomRange();
  const miss = (label, c) => {
    const v = c && rc.result ? curveMiss(c, rc.result.target, from, to) : null;
    return v && `${label} ${v.average.toFixed(1)} dB, highest peak ${v.peak >= 0 ? "+" : ""}${v.peak.toFixed(1)}`;
  };
  const parts = [miss("before", rc.beforeCurve), miss("predicted", rc.result?.predicted), miss("measured after", rc.afterCurve)].filter(Boolean);
  say("#room-corr-result", parts.length ? `Average distance from the target, ${from} to ${to} Hz: ${parts.join(" · ")}` : "");
  drawRoomCorr();
}
function roomTraces(rc) {
  const traces = [
    { name: "target", curve: rc.result?.target, colour: "--text-dim", width: 1 },
    { name: "before", curve: rc.beforeCurve, colour: "--warn", width: 1.5 },
    { name: "predicted", curve: rc.result?.predicted, colour: "--neon-2", width: 1.5 },
    { name: "after", curve: rc.afterCurve, colour: "--neon", width: 2 },
  ];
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
  if (!canvas || !rc) return;
  const w = Math.max(80, canvas.parentElement.clientWidth);
  const h = 230;
  const ctx = hidpi(canvas, w, h);
  const t = theme();
  ctx.clearRect(0, 0, w, h);
  ctx.font = `9px ${CANVAS_FONT}`;
  const traces = roomTraces(rc);
  const bottom = h - 14;
  const top = 16;
  // 50 dB in view, placed on the loudest part of what is drawn.
  let peak = -Infinity;
  for (const tr of traces) for (let hz = 20; hz < 20000; hz *= 1.05) peak = Math.max(peak, curveAt(tr.curve, hz) ?? -Infinity);
  const hi = Number.isFinite(peak) ? Math.ceil((peak + 3) / 10) * 10 : 100;
  const y = (db) => top + ((hi - db) / 50) * (bottom - top);
  const { from, to } = rc.range || roomRange();
  if (from < to) {
    ctx.fillStyle = t["--line"];
    ctx.globalAlpha = 0.25;
    ctx.fillRect(hzToX(from, w), top, hzToX(to, w) - hzToX(from, w), bottom - top);
    ctx.globalAlpha = 1;
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = t["--line"];
  ctx.fillStyle = t["--text-dim"];
  for (const hz of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    const x = hzToX(hz, w);
    ctx.globalAlpha = 0.4;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.globalAlpha = 1;
    const label = formatHz(hz);
    const half = ctx.measureText(label).width / 2;
    ctx.textAlign = "center";
    ctx.fillText(label, clamp(x, half + 1, w - half - 1), h - 3);
  }
  ctx.textAlign = "left";
  for (let db = hi; db >= hi - 50; db -= 10) {
    ctx.globalAlpha = 0.4;
    ctx.beginPath(); ctx.moveTo(0, y(db)); ctx.lineTo(w, y(db)); ctx.stroke();
    ctx.globalAlpha = 1;
    if (traces.length && db > hi - 50 && db < hi) ctx.fillText(`${db} dB`, 3, y(db) - 2);
  }
  if (!traces.length) {
    ctx.textAlign = "center";
    ctx.fillText("Measure in REW and the response appears here", w / 2, h / 2);
    return;
  }
  let lx = 3;
  for (const tr of traces) {
    ctx.save();
    ctx.beginPath(); ctx.rect(0, top, w, bottom - top); ctx.clip();
    ctx.strokeStyle = t[tr.colour];
    ctx.lineWidth = tr.width;
    ctx.beginPath();
    let open = false;
    for (let x = 0; x <= w; x += 1) {
      const v = curveAt(tr.curve, xToHz(x, w));
      if (v === null) { open = false; continue; }
      if (open) ctx.lineTo(x, y(v)); else ctx.moveTo(x, y(v));
      open = true;
    }
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = t[tr.colour];
    ctx.fillRect(lx, 5, 10, 3);
    ctx.fillText(tr.name, lx + 14, 10);
    lx += ctx.measureText(tr.name).width + 28;
  }
}
async function roomCalculate(rc) {
  const range = roomRange();
  const id = rc.before;
  const result = await request(`/api/rew/measurements/${id}/correct`, { method: "POST", body: JSON.stringify(range) });
  if (rc.before !== id) return;
  rc.range = range;
  rc.result = result;
  rc.beforeCurve = result.measured;
  rc.plan = roomCorrPlan(rc.target, rc.enable, result.filters);
}
function wireRoomCorr() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-roomcorr]");
    if (button) openRoomCorr(button.dataset.roomcorr, button.dataset.enable);
  });
  const sheet = $("#room-corr");
  if (!sheet) return;
  sheet.addEventListener("close", () => {
    if (sheet.open) return; // closed and opened again for another speaker
    clearInterval(roomCorr?.timer);
    const rc = roomCorr;
    roomCorr = null;
    if (!rc || !(rc.prepared || rc.busy || rc.rew?.prepared)) return;
    roomPutBack(null).then(() => notify("The routing is as it was"))
      .catch((err) => notify(`The routing could not be put back yet: ${err.message}. RMEdiy keeps trying`, "error"));
  });
  // A page that is reloaded or closed; the server notices by itself, but later.
  window.addEventListener("pagehide", () => {
    if (roomCorr && (roomCorr.prepared || roomCorr.busy)) request("/api/rew/session", { method: "DELETE", keepalive: true }).catch(() => {});
  });
  // Enter in a number field would press the first button, which is Close.
  sheet.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.tagName === "INPUT") e.preventDefault(); });
  for (const slot of ["before", "after"]) {
    $(`#room-corr-${slot}`).addEventListener("change", (e) => { setRoomMeasurement(slot, e.target.value); paintRoomCorr(); });
  }
  $("#room-corr-prepare").addEventListener("click", () => roomTask("Preparing", roomPrepare));
  $("#room-corr-putback").addEventListener("click", () => roomTask("Putting the routing back", roomPutBack));
  $("#room-corr-calc").addEventListener("click", () => roomTask("The calculation", roomCalculate));
  $("#room-corr-write").addEventListener("click", () => roomTask("Writing", async (rc) => {
    await roomWrite(rc, rc.plan.writes);
    rc.written = true;
    if (rc.prepared) await roomKeep(rc);
    notify(`Written to ${rc.target.name}. Measure again in REW to check it`);
  }));
  $("#room-corr-undo").addEventListener("click", () => roomTask("Undo", async (rc) => {
    await rc.target.write(roomUndoAll()[rc.prefix]);
    setRoomUndo(rc.prefix, null);
    rc.written = false;
    if (rc.prepared) await roomKeep(rc);
    notify(`Put back ${rc.target.name}`);
  }));
  $("#room-corr-room").addEventListener("change", (e) => roomTask("Reading the room simulator", async (rc) => {
    rc.room = e.target.checked ? await request("/api/rew/room") : null;
  }));
  window.addEventListener("resize", () => { if (sheet.open) drawRoomCorr(); });
}
