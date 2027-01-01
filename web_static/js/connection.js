/* The websocket: frames in, errors and stale builds out. */

let liveSocket = null;
function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${proto}//${location.host}/ws?delta=1&monitors=1`);
  liveSocket = socket;
  renderLink();

  socket.addEventListener("open", () => { state.retry = 0; state.socketWhy = ""; shownAnew(); renderLink(); });
  socket.addEventListener("message", (event) => {
    let frame;
    try { frame = JSON.parse(event.data); } catch { return; }
    if (frame.av) checkBuild(frame.av);
    handleFrame(frame);
  });
  socket.addEventListener("close", () => {
    // Nothing is arriving, so nothing is shown: a level left standing looks live.
    state.meters = {};
    state.rms = {};
    state.pre = {};
    overviewMonitor.setPairs(null);
    overviewMonitor.updateContext(false);
    state.dirty.strips = state.dirty.bridge = state.dirty.overview = true;
    perf.reconnects += 1;
    state.retry = Math.min(state.retry + 1, 6);
    whyNoSocket();
    renderLink();
    setTimeout(connect, 400 * state.retry);
  });
  socket.addEventListener("error", () => socket.close());
}
/* RMEdiy can answer while its websocket does not: a sign-in is missing, or a proxy in
 * between does not pass websockets on. Those need something else than waiting. */
async function whyNoSocket() {
  if (state.retry < 2) { state.socketWhy = ""; return; }
  try {
    const me = await request("/api/auth/me");
    state.socketWhy = me.reads_require_auth && me.login_url ? "signin" : "blocked";
    if (state.socketWhy === "signin") setLoginLink(me, true);
  } catch { state.socketWhy = ""; }
  renderLink();
}
function setLoginLink(me, needed) {
  const link = $("#login-link");
  link.hidden = !needed;
  if (me.login_url) link.href = `${me.login_url}?return=${encodeURIComponent(location.pathname)}`;
}
/* Tell the server what the browser threw.
 *
 * An exception here is otherwise invisible from the server side: every
 * endpoint keeps answering and the only symptom is "that button does
 * nothing", which reads the same as a handler that was never bound, a page on
 * stale code, or a CSS fault. Reported, it is a stack trace with a line
 * number - readable at GET /api/console/errors.
 *
 * Reports are deduplicated and rate limited, because the frame loop can
 * report. A widget that throws in paintDash throws again 16 ms later and
 * forever after, so an unguarded reporter would POST sixty times a second
 * for as long as the page is open - turning a rendering fault into a second,
 * louder fault, and burying the first report under its own repeats.
 *
 * The same message is sent at most once a minute; different messages are
 * never suppressed, so a cascade of distinct failures still arrives in full.
 * The map is bounded for the same reason the OSC control mirror is: the key
 * contains a message this code does not choose. */
const reportedAt = new Map();
const REPORT_EVERY_MS = 60000;
const REPORT_KINDS_MAX = 200;
function reportError(kind, message, source = "", line = 0, column = 0, stack = "") {
  const key = `${kind}:${String(message).slice(0, 200)}`;
  const now = Date.now();
  const last = reportedAt.get(key);
  if (last !== undefined && now - last < REPORT_EVERY_MS) return;
  if (reportedAt.size < REPORT_KINDS_MAX || last !== undefined) reportedAt.set(key, now);
  try {
    fetch("/api/console/error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        client: perf.client, kind, message: String(message).slice(0, 500),
        source: String(source).slice(0, 300), line, column,
        stack: String(stack || "").slice(0, 2000),
        asset_version: assetVersion,
      }),
    }).catch(() => { /* reporting must never itself throw */ });
  } catch { /* ditto */ }
}
window.addEventListener("error", (e) => {
  reportError("error", e.message, e.filename, e.lineno, e.colno, e.error && e.error.stack);
});
window.addEventListener("unhandledrejection", (e) => {
  const r = e.reason;
  reportError("unhandledrejection", (r && r.message) || r, "", 0, 0, r && r.stack);
});
/* A click handler that throws is swallowed by the browser with nothing on
 * screen, so the control simply appears dead. Wrap the ones whose failure
 * would look like "the UI is broken" rather than "an action failed". */
