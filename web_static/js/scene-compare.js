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
/* Shows the changes and answers true when the button named `action` is pressed. */
function askChanges({ title, note, changes, column, action }) {
  const sheet = $("#scene-sheet");
  setText($("#scene-title"), title);
  setText($("#scene-note"), note);
  setText($("#scene-go"), action);
  const list = $("#scene-changes");
  list.innerHTML = sceneTable(changes, column);
  list.onclick = (event) => {
    if (event.target.closest("[data-scene-all]")) list.innerHTML = sceneTable(changes, column, Infinity);
  };
  sheet.returnValue = "";
  sheet.showModal();
  return new Promise((done) => {
    sheet.addEventListener("close", () => done(sheet.returnValue === "go"), { once: true });
  });
}
async function askSceneRecall(scene) {
  const { changes, uncertain } = await request(`/api/scenes/${encodeURIComponent(scene.id)}/changes`);
  if (!changes.length) { notify(`The desk already matches ${scene.name}`); return false; }
  return askChanges({
    title: scene.name, changes, column: "In the scene", action: "Recall",
    note: uncertain
      ? `A TotalMix snapshot was loaded, so the values now are not certain. All ${changes.length} settings are written.`
      : `${changes.length} ${changes.length === 1 ? "setting changes" : "settings change"}. The desk as it is now is kept as a scene, so you can go back.`,
  });
}
