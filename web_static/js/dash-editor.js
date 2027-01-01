/* Editing a board: adding, dragging and resizing cards, and the list of boards. */

function buildBoardBar() {
  const host = $("#dash-boards");
  if (!host) return;
  const active = dashBoard().id;
  host.innerHTML = dashBoards().map((b) =>
    `<button class="chip" data-board="${esc(b.id)}"${b.id === active ? ' data-selected="1"' : ""}>` +
    `${esc(b.name)}</button>`).join("");
}
function buildDashPalette() {
  const host = $("#dash-palette");
  if (!host) return;
  host.innerHTML = Object.entries(DASH_ELEMENTS).map(([key, spec]) =>
    `<button class="chip" data-dash-add="${key}">${esc(spec.name)}</button>`).join("");
}
/* One place sets edit mode, because two did and they could disagree: adding
 * an element turned the mode on without moving the button, so the next click
 * on "Edit layout" turned it off while the label still said to turn it on. */
/* ---- dragging a card about ---------------------------------------------
 *
 * The old editor had four buttons per card - narrower, wider, earlier,
 * later - because the grid was a flow and a card had no position to set.
 * That is also where the empty bands came from: a flow row is as tall as
 * its tallest card, so a short card beside the surround scope left the
 * rest of its row blank and no amount of reordering closed it.
 *
 * Cards now carry x, y, w and h, and are dragged by the heading and
 * resized by the corner. While a drag is running the positions live in
 * inline styles only and the model is left alone, because buildDash keys
 * its rebuild on the layout JSON - writing to the model on every pointer
 * move would re-create every card, and the canvases with them, forty
 * times a second. The model is written once, on release.
 */
let dashDrag = null;
function dashCellWidth(host) {
  return (host.clientWidth - DASH_GAP * (DASH_COLS - 1)) / DASH_COLS;
}
function dashApplyPositions(items) {
  for (const card of $$(".dash-card", dashHost())) {
    const item = items[Number(card.dataset.i)];
    if (!item) continue;
    card.style.setProperty("--x", item.x + 1);
    card.style.setProperty("--y", item.y + 1);
    card.style.setProperty("--w", item.w);
    card.style.setProperty("--h", item.h);
  }
  // A card that changed size has a canvas whose cached parent width is now
  // wrong, and a canvas sized from a stale width paints at the old size.
  invalidateWidths();
}
function wireDashDrag(host) {
  host.addEventListener("pointerdown", (event) => {
    if (document.body.dataset.dashEdit !== "1") return;
    if (event.button !== 0) return;
    const card = event.target.closest(".dash-card");
    if (!card || event.target.closest("[data-dash-act]")) return;
    const resize = !!event.target.closest("[data-dash-resize]");
    if (!resize && !event.target.closest("[data-dash-grab]")) return;
    const items = dashLayout();
    const i = Number(card.dataset.i);
    if (!items[i]) return;
    event.preventDefault();
    dashDrag = {
      i, items, card,
      mode: resize ? "size" : "move",
      px: event.clientX, py: event.clientY,
      x0: items[i].x, y0: items[i].y, w0: items[i].w, h0: items[i].h,
      cell: dashCellWidth(host),
      moved: false,
    };
    card.setPointerCapture(event.pointerId);
    card.dataset.dragging = "1";
  });

  host.addEventListener("pointermove", (event) => {
    if (!dashDrag) return;
    const d = dashDrag;
    const dx = Math.round((event.clientX - d.px) / (d.cell + DASH_GAP));
    const dy = Math.round((event.clientY - d.py) / (DASH_ROW + DASH_GAP));
    const item = d.items[d.i];
    const want = d.mode === "move"
      ? { x: Math.max(0, Math.min(DASH_COLS - item.w, d.x0 + dx)), y: Math.max(0, d.y0 + dy) }
      : { w: Math.max(2, Math.min(DASH_COLS - item.x, d.w0 + dx)), h: Math.max(2, Math.min(40, d.h0 + dy)) };
    if (Object.entries(want).every(([k, v]) => item[k] === v)) return;
    Object.assign(item, want);
    d.moved = true;
    dashPack(d.items);
    dashApplyPositions(d.items);
  });

  const release = () => {
    if (!dashDrag) return;
    const { card, items, moved } = dashDrag;
    delete card.dataset.dragging;
    dashDrag = null;
    if (!moved) return;
    dashBoard().items = items.map((it) => ({ t: it.t, x: it.x, y: it.y, w: it.w, h: it.h, o: it.o }));
    saveDash();
    buildDash();
    invalidateWidths();
  };
  host.addEventListener("pointerup", release);
  host.addEventListener("pointercancel", release);
}
/* Customise stands in the monitor bar. While the page is edited, or without that bar, it is
 * in the tools at the top, so everything for editing is in one place. */
