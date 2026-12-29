/* What a scene or a submix copy would change, setting by setting, before it is done. */
const SCENE_ROWS = 200;
function sceneRows(changes) {
  return changes.map((c) => ({ ...settingName(c.address), now: settingValue(c.address, c.now), then: settingValue(c.address, c.scene) }))
    .sort((a, b) => a.channel.localeCompare(b.channel, undefined, { numeric: true }));
}
function sceneTable(changes, column, limit = SCENE_ROWS) {
  const rows = sceneRows(changes);
  let last = "";
  const body = rows.slice(0, limit).map((r) => {
    const name = r.channel === last ? "" : r.channel;
    last = r.channel;
    return `<tr${name ? ` class="first"` : ""}><th>${esc(name)}</th><td>${esc(r.setting)}</td><td>${esc(r.now)}</td><td>${esc(r.then)}</td></tr>`;
  }).join("");
  const more = rows.length > limit ? `<p><button type="button" class="ghost" data-scene-all>Show all ${rows.length}</button></p>` : "";
  return `<table class="scene-table"><thead><tr><th>Channel</th><th>Setting</th><th>Now</th><th>${esc(column)}</th></tr></thead><tbody>${body}</tbody></table>${more}`;
}
/* Shows the changes and waits for the button named `action`. A `choice` puts
 * ticks above the list, which decide what is left in it. Answers null, or
 * whether the choice is to be kept. */
function askChanges({ title, note, changes, column, action, choice, keep = "", file = null }) {
  const sheet = $("#scene-sheet");
  const list = $("#scene-changes");
  const ticks = $("#scene-choice");
  const go = $("#scene-go");
  let limit = SCENE_ROWS;
  setText($("#scene-title"), title);
  const draw = () => {
    const left = choice ? choice.filter() : changes;
    setText($("#scene-note"), choice ? choice.note(left) : note);
    setText(go, action);
    go.disabled = !left.length || Boolean(choice?.stop(left));
    const warning = choice?.warn(left) || "";
    setText($("#scene-warn"), warning);
    $("#scene-warn").hidden = !warning;
    list.hidden = !left.length;
    list.innerHTML = sceneTable(left, column, limit);
  };
  const redrawChoice = () => {
    // Drawn again with the focus where it was: the counts change with every tick.
    const at = document.activeElement?.dataset;
    const again = at?.scope ? `[data-scope="${at.scope}"][value="${document.activeElement.value}"]`
      : at?.protect ? `[data-protect="${at.protect}"]` : "";
    const scroll = $(".scope-outs", ticks)?.scrollTop || 0;
    ticks.innerHTML = choice ? choice.markup() : "";
    if ($(".scope-outs", ticks)) $(".scope-outs", ticks).scrollTop = scroll;
    if (again) $(again, ticks)?.focus({ preventScroll: true });
  };
  const chosen = async (event) => {
    const target = event.target.closest("[data-scope], [data-protect]");
    if (!target || !choice || (event.type === "click") !== Boolean(target.dataset.protect)) return;
    if (await choice.act(target)) { redrawChoice(); draw(); }
  };
  ticks.hidden = !choice;
  sheet.classList.toggle("sheet--wide", Boolean(choice));
  ticks.onclick = ticks.onchange = chosen;
  list.onclick = (event) => {
    if (event.target.closest("[data-scene-all]")) { limit = Infinity; draw(); }
  };
  $("#scene-keep").checked = false;
  $("#scene-keep-row").hidden = !keep;
  setText($("#scene-keep-text"), keep);
  $("#scene-file").hidden = !file;
  $("#scene-file").onclick = file;
  redrawChoice();
  draw();
  sheet.returnValue = "";
  sheet.showModal();
  return new Promise((done) => {
    sheet.addEventListener("close", () => done(sheet.returnValue === "go" ? { keep: $("#scene-keep").checked } : null), { once: true });
  });
}
