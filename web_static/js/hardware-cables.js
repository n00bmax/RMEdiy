/* Cables the user has noted, and lighting the path to a unit.
 *
 * No device reports what is plugged into it. A noted cable is therefore always
 * shown as noted, in a colour of its own, and never replaces a reading. */
let rigCables = [];
const cableUnits = () => (state.devices || []).flatMap((device) => {
  const slug = rigPhoto(device)?.slug;
  return slug && RIG_PORTS[slug] ? [{ slug, name: device.name || device.model }] : [];
});
const cableSocket = (end) => (RIG_PORTS[end.unit] || []).find((p) => p.id === end.socket);
function cableEndName(end) {
  if (end.name) return end.name;
  const unit = cableUnits().find((u) => u.slug === end.unit)?.name || end.unit;
  return `${unit} · ${cableSocket(end)?.label || end.socket}`;
}
const cablesAt = (slug, portID) => rigCables.flatMap(({ from, to }) => [
  ...(from.unit === slug && from.socket === portID ? [`to ${cableEndName(to)}`] : []),
  ...(to.unit === slug && to.socket === portID ? [`from ${cableEndName(from)}`] : []),
]);
/* A socket's mark: what is known about it, or else that a cable was noted. */
function rigMark(slug, port, device, madi) {
  const got = rigPortState(slug, port, device, madi);
  return got.state === "unknown" && cablesAt(slug, port.id).length
    ? { state: "noted", why: "no reading for this socket" } : got;
}
function cableNotes(slug, portID) {
  const at = cablesAt(slug, portID);
  if (!at.length) return null;
  const box = document.createElement("div");
  box.className = "rig-portsrc rig-noted";
  box.innerHTML = `<h5>Cable, noted by you</h5>${at.map((text) => `<p>${esc(text)}</p>`).join("")}`;
  return box;
}
/* What the receiving unit says about the socket the cable ends in. */
function cableReading({ to }) {
  const port = to.unit && cableSocket(to);
  const got = port ? rigPortState(to.unit, port, rigDeviceFor(to.unit), rigScanFor(to.unit)) : null;
  return got && got.state !== "unknown" ? got.why : "";
}
function paintCables() {
  $("#rig-cables").hidden = rigView() !== "connections";
  const rows = rigCables.map((c, i) => `<tr data-cable="${i}" tabindex="0"><td>${esc(cableEndName(c.from))}</td>`
    + `<td>${esc(cableEndName(c.to))}</td><td>${esc(cableReading(c)) || "not reported"}</td>`
    + `<td><button type="button" class="chip" data-cable-remove="${i}">Remove</button></td></tr>`).join("");
  const html = rows ? `<tr><th>From</th><th>To</th><th>Reported where it ends</th><th></th></tr>${rows}` : "";
  const table = $("#rig-cable-list");
  // Rebuilt only when it says something else, so a button keeps the focus.
  if (table.dataset.html !== html) { table.dataset.html = html; table.innerHTML = html; }
  for (const end of ["from", "to"]) fillCableUnits(end);
}
/* The unit list, then that unit's sockets, or a name for anything else. */
function fillCableUnits(end) {
  const unit = $(`#cable-${end}-unit`);
  const options = cableUnits().map((u) => `<option value="${esc(u.slug)}">${esc(u.name)}</option>`).join("")
    + `<option value="">Something else</option>`;
  if (unit.dataset.html !== options) {
    const keep = unit.value;
    unit.dataset.html = options;
    unit.innerHTML = options;
    if (keep) unit.value = keep;
    fillCableSockets(end);
  }
}
function fillCableSockets(end) {
  const slug = $(`#cable-${end}-unit`).value;
  const socket = $(`#cable-${end}-socket`);
  const name = $(`#cable-${end}-name`);
  socket.hidden = !slug;
  name.hidden = !!slug;
  // The direction is in the name on the panel where a socket has only one.
  const wrong = end === "from" ? /\bIN\b/i : /\bOUT\b/i;
  socket.innerHTML = (RIG_PORTS[slug] || [])
    .filter((p) => !/^(power|word-term)/.test(p.id) && !(wrong.test(p.label) && !/I\/O/.test(p.label)))
    .map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join("");
}
function cableEndChosen(end) {
  const unit = $(`#cable-${end}-unit`).value;
  return unit ? { unit, socket: $(`#cable-${end}-socket`).value } : { name: $(`#cable-${end}-name`).value.trim() };
}
function setCables(cables) { rigCables = cables; }
async function saveCables(cables) {
  try {
    setCables((await request("/api/cables", { method: "PUT", body: JSON.stringify({ cables }) })).cables);
    renderRig();
  } catch (err) { notify(`Not saved: ${err.message}`, "error"); }
}
async function loadCables() {
  try { setCables((await request("/api/cables")).cables || []); } catch { /* the rest of the page still works */ }
}
function addCable() {
  const cable = { from: cableEndChosen("from"), to: cableEndChosen("to") };
  if ([cable.from, cable.to].some((e) => !e.name && !e.socket)) { notify("Choose a socket or type a name for both ends", "error"); return; }
  if (JSON.stringify(cable.from) === JSON.stringify(cable.to)) { notify("Both ends are the same socket", "error"); return; }
  for (const end of ["from", "to"]) $(`#cable-${end}-name`).value = "";
  saveCables([...rigCables, cable]);
}
/* Pointing at a unit lights everything between it and the computer; pointing at
 * a noted cable lights the two units it joins. */
function rigPathTo(unit) {
  const chain = unit.closest(".rig-daisy");
  const line = unit.closest(".rig-line");
  const path = [unit, $(".rig-unit--host")];
  if (line) path.push(...[...line.children].filter((el) => el.matches(".rig-wire, .rig-unit")));
  if (chain) {
    for (let el = unit.previousElementSibling; el; el = el.previousElementSibling) path.push(el);
    path.push(chain.previousElementSibling);
  }
  return path;
}
function lightRigPath(target) {
  const map = $(".rig-map");
  if (!map) return;
  for (const el of map.querySelectorAll("[data-path]")) delete el.dataset.path;
  const cable = rigCables[target?.closest?.("[data-cable]")?.dataset.cable];
  const unit = target?.closest?.(".rig-map .rig-unit");
  const path = cable ? [cable.from, cable.to].map((e) => e.unit && map.querySelector(`[data-unit="${e.unit}"]`)) : unit ? rigPathTo(unit) : [];
  const lit = path.filter(Boolean);
  for (const el of lit) el.dataset.path = cable ? "noted" : "1";
  map.dataset.tracing = lit.length ? "1" : "0";
}
function wireCables() {
  for (const end of ["from", "to"]) $(`#cable-${end}-unit`).addEventListener("change", () => fillCableSockets(end));
  $("#cable-add").addEventListener("click", addCable);
  const page = $("#hardware");
  page.addEventListener("click", (event) => {
    const at = event.target.closest?.("[data-cable-remove]")?.dataset.cableRemove;
    if (at !== undefined) saveCables(rigCables.filter((_, i) => i !== Number(at)));
  });
  for (const type of ["pointerover", "focusin"]) page.addEventListener(type, (event) => lightRigPath(event.target));
  page.addEventListener("pointerleave", () => lightRigPath(null));
  loadCables();
}
