/* What a scene would change, setting by setting, before it is recalled. */
const SCENE_ROWS = 200;
function sceneRows(changes) {
  return changes.map((c) => ({ ...settingName(c.address), now: settingValue(c.address, c.now), then: settingValue(c.address, c.scene) }))
    .sort((a, b) => a.channel.localeCompare(b.channel, undefined, { numeric: true }));
}
function sceneTable(changes) {
  const rows = sceneRows(changes);
  let last = "";
  const body = rows.slice(0, SCENE_ROWS).map((r) => {
    const name = r.channel === last ? "" : r.channel;
    last = r.channel;
    return `<tr${name ? ` class="first"` : ""}><th>${esc(name)}</th><td>${esc(r.setting)}</td><td>${esc(r.now)}</td><td>${esc(r.then)}</td></tr>`;
  }).join("");
  const more = rows.length > SCENE_ROWS ? `<p class="hint">and ${rows.length - SCENE_ROWS} more</p>` : "";
  return `<table class="scene-table"><thead><tr><th>Channel</th><th>Setting</th><th>Now</th><th>In the scene</th></tr></thead><tbody>${body}</tbody></table>${more}`;
}
/* Shows the changes and answers true when Recall is pressed. */
async function askSceneRecall(scene) {
  const { changes, uncertain } = await request(`/api/scenes/${encodeURIComponent(scene.id)}/changes`);
  if (!changes.length) { notify(`The desk already matches ${scene.name}`); return false; }
  const sheet = $("#scene-sheet");
  setText($("#scene-title"), scene.name);
  setText($("#scene-note"), uncertain
    ? `A TotalMix snapshot was loaded, so the values now are not certain. All ${changes.length} settings are written.`
    : `${changes.length} ${changes.length === 1 ? "setting changes" : "settings change"}. The desk as it is now is kept as a scene, so you can go back.`);
  $("#scene-changes").innerHTML = sceneTable(changes);
  sheet.returnValue = "";
  sheet.showModal();
  return new Promise((done) => {
    sheet.addEventListener("close", () => done(sheet.returnValue === "recall"), { once: true });
  });
}
