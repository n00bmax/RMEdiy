/* The connection mark in the header: this page, then every device behind it.
 *
 * It used to say "live" for the page's own socket, over a TotalMix that had been
 * asleep for an hour. */
function linkParts(pageUp, devices) {
  const parts = [{ name: "This page", up: pageUp, note: pageUp ? "connected" : "no answer from RMEdiy" }];
  if (!pageUp) return parts; // what it last heard about the devices is no longer known
  for (const d of devices || []) {
    if (d.status === "absent") continue;
    parts.push({ name: d.name, up: Boolean(d.online), note: d.online ? "connected" : d.status || "no reply" });
  }
  return parts;
}
function renderLink() {
  const root = $("#link-state");
  const up = liveSocket?.readyState === 1;
  const parts = linkParts(up, state.devices);
  const away = parts.filter((p) => !p.up);
  const mode = !up ? (state.retry ? "down" : "connecting") : away.length ? "partial" : "live";
  if (root.dataset.state !== mode) root.dataset.state = mode;
  setText($("#link-label"), !up ? (state.retry ? "offline" : "connecting")
    : !away.length ? "live" : away.length === 1 ? `${away[0].name} offline` : `${away.length} devices offline`);
  const html = parts.map((p) => `<li data-up="${p.up ? 1 : 0}"><b>${esc(p.name)}</b><span>${esc(p.note)}</span></li>`).join("");
  const list = $("#link-list");
  if (list.dataset.html !== html) { list.dataset.html = html; list.innerHTML = html; }
}
