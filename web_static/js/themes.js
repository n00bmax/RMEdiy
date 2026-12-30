/* The themes. Their colours are in css/theme-<name>.css and nowhere else. */
const THEMES = [["dark", "Neon"], ["light", "Light"], ["classic", "Classic"]];
const currentTheme = () => document.documentElement.dataset.theme || THEMES[0][0];
function setTheme(name) {
  const at = Math.max(0, THEMES.findIndex(([key]) => key === name)), [key, label] = THEMES[at];
  document.documentElement.dataset.theme = key;
  invalidateTheme();
  invalidateWidths();
  state.dirty.bridge = state.dirty.eq = true;
  $("#theme-choice").value = key;
  $("#theme-toggle").title = `Theme: ${label}. Press for ${THEMES[(at + 1) % THEMES.length][1]}.`;
  $('meta[name="theme-color"]').content = cssVar("--void", "#080d14");
}
function chooseTheme(name) {
  setTheme(name);
  saveChoice("rmediy.theme", name);
}
function wireThemes() {
  const choice = $("#theme-choice");
  choice.innerHTML = THEMES.map(([key, label]) => `<option value="${key}">${label}</option>`).join("");
  choice.addEventListener("change", () => chooseTheme(choice.value));
  $("#theme-toggle").addEventListener("click", () => {
    const at = THEMES.findIndex(([key]) => key === currentTheme());
    chooseTheme(THEMES[(at + 1) % THEMES.length][0]);
  });
  setTheme(savedChoice("rmediy.theme"));
}
