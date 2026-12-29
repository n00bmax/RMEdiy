/* The blocks of the mixer's right-hand column, in the user's order. A block is
 * dragged by its heading, or moved with Alt and an arrow key. */
const railIDs = (host = $("#mix-rail-blocks")) => $$("[data-railfold]", host).map((b) => b.dataset.railfold);
function orderRailBlocks(host) {
  const at = new Map($$(".rail-block", host).map((el) => [el.querySelector("[data-railfold]")?.dataset.railfold, el]));
  const own = [...at.keys()];
  const want = inSavedOrder(meterOpts.railOrder || [], own);
  if (want.join() !== own.join()) host.append(...want.map((id) => at.get(id)));
  const reset = $("#rail-reset");
  if (reset) reset.hidden = !meterOpts.railOrder?.length;
}
function saveRailOrder(ids) {
  // A block that is not on screen now, such as FX on a smaller interface, keeps its place.
  const shown = new Set(ids);
  const next = [...ids];
  (meterOpts.railOrder || []).forEach((id, i, all) => {
    if (shown.has(id)) return;
    const before = all.slice(0, i).reverse().find((x) => next.includes(x));
    next.splice(before ? next.indexOf(before) + 1 : 0, 0, id);
  });
  meterOpts.railOrder = ids.length ? next : [];
  saveMeterOpts();
  renderMixRail();
}
function moveRailBlock(id, target, after) {
  const ids = railIDs().filter((x) => x !== id);
  const at = ids.indexOf(target);
  if (id === target || at < 0) return;
  ids.splice(at + (after ? 1 : 0), 0, id);
  saveRailOrder(ids);
}
function nudgeRailBlock(id, by) {
  const ids = railIDs();
  const target = ids[ids.indexOf(id) + by];
  if (!target) return;
  moveRailBlock(id, target, by > 0);
  $(`#mix-rail-blocks [data-railfold="${id}"]`)?.focus();
}
function wireRailOrder(host) {
  host.addEventListener("keydown", (event) => {
    const id = event.target.closest?.("[data-railfold]")?.dataset.railfold;
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!id || !by || !event.altKey) return;
    event.preventDefault();
    nudgeRailBlock(id, by);
  });
  let dragged = false;   // so that letting go does not also fold the block
  host.addEventListener("click", (event) => {
    if (!dragged) return;
    dragged = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  host.addEventListener("pointerdown", (event) => {
    dragged = false;
    const id = event.target.closest("[data-railfold]")?.dataset.railfold;
    if (!id || event.button !== 0 || event.pointerType === "touch") return;
    let drop = null;
    const clear = () => { for (const el of $$("[data-drop]", host)) delete el.dataset.drop; };
    const move = (e) => {
      if (!dragged && Math.abs(e.clientY - event.clientY) < 6) return;
      dragged = true;
      host.dataset.moving = "1";
      clear();
      drop = null;
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("#mix-rail-blocks .rail-block");
      const target = over?.querySelector("[data-railfold]")?.dataset.railfold;
      if (!target || target === id) return;
      const box = over.getBoundingClientRect();
      const after = e.clientY > box.top + box.height / 2;
      over.dataset.drop = after ? "after" : "before";
      drop = { target, after };
    };
    const done = (e) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
      delete host.dataset.moving;
      clear();
      if (e.type === "pointerup" && drop) moveRailBlock(id, drop.target, drop.after);
      // The click comes right after this, or not at all.
      setTimeout(() => { dragged = false; }, 0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
  });
  $("#rail-reset").addEventListener("click", () => saveRailOrder([]));
}
