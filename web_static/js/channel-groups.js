/* Groups RMEdiy keeps, beside TotalMix's four of each kind. They have names,
 * and the server holds them, so every browser has the same ones. */
let channelGroupList = null; // null until loaded
async function loadChannelGroups() {
  try { channelGroupList = (await request("/api/groups")).groups || []; } catch { channelGroupList = channelGroupList || []; }
  renderMixRail();
}
function ownGroupMembers(g) {
  return g.members.map((key) => state.channelsByKey.get(key)).filter(Boolean);
}
/* "all", "some" or "none" of a group's channels are muted. */
function ownGroupMute(g) {
  const members = ownGroupMembers(g);
  const muted = members.filter((ch) => ch.mute).length;
  return !muted ? "none" : muted === members.length ? "all" : "some";
}
const GROUP_PRESSED = { all: "true", some: "mixed", none: "false" };
function updateOwnGroups() {
  for (const row of $$(".own-group")) {
    const g = channelGroupList?.find((x) => x.id === row.dataset.ownGroup);
    if (!g) continue;
    const mute = ownGroupMute(g), button = $('[data-group-act="mute"]', row);
    button.dataset.on = mute === "all" ? "1" : "0";
    button.setAttribute("aria-pressed", GROUP_PRESSED[mute]);
  }
}
function railOwnGroups() {
  if (channelGroupList === null) return "";
  const lock = state.canWrite ? "" : " disabled";
  const rows = channelGroupList.map((g) => {
    const id = esc(g.id), name = esc(g.name);
    const members = ownGroupMembers(g), mute = ownGroupMute(g);
    const off = members.length ? lock : " disabled";
    return `<div class="own-group" data-own-group="${id}" title="${esc(members.map((ch) => ch.name).join(", ") || "No channels yet")}">`
      + `<b>${name}</b><i>${members.length}</i>`
      + `<button class="rail-slot" data-group-act="mute" data-on="${mute === "all" ? 1 : 0}" aria-pressed="${GROUP_PRESSED[mute]}"`
      + ` aria-label="Mute ${name}"${off}>M</button>`
      + `<button class="rail-slot" data-group-act="down" aria-label="${name}: 1 dB down"${off}>\u2212</button>`
      + `<button class="rail-slot" data-group-act="up" aria-label="${name}: 1 dB up"${off}>+</button>`
      + `<button class="rail-slot" data-group-act="delete" aria-label="Delete the group ${name}"${lock}>\u00d7</button></div>`;
  }).join("");
  return railBlock("Named groups", (rows || `<p class="hint">Add channels to a group from the \u22ef menu on a channel.</p>`)
    + `<button class="rail-slot own-group-new" data-group-act="new"${lock}>New group</button>`, "scene");
}
/* What a press on a group sends. The level of a source is its send into the
 * submix its strip shows. */
function groupRequest(g, act) {
  if (act === "mute") return { mute: ownGroupMute(g) !== "all" };
  const submix = stripDestination();
  return { db: act === "up" ? 1 : -1, ...(submix === undefined || submix === null ? {} : { submix }) };
}
async function saveChannelGroup(g) {
  const saved = await request("/api/groups", { method: "POST", body: JSON.stringify(g) });
  await loadChannelGroups();
  return saved;
}
async function newChannelGroup(members = []) {
  const name = await askName("Name this group", "", "Create");
  if (name) await saveChannelGroup({ name, members });
}
async function groupAction(act, id) {
  const g = channelGroupList.find((x) => x.id === id);
  try {
    if (act === "new") await newChannelGroup();
    else if (act === "delete") {
      if (!await askYes(`Delete the group ${g.name}?`, "Delete", { note: "Its channels stay as they are.", danger: true })) return;
      await request(`/api/groups/${encodeURIComponent(id)}`, { method: "DELETE" });
      await loadChannelGroups();
    } else {
      await request(`/api/groups/${encodeURIComponent(id)}/act`, { method: "POST", body: JSON.stringify(groupRequest(g, act)),
        step: newStep(`Group ${g.name}`) });
    }
  } catch (err) { notify(`Group: ${err.message}`, "error"); }
}
/* The part of a strip's menu that says which groups it is in. */
function groupMenuMarkup(channels) {
  const lock = state.canWrite ? "" : " disabled";
  const each = (channelGroupList || []).map((g) => {
    const on = channels.every((ch) => g.members.includes(ch.key));
    return `<button class="chip" data-in-group="${esc(g.id)}" aria-pressed="${on}"${lock}>${on ? "\u2713 " : ""}${esc(g.name)}</button>`;
  }).join("");
  return `<span class="hint">Groups</span><div class="strip-groups">${each}<button class="chip" data-in-group=""${lock}>New group</button></div>`;
}
async function toggleGroupMembers(channels, id) {
  const keys = channels.map((ch) => ch.key);
  try {
    if (!id) { await newChannelGroup(keys); return; }
    const g = channelGroupList.find((x) => x.id === id);
    const members = keys.every((key) => g.members.includes(key)) ? g.members.filter((key) => !keys.includes(key)) : [...new Set([...g.members, ...keys])];
    await saveChannelGroup({ ...g, members });
  } catch (err) { notify(`Group: ${err.message}`, "error"); }
}
/* Pointing at a group outlines its strips. */
function markGroupStrips(id) {
  const g = (channelGroupList || []).find((x) => x.id === id);
  for (const strip of $$("#mix-rows .strip")) {
    if (g?.members.includes(strip.dataset.key)) strip.dataset.found = "1";
    else delete strip.dataset.found;
  }
}
function wireChannelGroups(rail) {
  rail.addEventListener("click", (event) => {
    const button = event.target.closest("[data-group-act]");
    if (button) groupAction(button.dataset.groupAct, button.closest("[data-own-group]")?.dataset.ownGroup);
  });
  rail.addEventListener("pointerover", (event) => {
    const row = event.target.closest("[data-own-group]");
    if (row) markGroupStrips(row.dataset.ownGroup);
  });
  rail.addEventListener("pointerout", (event) => {
    if (event.target.closest("[data-own-group]") && !event.relatedTarget?.closest?.("[data-own-group]")) markGroupStrips("");
  });
}