function guard(label, fn) {
  return (...args) => {
    try { return fn(...args); } catch (err) {
      reportError("handler", `${label}: ${err && err.message}`, "", 0, 0, err && err.stack);
      notify(`${label} failed: ${err && err.message}`, "error");
    }
  };
}
/* Reload a page whose code the server has moved on from.
 *
 * Rebuilding the binary drops every websocket; the page reconnects to the new
 * server and keeps running the JavaScript it already has. Nothing about that
 * looks wrong - the meters keep moving - so a shipped fix reads as no fix, and
 * a feature added to app.js is simply absent with no error anywhere. Every
 * frame now carries the server's asset version, so the page can notice.
 *
 * Guarded with sessionStorage: if reloading does not change the mismatch
 * (a proxy serving a cached index.html, say) the page says so once and stops,
 * rather than reloading in a loop forever. */
const BUILD_KEY = "rmediy.reloadedFor";
function checkBuild(serverVersion) {
  if (!serverVersion || serverVersion === assetVersion) return;
  if (assetVersion === "unversioned" || assetVersion === "unknown") {
    // Pre-cache-busting markup: it cannot name its own build, so comparing is
    // meaningless. It is certainly old, though.
    notify("This page is running cached code. Press ctrl-shift-R.", "error");
    return;
  }
  let tried = null;
  try { tried = sessionStorage.getItem(BUILD_KEY); } catch { /* private mode */ }
  if (tried === serverVersion) {
    notify("This page is older than the server and did not update itself. Press ctrl-shift-R to reload it.", "error");
    return;
  }
  try { sessionStorage.setItem(BUILD_KEY, serverVersion); } catch { /* private mode */ }
  notify("New build - reloading…");
  // A plain reload is enough: index.html carries no-cache, so it revalidates
  // and comes back pointing at the new hashed asset URLs.
  setTimeout(() => location.reload(), 150);
}
/* Merge the changed entries into the mirror the page already holds. The array
 * is replaced rather than edited, because the lookups below key on identity. */
