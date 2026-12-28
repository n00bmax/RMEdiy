/* How this browser shows the page: light or dark, and the size of the text. */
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
  const size = $("#text-size");
  size.value = savedChoice("rmediy.text");
  setTextSize(size.value);
  size.addEventListener("change", () => { setTextSize(size.value); saveChoice("rmediy.text", size.value); });
}
