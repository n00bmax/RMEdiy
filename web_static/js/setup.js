/* The Setup page. */

/* The config's `totalmix` key is a list - one entry per mixer host - but the
 * setup form only edits the first. A form field named `totalmix.port` has to
 * land on `totalmix[0].port`, or the value is written onto the array object
 * itself and silently thrown away by JSON.stringify. */
function resolveConfigPath(target, path) {
  const parts = path.split(".");
  if (parts[0] === "totalmix" && Array.isArray(target.totalmix)) {
    if (!target.totalmix.length) target.totalmix.push({});
    parts.splice(1, 0, "0");
  }
  return parts;
}
function getConfigValue(target, path) {
  let node = target;
  for (const part of resolveConfigPath(target, path)) {
    if (node === undefined || node === null) return undefined;
    node = node[part];
  }
  return node;
}
function setConfigValue(target, path, value) {
  const parts = resolveConfigPath(target, path);
  let node = target;
  for (const part of parts.slice(0, -1)) {
    node[part] = node[part] ?? {};
    node = node[part];
  }
  node[parts.at(-1)] = value;
}
async function loadConfig() {
  try {
    const config = await request("/api/config");
    $("#config-editor").value = JSON.stringify(config, null, 2);
    for (const field of $$("#setup-form [name]")) {
      const value = getConfigValue(config, field.name);
      if (value === undefined || value === null) continue;
      field.value = typeof value === "boolean" ? String(value) : value;
    }
    showClassicNote();
    await loadMIDIPorts();
  } catch (err) { notify(`Config: ${err.message}`, "error"); }
}
function showClassicNote() {
  $("#classic-note").hidden = $('[name="totalmix.mode"]').value !== "classic";
}
async function loadMIDIPorts() {
  try {
    const ports = await request("/api/midi/ports");
    fillPortSelect('[name="device.midi_port_in"]', ports.inputs, ports.active?.midi_port_in);
    fillPortSelect('[name="device.midi_port_out"]', ports.outputs, ports.active?.midi_port_out);
    const found = ports.discovery?.found;
    $("#discover-note").textContent = found
      ? `${ports.discovery.model} via ${ports.discovery.method}`
      : ports.discovery?.detail || "no detection run yet";
  } catch (err) { $("#discover-note").textContent = err.message; }
}
function fillPortSelect(selector, ports, active) {
  let field = $(selector);
  if (!field || !Array.isArray(ports)) return;
  if (field.tagName !== "SELECT") {
    const select = document.createElement("select");
    select.name = field.name;
    field.replaceWith(select);
    field = select;
  }
  field.innerHTML = [`<option value="-1">Auto detect</option>`]
    .concat(ports.map((p) => `<option value="${p.number}">${esc(p.name.replace(/(\d) \d+$/, "$1"))}${p.match ? " \u00b7 ADI-2" : ""}</option>`))
    .join("");
  field.value = String(active ?? -1);
}
/* Settings that are rarely touched stay out of the way until asked for. They are
 * saved with the rest either way. */
function showSetupAdvanced(on) {
  const button = $("#setup-advanced");
  $("#setup-form").dataset.advanced = on ? "1" : "0";
  button.setAttribute("aria-pressed", String(on));
  button.classList.toggle("is-on", on);
}
function wireSetupAdvanced() {
  const button = $("#setup-advanced");
  showSetupAdvanced(savedChoice("rmediy.setupAdvanced") === "1");
  button.addEventListener("click", () => {
    const on = button.getAttribute("aria-pressed") !== "true";
    saveChoice("rmediy.setupAdvanced", on ? "1" : "");
    showSetupAdvanced(on);
  });
}
async function saveConfig(event) {
  event.preventDefault();
  try {
    const base = JSON.parse($("#config-editor").value || "{}");
    for (const field of $$("#setup-form [name]")) {
      let value = field.value;
      const current = getConfigValue(base, field.name);

      if (value === "true" || value === "false") {
        value = value === "true";
      } else if (typeof current === "number" || field.type === "number") {
        // An empty box means "leave it alone", not "set it to zero", and a
        // select hands back a string even when the config wants a number.
        if (value === "") continue;
        const n = Number(value);
        if (!Number.isFinite(n)) continue;
        value = n;
      } else if (typeof current === "boolean") {
        value = value === "true" || value === "1";
      }
      setConfigValue(base, field.name, value);
    }
    const saved = await request("/api/config", { method: "PUT", body: JSON.stringify(base) });
    $("#config-editor").value = JSON.stringify(saved.config, null, 2);
    $("#save-note").textContent = "Saved. Restart for MIDI, OSC and port changes.";
    notify("Config saved");
  } catch (err) { notify(`Save failed: ${err.message}`, "error"); }
}
