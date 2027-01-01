/* The routing matrix: every source down the side, every output across the top,
 * and the level of each send where they meet. It uses the mixer's own filters
 * and the same typed level as a strip. */
const matrixCells = new Map(), matrixHeads = new Map();
const matrixKey = (bus, source, destination) => `${bus}/${source}/${destination}`;
/* The channels to list. A search that names only sources still shows every
 * output, and the other way round. */
function matrixChannels() {
  const open = new Set();
  for (const s of state.sends || []) {
    if (!sendIsOpen(s)) continue;
    open.add(`${s.bus}/${s.source}`);
    open.add(`out/${s.destination}`);
  }
  const side = (types) => {
    const pick = (list) => types.flatMap((type) =>
      orderStrips(type, stripLeaders(list.filter((c) => c.type === type))));
    const found = pick(visibleChannels("all"));
    const list = found.length || !state.search.trim() ? found : pick(state.channels);
    return meterOpts.matrixUnused ? list : list.filter((c) => open.has(c.key));
  };
  return { sources: side(["input", "playback"]), outputs: side(["output"]) };
}
function matrixMarkup({ sources, outputs }) {
  if (!sources.length || !outputs.length) return '<p class="hint">No routing among these channels.</p>';
  const name = (ch) => {
    const colour = stripColour(ch);
    return `<span${colour ? ` style="--strip-colour:${colour}"` : ""}>${esc(shortName(ch))}</span>`;
  };
  let type = "";
  const rows = sources.map((ch) => {
    const first = ch.type !== type;
    type = ch.type;
    const cells = outputs.map((o) =>
      `<td><button data-send="${ch.key}/${o.index}" aria-label="${esc(ch.name)} into ${esc(o.name)}"></button></td>`);
    return `<tr data-bus="${ch.type}"${first ? ' data-first="1"' : ""}>`
      + `<th scope="row" data-key="${ch.key}" title="${esc(ch.name)} - ${esc(ch.type)}. Double-click to mute, Shift+click for phase">${name(ch)}</th>${cells.join("")}</tr>`;
  });
  const heads = outputs.map((o) => `<th scope="col" data-key="${o.key}" title="${esc(o.name)}. Double-click to mute, Shift+click for phase">${name(o)}</th>`);
  return `<table class="matrix"><thead><tr><th></th>${heads.join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
}
/* Opening a send can bring in a channel that was not listed. */
let matrixShown = "";
const shownKeys = ({ sources, outputs }) => [...sources, ...outputs].map((c) => c.key).join();
function refreshMatrix() {
  if (typingOpen() || draggingControl) return;
  if (shownKeys(matrixChannels()) === matrixShown) updateMatrix();
  else drawMatrix();
}
function drawMatrix() {
  const host = $("#matrix-body");
  const shown = matrixChannels();
  matrixShown = shownKeys(shown);
  host.innerHTML = matrixMarkup(shown);
  matrixTotals = `${shown.sources.length} sources into ${shown.outputs.length} outputs`;
  matrixPointed = null;
  matrixCells.clear();
  for (const cell of $$("#matrix-body button[data-send]")) matrixCells.set(cell.dataset.send, cell);
  matrixHeads.clear();
  for (const head of $$("#matrix-body th[data-key]")) matrixHeads.set(head.dataset.key, head);
  updateMatrix();
}
function updateMatrix() {
  if (!matrixCells.size) return;
  const levels = new Map();
  for (const s of state.sends || []) levels.set(matrixKey(s.bus, s.source, s.destination), s.level);
  for (const [key, head] of matrixHeads) {
    const ch = state.channelsByKey.get(key);
    if (!ch) continue;
    const marks = `${ch.mute ? "M" : ""}${ctlOn(`${chanPrefix(ch)}/phase`) ? "Ø" : ""}`;
    if ((head.dataset.marks || "") !== marks) head.dataset.marks = marks;
  }
  for (const [key, cell] of matrixCells) paintMatrixCell(cell, state.pending.get(`mx:${key}`) ?? levels.get(key));
  sayMatrix();
}
/* The line over the matrix: the crossing under the pointer in words, or the totals. */
let matrixTotals = "", matrixPointed = null;
function matrixSays(key) {
  const [bus, source, destination] = key.split("/");
  const from = state.channelsByKey.get(`${bus}/${source}`), to = state.channelsByKey.get(`out/${destination}`);
  const level = matrixLevel(key);
  const muted = [from, to].filter((c) => c?.mute).map((c) => `${c.name} is muted`);
  return [`${from?.name || source} into ${to?.name || destination}`, level > MIN_DB ? `${formatDB(level)} dB` : "off", ...muted].join(" \u00b7 ");
}
const sayMatrix = () => setText($("#matrix-count"), matrixPointed ? matrixSays(matrixPointed) : matrixTotals);
function paintMatrixCell(cell, level) {
  const on = level !== undefined && level > MIN_DB;
  const text = on ? formatDB(level) : "";
  if (cell.textContent === text) return;
  cell.textContent = text;
  cell.dataset.on = on ? "1" : "0";
  cell.style.setProperty("--fill", on ? (faderPos(level) / FADER_TOP).toFixed(2) : "0");
}
const matrixSend = (key) => (state.sends || []).find((s) => matrixKey(s.bus, s.source, s.destination) === key);
const matrixLevel = (key) => state.pending.get(`mx:${key}`) ?? matrixSend(key)?.level ?? MIN_DB;
function setMatrixLevel(cell, db) {
  const key = cell.dataset.send, [bus, source, destination] = key.split("/");
  paintMatrixCell(cell, db);
  return queueSendLevel(`mx:${key}`, matrixSend(key) || { bus, source, destination, missing: true }, db);
}
/* TotalMix's patchbay: from silence to 0 dB, and from any level to off. */
function toggleMatrix(cell) {
  const now = matrixLevel(cell.dataset.send), to = now > MIN_DB ? MIN_DB : 0;
  if (riseAllowed(`mx:${cell.dataset.send}`, now, to)) setMatrixLevel(cell, to);
}
/* Dragging up or down from a cell changes its level, on the fader's own curve. */
function dragMatrix(cell, event) {
  let at = faderPos(matrixLevel(cell.dataset.send)), last = event.clientY, moved = false;
  const move = (e) => {
    if (!moved && Math.abs(e.clientY - event.clientY) < 4) return;
    if (!moved) { moved = true; holdStrips(true); clearTimeout(matrixClick); }
    at += (last - e.clientY) / 200 * FADER_TOP * (e.shiftKey ? 0.15 : 1);
    last = e.clientY;
    setMatrixLevel(cell, faderDb(clamp(at, 0, FADER_TOP)));
  };
  const up = () => {
    for (const kind of ["pointermove", "pointerup", "pointercancel"]) window.removeEventListener(kind, kind === "pointermove" ? move : up);
    if (!moved) return;
    holdStrips(false);
    matrixDragged = performance.now();
    releaseStrips();
    refreshMatrix();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}
/* On a label, as in TotalMix: Ctrl+click or a double click mutes the whole line, and
 * Shift+click turns its phase. */
function clickMatrixLabel(event) {
  const ch = state.channelsByKey.get(event.target.closest("th[data-key]")?.dataset.key);
  if (!ch || !state.canWrite) return;
  const ctrl = event.ctrlKey || event.metaKey, twice = event.type === "dblclick";
  if (twice ? ctrl || event.shiftKey || !meterOpts.doubleClick : !ctrl && !event.shiftKey) return;
  const phase = `${chanPrefix(ch)}/phase`;
  if (twice || ctrl) switchChannel(ch, "mute", updateMatrix);
  else if (ctlHas(phase)) sendStripSwitch(phase, ctlOn(phase) ? 0 : 1, updateMatrix);
}
let matrixClick = 0, matrixDragged = -Infinity;
function pointMatrix(cell) {
  const column = cell ? cell.closest("td").cellIndex : -1;
  matrixPointed = cell?.dataset.send ?? null;
  sayMatrix();
  $$("#matrix-body thead th").forEach((th, i) => th.classList.toggle("is-at", i === column));
}
function typeMatrixLevel(cell) {
  const key = cell.dataset.send;
  typeLevel(cell, {
    now: () => (tmStatus().online === false ? null : matrixLevel(key)), min: MIN_DB, max: MAX_DB, key: `mx:${key}`,
    label: cell.getAttribute("aria-label"),
    apply: (db) => setMatrixLevel(cell, db),
  });
}
function wireMatrix() {
  const show = () => {
    const on = Boolean(meterOpts.mixerMatrix);
    $("#mix-rows").hidden = on;
    $("#mix-matrix").hidden = !on;
    for (const b of $$("#mix-face button")) {
      const active = (b.dataset.face === "matrix") === on;
      b.classList.toggle("is-active", active);
      setPressed(b, active);
    }
  };
  for (const b of $$("#mix-face button")) {
    b.addEventListener("click", () => {
      meterOpts.mixerMatrix = b.dataset.face === "matrix";
      saveMeterOpts();
      show();
      buildStrips();
    });
  }
  const unused = $("#matrix-unused");
  unused.checked = Boolean(meterOpts.matrixUnused);
  unused.addEventListener("change", () => {
    meterOpts.matrixUnused = unused.checked;
    saveMeterOpts();
    drawMatrix();
  });
  const body = $("#matrix-body");
  for (const kind of ["click", "dblclick"]) body.addEventListener(kind, clickMatrixLabel);
  const cellAt = (event) => event.target.closest("button[data-send]");
  body.addEventListener("click", (event) => {
    const cell = cellAt(event);
    if (!cell || !state.canWrite || performance.now() - matrixDragged < 50) return;
    clearTimeout(matrixClick);
    if (event.ctrlKey || event.metaKey) toggleMatrix(cell);
    // From the keyboard at once. A mouse click waits, as a second one may follow.
    else if (!event.detail) typeMatrixLevel(cell);
    else if (event.detail === 1) matrixClick = setTimeout(() => typeMatrixLevel(cell), meterOpts.doubleClick ? 260 : 0);
    else if (meterOpts.doubleClick && event.detail === 2) toggleMatrix(cell);
  });
  body.addEventListener("pointerdown", (event) => {
    const cell = cellAt(event);
    if (cell && event.button === 0 && state.canWrite) dragMatrix(cell, event);
  });
  body.addEventListener("pointerover", (event) => pointMatrix(cellAt(event)));
  body.addEventListener("pointerleave", () => pointMatrix(null));
  body.addEventListener("focusin", (event) => pointMatrix(cellAt(event)));
  show();
}
