/* Open sends of channels that TotalMix keeps out of OSC, such as hidden ones. They
 * still play. Read from Network Remote when asked for, and only shown. */
function hiddenMarkup(sends) {
  if (!sends.length) return '<p class="hint">None. Every open send is in the mixer.</p>';
  const rows = sends.map((s) => `<tr><td>${esc(s.name)}</td>`
    + `<td>${esc(s.output)}</td><td>${formatDB(s.db)}</td><td>${s.volume === null ? "closed" : formatDB(s.volume)}</td></tr>`).join("");
  return `<table><thead><tr><th>Channel</th><th>Plays to</th><th>Send, dB</th><th>Output, dB</th></tr></thead><tbody>${rows}</tbody></table>`;
}
async function loadHidden() {
  const list = $("#hidden-list");
  try {
    const { sends } = await request("/api/totalmix/hidden");
    list.innerHTML = hiddenMarkup(sends);
    setText($("#hidden-count"), String(sends.length));
  } catch (err) {
    list.innerHTML = `<p class="hint">${esc(err.message)}</p>`;
    setText($("#hidden-count"), "");
  }
}
function wireHidden() {
  $("#hidden-routes").addEventListener("toggle", (event) => { if (event.target.open) loadHidden(); });
  $("#hidden-again").addEventListener("click", loadHidden);
}
