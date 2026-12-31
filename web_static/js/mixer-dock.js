/* The control room block: channels that stay at the right of the outputs, as in TotalMix's
 * own window. It starts with the outputs TotalMix has assigned to its control room, and
 * any channel can be put there instead. A channel in it is not in its row as well. */
const DOCK_ROLES = ["phones1", "phones2", "phones3", "phones4", "mainoutb", "mainout"];
const phoneWidth = window.matchMedia?.("(max-width: 760px)");
/* TotalMix's assignments, as channel keys. An assignment is an output's number, or -1. */
function assignedDock() {
  const { byKey } = channelGroups();
  const keys = DOCK_ROLES.map((role) => Number(ctlValue(`/controlroom/${role}`) ?? -1)).filter((n) => n >= 0)
    .map((n) => byKey.get(`out/${n}`)?.members[0].key ?? `out/${n}`);
  return [...new Set(keys)].filter((key) => state.channelsByKey.has(key));
}
const dockChosen = () => (Array.isArray(meterOpts.dock) ? meterOpts.dock : assignedDock());
const dockKeys = () => (meterOpts.dockOff || phoneWidth?.matches ? [] : dockChosen());
const isDocked = (ch) => dockKeys().includes(ch.key);
/* The block's channels, in its own order. No filter hides them, like pinned ones. */
const dockedChannels = () => stripLeaders(dockKeys().map((key) => state.channelsByKey.get(key)).filter(Boolean));
function saveDock(keys) {
  meterOpts.dock = keys;
  marksChanged();
}
function setDocked(channels, on) {
  const keys = [channels].flat().map((ch) => ch.key), others = dockChosen().filter((key) => !keys.includes(key));
  if (on) meterOpts.dockOff = false;
  saveDock(on ? [...others, ...keys] : others);
}
/* Within the block a channel is moved like in a row. */
function moveInDock(key, target, after) {
  const keys = dockChosen().filter((k) => k !== key), at = keys.indexOf(target);
  if (at < 0) return;
  keys.splice(at + (after ? 1 : 0), 0, key);
  saveDock(keys);
}
function dockMenuMarkup() {
  const inside = dockChosen(), named = (key) => state.channelsByKey.get(key)?.name || "Not connected";
  const rows = MIX_ROWS.map(({ bus }) => {
    const free = stripLeaders(state.channels.filter((c) => c.type === bus)).filter((ch) => !inside.includes(ch.key));
    return `<optgroup label="${{ input: "Inputs", playback: "Playback", output: "Outputs" }[bus]}">${free.map((ch) => `<option value="${esc(ch.key)}">${esc(ch.name)}</option>`).join("")}</optgroup>`;
  }).join("");
  return `<b>Control room</b>
    <label class="dock-show"><input type="checkbox"${meterOpts.dockOff ? "" : " checked"}> Show beside the outputs</label>
    <ul class="dock-list">${inside.map((key) => `<li><span>${esc(named(key))}</span><button class="chip" data-undock="${esc(key)}" aria-label="Take ${esc(named(key))} out">×</button></li>`).join("")
      || '<li class="hint">Nothing yet</li>'}</ul>
    <select aria-label="Add a channel"><option value="">Add a channel…</option>${rows}</select>
    <button class="chip" data-dock-reset${Array.isArray(meterOpts.dock) ? "" : " disabled"} title="The outputs that TotalMix has assigned to its control room">As in TotalMix</button>
    <span class="hint">Drag a channel by its name to move it.</span>`;
}
function wireDock() {
  const menu = $("#dock-menu"), draw = () => { menu.innerHTML = dockMenuMarkup(); };
  $("#dock-open").addEventListener("click", (event) => { draw(); openMenuAt(menu, event.currentTarget); });
  menu.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.undock) saveDock(dockChosen().filter((key) => key !== button.dataset.undock));
    else saveDock(null);
    draw();
  });
  menu.addEventListener("change", (event) => {
    if (event.target.type === "checkbox") { meterOpts.dockOff = !event.target.checked; marksChanged(); }
    else if (event.target.value) setDocked(state.channelsByKey.get(event.target.value), true);
    draw();
  });
  phoneWidth?.addEventListener?.("change", () => buildStrips());
}
