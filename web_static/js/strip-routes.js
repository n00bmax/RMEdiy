/* The routing menu on an input or playback strip, as in TotalMix: every output,
 * a tick where this channel already feeds it, and the one on screen in bold.
 * Choosing a name shows that submix; the figure beside it is the send, and can
 * be typed without leaving the submix in view. */
function stripDestination() {
  return state.submix ?? state.mainDestination;
}
function routeMenuMarkup(ch) {
  const now = stripDestination();
  const levels = new Map((state.sends || []).map((s) => [matrixKey(s.bus, s.source, s.destination), s.level]));
  const rows = orderStrips("output", stripLeaders(state.channels.filter((c) => c.type === "output"))).map((out) => {
    const key = `${ch.key}/${out.index}`;
    const level = levels.get(key);
    const open = level !== undefined && level > MIN_DB;
    return `<li data-open="${open ? "1" : "0"}"><button data-route="${out.index}"${out.index === now ? ' aria-current="true"' : ""}>`
      + `<i aria-hidden="true">${open ? "✓" : ""}</i>${esc(out.name)}</button>`
      + `<button class="route-level" data-send="${key}" title="Type a level" aria-label="${esc(ch.name)} into ${esc(out.name)}">${open ? formatDB(level) : ""}</button></li>`;
  });
  return `<b>${esc(ch.name)} feeds</b><ul class="route-list">${rows.join("")}</ul>`;
}
function wireRouteMenu(rows) {
  const menu = $("#route-menu");
  rows.addEventListener("click", (event) => {
    const button = event.target.closest("button.strip-send");
    if (!button) return;
    event.stopImmediatePropagation();
    const ch = state.channelsByKey.get(button.closest(".strip").dataset.key);
    if (!ch) return;
    menu.innerHTML = routeMenuMarkup(ch);
    openMenuAt(menu, button);
    $('[aria-current="true"]', menu)?.scrollIntoView({ block: "center" });
  });
  menu.addEventListener("click", (event) => {
    const level = event.target.closest("button[data-send]");
    if (level) { typeMatrixLevel(level); return; }
    const pick = event.target.closest("button[data-route]");
    if (!pick) return;
    menu.hidePopover();
    const index = Number(pick.dataset.route);
    if (index !== state.submix) selectSubmix(index);
  });
}
