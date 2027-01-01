/* The Hardware page's views: every reading, the units as they sit in a rack, what is
 * connected to what with the clock each one runs on, and the units' block diagrams. */
const RIG_VIEW_KEY = "rmediy.rigView";
const RIG_VIEWS = ["details", "rack", "connections", "diagrams"];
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
  unit.dataset.unit = rigPhoto(device)?.slug || device.id;
  unit.tabIndex = 0;
  unit.innerHTML = `<header><h3>${esc(device.name || device.model)}</h3>`
    + `<span class="hint">${device.online ? "answering" : "not answering"}</span></header>`;
  const photo = rigPhoto(device);
  if (photo) unit.append(rigPanel(photo, "front", device, madi));
  unit.insertAdjacentHTML("beforeend", `<dl>${rigClockRows(device, madi).map(([name, value, tone]) =>
    `<dt>${esc(name)}</dt><dd${tone ? ` data-tone="${esc(tone)}"` : ""}>${esc(value ?? "--")}</dd>`).join("")}</dl>`);
  return unit;
}
/* A link names what carries it and how RMEdiy knows about it. */
function rigWire(label, tone, known = "detected") {
  const wire = document.createElement("div");
  wire.className = "rig-wire";
  if (tone) wire.dataset.tone = tone;
  wire.innerHTML = `<span>${esc(label)}<small>${esc(known)}</small></span>`;
  return wire;
}
/* Converters that answer on one port share one MADI stream, so they sit on one
 * line, one after the other. The server works out which comes first by timing;
 * an order the user has set wins over that. Every view follows it. */
const MADI_ORDER_KEY = "rmediy.madiOrder";
function madiOrder() {
  try { return JSON.parse(localStorage.getItem(MADI_ORDER_KEY)) || []; } catch { return []; }
}
function setMadiOrder(ids) {
  try { localStorage.setItem(MADI_ORDER_KEY, JSON.stringify(ids)); } catch { /* private mode */ }
}
function inMadiOrder(converters, scanFor) {
  const own = madiOrder();
  const place = (c) => (own.includes(c.id) ? own.indexOf(c.id) : own.length + (scanFor(c)?.line_position || 0));
  return [...converters].sort((a, b) => place(a) - place(b));
}
function swapMadi(converters, i) {
  const ids = converters.map((c) => c.id);
  [ids[i], ids[i + 1]] = [ids[i + 1], ids[i]];
  setMadiOrder([...madiOrder().filter((id) => !ids.includes(id)), ...ids]);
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
  units.forEach(({ conv, scan, link }, i) => {
    if (i) {
      const joint = document.createElement("div");
      joint.className = "rig-joint";
      if (link[2]) joint.dataset.tone = link[2];
      const own = madiOrder();
      const known = [units[i - 1], units[i]].every((u) => own.includes(u.conv.id)) ? "order set by you"
        : units[i].scan?.line_position ? "order measured" : "order not known";
      joint.innerHTML = `<span>MADI<small>${known}</small></span><button type="button" class="chip" title="Swap these two, to match your cables">Swap</button>`;
      joint.querySelector("button").addEventListener("click", () => swapMadi(units.map((u) => u.conv), i - 1));
      chain.append(joint);
    }
    chain.append(rigUnit(conv, scan));
  });
  return chain;
}
/* A MADI cable carries one direction, so units that answer over MADI are on a
 * loop: out of the interface, through each of them and back into its input. */
function rigLoop(tone, back) {
  const loop = document.createElement("div");
  loop.className = "rig-loop";
  if (tone) loop.dataset.tone = tone;
  loop.innerHTML = `<span>MADI out<small>detected</small></span><span>MADI in</span>`;
  const home = document.createElement("div");
  home.className = "rig-back";
  home.innerHTML = `<span>MADI in, back to ${esc(back)}</span>`;
  return { loop, home };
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
    const chains = madiLines(converters);
    for (const units of chains) {
      const [over, , tone] = units[0].link;
      if (over !== "MADI") { far.append(rigWire(over, tone), rigDaisy(units)); continue; }
      const { loop, home } = rigLoop(tone, device?.name || "the interface");
      far.append(loop, rigDaisy(units), home);
    }
    // One loop joins the interface by itself; more than one share an upright.
    far.dataset.upright = chains.length > 1 || chains[0]?.[0].link[0] !== "MADI" ? "1" : "0";
    if (converters.length) line.append(far);
    lines.append(line);
  }
  map.append(computer, lines);
  const note = document.createElement("p");
  note.className = "hint";
  const shared = branches.flatMap((b) => madiLines(b.converters)).filter((units) => units.length > 1);
  if (shared.length) {
    const own = madiOrder();
    const from = shared.every((units) => units.every((u) => own.includes(u.conv.id))) ? "The order is yours."
      : shared.every((units) => units.every((u) => u.scan.line_position))
        ? "The order was measured by timing their answers, not reported by the units."
        : "Their order is not known.";
    note.textContent = `Converters on the same port are on one MADI line, one after the other. ${from} Use Swap if your cables run the other way.`;
    map.append(note);
  }
  return map;
}
function showRigView() {
  const view = rigView();
  for (const button of $$("#rig-view button")) button.classList.toggle("is-active", button.dataset.view === view);
  for (const id of ["#rig-face", "#rig-conns"]) $(id).hidden = view === "connections" || view === "diagrams";
}
function setRigView(view) {
  try { localStorage.setItem(RIG_VIEW_KEY, view); } catch { /* private mode */ }
  showRigView();
}
function wireRigViews() {
  for (const button of $$("#rig-view button")) {
    button.addEventListener("click", () => {
      state.rigPort = null;
      setRigView(button.dataset.view);
      renderRig();
    });
  }
  showRigView();
}
