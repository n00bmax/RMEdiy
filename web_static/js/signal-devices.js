/* Which devices the lists of active signals show.
 *
 * The devices left out are kept, not the ones shown, so a converter connected
 * later appears by itself. A chosen set of channels goes before this. */
const signalDeviceOf = (ch) => (ch.bus === "madi" ? `madi-${ch.key.split("/").slice(1, 3).join("-")}` : "totalmix");

function signalSource() {
  const hidden = meterOpts.signalHide;
  const all = allChannels();
  return hidden.length ? all.filter((ch) => !hidden.includes(signalDeviceOf(ch))) : all;
}
/* On the Overview, Inputs and Outputs mean those of every device. */
function signalMatches(ch, bus, now) {
  if (ch.bus === "madi" && (bus === "in" || bus === "out")) {
    return ch.type === (bus === "in" ? "input" : "output") && meterValues(ch.key).length > 0;
  }
  return dashBusMatch(ch, bus, now);
}
/* The heading over a channel's rows in the list. */
function signalHeading(ch) {
  if (ch.bus !== "madi") return busLabel(ch.bus);
  const unit = madiUnitFor(ch.key.split("/").slice(1, 3).join("/"));
  return `${unit?.model || "Converter"} ${ch.type}s`;
}
/* Under a heading with the unit's name, a row does not repeat it. */
function signalRowName(ch) {
  const unit = ch.bus === "madi" && madiUnitFor(ch.key.split("/").slice(1, 3).join("/"));
  return unit && ch.name.startsWith(`${unit.model} `) ? ch.name.slice(unit.model.length + 1) : shortName(ch);
}
function signalDevices() {
  const metered = new Set(allChannels().map(signalDeviceOf));
  return (state.devices || []).filter((d) => d.status !== "absent").map((d) => {
    const id = d.kind === "totalmix" ? "totalmix" : d.id;
    return { id, name: d.name, levels: d.kind === "totalmix" || metered.has(id) };
  });
}
function signalDevicesMarkup() {
  return `<strong>Show signals of</strong>${signalDevices().map((d) => `<label class="signal-device"><input type="checkbox" value="${
    esc(d.id)}"${d.levels && !meterOpts.signalHide.includes(d.id) ? " checked" : ""}${d.levels ? "" : " disabled"}> <span>${
    esc(d.name)}${d.levels ? "" : ' <small>sends no level</small>'}</span></label>`).join("")}`;
}
function setSignalDevice(id, shown) {
  meterOpts.signalHide = meterOpts.signalHide.filter((x) => x !== id).concat(shown ? [] : [id]);
  saveMeterOpts();
  signalChanged();
  markSignalDevices();
}
function markSignalDevices() {
  $("#signal-devices").dataset.on = meterOpts.signalHide.length ? "1" : "";
}
function wireSignalDevices() {
  const menu = $("#signal-device-menu");
  $("#signal-devices").addEventListener("click", (event) => {
    menu.innerHTML = signalDevicesMarkup();
    openMenuAt(menu, event.currentTarget);
  });
  menu.addEventListener("change", (event) => setSignalDevice(event.target.value, event.target.checked));
  markSignalDevices();
}
