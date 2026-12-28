/* The Hardware page's three views: every reading, the units as they sit in a
 * rack, and what is connected to what with the clock each one runs on. */
const RIG_VIEW_KEY = "rmediy.rigView";
const RIG_VIEWS = ["details", "rack", "connections"];
function rigView() {
  try {
    const saved = localStorage.getItem(RIG_VIEW_KEY);
    return RIG_VIEWS.includes(saved) ? saved : "details";
  } catch { return "details"; }
}
/* What bears on whether two units play together. */
const RIG_CLOCK_FACTS = /^(clock|aes in|spdif in|madi input|madi block|active input|format|lock)\b/i;
function rigClockRows(device, madi) {
  const rows = rigFacts(device, madi).filter(([name]) => RIG_CLOCK_FACTS.test(name));
  if (!rows.some(([name]) => /^clock/i.test(name))) rows.unshift(["clock", "not reported"]);
  return rows;
}
function rigUnit(device, madi) {
  const unit = document.createElement("article");
  unit.className = "rig-unit";
  unit.dataset.online = device.online ? "1" : "0";
  unit.innerHTML = `<header><h3>${esc(device.name || device.model)}</h3>`
    + `<span class="hint">${device.online ? "answering" : "not answering"}</span></header>`;
  const photo = rigPhoto(device);
  if (photo) unit.append(rigPanel(photo, "front", device, madi));
  unit.insertAdjacentHTML("beforeend", `<dl>${rigClockRows(device, madi).map(([name, value, tone]) =>
    `<dt>${esc(name)}</dt><dd${tone ? ` data-tone="${esc(tone)}"` : ""}>${esc(value ?? "--")}</dd>`).join("")}</dl>`);
  return unit;
}
function rigWire(label, tone) {
  const wire = document.createElement("div");
  wire.className = "rig-wire";
  if (tone) wire.dataset.tone = tone;
  wire.innerHTML = `<span>${esc(label)}</span>`;
  return wire;
}
/* Converters that answer on one port share one MADI stream, so they sit on one
 * line, one after the other. Which comes first is not reported: the user puts
 * them in order, and every view follows it. */
const MADI_ORDER_KEY = "rmediy.madiOrder";
function madiOrder() {
  try { return JSON.parse(localStorage.getItem(MADI_ORDER_KEY)) || []; } catch { return []; }
}
function inMadiOrder(converters) {
  const order = madiOrder();
  const place = (c) => (order.includes(c.id) ? order.indexOf(c.id) : order.length);
  return [...converters].sort((a, b) => place(a) - place(b));
}
function swapMadi(converters, i) {
  const ids = converters.map((c) => c.id);
  [ids[i], ids[i + 1]] = [ids[i + 1], ids[i]];
  try { localStorage.setItem(MADI_ORDER_KEY, JSON.stringify([...madiOrder().filter((id) => !ids.includes(id)), ...ids])); } catch { /* private mode */ }
  renderRig();
}
function madiLines(converters) {
  const lines = new Map();
  for (const c of converters) {
    // Two units on a DIN port may hang off a MIDI thru box, side by side.
    const port = c.link[0] === "MADI" && c.scan?.port_name || c.conv.id;
    lines.set(port, [...(lines.get(port) || []), c]);
  }
  return [...lines.values()];
}
function rigDaisy(units) {
  const chain = document.createElement("div");
  chain.className = "rig-daisy";
  units.forEach(({ conv, scan }, i) => {
    if (i) {
      const joint = document.createElement("div");
      joint.className = "rig-joint";
      joint.innerHTML = `<span>MADI</span><button type="button" class="chip" title="Swap these two, to match your cables">Swap</button>`;
      joint.querySelector("button").addEventListener("click", () => swapMadi(units.map((u) => u.conv), i - 1));
      chain.append(joint);
    }
    chain.append(rigUnit(conv, scan));
  });
  return chain;
}
/* One line per device on this computer, and what hangs off it to its right. */
function rigConnections(branches) {
  const map = document.createElement("div");
  map.className = "rig-map";
  const computer = document.createElement("article");
  computer.className = "rig-unit rig-unit--host";
  computer.innerHTML = `<header><h3>Computer</h3></header><p class="hint">RMEdiy at ${esc(location.host)}</p>`;
  const lines = document.createElement("div");
  lines.className = "rig-lines";
  for (const { device, converters } of branches) {
    const line = document.createElement("div");
    line.className = "rig-line";
    if (device) line.append(rigWire("USB", device.online ? "live" : "dead"), rigUnit(device, null));
    const far = document.createElement("div");
    far.className = "rig-far";
    for (const units of madiLines(converters)) far.append(rigWire(units[0].link[0], units[0].link[2]), rigDaisy(units));
    if (converters.length) line.append(far);
    lines.append(line);
  }
  map.append(computer, lines);
  const note = document.createElement("p");
  note.className = "hint";
  note.textContent = "Converters that answer on the same port are on the same MADI line, one after the other. Which one comes first is not reported: use Swap to match your cables.";
  if (branches.some((b) => madiLines(b.converters).some((units) => units.length > 1))) map.append(note);
  return map;
}
function showRigView() {
  const view = rigView();
  for (const button of $$("#rig-view button")) button.classList.toggle("is-active", button.dataset.view === view);
  for (const id of ["#rig-face", "#rig-conns"]) $(id).hidden = view === "connections";
}
function wireRigViews() {
  for (const button of $$("#rig-view button")) {
    button.addEventListener("click", () => {
      try { localStorage.setItem(RIG_VIEW_KEY, button.dataset.view); } catch { /* private mode */ }
      state.rigPort = null;
      showRigView();
      renderRig();
    });
  }
  showRigView();
}
