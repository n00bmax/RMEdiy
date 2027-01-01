/* The one animation loop, and how fast it is running. */

/* Meters repaint on their own clock, not the display's.
 *
 * Painting every animation frame meant that on a 190-channel interface the
 * overview re-filtered every channel, took a Math.max per channel and built a
 * 190-key string sixty times a second. That is far more than meters need and
 * it made the whole page sluggish - including the buttons, which is why the
 * colour sync toggle felt dead when the server side was working perfectly.
 *
 * The EQ is not metered, so it is painted only when marked dirty. */
/* TotalMix sends about 20 level messages a second per channel - measured on
 * the wire, and it is the ceiling, not something this end can raise.
 * Painting at 60 rather than 30 does not invent data; it gives the
 * ballistics about three steps across each gap instead of one and a half,
 * which is the difference between motion that glides and motion that steps.
 * It costs nothing now that the theme colours and container widths are
 * cached instead of being re-measured on every draw call. */
const METER_FPS = 60;
/* The paint gate, with slack, and the slack is the whole point.
 *
 * METER_FPS is 60 and a display is 60 Hz, so `now - lastPaintAt >= 16.667`
 * is a gate set to exactly the interval it is being handed. requestAnimation
 * Frame timestamps jitter either side of the refresh interval by a fraction
 * of a millisecond, so roughly half the frames arrive at 16.4 or 16.6 ms and
 * are rejected - then the next one, at 33 ms, is accepted. The meters paint
 * 60, 30, 60, 30 times a second in no pattern, which is seen as a stutter on
 * a slow-moving bar and is invisible in every counter: the page reports a
 * healthy 50-plus fps, paint cost stays at a millisecond, no frame is long,
 * and the stream underneath is arriving at a clean 20 Hz.
 *
 * Three milliseconds of slack is far less than one frame at any refresh rate
 * this runs at, so it cannot let a second paint through within one vsync,
 * and it puts the gate below the jitter band instead of inside it. */
function meterFrameMs() {
  const fps = Number(meterOpts.paintFps) || METER_FPS;
  return 1000 / fps - 3;
}
let lastPaintAt = 0;
/* Render diagnostics.
 *
 * "The meters feel laggy" cannot be settled from the server: levels can leave
 * it perfectly on time while the page still stutters, and the reverse is just
 * as possible. So the page times itself and posts a summary to
 * /api/console/stats every two seconds, where it can be read with curl while
 * someone is actually looking at the thing.
 *
 * Three numbers matter and they mean different things. frame_* is how often a
 * frame ran. paint_* is how long the painting itself took. data_age_* is how
 * old the newest meter frame was when it was painted - so a large data_age
 * beside a healthy fps says the source is slow, which no amount of client
 * work can fix. */
/* Which build of this file is running.
 *
 * index.html points at app.js?v=<hash>, so the page can say so and a stale
 * tab is visible in /api/console/stats rather than merely suspected. Chasing
 * a rendering problem in a browser that is quietly running yesterday's
 * JavaScript is a very expensive way to spend an evening. */
const assetVersion = (() => {
  // The server stamps the build on <html data-build>. Prefer it: the ?v= on
  // this script is only app.js's own hash, while the build identity covers
  // every console file, so the two are different strings by design.
  try {
    const stamped = document.documentElement.dataset.build;
    if (stamped) return stamped;
  } catch { /* fall through */ }
  try {
    const src = (document.currentScript && document.currentScript.src) ||
      (document.querySelector('script[src*="app.js"]') || {}).src || "";
    return new URL(src, location.href).searchParams.get("v") || "unversioned";
  } catch { return "unknown"; }
})();
const perf = {
  client: `${Math.random().toString(36).slice(2, 8)}`,
  frameGaps: [],
  paints: [],
  dataAges: [],
  frames: 0,
  longFrames: 0,
  meterFrames: 0,
  reconnects: 0,
  windowStart: 0,
  lastReportAt: 0,
};
const PERF_REPORT_MS = 2000;
// A frame budget is 1000/60 = 16.7 ms; anything over 50 ms is a visible hitch.
const LONG_FRAME_MS = 50;
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}
/* What draws the page. The browser gives its canvases to the graphics card by itself, unless
 * that is switched off in its settings, and then everything here costs several times as much. */
