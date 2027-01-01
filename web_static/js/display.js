/* How this browser shows the page: light or dark, the size of the text, and
 * whether the screen may switch off. */
function savedChoice(key) {
  try { return localStorage.getItem(key) || ""; } catch { return ""; }
}
function saveChoice(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}
function setTextSize(size) {
  const root = document.documentElement;
  if (size) root.dataset.text = size;
  else delete root.dataset.text;
  // Meters are drawn to the width of their boxes, which the text may move.
  invalidateWidths();
  if (state.view === "mixer") fitMixerHeight();
}
/* The browser drops the lock whenever the page is hidden, so it is asked for
 * again each time the page comes back. */
function wireKeepAwake() {
  const box = $("#keep-awake");
  const possible = Boolean(navigator.wakeLock);
  box.disabled = !possible;
  $("#keep-awake-note").hidden = possible;
  if (!possible) return;
  let lock = null;
  const apply = async () => {
    try {
      if (!box.checked) { await lock?.release(); lock = null; }
      else if (!document.hidden && (!lock || lock.released)) lock = await navigator.wakeLock.request("screen");
    } catch (err) { notify(`The screen cannot be kept on: ${err.message}`, "warn"); }
  };
  box.checked = savedChoice("rmediy.awake") === "1";
  box.addEventListener("change", () => { saveChoice("rmediy.awake", box.checked ? "1" : ""); apply(); });
  document.addEventListener("visibilitychange", apply);
  apply();
}
/* Which parts of the Overview this browser shows. */
function wireOverviewParts() {
  const off = new Set(savedChoice("rmediy.overviewOff").split(" ").filter(Boolean));
  const apply = () => {
    for (const part of $$("#overview [data-part]")) part.classList.toggle("is-off", off.has(part.dataset.part));
    placeOverEdit();
    invalidateWidths();
    state.dirty.overview = true;
  };
  const boxes = $$(".overview-parts input");
  for (const box of boxes) {
    box.checked = !off.has(box.value);
    box.addEventListener("change", () => {
      if (box.checked) off.delete(box.value); else off.add(box.value);
      for (const twin of boxes) if (twin.value === box.value) twin.checked = box.checked;
      saveChoice("rmediy.overviewOff", [...off].join(" "));
      apply();
    });
  }
  apply();
}
function showDrawnBy() {
  const by = drawnBy(), card = by.match(/^ANGLE \([^,]+, ([^,(]+?)(?: Direct3D| \(|,|$)/)?.[1] || by;
  setText($("#drawn-by"), !by ? "" : drawnBySoftware()
    ? "This browser draws without the graphics card, so meters can stutter. Turn on hardware acceleration in the browser's settings."
    : `Drawn with the graphics card: ${card}.`);
}
const viewTitle = (view) => $(`.tab[data-view="${view}"]`)?.textContent.trim() || "the last page";
/* "Live" is three things: RMEdiy answers, levels arrive, and this screen keeps up. */
function pageHealth(up, age, last, plain = false) {
  return [
    ["RMEdiy", up ? "connected" : "no answer"],
    ["Levels", !up ? "not known" : age === null ? "none since this page opened" : age < 1000 ? "arriving" : `the last one came ${Math.round(age / 1000)} s ago`],
    ["This screen", last ? `${Math.round(last.fps)} pictures a second on ${viewTitle(last.view)}, 19 of 20 within ${Math.round(last.frame_p95_ms)} ms${plain ? ". Drawn less sharply, to keep up" : ""}` : "not measured yet"],
  ];
}
function showPageHealth() {
  if (state.view !== "setup") return;
  const rows = pageHealth(liveSocket?.readyState === 1, state.lastMeterAt ? performance.now() - state.lastMeterAt : null, perf.last, plainDrawing);
  const html = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
  const list = $("#page-health");
  if (list.dataset.html !== html) { list.dataset.html = html; list.innerHTML = html; }
}
function wireDisplay() {
  setInterval(showPageHealth, 1000);
  wireStatusDetails();
  wireThemes();
  wireKeepAwake();
  wireOverviewParts();
  const size = $("#text-size");
  size.value = savedChoice("rmediy.text");
  setTextSize(size.value);
  size.addEventListener("change", () => { setTextSize(size.value); saveChoice("rmediy.text", size.value); });
}
