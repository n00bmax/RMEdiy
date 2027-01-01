/* ---- Room correction with REW --------------------------------------------
 *
 * REW measures and works out the filters, RMEdiy moves them to the Room EQ of
 * one output and shows what changed. A sweep over REW's API needs REW Pro, so
 * the user presses Measure in REW and the new measurement is picked up here.
 *
 * Nothing is written to the desk without a button press, and what was there
 * before the first write is kept in the browser until Undo. The graph is in
 * room-graph.js and what REW reports in rew-status.js. */
const ROOM_UNDO_KEY = "rmediy.roomeq.undo";
let roomCorr = null;
const roomCorrNow = () => roomCorr;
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
/* ---- getting ready to measure ----
 *
 * REW gets its own playback pair, routed to the one speaker and nowhere else.
 * Which Windows device is which pair is read from the names: "Analog (11+12)"
 * is the playback whose name ends in 11/12 at index 10. Where no pair matches
 * both ways, the user routes REW by hand. */
const isMeasureMic = (name) => /umik|minidsp|dayton|omnimic|umm-?6/i.test(name) && !name.startsWith("EXCL:");
/* `quiet` is the pairs the server heard nothing on, by their left side. It watches both
 * sides over some seconds, and leaves out a pair whose level is not known. */
function roomPlayback(outputs, quiet) {
  const pairs = [];
  for (const device of outputs) {
    const m = device.match(/^Analog \((\d+)\+(\d+)\) \(RME (?!ADI)/);
    if (!m || outputs.filter((d) => d === device).length !== 1) continue;
    const index = Number(m[1]) - 1;
    const ch = state.channels.find((c) => c.type === "playback" && c.index === index);
    if (ch && ch.name.endsWith(` ${m[1]}/${m[2]}`)) pairs.push({ device, index, name: ch.name, key: ch.key });
  }
  // The last pair is the least likely to be in use.
  return pairs.reverse().find((p) => (quiet || []).includes(p.index)) || null;
}
/* The server routes the pair, keeps what was there, and puts it back when this
 * page is left. */
const roomTaken = (rc) => Boolean(rc?.rew?.prepared && !rc.session);
const roomSessionPath = (rc, take) => `/api/rew/session?${take ? "take=1" : `id=${encodeURIComponent(rc.session)}`}`;
async function roomPrepare(rc) {
  const take = roomTaken(rc);
  if (take && !await askYes("Another page is measuring", "End it and prepare here", { danger: true, note: `The routing is set for ${roomSpeakerName(rc.rew.prepared_for)}. A sweep that is running there would be spoiled.` })) return;
  // Asked again: what plays has changed since the page was opened.
  const audio = rc.audio = await request("/api/rew/audio");
  if (audio.level_unit !== "dBFS") throw new Error("set REW's sweep level to dBFS in its Measure window");
  const want = { input: $("#room-corr-mic").value, cal: $("#room-corr-cal").value };
  const playback = roomPlayback(audio.outputs, audio.quiet_playbacks);
  if (playback) {
    want.output = playback.device;
    // One side only: a mono speaker would get the sum of both.
    want.channel = rc.prefix === rc.enable.replace(/\/roomeq\/enable$/, "") ? "L" : "R";
  }
  const level = clamp(Number($("#room-corr-level").value) || 0, -60, 0);
  const send = clamp(Math.round((level - audio.level) * 10) / 10, -60, 0);
  rc.ready = "";
  // Known before the answer, so leaving meanwhile ends this session and no other.
  const replaces = rc.session;
  rc.session = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const got = await request("/api/rew/session", {
    method: "POST",
    body: JSON.stringify({ id: rc.session, replaces, take, enable: rc.enable, playback: playback ? playback.index : -1, send, audio: want }),
  }).catch((err) => {
    if (err.status === 409) rc.session = replaces; // refused, so what was there still is
    throw err;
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
  await request(roomSessionPath(rc, false), { method: "DELETE" });
  rc.prepared = false; rc.ready = ""; rc.session = "";
}
/* The button, which another page's routing has too. */
async function roomPutBackAsked(rc) {
  if (!roomTaken(rc)) return roomPutBack(rc);
  if (!await askYes("Put back what another page has set up?", "Put it back", { danger: true, note: "A sweep that is running there would be spoiled." })) return;
  await request(roomSessionPath(rc, true), { method: "DELETE" });
}
const roomKeep = (rc) => request("/api/rew/session", { method: "PUT", body: JSON.stringify({ id: rc.session, corrected: rc.written }) });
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
  fill("#room-corr-cal", cals, cals.find((n) => n === rc.rew?.calibration) || cals.find((n) => !/90deg/i.test(n)) || "", "none found, load it in REW");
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
  try { return await request(`/api/rew/measurements/${id}/${kind}?smoothing=${encodeURIComponent($("#room-corr-smooth").value)}`); } catch (err) {
    notify(`Reading the measurement failed: ${err.message}`, "error");
    return null;
  }
}
const roomRange = () => ({
  from: Math.round(Number($("#room-corr-from").value)),
  to: Math.round(Number($("#room-corr-to").value)),
  boost: Math.round(Number($("#room-corr-boost").value)),
});
/* What to correct towards. Left as REW has it unless something is chosen. */
function roomTarget() {
  const target = $("#room-corr-target").value;
  return target === "rise"
    ? { target, rise: Number($("#room-corr-rise-slope").value), rise_below: Math.round(Number($("#room-corr-rise-below").value)) }
    : { target };
}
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
  await rc.target.write(writes, newStep("Room correction"));
}
/* Outputs with a signal, so a sweep that reaches the wrong speaker shows. */
function roomPlaying() {
  return state.channels.filter((c) => c.type === "output" && (state.meters[c.key] ?? -120) > -60).map((c) => c.name);
}
/* ---- the speakers ---- */
const ROOM_RESULT_KEY = "rmediy.roomeq.results";
const roomResults = () => {
  try { return JSON.parse(localStorage.getItem(ROOM_RESULT_KEY)) || {}; } catch { return {}; }
};
/* Every output with a Room EQ. The two halves of a pair have bands of their own
 * and share one switch, at the left. */
function roomSpeakers() {
  const out = [];
  for (const ch of state.channels) {
    if (ch.type !== "output") continue;
    const at = `/output/${ch.index}`;
    if (!ctlHas(`${at}/roomeq/enable`)) continue;
    if (ch.index % 2 && ctlOn(`/output/${ch.index - 1}/stereo`)) continue;
    const pair = ctlOn(`${at}/stereo`);
    out.push({ prefix: at, enable: `${at}/roomeq/enable`, name: pair ? `${ch.name} L` : ch.name, key: ch.key });
    if (pair) out.push({ prefix: `/output/${ch.index + 1}`, enable: `${at}/roomeq/enable`, name: `${ch.name} R`, key: ch.key });
  }
  return out;
}
const roomSpeakerName = (enable, prefix = "") => {
  const all = roomSpeakers();
  return (all.find((s) => s.prefix === prefix) || all.find((s) => s.enable === enable))?.name || enable;
};
/* Bands that do something, for the speaker list. */
const roomBandsUsed = (prefix) => tmixBands(prefix, 9, "roomeq").filter((b) => Math.abs(ctlValue(b.addresses.gain) || 0) >= 0.05).length;
function paintRoomSpeakers() {
  const host = $("#room-speakers");
  const undo = roomUndoAll();
  const results = roomResults();
  const list = roomSpeakers();
  const html = list.map((s) => {
    const r = results[s.prefix];
    const bands = roomBandsUsed(s.prefix);
    const says = [
      `Room EQ ${ctlOn(s.enable) ? "on" : "off"}`, bands ? `${bands} ${bands === 1 ? "band" : "bands"}` : "flat",
      r?.after ? `${r.before.toFixed(1)} to ${r.after.toFixed(1)} dB from target` : undo[s.prefix] ? "corrected here" : "",
    ].filter(Boolean).join(" · ");
    return `<button type="button" data-room-speaker="${esc(s.prefix)}" data-on="${ctlOn(s.enable) ? 1 : 0}"`
      + ` aria-pressed="${roomCorr?.prefix === s.prefix}"><b>${esc(s.name)}</b><span>${esc(says)}</span></button>`;
  }).join("") || `<p class="hint">TotalMix has not reported an output with a Room EQ.</p>`;
  if (host._html !== html) { host.innerHTML = html; host._html = html; }
}
const newRoomCorr = (speaker) => ({
  prefix: speaker?.prefix || "", enable: speaker?.enable || "", target: speaker ? roomEQTarget(speaker.prefix) : null,
  rew: roomCorr?.rew || null, info: roomCorr?.info || null, seen: roomCorr?.seen || null, busy: false,
  before: "", after: "", written: false, result: null, plan: null, range: null, beforeCurve: null, afterCurve: null,
  compare: roomCorr?.compare || new Map(), room: roomCorr?.room || null,
  audio: roomCorr?.audio || null, audioError: "", ready: "", prepared: false, session: "", eqWasOn: false,
});
/* Another speaker: what was routed for the last one goes back first. */
function chooseRoomSpeaker(prefix) {
  if (roomCorr?.prefix === prefix) return;
  const speaker = roomSpeakers().find((s) => s.prefix === prefix);
  if (!speaker) return;
  releaseRoom();
  roomCorr = newRoomCorr(speaker);
  // Below its own low cut a speaker is meant to be quiet, not corrected.
  const strip = speaker.enable.replace(/\/roomeq\/enable$/, "");
  $("#room-corr-from").value = ctlOn(`${strip}/lowcut/enable`)
    ? Math.max(30, Math.round(ctlValue(`${strip}/lowcut/freq`) ?? 30)) : 30;
  try { localStorage.setItem("rmediy.roomeq.speaker", prefix); } catch { /* only the choice is lost */ }
  paintRoomCorr();
}
function releaseRoom() {
  const rc = roomCorr;
  if (!rc?.session) return; // nothing, or another page's
  if (rc.rew) rc.rew = { ...rc.rew, prepared: false };
  roomPutBack(rc).then(() => notify("The routing is as it was"))
    .catch((err) => notify(`The routing could not be put back yet: ${err.message}. RMEdiy keeps trying`, "error"));
}
/* The page is open: look for REW. The channels may arrive after it. */
let roomTimer = 0;
function enterRoom() {
  if (!roomCorr) roomCorr = newRoomCorr(null);
  clearInterval(roomTimer);
  roomTimer = setInterval(pollRoomCorr, 1500);
  paintRoomCorr();
  pollRoomCorr();
}
/* Leaving the page puts the desk back, as closing the window did. */
function leaveRoom() {
  clearInterval(roomTimer);
  releaseRoom();
}
function paintRoomEQNow(rc) {
  const host = $("#room-eq-now");
  const strip = rc.enable.replace(/\/roomeq\/enable$/, "");
  const ch = state.channels.find((c) => c.type === "output" && `/output/${c.index}` === strip);
  // The knob being turned must stay the same element.
  if (document.activeElement?.matches?.("#room-eq-now :is(input, select)")) { paintChannelCurves(host); return; }
  const blocks = ch ? chanRoomEQBlocks(ch, strip) : [];
  const html = (rc.prefix === strip ? blocks[0] : blocks[1]) || "";
  if (host._html === html) return;
  host.innerHTML = html; host._html = html;
  paintChannelCurves(host, true);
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
  // Its settings change rarely, so they are asked for every sixth second.
  if (!rc.rew.available) rc.info = null;
  else if (!rc.info || performance.now() - rc.infoAt > 6000) {
    rc.infoAt = performance.now();
    rc.info = await request("/api/rew/status").catch(() => rc.info);
    if (rc !== roomCorr) return;
  }
  if (rc.prepared && !rc.busy) {
    const still = await roomKeep(rc).catch(() => null);
    if (still && !still.active && !rc.busy) { rc.prepared = false; rc.ready = ""; rc.session = ""; }
    if (rc !== roomCorr) return;
  }
  if (rc.rew.available) {
    const ids = rc.rew.measurements.map((m) => m.uuid);
    const fresh = rc.seen ? ids.filter((id) => !rc.seen.includes(id)).pop() : null;
    rc.seen = ids;
    for (const id of rc.compare.keys()) if (!ids.includes(id)) rc.compare.delete(id);
    for (const slot of ["before", "after"]) if (rc[slot] && !ids.includes(rc[slot])) setRoomMeasurement(slot, "");
    // A new sweep belongs to the step the user is on.
    if (fresh && rc.prefix) {
      setRoomMeasurement(rc.written ? "after" : "before", fresh);
      if (!rc.written) roomTask("The calculation", roomCalculate);
    }
    // A microphone plugged in later shows up here.
    if (!rc.audio || !rc.audio.inputs.some(isMeasureMic)) await loadRoomAudio(rc);
    if (rc !== roomCorr) return;
  }
  paintRoomCorr();
}
function paintRoomCorr() {
  if (!roomCorr || state.view !== "room") return;
  if (!roomCorr.prefix) {
    // The last speaker, or the first; the channel list may only be here now.
    let last = "";
    try { last = localStorage.getItem("rmediy.roomeq.speaker"); } catch { /* the first will do */ }
    const all = roomSpeakers();
    const pick = all.find((s) => s.prefix === last) || all[0];
    if (pick) { chooseRoomSpeaker(pick.prefix); return; }
  }
  const rc = roomCorr;
  const rew = rc.rew;
  const up = Boolean(rew?.available);
  const say = (id, text) => setText($(id), text);
  const fill = (id, html) => { const el = $(id); if (el._html !== html) { el.innerHTML = html; el._html = html; } };
  const speakers = roomSpeakers();
  fill("#room-corr-speaker", speakers.map((s) => `<option value="${esc(s.prefix)}">${esc(s.name)}</option>`).join("") || "<option>none reported</option>");
  if (rc.prefix) $("#room-corr-speaker").value = rc.prefix;
  say("#room-corr-status", !rew ? "looking" : up ? "answers" : "no answer");
  $("#room-corr-status").dataset.state = !rew ? "" : up ? "ok" : "bad";
  fill("#rew-facts", up ? rewFacts(rew, rc.info, rc.audio).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")
    : `<p>${esc(rew?.reason || "Looking for REW")}</p>`);
  const mic = $("#room-corr-mic").value;
  const ready = roomReadiness(rc, mic);
  fill("#room-ready", checkItems(ready));
  paintRoomSpeakers();

  const can = state.canWrite && Boolean(rc.prefix) && !rc.busy;
  for (const id of ["#room-corr-mic", "#room-corr-cal"]) $(id).disabled = !rc.audio;
  $("#room-corr-prepare").disabled = !rc.audio || !mic || !can;
  $("#room-corr-putback").hidden = !(rc.prepared || rew?.prepared);
  $("#room-corr-putback").disabled = rc.busy || !state.canWrite;
  say("#room-corr-ready", rc.ready || (rew?.prepared && !rc.prepared ? `Routed for ${roomSpeakerName(rew.prepared_for)} from another page`
    : rc.prepared ? "" : roomFirstMissing(ready)));

  const list = up ? rew.measurements : [];
  for (const slot of ["before", "after"]) {
    const select = $(`#room-corr-${slot}`);
    fill(`#room-corr-${slot}`, `<option value="">${list.length ? "choose a measurement" : "no measurements in REW"}</option>`
      + list.map((m) => `<option value="${esc(m.uuid)}">${esc(`${m.index}: ${m.title}`)}</option>`).join(""));
    if (select.value !== rc[slot]) select.value = rc[slot];
    select.disabled = !list.length;
  }
  $("#room-corr-calc").disabled = !rc.before || !can;
  say("#room-corr-calc", rc.busy ? "Working" : "Calculate");
  $("#room-corr-write").disabled = !rc.plan || !can;
  $("#room-corr-undo").hidden = !roomUndoAll()[rc.prefix];
  $("#room-corr-undo").disabled = !can;
  $("#room-corr-rise").hidden = $("#room-corr-target").value !== "rise";

  fill("#room-corr-filters", !rc.plan ? "" : `<table>${rc.plan.plan.values.filter((v) => v.filter).map((v) => `<tr><th>${v.band.label}</th>`
    + `<td>${EQ_SHAPE_NAMES[v.filter.shape]}</td><td>${eqHz(v.freq)}</td><td>${v.gain.toFixed(1)} dB</td>`
    + `<td>Q ${v.q.toFixed(1)}</td></tr>`).join("") || "<tr><td>REW found nothing to correct in this range</td></tr>"}</table>`
    + (rc.plan.notes.length ? `<ul>${rc.plan.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""));

  const { from, to } = rc.range || roomRange();
  const miss = (c) => (c && rc.result ? curveMiss(c, rc.result.target, from, to) : null);
  const rows = [["Before", miss(rc.beforeCurve)], ["Predicted", miss(rc.result?.predicted)], ["Measured after", miss(rc.afterCurve)]].filter(([, v]) => v);
  fill("#room-corr-result", rows.length ? `<table><tr><th>${from} to ${to} Hz</th><th>Average from target</th><th>Highest peak</th></tr>`
    + rows.map(([name, v]) => `<tr><td>${name}</td><td>${v.average.toFixed(1)} dB</td><td>${v.peak >= 0 ? "+" : ""}${v.peak.toFixed(1)} dB</td></tr>`).join("") + "</table>" : "");
  if (rows.length === 3 && rc.written && rc.noted !== rc.after) {
    rc.noted = rc.after;
    try {
      localStorage.setItem(ROOM_RESULT_KEY, JSON.stringify({ ...roomResults(), [rc.prefix]: { before: rows[0][1].average, after: rows[2][1].average, from, to } }));
    } catch { /* only the note in the list is lost */ }
  }
  fill("#room-measurements", rewMeasurementRows(rc));
  $("#room-measurements-none").hidden = Boolean(list.length);
  paintRoomEQNow(rc);
  drawRoomCorr();
}
/* Read again with another smoothing. */
async function roomResmooth(rc) {
  const [before, after] = await Promise.all([rc.before, rc.after].map((id) => (id ? loadRoomCurve(id, "measured") : null)));
  if (rc !== roomCorr) return;
  rc.beforeCurve = before; rc.afterCurve = after;
  if (rc.result) rc.result = { ...rc.result, predicted: await loadRoomCurve(rc.before, "predicted") || rc.result.predicted };
  for (const [id, c] of rc.compare) c.curve = await loadRoomCurve(id, "measured") || c.curve;
}
async function toggleRoomCompare(rc, id, show) {
  if (!show) rc.compare.delete(id);
  else {
    const m = rc.rew.measurements.find((x) => x.uuid === id);
    const curve = await loadRoomCurve(id, "measured");
    if (curve) rc.compare.set(id, { name: `${m.index}: ${m.title}`, curve });
  }
}
async function roomCalculate(rc) {
  const range = { ...roomRange(), ...roomTarget(), smoothing: $("#room-corr-smooth").value };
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
    if (!button) return;
    switchView("room");
    chooseRoomSpeaker(button.dataset.roomcorr);
  });
  // A page that is reloaded or closed; the server notices by itself, but later.
  window.addEventListener("pagehide", () => {
    if (roomCorr?.session) request(roomSessionPath(roomCorr, false), { method: "DELETE", keepalive: true }).catch(() => {});
  });
  $("#room").addEventListener("click", (event) => {
    const speaker = event.target.closest("[data-room-speaker]");
    if (speaker) chooseRoomSpeaker(speaker.dataset.roomSpeaker);
    const use = event.target.closest("[data-room-use]");
    if (use) {
      const { roomUse: slot, id } = use.dataset;
      const other = slot === "before" ? "after" : "before";
      if (roomCorr[other] === id) setRoomMeasurement(other, "");
      roomCorr.compare.delete(id);
      setRoomMeasurement(slot, roomCorr[slot] === id ? "" : id);
      paintRoomCorr();
    }
  });
  $("#room-measurements").addEventListener("change", (event) => {
    const id = event.target.dataset.roomShow;
    if (id) roomTask("Reading the measurement", (rc) => toggleRoomCompare(rc, id, event.target.checked));
  });
  for (const id of ["#room-corr-from", "#room-corr-to", "#room-corr-target", "#room-corr-mic"]) $(id).addEventListener("change", paintRoomCorr);
  $("#room-corr-speaker").addEventListener("change", (event) => chooseRoomSpeaker(event.target.value));
  $("#room-corr-smooth").addEventListener("change", () => roomTask("Reading the curves", roomResmooth));
  wireControlHost($("#room-eq-now"), paintRoomCorr);
  wireRoomGraph();
  for (const slot of ["before", "after"]) {
    $(`#room-corr-${slot}`).addEventListener("change", (e) => { setRoomMeasurement(slot, e.target.value); paintRoomCorr(); });
  }
  $("#room-corr-prepare").addEventListener("click", () => roomTask("Preparing", roomPrepare));
  $("#room-corr-putback").addEventListener("click", () => roomTask("Putting the routing back", roomPutBackAsked));
  $("#room-corr-calc").addEventListener("click", () => roomTask("The calculation", roomCalculate));
  $("#room-corr-write").addEventListener("click", () => roomTask("Writing", async (rc) => {
    await roomWrite(rc, rc.plan.writes);
    rc.written = true;
    if (rc.prepared) await roomKeep(rc);
    notify(`Written to ${rc.target.name}. Measure again in REW to check it`);
  }));
  $("#room-corr-undo").addEventListener("click", () => roomTask("Undo", async (rc) => {
    await rc.target.write(roomUndoAll()[rc.prefix], newStep("Room correction"));
    setRoomUndo(rc.prefix, null);
    rc.written = false;
    if (rc.prepared) await roomKeep(rc);
    notify(`Put back ${rc.target.name}`);
  }));
  $("#room-corr-room").addEventListener("change", (e) => roomTask("Reading the room simulator", async (rc) => {
    rc.room = e.target.checked ? await request("/api/rew/room") : null;
  }));
}
