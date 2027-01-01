/* What the search can find, with what each thing is doing now. Choosing one
 * goes to it and never changes the desk. */
function markFound(el) {
  if (!el) return;
  el.scrollIntoView({ block: "center", inline: "center" });
  el.dataset.found = "1";
  setTimeout(() => { delete el.dataset.found; }, 1600);
}
function goToStrip(ch) {
  switchView("mixer");
  const strip = $(`#mixer .strip[data-key="${ch.key}"]`);
  if (!strip) { notify(`${ch.name} is hidden by the mixer's filters`); return; }
  focusStrip(strip);
  markFound(strip);
}
function goToChannelPage(ch, page) {
  switchView("mixer");
  if (editorChannel !== ch.key || editorPage !== page) openChannelEditor(ch.key, page);
}
/* What a channel is doing, in the words somebody would look for. */
function channelNow(ch) {
  const at = chanPrefix(ch);
  const now = [];
  if (ch.mute || groupHolding(ch, "mute")) now.push("muted");
  if (ch.type === "output") {
    if (ctlValue("/controlroom/cuechan") === ch.index) now.push("cue");
  } else if (ctlOn(soloAddress(ch))) now.push("soloed");
  for (const [leaf, says] of [["48v", "48V on"], ["instrument", "instrument"], ["phase", "phase inverted"], ["loopback", "loopback on"], ["eq/enable", "EQ on"], ["roomeq/enable", "Room EQ on"]]) {
    if (ctlOn(`${at}/${leaf}`)) now.push(says);
  }
  const keys = stripKeys(ch);
  if (keys.some((k) => state.meters[k] > -60)) now.push("playing");
  if (keys.some((k) => session.byKey.get(k)?.full)) now.push("clipped");
  return now.join(", ");
}
const FINDER_BUS = { input: "Input", playback: "Playback", output: "Output" };
function channelItems() {
  const items = [];
  for (const ch of stripLeaders(state.channels || [])) {
    const kind = FINDER_BUS[ch.type];
    if (!kind) continue;
    items.push({ kind, name: ch.name, view: "mixer", now: channelNow(ch), go: () => goToStrip(ch) });
    for (const [part, label, has] of [["eq", "EQ", "eq/band1gain"], ["dynamics", "dynamics", "dynamics/gain"]]) {
      if (!ctlHas(`${chanPrefix(ch)}/${has}`)) continue;
      items.push({ kind, name: `${ch.name} ${label}`, part, view: "mixer", now: chipBlockOn(ch, part === "eq" ? "eq" : "dyn") ? "on" : "off",
        go: () => goToChannelPage(ch, part === "eq" ? "eq" : "dyn") });
    }
  }
  return items;
}
function adiItems() {
  const model = state.adiModel;
  const items = [];
  for (const section of model?.sections || []) {
    if (section.kind === "eq") continue;
    const from = `ADI-2 ${section.name}`;
    const add = (meta, go, view) => {
      const value = displayValue(meta);
      if (value === undefined) return;
      const now = meta.kind === "toggle" ? (value ? "on" : "off") : meta.options ? meta.options[Math.round(value)] : formatValue(meta, value);
      const words = meta.kind === "toggle" && value && meta.name === "Mute" ? "muted" : "";
      items.push({ kind: from, name: meta.name, view, now, words, go });
    };
    for (const meta of model.params[String(section.address)] || []) add(meta, () => showADISetting(meta), "adi");
    if (!section.eq_left) continue;
    items.push({ kind: from, name: `${section.name} EQ`, part: "eq", view: "eq", go: () => openADIEQ(section.address) });
    for (const meta of model.params[String(section.eq_left)] || []) {
      if (!/^Band/.test(meta.name)) add(meta, () => openADIEQ(section.address), "eq");
    }
  }
  return items;
}
function setupItems() {
  return $$("#setup-form label").map((label) => {
    const field = label.querySelector("input, select");
    const name = label.textContent.trim().split("\n")[0].trim();
    const group = label.closest("fieldset")?.querySelector("legend")?.textContent || "";
    const words = [...label.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim())?.textContent.trim() || name;
    return { kind: `Setup ${group}`, name: words, view: "setup", go: () => {
      switchView("setup");
      if (label.dataset.advanced !== undefined) showSetupAdvanced(true);
      markFound(label);
      field?.focus({ preventScroll: true });
    } };
  }).filter((item) => item.name);
}
const FINDER_RAIL = {
  "control-room": "dim mono speaker b talkback mute fx external in recall main out", fx: "reverb echo",
  "whole-desk": "undo redo refresh mute solo dim last changes history", status: "dsp load",
};
function railItems() {
  return $$("#mix-rail-blocks .rail-fold").map((head) => ({
    kind: "Mixer", name: head.textContent.replace("\u25be", "").trim(), words: FINDER_RAIL[head.dataset.railfold], view: "mixer", go: () => {
      switchView("mixer");
      const id = head.dataset.railfold;
      if ((meterOpts.railShut || []).includes(id)) toggleRailBlock(id);
      markFound($(`#mix-rail-blocks [data-railfold="${id}"]`)?.closest(".rail-block"));
    },
  }));
}
function finderItems() {
  const items = $$(".tab").filter((t) => t.dataset.view !== "device")
    .map((t) => ({ kind: "Page", name: t.textContent.trim(), go: () => switchView(t.dataset.view) }));
  for (const b of dashBoards()) {
    items.push({ kind: "Dashboard", name: b.name, view: "dash", go: () => {
      state.dashId = b.id;
      saveDash();
      buildBoardBar();
      switchView("dash");
    } });
  }
  for (const d of state.devices || []) {
    if (d.status !== "absent") items.push({ kind: "Device", name: d.name, view: "hardware", now: d.online ? "" : "offline", go: () => openDevice(d.id) });
  }
  items.push({ kind: "Overview", name: "Lighting", words: "color meter signalrgb", view: "overview", go: () => {
    switchView("overview");
    const part = $('#overview [data-part="tools"]');
    const fold = part?.matches("details") ? part : part?.querySelector("details");
    if (fold) fold.open = true;
    markFound(fold);
  } });
  for (const set of speakerView.sets) {
    items.push({ kind: "Speakers", name: set.name, words: "speaker set monitor", view: "overview", now: set.id === speakerView.selected ? speakerState(set).says : "",
      go: () => { switchView("overview"); markFound($("#speaker-bar")); } });
  }
  items.push({ kind: "Help", name: "Why is there no sound?", words: "signal path silent nothing plays hear", go: () => openPath() });
  items.push({ kind: "Meters", name: "Studio report", words: "print pdf save summary", go: openReport });
  items.push({ kind: "Help", name: "Keyboard shortcuts", go: openShortcuts });
  return [...items, ...channelItems(), ...adiItems(), ...railItems(), ...setupItems()];
}
/* "feeds main": the channels with an open send into the outputs of that name. */
function feedItems(text) {
  const asked = text.trim().match(/^(?:what |which channels? )?feeds?(?: into| to)? (.+)$/i)?.[1];
  if (!asked) return null;
  const outputs = stripLeaders(state.channels.filter((c) => c.type === "output"));
  const into = findMatches(outputs.map((ch) => ({ kind: "Output", name: ch.name, ch })), asked)[0]?.ch;
  if (!into) return [];
  const sends = sendLookup(into.index);
  return stripLeaders(state.channels.filter((c) => c.type !== "output")).filter((ch) => sendIsOpen(sends.get(ch.key)))
    .map((ch) => ({ kind: FINDER_BUS[ch.type], name: ch.name, now: `${formatDB(sends.get(ch.key).level)} dB into ${into.name}`, go: () => goToStrip(ch) }));
}
