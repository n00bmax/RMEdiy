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
  const mode = !up ? (state.retry ? "down" : "connecting") : away.length ? "partial" : parts.length === 1 ? "connected" : "live";
  if (root.dataset.state !== mode) root.dataset.state = mode;
  setText($("#link-label"), !up ? (state.retry ? "offline" : "connecting")
    : parts.length === 1 ? "connected" : !away.length ? "live" : away.length === 1 ? `${away[0].name} offline` : `${away.length} devices offline`);
  const html = parts.map((p) => `<li data-up="${p.up ? 1 : 0}"><b>${esc(p.name)}</b><span>${esc(p.note)}</span></li>`).join("");
  const list = $("#link-list");
  if (list.dataset.html !== html) { list.dataset.html = html; list.innerHTML = html; }
  showConnectionHelp();
}

// Only prompt on pages affected by a missing device. A lost socket means
// feedback is stale even when the REST control path still works.
function connectionHelp(view, connected, devices, model, tm, why) {
  if (!connected && why === "signin") return ["Live updates need a sign-in", "RMEdiy answers, but reading live values needs you to sign in. Use Sign in at the top."];
  if (!connected && why === "blocked") return ["Live updates do not come through", "RMEdiy answers, but its websocket does not. A proxy in between may not pass websockets on."];
  if (!connected) return ["Live updates paused", "Reconnecting to RMEdiy. Displayed settings may be out of date."];
  if (view === "adi" || view === "eq") {
    if (model?.available === false) return ["No ADI-2 detected", "Connect the ADI-2 by USB. Check its MIDI ports in Setup or run Detect ADI-2."];
    if (devices.some(d => d.kind === "adi2" && d.status !== "absent" && !d.online))
      return ["ADI-2 is not responding", "Check its USB connection. The last reported settings may be out of date."];
  }
  if (view === "overview" && !devices.some(d => d.kind !== "server" && d.online))
    return ["No devices online", "Check the TotalMix OSC connection or connect an ADI-2 or MADI converter."];
  if (["mixer", "osc", "room"].includes(view)) {
    if (tm?.enabled === false) return ["TotalMix is disabled", "Enable TotalMix in Setup and restart RMEdiy to receive mixer data."];
    if (tm?.enabled && !tm.online) return ["TotalMix is offline", "Check the OSC ports and Enable OSC Control in TotalMix. Cached settings may be out of date."];
  }
  return null;
}
function showConnectionHelp() {
  const up = liveSocket?.readyState === 1;
  const help = !document.body.dataset.embed && (up ? state.devicesLoaded : state.retry)
    && connectionHelp(state.view, up, state.devices, state.adiModel, state.status?.totalmix, state.socketWhy);
  const panel = $("#connection-help");
  const changed = panel.hidden !== !help || (help && $("#help-title").textContent !== help[0]);
  setHidden(panel, !help);
  if (help) {
    setText($("#help-title"), help[0]);
    setText($("#help-detail"), help[1]);
    setHidden($("#help-setup"), !up);
  }
  if (changed && state.view === "mixer") fitMixerHeight();
}
