/* The last changes to the desk, from the server's list. */
function historyRow(c, i) {
  const at = new Date(c.at).toLocaleTimeString();
  const by = c.by === "RMEdiy" ? "RMEdiy" : "TotalMix";
  if (c.count) return `<tr class="first"><td>${esc(at)}</td><th>${c.count} settings at once</th><td>a snapshot or a scene</td><td></td><td></td><td>${by}</td><td></td></tr>`;
  const s = settingName(c.address);
  return `<tr class="first"><td>${esc(at)}</td><th>${esc(s.channel)}</th><td>${esc(s.setting)}</td>`
    + `<td>${esc(settingValue(c.address, c.from))}</td><td>${esc(settingValue(c.address, c.to))}</td><td>${by}</td><td>${putBackMarkup(c, i)}</td></tr>`;
}
/* Puts one setting back, whoever changed it. A snapshot cannot be put back. */
function putBackMarkup(c, i) {
  if (!state.canWrite || c.address.startsWith("/snapshot/")) return "";
  const now = ctlValue(c.address);
  if (typeof now !== "number" || Math.abs(now - c.from) < 0.005) return "";
  return `<button type="button" class="chip" data-put-back="${i}" title="Set to ${esc(settingValue(c.address, c.from))}">Put back</button>`;
}
async function putBack(c) {
  const s = settingName(c.address);
  if (c.address.endsWith("/48v") && c.from > 0.5 && !await askYes(`Turn 48 V on for ${s.channel}?`, "Turn on", { danger: true })) return;
  if (/\/(volume|fader)$/.test(c.address) && !riseAllowed(`history:${c.address}`, ctlValue(c.address), c.from)) return;
  sendControl(c.address, c.from, () => refreshHistory().catch(() => {}));
}
let historyChanges = [];
async function refreshHistory() {
  const { changes } = await request("/api/history");
  historyChanges = changes;
  $("#history-list").innerHTML = changes.length
    ? `<table class="scene-table history-table"><thead><tr><th>Time</th><th>Channel</th><th>Setting</th><th>From</th><th>To</th><th>Changed in</th><th></th></tr></thead>`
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
  $("#history-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-put-back]");
    if (button) putBack(historyChanges[Number(button.dataset.putBack)]);
  });
  setInterval(() => { if ($("#history-sheet").open && !document.hidden) refreshHistory().catch(() => {}); }, 2000);
}
