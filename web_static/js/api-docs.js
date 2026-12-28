/* The API, as a list to search on the Setup page. The list comes from the
 * server, where a test compares it with the router. A reading can be run here.
 * A change is only shown as a command, so that nothing is set by looking. */
const API_SHOWN = 6000;
let apiRoutes = null;
/* Runnable from here: a plain reading. The websocket is not one. */
const apiRuns = (r) => r.method === "GET" && r.path !== "/ws";
const apiParams = (path) => [...path.matchAll(/:(\w+)/g)].map((m) => m[1]);
function findRoutes(routes, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return routes.filter((r) => words.every((w) => `${r.method} ${r.path} ${r.does}`.toLowerCase().includes(w)));
}
function apiCommand(r) {
  const parts = [`curl${r.method === "GET" ? "" : ` -X ${r.method}`} "${location.origin}${r.path}"`];
  if (r.changes) parts.push('-H "X-RMEdiy-Key: YOUR_KEY"');
  if (r.body) parts.push('-H "Content-Type: application/json"', `-d "${r.body.replace(/"/g, '\\"')}"`);
  return parts.join(" ");
}
function apiRow(r) {
  const run = !apiRuns(r) ? "" : `<div class="api-run">${apiParams(r.path)
    .map((p) => `<input data-param="${esc(p)}" placeholder="${esc(p)}" aria-label="${esc(p)}">`).join("")}`
    + '<button type="button" class="chip" data-run>Run</button></div><pre hidden></pre>';
  const socket = r.path === "/ws";
  return `<details data-route="${esc(`${r.method} ${r.path}`)}"><summary><b>${r.method}</b> <code>${esc(r.path)}</code><span>${esc(r.does)}</span></summary>`
    + (socket ? "" : `<div class="api-run"><code>${esc(apiCommand(r))}</code><button type="button" class="chip" data-copy>Copy</button></div>`)
    + `${run}</details>`;
}
function paintRoutes() {
  const found = findRoutes(apiRoutes || [], $("#api-find").value);
  $("#api-list").innerHTML = found.map(apiRow).join("") || '<p class="hint">Nothing matches.</p>';
}
async function runRoute(row) {
  const r = apiRoutes.find((x) => `${x.method} ${x.path}` === row.dataset.route);
  const out = row.querySelector("pre");
  const missing = [...row.querySelectorAll("[data-param]")].find((i) => !i.value.trim());
  if (missing) { missing.focus(); return; }
  let path = r.path;
  row.querySelectorAll("[data-param]").forEach((i) => { path = path.replace(`:${i.dataset.param}`, encodeURIComponent(i.value.trim())); });
  out.hidden = false;
  out.textContent = "...";
  try {
    const text = JSON.stringify(await request(path), null, 2) ?? "";
    out.textContent = text.length > API_SHOWN ? `${text.slice(0, API_SHOWN)}\n... ${text.length - API_SHOWN} more characters` : text;
  } catch (error) { out.textContent = error.message; }
}
function wireAPIDocs() {
  $("#api-docs").addEventListener("toggle", async () => {
    if (!$("#api-docs").open || apiRoutes) return;
    try { apiRoutes = (await request("/api/docs")).routes; paintRoutes(); }
    catch (error) { setText($("#api-list"), error.message); }
  });
  $("#api-find").addEventListener("input", paintRoutes);
  $("#api-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-route]");
    if (event.target.closest("[data-run]")) runRoute(row);
    if (event.target.closest("[data-copy]")) {
      navigator.clipboard.writeText(row.querySelector(".api-run code").textContent)
        .then(() => notify("Copied"), () => notify("The browser did not allow copying", "error"));
    }
  });
}
