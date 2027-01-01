/* What TotalMix's own window does on a double click, with Ctrl or Shift held, and on
 * the mouse wheel (manual, 25.3 and 25.9), for the mixer's channels. */

/* Double click or Ctrl+click on a fader: 0 dB, and from 0 dB off. On Trim it only goes
 * to 0: off would close every send of the channel, and their differences with it. */
function resetFader(root) { atStrip(root, () => resetFaderHere(root)); }
function resetFaderHere(root) {
  const fader = $(".fader", root), ch = state.channelsByKey.get(root.dataset.key);
  if (!ch || fader.disabled) return;
  const now = faderDb(Number(fader.value)), atZero = Number(fader.value) === faderPos(0);
  if (atZero && trimOn(ch)) return;
  const to = atZero ? MIN_DB : 0;
  if (!riseAllowed(`reset:${ch.key}>${submixSendFor(ch)?.destination ?? ""}`, now, to)) return;
  setFader(fader, to);
  moveFader(root, to);
}

/* The temporary fader group: Shift+click on faders, and moving one moves them all by
 * the same number of dB. Kept in the page only. */
const fadeGang = new Set();
let gangDrag = { key: null, at: -Infinity };
const levelOnScreen = (ch) => {
  const send = submixSendFor(ch);
  return send ? send.level : ch.level;
};
function toggleGang(key) {
  if (!fadeGang.delete(key)) fadeGang.add(key);
  gangDrag.key = null;
  paintGang();
}
function clearGang() {
  fadeGang.clear();
  gangDrag.key = null;
  paintGang();
}
function paintGang() {
  for (const [key, nodes] of stripNodes) {
    const mark = fadeGang.has(key) ? "1" : "0";
    if ((nodes.root.dataset.gang || "0") !== mark) nodes.root.dataset.gang = mark;
  }
  const clear = $("#gang-clear");
  if (clear.hidden !== !fadeGang.size) clear.hidden = !fadeGang.size;
  setText(clear, `${fadeGang.size} fader${fadeGang.size === 1 ? "" : "s"} grouped · Clear`);
}
/* The others of the group, without those that move anyway or mean something else: a
 * channel on Trim, and one that TotalMix moves through a fader group of its own. */
function gangWith(ch) {
  if (!fadeGang.has(ch.key) || trimOn(ch)) return [];
  const moved = new Set(faderGroupsOf(ch).filter(faderGroupArmed));
  return [...fadeGang].map((key) => state.channelsByKey.get(key)).filter((other) => {
    if (!other || other.key === ch.key || trimOn(other)) return false;
    const own = faderGroupsOf(other).filter(faderGroupArmed);
    if (own.some((n) => moved.has(n))) return false;
    own.forEach((n) => moved.add(n));
    return true;
  });
}
function moveFader(root, db, now = performance.now()) { atStrip(root, () => moveFaderHere(root, db, now)); }
function moveFaderHere(root, db, now) {
  const ch = state.channelsByKey.get(root.dataset.key);
  if (!ch) return;
  const same = gangDrag.key === ch.key && now - gangDrag.at < 1000;
  if (!same) {
    const others = gangWith(ch);
    gangDrag = { key: ch.key, at: now, from: levelOnScreen(ch), step: others.length ? newStep(`Move ${others.length + 1} faders`) : undefined,
      others: others.map((other) => ({ key: other.key, from: levelOnScreen(other) })).filter((other) => other.from > MIN_DB) };
  }
  gangDrag.at = now;
  // A card writes its numbers ten times a second, which trails the hand. Its channels are
  // written here instead, as setStripLevel does for the mixer's own.
  const card = root.closest(".quick-mix"), write = (key, level, move) => {
    const strip = card && $(`.strip[data-key="${key}"]`, card);
    if (!strip) return;
    setText($(".strip-readout", strip), formatDB(level));
    if (move) setFader($(".fader", strip), level);
  };
  write(ch.key, db);
  setStripLevel(ch, db, gangDrag.step);
  // A fader that was off has no distance to keep.
  if (gangDrag.from <= MIN_DB) return;
  for (const { key, from } of gangDrag.others) {
    const other = state.channelsByKey.get(key);
    const to = db <= MIN_DB ? MIN_DB : clamp(from + db - gangDrag.from, MIN_DB, MAX_DB);
    if (!other) continue;
    const nodes = stripNodes.get(key);
    if (nodes) setFader(nodes.fader, to);
    write(key, to, true);
    setStripLevel(other, to, gangDrag.step);
  }
}

