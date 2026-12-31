/* Trim, as TotalMix's T button: one fader moves every open send of an input or
 * playback channel by the same number of dB. TotalMix does the moving, over its
 * Network Remote; the page sends how far the fader is from where the drag began.
 *
 * Which channels are on Trim is a choice of this browser, as in RME's Remote app. */

const trimPossible = () => Number(tmStatus().rms_feed?.port) > 0;
const trimOn = (ch) => Boolean(ch) && ch.type !== "output" && trimPossible()
  && (meterOpts.trimAll || (meterOpts.trimmed || []).includes(ch.key));

/* The open sends of every channel, looked up once per frame of sends. */
let trimCache = { sends: null, map: null };
function openSendsOf(key) {
  if (trimCache.sends !== state.sends) {
    const map = new Map();
    for (const send of state.sends || []) {
      if (!sendIsOpen(send)) continue;
      const own = `${send.bus}/${send.source}`;
      if (!map.has(own)) map.set(own, []);
      map.get(own).push(send);
    }
    trimCache = { sends: state.sends, map };
  }
  return trimCache.map.get(key) || [];
}
/* The fader stands at the highest send, as in TotalMix. */
const trimTop = (key) => openSendsOf(key).reduce((top, send) => Math.max(top, send.level), MIN_DB);

/* Whose outputs are marked in the row of outputs: the channel T was pressed on or
 * trimmed last, or the only one on Trim. */
let trimLast = null;
function trimShown() {
  const own = meterOpts.trimmed || [];
  const key = trimLast ?? (own.length === 1 && !meterOpts.trimAll ? own[0] : null);
  const ch = key && state.channelsByKey.get(key);
  return trimOn(ch) ? ch : null;
}
function paintTrimmedOutputs() {
  const ch = trimShown(), fed = new Set(ch ? openSendsOf(ch.key).map((send) => send.destination) : []);
  for (const [key, nodes] of stripNodes) {
    const out = state.channelsByKey.get(key);
    if (out?.type !== "output") continue;
    const mark = fed.has(out.index) ? "1" : "0";
    if (nodes.root.dataset.trimmed !== mark) nodes.root.dataset.trimmed = mark;
  }
  const bar = $("#trim-bar");
  if (bar.hidden !== !fed.size) bar.hidden = !fed.size;
  if (fed.size) setText(bar, `Trim: ${ch.name} moves ${fed.size} output${fed.size === 1 ? "" : "s"}`);
}

let trimDrag = { key: null, base: 0, was: new Map(), step: null, at: -Infinity };
function queueTrim(ch, db, now = performance.now()) {
  if (trimDrag.key !== ch.key || now - trimDrag.at > 1000) {
    const base = trimTop(ch.key);
    // Where each send stood, for the marks: the desk's own report may come before our answer.
    const was = new Map(openSendsOf(ch.key).map((send) => [send.destination, send.level]));
    trimDrag = { key: ch.key, was, base, step: newStep(`Trim ${ch.name}`), at: now };
  }
  trimDrag.at = now;
  if (trimLast !== ch.key) { trimLast = ch.key; paintTrimmedOutputs(); }
  const drag = trimDrag, { base, step } = drag;
  const took = (answer) => {
    const levels = answer?.sends || {};
    for (const send of openSendsOf(ch.key)) {
      if (levels[send.destination] === undefined) continue;
      send.level = levels[send.destination];
      // Into an output set to No Trim, so it stays.
      if (Math.abs(db - base) > 0.1 && Math.abs(send.level - drag.was.get(send.destination)) < 0.02) drag.was.delete(send.destination);
    }
    drag.at = performance.now();
  };
  return queueSend(ch.key, took, null, db, "/api/totalmix/trim", { channel: ch.key, by: db - base, drag: step.id }, "Trim", step);
}
/* A typed level is a step of its own. */
const endTrimDrag = () => { trimDrag.key = null; };

