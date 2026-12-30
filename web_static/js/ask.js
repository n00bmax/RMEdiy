/* The page's own questions: a name to type, one of a list, or yes and no.
 * Each gives a promise, null or false when it is dismissed. */
function askSheet(title, field, ok, danger, note) {
  const sheet = $("#ask-sheet");
  $("#ask-title").textContent = title;
  $("#ask-note").textContent = note || "";
  $("#ask-note").hidden = !note;
  $("#ask-field").innerHTML = field;
  const yes = $("#ask-ok");
  yes.textContent = ok;
  yes.dataset.danger = danger ? "1" : "";
  sheet.returnValue = "";
  sheet.showModal();
  // A yes that cannot be undone is not the answer Enter gives.
  const first = $("#ask-input") || (danger ? $("#ask-cancel") : yes);
  first.focus();
  first.select?.();
  return new Promise((done) => sheet.addEventListener("close", () => {
    done(sheet.returnValue === "ok" ? { value: $("#ask-input")?.value.trim() } : null);
  }, { once: true }));
}
async function askName(title, value = "", ok = "Save") {
  return (await askSheet(title, `<input id="ask-input" type="text" maxlength="60" required autocomplete="off" aria-labelledby="ask-title" value="${esc(value)}">`, ok))?.value || null;
}
async function askOne(title, names, ok, danger, note) {
  return (await askSheet(title, `<select id="ask-input" aria-labelledby="ask-title">${names.map((n) => `<option>${esc(n)}</option>`).join("")}</select>`, ok, danger, note))?.value || null;
}
/* Several fields at once, by their names. */
async function askForm(title, fields, ok, note = "") {
  if (!await askSheet(title, fields, ok, false, note)) return null;
  return Object.fromEntries($$("#ask-field [name]").map((el) => [el.name, el.value]));
}
async function askYes(title, ok = "Continue", { note = "", danger = false } = {}) {
  return Boolean(await askSheet(title, "", ok, danger, note));
}
function wireAsk() {
  $("#ask-cancel").addEventListener("click", () => $("#ask-sheet").close(""));
}
