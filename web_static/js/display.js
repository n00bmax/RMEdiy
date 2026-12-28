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
    invalidateWidths();
    state.dirty.overview = true;
  };
  for (const box of $$("#overview-parts input")) {
    box.checked = !off.has(box.value);
    box.addEventListener("change", () => {
      if (box.checked) off.delete(box.value); else off.add(box.value);
      saveChoice("rmediy.overviewOff", [...off].join(" "));
      apply();
    });
  }
  apply();
}
function wireDisplay() {
  const root = document.documentElement;
  const theme = savedChoice("rmediy.theme");
  if (theme) root.dataset.theme = theme;
  $("#theme-toggle").addEventListener("click", () => {
    root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
    saveChoice("rmediy.theme", root.dataset.theme);
    invalidateTheme();
    invalidateWidths();
    state.dirty.bridge = state.dirty.eq = true;
  });
  wireKeepAwake();
  wireOverviewParts();
  const size = $("#text-size");
  size.value = savedChoice("rmediy.text");
  setTextSize(size.value);
  size.addEventListener("change", () => { setTextSize(size.value); saveChoice("rmediy.text", size.value); });
}