/* A triangle beside the fader for each level the channel is sent at, and a white
 * one for the output on screen. Sends at one height share a triangle. */
function trimMarks(ch, shown) {
  // On its way: from where the drag began. What is reported meanwhile is part of it.
  const by = shown === undefined || trimDrag.key !== ch.key ? null : shown - trimDrag.base;
  const levelOf = (send) => {
    const was = by === null ? undefined : trimDrag.was.get(send.destination);
    return was === undefined ? send.level : was + by;
  };
  const here = stripDestination(), places = new Map();
  for (const send of openSendsOf(ch.key)) {
    const at = Math.round(faderPos(clamp(levelOf(send), MIN_DB, MAX_DB)) / 6) * 6;
    if (!places.get(at)) places.set(at, send.destination === here);
  }
  return [...places].sort((a, b) => a[0] - b[0]);
}
const trimMarksMarkup = (marks) => marks.map(([at, here]) =>
  `<i${here ? ' data-here="1"' : ""} style="bottom:calc(7px + (100% - 14px) * ${(at / FADER_TOP).toFixed(4)})"></i>`).join("");

/* Everything about a strip that Trim changes. */
function paintTrim(ch, nodes) {
  if (!nodes.trim) return;
  const on = trimOn(ch), sends = on ? openSendsOf(ch.key).length : 0;
  if (nodes.trimOn !== on) {
    nodes.trimOn = on;
    nodes.trim.dataset.on = on ? "1" : "0";
    setPressed(nodes.trim, on);
    nodes.root.dataset.trim = on ? "1" : "0";
  }
  const idle = on && !sends;
  if (nodes.fader.disabled !== idle) nodes.fader.disabled = idle;
  const marks = on ? trimMarksMarkup(trimMarks(ch, state.pending.get(ch.key))) : "";
  if (nodes.trimDrawn !== marks) { nodes.trimDrawn = marks; nodes.trimMarks.innerHTML = marks; }
  const says = !on ? "Type a level" : idle ? "This channel feeds no output, so there is nothing to trim"
    : `Trim: the highest of ${sends} open send${sends === 1 ? "" : "s"}. Moving it moves them all`;
  if (nodes.readout.title !== says) nodes.readout.title = says;
}

function trimButtonMarkup(ch) {
  if (ch.type === "output" || !trimPossible()) return "";
  const on = trimOn(ch);
  return `<button data-trim="1" data-on="${on ? 1 : 0}" aria-pressed="${on}" aria-label="${esc(`${ch.name} trim`)}"`
    + ` title="${esc(`Trim ${ch.name}: the fader moves every open send together`)}">T</button>`;
}
function toggleTrim(ch) {
  const own = new Set(meterOpts.trimmed || []);
  if (meterOpts.trimAll) {
    // Out of "all", every other channel stays on.
    meterOpts.trimAll = false;
    for (const other of state.channels) if (other.type !== "output") own.add(other.key);
    own.delete(ch.key);
  } else if (!own.delete(ch.key)) own.add(ch.key);
  meterOpts.trimmed = [...own];
  trimLast = trimOn(ch) ? ch.key : null;
  saveTrim();
}
function saveTrim() {
  endTrimDrag();
  saveMeterOpts();
  showTrim();
  updateStripValues();
}
function showTrim() {
  const box = $("#mix-trim"), can = trimPossible();
  box.checked = can && meterOpts.trimAll;
  if (box.disabled === can) box.disabled = !can;
  $("#mix-trim-label").title = can
    ? "Every input and playback fader moves all open sends of its channel together, as Trim in TotalMix"
    : "Trim needs the Network Remote port in Setup";
}
function wireTrim() {
  $("#mix-trim").addEventListener("change", (event) => {
    meterOpts.trimAll = event.target.checked;
    meterOpts.trimmed = [];
    trimLast = null;
    saveTrim();
  });
}
