/* The picture of one unit with its lamps, displays and sockets, as a card. */

function hardwareUnits() {
  return (state.devices || []).filter((d) => d.status !== "absent" && rigPhoto(d));
}
function hardwareField(o) {
  const faces = [["", "Front"], ["back", "Back"], ["both", "Front and back"]];
  return `<label class="field"><span>Device</span><select data-dopt="unit"><option value="">The first one</option>`
    + hardwareUnits().map((d) => `<option value="${esc(d.id)}"${d.id === o.unit ? " selected" : ""}>${esc(d.name)}</option>`).join("")
    + `</select></label><label class="field"><span>Side</span><select data-dopt="side">`
    + faces.map(([v, n]) => `<option value="${v}"${v === (o.side || "") ? " selected" : ""}>${n}</option>`).join("") + "</select></label>";
}
function mountHardware(host, o) {
  let shape = null, screens = [], lamps = [], marks = [], id = null, marksAt = 0;
  host.addEventListener("click", () => {
    if (id && !isEmbedded() && document.body.dataset.dashEdit !== "1") openDevice(id);
  });
  function build() {
    const units = hardwareUnits(), device = o.unit ? units.find((d) => d.id === o.unit) : units[0];
    const next = JSON.stringify([device?.id, device?.online, Object.keys(RIG_PANELS)]);
    if (next === shape) return;
    shape = next;
    id = device?.id || null;
    screens = [];
    if (!device) { host.innerHTML = '<p class="empty">This device is not connected.</p>'; lamps = marks = []; return; }
    const box = document.createElement("div");
    box.className = "hardware-card";
    box.dataset.online = device.online ? "1" : "0";
    for (const face of o.side === "both" ? ["front", "back"] : [o.side || "front"]) {
      box.append(rigPanel(rigPhoto(device), face, device, madiUnitByID(device.id), screens));
    }
    box.style.setProperty("--faces", box.children.length);
    for (const img of $$("img", box)) {
      // The whole unit is shown, whatever shape the card has.
      img.addEventListener("load", () => img.parentElement.style.setProperty("--shape", img.naturalWidth / img.naturalHeight));
    }
    host.replaceChildren(box);
    lamps = $$(".rig-led[data-lamp]", box);
    marks = $$(".rig-port", box);
  }
  const update = (now) => {
    if (textFrame) build();
    paintRigScreens(now, screens);
    if (lamps.length) updatePanelLamps(lamps);
    if (marks.length && now - marksAt > 500) { marksAt = now; refreshRigMarks(marks); }
  };
  update.everyFrame = true;
  return update;
}
