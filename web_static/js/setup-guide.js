/* The first setup, step by step. Each step shows by itself when it works. It
 * reads what the connection check reads and presses the Setup page's own
 * buttons, so there is nothing here that can disagree with that page. */
const guideRow = (name, value) => `<tr><th>${name}</th><td>${value}</td></tr>`;
/* Which of TotalMix's four Remote Controllers has these ports by default. */
function guideSlot(tm) {
  const n = tm.port - 7000;
  return n >= 1 && n <= 4 && tm.listen_port === 9000 + n ? n : 0;
}
function guideTotalMix(tm) {
  const slot = guideSlot(tm);
  const here = /^(127\.|localhost|::1|$)/.test(tm.host || "");
  return `<p>In TotalMix FX open <b>Options › Settings › OSC</b>, choose ${slot ? `Remote Controller ${slot}` : "a Remote Controller"} and set:</p><table>${[
    guideRow("In Use", "ticked"),
    guideRow("Remote Controller Address", here ? "127.0.0.1" : "the address of the computer RMEdiy runs on"),
    guideRow("Port incoming", esc(tm.port ?? "--")),
    guideRow("Port outgoing", esc(tm.listen_port ?? "--")),
    ...(tm.mode === "classic" ? [guideRow("Number of faders per bank", "as under TotalMix on this page")] : [
      guideRow("Compatibility mode", "Global OSC"),
      guideRow("Details", "tick Send changes, Send all data on start and Send status cyclic. Leave Send faders in linear scale off"),
    ])].join("")}</table><p>Each Remote Controller has its own ports: 1 has 7001 and 9001, 2 has 7002 and 9002, and so on. These are the ones RMEdiy is set to.</p><p>Then tick <b>Enable OSC Control</b> in the Options menu. A channel with <b>Hide Channel in OSC Remote</b> set in TotalMix's Channel Layout is not sent, and so is not shown here.</p>`;
}
// The bind address determines reachability. Permission to change the desk
// depends on the auth mode and trusted networks, even with a key configured.
function guideAccess(config) {
  const title = "Decide who may make changes";
  const server = config.device?.server;
  if (!server) return { title, done: null, says: "settings unavailable", html: "<p>Check your access to Setup and try again.</p>" };
  const local = /^(127\.|localhost$|::1$|\[::1\]$)/i.test(server.ip || "");
  const mode = config.auth?.mode || "apikey";
  const key = Boolean(server.api_key);
  const trusted = config.auth?.trusted_networks?.length;
  if (mode === "open") return { title, done: local ? null : false, says: "open access",
    html: "<p>Anyone who can reach the server can change the desk. A key has no effect in open mode. Review auth.mode before allowing network access.</p>" };
  const login = mode === "oidc" ? "OpenID Connect" : mode === "forward" ? "Forward auth" : "";
  const says = login || (key ? "API key configured" : trusted ? "trusted networks only" : "no write access");
  const details = login ? "Administrators can make changes after signing in." : key ? "Use the API key for changes."
    : "Set an API key under RMEdiy server for clients outside trusted networks.";
  return { title, done: login || key ? true : local ? null : false, says,
    html: `<p>${details}${login && key ? " An API key also grants access." : ""} ${trusted ? "Trusted networks can make changes without signing in. Review auth.trusted_networks." : "No trusted networks are configured."}</p>` };
}
/* done is true, false, or null for a step that is a choice. */
function guideSteps({ tm, adi, madi, config, rate }) {
  const steps = [];
  if (tm.enabled) {
    steps.push({ title: "Connect TotalMix", done: Boolean(tm.online), says: tm.online ? `${tm.device || tm.name} answers` : "no answer yet", html: guideTotalMix(tm) });
    steps.push({
      title: "Get the levels", done: tm.meters === false || (tm.online && rate === undefined) ? null : Boolean(tm.online && rate > 0),
      says: tm.meters === false ? "disabled in Setup" : tm.online && rate === undefined ? "counting" : rate > 0 ? `${Math.round(rate)} messages a second` : "none yet",
      html: "<p>On the same page tick <b>Send Peak Level Data</b>. Leave <b>Peak Hold</b> off and set <b>Bandwidth limitation</b> to none. With either one the meters move only two or three times a second.</p>",
    });
  }
  steps.push({
    title: "Find an ADI-2", done: adi ? Boolean(adi.online) : null, says: adi ? (adi.online ? `${adi.name} answers` : `${adi.name} does not answer`) : "none found",
    html: "<p>Connect it by USB to the computer RMEdiy runs on, and close other programs that use its MIDI port. Skip this if you have none.</p>",
    press: ["#discover-adi", "Detect ADI-2"],
  });
  steps.push({
    title: "Find MADI converters", done: madi.length ? madi.every((d) => d.online) : null,
    says: madi.length ? madi.map((d) => `${d.name} ${d.online ? "answers" : "does not answer"}`).join(", ") : "none found",
    html: "<p>They answer through the MADI cable once their remote setting is on MADI. On an ADI-8 QS that is OPTN alone. Skip this if you have none.</p>",
    press: ["#scan-madi", "Scan MADI / MIDI"],
  });
  steps.push(guideAccess(config));
  steps.push({
    title: "Limit the volume", done: config.limits?.enabled ? true : null, says: config.limits?.enabled ? "on" : "off",
    html: "<p>A highest level for the output volumes RMEdiy sends, under Volume limit on this page. It does not hold back a knob on the unit, TotalMix's own window or a snapshot.</p>",
  });
  return steps;
}
let guideConfig = {};
function paintGuide() {
  const sheet = $("#setup-guide");
  if (!sheet.open) return;
  const steps = guideSteps({ ...shownChecks.sample, config: guideConfig });
  const next = steps.findIndex((s) => s.done === false);
  const host = $("#guide-steps");
  const html = steps.map((s, i) => `<li data-state="${s.done === null ? "info" : s.done ? "ok" : "bad"}">`
    + `<details${guideOpen.has(s.title) || (i === next && !guideShut.has(s.title)) ? " open" : ""} data-step="${esc(s.title)}">`
    + `<summary>${esc(s.title)} <span>${esc(s.says)}</span></summary>${s.html}`
    + `${s.press ? `<button type="button" class="chip" data-press="${s.press[0]}">${s.press[1]}</button>` : ""}</details></li>`).join("");
  if (host.dataset.rendered === html) return;
  // The level count can change every two seconds. Keep keyboard focus
  // on the same step even when the device list changes.
  const focused = document.activeElement;
  const step = focused?.closest?.("#guide-steps details")?.dataset.step;
  host.dataset.rendered = html;
  host.innerHTML = html;
  if (step) {
    const row = $$("details", host).find(node => node.dataset.step === step);
    if (row) $(focused.tagName === "BUTTON" ? "button" : "summary", row)?.focus({ preventScroll: true });
  }
}
/* Which steps were opened or shut by hand, so a repaint leaves them so. */
const guideOpen = new Set(), guideShut = new Set();
async function openGuide() {
  if (state.view !== "setup") switchView("setup");
  guideConfig = {};
  const sheet = $("#setup-guide");
  if (sheet.open) return;
  sheet.showModal();
  paintGuide();
  try { guideConfig = await request("/api/config"); } catch { /* the devices can still be shown */ }
  paintGuide();
}
function wireGuide() {
  $("#guide-open").addEventListener("click", openGuide);
  $("#help-setup").addEventListener("click", openGuide);
  $("#guide-steps").addEventListener("click", (event) => {
    const press = event.target.closest("[data-press]")?.dataset.press;
    if (press) { $(press).click(); return; }
    const step = event.target.closest("summary")?.parentElement;
    if (!step) return;
    const [to, from] = step.open ? [guideShut, guideOpen] : [guideOpen, guideShut];
    to.add(step.dataset.step);
    from.delete(step.dataset.step);
  });
}
