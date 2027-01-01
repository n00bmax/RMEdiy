/* Setup's list of programs that work with RMEdiy, and how each is installed. */
let integrations = { about: null, plugin: null };
async function loadIntegrations() {
  const get = (path) => request(path).catch(() => null);
  const [about, plugin] = await Promise.all([get("/api/integrations"), get("/api/signalrgb/plugin"), loadSignalRGB(true)]);
  integrations = { about, plugin };
  paintIntegrations();
}
const commandMarkup = (text) => `<div class="intg-run"><code>${esc(text)}</code><button type="button" class="chip" data-copy="${esc(text)}">Copy</button></div>`;
const intgCard = (name, good, says, body) =>
  `<section class="check-group" data-state="${good ? "ok" : ""}"><h3>${name} <small>${esc(says)}</small></h3>${body}</section>`;
function signalRGBCard({ plugin }, lighting) {
  const what = "<p>The ADI-2's meters follow your PC's lighting, and an effect lets your lights follow the levels.</p>";
  if (!plugin) return intgCard("SignalRGB", false, "not known", what);
  if (!plugin.supported) return intgCard("SignalRGB", false, "Windows only", what);
  const current = plugin.installed && plugin.up_to_date && plugin.effect_up_to_date;
  const found = (plugin.candidates || []).length && (plugin.installed || lighting?.running);
  const says = current ? "installed" : plugin.installed ? "update ready" : found ? "not installed" : "not found";
  const body = current ? `<p>${lighting?.running ? `Running, effect: ${esc(lighting.effect.name)}.` : "SignalRGB is not running."} Its controls are below, on the Overview under Lighting, and on a dashboard card.</p>`
    : found ? `<button type="button" class="chip primary" data-intg="signalrgb">${plugin.installed ? "Update" : "Install"}</button>`
      : `<p>Start SignalRGB once, so that its folder can be found.</p>`;
  return intgCard("SignalRGB", current, says, what + body);
}
function homeAssistantCard({ about }, page) {
  const what = "<p>Volumes, mutes, scenes and sensors in Home Assistant.</p>";
  if (!about) return intgCard("Home Assistant", false, "not known", what);
  if (about.only_this_computer) return intgCard("Home Assistant", false, "not reachable", `${what}<p>RMEdiy answers only this computer. Set Bind IP below to 0.0.0.0, and set a key.</p>`);
  const local = ["localhost", "127.0.0.1", "[::1]", ""].includes(page.hostname);
  const from = `http://${local ? `${about.address}:${about.port}` : page.host}`;
  const key = about.key_needed ? ' --header "X-RMEdiy-Key: YOUR_KEY"' : "";
  return intgCard("Home Assistant", false, `version ${about.homeassistant_version}`, `${what}
    <p>1. Paste this in Home Assistant's Terminal app:</p>${commandMarkup(`mkdir -p /config/custom_components && wget -qO-${key} ${from}/api/integrations/homeassistant | tar xz -C /config/custom_components`)}
    <p>2. Restart Home Assistant. 3. <a href="https://my.home-assistant.io/redirect/config_flow_start/?domain=rmediy" target="_blank" rel="noopener">Add RMEdiy</a> with the address <code>${esc(from.slice(7))}</code>.</p>`);
}
function assistantCard({ about }) {
  const at = `http://127.0.0.1:${about?.port || 3333}/mcp`;
  return intgCard("AI assistants", false, "MCP", `<p>An assistant on this computer can read the desk and, after asking, change it.</p>${commandMarkup(`claude mcp add --transport http rmediy ${at}`)}
    <p>Other assistants take the address <code>${esc(at)}</code>.</p>`);
}
function paintIntegrations() {
  $("#intg-list").innerHTML = signalRGBCard(integrations, srgb) + homeAssistantCard(integrations, window.location) + assistantCard(integrations);
  for (const el of $$("#intg-list [data-intg]")) el.disabled = !state.canWrite;
}
function wireIntegrations() {
  $("#intg-list").addEventListener("click", async (event) => {
    const copy = event.target.closest("[data-copy]"), install = event.target.closest("[data-intg]");
    if (copy) {
      try { await navigator.clipboard.writeText(copy.dataset.copy); notify("Copied"); } catch { notify("The browser did not allow copying", "error"); }
    }
    if (!install) return;
    install.disabled = true;
    try { notify(`Installed. ${(await request("/api/signalrgb/plugin/install", { method: "POST" })).next}`, "good"); }
    catch (err) { notify(`SignalRGB: ${err.message}`, "error"); }
    loadIntegrations();
  });
}