/* The wheel moves the fader, pan or knob under the pointer. A wheel that was already turning
 * when the pointer got there goes on scrolling, or passing over a fader would move it. */
let wheelRun = { over: null, at: -Infinity, sum: 0 };
function wheelOver(event, now = performance.now()) {
  const input = meterOpts.mouseWheel && !event.ctrlKey && !event.metaKey
    ? event.target.closest?.(":is(#mix-rows, .quick-mix) :is(.fader, .strip-pan input, .strip-fxsend input, .chan-panel .knob input)") || null : null;
  if (now - wheelRun.at > 300) wheelRun = { over: input, at: now, sum: 0 };
  wheelRun.at = now;
  if (!input || input !== wheelRun.over || input.disabled || !state.canWrite) return;
  // With Shift the browser reports the wheel as sideways.
  const turn = event.shiftKey ? event.deltaY || event.deltaX : event.deltaY;
  if (!turn || (!event.shiftKey && Math.abs(event.deltaX) > Math.abs(turn))) return;
  event.preventDefault();
  wheelRun.sum += event.deltaMode ? turn * 40 : turn;
  if (Math.abs(wheelRun.sum) < 40) return;
  const up = wheelRun.sum < 0 ? 1 : -1;
  wheelRun.sum = 0;
  if (input.classList.contains("fader")) {
    const db = clamp(Math.round((faderDb(Number(input.value)) + up * (event.shiftKey ? 0.1 : 0.5)) * 10) / 10, MIN_DB, MAX_DB);
    setFader(input, db);
    moveFader(input.closest(".strip"), db);
  } else if (input.closest(".strip-fxsend")) {
    setControl(input, faderPos(clamp(faderDb(Number(input.value)) + up * (event.shiftKey ? 0.1 : 0.5), MIN_DB, MAX_DB)));
  } else if (input.closest(".knob")) turnKnob(input, up, event.shiftKey);
  else setControl(input, clamp(Number(input.value) + up * (event.shiftKey ? 0.02 : 0.1), -1, 1));
}
/* Half a dB for a level, a fiftieth of the way for anything else, and never less than
 * the knob's own step. */
function turnKnob(input, up, fine) {
  const [min, max, now] = [input.min, input.max, input.value].map(Number), step = Number(input.step) || 1;
  const to = input.closest(".knob").dataset.unit === "dB" ? now + up * (fine ? 0.1 : 0.5)
    : knobAt(knobFrac(now, min, max) + up * (fine ? 0.004 : 0.02), min, max);
  const steps = Math.round((to - now) / step) || up;
  setControl(input, clamp(Number((now + steps * step).toFixed(4)), min, max));
}

/* Ctrl+click on the width button: every channel to the right takes the same width. */
function widthToTheRight(strip) {
  const ch = state.channelsByKey.get(strip.dataset.key);
  const narrow = !stripIsNarrow(ch), row = [...strip.parentElement.querySelectorAll(".strip")];
  for (const next of row.slice(row.indexOf(strip))) {
    const other = state.channelsByKey.get(next.dataset.key);
    if (other && stripIsNarrow(other) !== narrow) setStripNarrow(other, narrow);
  }
  saveMeterOpts();
  applyRowWidths();
}
function wireGestures() {
  $("#gang-clear").addEventListener("click", clearGang);
  window.addEventListener("wheel", wheelOver, { passive: false });
  for (const [id, option] of [["#mouse-wheel", "mouseWheel"], ["#double-click", "doubleClick"]]) {
    $(id).checked = meterOpts[option];
    $(id).addEventListener("change", (event) => { meterOpts[option] = event.target.checked; saveMeterOpts(); });
  }
}
