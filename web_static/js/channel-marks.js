/* Favourites, pinned strips and the user's own channel colours, and the strip
 * menu that sets them. All are display choices kept in this browser: TotalMix's own colour
 * is what a strip has until another is chosen here. */
const isFavourite = (ch) => (meterOpts.favourites || []).includes(ch.key);
const isPinned = (ch) => (meterOpts.pinned || []).includes(ch.key);
const ownColour = (ch) => meterOpts.channelColours?.[ch.key] || "";
function setFavourite(ch, on) {
  const others = (meterOpts.favourites || []).filter((key) => key !== ch.key);
  meterOpts.favourites = on ? [...others, ch.key] : others;
  marksChanged();
}
function setPinned(ch, on) {
  const others = (meterOpts.pinned || []).filter((key) => key !== ch.key);
  meterOpts.pinned = on ? [...others, ch.key] : others;
  marksChanged();
}
function setOwnColour(ch, colour) {
  const all = { ...meterOpts.channelColours };
  if (colour) all[ch.key] = colour;
  else delete all[ch.key];
  meterOpts.channelColours = all;
  marksChanged();
}
function marksChanged() {
  saveMeterOpts();
  buildStrips();
  applySubmixHighlight();
}
function stripMenuMarkup(ch) {
  const mine = ownColour(ch);
  const swatch = (c) => `<button data-colour="${c}" style="--sw:${c}" aria-label="Colour ${c}" aria-pressed="${c === mine}"></button>`;
  return `<b>${esc(ch.name)}</b>
    ${mixMenuMarkup(ch)}
    ${fxMenuMarkup(ch)}
    <button class="chip" data-act="favourite" aria-pressed="${isFavourite(ch)}">${isFavourite(ch) ? "★ Favourite" : "☆ Add to favourites"}</button>
    <button class="chip" data-act="pin" aria-pressed="${isPinned(ch)}" title="Stays at the start of its row while the others scroll">${isPinned(ch) ? "Unpin" : "Pin to the start of the row"}</button>
    <button class="chip" data-act="all-settings">All settings</button>
    <button class="chip" data-act="path" title="Follow the sound step by step">Why is there no sound?</button>
    <div class="strip-swatches" role="group" aria-label="Channel colour">${STRIP_COLOURS.filter(Boolean).map(swatch).join("")}
      <input type="color" value="${mine || "#4a94ff"}" aria-label="Another colour" title="Another colour"></div>
    <button class="chip" data-act="desk-colour"${mine ? "" : " disabled"}>Use TotalMix's colour</button>
    ${groupMenuMarkup(ch)}
    <button class="chip" data-act="rename"${state.canWrite ? "" : " disabled"}>Rename</button>`;
}
function wireStripMenu(rows) {
  const menu = $("#strip-menu");
  let ch = null;
  const draw = () => { menu.innerHTML = stripMenuMarkup(ch); };
  function open(strip, at) {
    ch = state.channelsByKey.get(strip.dataset.key);
    if (!ch) return;
    draw();
    openMenuAt(menu, at);
  }
  rows.addEventListener("click", (event) => {
    const button = event.target.closest(".strip-more");
    if (!button) return;
    // The rows also listen for a click on an output, to choose its submix.
    event.stopImmediatePropagation();
    open(button.closest(".strip"), button);
  });
  const byRight = (event) => {
    // Anywhere on a channel, as in TotalMix. A field keeps the browser's own menu.
    const strip = event.target.closest(".strip, .matrix th[data-key]");
    if (!strip || event.target.closest('input[type="text"]')) return;
    event.preventDefault();
    open(strip, { x: event.clientX, y: event.clientY });
  };
  rows.addEventListener("contextmenu", byRight);
  $("#matrix-body").addEventListener("contextmenu", byRight);
  menu.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || !ch) return;
    if (button.dataset.inGroup !== undefined) { toggleGroupMember(ch, button.dataset.inGroup).then(draw); return; }
    if (button.dataset.mix) { menu.hidePopover(); mixMenuAction(ch, button.dataset.mix); return; }
    if (button.dataset.fx) { menu.hidePopover(); fxMenuAction(ch, button.dataset.fx); return; }
    if (button.dataset.colour) setOwnColour(ch, button.dataset.colour);
    else if (button.dataset.act === "favourite") setFavourite(ch, !isFavourite(ch));
    else if (button.dataset.act === "pin") setPinned(ch, !isPinned(ch));
    else if (button.dataset.act === "all-settings") { menu.hidePopover(); openChannelSheet(ch); return; }
    else if (button.dataset.act === "path") { menu.hidePopover(); openPath(ch); return; }
    else if (button.dataset.act === "desk-colour") setOwnColour(ch, "");
    else {
      menu.hidePopover();
      const name = $(`.strip[data-key="${CSS.escape(ch.key)}"] .strip-name`);
      if (name) startRename(name, ch);
      return;
    }
    draw();
  });
  menu.addEventListener("change", (event) => {
    if (event.target.type === "color" && ch) { setOwnColour(ch, event.target.value); draw(); }
  });
}