let drawnByKept;
function drawnBy() {
  if (drawnByKept !== undefined) return drawnByKept;
  drawnByKept = "";
  try {
    const gl = document.createElement("canvas").getContext("webgl"), info = gl?.getExtension("WEBGL_debug_renderer_info");
    drawnByKept = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)).slice(0, 120) : "software";
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch { /* not worth an error */ }
  return drawnByKept;
}
const drawnBySoftware = () => /software|swiftshader|basic render|llvmpipe/i.test(drawnBy());
/* Whether to draw less sharply. Three slow reports in a row are needed, and it only stays if
 * it helped: a slow screen or a busy computer is not a reason for a blurred one. Another page
 * starts sharp again. What is measured is never touched, only how it is drawn. */
const ease = { view: null, low: false, bad: 0, seen: 0, was: 0, tried: false };
function easeDrawing(e, view, fps, target) {
  if (e.view !== view) Object.assign(e, { view, low: false, bad: 0, tried: false });
  else if (e.low) {
    e.seen += 1;
    if (e.seen === 3 && fps < e.was * 1.15) e.low = false;
  } else if (!e.tried) {
    e.bad = fps < target * 0.6 ? e.bad + 1 : 0;
    if (e.bad === 3) Object.assign(e, { low: true, tried: true, seen: 0, was: fps });
  }
  return e.low;
}
function reportPerf(now) {
  const windowMS = now - perf.windowStart;
  if (windowMS <= 0) return;

  const gaps = perf.frameGaps.slice().sort((a, b) => a - b);
  const paints = perf.paints.slice().sort((a, b) => a - b);
  const ages = perf.dataAges.slice().sort((a, b) => a - b);

  const body = {
    client: perf.client,
    asset_version: assetVersion,
    view: state.view,
    drawn_by: drawnBy(),
    frames: perf.frames,
    window_ms: Math.round(windowMS),
    fps: +(perf.frames / (windowMS / 1000)).toFixed(1),
    frame_p50_ms: +percentile(gaps, 50).toFixed(2),
    frame_p95_ms: +percentile(gaps, 95).toFixed(2),
    frame_worst_ms: +(gaps[gaps.length - 1] || 0).toFixed(2),
    long_frames: perf.longFrames,
    paint_p50_ms: +percentile(paints, 50).toFixed(2),
    paint_p95_ms: +percentile(paints, 95).toFixed(2),
    paint_worst_ms: +(paints[paints.length - 1] || 0).toFixed(2),
    dropped_frames: Math.max(0, Math.round(windowMS * (meterOpts.paintFps || 60) / 1000) - perf.frames),
    meter_frames: perf.meterFrames,
    meter_hz: +(perf.meterFrames / (windowMS / 1000)).toFixed(1),
    data_age_p50_ms: +percentile(ages, 50).toFixed(1),
    data_age_max_ms: +(ages[ages.length - 1] || 0).toFixed(1),
    socket_open: !!(liveSocket && liveSocket.readyState === 1),
    reconnects: perf.reconnects,
    channels: (state.channels || []).length,
    meter_keys: Object.keys(state.meters || {}).length,
  };

  if (perf.frames) perf.last = body;
  if (window.devicePixelRatio > 1) setPlainDrawing(easeDrawing(ease, state.view, body.fps, meterOpts.paintFps || METER_FPS));
  // keepalive so a report still lands if the tab is closing.
  try {
    fetch("/api/console/stats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => { /* diagnostics must never break the page */ });
  } catch { /* ditto */ }

  perf.frameGaps.length = 0;
  perf.paints.length = 0;
  perf.dataAges.length = 0;
  perf.frames = 0;
  perf.longFrames = 0;
  perf.meterFrames = 0;
  perf.windowStart = now;
  perf.lastReportAt = now;
}
/* A page that has closed is not a stale page, but its last report used to
 * count as one for thirty seconds after every rebuild. */
window.addEventListener("pagehide", () => {
  try {
    navigator.sendBeacon?.("/api/console/stats",
      JSON.stringify({ client: perf.client, closing: true }));
  } catch { /* diagnostics must never break the page */ }
  /* The browser may keep this page frozen for the back button, with its
   * socket open and nobody reading it. If the page comes back, the socket's
   * own close handler reconnects. */
  liveSocket?.close();
});
window.addEventListener("pageshow", (e) => { if (e.persisted) perf.lastReportAt = 0; });
function notePerfFrame(now, paintMS) {
  if (!perf.windowStart) { perf.windowStart = now; perf.lastReportAt = now; }
  if (lastFrameAt) {
    const gap = now - lastFrameAt;
    perf.frameGaps.push(gap);
    if (gap > LONG_FRAME_MS) perf.longFrames += 1;
  }
  perf.frames += 1;
  perf.paints.push(paintMS);
  if (state.lastMeterAt) perf.dataAges.push(now - state.lastMeterAt);
  if (now - perf.lastReportAt >= PERF_REPORT_MS) reportPerf(now);
}
let silentCheckedAt = 0, headerPaintedAt = 0;
function frame(now) {
  if (state.view === "dash") {
    /* Gated like every other view. The dash had no gate at all, so a
     * board carrying a few hundred meter faces repainted on every
     * animation frame regardless of the setting, while the overview
     * beside it honoured one - which is why a big dash felt worse than
     * the same meters on the home page. */
    if (now - lastPaintAt >= meterFrameMs()) {
      const t0 = performance.now();
      lastPaintAt = now;
      openTextWindow(now);
      levelsAt(meterOpts.meterPoint, () => paintDash(now));
      notePerfFrame(now, performance.now() - t0);
      frameShown(now);
    }
    requestAnimationFrame(frame);
    return;
  }
  if (state.view === "adi") {
    // dirty.adi was set on every ADI status frame and consumed nowhere, so
    // the page only moved when something called updateADIValues() by hand.
    const t0 = performance.now();
    if (state.dirty.adi) {
      paintADIState();
      updateADIValues();
      paintADICurves();
      state.dirty.adi = false;
    }
    notePerfFrame(now, performance.now() - t0);
    frameShown(now);
    requestAnimationFrame(frame);
    return;
  }

  if (state.view === "hardware") {
    // The screens are the only moving part of this page, and they move at
    // the meter rate rather than the frame rate.
    if (now - lastPaintAt >= meterFrameMs()) {
      const t0 = performance.now();
      lastPaintAt = now;
      openTextWindow(now);
      paintRigScreens(now);
      paintRigMeters(now);
      paintRigDiagrams();
      /* A socket's tone is lock and routing state, which changes on a
       * scale of seconds. It was recomputed on every paint - every socket
       * of every unit, plus a DOM query - which is work in the same frame
       * as the meters for nothing that moves. */
      refreshRigTonesNow(now);
      refreshRigLamps();
      notePerfFrame(now, performance.now() - t0);
    }
    frameShown(now);
    requestAnimationFrame(frame);
    return;
  }

  if (state.view === "eq") {
    const t0 = performance.now();
    if (state.dirty.eq) { paintEQ(); state.dirty.eq = false; }
    notePerfFrame(now, performance.now() - t0);
    frameShown(now);
    requestAnimationFrame(frame);
    return;
  }

  if (now - lastPaintAt >= meterFrameMs()) {
    const t0 = performance.now();
    lastPaintAt = now;
    openTextWindow(now);
    if (state.view === "surround") {
      levelsAt(meterOpts.meterPoint, () => paintSurround(now));
    } else if (state.view === "mixer") {
      if (now - silentCheckedAt >= 500) { silentCheckedAt = now; refreshSilent(); }
      levelsAt(meterOpts.mixerPoint, () => paintStripMeters(now), stripMeters() !== "rms"); state.dirty.strips = false; }
    else if (state.view === "meters") { levelsAt(meterOpts.meterPoint, () => paintBridge(now)); state.dirty.bridge = false; }
    else if (state.view === "overview") {
      // Small pictures of what arrives 20 times a second.
      const small = now - headerPaintedAt >= 45 && inView($("#device-rail"));
      if (small) headerPaintedAt = now;
      for (const { canvas, spec, slug } of small ? headerScreens : []) {
        RIG_SCREENS[spec.draw](canvas.getContext("2d"), canvas.width, canvas.height, now, spec, rigScanFor(slug));
      }
      if (small) updatePanelLamps(headerLamps);
      levelsAt(meterOpts.meterPoint, () => overviewMonitor.paint(now));
      if (textFrame) paintSpeakerBar();
      levelsAt(meterOpts.meterPoint, renderOverviewMeters);
      levelsAt(meterOpts.meterPoint, () => paintDash(now));
      state.dirty.overview = false;
    }
    notePerfFrame(now, performance.now() - t0);
    frameShown(now);
  }
  requestAnimationFrame(frame);
}
let deviceTick = 0;
setInterval(() => {
  state.fps = state.frames;
  state.frames = 0;
  const live = Object.keys(state.meters).length > 0;
  $("#meters-empty").hidden = live || !state.status?.totalmix?.enabled;
  // The rail carries the meter rate, so refresh it once a second, and
  // re-read the registry less often since devices appear rarely.
  if (state.view === "overview") renderStatus();
  if (++deviceTick % 10 === 0) loadDevices();
}, 1000);
