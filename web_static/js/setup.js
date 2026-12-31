/* The Setup page. */

/* The config's `totalmix` key is a list - one entry per mixer host - but the
 * setup form only edits the first. A form field named `totalmix.port` has to
 * land on `totalmix[0].port`, or the value is written onto the array object
 * itself and silently thrown away by JSON.stringify. */
function resolveConfigPath(target, path) {
  const parts = path.split(".");
  if (parts[0] === "totalmix" && Array.isArray(target.totalmix)) {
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
// The JSON editor and the form overlap. Merge only fields the user edited,
// and refuse conflicting edits instead of silently choosing a winner.
function mergeConfigFields(base, original, fields, rawEditor = true) {
  if (!base || typeof base !== "object" || Array.isArray(base)) throw new Error("Expected a JSON object");
  for (const field of fields) {
    const before = getConfigValue(original, field.name);
    const raw = getConfigValue(base, field.name);
    let value = field.value;
    if (field.dataset?.list !== undefined) {
      value = listOf(field.value);
      if (JSON.stringify(value) === JSON.stringify(before || [])) continue;
      if (JSON.stringify(raw || []) !== JSON.stringify(before || [])) throw new Error(`${field.name} was changed elsewhere too. Reload and check it before saving.`);
      setConfigValue(base, field.name, value);
      continue;
    }
    if (typeof before === "number" || field.type === "number") {
      if (value === "") continue;
      value = Number(value);
      if (!Number.isFinite(value)) throw new Error(`Invalid number for ${field.name}`);
    } else if (typeof before === "boolean" || (field.tagName === "SELECT" && /^(true|false)$/.test(value))) {
      value = value === "true" || value === "1";
    }
    if (value === before) continue;
    if (raw !== before && raw !== value) {
      throw new Error(rawEditor ? `${field.name} differs in the form and raw JSON. Make them match before saving.`
        : `${field.name} changed on the server. Reload and check it before saving.`);
    }
    setConfigValue(base, field.name, value);
  }
  return base;
}
const listOf = (text) => text.split(",").map((one) => one.trim()).filter(Boolean);
const configDraft = { original: null, changed: new Set(), raw: false, busy: false };
function configEdited() {
  return configDraft.raw || configDraft.changed.size > 0;
}
function displayConfig(config) {
  configDraft.original = config;
  configDraft.changed.clear();
  configDraft.raw = false;
  $("#config-editor").value = JSON.stringify(config, null, 2);
  for (const field of $$("#setup-form [name]")) {
    const value = getConfigValue(config, field.name);
    if (field.dataset.list !== undefined) field.value = (value || []).join(", ");
    else if (value != null || field.type === "password") field.value = String(value ?? "");
  }
  showClassicNote();
}
function configBusy(busy) {
  configDraft.busy = busy;
  $("#config-editor").readOnly = busy;
  for (const field of $$("#setup-form [name], #setup-form [type=submit], #reload-config")) field.disabled = busy;
}
async function loadConfig(reload = false) {
  if (configDraft.busy) return;
  if (configEdited() && (!reload || !await askYes("Discard unsaved settings?", "Reload", { danger: true }))) return;
  configBusy(true);
  try {
    displayConfig(await request("/api/config"));
    $("#save-note").textContent = "";
    await loadMIDIPorts();
  } catch (err) { notify(`Config: ${err.message}`, "error"); }
  finally { configBusy(false); }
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
  const mark = () => { $("#save-note").textContent = "Unsaved changes"; };
  $("#setup-form").addEventListener("input", (event) => {
    if (!event.target.name) return; // browser-only preferences apply immediately
    configDraft.changed.add(event.target.name);
    mark();
  });
  $("#config-editor").addEventListener("input", () => { configDraft.raw = true; mark(); });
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
  if (configDraft.busy) return;
  if (!configDraft.original) { notify("Reload the configuration before saving.", "error"); return; }
  configBusy(true);
  try {
    const fields = $$("#setup-form [name]").filter(field => configDraft.changed.has(field.name));
    // A region save or another browser can change the server while the
    // draft is open. Rebase form fields only when they still agree.
    const latest = await request("/api/config");
    if (configDraft.raw && JSON.stringify(latest) !== JSON.stringify(configDraft.original)) {
      throw new Error("Server settings changed. Copy your JSON edits before reloading.");
    }
    const base = mergeConfigFields(configDraft.raw ? JSON.parse($("#config-editor").value) : latest, configDraft.original, fields, configDraft.raw);
    const saved = await request("/api/config", { method: "PUT", body: JSON.stringify(base) });
    displayConfig(saved.config);
    $("#save-note").textContent = "Saved. Restart for MIDI, OSC and port changes.";
    notify("Config saved");
  } catch (err) {
    $("#save-note").textContent = `Save failed: ${err.message}`;
    notify($("#save-note").textContent, "error");
  } finally { configBusy(false); }
}
