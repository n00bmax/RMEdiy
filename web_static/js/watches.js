/* Watches the server keeps with no page open: a channel that went silent, or one
 * whose average stayed high. Home Assistant has each as a sensor. The alerts above
 * them on the Meters page belong to this browser. */
const WATCH_SECONDS = [[5, "5 s"], [10, "10 s"], [30, "30 s"], [60, "1 minute"], [300, "5 minutes"], [900, "15 minutes"], [3600, "1 hour"]];
const WATCH_LEVELS = [-6, -10, -14, -18, -20, -24, -30, -40, -50, -60, -70];
let watchesOn = null;   // the ids that were on in the last status, null before one
const watchList = () => state.status?.watches || [];
/* Says so when one begins, as chosen for the alerts. What was already on when the
 * page opened is in the list and needs no message. */
function watchesChanged() {
  const on = new Set(watchList().filter((w) => w.active).map((w) => w.id));
  if (watchesOn) for (const w of watchList()) if (w.active && !watchesOn.has(w.id)) tellLevel(`${w.name} ${w.text}`, false);
  watchesOn = on;
  paintWatches();
}
function watchesMarkup() {
  const lock = state.canWrite ? "" : " disabled";
  return watchList().map((w) => `<li data-on="${w.active ? 1 : 0}" title="${esc(w.problem || "")}"><b>${esc(w.name)}</b>`
    + `<span>${esc(w.problem ? "cannot be judged now" : w.active ? w.text : w.kind === "balance" ? `one side ${w.db} dB louder, ${watchTime(w.seconds)}` : `${w.kind} at ${w.db} dBFS, ${watchTime(w.seconds)}`)}</span>`
    + `<button type="button" class="chip" data-watch="${esc(w.id)}" aria-label="Delete the watch ${esc(w.name)}"${lock}>&times;</button></li>`).join("");
}
const watchTime = (seconds) => WATCH_SECONDS.find(([s]) => s === seconds)?.[1] || `${seconds} s`;
function paintWatches() {
  const list = $("#watch-list"), html = watchesMarkup();
  if (list._html !== html) list.innerHTML = list._html = html;
  setHidden(list, !html);
  $("#watch-new").disabled = !state.canWrite;
}
function watchForm() {
  const cells = signalCells(allChannels().filter((ch) => !isADI8QSKey(ch.key)));
  const pick = (name, options, chosen) => `<select name="${name}">${options.map(([v, n]) =>
    `<option value="${esc(String(v))}"${String(v) === String(chosen) ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>`;
  const bus = { in: "input", pb: "playback", out: "output" };
  return `<label class="field"><span>Channel</span>${pick("channels", cells.map((c) => [c.keys.join(","), `${c.label} (${bus[c.keys[0].split("/")[0]] || ""})`]), meterChannel && cells.find((c) => c.keys.includes(meterChannel))?.keys.join(","))}</label>`
    + `<label class="field"><span>Tell when it is</span>${pick("kind", [["silent", "Silent: no peak over"], ["loud", "Loud: the average is over"]], "silent")}</label>`
    + `<label class="field"><span>Level</span>${pick("db", WATCH_LEVELS.map((db) => [db, `${db} dBFS`]), -60)}</label>`
    + `<label class="field"><span>For</span>${pick("seconds", WATCH_SECONDS, 60)}</label>`;
}
async function newWatch() {
  const answer = await askForm("Watch a channel", watchForm(), "Watch",
    "RMEdiy watches with no page open. Loud needs TotalMix's RMS (Network Remote port in Setup).");
  if (!answer) return;
  const channels = answer.channels.split(",");
  const cell = signalCells(allChannels()).find((c) => c.keys.join(",") === answer.channels);
  saveWatch({ name: cell?.label || channels[0], channels, kind: answer.kind, db: Number(answer.db), seconds: Number(answer.seconds) });
}
async function saveWatch(watch) {
  try { await request("/api/watches", { method: "POST", body: JSON.stringify(watch) }); } catch (err) { notify(`Watch: ${err.message}`, "error"); }
}
async function deleteWatch(id) {
  const w = watchList().find((x) => x.id === id);
  if (!w || !await askYes(`Stop watching ${w.name}?`, "Stop watching", { note: "Its sensor in Home Assistant becomes unavailable.", danger: true })) return;
  try { await request(`/api/watches/${encodeURIComponent(id)}`, { method: "DELETE" }); } catch (err) { notify(`Watch: ${err.message}`, "error"); }
}
function wireWatches() {
  $("#watch-new").addEventListener("click", newWatch);
  $("#watch-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-watch]");
    if (button) deleteWatch(button.dataset.watch);
  });
}
