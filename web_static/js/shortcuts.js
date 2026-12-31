/* Keyboard shortcuts. The list in the sheet is this table.
 *
 * The keys that change the desk act on the channel that has the focus, so a key
 * pressed by accident on another page, or with no strip chosen, does nothing. */
const SHORTCUTS = [
  { keys: ["Ctrl", "K"], text: "Search for a page, channel, dashboard or device" },
  { keys: ["Ctrl", "Z"], text: "Undo what was last changed in this browser" },
  { keys: ["Ctrl", "Shift", "Z"], text: "Redo" },
  { key: "page", keys: ["1", "to", "9"], text: "Go to a page, in the order of the tabs" },
  { key: "/", text: "Find a channel in the mixer" },
  { key: "h", text: "Help on hover, on or off", once: true },
  { key: "?", text: "This list" },
  { key: "x", text: "Mixer: channels or matrix", once: true },
  { key: ".", text: "Next channel", strip: true },
  { key: ",", text: "Previous channel", strip: true },
  { key: "m", text: "Mute", strip: true, once: true },
  { key: "s", text: "Solo, or cue on an output", strip: true, once: true },
  { key: "e", text: "EQ, or settings when it has none", strip: true, once: true },
  { key: "t", text: "Trim: the fader moves all open sends", strip: true, once: true },
  { key: "f", text: "Favourite", strip: true, once: true },
  { keys: ["Enter"], text: "Type a level, on the channel just gone to", strip: true },
  { keys: ["\u2191", "\u2193"], text: "Move the fader by 0.5 dB, when the fader has the focus", strip: true },
];
/* The mouse, as in TotalMix. Only for the sheet. */
const MOUSE_WAYS = [
  [["Double click"], "Fader to 0 dB, and from 0 dB off. Pan and gain to the middle, other knobs: type a value"],
  [["Ctrl", "click"], "The same as a double click"],
  [["Wheel"], "Moves the fader or pan under the pointer"],
  [["Shift"], "Held while dragging or on the wheel: fine steps"],
  [["Shift", "click"], "Fader: into a temporary group that moves together. Pan: hard left"],
  [["Shift", "Ctrl", "click"], "Pan: hard right"],
  [["Ctrl", "click"], "On a channel's name: select several. Shift+click selects all between two, Esc none. The menu of one then acts on all"],
  [["Right click"], "A channel's menu, with copy, paste and clear for its mix"],
  [["Ctrl", "click"], "On \u2212 or +: this channel and all to the right"],
  [["Matrix label"], "Double or Ctrl+click mutes the line, Shift+click turns its phase"],
  [["Matrix"], "Click types a level, double or Ctrl+click switches between 0 dB and off, dragging changes it"],
];
/* The key a press stands for, or null. A field that takes text keeps its keys. */
function shortcutFor(event) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return null;
  const at = event.target;
  if (/^(TEXTAREA|SELECT)$/.test(at?.tagName) || at?.isContentEditable) return null;
  if (at?.tagName === "INPUT" && !/^(range|checkbox|radio)$/.test(at.type)) return null;
  const key = event.key.toLowerCase();
  if (/^[1-9]$/.test(key)) return "page";
  const found = SHORTCUTS.find((s) => s.key === key);
  return found && !(found.once && event.repeat) ? key : null;
}
function focusStrip(strip) {
  if (!strip) return;
  strip.scrollIntoView({ block: "nearest", inline: "nearest" });
  // Enter then types a level. A narrow strip does not show its level.
  const readout = $(".strip-readout", strip);
  (readout.offsetParent ? readout : $('[data-control="mute"]', strip)).focus({ preventScroll: true, focusVisible: true });
}
function stepStrip(by) {
  const all = $$("#mix-rows .strip");
  const at = all.indexOf(document.activeElement?.closest(".strip"));
  focusStrip(all[at < 0 ? 0 : clamp(at + by, 0, all.length - 1)]);
}
function runShortcut(key, event) {
  if (key === "page") {
    const tab = $$(".tab").filter((t) => !t.dataset.under)[Number(event.key) - 1];
    if (tab) switchView(tab.dataset.view);
    return Boolean(tab);
  }
  if (key === "?") { openShortcuts(); return true; }
  if (key === "h") { setHelp(!helpOn); return true; }
  if (key === "/") { switchView("mixer"); $("#channel-search").focus(); return true; }
  if (state.view !== "mixer") return false;
  if (key === "x") { $(`#mix-face [data-face="${meterOpts.mixerMatrix ? "strips" : "matrix"}"]`)?.click(); return true; }
  if (key === "." || key === ",") { stepStrip(key === "." ? 1 : -1); return true; }
  const strip = document.activeElement?.closest("#mix-rows .strip");
  if (!strip) return false;
  if (key === "f") {
    const ch = state.channelsByKey.get(strip.dataset.key);
    setFavourite(ch, !isFavourite(ch));
    focusStrip($(`#mix-rows .strip[data-key="${ch.key}"]`));
    return true;
  }
  const button = key === "m" ? $('[data-control="mute"]', strip)
    : key === "t" ? $("[data-trim]", strip) : key === "s" ? $('[data-control="solo"], [data-control="cue"]', strip)
      : $('[data-edit="eq"]', strip) || $('[data-edit="settings"]', strip);
  button?.click();
  return Boolean(button);
}
function shortcutRows(strip) {
  const keycaps = (s) => (s.keys || [s.key.toUpperCase()]).map((k) => (k === "to" ? "to" : `<kbd>${esc(k)}</kbd>`)).join(" ");
  return SHORTCUTS.filter((s) => Boolean(s.strip) === strip)
    .map((s) => `<dt>${keycaps(s)}</dt><dd>${esc(s.text)}</dd>`).join("");
}
function openShortcuts() {
  $("#shortcut-list").innerHTML = `<h3>Anywhere</h3><dl>${shortcutRows(false)}</dl>`
    + `<h3>On a mixer channel</h3><p class="hint">These act on the channel that has the focus: the one last clicked, searched for or stepped to.</p>`
    + `<dl>${shortcutRows(true)}</dl><h3>Mouse in the mixer</h3><dl>`
    + MOUSE_WAYS.map(([keys, text]) => `<dt>${keys.map((k) => `<kbd>${k}</kbd>`).join(" ")}</dt><dd>${esc(text)}</dd>`).join("") + "</dl>";
  $("#shortcuts-sheet").showModal();
}
function wireShortcuts() {
  document.addEventListener("keydown", (event) => {
    if ($("dialog[open]") || $("[popover]:popover-open:not(#help-card)")) return;
    const key = shortcutFor(event);
    if (key && runShortcut(key, event)) event.preventDefault();
  });
}
