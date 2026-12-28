/* The last changes to the desk, from the server's list. */
function historyRow(c) {
  const at = new Date(c.at).toLocaleTimeString();
  const by = c.by === "RMEdiy" ? "RMEdiy" : "TotalMix";
  if (c.count) return `<tr class="first"><td>${esc(at)}</td><th>${c.count} settings at once</th><td>a snapshot or a scene</td><td></td><td></td><td>${by}</td></tr>`;
  const s = settingName(c.address);
  return `<tr class="first"><td>${esc(at)}</td><th>${esc(s.channel)}</th><td>${esc(s.setting)}</td>`
    + `<td>${esc(settingValue(c.address, c.from))}</td><td>${esc(settingValue(c.address, c.to))}</td><td>${by}</td></tr>`;
}
async function refreshHistory() {
  const { changes } = await request("/api/history");
  $("#history-list").innerHTML = changes.length
    ? `<table class="scene-table history-table"><thead><tr><th>Time</th><th>Channel</th><th>Setting</th><th>From</th><th>To</th><th>Changed in</th></tr></thead>`
      + `<tbody>${changes.map(historyRow).join("")}</tbody></table>`
    : `<p class="empty">Nothing has changed since RMEdiy started.</p>`;
}
async function openHistory() {
  try {
    await refreshHistory();
    const sheet = $("#history-sheet");
    if (!sheet.open) sheet.showModal();
  } catch (err) { notify(`History: ${err.message}`, "error"); }
}
function wireHistory() {
  setInterval(() => { if ($("#history-sheet").open && !document.hidden) refreshHistory().catch(() => {}); }, 2000);
}
