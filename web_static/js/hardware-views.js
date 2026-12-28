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
    for (const { conv, scan, link } of converters) far.append(rigWire(link[0], link[2]), rigUnit(conv, scan));
    if (converters.length) line.append(far);
    lines.append(line);
  }
  map.append(computer, lines);
  const note = document.createElement("p");
  note.className = "hint";
  note.textContent = "Converters are shown at the interface they answer through. The order of the MADI cables is not reported.";
  map.append(note);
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
