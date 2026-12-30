/* The OSC page. */

/* An address and its value in words, as the change history names them. */
function oscMeaning({ address, value }) {
  if (address.startsWith("/status/") || typeof value !== "number") return "";
  const { channel, setting } = settingName(address);
  return `${[channel, setting].filter(Boolean).join(", ")}: ${settingValue(address, value)}`;
}
/* The words an address is found by. There are 24,000, so they are kept until a
 * channel is renamed. */
const oscWords = { names: "", at: new Map(), channels: new Map() };
function oscSays(address, text) {
  let words = oscWords.at.get(address);
  if (words === undefined) {
    const { channel, setting } = settingName(address, oscWords.channels);
    words = `${channel} ${setting}`.toLowerCase();
    oscWords.at.set(address, words);
  }
  return words.includes(text);
}
function renderControls() {
  const names = state.channels.map((c) => `${c.key}=${c.name}`).join();
  if (names !== oscWords.names) { oscWords.names = names; oscWords.at.clear(); oscWords.channels.clear(); }
  const filter = $("#osc-filter").value.trim();
  const unmatchedOnly = $("#osc-unmatched").checked;
  // An address begins with a slash. Anything else is looked for in the meaning too.
  const words = filter.startsWith("/") ? "" : filter.toLowerCase();
  const rows = state.controls
    .filter((c) => (!filter || c.address.includes(filter) || (words && oscSays(c.address, words))) && (!unmatchedOnly || c.matched === "unmatched"));
  $("#osc-count").textContent = `${rows.length} / ${state.controls.length} addresses`;
  $("#osc-rows").innerHTML = rows.slice(0, 400).map((c) => `
    <tr data-address="${esc(c.address)}">
      <td class="addr">${esc(c.address)}</td>
      <td>${esc(typeof c.value === "number" ? String(Number(c.value.toFixed(3))) : c.value)}</td>
      <td class="muted">${esc(c.type)}</td>
      <td>${esc(oscMeaning(c))}</td>
    </tr>`).join("");
  for (const row of $$("#osc-rows tr")) {
    row.addEventListener("click", () => {
      $("#osc-address").value = row.dataset.address;
      const control = state.controls.find((c) => c.address === row.dataset.address);
      if (control && control.value !== undefined) $("#osc-value").value = String(control.value);
    });
  }
}
function logOSC(line) {
  const log = $("#osc-log");
  const stamp = new Date().toLocaleTimeString();
  log.textContent = `${stamp}  ${line}\n${log.textContent}`.split("\n").slice(0, 150).join("\n");
}
/* What TotalMix has sent, for finding out which address a control uses. */
async function refreshReceived() {
  const list = await request("/api/totalmix/osc/log?levels=0&last=80");
  setText($("#osc-received"), list.reverse().map((m) =>
    `${clockTime(m.at)}  ${m.address}  ${(m.args || []).map((v) => (typeof v === "number" ? Number(v.toFixed(3)) : v)).join(" ")}`).join("\n"));
}
function wireOSCReceived() {
  setInterval(() => { if (state.view === "osc" && !document.hidden) refreshReceived().catch(() => {}); }, 1000);
}
