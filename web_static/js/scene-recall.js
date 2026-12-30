/* Recalling a scene: which outputs and which kinds of setting it may change.
 * The choice is made here and carried out by the server, which also knows the
 * outputs that no recall may touch. */
const SCENE_KINDS = [["level", "Output levels"], ["mute", "Mutes"], ["mix", "Mix into outputs"], ["eq", "EQ and low cut"],
  ["roomeq", "Room EQ"], ["dynamics", "Dynamics"], ["other", "Balance, phase, delay"]];

/* What is left to recall, and how much each tick stands for. */
function scopeOf(changes, skip, locked) {
  const count = (list, key) => list.reduce((map, c) => map.set(c[key], (map.get(c[key]) || 0) + 1), new Map());
  const open = changes.filter((c) => !locked.has(c.output));
  return {
    kinds: count(open.filter((c) => !skip.outputs.has(c.output)), "kind"),
    outputs: count(changes.filter((c) => !skip.kinds.has(c.kind)), "output"),
    left: open.filter((c) => !skip.kinds.has(c.kind) && !skip.outputs.has(c.output)),
  };
}
function sceneChoiceMarkup(changes, skip, locked) {
  const { kinds, outputs } = scopeOf(changes, skip, locked);
  const tick = (group, id, name, n, off) => `<label class="scope-tick"><input type="checkbox" data-scope="${group}" value="${id}"`
    + `${off ? "" : " checked"}><span>${esc(name)}</span><small>${n || 0}</small></label>`;
  const present = new Set(changes.map((c) => c.kind));
  const outs = [...new Set(changes.map((c) => c.output))].sort((a, b) => a - b);
  const lock = state.canWrite ? "" : " disabled";
  return `<div role="group" aria-label="What to recall"><h3>What to recall</h3>${SCENE_KINDS.filter(([id]) => present.has(id))
    .map(([id, name]) => tick("kinds", id, name, kinds.get(id), skip.kinds.has(id))).join("")}</div>`
    + `<div role="group" aria-label="Outputs"><h3>Outputs</h3><div class="scope-outs">${outs.map((o) => {
      const name = settingChannel("output", o);
      const held = locked.has(o);
      return `<div class="scope-out"${held ? ' data-held="1"' : ""}>${held
        ? `<span class="scope-tick"><span>${esc(name)}</span></span>`
        : tick("outputs", o, name, outputs.get(o), skip.outputs.has(o))}`
        + `<button type="button" class="chip" data-protect="${o}" aria-pressed="${held}"${lock} aria-label="${esc(`Protect ${name}`)}"`
        + ` title="${held ? "No scene changes this output. Press to allow it again." : "Never let a scene change this output"}">${held ? "Protected" : "Protect"}</button></div>`;
    }).join("")}</div></div>`;
}
/* Outputs that are left alone here and that TotalMix would move all the same,
 * because they share a fader group that is on with a level that is recalled. */
function draggedAlong(left, held, groups) {
  const moved = left.reduce((bits, c) => bits | (c.groups || 0), 0);
  return [...held].filter((o) => (groups?.[o] || 0) & moved);
}
/* Shows the scene against the desk. Answers what to leave alone, or null. */
async function askSceneRecall(scene) {
  const path = `/api/scenes/${encodeURIComponent(scene.id)}`;
  const reply = await request(`${path}/changes`);
  const { changes, uncertain } = reply;
  const skip = { kinds: new Set(reply.skip?.kinds || []), outputs: new Set(reply.skip?.outputs || []) };
  let locked = new Set(reply.protected || []);
  const total = changes.length;
  const choice = {
    filter: () => scopeOf(changes, skip, locked).left,
    markup: () => (total ? sceneChoiceMarkup(changes, skip, locked) : ""),
    warn(left) {
      const along = draggedAlong(left, new Set([...skip.outputs, ...locked]), reply.output_groups);
      if (!along.length) return "";
      const names = along.slice(0, 4).map((o) => settingChannel("output", o)).join(", ") + (along.length > 4 ? ` and ${along.length - 4} more` : "");
      return `A fader group in TotalMix is on and would move ${names} too. Turn the group off first, or leave out the levels.`;
    },
    stop: (left) => draggedAlong(left, locked, reply.output_groups).length > 0,
    note: (left) => (!total ? "The desk already matches this scene."
      : `${left.length} of ${total} ${total === 1 ? "setting changes" : "settings change"}. `
        + (uncertain ? "A TotalMix snapshot was loaded, so the values now are not certain and all are written."
          : "What it replaces is kept as a scene, so you can go back.")),
    async act(target) {
      if (target.dataset.scope) {
        const id = target.dataset.scope === "outputs" ? Number(target.value) : target.value;
        skip[target.dataset.scope][target.checked ? "delete" : "add"](id);
        return true;
      }
      if (!target.dataset.protect) return false;
      const output = Number(target.dataset.protect);
      try {
        locked = new Set((await request("/api/protected", {
          method: "POST", body: JSON.stringify({ output, on: !locked.has(output) }) })).outputs);
      } catch (err) { notify(`Protect: ${err.message}`, "error"); }
      return true;
    },
  };
  const go = await askChanges({
    title: scene.name, changes, column: "In the scene", action: "Recall", choice,
    keep: total && scene.id !== "undo" ? "Use this choice every time this scene is recalled" : "",
    file: () => saveSceneFile(scene),
  });
  return go ? { skip: { kinds: [...skip.kinds], outputs: [...skip.outputs] }, keep: go.keep } : null;
}
async function recallScene(scene) {
  const choice = await askSceneRecall(scene);
  if (!choice) return;
  const done = await request(`/api/scenes/${encodeURIComponent(scene.id)}/recall`,
    { method: "POST", body: JSON.stringify(choice), step: newStep(`Scene ${scene.name}`) });
  notify(`Recalled ${scene.name}: ${done.applied} values`);
  // The mix that was on screen when it was saved, if that output is still there.
  if (Number.isInteger(scene.submix) && scene.submix !== state.submix
    && state.channelsByKey.has(`out/${scene.submix}`)) selectSubmix(scene.submix);
}

/* A scene as a file, to keep it or take it to another computer. */
async function saveSceneFile(scene) {
  try {
    const { name, parts, values, skip, submix, saved } = await request(`/api/scenes/${encodeURIComponent(scene.id)}`);
    saveFile(`scene-${name.replace(/[^\p{L}\p{N}]+/gu, "-").toLowerCase()}.json`,
      { kind: "rmediy-scene", name, device: tmStatus().device || "", saved, parts, values, skip, submix });
  } catch (err) { notify(`Scene: ${err.message}`, "error"); }
}
async function loadSceneFile(file) {
  let scene;
  try { scene = JSON.parse(await file.text()); } catch { /* answered below */ }
  if (scene?.kind !== "rmediy-scene") throw new Error("this file is not an RMEdiy scene");
  const here = tmStatus().device || "";
  if (scene.device && here && scene.device !== here
    && !await askYes(`This scene is from ${scene.device}`, "Add it", { note: `Its channel numbers may mean other channels on ${here}.` })) return null;
  const { name, parts, values, skip, submix } = scene;
  return request("/api/scenes", { method: "POST", body: JSON.stringify({ name, parts, values, skip, submix }) });
}