function patchSends(changed) {
  const key = (s) => `${s.bus}/${s.source}/${s.destination}`;
  const next = new Map(changed.map((s) => [key(s), s]));
  const out = (state.sends || []).map((s) => {
    const hit = next.get(key(s));
    if (!hit) return s;
    next.delete(key(s));
    return hit;
  });
  state.sends = out.concat([...next.values()]);
}
function patchControls(changed) {
  const next = new Map(changed.map((c) => [c.address, c]));
  const out = state.controls.map((c) => {
    const hit = next.get(c.address);
    if (!hit) return c;
    next.delete(c.address);
    return hit;
  });
  if (next.size) {
    out.push(...next.values());
    out.sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
  }
  // Carry the index across instead of rebuilding 24,000 entries for one value.
  if (controlIndex.get("#src") === state.controls) {
    carryControlIndex(changed, out);
  }
  state.controls = out;
}
function sendsChanged() {
  buildSubmixOptions();
  settleFollow();
  applySubmixHighlight();
  if (state.view === "device") renderDevice();
}
function controlsChanged() {
  overviewMonitor.updateContext();
  if (state.view === "osc") renderControls();
  /* Rebuild only when the address space itself changed, never on a
   * value.
   *
   * The first version rebuilt on every controls frame, and a controls
   * frame is also how a single fader move arrives - so touching
   * anything on the desk tore down 220 strips and built them again,
   * several times a second. The meters are canvases inside those
   * strips, so each rebuild blanked every meter for a frame and they
   * read as flashing. What the rebuild is actually for is the opening
   * snapshot, where 19,446 addresses appear at once and strips built
   * a moment earlier have no switches on them. A count is enough to
   * tell those apart: values change constantly, the set of addresses
   * essentially never does. */
  if (stripMarkupMoved()) {
    buildStrips();
    if (state.view === "device") renderDevice();
  } else {
    updateStripValues();
    updateRackAndRail();
  }
}
function handleFrame(frame) {
  switch (frame.type) {
    case "speakers":
      setSpeakers(frame.data);
      break;
    case "monitors":
      overviewMonitor.setPairs(frame.data);
      break;
    case "status": {
      const could = tmStatus().full_refresh;
      const wasOnline = tmStatus().online;
      state.status = frame.data;
      setMainDestination(tmStatus().main_destination);
      if (tmStatus().online !== wasOnline) loadDevices();
      // An ADI-2 switched on after RMEdiy started brings its list of settings.
      if (state.adiModel?.available === false && frame.data.adi?.status_loaded) loadADI().then(loadDevices);
      state.dirty.adi = true;
      renderStatus();
      watchesChanged();
      noteStripMeters();
      updateRackAndRail();
      if (tmStatus().full_refresh !== could) renderMixRail();
      break;
    }
    case "network":
      state.network = frame.data || [];
      if (state.view === "device") renderDevice();
      if (state.view === "hardware") renderRig();
      state.dirty.overview = true;
      break;
    case "madi":
      state.madi = frame.data;
      madiChanged();
      break;
    case "channels":
      setChannels(frame.data || []);
      break;
    case "sends":
      state.sends = frame.data || [];
      sendsChanged();
      break;
    case "sends_patch":
      patchSends(frame.data || []);
      sendsChanged();
      break;
    case "controls_patch":
      patchControls(frame.data || []);
      controlsChanged();
      break;
    case "controls":
      /* The strips and the control room are built from this mirror, and
       * both were built before it arrived.
       *
       * The opening snapshot sends channels first and the 19,446-address
       * control mirror after, so buildStrips ran against an empty map,
       * found no 48V and no phase and no dim, and concluded - correctly,
       * from what it could see - that this desk has none of them. It then
       * never rebuilt, because it only rebuilds when the channel set or
       * the filter changes, and neither does on a desk nobody is
       * touching. Every switch on every strip and the whole control room
       * bar were missing for that reason alone, which reads exactly like
       * a feature that was never written. */
      state.controls = frame.data || [];
      controlsChanged();
      break;
    case "adi":
      state.adiStatus = frame.data || {};
      state.dirty.adi = true;
      state.dirty.eq = true;
      break;
    case "audio":
      state.audio = frame.data || {};
      state.audioAt = performance.now();
      noteBands(state.audio, state.audioAt);
      noteFine(state.audio, state.audioAt);
      noteCurves(state.audio, state.audioAt);
      noteLoudness(state.audio.loud, state.audioAt);
      notePhase(state.audio.phase, state.audioAt);
      noteSides(state.audio.sides, state.audioAt);
      break;
    case "rms":
      state.rms = frame.data || {};
      state.rmsAt = performance.now();
      noteRMSArrivals(state.rms, state.rmsAt);
      noteRMSFrame(state.rms, state.rmsAt);
      break;
    case "pre":
      state.pre = frame.data || {};
      state.preAt = performance.now();
      notePreArrivals(state.pre, state.preAt);
      break;
    case "holds":
      state.holds = frame.data || {};
      state.holdsAt = performance.now();
      break;
    case "meters":
      state.meters = frame.data || {};
      state.frames += 1;
      state.lastMeterAt = performance.now();
      noteMeterArrivals(state.meters, state.lastMeterAt);
      noteSession(state.meters);
      perf.meterFrames += 1;
      state.dirty.strips = true;
      state.dirty.bridge = true;
      state.dirty.overview = true;
      break;
  }
}
