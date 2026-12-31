/* Several channels at once: Ctrl+click on the names, or Shift+click for all between two.
 * The menu of one of them then acts on all. Kept in the page only. */
const picked = new Set();
let pickedLast = "";
const pickedChannels = () => [...picked].map((key) => state.channelsByKey.get(key)).filter(Boolean);
/* The channels a menu is for: all that are selected, when it was opened on one of them. */
const channelsMeant = (ch) => (picked.has(ch.key) && picked.size > 1 ? pickedChannels() : [ch]);
function togglePicked(key) {
  if (!picked.delete(key)) picked.add(key);
  pickedLast = key;
  paintPicked();
}
/* From the one selected last to this one, along their row as it is shown. */
function pickTo(key) {
  const strips = $$("#mix-rows .strip"), at = (k) => strips.findIndex((s) => s.dataset.key === k);
  const from = at(pickedLast), to = at(key);
  if (from < 0 || strips[from].dataset.bus !== strips[to].dataset.bus) { togglePicked(key); return; }
  for (const strip of strips.slice(Math.min(from, to), Math.max(from, to) + 1)) picked.add(strip.dataset.key);
  pickedLast = key;
  paintPicked();
}
function clearPicked() {
  picked.clear();
  pickedLast = "";
  paintPicked();
}
function paintPicked() {
  for (const [key, nodes] of stripNodes) {
    const mark = picked.has(key) ? "1" : "0";
    if ((nodes.root.dataset.picked || "0") !== mark) nodes.root.dataset.picked = mark;
  }
  setHidden($("#picked-bar"), !picked.size);
  setText($("#picked-count"), `${picked.size} channel${picked.size === 1 ? "" : "s"} selected`);
}
function pickedMenuMarkup(list) {
  const lock = state.canWrite ? "" : " disabled";
  const every = (is) => list.every(is);
  const act = (id, on, yes, no, off = "") => `<button class="chip" data-act="${id}" aria-pressed="${on}"${off}>${on ? yes : no}</button>`;
  const names = list.map((ch) => ch.name).join(", ");
  return `<b title="${esc(names)}">${list.length} channels</b>
    ${act("favourite", every(isFavourite), "★ Favourites", "☆ Add to favourites")}
    ${act("pin", every(isPinned), "Unpin", "Pin to the start of the row")}
    ${act("dock", every(isDocked), "Take out of the control room", "Put in the control room")}
    ${act("narrow", every(stripIsNarrow), "Make wide", "Make narrow")}
    ${act("mute", every((ch) => ch.mute), "Unmute", "Mute", lock)}
    ${colourMenuMarkup(every((ch) => ownColour(ch) === ownColour(list[0])) ? ownColour(list[0]) : "", list.some(ownColour))}
    ${groupMenuMarkup(list)}
    <button class="chip" data-act="clear">Clear the selection</button>`;
}
/* One press in that menu. Mutes are one step of undo. */
function pickedMenuAction(act, list) {
  if (act === "favourite") setFavourite(list, !list.every(isFavourite));
  else if (act === "pin") setPinned(list, !list.every(isPinned));
  else if (act === "dock") setDocked(list, !list.every(isDocked));
  else if (act === "desk-colour") setOwnColour(list, "");
  else if (act === "clear") clearPicked();
  else if (act === "narrow") {
    const narrow = !list.every(stripIsNarrow);
    for (const ch of list) if (stripIsNarrow(ch) !== narrow) setStripNarrow(ch, narrow);
    saveMeterOpts();
    applyRowWidths();
  } else if (act === "mute") {
    const mute = !list.every((ch) => ch.mute), step = newStep(`${mute ? "Mute" : "Unmute"} ${list.length} channels`);
    for (const ch of list) if (Boolean(ch.mute) !== mute) switchChannel(ch, "mute", () => {}, step);
    updateStripValues();
  }
}
function wirePicked(rows) {
  const head = (event) => (event.ctrlKey || event.metaKey || event.shiftKey) && !event.target.closest("input, button")
    && event.target.closest(".strip-head")?.closest(".strip");
  rows.addEventListener("mousedown", (event) => { if (head(event)) event.preventDefault(); }); // no text is marked
  rows.addEventListener("dblclick", (event) => { if (head(event)) event.stopImmediatePropagation(); });
  rows.addEventListener("click", (event) => {
    // Once something is selected a finger, which has no Ctrl, goes on with a tap.
    const tap = event.pointerType === "touch" && picked.size && !event.target.closest("input, button")
      && event.target.closest(".strip-head")?.closest(".strip");
    const strip = head(event) || tap;
    if (!strip) return;
    event.stopImmediatePropagation(); // a click on an output would choose its submix
    if (event.shiftKey) pickTo(strip.dataset.key);
    else togglePicked(strip.dataset.key);
  });
  $("#picked-clear").addEventListener("click", clearPicked);
  $("#picked-menu").addEventListener("click", (event) => {
    const first = pickedChannels()[0];
    if (first) openStripMenu(first.key, event.currentTarget);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && picked.size && !movingStrip && !$("dialog[open]") && !$("[popover]:popover-open")) clearPicked();
  });
}