function placeOverEdit() {
  const on = document.body.dataset.dashEdit === "1", bar = $(".monitor-bar"), tools = $("#over-tools");
  const alone = on || bar.classList.contains("is-off");
  (alone ? tools : bar).append($("#over-edit"));
  tools.hidden = !alone;
  tools.style.top = `${$(".topbar").offsetHeight}px`;
  tools.dataset.editing = on ? "1" : "";
}
function setDashEdit(on) {
  if (on) document.body.dataset.dashEdit = "1";
  else delete document.body.dataset.dashEdit;
  for (const [id, label] of [["#dash-edit", "Edit layout"], ["#over-edit", "Customise"]]) {
    const button = $(id);
    button.dataset.selected = on ? "1" : "";
    setPressed(button, on);
    button.textContent = on ? "Done editing" : label;
  }
  placeOverEdit();
  invalidateWidths();
}
function wireCardTools(grid) {
  // The card tool bar. One delegated listener, because the cards are rebuilt
  // on every change and a per-button listener would not survive it.
  grid.addEventListener("click", (event) => {
    const button = event.target.closest("[data-dash-act]");
    if (!button) return;
    const card = button.closest(".dash-card");
    const i = Number(card.dataset.i);
    const board = dashBoard();
    const item = board.items[i];
    if (!item) return;
    const act = button.dataset.dashAct;
    if (act === "remove") board.items.splice(i, 1);
    else if (act === "opts") { openCardOptions(i); return; }
    saveDash();
    buildDash();
    // A card that just changed width or height has a parent of a new size,
    // and a canvas sized from the old one paints at the wrong scale.
    invalidateWidths();
  });
}
function wireDash() {
  wireDashPresent();
  wireFeedFields();
  wireCardOptions();
  for (const grid of [$("#dash-grid"), $("#over-cards")]) {
    wireDashDrag(grid);
    wireCardTools(grid);
  }
  for (const id of ["#dash-edit", "#over-edit"]) {
    $(id).addEventListener("click", () => setDashEdit(document.body.dataset.dashEdit !== "1"));
  }

  // ---- add an element
  const palette = $("#dash-palette-sheet");
  for (const id of ["#dash-add", "#over-add"]) {
    $(id).addEventListener("click", () => {
      buildDashPalette();
      if (!palette.open) palette.showModal();
    });
  }
  palette?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-dash-add]");
    if (!button) return;
    const added = dashItem(button.dataset.dashAdd);
    // With one scope on the board, its speakers are the ones meant.
    const scopes = dashScopes();
    if (scopes.length === 1 && DASH_ELEMENTS[added.t].opts.includes("link")) added.o.link = scopeId(scopes[0]);
    dashBoard().items.push(added);
    saveDash();
    buildDash();
    palette.close();
    // A new card appears in edit mode, so its options are one click away.
    setDashEdit(true);
    openCardOptions(dashBoard().items.length - 1);
  });

  // ---- the dashboards themselves
  $("#dash-boards")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-board]");
    if (!button) return;
    state.dashId = button.dataset.board;
    saveDash();
    buildBoardBar();
    buildDash();
    invalidateWidths();
  });
  $("#dash-rename")?.addEventListener("click", async () => {
    const board = dashBoard();
    const name = await askName("Rename this dashboard", board.name, "Rename");
    if (!name) return;
    board.name = name;
    saveDash();
    buildBoardBar();
    // The name is in the signature, so force the rebuild the name needs.
    $("#dash-grid").dataset.signature = "";
    buildDash();
  });
  $("#dash-duplicate")?.addEventListener("click", () => {
    const board = dashBoard();
    const copy = newBoard(`${board.name} copy`, []);
    copy.items = JSON.parse(JSON.stringify(board.items));
    dashBoards().push(copy);
    state.dashId = copy.id;
    saveDash();
    buildBoardBar();
    buildDash();
  });
  $("#dash-delete")?.addEventListener("click", async () => {
    const list = dashBoards();
    if (list.length < 2) { notify("The last dashboard cannot be deleted", "warn"); return; }
    const board = dashBoard();
    if (!await askYes(`Delete "${board.name}"?`, "Delete", { danger: true })) return;
    state.dashBoards = dashBoards().filter((b) => b.id !== board.id);
    state.dashId = state.dashBoards[0].id;
    saveDash();
    buildBoardBar();
    buildDash();
  });

  for (const [id, embed] of [["dash-copy-link", false], ["dash-copy-embed", true]]) {
    $(`#${id}`)?.addEventListener("click", async () => {
      const link = dashLink(embed);
      try { await navigator.clipboard.writeText(link); notify("Link copied", "good"); }
      catch { notify(link, "info"); }
    });
  }
}
