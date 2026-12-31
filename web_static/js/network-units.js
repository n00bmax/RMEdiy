/* The converters that are read over the network. The server sends what each one reports, in
 * the form the MADI converters have, and the settings that can be changed. */
const netUnitByID = (id) => (state.network || []).find((u) => u.id === id) || null;
const netFacts = (unit) => (unit?.report?.facts || []).map((f) => [f.name, f.value, f.state]);

function networkBlocks(device) {
  const unit = netUnitByID(device.id);
  if (!unit?.report) return [];
  const blocks = [devBlock("Reported state", netFacts(unit).map((f) => devField(f[0], f[1], f[2])).join("")
    + (unit.report.lamps || []).map((l) =>
      devField(l.name, l.on.map((on) => (on ? "on" : "off")).join(" / "), l.on.every(Boolean) ? "good" : "bad")).join(""))];
  const report = madiReportHTML(unit.report);
  if (report) blocks.push(`<div class="dev-block dev-block--wide">${report}</div>`);
  const groups = new Map();
  for (const s of unit.settings) groups.set(s.group, [...(groups.get(s.group) || []), s]);
  for (const [name, list] of groups) {
    blocks.push(devBlock(name, list.map((s) => netField(s, unit.online)).join("")));
  }
  return blocks;
}
function netField(s, online) {
  const at = `data-net="${esc(s.path)}" aria-label="${esc(s.name)}"${online ? "" : " disabled"}`;
  let control;
  if (s.kind === "switch") {
    control = `<button type="button" class="chip${s.value ? " is-on" : ""}" ${at} aria-pressed="${Boolean(s.value)}">${s.value ? "On" : "Off"}</button>`;
  } else if (s.kind === "choice") {
    // A value the list does not have is shown, or the box would name another one.
    const known = s.choices.includes(s.value) ? s.choices : [s.value, ...s.choices];
    control = `<select ${at}>${known.map((c) =>
      `<option value="${esc(JSON.stringify(c))}"${c === s.value ? " selected" : ""}>${esc(`${c}${s.unit ? ` ${s.unit}` : ""}`)}</option>`).join("")}</select>`;
  } else if (s.kind === "number") {
    control = `<input type="number" ${at} min="${s.min ?? 0}" max="${s.max ?? 0}" step="0.5" value="${esc(s.value)}">`;
  } else {
    control = `<input type="text" ${at} maxlength="63" value="${esc(s.value)}">`;
  }
  return `<div class="dev-field"><span>${esc(s.name)}${s.kind === "number" && s.unit ? `, ${s.unit}` : ""}</span>${control}</div>`;
}
async function sendNetSetting(el) {
  const unit = netUnitByID(state.deviceId);
  const s = unit?.settings.find((one) => one.path === el.dataset.net);
  if (!s) return;
  let value = el.value;
  if (s.kind === "switch") value = !s.value;
  if (s.kind === "choice") value = JSON.parse(el.value);
  if (s.kind === "number") value = el.value === "" ? NaN : Number(el.value);
  const back = () => { redrawNetUnit(); };
  if (Number.isNaN(value)) { back(); return; }
  if (s.kind === "number" && !riseAllowed(`${unit.id}/${s.path}`, s.value, value, s.min)) { back(); return; }
  // Turning 48 V off, or a clock back, needs no question of its own.
  if (s.confirm && value !== false && !await askYes(s.confirm, "Change", { danger: true })) { back(); return; }
  try {
    await request(`/api/network/units/${encodeURIComponent(unit.id)}`,
      { method: "PUT", body: JSON.stringify({ path: s.path, value }) });
    s.value = value;
  } catch (err) { notify(`${s.name}: ${err.message}`, "error"); }
  back();
}
function redrawNetUnit() {
  if (netUnitByID(state.deviceId)) $("#device-detail").dataset.net = "";
  if (state.view === "device") renderDevice();
}
/* True when the page already shows this, or somebody is typing in it. */
function netUnitDrawn(host, device) {
  const now = JSON.stringify([device, netUnitByID(device.id)]);
  const typing = document.activeElement?.closest?.("#device-detail [data-net]")?.matches("input, select");
  if (host.dataset.net && (host.dataset.net === now || typing)) return true;
  host.dataset.net = now;
  return false;
}
function wireNetworkUnits() {
  const host = $("#device-detail");
  host.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-net]");
    if (button) sendNetSetting(button);
  });
  host.addEventListener("change", (event) => {
    if (event.target.matches("input[data-net], select[data-net]")) { event.target.blur(); sendNetSetting(event.target); }
  });
}
