/* The OSC page. */

function renderControls() {
  const filter = $("#osc-filter").value.trim();
  const unmatchedOnly = $("#osc-unmatched").checked;
  const rows = state.controls
    .filter((c) => (!filter || c.address.includes(filter)) && (!unmatchedOnly || c.matched === "unmatched"));
  $("#osc-count").textContent = `${rows.length} / ${state.controls.length} addresses`;
  $("#osc-rows").innerHTML = rows.slice(0, 400).map((c) => `
    <tr data-address="${esc(c.address)}">
      <td class="addr">${esc(c.address)}</td>
      <td>${esc(typeof c.value === "number" ? String(Number(c.value.toFixed(3))) : c.value)}</td>
      <td class="muted">${esc(c.type)}</td>
      <td class="muted">${c.matched === "unmatched" ? "" : esc(c.matched)}</td>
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
