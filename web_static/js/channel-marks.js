/* Favourites and the user's own channel colours, and the strip menu that sets
 * them. Both are display choices kept in this browser: TotalMix's own colour
 * is what a strip has until another is chosen here. */
const isFavourite = (ch) => (meterOpts.favourites || []).includes(ch.key);
const ownColour = (ch) => meterOpts.channelColours?.[ch.key] || "";
function setFavourite(ch, on) {
  const others = (meterOpts.favourites || []).filter((key) => key !== ch.key);
  meterOpts.favourites = on ? [...others, ch.key] : others;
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
    <button class="chip" data-act="favourite" aria-pressed="${isFavourite(ch)}">${isFavourite(ch) ? "★ Favourite" : "☆ Add to favourites"}</button>
    <div class="strip-swatches" role="group" aria-label="Channel colour">${STRIP_COLOURS.filter(Boolean).map(swatch).join("")}
      <input type="color" value="${mine || "#4a94ff"}" aria-label="Another colour" title="Another colour"></div>
    <button class="chip" data-act="desk-colour"${mine ? "" : " disabled"}>Use TotalMix's colour</button>
    <button class="chip" data-act="rename"${state.canWrite ? "" : " disabled"}>Rename</button>`;
}
function wireStripMenu(rows) {
  const menu = $("#strip-menu");
  let ch = null;
  const draw = () => { menu.innerHTML = stripMenuMarkup(ch); };
  function open(strip, x, y) {
    ch = state.channelsByKey.get(strip.dataset.key);
    if (!ch) return;
    draw();
    menu.showPopover();
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
  }
  rows.addEventListener("click", (event) => {
    const button = event.target.closest(".strip-more");
    if (!button) return;
    // The rows also listen for a click on an output, to choose its submix.
    event.stopImmediatePropagation();
    const box = button.getBoundingClientRect();
    open(button.closest(".strip"), box.left, box.bottom + 4);
  });
  rows.addEventListener("contextmenu", (event) => {
    const head = event.target.closest(".strip-head");
    if (!head) return;
    event.preventDefault();
    open(head.closest(".strip"), event.clientX, event.clientY);
  });
  menu.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || !ch) return;
    if (button.dataset.colour) setOwnColour(ch, button.dataset.colour);
    else if (button.dataset.act === "favourite") setFavourite(ch, !isFavourite(ch));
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
