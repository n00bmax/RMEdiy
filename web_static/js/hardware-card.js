/* The picture of one unit with its lamps, displays and sockets, as a card. */

function hardwareUnits() {
  return (state.devices || []).filter((d) => d.status !== "absent" && rigPhoto(d));
}
function hardwareField(o) {
  const faces = [["", "Front"], ["back", "Back"], ["both", "Front and back"]];
  return `<label class="field"><span>Device</span><select data-dopt="unit"><option value="">The first one</option>`
    + hardwareUnits().map((d) => `<option value="${esc(d.id)}"${d.id === o.unit ? " selected" : ""}>${esc(d.name)}</option>`).join("")
    + `</select></label><label class="field"><span>Side</span><select data-dopt="side">`
    + faces.map(([v, n]) => `<option value="${v}"${v === (o.side || "") ? " selected" : ""}>${n}</option>`).join("") + "</select></label>" + hardwareFeedField(o);
}
const hardwareUnit = (o) => (o.unit ? hardwareUnits().find((d) => d.id === o.unit) : hardwareUnits()[0]);
const feedField = ([id, name]) => `<label class="field"><span>${esc(name)} is fed by</span><select data-adi-feed="adi:${id}"><option value="">Not chosen</option>`
  + overviewMonitor.feeds().map((f) => `<option value="${esc(f.id)}"${f.id === overviewMonitor.chosenFeed(`adi:${id}`) ? " selected" : ""}>${esc(f.name)}</option>`).join("") + "</select></label>";
/* Wired once for the whole page: the choice stands on the card and in its options. */
function wireFeedFields() {
  document.addEventListener("change", (event) => {
    const field = event.target.closest?.("[data-adi-feed]");
    if (field) overviewMonitor.setFeed(field.dataset.adiFeed, field.value);
  });
}
/* What feeds an ADI-2 is the same choice as on the Overview, for the whole browser. */
function hardwareFeedField(o) {
  if (hardwareUnit(o)?.kind !== "adi2") return "";
  return adi2Outputs().map(feedField).join("") + '<p class="hint">The ADI-2 sends no levels, so its display shows what is measured on the TotalMix channel you name here.</p>';
}
function mountHardware(host, o) {
  let shape = null, screens = [], lamps = [], marks = [], id = null, marksAt = 0, lampsAt = 0, note = null;
  host.addEventListener("click", (event) => {
    if (event.target.closest(".hardware-feed")) return;
    if (id && !isEmbedded() && document.body.dataset.dashEdit !== "1") openDevice(id);
  });
  function build() {
    const device = hardwareUnit(o);
    const next = JSON.stringify([device?.id, device?.online, Object.keys(RIG_PANELS)]);
    if (next === shape) return;
    shape = next;
    id = device?.id || null;
    screens = [];
    if (!device) { note = null; host.innerHTML = '<p class="empty">This device is not connected.</p>'; lamps = marks = []; return; }
    const box = document.createElement("div");
    box.className = "hardware-card";
    box.dataset.online = device.online ? "1" : "0";
    for (const face of o.side === "both" ? ["front", "back"] : [o.side || "front"]) {
      box.append(rigPanel(rigPhoto(device), face, device, madiUnitByID(device.id), screens));
    }
    box.style.setProperty("--faces", o.side === "both" ? 2 : 1);
    for (const img of $$("img", box)) {
      // The whole unit is shown, whatever shape the card has.
      img.addEventListener("load", () => img.parentElement.style.setProperty("--shape", img.naturalWidth / img.naturalHeight));
    }
    note = null;
    if (device.kind === "adi2" && o.side !== "back") {
      note = document.createElement("div");
      note.className = "hardware-feed";
      box.dataset.feed = "1";
      note.innerHTML = '<div></div><p class="hint"></p>';
      box.append(note);
    }
    host.replaceChildren(box);
    lamps = $$(".rig-led[data-lamp]", box);
    marks = $$(".rig-port", box);
  }
  // The list is left alone while it is open.
  let feedShown = "";
  function updateFeed() {
    const field = adi2Fed(), sig = JSON.stringify([field, overviewMonitor.chosenFeed(`adi:${field[0]}`), overviewMonitor.feeds().map((f) => [f.id, f.name])]);
    if (!note.contains(document.activeElement) && (sig !== feedShown || !note.firstElementChild.childElementCount)) {
      feedShown = sig;
      note.firstElementChild.innerHTML = feedField(field);
    }
    const says = adi2SourceNote();
    setText(note.lastElementChild, says);
    if (note.title !== says) note.title = says;   // a low card has no room for the line
  }
  const update = (now) => {
    if (textFrame) {
      build();
      if (note) updateFeed();
    }
    paintRigScreens(now, screens);
    if (lamps.length && now - lampsAt >= 45) { lampsAt = now; updatePanelLamps(lamps); }
    if (marks.length && now - marksAt > 500) { marksAt = now; refreshRigMarks(marks); }
  };
  update.everyFrame = true;
  return update;
}
