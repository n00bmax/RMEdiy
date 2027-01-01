/* Favourites, pinned strips and the user's own channel colours, and the strip
 * menu that sets them. All are display choices kept in this browser: TotalMix's own colour
 * is what a strip has until another is chosen here. */
const isFavourite = (ch) => (meterOpts.favourites || []).includes(ch.key);
const isPinned = (ch) => (meterOpts.pinned || []).includes(ch.key);
const ownColour = (ch) => meterOpts.channelColours?.[ch.key] || "";
/* Each takes one channel or a list. */
function markChannels(option, channels, on) {
  const keys = [channels].flat().map((ch) => ch.key);
  const others = (meterOpts[option] || []).filter((key) => !keys.includes(key));
  meterOpts[option] = on ? [...others, ...keys] : others;
  marksChanged();
}
const setFavourite = (channels, on) => markChannels("favourites", channels, on);
const setPinned = (channels, on) => markChannels("pinned", channels, on);
function setOwnColour(channels, colour) {
  const all = { ...meterOpts.channelColours };
  for (const ch of [channels].flat()) {
    if (colour) all[ch.key] = colour;
    else delete all[ch.key];
  }
  meterOpts.channelColours = all;
  marksChanged();
}
function marksChanged() {
  saveMeterOpts();
  buildStrips();
}
function colourMenuMarkup(mine, any) {
  return `${swatchesMarkup(mine, "Channel colour")}
    <button class="chip" data-act="desk-colour"${any ? "" : " disabled"}>Use TotalMix's colour</button>`;
}
/* The colours to choose from, for a channel and for a speaker set. */
function swatchesMarkup(mine, label) {
  const swatch = (c) => `<button data-colour="${c}" style="--sw:${c}" aria-label="Colour ${c}" aria-pressed="${c === mine}"></button>`;
  return `<div class="strip-swatches" role="group" aria-label="${label}">${STRIP_COLOURS.filter(Boolean).map(swatch).join("")}
      <input type="color" value="${mine || "#4a94ff"}" aria-label="Another colour" title="Another colour"></div>`;
}
function stripMenuMarkup(ch) {
  return `<b>${esc(ch.name)}</b>
    ${mixMenuMarkup(ch)}
    ${fxMenuMarkup(ch)}
    <button class="chip" data-act="favourite" aria-pressed="${isFavourite(ch)}">${isFavourite(ch) ? "★ Favourite" : "☆ Add to favourites"}</button>
    <button class="chip" data-act="pin" aria-pressed="${isPinned(ch)}" title="Stays at the start of its row while the others scroll">${isPinned(ch) ? "Unpin" : "Pin to the start of the row"}</button>
    <button class="chip" data-act="dock" aria-pressed="${isDocked(ch)}" title="The block at the right of the outputs, which stays in view">${isDocked(ch) ? "Take out of the control room" : "Put in the control room"}</button>
    <button class="chip" data-act="all-settings">All settings</button>
    <button class="chip" data-act="path" title="Follow the sound step by step">Why is there no sound?</button>
    ${colourMenuMarkup(ownColour(ch), ownColour(ch))}
    ${groupMenuMarkup([ch])}
    <button class="chip" data-act="select" aria-pressed="${picked.has(ch.key)}" title="Ctrl+click on the names selects more, Shift+click all between two. The menu then acts on all of them.">Select several…</button>
    <button class="chip" data-act="rename"${state.canWrite ? "" : " disabled"}>Rename</button>`;
}
let openStripMenu = () => {};
/* What opens the menu, for every place that shows channels. */
function wireStripMore(rows) {
  rows.addEventListener("click", (event) => {
    const button = event.target.closest(".strip-more");
    if (!button) return;
    // The rows also listen for a click on an output, to choose its submix.
    event.stopImmediatePropagation();
    openStripMenu(button.closest(".strip").dataset.key, button);
  });
  rows.addEventListener("contextmenu", stripMenuByRight);
}
function stripMenuByRight(event) {
  // Anywhere on a channel, as in TotalMix. A field keeps the browser's own menu.
  const strip = event.target.closest(".strip, .matrix th[data-key]");
  if (!strip || event.target.closest('input[type="text"]')) return;
  event.preventDefault();
  openStripMenu(strip.dataset.key, { x: event.clientX, y: event.clientY });
}
function wireStripMenu(rows) {
  const menu = $("#strip-menu");
  let ch = null;
  const draw = () => {
    const list = channelsMeant(ch);
    menu.innerHTML = list.length > 1 ? pickedMenuMarkup(list) : stripMenuMarkup(ch);
  };
  openStripMenu = open;
  function open(key, at) {
    ch = state.channelsByKey.get(key);
    if (!ch) return;
    draw();
    openMenuAt(menu, at);
  }
  $("#matrix-body").addEventListener("contextmenu", stripMenuByRight);
  menu.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || !ch) return;
    const list = channelsMeant(ch);
    if (button.dataset.inGroup !== undefined) { toggleGroupMembers(list, button.dataset.inGroup).then(draw); return; }
    if (button.dataset.colour) { setOwnColour(list, button.dataset.colour); draw(); return; }
    if (button.dataset.act === "select" || button.dataset.act === "clear") menu.hidePopover();
    if (button.dataset.act === "select") { togglePicked(ch.key); return; }
    if (list.length > 1) { pickedMenuAction(button.dataset.act, list); draw(); return; }
    if (button.dataset.mix) { menu.hidePopover(); mixMenuAction(ch, button.dataset.mix); return; }
    if (button.dataset.fx) { menu.hidePopover(); fxMenuAction(ch, button.dataset.fx); return; }
    if (button.dataset.act === "favourite") setFavourite(ch, !isFavourite(ch));
    else if (button.dataset.act === "pin") setPinned(ch, !isPinned(ch));
    else if (button.dataset.act === "dock") setDocked(ch, !isDocked(ch));
    else if (button.dataset.act === "all-settings") { menu.hidePopover(); openChannelSheet(ch); return; }
    else if (button.dataset.act === "path") { menu.hidePopover(); openPath(ch); return; }
    else if (button.dataset.act === "desk-colour") setOwnColour(ch, "");
    else {
      menu.hidePopover();
      const names = $$(`.strip[data-key="${CSS.escape(ch.key)}"] .strip-name`), name = names.find((el) => el.getClientRects?.().length) || names[0];
      if (name) startRename(name, ch);
      return;
    }
    draw();
  });
  menu.addEventListener("change", (event) => {
    if (event.target.type === "color" && ch) { setOwnColour(channelsMeant(ch), event.target.value); draw(); }
  });
}
