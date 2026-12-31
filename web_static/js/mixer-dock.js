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
/* Puts channels where they were dropped: in the block, among the ones fixed at the start of
 * their row, or among the others. Without a target they go to the end of the first two. */
function placeStrips(zone, keys, target, after) {
  if (keys.includes(target)) return;
  const beside = (list) => {
    const rest = list.filter((key) => !keys.includes(key)), at = rest.indexOf(target);
    rest.splice(at < 0 ? rest.length : at + (after ? 1 : 0), 0, ...keys);
    return rest;
  };
  if (zone === "dock") {
    meterOpts.dockOff = false;
    saveDock(beside(dockChosen()));
    return;
  }
  if (dockChosen().some((key) => keys.includes(key))) meterOpts.dock = dockChosen().filter((key) => !keys.includes(key));
  const others = (meterOpts.pinned || []).filter((key) => !keys.includes(key));
  meterOpts.pinned = zone === "pinned" ? [...others, ...keys] : others;
  const bus = state.channels.find((c) => c.key === keys[0])?.type;
  if (bus && target) meterOpts.stripOrder = { ...meterOpts.stripOrder, [bus]: beside(rowStrips(bus).map((c) => c.key)) };
  marksChanged();
}
/* The menu of a fixed place: "dock", or a row for the channels fixed at its start. It has a
 * tick for every channel, so several are added in one go. */
let fixedPlace = "dock", fixedFind = "";
const fixedHere = () => (fixedPlace === "dock" ? dockChosen() : (meterOpts.pinned || []));
function fixedListMarkup() {
  const inside = new Set(fixedHere()), needle = fixedFind.trim().toLowerCase();
  const buses = fixedPlace === "dock" ? ["output", "playback", "input"] : [fixedPlace];
  const list = buses.map((bus) => {
    const some = rowStrips(bus).filter((ch) => !needle || `${ch.name} ${ch.key}`.toLowerCase().includes(needle));
    const head = buses.length > 1 ? `<b>${{ input: "Inputs", playback: "Playback", output: "Outputs" }[bus]}</b>` : "";
    return some.length ? head + some.map((ch) =>
      `<label><input type="checkbox" data-fix="${esc(ch.key)}"${inside.has(ch.key) ? " checked" : ""}><span>${esc(ch.name)}</span></label>`).join("") : "";
  }).join("");
  return list || '<span class="hint">No channel has this name</span>';
}
function fixedMenuMarkup() {
  const dock = fixedPlace === "dock";
  return `<b>${dock ? "Control room" : "Always in view"}</b>
    ${dock ? `<label class="dock-show"><input type="checkbox" data-show${meterOpts.dockOff ? "" : " checked"}> Show beside the outputs</label>` : ""}
    <input type="search" placeholder="Find a channel" aria-label="Find a channel">
    <div class="fixed-list">${fixedListMarkup()}</div>
    <button class="chip" data-fixed-reset${dock ? ' title="The outputs that TotalMix has assigned to its control room"' : ""}>${dock ? "As in TotalMix" : "None"}</button>
    <span class="hint">You can also drag channels here by their names.</span>`;
}
function setFixed(key, on) {
  const ch = state.channelsByKey.get(key);
  if (!ch) return;
  if (fixedPlace === "dock") setDocked(ch, on);
  else setPinned(ch, on);
}
function wireDock() {
  const menu = $("#dock-menu"), list = () => { menu.querySelector(".fixed-list").innerHTML = fixedListMarkup(); };
  $$("[data-fixed-open]").forEach((button) => button.addEventListener("click", () => {
    fixedPlace = button.dataset.fixedOpen;
    fixedFind = "";
    menu.innerHTML = fixedMenuMarkup();
    openMenuAt(menu, button);
  }));
  menu.addEventListener("input", (event) => {
    if (event.target.type !== "search") return;
    fixedFind = event.target.value;
    list();
  });
  menu.addEventListener("click", (event) => {
    if (!event.target.closest("[data-fixed-reset]")) return;
    if (fixedPlace === "dock") saveDock(null);
    else setPinned(rowStrips(fixedPlace), false);
    list();
  });
  menu.addEventListener("change", (event) => {
    const { fix, show } = event.target.dataset;
    if (fix) setFixed(fix, event.target.checked);
    else if (show !== undefined) { meterOpts.dockOff = !event.target.checked; marksChanged(); }
  });
  $("#dock-narrow").addEventListener("click", () => {
    meterOpts.dockNarrow = !meterOpts.dockNarrow;
    const inside = new Set(dockChosen());
    meterOpts.stripWidths = Object.fromEntries(Object.entries(meterOpts.stripWidths).filter(([key]) => !inside.has(key)));
    saveMeterOpts();
    applyRowWidths();
  });
  phoneWidth?.addEventListener?.("change", () => buildStrips());
}
