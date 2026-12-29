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
/* done is true, false, or null for a step that is a choice. */
function guideSteps({ tm, adi, madi, config, rate }) {
  const key = Boolean(config.device?.server?.api_key);
  const open = !/^(127\.|localhost|::1)/.test(config.device?.server?.ip || "");
  const steps = [];
  if (tm.enabled) {
    steps.push({ title: "Connect TotalMix", done: Boolean(tm.online), says: tm.online ? `${tm.device || tm.name} answers` : "no answer yet", html: guideTotalMix(tm) });
    steps.push({
      title: "Get the levels", done: Boolean(tm.online && rate > 0), says: rate > 0 ? `${Math.round(rate)} messages a second` : "none yet",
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
  steps.push({
    title: "Decide who may make changes", done: key ? true : open ? false : null, says: key ? "an API key is set" : open ? "anyone on your network" : "this computer only",
    html: `<p>${open ? "Other devices can open this page. Without a key they can also change everything." : "Only this computer can open this page. Set Bind IP to 0.0.0.0 to allow others, with an API key."} Both are under RMEdiy server on this page. Running without a key is supported, if you accept that.</p>`,
  });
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
  $("#guide-steps").innerHTML = steps.map((s, i) => `<li data-state="${s.done === null ? "info" : s.done ? "ok" : "bad"}">`
    + `<details${guideOpen.has(s.title) || (i === next && !guideShut.has(s.title)) ? " open" : ""} data-step="${esc(s.title)}">`
    + `<summary>${esc(s.title)} <span>${esc(s.says)}</span></summary>${s.html}`
    + `${s.press ? `<button type="button" class="chip" data-press="${s.press[0]}">${s.press[1]}</button>` : ""}</details></li>`).join("");
}
/* Which steps were opened or shut by hand, so a repaint leaves them so. */
const guideOpen = new Set(), guideShut = new Set();
async function openGuide() {
  try { guideConfig = await request("/api/config"); } catch { /* the devices can still be shown */ }
  switchView("setup");
  await runChecks();
  $("#setup-guide").showModal();
  paintGuide();
}
/* Shown by itself once, on a system where nothing has answered. */
function offerGuide() {
  const answered = (state.devices || []).some((d) => d.kind !== "server" && d.online);
  if (answered || savedChoice("rmediy.guided") || document.body.dataset.embed) return;
  openGuide();
}
function wireGuide() {
  $("#guide-open").addEventListener("click", openGuide);
  $("#setup-guide").addEventListener("close", () => saveChoice("rmediy.guided", "1"));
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
