/* The routing matrix: every source down the side, every output across the top,
 * and the level of each send where they meet. It uses the mixer's own filters
 * and the same typed level as a strip. */
const matrixCells = new Map();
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
      + `<th scope="row" title="${esc(ch.name)} - ${esc(ch.type)}">${name(ch)}</th>${cells.join("")}</tr>`;
  });
  const heads = outputs.map((o) => `<th scope="col" title="${esc(o.name)}">${name(o)}</th>`);
  return `<table class="matrix"><thead><tr><th></th>${heads.join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
}
/* Opening a send can bring in a channel that was not listed. */
let matrixShown = "";
const shownKeys = ({ sources, outputs }) => [...sources, ...outputs].map((c) => c.key).join();
function refreshMatrix() {
  if (typingOpen()) return;
  if (shownKeys(matrixChannels()) === matrixShown) updateMatrix();
  else drawMatrix();
}
function drawMatrix() {
  const host = $("#matrix-body");
  const shown = matrixChannels();
  matrixShown = shownKeys(shown);
  host.innerHTML = matrixMarkup(shown);
  setText($("#matrix-count"), `${shown.sources.length} sources into ${shown.outputs.length} outputs`);
  matrixCells.clear();
  for (const cell of $$("#matrix-body button[data-send]")) matrixCells.set(cell.dataset.send, cell);
  updateMatrix();
}
function updateMatrix() {
  if (!matrixCells.size) return;
  const levels = new Map();
  for (const s of state.sends || []) levels.set(matrixKey(s.bus, s.source, s.destination), s.level);
  for (const [key, cell] of matrixCells) paintMatrixCell(cell, state.pending.get(`mx:${key}`) ?? levels.get(key));
}
function paintMatrixCell(cell, level) {
  const on = level !== undefined && level > MIN_DB;
  const text = on ? formatDB(level) : "";
  if (cell.textContent === text) return;
  cell.textContent = text;
  cell.dataset.on = on ? "1" : "0";
  cell.style.setProperty("--fill", on ? (faderPos(level) / FADER_TOP).toFixed(2) : "0");
}
function typeMatrixLevel(cell) {
  const key = cell.dataset.send;
  const [bus, source, destination] = key.split("/");
  const sendNow = () => (state.sends || []).find((s) => matrixKey(s.bus, s.source, s.destination) === key);
  typeLevel(cell, {
    now: () => (tmStatus().online === false ? null : state.pending.get(`mx:${key}`) ?? sendNow()?.level ?? MIN_DB), min: MIN_DB, max: MAX_DB, key: `mx:${key}`,
    label: cell.getAttribute("aria-label"),
    apply: (db) => {
      const send = sendNow();
      if (send) send.level = db;
      paintMatrixCell(cell, db);
      queueWrite(`mx:${key}`, `/api/totalmix/mix/${bus}/${source}/${destination}`, { value: db }, "Send");
    },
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
      applySubmixHighlight();
    });
  }
  const unused = $("#matrix-unused");
  unused.checked = Boolean(meterOpts.matrixUnused);
  unused.addEventListener("change", () => {
    meterOpts.matrixUnused = unused.checked;
    saveMeterOpts();
    drawMatrix();
  });
  $("#matrix-body").addEventListener("click", (event) => {
    const cell = event.target.closest("button[data-send]");
    if (cell) typeMatrixLevel(cell);
  });
  show();
}
