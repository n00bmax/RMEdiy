/* The meters as a table, for a screen reader or for copying. A canvas says
 * nothing to either. Written once a second, and only while it is open. */
function meterTextRows() {
  const bus = state.meterBus || "all";
  return stripLeaders(state.channels.filter((c) => bus === "all" || c.type === bus)).map((ch) => {
    const now = stripKeys(ch).map((k) => state.meters[k]).filter((v) => typeof v === "number");
    const top = stripKeys(ch).map((k) => session.byKey.get(k)?.max).filter((v) => typeof v === "number");
    return { name: ownLabel(ch.key) || ch.name, row: ch.type, now: now.length ? Math.max(...now) : null, top: top.length ? Math.max(...top) : null };
  }).filter((r) => r.now !== null);
}
function paintMeterText() {
  if (state.view !== "meters" || document.hidden || !$("#meters-text").open) return;
  const level = (db) => (db === null || db <= -90 ? "silent" : `${formatLevel(db)} dBFS`);
  $("#meters-table").innerHTML = `<thead><tr><th scope="col">Channel</th><th scope="col">Row</th><th scope="col">Now</th><th scope="col">Highest</th></tr></thead><tbody>${
    meterTextRows().map((r) => `<tr><th scope="row">${esc(r.name)}</th><td>${r.row}</td><td>${level(r.now)}</td><td>${level(r.top)}</td></tr>`).join("")}</tbody>`;
}
function wireMeterText() {
  $("#meters-text").addEventListener("toggle", paintMeterText);
  setInterval(paintMeterText, 1000);
}
