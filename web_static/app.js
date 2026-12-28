/* RMEdiy console.
 *
 * State arrives over one websocket (/ws) as {type, data, ts} frames; control
 * goes back over the authenticated REST endpoints. A lost socket costs live
 * updates, never control.
 *
 * Two rendering rules keep this fast with a 190-channel interface:
 *   - Frames never paint. They mark state dirty; one requestAnimationFrame
 *     loop paints whichever view is on screen.
 *   - Controls are built once and then written into. A control the user is
 *     dragging, or one with a write in flight, is never overwritten by
 *     incoming feedback.
 */

const $ = (q, root = document) => root.querySelector(q);
const $$ = (q, root = document) => Array.from(root.querySelectorAll(q));

const MIN_DB = -65;
const MAX_DB = 6;
/* Peak ballistics are defaults, not constants: the hold time is a meter
 * setting. peakHoldMs() is read per frame rather than captured, so changing
 * it takes effect on the next paint instead of on the next reload. */
const PEAK_HOLD_MS_DEFAULT = 1200;
// Read per frame, so a change takes effect on the next paint.
const peakFallDbS = () => meterOpts.peakFallDbS;
const peakHoldMs = () => meterOpts.holdMs;

/* The advanced meter settings, behind the gear on the Signal panel.
 *
 * These are display choices, so they live in the browser rather than in
 * config.yaml - two people watching the same RMEdiy should be able to
 * disagree about whether their meters are upright. */
const METER_OPTS_KEY = "rmediy.meterOpts";
const meterOpts = {
  orientation: "horizontal", // horizontal | vertical, for digital + dorrough
  autoScale: false,          // pick the floor from the signal
  /* Which mixer rows are drawn narrow, by bus, and the strips that differ
     from their row: "out/6" -> "wide" | "narrow". */
  narrowRows: [],
  stripWidths: {},
  /* The user's own order per row, as channel keys. Empty is TotalMix's. */
  stripOrder: { input: [], playback: [], output: [] },
  /* The four group colours, as hex. Empty means "use the theme token",
     which is what the defaults below resolve to at boot - so a user who
     never opens the picker gets the theme, and one who does gets their
     own and keeps it across themes. Groups are a personal mapping (which
     colour means the surround bed) so this belongs with the other
     display settings in localStorage, not in config.yaml. */
  groupColours: ["", "", "", ""],
  /* The mixer's floor, which is the mixer's alone. */
  mixerHideSilent: false,
  mixerSilentLoops: false,
  mixerFeeds: "mark",
  /* Which rail blocks are folded shut, by id. */
  railShut: [],
  activeHold: 8,             // seconds a channel stays "active" after it goes quiet
  /* How often the meter faces repaint. The source is about 20 Hz, so the
   * frames between samples are showing the ballistics interpolating -
   * real smoothness, but bought at a cost that scales with how many
   * faces are on screen. On a board with a few hundred of them, halving
   * the paint rate halves the work and the bars still read as moving. */
  paintFps: 60,
  // Jitter buffer per face, ms; 0 draws each reading on arrival. The digital
  // face is otherwise near-instant, so the delay is most of its lag and it
  // gets the shortest; the VU and Dorrough are slow by design and hide it.
  delayDigital: 60,
  delayAnalogue: 100,
  delayDorrough: 100,
  /* "loudness" is the instrument: an average bar with the peak floating above
   * it. "level" draws the digital meter's reading on the same face. */
  dorroughMode: "level",
  dorroughGap: 5,            // unlit LEDs under the Dorrough's dot and held mark
  // Where a held peak comes from: "device" uses TotalMix's own, from a second
  // remote slot with Peak Hold on, whenever that slot is talking, and holds
  // locally otherwise; "local" always holds here.
  holdSource: "device",
  /* What colour a held peak is drawn in. It is its own setting because
   * the default sits close to the top of the Dorrough's own band ramp,
   * and on a face whose live peak is already near the top the held mark
   * can be hard to pick out from the segments around it. Every value is
   * a theme token, so both themes stay in step and nothing here hard
   * codes a colour. "band" turns the distinct mark off and draws the
   * held peak in whatever colour that part of the scale already uses. */
  holdColour: "peak",
  reference: -18,            // 0 VU alignment in dBFS: -14, -18 (EBU), -20 (SMPTE)
  holdMs: PEAK_HOLD_MS_DEFAULT,
  columns: 0,                // 0 = fit to width
  readout: true,             // the numeric dB alongside each meter
  floor: 60,                 // mirrors state.meterFloor
  /* One floor for every face, or one per face.
   *
   * Shared is the default and was the only behaviour: all three faces then
   * agree about what "nothing" is, which is what you want when comparing
   * them. But they do not want the same number. A digital ladder is happy at
   * -60; a VU pinned at its stop below -38 dBFS and a Dorrough stretched
   * over 56 VU both want a tighter one, and changing it for them used to
   * change it for the ladder too. Only one face is ever on screen, so "per
   * face" is just keying the floor by the face that is showing. */
  floorPerFace: false,
  floorBy: { digital: 60, analogue: 40, dorrough: 40 },
  peakHold: true,            // mirrors state.peakHold
  stereo: true,              // pair channels and show dual meters
  pairOverrides: {},         // "bus/index" -> "stereo" | "mono"
  /* layout -> { speakerId: "bus/index" }. Empty means derive positionally
     from First channel, which is what every version before this did. */
  surroundPatch: {},
  /* The Surround page's own layout, bus and first channel. They lived only
   * in memory, so every reload - and the console reloads itself after every
   * rebuild - put a page set to 7.1 back on 5.1. */
  surroundLayout: "5.1",
  surroundBus: "out",
  surroundBase: 0,
  lfeTrim: 10,               // dB added to the LFE before it is displayed
  foldedRows: [],            // mixer rows collapsed to their header

  /* Ballistics. These were five constants scattered across the file, which
   * made "the meters feel slow" an argument rather than a setting. The
   * defaults are the measured ones documented below; changing them changes
   * what tools/ballistics-check.mjs measures, which is the point. */
  peakAttackMs: 12,          // digital rise, near-instant
  peakReleaseDbS: 48,        // digital fall, dB per second
  avgTauMs: 120,             // Dorrough average, dB-domain
  vuTauMs: 300,              // true VU integration - 300 ms is the standard
  peakFallDbS: 22,           // how fast a held peak slides once the hold ends
};

const BALLISTIC_KEYS = ["peakAttackMs", "peakReleaseDbS", "avgTauMs", "vuTauMs", "peakFallDbS"];
const BALLISTIC_DEFAULTS = { peakAttackMs: 12, peakReleaseDbS: 48, avgTauMs: 120, vuTauMs: 300, peakFallDbS: 22 };

/* Three named points on the same curve, so "make it quicker" is one click
 * rather than five numbers the user has to reason about together. */
const BALLISTIC_PRESETS = {
  fast:     { peakAttackMs: 5,  peakReleaseDbS: 90, avgTauMs: 60,  vuTauMs: 150, peakFallDbS: 40 },
  standard: { ...BALLISTIC_DEFAULTS },
  slow:     { peakAttackMs: 30, peakReleaseDbS: 20, avgTauMs: 300, vuTauMs: 600, peakFallDbS: 10 },
};

function ballisticPresetName() {
  for (const [name, preset] of Object.entries(BALLISTIC_PRESETS)) {
    if (BALLISTIC_KEYS.every((k) => meterOpts[k] === preset[k])) return name;
  }
  return "custom";
}

function loadMeterOpts() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(METER_OPTS_KEY) || "null"); } catch { /* private mode */ }
  if (saved && typeof saved === "object") {
    for (const key of Object.keys(meterOpts)) {
      if (saved[key] === undefined) continue;
      if (Array.isArray(meterOpts[key])) {
        if (Array.isArray(saved[key])) meterOpts[key] = saved[key];
      } else if (typeof saved[key] === typeof meterOpts[key]) {
        meterOpts[key] = saved[key];
      }
    }
  }
}

/* Put the saved Surround page settings back into the page state and onto the
 * three selects, which otherwise carry the markup's 5.1 / Output / 0. */
function restoreSurroundPage() {
  if (SURROUND_LAYOUTS[meterOpts.surroundLayout]) surroundState.layout = meterOpts.surroundLayout;
  if (["in", "pb", "out"].includes(meterOpts.surroundBus)) surroundState.bus = meterOpts.surroundBus;
  surroundState.base = Math.max(0, Number(meterOpts.surroundBase) || 0);
  const set = (id, v) => { const el = $(id); if (el) el.value = String(v); };
  set("#surround-layout", surroundState.layout);
  set("#surround-bus", surroundState.bus);
  set("#surround-base", surroundState.base);
}

function saveMeterOpts() {
  // The two that also have a header control live in state; copy them across
  // so the sheet and the header cannot persist different answers.
  meterOpts.floor = Math.abs(state.meterFloor || 60);
  meterOpts.peakHold = !!state.peakHold;
  try {
    /* The writer marks itself, so the storage event below can tell its
       own write from another tab's. A tab that reloaded its own
       settings on every save would fight the control under the
       pointer. */
    meterOptsWroteAt = Date.now();
    localStorage.setItem(METER_OPTS_KEY, JSON.stringify(meterOpts));
  } catch { /* private mode */ }
}

let meterOptsWroteAt = 0;

/* Follow another tab's settings.
 *
 * These live in localStorage rather than in config.yaml because they
 * are display choices - two people watching the same RMEdiy should be
 * able to disagree about whether their meters are upright. But two
 * *windows* on one machine are one person, and they share the store,
 * so a change made in one and not the other meant the next write from
 * either clobbered the other's - last tab to touch a setting won, and
 * which tab that was is not something anyone tracks.
 *
 * `storage` only fires in the *other* tabs, never the one that wrote,
 * so this cannot loop; the timestamp guard is belt and braces for
 * browsers that have been known to fire it locally. */
function wireSettingsSync() {
  window.addEventListener("storage", (event) => {
    if (event.key !== METER_OPTS_KEY || !event.newValue) return;
    if (Date.now() - meterOptsWroteAt < 150) return;
    let next;
    try { next = JSON.parse(event.newValue); } catch { return; }
    if (!next || typeof next !== "object") return;
    Object.assign(meterOpts, next);
    // The two with a header control are mirrored into state, as on load.
    if (next.floor !== undefined) state.meterFloor = Math.abs(next.floor);
    if (next.peakHold !== undefined) state.peakHold = !!next.peakHold;
    if (typeof syncOptForm === "function") syncOptForm();
    if (typeof applyGroupColours === "function") applyGroupColours();
    if (typeof applyRowWidths === "function") applyRowWidths();
    invalidateWidths();
    buildStrips();
  });
}
const SAMPLE_RATE = 48000;

const state = {
  status: null,
  channels: [],
  channelsByKey: new Map(),
  adiModel: null,
  adiStatus: {},
  controls: [],
  devices: [],
  meters: {},
  peaks: new Map(),
  view: "overview",
  bus: "all",
  meterBus: "all",
  meterFloor: 60,
  dashBoards: null,   // null = never chosen, so the default board applies
  dashId: null,
  meterStyle: "digital",
  signalBus: "active",
  submix: null,
  deviceId: null,
  // Rig view: the last MADI scan, and which side of the units to show.
  madi: null,
  rigFace: "both",
  // Port markers are off by default. A photograph with a dozen rings
  // drawn on it is harder to read than the photograph, and most of the
  // time the question is "what is this unit" rather than "what is
  // plugged into it". The toggle is for the second question.
  rigConns: false,
  /* Kept only as the floor's lower bound. "Active" used to be a second,
   * independent floor at -80 dB while the meters drew to -60, so a channel
   * at -70 was listed as live and then drawn as nothing at all - the Signal
   * panel's count and its own meters disagreed about the same channel.
   * signalFloor() is the one answer now; this is what it falls back to
   * before the meter floor is known. */
  signalFloor: -80,
  sends: [],
  mainDestination: undefined,
  peakHold: true,
  hideIdle: true,
  search: "",
  hideSilent: false,
  adiSection: "all",
  eqChannel: 3,
  eqSide: "left",
  retry: 0,
  frames: 0,
  fps: 0,
  lastMeterAt: 0,
  dirty: { strips: true, bridge: true, eq: true, adi: true, overview: true },
  /* key -> the value we optimistically wrote, or undefined for a write
     whose value is not a single number. A Set would do for "is a write in
     flight", but the value is what lets a repaint show what you just did
     rather than what the device last told us. */
  pending: new Map(),
  identity: null,
  canWrite: true,
};

/* ---------------------------------------------------------------- helpers */

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function formatDB(db) {
  if (db === undefined || db === null || Number.isNaN(db)) return "--";
  if (db <= MIN_DB) return "-∞";
  return (db > 0 ? "+" : "") + db.toFixed(1);
}

function formatHz(hz) {
  if (hz >= 1000) return `${(hz / 1000).toFixed(hz % 1000 === 0 ? 0 : 2)}k`;
  return `${Math.round(hz)}`;
}

function formatValue(meta, value) {
  if (value === undefined || value === null) return "--";
  if (meta.kind === "enum") {
    const options = meta.options || [];
    return options[Math.round(value)] ?? String(value);
  }
  if (meta.kind === "toggle") return value ? "ON" : "OFF";
  if (meta.unit === "Hz") return `${formatHz(value)} Hz`;
  const decimals = meta.step >= 1 ? 0 : meta.step >= 0.1 ? 1 : 2;
  const text = value.toFixed(decimals);
  return meta.unit ? `${text} ${meta.unit}` : text;
}

function notify(message, kind = "info") {
  const el = $("#toast");
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add("show");
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => el.classList.remove("show"), kind === "error" ? 5200 : 2400);
}

async function request(path, options = {}) {
  const key = $("#api-key")?.value.trim() || "";
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(key ? { "X-RMEdiy-Key": key } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { error: text }; }
  if (!res.ok) throw new Error(body?.error || res.statusText);
  return body;
}

async function post(path, payload, label) {
  try {
    return await request(path, { method: "POST", body: JSON.stringify(payload) });
  } catch (err) {
    notify(`${label}: ${err.message}`, "error");
    throw err;
  }
}

/* Coalesce rapid writes from a dragged control: one request per window, last
 * value wins, so a fader drag does not become a hundred HTTP calls. */
const writeQueue = new Map();   // key -> { next, done }

/* One write at a time per control, and always the newest value.
 *
 * Requests sent side by side can arrive in any order, and an old value landing
 * last leaves the device somewhere the control is not. So while one is on its
 * way, only the latest value waits. This keeps a drag live as well: waiting
 * for the pointer to pause sent nothing until it did. */
function latestWrite(key, send, delay = 0) {
  const running = writeQueue.get(key);
  if (running) { running.next = send; return running.done; }
  const entry = { next: send };
  writeQueue.set(key, entry);
  entry.done = (async () => {
    try {
      while (entry.next) {
        const go = entry.next;
        entry.next = null;
        await go();
        if (delay) await new Promise((ok) => setTimeout(ok, delay));
      }
    } finally {
      writeQueue.delete(key);
    }
  })();
  return entry.done;
}

function queueWrite(key, path, payload, label, delay = 40) {
  state.pending.set(key, typeof payload?.value === "number" ? payload.value : undefined);
  latestWrite(key, async () => {
    try { await post(path, payload, label); } catch { /* reported */ }
  }, delay).then(() => { if (!writeQueue.has(key)) state.pending.delete(key); });
}

/* ---------------------------------------------------------- meter maths */

/* Meter scale.
 *
 * A linear dB scale wastes most of the bar on levels nobody cares about: at a
 * -60 floor, everything from -60 to -20 takes two thirds of the travel and
 * the musical range is squeezed into the top third. TotalMix and DigiCheck
 * both taper their scales - compressed at the bottom, open at the top - which
 * is why their meters look alive. These anchors follow the spacing printed on
 * TotalMix's own fader scale; values between them are interpolated. */
const METER_CURVE = [
  [-90, 0.00], [-60, 0.15], [-50, 0.23], [-40, 0.31], [-30, 0.42],
  [-20, 0.55], [-12, 0.68], [-6, 0.82], [-3, 0.91], [0, 1.00],
];

function meterCurve(db) {
  if (db <= METER_CURVE[0][0]) return 0;
  if (db >= 0) return 1;
  for (let i = 1; i < METER_CURVE.length; i += 1) {
    const [x1, y1] = METER_CURVE[i];
    if (db <= x1) {
      const [x0, y0] = METER_CURVE[i - 1];
      return y0 + ((db - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return 1;
}

/* meterPercent maps dBFS onto the bar, renormalised so the selected floor is
 * still the bottom of the scale. */
/* Auto scale: the smallest floor that still contains the quietest channel
 * carrying signal, so the bars use their full length instead of all bunching
 * against one end.
 *
 * Re-chosen twice a second with a 3 dB deadband, because a floor that
 * switches on a transient makes every meter on the page jump at once - the
 * scale moving is far more distracting than a bar being short. */
const AUTO_FLOORS = [40, 60, 90];
const AUTO_RECHECK_MS = 500;
const AUTO_DEADBAND_DB = 3;
let autoScaleState = { floor: 60, at: -1e9 };

function autoFloor(now) {
  if (now - autoScaleState.at < AUTO_RECHECK_MS) return autoScaleState.floor;
  autoScaleState.at = now;
  const live = Object.values(state.meters).filter((v) => typeof v === "number" && v > -120);
  if (!live.length) return autoScaleState.floor;
  // The quietest channel that is doing anything, ignoring the ones sitting
  // at the very bottom - a muted input should not drag the scale to -90.
  const loudest = Math.max(...live);
  const active = live.filter((v) => v > loudest - 60);
  const quietest = Math.min(...active);
  const wanted = AUTO_FLOORS.find((f) => quietest > -f + AUTO_DEADBAND_DB)
    ?? AUTO_FLOORS[AUTO_FLOORS.length - 1];
  if (wanted !== autoScaleState.floor) {
    // The strips' printed scale is baked into their markup, so it has to be
    // reprinted when the floor moves under it.
    state.dirty.strips = true;
    buildStrips();
    // Only widen on demand; narrowing needs the signal to clear the deadband
    // at the narrower floor too, which the find() above already enforces.
    autoScaleState.floor = wanted;
    dorroughTickCache.lo = null;
  }
  return autoScaleState.floor;
}

/* The floor every face reads. One place, so auto scale reaches all of them. */
function showFloor(value) {
  for (const id of ["#meter-scale", "#overview-scale", "#opt-floor", "#surround-scale"]) {
    const node = document.querySelector(id);
    if (node && node.value !== String(value)) node.value = String(value);
  }
}
function meterFloor(now = performance.now()) {
  if (meterOpts.autoScale) return autoFloor(now);
  if (meterOpts.floorPerFace) {
    const own = meterOpts.floorBy?.[state.meterStyle];
    if (own) return Math.abs(own);
  }
  return Math.abs(state.meterFloor || 60);
}
/* The floor the controls should show and write: the active face's own when
 * they are kept apart, the shared one otherwise. */
/* What counts as "there is signal here". It is the floor the meters are
 * drawing to, so a channel the list calls active is one you can actually see
 * move - with a guard, because a -40 dB floor would otherwise hide channels
 * that are quietly doing their job and make the desk look half dead. */
function signalFloor(now = performance.now()) {
  return Math.min(state.signalFloor, -Math.abs(meterFloor(now)));
}

function activeFloor() {
  if (meterOpts.floorPerFace) {
    const own = meterOpts.floorBy?.[state.meterStyle];
    if (own) return Math.abs(own);
  }
  return Math.abs(state.meterFloor || 60);
}

/* The mixer page's floor, and the only meter setting it reads.
 *
 * The mixer is deliberately *pure*: a desk strip shows the level the
 * device reported, drawn to a scale you choose on that page, and
 * nothing else. None of the meter-face settings reach it - not auto
 * scale, not the per-face floors, not the LFE display trim, not the
 * hold colour, not the ballistics presets. Those exist to make the
 * Signal, Surround and dash faces readable as *displays*; a mixer
 * strip is an instrument, and an instrument that quietly rescales
 * itself, or trims one channel by 10 dB, is lying about the desk.
 *
 * This is also why the floor select lives in the mixer toolbar rather
 * than in the Meters settings sheet. It governs this page only, and
 * changing it changes nothing anywhere else. */
function meterPercent(db, floor) {
  if (db === undefined || db === null) return 0;
  const base = meterCurve(-Math.abs(floor));
  if (base >= 1) return 0;
  return clamp(((meterCurve(db) - base) / (1 - base)) * 100, 0, 100);
}

/* Meter ballistics.
 *
 * TotalMix sends a level when it changes, about 20 times a second per channel
 * once its Peak Hold and bandwidth limiter are both off. Drawing that
 * directly still steps, because the page paints three times per update, so
 * the displayed value is integrated every animation frame and the motion
 * stays smooth however often the device speaks.
 *
 * The integration matters less than it did. These constants were chosen when
 * the source was throttled to 2-4 Hz and the ballistics were carrying the
 * display across 400 ms gaps; now the release at 48 dB/s is quicker than the
 * fall TotalMix itself sends (17 dB/s), so on an ordinary decay the bar
 * simply tracks the source and the release never binds. It still earns its
 * place for a step change, for classic mode, and for a host that has gone
 * quiet. Measured against TotalMix's own meters, which have an effective
 * time constant of 453 ms from a screen recording with both in frame.
 * tools/ballistics-check.mjs keeps this honest and drives at the real rate. */
const releaseDbS = () => meterOpts.peakReleaseDbS;
const peakAttackS = () => meterOpts.peakAttackMs / 1000;
const displayedLevels = new Map();
let lastFrameAt = 0;

/* Peak ballistics.
 *
 * The rise used to be instantaneous. That is what a sample-accurate PPM does,
 * but the levels here land only about seven times a second, so an instant
 * rise meant the bar sat still for five frames and then jumped - the stutter
 * that reads as lag even though the paint loop is running fine. A real PPM
 * has an integration time of around 10 ms, so a short attack is the more
 * faithful behaviour as well as the smoother one: the rise now spreads over
 * two or three frames instead of landing in one.
 *
 * Both edges are time-based, so the shape is the same at any frame rate. */
/* Each integrator steps a key at most once per frame.
 *
 * The step is the time since the last *frame*, not since this key was last
 * advanced, so a second call for the same key in the same frame applied the
 * whole step again: twice the attack, twice the release, twice the
 * integration. Nothing has to be wrong for that to happen - a meter wall
 * and a surround card showing the same channel do it, and so do two
 * surround cards with overlapping speakers. The meter then responds at a
 * speed that depends on how many cards happen to show it. A repeat call in
 * the same frame now returns the value the first one produced. */
const steppedAt = new Map();

function steppedThisFrame(tag, key, now) {
  const k = tag + key;
  if (steppedAt.get(k) === now) return true;
  steppedAt.set(k, now);
  return false;
}

function ballistic(key, target, now) {
  if (target === undefined || target === null) return null;
  if (steppedThisFrame("p|", key, now) && displayedLevels.has(key)) return displayedLevels.get(key);
  const dt = lastFrameAt ? Math.min((now - lastFrameAt) / 1000, 0.25) : 0;
  const previous = displayedLevels.get(key);
  if (previous === undefined || dt <= 0) {
    displayedLevels.set(key, target);
    return target;
  }
  let value;
  if (target >= previous) {
    const alpha = 1 - Math.exp(-dt / peakAttackS());
    value = previous + (target - previous) * alpha;
    // Stop chasing an asymptote once the gap is inaudible.
    if (target - value < 0.05) value = target;
  } else {
    value = Math.max(target, previous - releaseDbS() * dt);
  }
  displayedLevels.set(key, value);
  return value;
}

/* A jitter buffer for the level stream.
 *
 * TotalMix sends about 20 Hz per channel, but not evenly: measured on the
 * live UFX+, the median gap is 42 ms and one in ten is 83 ms or more, up to
 * 160 ms - a missed beat or two roughly once a second. Drawn on arrival, a
 * missed beat is the bar standing still and then jumping, which is the
 * stutter, and no paint rate or ballistic can hide it because the reading
 * simply is not there yet. The page was fine throughout: 59 fps, 5 ms paint.
 *
 * So each reading is kept with the time it arrived, and the faces are drawn
 * a face's delay (delayFor) in the past, on the straight line between the two real
 * readings either side. Every reading the device sent is still drawn,
 * exactly, just later; nothing beyond the line between two of them is
 * invented. A gap longer than the delay still holds, because there is
 * nothing to draw towards. */
const meterHist = new Map();     // key -> { t: [], v: [] }, oldest first
const METER_HIST_LEN = 8;

// The Dorrough face in level mode is a digital meter in every way but looks.
const dorroughIsLevel = () => meterOpts.dorroughMode === "level";
const levelFace = (face) => (face === "dorrough" && dorroughIsLevel() ? "digital" : face);

function delayFor(asked) {
  const face = levelFace(asked);
  const ms = face === "analogue" ? meterOpts.delayAnalogue
    : face === "dorrough" ? meterOpts.delayDorrough
    : meterOpts.delayDigital;
  return Number(ms) > 0 ? Number(ms) : 0;
}

function noteMeterArrivals(data, t) {
  if (!(delayFor("digital") || delayFor("analogue") || delayFor("dorrough"))) {
    if (meterHist.size) meterHist.clear();
    return;
  }
  for (const key in data) {
    const v = data[key];
    if (typeof v !== "number" || key.startsWith("madi/")) continue;
    let h = meterHist.get(key);
    if (!h) { h = { t: [], v: [] }; meterHist.set(key, h); }
    const n = h.t.length;
    // The snapshot repeats a channel nothing new arrived for.
    if (n && h.v[n - 1] === v) continue;
    // A long pause was a level holding, not a slow ramp towards the next one.
    if (n && t - h.t[n - 1] > 250) { h.t.push(t - 50); h.v.push(h.v[n - 1]); }
    h.t.push(t);
    h.v.push(v);
    if (h.t.length > METER_HIST_LEN) {
      h.t.splice(0, h.t.length - METER_HIST_LEN);
      h.v.splice(0, h.v.length - METER_HIST_LEN);
    }
  }
  for (const key of meterHist.keys()) if (!(key in data)) meterHist.delete(key);
}

function meterLevel(key, face = "digital") {
  if (key.startsWith("monitor/")) {
    const [, id, side, index] = key.split("/");
    const pair = monitor.pairs[decodeURIComponent(id)];
    return pair?.online && pair.output?.index === Number(index) ? pair[side] : undefined;
  }
  const latest = state.meters[key];
  const delay = delayFor(face);
  const h = meterHist.get(key);
  if (latest === undefined || !h || !(delay > 0)) return latest;
  // A converter's meter is not TotalMix's stream: the ADI-8 QS reports one
  // of eight bands, and a line between two band edges crosses bands the
  // unit never reported. Its readings are drawn as they come.
  const at = performance.now() - delay;
  const ts = h.t, vs = h.v, n = ts.length;
  if (at >= ts[n - 1]) return vs[n - 1];
  if (at <= ts[0]) return vs[0];
  for (let i = n - 1; i > 0; i -= 1) {
    if (ts[i - 1] > at) continue;
    const a = vs[i - 1], b = vs[i];
    // A silent channel reads -Infinity; there is no line to that.
    if (!Number.isFinite(a) || !Number.isFinite(b)) return a;
    return a + (b - a) * ((at - ts[i - 1]) / (ts[i] - ts[i - 1]));
  }
  return vs[0];
}

function meterValues(key, face = "digital") {
  const l = meterLevel(`${key}L`, face);
  const r = meterLevel(`${key}R`, face);
  if (l !== undefined || r !== undefined) return [l ?? MIN_DB, r ?? MIN_DB];
  const mono = meterLevel(key, face);
  return mono === undefined ? [] : [mono];
}

/* TotalMix's own held peak for a meter key, when there is one to use.
 *
 * A second remote slot with Peak Hold on sends TotalMix's held peaks, and
 * the server forwards them as the holds frame while that slot is talking.
 * Undefined means "hold it yourself": the setting says local, the slot is
 * not set up, it has gone quiet, or it has nothing for this key. Never
 * below what is on screen, because the bar is drawn a smoothing delay late
 * and a hold the bar has not reached yet would otherwise sit under it. */
const HOLD_FEED_STALE_MS = 3000;

function deviceHold(meterKey, shownDb, isLfe = false) {
  if (meterOpts.holdSource === "local" || !meterKey || !state.holds) return undefined;
  if (!(performance.now() - (state.holdsAt || 0) < HOLD_FEED_STALE_MS)) return undefined;
  const held = state.holds[meterKey];
  if (typeof held !== "number") return undefined;
  const shown = lfeTrimmed(held, isLfe);
  return shownDb > shown ? shownDb : shown;
}

function holdFeedLive() {
  return meterOpts.holdSource !== "local" && !!state.holds &&
    Object.keys(state.holds).length > 0 &&
    performance.now() - (state.holdsAt || 0) < HOLD_FEED_STALE_MS;
}

function peakFor(key, db, now) {
  let entry = state.peaks.get(key);
  if (!entry || db >= entry.db) {
    entry = { db, since: now };
    state.peaks.set(key, entry);
    return db;
  }
  const held = now - entry.since;
  const hold = peakHoldMs();
  if (held <= hold) return entry.db;
  const fallen = entry.db - ((held - hold) / 1000) * peakFallDbS();
  if (fallen <= db) {
    state.peaks.set(key, { db, since: now });
    return db;
  }
  return fallen;
}

/* ------------------------------------------------------------ websocket */

function setLink(name, label) {
  $("#link-state").dataset.state = name;
  $("#link-label").textContent = label;
}

let liveSocket = null;

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${proto}//${location.host}/ws?delta=1&monitors=1`);
  liveSocket = socket;
  setLink("connecting", "link");

  socket.addEventListener("open", () => { state.retry = 0; setLink("live", "live"); });
  socket.addEventListener("message", (event) => {
    let frame;
    try { frame = JSON.parse(event.data); } catch { return; }
    if (frame.av) checkBuild(frame.av);
    handleFrame(frame);
  });
  socket.addEventListener("close", () => {
    setLink("down", "offline");
    // Nothing is arriving, so nothing is shown: a level left standing looks live.
    state.meters = {};
    monitor.pairs = {};
    state.dirty.strips = state.dirty.bridge = state.dirty.overview = true;
    perf.reconnects += 1;
    state.retry = Math.min(state.retry + 1, 6);
    setTimeout(connect, 400 * state.retry);
  });
  socket.addEventListener("error", () => socket.close());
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
/* Tell the server what the browser threw.
 *
 * An exception here is otherwise invisible from the server side: every
 * endpoint keeps answering and the only symptom is "that button does
 * nothing", which reads the same as a handler that was never bound, a page on
 * stale code, or a CSS fault. Reported, it is a stack trace with a line
 * number - readable at GET /api/console/errors. */
/* Reports are deduplicated and rate limited, because the frame loop can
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
    for (const c of changed) controlIndex.set(c.address, c.value);
    controlIndex.set("#src", out);
    controlIndexAt = out.length;
  }
  state.controls = out;
}

function sendsChanged() {
  buildSubmixOptions();
  applySubmixHighlight();
  if (state.view === "device") renderDevice();
}

function controlsChanged() {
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
  /* Two reasons to rebuild: the address space grew (the opening
     snapshot), or something that decides markup moved. Everything
     else is a value, and writes into the strips that exist. */
  const markupSig = controlMarkupSignature(state.channels);
  if (state.controls.length !== builtControlCount || markupSig !== builtControlSig) {
    builtControlCount = state.controls.length;
    builtControlSig = markupSig;
    buildStrips();
    if (state.view === "device") renderDevice();
  } else {
    updateStripValues();
    updateRackAndRail();
  }
}

function handleFrame(frame) {
  switch (frame.type) {
    case "monitors":
      monitor.pairs = frame.data || {};
      break;
    case "status": {
      const could = tmStatus().full_refresh;
      state.status = frame.data;
      state.dirty.adi = true;
      renderStatus();
      if (tmStatus().full_refresh !== could) renderMixRail();
      break;
    }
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
    case "holds":
      state.holds = frame.data || {};
      state.holdsAt = performance.now();
      break;
    case "meters":
      state.meters = frame.data || {};
      state.frames += 1;
      state.lastMeterAt = performance.now();
      noteMeterArrivals(state.meters, state.lastMeterAt);
      perf.meterFrames += 1;
      state.dirty.strips = true;
      state.dirty.bridge = true;
      state.dirty.overview = true;
      break;
  }
}

/* --------------------------------------------------------------- status */

function renderStatus() {
  const s = state.status;
  if (!s) return;
  const adi = s.adi || {};
  const tm = s.totalmix || {};
  const server = s.server || {};

  renderDeviceRail(server);
  renderMeterSync(s.meter_sync);
  renderDeviceQuick();
  if (s.meter_sync?.source) markSource(s.meter_sync.source);

  $("#brand-sub").textContent = `${adi.name || "No ADI-2"} · ${tm.enabled ? (tm.device || tm.name) : "TotalMix off"}`;
  $("#status-json").textContent = JSON.stringify(s, null, 2);
  /* How many channels there are is not a fact about the desk - it is a
   * count of what TotalMix has mentioned since RMEdiy connected. The only
   * full listing is the dump TotalMix sends when its remote controller is
   * enabled, so a RMEdiy that started afterwards sees nothing but the
   * channels that have since carried signal or had a send changed: a UFX+
   * with 94 inputs shows nine, and the other 85 look as though they do not
   * exist. The mirrored control count is the tell - a dump brings thousands
   * of addresses, and without one there are a handful - so say so here
   * rather than leaving a short list to be read as the whole desk. */
  const partial = tm.enabled && (tm.controls ?? 0) < 100;
  const hint = $("#mixer-hint");
  hint.textContent = tm.enabled
    ? `${state.channels.length} ch · ${tm.mode} osc${partial ? " · partial" : ""}`
    : "totalmix disabled";
  hint.title = partial
    ? "TotalMix only lists every channel in the dump it sends when its remote "
      + "controller is enabled, and RMEdiy started after that one. Silent "
      + "channels never announce themselves, so this list is the channels "
      + "that have carried signal since. Toggle In Use off and on in "
      + "TotalMix's OSC settings to get the rest; they are then cached and "
      + "survive the next restart."
    : "";
  hint.dataset.partial = partial ? "1" : "";
  hint.hidden = tm.enabled && !partial; // the rows already show their counts
}

/* The device rail is the multi-device view, built from /api/devices so it
 * shows whatever the server actually knows about: an ADI-2, every configured
 * TotalMix host, and any MADI units found on the MIDI bus. */
/* The dash: a page the user lays out.
 *
 * Every panel here already exists on one of the fixed pages; what was
 * missing was a way to put the three or four you actually watch on one
 * screen. The painters take a canvas rather than finding one by id, so a
 * card is a container plus a call to the same code the dedicated page runs -
 * nothing is drawn twice and nothing is reimplemented.
 *
 * The layout lives in the URL as well as in localStorage, which is what
 * makes it useful outside this browser: ?embed=1 drops the header and the
 * tabs, so the page is something a Home Assistant webpage card can point at
 * and get the real meters at 60 fps over RMEdiy's own websocket, rather than
 * entity states through the recorder. */
/* ---- the dash: several named dashboards, each a list of placed elements ---
 *
 * The first version was a tick list of four fixed panels, which answers
 * "show me the standard page" and nothing else. What a desk actually needs
 * is a page per job - one watching an AV receiver's eight surround returns
 * with the scope beside them, another watching the two main outputs - so a
 * dashboard is a named layout, an element is placed rather than enabled,
 * and an element that shows meters is told *which* meters.
 *
 * An item is {t, w, h, o}: type, column span 1-6, height units, options.
 * Short keys because the whole layout travels in a URL.
 */
/* The element registry. One definition per thing the console can draw, used
 * by whichever page wants it: the dash places them by name, and a view can
 * mount the same entry rather than carrying its own copy of the painter and
 * its own options. An element added here is available everywhere by
 * construction, which is the point - a surround scope on the surround page
 * and a surround scope on a dashboard must not be two pieces of code.
 */
/* Where a meter wall's cells come from, as a table rather than as a function
 * per wall. This is the same idea as the ADI-2 parameter table that generates
 * its controls: the thing that varies between four meter walls is which
 * channels they show and what to say when there are none, so that is the only
 * thing written down. Add an entry and the dash offers it, the palette names
 * it and the painter is already there.
 */
const METER_SOURCES = {
  chosen: {
    name: "Meter wall",
    // The one that answers "all 8 channels of the receiver": an explicit
    // list, in the order chosen, rather than whatever happens to be loud.
    opts: ["chans", "face", "cols"],
    w: 6, h: 6,
    cells: (o) => signalCells(dashChannels(o.chans)),
    empty: (o) => (o.chans
      ? "None of this card's channels exist any more."
      : "No meters chosen yet - open Options."),
  },
  live: {
    name: "Signal wall (active channels)",
    opts: ["bus", "face"],
    w: 12, h: 7,
    cells: (o, now) => signalCells(signalChannels(now, o.bus)),
    // Two different empties. "Nothing is loud enough" sends you to the floor
    // setting; "this bus has no metered channels" sends you to the filter.
    empty: (o) => {
      const code = dashBusCode(o.bus);
      if (code === "active") return "Nothing above the floor right now.";
      if (code === "all") return "No metered channels yet.";
      const names = Object.fromEntries(DASH_BUSES);
      return `No metered channels on ${names[code] || code}.`;
    },
  },
  main: {
    name: "Main Out",
    opts: ["face"],
    w: 4, h: 4,
    stackDorrough: true,
    cells: () => mainOutKeys().map((key, i) => ({
      key, keys: [key], label: ["L", "R"][i] || key,
    })),
    empty: () => "No main output reported.",
  },
  surround: {
    name: "Surround meters",
    opts: ["surround", "face"],
    w: 4, h: 7,
    // Already resolved speakers rather than channels, so this source hands
    // its levels to the surround painter instead of the generic wall.
    // "Follow the page" is the surround page's face, which is what this
    // card showed before it had a choice of its own.
    painter: (now, canvas, o = {}) => {
      const face = o.face || surroundState.style;
      paintSurroundMeters(now, surroundResolved(now, face, dashSurroundCfg(o)), canvas, face);
    },
    cells: () => [],
    empty: () => "No surround layout.",
  },
};

// The cells a source resolves to, by name. Exported in effect: anything that
// wants a wall asks for one of these rather than knowing how it is built.
function meterCells(source, o = {}, now = performance.now()) {
  const spec = METER_SOURCES[source];
  return spec ? spec.cells(o, now) : [];
}

/* One entry per meter wall, generated from METER_SOURCES rather than written
 * four times. Every one of them was the same three steps - resolve a channel
 * list, say something useful if it is empty, hand it to the wall - differing
 * only in the first step, which is the thing the source table holds. Adding a
 * source now adds a placeable element with no code here at all.
 *
 * The keys are the ones saved dashboards and shared links already carry, so
 * they are spelled out rather than taken from the source names.
 */
function meterElement(key, source) {
  const spec = METER_SOURCES[source];
  return [key, {
    name: spec.name,
    w: spec.w, h: spec.h,
    opts: spec.opts || [],
    paint: (now, canvas, o = {}) => {
      // A source may own its painter, where its levels are not channels -
      // the surround wall draws speakers, which are resolved elsewhere.
      if (spec.painter) { dashPlaceholder(canvas, null); return spec.painter(now, canvas, o); }
      const cells = spec.cells(o, now);
      if (!cells.length) { dashPlaceholder(canvas, spec.empty(o)); return; }
      dashPlaceholder(canvas, null);
      paintMeterCells(now, canvas, cells, o.face || state.meterStyle, {
        forceCols: o.cols || 0,
        stackDorrough: !!spec.stackDorrough,
        minWidth: source === "main" ? 220 : 240,
        fallbackWidth: source === "main" ? 260 : 640,
      });
    },
  }];
}

const ELEMENTS = {
  ...Object.fromEntries([
    meterElement("meters", "chosen"),
    meterElement("signal", "live"),
    meterElement("main", "main"),
    meterElement("faces", "surround"),
  ]),
  scope: {
    name: "Surround scope", w: 4, h: 9, square: true, opts: ["surround"],
    paint: (now, canvas, o = {}) =>
      paintSurroundScope(now, surroundResolved(now, surroundState.style, dashSurroundCfg(o)), canvas),
  },
  // The same rows the surround page draws, from the same function. This is
  // what an element being an element is supposed to mean: it was DOM bound
  // to one id, so it could only live on that page.
  balance: {
    name: "Channel difference", w: 4, h: 5, opts: ["surround"],
    paint: (now, canvas, o = {}) => {
      const cfg = dashSurroundCfg(o);
      paintBalance(now, surroundResolved(now, surroundState.style, cfg), canvas,
        cfg ? cfg.layout : surroundState.layout);
    },
  },
  eq: {
    name: "EQ curve", w: 6, h: 6, opts: ["chan"],
    paint: (now, canvas, o) => {
      const ch = (state.channels || []).find((c) => c.key === o.chan);
      if (!ch) {
        dashPlaceholder(canvas, o.chan
          ? `Channel ${o.chan} is not on this device.`
          : "No channel chosen yet - open Options.");
        return;
      }
      const bands = tmixBands(chanPrefix(ch), 3);
      if (!bands.length) {
        dashPlaceholder(canvas, `${ch.name || ch.key} has no EQ.`);
        return;
      }
      dashPlaceholder(canvas, null);
      drawEQCurve(canvas, bands, { compact: true, height: 150 });
    },
  },
  adi: {
    name: "ADI-2 status", w: 4, h: 5, opts: [],
    /* The field names here were guessed the first time and every row read
     * "-": /api/status.adi carries name, midi_port_in/out, parameter_sets,
     * status_loaded and the two timestamps - not volume or sample rate,
     * which live in the parameter model rather than the status block. A
     * card of dashes is indistinguishable from a device that is not there,
     * so it now says which it is. */
    html: () => {
      const adi = state.status?.adi;
      if (!adi || !adi.name) return `<p class="empty">No ADI-2 connected.</p>`;
      const ago = (iso) => {
        if (!iso) return "never";
        const secs = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
        return secs < 90 ? `${Math.round(secs)}s ago` : `${Math.round(secs / 60)}m ago`;
      };
      const rows = [
        ["Device", adi.name],
        ["MIDI", `in ${adi.midi_port_in} / out ${adi.midi_port_out}`],
        ["Parameter sets", adi.status_loaded ? adi.parameter_sets : "not loaded yet"],
        ["Last reply", ago(adi.last_update)],
        ["Last change", ago(adi.last_change)],
      ];
      return `<dl class="kv">${rows.map(([k, v]) =>
        `<dt>${esc(k)}</dt><dd>${esc(String(v))}</dd>`).join("")}</dl>`;
    },
  },
  note: {
    name: "Note", w: 4, h: 3, opts: ["text"],
    html: (o) => `<p class="dash-note-body">${esc(o.text || "Open Options to write something here.")}</p>`,
  },
};

const DASH_DEFAULT = [
  { t: "scope", x: 0, y: 0, w: 4, h: 9 },
  { t: "main", x: 4, y: 0, w: 8, h: 3 },
  { t: "faces", x: 4, y: 3, w: 8, h: 6 },
  { t: "signal", x: 0, y: 9, w: 12, h: 7 },
];

/* A channel list is stored as keys, so it survives a reorder of the desk,
 * and resolved in the order the user chose rather than the order the device
 * reports - the point of picking them by hand is deciding the order. */
function dashChannels(keys) {
  if (!keys) return [];
  const list = String(keys).split(",").filter(Boolean);
  const byKey = new Map(allChannels().map((c) => [c.key, c]));
  return list.map((k) => byKey.get(k)).filter(Boolean);
}

const DASH_COLS = 12;
const DASH_ROW = 42;   // px per row unit
const DASH_GAP = 10;

function dashItem(type, over = {}) {
  const spec = DASH_ELEMENTS[type] || {};
  return {
    t: type,
    x: over.x ?? 0,
    y: over.y ?? DASH_UNPLACED,   // the packer flows it into the first gap
    w: over.w ?? spec.w ?? 4,
    h: over.h ?? spec.h ?? 5,
    o: over.o ?? {},
  };
}

function dashOverlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/* Resolve overlaps and pull everything upwards, which is what kills the
 * gaps. The old dash was a flow grid: a short card beside a tall one left
 * the rest of that row empty, and no amount of reordering fixed it because
 * the row is as tall as its tallest member. With explicit rows a card can
 * sit under a short neighbour instead.
 *
 * Reading order is the tie-break, so a freshly added card lands at the
 * bottom and nothing jumps when two cards claim the same cell. */
const DASH_UNPLACED = 9999;

function dashPack(items) {
  const order = items.map((it, i) => ({ it, i }))
    .sort((a, b) => a.it.y - b.it.y || a.it.x - b.it.x || a.i - b.i);
  const placed = [];
  const free = (it, x, y) => !placed.some((p) => dashOverlaps(p, { ...it, x, y }));
  for (const { it } of order) {
    it.w = Math.min(DASH_COLS, it.w);
    if (it.y >= DASH_UNPLACED) {
      /* A card with no position of its own - one just added, or a board
       * saved before the grid had positions - flows left to right and wraps,
       * which is what reading order means on a grid. Keeping its x at 0 and
       * only searching downwards put every such card in one column, so a
       * fresh board was a single tall stack. */
      let done = false;
      for (let y = 0; !done; y++) {
        for (let x = 0; x <= DASH_COLS - it.w; x++) {
          if (free(it, x, y)) { it.x = x; it.y = y; done = true; break; }
        }
      }
    } else {
      it.x = Math.max(0, Math.min(DASH_COLS - it.w, it.x));
      let y = Math.max(0, it.y);
      while (!free(it, it.x, y)) y++;
      while (y > 0 && free(it, it.x, y - 1)) y--;
      it.y = y;
    }
    placed.push(it);
  }
  return items;
}

function normaliseItem(raw) {
  if (typeof raw === "string") return DASH_ELEMENTS[raw] ? dashItem(raw) : null;
  if (!raw || !DASH_ELEMENTS[raw.t]) return null;
  const clamp = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
  };
  const spec = DASH_ELEMENTS[raw.t];
  // A board saved before the grid had positions carries w on the old six
  // column scale and an h that never meant anything, so double the one and
  // take the element's own row count for the other. Without x it is placed
  // by the packer in reading order, which is how it used to be drawn.
  /* A legacy board is one saved on the old six-column scale, and the only
   * honest marker of that is a width that cannot be a twelve-column one.
   * Testing for "no x and no y" also caught every hand-written ?dash= link
   * and every item built by hand, and doubled its width: 6 became 12 and 4
   * became 8, so a card asked for half the grid took all of it. Six columns
   * was the whole grid then, so w <= 6 with no position is the real signal,
   * and anything wider than that was already a twelve-column board. */
  const legacy = raw.x === undefined && raw.y === undefined
    && Number(raw.w) > 0 && Number(raw.w) <= 6 && raw.h === undefined;
  return {
    t: raw.t,
    x: clamp(raw.x, 0, DASH_COLS - 1, 0),
    // The ceiling has to be the sentinel itself. normaliseItem runs twice -
    // once in loadDash and again in dashLayout - and with a ceiling of 999
    // the second pass turned "not placed yet" into row 999, which reads as
    // a real position, so every card packed up column 0 in one tall stack.
    y: clamp(raw.y, 0, DASH_UNPLACED, DASH_UNPLACED),
    w: clamp(legacy ? Number(raw.w) * 2 : raw.w, 1, DASH_COLS, spec.w ?? 4),
    h: clamp(legacy ? spec.h : raw.h, 1, 40, spec.h ?? 5),
    o: raw.o && typeof raw.o === "object" ? { ...raw.o } : {},
  };
}

function newBoard(name, items) {
  return {
    id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: name || "Dashboard",
    items: (items || DASH_DEFAULT).map(normaliseItem).filter(Boolean),
  };
}

function dashBoards() {
  if (!Array.isArray(state.dashBoards) || !state.dashBoards.length) {
    state.dashBoards = [newBoard("Overview")];
    state.dashId = state.dashBoards[0].id;
  }
  return state.dashBoards;
}

function dashBoard() {
  const list = dashBoards();
  return list.find((b) => b.id === state.dashId) || list[0];
}

/* The layout of the board on screen. null items are dropped rather than
 * rendered as a hole: an element removed from a later build would otherwise
 * take the whole page down on the first paint. */
function dashLayout() {
  return dashPack((dashBoard().items || []).map(normaliseItem).filter(Boolean));
}

function saveDash() {
  try {
    localStorage.setItem("rmediy.dashboards",
      JSON.stringify({ active: state.dashId, list: dashBoards() }));
  } catch { /* private mode */ }
  /* A layout arriving in the URL is a starting point, not a permanent one.
   * Leaving ?panels= in the address bar meant the next reload read it again
   * and silently threw away whatever had been chosen since. */
  try {
    const url = new URL(location.href);
    if ((url.searchParams.has("panels") || url.searchParams.has("dash")) && !isEmbedded()) {
      url.searchParams.delete("panels");
      url.searchParams.delete("dash");
      history.replaceState(null, "", url.toString());
    }
  } catch { /* no URL support */ }
}

const isEmbedded = () => document.body.dataset.embed === "1";

function loadDash() {
  /* ?dash= carries a whole board, ?panels= the old comma list. A link has
   * to win over local storage or a shared dashboard would open as whatever
   * the person who clicked it happens to have saved. */
  try {
    const q = new URLSearchParams(location.search);
    const packed = q.get("dash");
    if (packed) {
      const board = JSON.parse(decodeURIComponent(packed));
      const items = (board.items || []).map(normaliseItem).filter(Boolean);
      if (items.length || board.name) {
        const made = newBoard(board.name || "Shared", []);
        made.items = items;
        state.dashBoards = [made];
        state.dashId = made.id;
        return;
      }
    }
    const panels = q.get("panels");
    if (panels !== null) {
      const made = newBoard("Shared", panels.split(",").filter(Boolean));
      state.dashBoards = [made];
      state.dashId = made.id;
      return;
    }
  } catch { /* a malformed link falls through to storage */ }

  try {
    const saved = JSON.parse(localStorage.getItem("rmediy.dashboards") || "null");
    if (saved && Array.isArray(saved.list) && saved.list.length) {
      state.dashBoards = saved.list.map((b) => ({
        id: b.id || newBoard().id,
        name: b.name || "Dashboard",
        items: (b.items || []).map(normaliseItem).filter(Boolean),
      }));
      state.dashId = saved.active || state.dashBoards[0].id;
      return;
    }
    // The single-board form this replaced, so an existing dash is kept.
    const old = JSON.parse(localStorage.getItem("rmediy.dash") || "null");
    if (Array.isArray(old)) {
      const made = newBoard("Overview", old);
      state.dashBoards = [made];
      state.dashId = made.id;
      return;
    }
  } catch { /* unreadable storage */ }
  state.dashBoards = null;   // null = never chosen, so the default applies
  state.dashId = null;
}

const dashCanvases = new Map();

function buildDash(items = dashLayout()) {
  const host = $("#dash-grid");
  if (!host) return;
  // The whole layout is the signature, not just the type list: a width, a
  // height or a channel list changing has to rebuild, or the card keeps the
  // shape it was first given.
  const signature = `${state.dashId}|${JSON.stringify(items)}`;
  if (host.dataset.signature === signature) return;
  host.dataset.signature = signature;
  dashCanvases.clear();

  const note = $("#dash-note");
  if (!items.length) {
    host.innerHTML = `<p class="empty">Nothing on this dashboard yet. Use Add element.</p>`;
    // Before the note was set here too it kept the last count, so a dash the
    // user had just emptied still read "3 panels" over an empty page.
    if (note) note.textContent = dashBoard().name;
    return;
  }

  host.innerHTML = items.map((item, i) => {
    const spec = DASH_ELEMENTS[item.t];
    const title = item.t === "note" ? (item.o.title || spec.name) : spec.name;
    const body = spec.html
      ? `<div class="dash-body">${spec.html(item.o)}</div>`
      : `<div class="dash-canvas"><canvas data-dash="${i}"></canvas></div>`;
    return `<section class="panel dash-card" draggable="false" data-i="${i}" data-t="${esc(item.t)}"` +
      `${spec.square ? ' data-square="1"' : ""}` +
      ` style="--x:${item.x + 1};--y:${item.y + 1};--w:${item.w};--h:${item.h}">` +
      `<h2 data-dash-grab="1">${esc(title)} <span class="hint" data-dash-sub="${i}">` +
        `${esc(dashSubText(item))}</span></h2>` +
      `<div class="dash-tools">` +
        (spec.opts.length ? `<button class="chip" data-dash-act="opts">Options</button>` : "") +
        `<button class="chip danger" data-dash-act="remove" title="Remove">&times;</button>` +
      `</div>${body}` +
      `<span class="dash-grip" data-dash-resize="1" title="Drag to resize"></span>` +
      `</section>`;
  }).join("");

  for (const canvas of $$("#dash-grid canvas[data-dash]")) {
    dashCanvases.set(Number(canvas.dataset.dash), canvas);
    // The box the painter measures is the canvas's parent, so that is what
    // has to be watched - not the card, which includes the header.
    watchSize(canvas.parentElement);
  }
  if (note) {
    note.textContent = `${dashBoard().name} · ${items.length} element${items.length === 1 ? "" : "s"}`;
  }
}

// The dash's name for the registry. Same object, not a copy.
const DASH_ELEMENTS = ELEMENTS;

/* What a card is actually showing, in its heading. Two meter walls with the
 * same name and different channels are otherwise indistinguishable. */
/* The heading is built once, but what it counts is not fixed then: a
 * converter's channels come from its meter stream, which arrives after
 * the dash is built, so a wall of sixteen ADI-8 QS meters read "0
 * channels" for good. paintDash refreshes the text twice a second. */
function dashSubText(item) {
  const bits = [];
  if (item.o.chans) {
    const n = dashChannels(item.o.chans).length;
    bits.push(`${n} channel${n === 1 ? "" : "s"}`);
  }
  if (item.o.chan) {
    const ch = allChannels().find((c) => c.key === item.o.chan);
    if (ch) bits.push(ch.name || ch.key);
  }
  if (item.o.bus && item.o.bus !== "active") bits.push(item.o.bus);
  if (item.o.face) bits.push(item.o.face);
  return bits.join(" · ");
}

let dashSubAt = 0;
function refreshDashSubs(items, now) {
  if (now - dashSubAt < 500) return;
  dashSubAt = now;
  items.forEach((item, i) => {
    const node = $(`#dash-grid [data-dash-sub="${i}"]`);
    if (node) setText(node, dashSubText(item));
  });
}

function paintDash(now) {
  const items = dashLayout();
  buildDash(items);
  refreshDashSubs(items, now);
  for (const [i, canvas] of dashCanvases) {
    const item = items[i];
    if (!item) continue;
    const spec = DASH_ELEMENTS[item.t];
    if (!spec || !spec.paint) continue;
    try { spec.paint(now, canvas, item.o); }
    catch (err) { reportError("dash-paint", `${item.t}: ${err.message}`); }
  }
}

/* The link carries the board, not a reference to it: a dashboard id means
 * nothing in somebody else's browser, and a shared page that silently
 * opened as the reader's own layout would be worse than no link at all. */
function dashLink(embed = false) {
  const board = dashBoard();
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set("dash", encodeURIComponent(JSON.stringify({
    name: board.name, items: dashLayout(),
  })));
  if (embed) url.searchParams.set("embed", "1");
  url.hash = "#dash";
  return url.toString();
}

/* Lost in a refactor and caught by the console error ring, not by any
 * harness: every surround card on the dash threw "dashSurroundAt is not
 * defined" on each frame, and clearCanvas with it, so the scope and the
 * meter faces drew nothing at all. paintDash catches per card, so the page
 * kept running and three cards were simply blank - which is exactly what a
 * card with no data looks like. */
/* A card with nothing to draw says so, rather than leaving a blank box the
 * height of a full meter wall. Blank reads as broken, and three cards were
 * blank for an entire session because of a ReferenceError nobody could see.
 * Passing null clears the note and hands the canvas back to its painter. */
function dashPlaceholder(canvas, text) {
  const card = canvas.closest(".dash-card");
  if (!card) return;
  let note = card.querySelector(".dash-empty");
  if (!text) {
    if (note) note.remove();
    canvas.hidden = false;
    return;
  }
  clearCanvas(canvas);
  canvas.hidden = true;
  if (!note) {
    note = document.createElement("p");
    note.className = "empty dash-empty";
    canvas.parentElement.append(note);
  }
  if (note.textContent !== text) note.textContent = text;
}

/* Writing a style is cheap; writing one that changes nothing still dirties
 * the element. On a desk where most channels sit at the floor, skipping the
 * unchanged ones removes the great majority of the per-frame writes - and
 * the rounding is what makes the comparison bite, since a ballistic produces
 * a slightly different float every frame forever. A thousandth of the track
 * is well under a pixel at any size a meter is drawn.
 */
function setMask(node, fraction) {
  const q = Math.round(Math.min(1, Math.max(0, fraction)) * 1000);
  if (node._q === q) return;
  node._q = q;
  node.style.transform = `scaleY(${q / 1000})`;
}

/* A text change re-measures the box and relayouts, and that is not a cheap
 * write: profiled on the mixer with 196 strips, textContent was 100% of the
 * layout cost - 37% of wall time, 12ms a frame - and suppressing every text
 * write took it to exactly zero. Two things fix it. Skip a write whose string
 * has not changed, which covers the fader readout and the pan label since
 * those only move when somebody drags them; and run the live numbers, which
 * really do change every frame, at 10Hz instead of 60. A digit flickering 60
 * times a second is not readable anyway. The containment in styles.css is the
 * third part: it keeps a change that does happen inside its own box.
 */
/* These three are called from paint loops, where most frames change nothing.
 * Writing a value a node already has still restyles it, and for text it lays
 * the page out again. */
function setHidden(node, hidden) {
  if (node && node.hidden !== hidden) node.hidden = hidden;
}

function setPressed(node, on) {
  const value = on ? "true" : "false";
  if (node && node.getAttribute("aria-pressed") !== value) node.setAttribute("aria-pressed", value);
}

function setText(node, text) {
  if (!node || node.textContent === text) return;
  node.textContent = text;
}

/* True about ten times a second. Set once per paint by frame(), so that two
 * painters in the same frame agree rather than each advancing the clock.
 * It has to be per paint and not per animation frame: on a display faster
 * than the paint rate most frames are skipped, and a window opened on a
 * skipped one is lost, which left the numbers trailing their own bars.
 */
let textAt = 0;
let textFrame = true;
function openTextWindow(now) {
  textFrame = now - textAt >= 100;
  if (textFrame) textAt = now;
}

function setPeak(node, percent) {
  if (percent === null) {
    if (node._p === null) return;
    node._p = null;
    node.style.opacity = "0";
    return;
  }
  const q = Math.round(percent * 10);
  if (node._p === q) return;
  const wasHidden = node._p === null || node._p === undefined;
  node._p = q;
  // translateY of its own height, which .meter-peak sizes to the full track
  // for exactly this reason. A `bottom` write dirties layout; a transform
  // does not, and there are 392 of these on the mixer page.
  node.style.transform = `translateY(${-q / 10}%)`;
  if (wasHidden) node.style.opacity = "0.9";
}

function clearCanvas(canvas) {
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

/* One integrator advance per channel per frame. Two cards calling
 * surroundLevels() in the same frame would advance the same ballistic twice
 * and halve its time constant. */
let dashSurroundAt = -1;
let dashSurroundLevels = [];

/* The resolved surround levels for this frame, and the only place they are
 * produced. The surround page and the dash each used to map surroundLevels()
 * through resolveLevel() themselves - identical code, but two of it, and
 * resolveLevel advances a ballistic keyed per channel. Two callers in one
 * frame therefore halve the time constant, which is the bug this file
 * already warns about for the three painters. Cached on the frame stamp so
 * any number of callers get one integration step.
 */
/* Cached per face as well as per frame. A dash card can pick a face other
 * than the surround page's, and the faces integrate differently - a VU on
 * its own vu: keys, a Dorrough on avg: and dpk: - so a card asking for one
 * face cannot be handed levels resolved for another. It used to be: this
 * always resolved for surroundState.style and the painter drew that style
 * too, so every face but "Follow the page" was ignored without a word.
 * Each face's ballistics are keyed apart, so resolving two in one frame
 * advances nothing twice. */
const surroundByFace = new Map();

function surroundResolved(now, style = surroundState.style, cfg = null) {
  if (!cfg && style === surroundState.style) {
    if (now !== dashSurroundAt) {
      dashSurroundLevels = surroundLevels(now, surroundState, style).map((sp) => resolveLevel(sp, now, style));
      dashSurroundAt = now;
    }
    return dashSurroundLevels;
  }
  const sig = `${style}|${cfg ? cfg.sig : "page"}`;
  const hit = surroundByFace.get(sig);
  if (hit && hit.at === now) return hit.levels;
  const levels = surroundLevels(now, cfg || surroundState, style).map((sp) => resolveLevel(sp, now, style));
  // Every edit to a card's speakers is a new signature; keep only what is
  // being drawn, or the map grows for as long as somebody edits cards.
  if (surroundByFace.size > 32) {
    for (const [k, v] of surroundByFace) if (v.at !== now) surroundByFace.delete(k);
  }
  surroundByFace.set(sig, { at: now, levels });
  return levels;
}

/* "Active" holds for a few seconds after the signal stops.
 *
 * The test used to be the instantaneous level against the floor,
 * re-run twice a second, so a channel left the list the moment a track
 * ended or a vocal paused and rejoined half a second later. On music
 * that is several rebuilds a minute, and a rebuild is the whole
 * overview list relaying out - which reads as the page stuttering
 * rather than as a filter doing its job, and is why "the active meters
 * keep switching" and "the front page lags" are one fault.
 *
 * So the floor decides when a channel becomes active and a hold decides
 * when it stops being: it drops out only after it has been quiet for
 * meterOpts.activeHold seconds without a break. The hold is a setting
 * because how long a gap should be tolerated is a property of the
 * material - a few seconds between tracks, far longer between takes. */
const activeSince = new Map();

function channelIsActive(ch, now) {
  const values = meterValues(ch.key);
  if (!values.length) return false;
  if (Math.max(...values) > signalFloor(now)) {
    activeSince.set(ch.key, now);
    return true;
  }
  const last = activeSince.get(ch.key);
  if (last === undefined) return false;
  const hold = Math.max(0, Number(meterOpts.activeHold) || 0) * 1000;
  if (now - last < hold) return true;
  // Dropped for good: forget it rather than keeping a row per channel
  // the desk has ever passed signal on.
  activeSince.delete(ch.key);
  return false;
}

/* The same test the shared list uses, pulled out so a card can apply it
 * without touching the cache. */
function dashBusMatch(ch, bus, now) {
  const code = dashBusCode(bus);
  if (code === "active") return channelIsActive(ch, now);
  const values = meterValues(ch.key);
  if (!values.length) return false;
  if (code === "all") return true;
  return ch.bus === code;
}

/* ---- the editor ---------------------------------------------------------
 *
 * Three dialogs, because they answer three different questions: which
 * dashboard am I on, what goes on it, and what does this one card show.
 * Putting all of it in one sheet was the first attempt and the channel
 * picker for a meter wall is long enough on its own.
 */
const DASH_FACES = [["", "Follow the page"], ["digital", "Digital"],
  ["analogue", "Analogue VU"], ["dorrough", "Dorrough"]];
/* The values here must be the bus codes the server actually sends, which are
 * in, pb and out - not the input/playback/output of an OSC address. They were
 * the address spellings, so every one of the three specific filters matched
 * nothing at all and the card said "Nothing above the floor right now" over a
 * desk with 82 live channels. The two vocabularies look close enough that
 * nobody reads the mismatch, which is why the legacy spellings are mapped
 * rather than dropped: boards saved with them still work.
 */
const DASH_BUSES = [["active", "Active channels"], ["all", "Everything"],
  ["in", "Hardware in"], ["pb", "Software playback"], ["out", "Hardware out"]];

const DASH_BUS_ALIASES = { input: "in", playback: "pb", output: "out" };
function dashBusCode(bus) { return DASH_BUS_ALIASES[bus] || bus || "active"; }

function buildBoardBar() {
  const host = $("#dash-boards");
  if (!host) return;
  const active = dashBoard().id;
  host.innerHTML = dashBoards().map((b) =>
    `<button class="chip" data-board="${esc(b.id)}"${b.id === active ? ' data-selected="1"' : ""}>` +
    `${esc(b.name)}</button>`).join("");
}

function buildDashPalette() {
  const host = $("#dash-palette");
  if (!host) return;
  host.innerHTML = Object.entries(DASH_ELEMENTS).map(([key, spec]) =>
    `<button class="chip" data-dash-add="${key}">${esc(spec.name)}</button>`).join("");
}

/* ---- one card's options ------------------------------------------------ */
let optsIndex = -1;
let chanOrder = [];   // the picker's display order, frozen while it is open

/* A surround card's own speakers. `lay` is its layout and `spk` its
 * assignments, "L:out/0,R:out/1"; both are optional, and whatever is left
 * unset does exactly what the Surround page does. So a new card is the page,
 * and a second card can be an input scope by choosing different channels
 * for the same speakers. Null means nothing is set: draw the page's own. */
function dashSurroundCfg(o = {}) {
  if (!o.lay && !o.spk) return null;
  const layout = SURROUND_LAYOUTS[o.lay] ? o.lay : surroundState.layout;
  const patch = {};
  for (const pair of String(o.spk || "").split(",")) {
    const at = pair.indexOf(":");
    if (at > 0) patch[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return { layout, patch, sig: `${layout}|${o.spk || ""}` };
}

function surroundCardField(o) {
  const cfg = dashSurroundCfg(o) || { layout: surroundState.layout, patch: {} };
  const layouts = Object.keys(SURROUND_LAYOUTS);
  const list = allChannels();
  const nameOf = (key) => state.channelsByKey.get(key)?.name || key;
  let html = `<label class="field"><span>Layout</span><select data-dopt="lay">` +
    `<option value="">Follow the page (${esc(surroundState.layout)})</option>` +
    layouts.map((l) => `<option value="${l}"${o.lay === l ? " selected" : ""}>${esc(l)}</option>`).join("") +
    `</select></label>`;
  html += `<p class="hint">Each speaker follows the Surround page unless you choose its channel here.</p>`;
  surroundSpeakers(cfg).forEach((speaker, i) => {
    const own = cfg.patch[speaker.id] || "";
    const fallback = surroundKeyFor(speaker, i, { layout: cfg.layout });
    html += `<label class="field"><span>${esc(speaker.label)}</span><select data-dspk="${esc(speaker.id)}">` +
      `<option value="">As the page: ${esc(nameOf(fallback))}</option>` +
      list.map((c) => `<option value="${esc(c.key)}"${own === c.key ? " selected" : ""}>` +
        `${esc(c.name || c.key)}</option>`).join("") +
      `</select></label>`;
  });
  return html;
}

function dashOptField(kind, item) {
  const o = item.o;
  if (kind === "surround") return surroundCardField(o);
  if (kind === "face") {
    return `<label class="field"><span>Meter face</span><select data-dopt="face">` +
      DASH_FACES.map(([v, n]) =>
        `<option value="${v}"${(o.face || "") === v ? " selected" : ""}>${esc(n)}</option>`).join("") +
      `</select></label>`;
  }
  if (kind === "bus") {
    return `<label class="field"><span>Which channels</span><select data-dopt="bus">` +
      DASH_BUSES.map(([v, n]) =>
        `<option value="${v}"${(o.bus || "active") === v ? " selected" : ""}>${esc(n)}</option>`).join("") +
      `</select></label>`;
  }
  if (kind === "cols") {
    return `<label class="field"><span>Columns</span><select data-dopt="cols">` +
      ["0", "1", "2", "3", "4", "6", "8"].map((v) =>
        `<option value="${v}"${String(o.cols || 0) === v ? " selected" : ""}>` +
        `${v === "0" ? "Fit the width" : v}</option>`).join("") +
      `</select></label>`;
  }
  if (kind === "text") {
    return `<label class="field"><span>Heading</span>` +
      `<input type="text" data-dopt="title" value="${esc(o.title || "")}"></label>` +
      `<label class="field"><span>Text</span>` +
      `<input type="text" data-dopt="text" value="${esc(o.text || "")}"></label>`;
  }
  if (kind === "chan") {
    const list = allChannels();
    return `<label class="field"><span>Channel</span><select data-dopt="chan">` +
      `<option value="">-</option>` +
      list.map((c) => `<option value="${esc(c.key)}"${o.chan === c.key ? " selected" : ""}>` +
        `${esc(c.name || c.key)}</option>`).join("") +
      `</select></label>`;
  }
  if (kind === "chans") {
    /* The whole point of the editor: pick the meters, individually, in the
     * order they should appear. Chosen ones are listed first with their
     * position, because "all 8 channels of the receiver" is an order as
     * much as a set, and a flat alphabetical list loses that. */
    const chosen = String(o.chans || "").split(",").filter(Boolean);
    const rank = new Map(chosen.map((k, i) => [k, i]));
    /* The order on screen is fixed for as long as the sheet is open.
     * Re-sorting on every tick put the channel just chosen at the top and
     * moved everything else down, so the second of eight clicks landed on
     * whatever had slid under the cursor - picking eight channels in a row
     * was not possible, and the list appeared to jump at random. The chosen
     * ones are hoisted when the sheet opens, and only the numbers move
     * after that. */
    if (!chanOrder.length) {
      chanOrder = [...allChannels()].sort((a, b) => {
        const ra = rank.has(a.key) ? rank.get(a.key) : Infinity;
        const rb = rank.has(b.key) ? rank.get(b.key) : Infinity;
        if (ra !== rb) return ra - rb;
        return (a.name || a.key).localeCompare(b.name || b.key);
      }).map((c) => c.key);
    }
    const byKey = new Map(allChannels().map((c) => [c.key, c]));
    const list = chanOrder.map((k) => byKey.get(k)).filter(Boolean);
    const rows = list.map((c) => {
      const on = rank.has(c.key);
      return `<label class="field field--check dash-chan${on ? " is-on" : ""}">` +
        `<input type="checkbox" data-dchan="${esc(c.key)}"${on ? " checked" : ""}>` +
        `<span>${on ? `<b>${rank.get(c.key) + 1}.</b> ` : ""}${esc(c.name || c.key)}` +
        ` <span class="hint">${esc(c.key)}</span></span></label>`;
    }).join("");
    return `<div class="field"><span>Meters on this card` +
      `<span class="hint"> · ${chosen.length} chosen, in order</span></span>` +
      `<input type="search" id="dash-chan-filter" placeholder="filter by name or key">` +
      `<div class="dash-chans">${rows || '<p class="empty">No channels yet.</p>'}</div></div>`;
  }
  return "";
}

function filterChanRows(text) {
  const want = text.trim().toLowerCase();
  for (const row of $$("#dash-card-body .dash-chan")) {
    row.hidden = Boolean(want) && !row.textContent.toLowerCase().includes(want);
  }
}

function openCardOptions(i) {
  const sheet = $("#dash-card-settings");
  const items = dashLayout();
  const item = items[i];
  if (!sheet || !item) return;
  if (optsIndex !== i) chanOrder = [];   // a different card, so re-sort once
  optsIndex = i;
  pickTarget = null;
  const spec = DASH_ELEMENTS[item.t];
  // Each tick redraws the list, which must not lose the search or the place.
  const search = sheet.open ? $("#dash-chan-filter")?.value || "" : "";
  const scrolled = sheet.open ? $("#dash-card-body .dash-chans")?.scrollTop || 0 : 0;
  $("#dash-card-title").textContent = spec.name;
  $("#dash-card-body").innerHTML = spec.opts.map((k) => dashOptField(k, item)).join("");
  if (search) {
    $("#dash-chan-filter").value = search;
    filterChanRows(search);
  }
  if (scrolled) $("#dash-card-body .dash-chans").scrollTop = scrolled;
  // showModal() throws InvalidStateError on an already-open dialog, which
  // would kill the button for the rest of the session.
  if (!sheet.open) sheet.showModal();
}

/* The Signal panel and the dash's meter wall are the same thing: a set of
 * channels drawn with the shared face, floor, peak hold and ballistics. The
 * only thing the panel could not do was choose its channels, so the dash
 * grew a picker of its own and the two drifted. There is one picker, and
 * this opens it for the panel instead of for a card. */
let pickTarget = null;   // null = a dash card, "signal" = the Signal panel

function openSignalPicker() {
  const sheet = $("#dash-card-settings");
  if (!sheet) return;
  pickTarget = "signal";
  chanOrder = [];
  const item = { t: "meters", o: { chans: meterOpts.signalChans || "" } };
  $("#dash-card-title").textContent = "Signal channels";
  $("#dash-card-body").innerHTML =
    `<p class="hint">Chosen channels are shown in this order. Choose none to ` +
    `go back to the bus filter.</p>` + dashOptField("chans", item);
  if (!sheet.open) sheet.showModal();
}

function readSignalPicker() {
  const picked = $$("#dash-card-body [data-dchan]");
  if (!picked.length) return;
  const keys = picked.filter((el) => el.checked).map((el) => el.dataset.dchan);
  meterOpts.signalChans = keys.join(",");
  saveMeterOpts();
  // The filter means nothing while a set is chosen, and a control that still
  // looks live but changes nothing is worse than one that is plainly off.
  const filter = $("#signal-filter");
  if (filter) filter.dataset.off = keys.length ? "1" : "";
  const clear = $("#signal-pick");
  if (clear) clear.dataset.on = keys.length ? "1" : "";
  state.dirty.overview = true;
  invalidateWidths();
}

function readCardOptions() {
  if (pickTarget === "signal") { readSignalPicker(); return; }
  const board = dashBoard();
  const item = board.items[optsIndex];
  if (!item) return;
  for (const el of $$("#dash-card-body [data-dopt]")) {
    const key = el.dataset.dopt;
    const value = el.value;
    if (key === "cols") item.o.cols = Number(value) || 0;
    else if (value === "") delete item.o[key];
    else item.o[key] = value;
  }
  const speakers = $$("#dash-card-body [data-dspk]");
  if (speakers.length) {
    const spk = speakers.filter((el) => el.value).map((el) => `${el.dataset.dspk}:${el.value}`);
    if (spk.length) item.o.spk = spk.join(",");
    else delete item.o.spk;
  }
  const picked = $$("#dash-card-body [data-dchan]");
  if (picked.length) {
    /* The order is the order of the boxes on screen, and the chosen ones are
     * rendered first - so ticking a new channel appends it, and the list the
     * user sees top to bottom is the list the wall draws left to right. */
    const keys = picked.filter((el) => el.checked).map((el) => el.dataset.dchan);
    if (keys.length) item.o.chans = keys.join(",");
    else delete item.o.chans;
  }
  saveDash();
  buildDash();
}

/* One place sets edit mode, because two did and they could disagree: adding
 * an element turned the mode on without moving the button, so the next click
 * on "Edit layout" turned it off while the label still said to turn it on. */
/* ---- dragging a card about ---------------------------------------------
 *
 * The old editor had four buttons per card - narrower, wider, earlier,
 * later - because the grid was a flow and a card had no position to set.
 * That is also where the empty bands came from: a flow row is as tall as
 * its tallest card, so a short card beside the surround scope left the
 * rest of its row blank and no amount of reordering closed it.
 *
 * Cards now carry x, y, w and h, and are dragged by the heading and
 * resized by the corner. While a drag is running the positions live in
 * inline styles only and the model is left alone, because buildDash keys
 * its rebuild on the layout JSON - writing to the model on every pointer
 * move would re-create every card, and the canvases with them, forty
 * times a second. The model is written once, on release.
 */
let dashDrag = null;

function dashCellWidth(host) {
  return (host.clientWidth - DASH_GAP * (DASH_COLS - 1)) / DASH_COLS;
}

function dashApplyPositions(items) {
  for (const card of $$("#dash-grid .dash-card")) {
    const item = items[Number(card.dataset.i)];
    if (!item) continue;
    card.style.setProperty("--x", item.x + 1);
    card.style.setProperty("--y", item.y + 1);
    card.style.setProperty("--w", item.w);
    card.style.setProperty("--h", item.h);
  }
  // A card that changed size has a canvas whose cached parent width is now
  // wrong, and a canvas sized from a stale width paints at the old size.
  invalidateWidths();
}

function wireDashDrag() {
  const host = $("#dash-grid");
  if (!host) return;

  host.addEventListener("pointerdown", (event) => {
    if (document.body.dataset.dashEdit !== "1") return;
    if (event.button !== 0) return;
    const card = event.target.closest(".dash-card");
    if (!card || event.target.closest("[data-dash-act]")) return;
    const resize = !!event.target.closest("[data-dash-resize]");
    if (!resize && !event.target.closest("[data-dash-grab]")) return;
    const items = dashLayout();
    const i = Number(card.dataset.i);
    if (!items[i]) return;
    event.preventDefault();
    dashDrag = {
      i, items, card,
      mode: resize ? "size" : "move",
      px: event.clientX, py: event.clientY,
      x0: items[i].x, y0: items[i].y, w0: items[i].w, h0: items[i].h,
      cell: dashCellWidth(host),
      moved: false,
    };
    card.setPointerCapture(event.pointerId);
    card.dataset.dragging = "1";
  });

  host.addEventListener("pointermove", (event) => {
    if (!dashDrag) return;
    const d = dashDrag;
    const dx = Math.round((event.clientX - d.px) / (d.cell + DASH_GAP));
    const dy = Math.round((event.clientY - d.py) / (DASH_ROW + DASH_GAP));
    const item = d.items[d.i];
    const want = d.mode === "move"
      ? { x: Math.max(0, Math.min(DASH_COLS - item.w, d.x0 + dx)), y: Math.max(0, d.y0 + dy) }
      : { w: Math.max(2, Math.min(DASH_COLS - item.x, d.w0 + dx)), h: Math.max(2, Math.min(40, d.h0 + dy)) };
    if (Object.entries(want).every(([k, v]) => item[k] === v)) return;
    Object.assign(item, want);
    d.moved = true;
    dashPack(d.items);
    dashApplyPositions(d.items);
  });

  const release = () => {
    if (!dashDrag) return;
    const { card, items, moved } = dashDrag;
    delete card.dataset.dragging;
    dashDrag = null;
    if (!moved) return;
    dashBoard().items = items.map((it) => ({ t: it.t, x: it.x, y: it.y, w: it.w, h: it.h, o: it.o }));
    saveDash();
    buildDash();
    invalidateWidths();
  };
  host.addEventListener("pointerup", release);
  host.addEventListener("pointercancel", release);
}

function setDashEdit(on) {
  if (on) document.body.dataset.dashEdit = "1";
  else delete document.body.dataset.dashEdit;
  const button = $("#dash-edit");
  if (button) {
    button.dataset.selected = on ? "1" : "";
    button.textContent = on ? "Done editing" : "Edit layout";
  }
  invalidateWidths();
}

// The harness needs to open the picker twice to prove the order holds.
function resetChanOrder() { chanOrder = []; }

function wireDash() {
  const grid = $("#dash-grid");

  // The card tool bar. One delegated listener, because the cards are rebuilt
  // on every change and a per-button listener would not survive it.
  grid?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-dash-act]");
    if (!button) return;
    const card = button.closest(".dash-card");
    const i = Number(card.dataset.i);
    const board = dashBoard();
    const item = board.items[i];
    if (!item) return;
    const act = button.dataset.dashAct;
    if (act === "remove") board.items.splice(i, 1);
    else if (act === "opts") { openCardOptions(i); return; }
    saveDash();
    buildDash();
    // A card that just changed width or height has a parent of a new size,
    // and a canvas sized from the old one paints at the wrong scale.
    invalidateWidths();
  });

  $("#dash-edit")?.addEventListener("click", () => {
    setDashEdit(document.body.dataset.dashEdit !== "1");
  });

  // ---- add an element
  const palette = $("#dash-palette-sheet");
  $("#dash-add")?.addEventListener("click", () => {
    buildDashPalette();
    if (palette && !palette.open) palette.showModal();
  });
  palette?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-dash-add]");
    if (!button) return;
    dashBoard().items.push(dashItem(button.dataset.dashAdd));
    saveDash();
    buildDash();
    palette.close();
    // A new card appears in edit mode, so its options are one click away.
    setDashEdit(true);
    openCardOptions(dashBoard().items.length - 1);
  });

  // ---- the card options sheet
  const cardSheet = $("#dash-card-settings");
  cardSheet?.addEventListener("change", (event) => {
    readCardOptions();
    // Re-rendering the body would lose the caret, so only a channel tick
    // rewrites it - and that is wanted, because the numbering has moved.
    if (event.target.dataset.dchan !== undefined) openCardOptions(optsIndex);
    // A new layout has different speakers, so their rows have to be redrawn.
    if (event.target.dataset.dopt === "lay") openCardOptions(optsIndex);
  });
  cardSheet?.addEventListener("input", (event) => {
    if (event.target.id === "dash-chan-filter") filterChanRows(event.target.value);
  });
  cardSheet?.addEventListener("close", () => { optsIndex = -1; chanOrder = []; });

  // ---- the dashboards themselves
  $("#dash-boards")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-board]");
    if (!button) return;
    state.dashId = button.dataset.board;
    saveDash();
    buildBoardBar();
    buildDash();
    invalidateWidths();
  });
  $("#dash-new")?.addEventListener("click", () => {
    const name = prompt("Name this dashboard", `Dashboard ${dashBoards().length + 1}`);
    if (name === null) return;
    const board = newBoard(name.trim() || "Dashboard", []);
    dashBoards().push(board);
    state.dashId = board.id;
    saveDash();
    buildBoardBar();
    buildDash();
  });
  $("#dash-rename")?.addEventListener("click", () => {
    const board = dashBoard();
    const name = prompt("Rename this dashboard", board.name);
    if (name === null) return;
    board.name = name.trim() || board.name;
    saveDash();
    buildBoardBar();
    // The name is in the signature, so force the rebuild the name needs.
    $("#dash-grid").dataset.signature = "";
    buildDash();
  });
  $("#dash-duplicate")?.addEventListener("click", () => {
    const board = dashBoard();
    const copy = newBoard(`${board.name} copy`, []);
    copy.items = JSON.parse(JSON.stringify(board.items));
    dashBoards().push(copy);
    state.dashId = copy.id;
    saveDash();
    buildBoardBar();
    buildDash();
  });
  $("#dash-delete")?.addEventListener("click", () => {
    const list = dashBoards();
    if (list.length < 2) { notify("The last dashboard cannot be deleted", "warn"); return; }
    const board = dashBoard();
    if (!confirm(`Delete "${board.name}"?`)) return;
    state.dashBoards = list.filter((b) => b.id !== board.id);
    state.dashId = state.dashBoards[0].id;
    saveDash();
    buildBoardBar();
    buildDash();
  });

  for (const [id, embed] of [["dash-copy-link", false], ["dash-copy-embed", true]]) {
    $(`#${id}`)?.addEventListener("click", async () => {
      const link = dashLink(embed);
      try { await navigator.clipboard.writeText(link); notify("Link copied", "good"); }
      catch { notify(link, "info"); }
    });
  }
}

function tmFps() {
  const stale = performance.now() - state.lastMeterAt > 2000;
  return stale ? "idle" : `${state.fps} fps`;
}

const headerScreens = [];
let headerLamps = [];

function renderDeviceRail(server) {
  const rail = $("#device-rail");
  const devices = (state.devices || []).filter((d) => d.status !== "absent");
  updateMonitor();
  setText($("#server-summary"), `RMEdiy :${server.port} · ${server.clients || 0} clients · ${tmFps()}`);

  // Keep the LCD canvases mounted across status ticks and channel count changes.
  const signature = JSON.stringify([Object.keys(RIG_PANELS), devices.map((d) =>
    [d.id, d.name, d.model, d.online, d.status, d.transport])]);
  if (rail.dataset.signature === signature) return;
  rail.dataset.signature = signature;
  const focused = document.activeElement?.closest?.("#device-rail .device-card")?.dataset.device;
  headerScreens.length = 0;
  rail.innerHTML = devices.map(deviceCard).join("");
  $$(".device-card", rail).forEach((card, i) => {
    const device = devices[i];
    const photo = rigPhoto(device);
    if (photo && device.online && (device.kind !== "totalmix" || device.primary)) {
      const scan = state.madi?.devices?.find((m) => `madi-${m.model_id}-${m.device_id}` === device.id);
      card.prepend(rigPanel(photo, "front", device, scan, headerScreens));
    }
    if (device.id === focused) card.focus();
  });
  headerLamps = $$(".rig-led[data-lamp]", rail);
  if (rail.dataset.wired === "1") return;
  rail.dataset.wired = "1";
  const open = (event) => {
    const card = event.target.closest(".device-card");
    if (!card?.dataset.device) return;
    event.preventDefault();
    openDevice(card.dataset.device);
  };
  rail.addEventListener("click", open);
  rail.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") open(event);
  });
}

/* Device detail, laid out after RME's MIDI Remote front-panel view: labelled
 * field blocks with lit values, then whatever state the device reports. */
function openDevice(id) {
  state.deviceId = id;
  $('.tab[data-view="device"]').hidden = false;
  switchView("device");
  renderDevice();
}

function devField(label, value, level) {
  return `<div class="dev-field"><span>${esc(label)}</span>` +
    `<b${level ? ` data-state="${level}"` : ""}>${esc(value)}</b></div>`;
}

function devBlock(title, body) {
  return `<div class="dev-block"><h3>${esc(title)}</h3>${body}</div>`;
}

function renderDevice() {
  const host = $("#device-detail");
  const devices = state.devices || [];
  /* Open on the first device rather than on nothing.
   *
   * state.deviceId is only set by clicking the rail, so arriving at the tab
   * any other way - the nav, a #device link, a reload that remembers the
   * view - left it unset and fell into the branch below, which says "that
   * device is no longer reported". Nothing had gone missing and nothing had
   * ever been picked; the page was reporting a device loss that had not
   * happened, on a tab the user had simply opened. The two cases need
   * different words, and the first needs no words at all - just show a
   * device. */
  if (!state.deviceId && devices.length) state.deviceId = devices[0].id;
  const device = devices.find((d) => d.id === state.deviceId);
  if (!device) {
    host.innerHTML = devices.length
      ? `<p class="empty">That device is no longer reported.</p>`
      : `<p class="empty">No devices yet. RMEdiy lists them as it finds them.</p>`;
    $("#device-title").textContent = "";
    return;
  }
  $("#device-title").textContent = `${device.name} · ${device.transport}`;

  const blocks = [devBlock("Identity", [
    devField("Model", device.model || "--"),
    devField("Transport", device.transport || "--"),
    devField("State", device.status, device.online ? "good" : "bad"),
    devField("Detail", device.detail || "--"),
  ].join(""))];

  if (device.kind === "totalmix") {
    blocks.push(...controlRoomBlocks(), ...fxBlocks(), ...snapshotBlock(),
      ...durecBlock(), ...totalmixBlocks(device));
  }
  if (device.kind === "madi") blocks.push(...madiBlocks(device));
  if (device.kind === "adi2") blocks.push(...adiBlocks());

  host.innerHTML = `<div class="dev-grid">${blocks.join("")}</div>`;
  wireDeviceControls();
}

/* The UFX+'s own controls.
 *
 * TotalMix publishes its entire feature set over Global OSC - per-channel EQ
 * and dynamics, room EQ, the FX sections, the control room, snapshots - and
 * RMEdiy has mirrored all 17,098 addresses of it since the first enable dump.
 * Until now the only way to see any of it was the raw address table on the
 * OSC page, which is a debug tool: it shows /controlroom/speakerb = 0 and
 * leaves you to know what that means. These blocks are that mirror given a
 * face. Nothing new is fetched; it is all already in state.controls. */
const controlIndex = new Map();
let controlIndexAt = -1;
function ctlValue(address) {
  // state.controls is replaced wholesale on every controls frame, so the
  // index is rebuilt when the array identity changes rather than per lookup -
  // these blocks ask for about sixty addresses each render.
  if (controlIndexAt !== state.controls.length || controlIndex.get("#src") !== state.controls) {
    controlIndex.clear();
    for (const c of state.controls) controlIndex.set(c.address, c.value);
    controlIndex.set("#src", state.controls);
    controlIndexAt = state.controls.length;
  }
  const v = controlIndex.get(address);
  return v === undefined ? null : v;
}
const ctlHas = (address) => ctlValue(address) !== null;
const ctlOn = (address) => Number(ctlValue(address)) > 0;

/* The control room's assignments. Each is a channel number, -1 for none.
 * Talkback and external in take an input, the rest an output. */
const ROOM_ASSIGN = [
  ["/controlroom/mainout", "Main", "output"], ["/controlroom/mainoutb", "Main B", "output"],
  ["/controlroom/phones1", "Phones 1", "output"], ["/controlroom/phones2", "Phones 2", "output"],
  ["/controlroom/phones3", "Phones 3", "output"], ["/controlroom/phones4", "Phones 4", "output"],
  ["/controlroom/cuechan", "Cue", "output"], ["/controlroom/talkchannel", "Talkback", "input"],
  ["/controlroom/extinchannel", "Ext. in", "input"],
];

function ctlChannel([address, label, type]) {
  if (!ctlHas(address)) return "";
  const now = Math.round(Number(ctlValue(address)));
  const list = stripLeaders(state.channels.filter((c) => c.type === type));
  const options = [[-1, "None"], ...list.map((c) => [c.index, c.name])];
  if (!options.some(([i]) => i === now)) options.push([now, `${type} ${now + 1}`]);
  return `<label class="ctl-assign"><span>${esc(label)}</span>` +
    `<select class="ctl-sel" data-ctl="${esc(address)}" data-ctl-kind="select"` +
    `${state.canWrite ? "" : " disabled"}>` +
    options.map(([i, name]) =>
      `<option value="${i}"${i === now ? " selected" : ""}>${esc(name)}</option>`).join("") +
    `</select></label>`;
}

function ctlToggle(address, label) {
  if (!ctlHas(address)) return "";
  const on = ctlOn(address);
  return `<div class="dev-field dev-field--act"><span>${esc(label)}</span>` +
    `<button class="ctl-toggle" data-ctl="${esc(address)}" data-ctl-kind="toggle"` +
    ` aria-pressed="${on}"${state.canWrite ? "" : " disabled"}>${on ? "ON" : "OFF"}</button></div>`;
}
function ctlNumber(address, label, unit, step, range = {}) {
  if (!ctlHas(address)) return "";
  const v = Number(ctlValue(address));
  return `<div class="dev-field dev-field--act"><span>${esc(label)}</span>` +
    `<span class="ctl-num"><input type="number" data-ctl="${esc(address)}" data-ctl-kind="number" aria-label="${esc(label)}"` +
    ` value="${Number.isFinite(v) ? v : 0}" step="${step || 1}"` +
    `${range.min === undefined ? "" : ` min="${range.min}" max="${range.max}"`}${state.canWrite ? "" : " disabled"}>` +
    `<i>${esc(unit || "")}</i></span></div>`;
}

/* Reverb and echo types are an enumeration TotalMix sends as a float with no
 * key. The names are RME's, read off the FX panel; an index with no name
 * still shows its number rather than being dropped. */
const REVERB_TYPES = ["Small Room", "Medium Room", "Large Room", "Walls", "Shorty",
  "Attack", "Swagger", "Old School", "Echoistic", "8plus9", "Grand Wide",
  "Thicker", "Space", "Envelope", "Gated"];
const ECHO_TYPES = ["Stereo Echo", "Stereo Cross", "Pong Echo"];

/* Echo high cut is an enumeration, not a frequency: this table is the
   remote-protocol spec's own. Drawn as a number it would print 3 and
   mean 8 kHz. */
const ECHO_HIGHCUT = ["Off", "16 kHz", "12 kHz", "8 kHz", "4 kHz", "2 kHz"];
/* The writable form. An index TotalMix sends that the name table does not
 * cover is kept as an option of its own, so choosing another type cannot
 * silently rewrite an unknown one to 0. */
/* A channel's name and colour are writable over Global OSC and were read
 * only, which is most of what "the mixer is incomplete" meant: TotalMix lets
 * you name a strip and colour it, and those are the two things that make a
 * desk of 196 channels navigable at all. The name is a string control, so it
 * is the one place coerceOSCValue is handed something that is not a number.
 */
/* A labelled row whose control is the shared knob rather than a number
 * field. The settings page is a two column grid of label-and-control
 * rows, so the knob goes where the field would have been and keeps the
 * same width as every select and switch in that column. */
function ctlKnobField(address, label, min, max, step, unit, zero) {
  if (!ctlHas(address)) return "";
  return `<div class="dev-field dev-field--act dev-field--knob"><span>${esc(label)}</span>`
    + knobMarkup({ addr: address, min, max, step, unit, size: "sm",
        zero: zero === undefined ? min : zero, hue: "--neon-2" }, ctlValue(address))
    + `</div>`;
}

function ctlText(address, label) {
  if (!ctlHas(address)) return "";
  const v = ctlValue(address);
  return `<div class="dev-field dev-field--act dev-field--wide"><span>${esc(label)}</span>` +
    `<input class="ctl-text" type="text" data-ctl="${esc(address)}" data-ctl-kind="text" aria-label="${esc(label)}"` +
    ` value="${esc(v === null ? "" : String(v))}"${state.canWrite ? "" : " disabled"}></div>`;
}

function ctlSelect(address, label, names) {
  if (!ctlHas(address)) return "";
  const i = Math.round(Number(ctlValue(address)));
  const options = names.map((n, n_i) =>
    `<option value="${n_i}"${n_i === i ? " selected" : ""}>${esc(n)}</option>`);
  if (!names[i] && Number.isFinite(i)) {
    options.push(`<option value="${i}" selected>type ${i}</option>`);
  }
  return `<div class="dev-field dev-field--act"><span>${esc(label)}</span>` +
    `<select class="ctl-sel" data-ctl="${esc(address)}" data-ctl-kind="select" aria-label="${esc(label)}"` +
    `${state.canWrite ? "" : " disabled"}>${options.join("")}</select></div>`;
}

function controlRoomBlocks() {
  if (!ctlHas("/controlroom/mainout") && !ctlHas("/controlroom/dim")) return [];
  const blocks = [];

  blocks.push(devBlock("Control room", [
    ctlToggle("/controlroom/dim", "Dim"),
    ctlToggle("/controlroom/mainmono", "Mono"),
    ctlToggle("/controlroom/speakerb", "Speaker B"),
    ctlToggle("/controlroom/talkback", "Talkback"),
    ctlToggle("/controlroom/externalin", "External in"),
    ctlToggle("/controlroom/mutefx", "Mute FX"),
    ctlToggle("/controlroom/linkab", "Link A/B"),
    ctlNumber("/controlroom/dimreduction", "Dim amount", "dB", 1),
    ctlNumber("/controlroom/recallvolume", "Recall volume", "dB", 1),
    ctlNumber("/controlroom/extingain", "External in gain", "dB", 1),
  ].join("")));

  blocks.push(devBlock("Monitoring routing", ROOM_ASSIGN.map(ctlChannel).join("")));

  const global = [
    ctlToggle("/globalmute", "Global mute"),
    ctlToggle("/globalsolo", "Global solo"),
  ].filter(Boolean).join("");
  if (global) blocks.push(devBlock("Global", global));

  const groups = [1, 2, 3, 4].flatMap((n) => [
    ctlToggle(`/fadergroup/${n}`, `Fader ${n}`),
    ctlToggle(`/mutegroup/${n}`, `Mute ${n}`),
    ctlToggle(`/sologroup/${n}`, `Solo ${n}`),
  ]).join("");
  if (groups) blocks.push(devBlock("Groups", groups));

  return blocks;
}

function fxBlocks() {
  return FX_RACK.filter((fx) => ctlHas(fx.enable)).map((fx) => devBlock(fx.title, [
    ctlToggle(fx.enable, "Enabled"),
    ...[fx.select, ...(fx.selects || [])].map((s) => ctlSelect(s.addr, s.cap, s.names)),
    ...fx.knobs.map((k) => ctlNumber(k.addr, k.cap, k.unit, k.step, k)),
  ].join("")));
}

/* TotalMix reports each slot as 0 off, 2 active or 3 active and changed since
 * it was loaded. */
function snapshotSlots(cls, label) {
  const out = [];
  for (let i = 1; i <= 8; i += 1) {
    const addr = `/snapshot/load/${i}`;
    if (!ctlHas(addr)) continue;
    const mark = snapshotMark(addr);
    out.push(`<button class="${cls}" data-ctl="${addr}" data-ctl-kind="action" data-snap="${mark}"`
      + ` title="Load snapshot ${i}"${state.canWrite ? "" : " disabled"}>${label}${i}</button>`);
  }
  return out.join("");
}

function snapshotMark(address) {
  const v = Number(ctlValue(address));
  return v === 3 ? "changed" : v === 2 ? "active" : "";
}

function snapshotBlock() {
  const slots = snapshotSlots("chip", "");
  return slots ? [devBlock("Snapshots", `<div class="ctl-row">${slots}</div>`)] : [];
}

function durecBlock() {
  const st = ctlValue("/durec/state");
  if (st === null) return [];
  return [devBlock("DURec", devField("State", String(st)))];
}

/* One delegated listener for the whole detail pane, because renderDevice
 * replaces its innerHTML on every frame that touches the device - anything
 * bound to a node would be thrown away with it. */
/* ---- the channel editor ------------------------------------------------
 *
 * TotalMix publishes a channel's whole processing chain as OSC addresses -
 * three EQ bands, a low cut, a compressor/expander, auto level, and on an
 * output a nine-band room EQ - and until now the console showed a fader and
 * a mute of it. The editor is where the rest lives, because a strip 62px
 * wide is not where anyone wants to set a Q.
 *
 * It reads and writes through the same control mirror the device page uses,
 * so there is one writer and one optimistic update, not two.
 */

/* EQ band types, in list box order. The same index means a different filter
 * on a low band and a high one. */
const TMIX_LOW_TYPES = ["Peak", "Low Shelf", "High Pass", "Low Pass"];
const TMIX_HIGH_TYPES = ["Peak", "High Shelf", "Low Pass", "High Pass"];
const TMIX_LOW_SHAPE = ["peaking", "lowshelf", "highpass", "lowpass"];
const TMIX_HIGH_SHAPE = ["peaking", "highshelf", "lowpass", "highpass"];

/* Band 1 is the low end. The other bands that carry a type - 3 on a channel,
 * 8 and 9 in the Room EQ - are all at the high end. */
function bandTypeTable(n) {
  return n === 1 ? { names: TMIX_LOW_TYPES, shapes: TMIX_LOW_SHAPE }
    : { names: TMIX_HIGH_TYPES, shapes: TMIX_HIGH_SHAPE };
}

const TMIX_SLOPES = ["6 dB/oct", "12 dB/oct", "18 dB/oct", "24 dB/oct"];
const TMIX_CROSSFEED = ["Off", "1", "2", "3", "4", "5"];

const tmStatus = () => state.status?.totalmix || {};
const isUFXPlus = () => /UFX\+/.test(tmStatus().device || ctlValue("/status/device") || "");

/* Reference levels, in the order of TotalMix's own list box, which is what
 * the index counts. The list differs per socket and per device, so only the
 * UFX+ is named, from its manual; anywhere else the bare index is shown. */
function refLevelNames(ch) {
  if (!isUFXPlus()) return null;
  if (ch.type === "input") return ["+4 dBu", "Lo Gain"];
  if (ch.index >= 8) return ["Low", "High"];
  const line = ["-10 dBV", "+4 dBu", "Hi Gain"];
  return ch.index < 2 ? [...line, "+24 dBu"] : line;
}

/* The UFX+'s line inputs trim 0 to 12 dB, its mic inputs reach 75. */
function inputGainRange(ch) {
  if (!isUFXPlus() || ch.type !== "input") return {};
  return { min: 0, max: ch.index < 8 ? 12 : 75 };
}

let builtControlCount = -1;
let editorChannel = null;   // the key of the channel being edited
/* Which page the editor is showing: settings, eq or dyn. The strip's chips
 * each open their own, the way TotalMix's gear, EQ and D do, so a click
 * lands on the thing it names rather than on a scroll of every block. */
let editorPage = "settings";

function chanPrefix(ch) {
  if (ch.type === "output") return `/output/${ch.index}`;
  if (ch.type === "playback") return `/playback/${ch.index}`;
  return `/input/${ch.index}`;
}

/* A band is three or four addresses that have to be read together, and a
 * band whose freq never arrived is not a band - drawing it at 0 Hz would
 * put a handle hard against the left edge of the curve. */
function tmixBands(prefix, count, group = "eq") {
  const at = (n, role) => `${prefix}/${group}/band${n}${role}`;
  const bands = [];
  for (let n = 1; n <= count; n += 1) {
    // ctlValue reports a missing address as null, not undefined. Testing
    // the wrong one made every band exist: a playback strip, which has no
    // EQ at all, came back with three bands at 0 Hz and a curve drawn for
    // them, which is indistinguishable from an EQ that is simply flat.
    const freq = ctlValue(at(n, "freq"));
    if (freq === null) continue;
    const typeIndex = ctlValue(at(n, "type"));
    const table = bandTypeTable(n);
    bands.push({
      label: `B${n}`,
      freq,
      gain: ctlValue(at(n, "gain")) ?? 0,
      q: ctlValue(at(n, "q")) ?? 1,
      type: typeIndex === null ? "peaking"
        : table.shapes[Math.round(typeIndex)] || "peaking",
      names: table.names,
      addresses: {
        freq: at(n, "freq"), gain: at(n, "gain"),
        q: at(n, "q"), type: at(n, "type"),
      },
    });
  }
  return bands;
}

/* A block whose controls are all absent is a heading over nothing, which on
 * a desk with 196 channels is most of them - an ADAT return has no 48 V and
 * no instrument switch. Empty blocks are dropped rather than disabled, so
 * what the editor shows is what the channel actually has. */
/* A block, tagged with the editor page it belongs on. The page is in the
 * markup rather than in a parallel list because the list would be the
 * second place that has to agree about what a block is, and the one that
 * goes stale is always the one nobody is looking at. */
/* A row of knobs for a block whose values are continuous.
 *
 * The dynamics and auto-level pages were number fields, which is a
 * reasonable way to type an exact threshold and a bad way to find one
 * by ear: you cannot sweep a spinner, and four of them stacked say
 * nothing about which way is more. The knob is the same component the
 * EQ, the FX rack and the control room use, so there is one dial in
 * this console rather than one per panel. */
function ctlKnobRow(specs) {
  const knobs = specs.filter((k) => ctlHas(k.addr))
    .map((k) => knobMarkup({ ...k, size: "sm" }, ctlValue(k.addr))).join("");
  return knobs ? `<div class="chan-knobs">${knobs}</div>` : "";
}

/* A processing block's enable belongs in its heading, not in a row of
 * its own. Every one of these blocks is a thing that is on or off, so
 * "EQ" followed by a full row reading "Enabled   OFF" spent two lines
 * and about 50px saying the title twice - and the panel sits beside the
 * strip, where vertical space is the whole budget. In the heading the
 * switch is also where the eye already is when it reads the title. */
function chanBlock(title, rows, extra = "", page = "settings", enable = null) {
  const body = rows.filter(Boolean).join("");
  if (!body && !extra) return "";
  const sw = enable && ctlHas(enable)
    ? `<button class="ctl-toggle blk-sw" data-ctl="${esc(enable)}" data-ctl-kind="toggle"`
      + ` aria-pressed="${ctlOn(enable)}"`
      + ` title="${esc(`${title} on or off`)}"${state.canWrite ? "" : " disabled"}`
      + `>${ctlOn(enable) ? "ON" : "OFF"}</button>`
    : "";
  return `<section class="dev-block" data-page="${page}"><h4>${esc(title)}${sw}</h4>
    ${body ? `<div class="dev-grid">${body}</div>` : ""}${extra}</section>`;
}

/* Flowed down the shared column grid, a band's four fields land in four
 * different columns - "B1 freq" above "B1 gain" but "B1 Q" one column over -
 * so reading one band means tracking across the panel. A band is a row. */
function eqRows(bands, gainStep) {
  /* Knobs, not number fields. A row of three spinners is a form; three
   * dials with the number inside is a reading you can take at a glance,
   * which is what the hardware and every good mixer UI do. The knob is
   * the shared one - same component as the pan, the dynamics and the FX
   * rack - so there is one thing to fix when a knob is wrong.
   * Ranges and steps are the UFX+ manual's. */
  const body = bands.map((band, i) => {
    const a = band.addresses;
    let knobs = [
      ctlHas(a.freq) && knobMarkup(
        { addr: a.freq, min: 20, max: 20000, step: 1, cap: "freq", unit: "Hz", size: "sm",
          hue: "--neon" }, ctlValue(a.freq)),
      ctlHas(a.gain) && knobMarkup(
        { addr: a.gain, min: -20, max: 20, step: gainStep, zero: 0, cap: "gain", unit: "dB",
          size: "sm", hue: "--neon-2" }, ctlValue(a.gain)),
      ctlHas(a.q) && knobMarkup(
        { addr: a.q, min: 0.4, max: 9.9, step: 0.1, cap: "Q", size: "sm" }, ctlValue(a.q)),
    ].filter(Boolean);
    /* A band with no knob for a slot still needs that column filled. */
    while (knobs.length < 3) knobs.push("<span></span>");
    knobs = knobs.join("");
    /* Five cells a band, one per grid column: tag, freq, gain, Q, type.
     *
     * The knobs used to go in a flex wrapper, so a band contributed
     * three items to a five column grid - and grid items fill in order,
     * so band 2 started in column 4 of band 1's row and band 3 wrapped
     * onto a line of its own with its knobs under the gap. It read as a
     * layout that had given up, and it is why nothing lined up down the
     * panel. A missing cell is an empty span rather than nothing, for
     * the same reason: the count per band has to be constant. */
    const type = ctlHas(a.type)
      ? ctlSelect(a.type, "", band.names)
      : `<span class="eq-notype" title="${esc(
          `Band ${i + 1} is a peaking band - RME gives a type only to the `
          + `outermost bands, which can also be shelves`)}">peak</span>`;
    return bandTag(i, `B${i + 1}`)
      + knobs + type;
  }).join("");
  return `<div class="eq-rows">${body}</div>`;
}

/* Nine bands stand side by side, as in TotalMix's Room EQ window: a column for
 * each band, a row for each setting. */
function eqColumns(bands, gainStep) {
  const knob = (addr, spec) => (ctlHas(addr)
    ? knobMarkup({ addr, size: "sm", ...spec }, ctlValue(addr)) : "<span></span>");
  const row = (label, cell) => `<span class="eq-col-label">${label}</span>${bands.map(cell).join("")}`;
  return `<div class="eq-cols" style="--bands:${bands.length}">`
    + row("Band", (b, i) => bandTag(i, i + 1))
    + row("Gain dB", (b, i) => knob(b.addresses.gain, { min: -20, max: 20, step: gainStep, zero: 0, cap: `band ${i + 1} gain`, unit: "dB", hue: "--neon-2" }))
    + row("Freq Hz", (b, i) => knob(b.addresses.freq, { min: 20, max: 20000, step: 1, cap: `band ${i + 1} freq`, unit: "Hz", hue: "--neon" }))
    + row("Q", (b, i) => knob(b.addresses.q, { min: 0.4, max: 9.9, step: 0.1, cap: `band ${i + 1} Q` }))
    + row("Type", (b) => (ctlHas(b.addresses.type) ? ctlSelect(b.addresses.type, "", b.names) : "<span></span>"))
    + "</div>";
}

function chanEQBlock(ch, prefix) {
  const bands = tmixBands(prefix, 3);
  if (!bands.length) return "";
  return chanBlock("EQ", [],
    eqSplit("eq", prefix, bands, 0.5), "eq", `${prefix}/eq/enable`);
}

function chanRoomEQBlocks(ch, prefix) {
  if (ch.type !== "output" || !ctlHas(`${prefix}/roomeq/enable`)) return [];
  const sides = ctlOn(`${prefix}/stereo`)
    ? [[prefix, " L"], [`/output/${ch.index + 1}`, " R"]] : [[prefix, ""]];
  return sides.map(([p, side], i) => {
    const bands = tmixBands(p, 9, "roomeq");
    if (!bands.length) return "";
    return chanBlock(`Room EQ${side}`, [], eqCanvas("roomeq", p) + eqColumns(bands, 0.1)
      + `<div class="eq-foot">`
      + ctlKnobRow([
        { addr: `${p}/delay`, min: 0, max: 42, step: 0.01, cap: "delay", unit: "ms" },
        { addr: `${p}/gain`, min: -24, max: 3, step: 0.1, zero: 0, cap: "volume cal.", unit: "dB" },
      ])
      + `<button class="chip" type="button" data-eqimport="${esc(p)}"${state.canWrite ? "" : " disabled"}`
      + ` title="Load filters exported by REW, Equalizer APO or AutoEq">Import filters</button>`
      + `<button class="chip" type="button" data-roomcorr="${esc(p)}" data-enable="${esc(prefix)}/roomeq/enable"`
      + ` title="Measure this speaker with REW and correct it">Measure with REW</button></div>`, "eq", i ? null : `${prefix}/roomeq/enable`);
  });
}

/* The curve beside its bands, so both stay visible on a short row. */
function eqSplit(kind, prefix, bands, gainStep) {
  return `<div class="eq-split">${eqCanvas(kind, prefix)}${eqRows(bands, gainStep)}</div>`;
}

function eqCanvas(kind, prefix) {
  return `<div class="eq-graph"><canvas class="chan-curve" data-eq="${kind}"`
    + ` data-prefix="${esc(prefix)}"></canvas></div>`;
}

/* The editor's three pages, as TotalMix divides them: the gear, EQ and D
 * chips on the strip each open their own. One scroll holding every block
 * answers "show me everything about this channel", which is not a question
 * anybody asks while mixing - what they want is the EQ, now, beside the
 * strip they are listening to. */
function chanPages(ch) {
  const all = chanBlocks(ch);
  return {
    settings: all.filter((b) => /data-page="settings"/.test(b)),
    eq: all.filter((b) => /data-page="eq"/.test(b)),
    dyn: all.filter((b) => /data-page="dyn"/.test(b)),
  };
}

const CHAN_PAGE_TITLES = { settings: "settings", eq: "EQ", dyn: "dynamics" };

/* Phase, gain, delay and the Room EQ are separate for the two halves of a
 * stereo channel; the right one is addressed as the next channel. */
function perSide(ch, name, build) {
  const at = (i) => `/${ch.type}/${i}/${name}`;
  if (!ctlOn(`${chanPrefix(ch)}/stereo`)) return build(at(ch.index), "");
  return build(at(ch.index), " L") + build(at(ch.index + 1), " R");
}

function chanBlocks(ch) {
  const p = chanPrefix(ch);
  const out = ch.type === "output";
  return [
    chanBlock("Channel", [
      ctlText(`${p}/name`, "Name"),
      ctlToggle(`${p}/mute`, "Mute"),
      perSide(ch, "phase", (addr, side) => ctlToggle(addr, `Phase invert${side}`)),
      ctlToggle(`${p}/stereo`, "Stereo"),
      ctlToggle(`${p}/48v`, "48 V"),
      ctlToggle(`${p}/pad`, "Pad"),
      ctlToggle(`${p}/instrument`, "Instrument"),
      ctlToggle(`${p}/autoset`, "Auto set"),
      ctlToggle(`${p}/pfl`, "PFL"),
      out ? ctlToggle(`${p}/loopback`, "Loopback") : "",
      out ? ctlToggle(`${p}/talkbacksel`, "Talkback") : "",
      out ? "" : perSide(ch, "gain", (addr, side) =>
        ctlNumber(addr, `Gain${side}`, "dB", 0.5, inputGainRange(ch))),
      refLevelNames(ch) ? ctlSelect(`${p}/reflevel`, "Reference level", refLevelNames(ch))
        : ctlNumber(`${p}/reflevel`, "Reference level index", "", 1),
      out ? ctlNumber(`${p}/volume`, "Volume", "dB", 0.5, { min: MIN_DB, max: MAX_DB }) : "",
      out ? ctlKnobField(`${p}/balpan`, "Balance", -1, 1, 0.01, "", 0)
          : ctlKnobField(`${p}/width`, "Width", -1, 1, 0.01, "", 0),
      ctlToggle(`${p}/msproc`, "M/S processing"),
      out ? ctlSelect(`${p}/crossfeed`, "Crossfeed", TMIX_CROSSFEED) : "",
      out ? ctlKnobField(`${p}/fxreturn`, "FX return", MIN_DB, MAX_DB, 0.5, "dB")
          : ctlKnobField(`${p}/fxsend`, "FX send", MIN_DB, MAX_DB, 0.5, "dB"),
      ctlToggle(`${p}/record`, "DURec record"),
      ctlNumber(`${p}/playchan`, "DURec play channel", "", 1),
    ]),
    chanEQBlock(ch, p),
    chanBlock("Low cut", [
      ctlNumber(`${p}/lowcut/freq`, "Frequency", "Hz", 1, { min: 20, max: 500 }),
      ctlSelect(`${p}/lowcut/slope`, "Slope", TMIX_SLOPES),
    ], "", "eq", `${p}/lowcut/enable`),
    chanBlock("Dynamics", [],
      ctlKnobRow([
        { addr: `${p}/dynamics/gain`, min: -30, max: 30, step: 0.1, zero: 0,
          cap: "gain", unit: "dB", hue: "--neon-2" },
        { addr: `${p}/dynamics/compthres`, min: -60, max: 0, step: 0.1,
          cap: "comp thr", unit: "dB" },
        { addr: `${p}/dynamics/compratio`, min: 1, max: 10, step: 0.1,
          cap: "comp", unit: ":1" },
        { addr: `${p}/dynamics/expthres`, min: -99, max: -20, step: 0.1,
          cap: "exp thr", unit: "dB" },
        { addr: `${p}/dynamics/expratio`, min: 1, max: 10, step: 0.1,
          cap: "exp", unit: ":1" },
        { addr: `${p}/dynamics/attack`, min: 0, max: 200, step: 1,
          cap: "attack", unit: "ms" },
        { addr: `${p}/dynamics/release`, min: 100, max: 999, step: 1,
          cap: "release", unit: "ms" },
      ]), "dyn", `${p}/dynamics/enable`),
    chanBlock("Auto level", [],
      ctlKnobRow([
        { addr: `${p}/autolevel/maxgain`, min: 0, max: 18, step: 0.1,
          cap: "max gain", unit: "dB", hue: "--neon-2" },
        { addr: `${p}/autolevel/headroom`, min: 3, max: 12, step: 0.1,
          cap: "headroom", unit: "dB" },
        { addr: `${p}/autolevel/risetime`, min: 0.1, max: 9.9, step: 0.1,
          cap: "rise", unit: "s" },
      ]), "dyn", `${p}/autolevel/enable`),
    ...chanRoomEQBlocks(ch, p),
  ].filter(Boolean);
}

/* The panel's own markup, placed in the row beside the strip it belongs
 * to rather than over the page.
 *
 * TotalMix opens the settings, EQ and dynamics pages inline: the strips
 * to the right slide along and everything else stays visible and keeps
 * metering. A modal is the opposite of that - it covers the desk to show
 * one channel, so the fader you are about to compare against is behind
 * it, and the panel has to be dismissed before anything else can be read.
 * For a mixer that is the wrong shape, however convenient the dialog
 * element is.
 *
 * It spans whole strip columns because the row is a column grid, which
 * also means the panel cannot drift out of step with the strip heights. */
function chanPanelMarkup(ch) {
  const pages = chanPages(ch);
  const blocks = pages[editorPage] || [];
  const title = CHAN_PAGE_TITLES[editorPage] || editorPage;
  const tabs = ["settings", "eq", "dyn"].map((page) =>
    `<button data-chanpage="${page}"${page === editorPage ? ' data-on="1"' : ""}
     >${esc(CHAN_PAGE_TITLES[page])}</button>`).join("");
  return `<aside class="chan-panel" data-page="${editorPage}" data-key="${esc(ch.key)}">
    <header>
      <span class="chan-panel-title">${esc(ch.name)} &middot; ${esc(title)}</span>
      <button class="chan-panel-close" data-chanmove="-1" title="Move left" aria-label="Move this strip left">&#9666;</button>
      <button class="chan-panel-close" data-chanmove="1" title="Move right" aria-label="Move this strip right">&#9656;</button>
      <button class="chan-panel-close" data-chanclose="1" aria-label="Close">&times;</button>
    </header>
    <nav class="chan-panel-tabs">${tabs}</nav>
    <div class="chan-panel-body">${blocks.length ? blocks.join("")
      : `<p class="muted">TotalMix publishes no ${esc(title)} for this channel.
         It appears as soon as the desk mentions it.</p>`}</div>
  </aside>`;
}

function renderChannelEditor() {
  const host = $(".chan-panel");
  if (!host || !editorChannel) return;
  /* The panel's own controls have to be wired here, because the panel
     is not a child of anything that is.
     It became a grid item in the mixer row rather than a dialog, and
     the wiring stayed on #channel-editor, the dialog it replaced - so
     every switch, select and knob in it was rendered, correctly
     addressed, and connected to nothing. A click set no value and
     raised no error; the control simply sprang back on the next frame,
     which is indistinguishable from a write TotalMix refused.
     buildStrips makes a fresh element each time, and wireControlHost
     marks what it has wired, so this wires each new panel once. */
  wireControlHost(host, renderChannelEditor);
  // The curve is painted after the markup exists, because it sizes itself
  // from the parent that the markup just created.
  paintChannelCurves(host, true);
}

/* Draw the panel's EQ curves, skipping any whose bands have not moved. It
 * runs on every knob step and every controls frame, so an unchanged curve
 * has to cost a comparison and not a repaint. */
function paintChannelCurves(host, force) {
  for (const canvas of host?.querySelectorAll(".chan-curve") || []) {
    const group = canvas.dataset.eq;
    const prefix = canvas.dataset.prefix;
    const bands = tmixBands(prefix, group === "roomeq" ? 9 : 3, group);
    const enabled = ctlOn(`${prefix}/${group}/enable`);
    const lowCut = group === "eq" ? lowCutOf(prefix) : null;
    const sig = JSON.stringify([bands, enabled, lowCut]);
    if (!force && canvas.dataset.sig === sig) continue;
    canvas.dataset.sig = sig;
    drawEQCurve(canvas, bands, {
      height: group === "roomeq" ? 170 : 130,
      range: 20,
      width: canvas.parentElement.clientWidth || 330,
      enabled,
      lowCut,
    });
  }
}

function openChannelEditor(key, page) {
  // Clicking the chip that is already open closes the panel, as the same
  // chip does in TotalMix. Without it the only way out is the cross, and
  // the gesture that opened it does nothing the second time.
  if (editorChannel === key && (!page || page === editorPage)) {
    editorChannel = null;
  } else {
    editorChannel = key;
    if (page) editorPage = page;
  }
  buildStrips();
  // Opened near the right edge, most of the panel would be out of sight.
  const panel = editorChannel === null ? null : $(".chan-panel");
  if (panel) panel.scrollIntoView({ block: "nearest", inline: "nearest" });
}
/* One writer for every mirrored OSC control, wherever it is drawn. The
 * device page and the channel editor both replace their innerHTML, so the
 * listener is delegated to the host that survives. */
/* Both hosts redraw by replacing their innerHTML, which destroys the control
 * the write came from - so after setting an EQ frequency and pressing Enter
 * the caret was back at the top of the document, and tabbing to the next band
 * started from the beginning of the page. With 53 number fields in a channel
 * editor that makes the sheet unusable for the thing it is for.
 *
 * The address is the identity that survives the rebuild, so the focus is
 * restored by that, along with the caret position where the element has one.
 */
function captureFocus() {
  const el = document.activeElement;
  if (!el || !el.dataset || !el.dataset.ctl) return null;
  const at = { address: el.dataset.ctl, start: null, end: null };
  // selectionStart throws on an <input type=number> in some browsers and is
  // simply null in others, so neither is allowed to break the write.
  try { at.start = el.selectionStart; at.end = el.selectionEnd; } catch { /* no caret */ }
  return at;
}

function restoreFocus(at) {
  if (!at) return;
  const el = document.querySelector(`[data-ctl="${CSS.escape(at.address)}"]`);
  if (!el) return;
  el.focus();
  if (at.start === null) return;
  try { el.setSelectionRange(at.start, at.end); } catch { /* no caret */ }
}

/* `redraw` is optional. It used to be called unconditionally, and two
 * call sites passed `false` to mean "do not redraw" - which threw
 * "redraw is not a function" after the write had already gone out. The
 * write lands, the mirror updates, and then the handler dies before the
 * control is repainted, so the button springs back and the page looks
 * like it ignored the click. */
function sendControl(address, value, redraw) {
  return latestWrite(`ctl ${address}`, () => sendControlNow(address, value, redraw));
}

async function sendControlNow(address, value, redraw) {
  const focused = captureFocus();
  try {
    await post("/api/totalmix/control", { address, value }, "Control");
    // TotalMix does not echo a write back to the client that made it, so
    // the mirror is updated here or the control springs back.
    const hit = state.controls.find((c) => c.address === address);
    if (hit) { hit.value = value; controlIndex.clear(); controlIndexAt = -1; }
    if (typeof redraw === "function") redraw();
    restoreFocus(focused);
  } catch (err) {
    // post() has already shown the user the failure; this is for the
    // diagnostics ring, which is the only way a handler fault is visible
    // from the server side.
    reportError("device-control", `${address}: ${err.message}`);
  }
}

function wireControlHost(host, redraw) {
  if (!host || host.dataset.ctlWired === "1") return;
  host.dataset.ctlWired = "1";
  host.addEventListener("click", (event) => {
    const el = event.target.closest("[data-ctl]");
    if (!el || el.disabled) return;
    const kind = el.dataset.ctlKind;
    if (kind === "toggle") sendControl(el.dataset.ctl, ctlOn(el.dataset.ctl) ? 0 : 1, redraw);
    if (kind === "action") {
      if (el.dataset.confirm && !confirm(el.dataset.confirm)) return;
      // A command, not a value: the mirror keeps what TotalMix last reported.
      post("/api/totalmix/control", { address: el.dataset.ctl, value: 1 }, "Control").catch(() => {});
    }
  });
  host.addEventListener("change", (event) => {
    const el = event.target.closest('[data-ctl-kind="number"], [data-ctl-kind="select"], '
      + '[data-ctl-kind="text"]');
    if (!el || el.disabled) return;
    /* A name is a string, and every other control is a number. Coercing the
     * lot with Number() turned a rename into NaN, which the guard below then
     * dropped without a word - the field would accept the text, the write
     * would never leave, and the old name would come back on the next redraw.
     */
    if (el.dataset.ctlKind === "text") {
      sendControl(el.dataset.ctl, el.value, redraw);
      return;
    }
    let v = Number(el.value);
    if (!Number.isFinite(v)) return;
    // The browser enforces min and max on the arrows but not on typing.
    if (el.max) v = clamp(v, Number(el.min), Number(el.max));
    sendControl(el.dataset.ctl, v, redraw);
  });
  /* Knobs write on input, not change: a drag has to be followed, and a
   * range input fires change only when the pointer goes up. The dial and
   * the number are moved here too rather than waiting for a redraw, so
   * the knob tracks the hand - feedback for most of these addresses
   * comes back, but a control that lags its own drag feels broken even
   * when the write landed. */
  host.addEventListener("input", (event) => {
    const input = event.target.closest(".knob input");
    if (!input) return;
    const knob = input.closest(".knob");
    const address = knob?.dataset.knob;
    if (!address) return;
    const v = Number(input.value);
    if (!Number.isFinite(v)) return;
    knobSet(knob, v, { step: Number(input.step) || 0.1, unit: knobUnitOf(knob) });
    // The curve beside a band knob follows the drag; nothing else redraws.
    sendControl(address, v, () => paintChannelCurves(host));
  });
}

/* The unit a knob prints with, recovered from its caption. Kept out of a
 * data attribute because the caption already carries it and two copies
 * of the same string is how they come to disagree. */
function knobUnitOf(knob) {
  const cap = knob.querySelector(".knob-cap")?.textContent || "";
  return /(Hz|dB)$/.exec(cap)?.[0] || "";
}

function wireDeviceControls() {
  wireControlHost($("#device-detail"), renderDevice);
}

function wireChannelEditor() {
  const sheet = $("#channel-editor");
  if (!sheet) return;
  wireControlHost(sheet, renderChannelEditor);
  // Forget the channel on close, so a reopened dialog cannot paint a curve
  // for a channel the user is no longer looking at.
  sheet.addEventListener("close", () => { editorChannel = null; });
}

function totalmixBlocks(device) {
  const extra = device.extra || {};
  const meters = Object.keys(state.meters).length;
  const blocks = [devBlock("OSC", [
    devField("Dialect", extra.observed_mode || extra.mode || "--",
      extra.mode_mismatch ? "bad" : "good"),
    devField("Configured", extra.mode || "--"),
    devField("Send to", `${extra.host || ""}:${extra.port || ""}`),
    devField("Listen", `:${extra.listen_port || ""}`),
    devField("Parse errors", String(extra.parse_errors ?? 0),
      extra.parse_errors ? "bad" : "idle"),
    devField("Cached", extra.restored ? "yes" : "no", extra.restored ? "idle" : "good"),
    devField("Peak hold",
      !extra.hold_feed?.port ? "held here"
        : extra.hold_feed.live ? `TotalMix, from :${extra.hold_feed.port}`
        : `held here (nothing on :${extra.hold_feed.port})`,
      extra.hold_feed?.live ? "good" : "idle"),
  ].join(""))];

  blocks.push(devBlock("Signal", [
    devField("Channels", String(state.channels.length)),
    devField("Metered", String(meters), meters ? "good" : "idle"),
    devField("Sends", String((state.sends || []).length)),
    devField("Main out", formatDB(extra.master)),
  ].join("")));

  const reported = extra.reported || {};
  if (Object.keys(reported).length) {
    blocks.push(devBlock("Reported", Object.entries(reported)
      .map(([k, v]) => devField(k, String(v))).join("")));
  }

  // Which sources feed the selected submix, as the mixer highlight shows.
  const destinations = [...new Set((state.sends || []).map((x) => x.destination))].sort((a, b) => a - b);
  if (destinations.length) {
    blocks.push(devBlock("Submix destinations", destinations.slice(0, 16).map((d) => {
      const feeding = (state.sends || []).filter((x) => x.destination === d && sendIsOpen(x)).length;
      const channel = state.channelsByKey.get(`out/${d}`);
      return devField(channel ? channel.name : `Output ${d + 1}`, `${feeding} src`, feeding ? "good" : "idle");
    }).join("")));
  }
  return blocks;
}

function adiBlocks() {
  const adi = state.status?.adi || {};
  const sync = state.status?.meter_sync || {};
  return [
    devBlock("MIDI", [
      devField("In port", String(adi.midi_port_in ?? "--")),
      devField("Out port", String(adi.midi_port_out ?? "--")),
      devField("Status", adi.status_loaded ? "synced" : "waiting", adi.status_loaded ? "good" : "idle"),
      devField("Parameter sets", String(adi.parameter_sets ?? 0)),
    ].join("")),
    devBlock("Meter colour", [
      devField("Screen sync", sync.enabled ? "on" : "off", sync.enabled ? "good" : "idle"),
      devField("Detected", sync.detected?.hex || "--"),
      devField("Maps to", sync.mapped_name || "--"),
    ].join("")),
  ];
}

/* The MADI panel mirrors what RME's MIDI Remote shows. The decoded state
 * comes first, because that is what anybody reading this wants; the raw
 * register dump stays underneath it for the indices the manual's table does
 * not name. Both models are decoded - see madiFacts. */
function madiBlocks(device) {
  const madi = state.madi?.devices?.find(
    (d) => `madi-${d.model_id}-${d.device_id}` === device.id) || {};
  const params = madi.parameters || {};
  const entries = Object.entries(params).sort((a, b) => Number(a[0]) - Number(b[0]));

  const blocks = [devBlock("Remote", [
    devField("Model id", `0x${(madi.model_id || 0).toString(16)}`),
    devField("Device id", String(madi.device_id ?? "--")),
    devField("MIDI port", madi.port_name || "--"),
    devField("Last seen", madi.first_seen ? new Date(madi.first_seen).toLocaleTimeString() : "--"),
    devField("Parameters", String(entries.length), entries.length ? "good" : "idle"),
  ].join(""))];

  const facts = madiFacts(madi);
  if (facts.length) {
    blocks.push(devBlock("Reported state", facts.map(
      ([k, v, tone]) => devField(k, v ?? "?", tone)).join("")));
  }

  const report = madiReportHTML(madi.report);
  if (report) blocks.push(`<div class="dev-block" style="grid-column:1/-1">${report}</div>`);

  if (entries.length) {
    blocks.push(`<div class="dev-block" style="grid-column:1/-1">
      <h3>Raw registers</h3>
      <p class="hint" style="margin-bottom:6px">
        Every parameter as the device returned it, by index. The named state
        above is decoded from these; the rest are indices RME's published
        table does not give a meaning.
      </p>
      <div class="dev-params">${entries.map(([index, value]) =>
        `<div class="dev-param" data-zero="${Number(value) ? 0 : 1}">` +
        `<i>P${String(index).padStart(2, "0")}</i><b>${value}</b></div>`).join("")}</div>
    </div>`);
  }
  return blocks;
}

function deviceCard(device) {
  const level = device.status === "dialect!" ? "warn" : device.online ? "good" : "bad";
  return `<article class="device-card" role="button" tabindex="0" data-state="${level}"
    data-device="${esc(device.id)}" title="${esc(device.transport)}">
    <div><span class="name">${esc(device.name)}</span>
    <span class="state">${esc(device.online ? device.status : "Offline")}</span></div></article>`;
}

/* A converter's channels are not in TotalMix's channel list, because they do
 * not come from TotalMix at all - RMEdiy polls the unit over MIDI-over-MADI
 * and folds the result into the same meter map. They still have to be
 * channels here, or they are meter keys nothing can name, pick or draw: the
 * picker lists channels, the walls resolve a key through one, and the strips
 * are built from them.
 *
 * So they are synthesised from whatever meter keys are present, on the same
 * "create it when you see it" rule TotalMix channels follow. The bus is its
 * own value rather than in/pb/out, so a bus filter cannot sweep a converter
 * input in with a TotalMix one - they are different desks.
 */
function madiChannelsFromMeters() {
  const out = [];
  for (const key of Object.keys(state.meters || {})) {
    if (!key.startsWith("madi/")) continue;
    const parts = key.split("/");          // madi/<model>/<device>/<ad|da>/<n>
    if (parts.length !== 5) continue;
    const [, model, device, side, n] = parts;
    // gr/<n> is an A/D channel's limiter gain reduction, published beside
    // the levels; it is not a channel, and as one it came out as a second
    // "Out N" carrying a gain-reduction figure as its level.
    if (side !== "ad" && side !== "da") continue;
    // The MADI channel this one replaces in the stream, where the server
    // worked it out. Carrying it in the name is what lets somebody match a
    // converter input against the desk strip it arrives on - "ADI-8 QS In 1"
    // and "MADI 33" are the same signal, and nothing on screen said so.
    const unit = madiUnitFor(Number(model), Number(device));
    const first = unit?.madi_first || 0;
    const ch = Number(n) + 1;
    out.push({
      key,
      name: `${unit?.model || `MADI ${model}/${device}`} ` +
        (unit?.report?.[`${side}_names`]?.[Number(n)] || `${side === "ad" ? "In" : "Out"} ${ch}`) +
        (first ? ` \u00b7 MADI ${first + Number(n)}` : ""),
      bus: "madi",
      type: side === "ad" ? "input" : "output",
      index: Number(n),
      level: 0, pan: 0, mute: false, solo: false,
      // There is no fader behind these: the unit reports a meter and nothing
      // that moves it, so nothing should offer one.
      readonly: true,
    });
  }
  out.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  return out;
}

function madiUnitFor(model, device) {
  return (state.madi?.devices || []).find(
    (d) => d.model_id === model && d.device_id === device) || null;
}

/* The one channel list: TotalMix's, plus any converter's. Everything that
 * lists, picks or resolves a channel reads this, so adding a transport adds
 * its channels everywhere at once instead of in each of the four places that
 * read state.channels directly. */
function allChannels() {
  const madi = madiChannelsFromMeters();
  return madi.length ? (state.channels || []).concat(madi) : (state.channels || []);
}

/* What a strip's markup is built from. A channels frame arrives whenever
 * any fader, pan or mute on the desk moves - including the one being
 * dragged here, because the server publishes its own optimistic update -
 * and setChannels used to rebuild every strip on every one of them. So the
 * fader under the pointer was destroyed mid-drag, which ended the drag,
 * and every strip on the page blinked each time anything changed. A value
 * is written into the strip that already exists; only a change to what the
 * markup prints rebuilds it. */
/* The twelve group enables, folded into the strip signature below. A
 * strip's group marks are drawn from them, so flipping one has to
 * rebuild the strips - without this the rail's own slot lit and every
 * strip the group governs stayed exactly as it was, which reads as the
 * switch having done nothing. */
function groupEnableSignature() {
  let out = "";
  for (const kind of ["mute", "solo", "fader"]) {
    for (let n = 1; n <= 4; n += 1) out += ctlOn(`/${kind}group/${n}`) ? "1" : "0";
  }
  return out;
}

/* The mirrored addresses that decide *markup* rather than a value.
 *
 * A controls frame arrives whenever anything on the desk moves, and
 * rebuilding on each one tore down 220 strips several times a second -
 * the meters are canvases inside them, so they read as flashing. The
 * guard was therefore the address *count*, which only catches the
 * opening snapshot. Everything that is markup rather than a number was
 * frozen from then on: group rings, loopback chips and lanes, the
 * stereo pairing, the rack and rail switches. Change a group in
 * TotalMix and the console showed the old one until the page was
 * reloaded.
 *
 * These addresses are switches and masks. They do not stream - nobody
 * toggles loopback twenty times a second - so hashing them is cheap and
 * a change in one really is a change to what should be on screen. The
 * continuous values stay out, and keep taking the no-rebuild path. */
let builtControlSig = null;
function controlMarkupSignature(channels) {
  let out = "";
  for (const kind of ["mute", "solo", "fader"]) {
    for (let n = 1; n <= 4; n += 1) out += ctlOn(`/${kind}group/${n}`) ? "1" : "0";
  }
  for (const c of channels) {
    const flags = groupFlagsAddress(c);
    out += `|${(flags && ctlValue(flags)) ?? ""}`
      + `,${ctlValue(`/${c.type}/${c.index}/stereo`) ?? ""}`;
    if (c.type === "input" || c.type === "output") {
      out += `,${ctlValue(`/output/${c.index}/loopback`) ?? ""}`;
    }
  }
  for (const c of channels) {
    out += `${ctlOn(`/${c.type}/${c.index}/phase`) ? "1" : "0"}`;
  }
  out += `|cue${ctlValue("/controlroom/cuechan") ?? ""}`;
  return out;
}

let builtChannelSig = null;
function channelSignature(channels) {
  /* The pairing is part of the signature, because it changes how many
   * strips there are and how many lanes each has. Leaving it out meant an
   * ST override redrew nothing: the strip kept its old lane count and the
   * second half stayed on screen as a strip of its own. */
  const { byKey } = channelGroups();
  let sig = channels.map((c) =>
    `${c.key}|${c.id}|${c.type}|${c.index}|${c.name}|${c.color ?? ""}` +
    `|${byKey.get(c.key)?.key ?? ""}|${byKey.get(c.key)?.stereo ? "s" : "m"}`)
    .join("\n");
  // Which panel is open is part of the signature: it is markup inside the
  // row, so opening, switching page or closing one is a change to what the
  // row contains and nothing else would redraw it.
  sig += `\n${editorChannel ?? ""}|${editorPage}|${groupEnableSignature()}`;
  /* Which inputs are fed by loopback. The lane is markup, so switching
     loopback on has to rebuild the strip or the mirror never appears. */
  sig += `\n${channels.filter((c) => c.type === "input"
    && Number(ctlValue(`/output/${c.index}/loopback`) ?? 0) > 0.5)
    .map((c) => c.key).join(",")}`;
  return sig;
}

function setChannels(channels) {
  state.channels = channels;
  state.channelsByKey = new Map(channels.map((c) => [c.key, c]));
  const sig = channelSignature(channels);
  if (sig !== builtChannelSig) {
    builtChannelSig = sig;
    buildStrips();
  } else {
    updateStripValues();
  }
  state.dirty.bridge = true;
  state.dirty.overview = true;
}

/* ------------------------------------------------------- ADI-2 controls */

/* buildControl renders one parameter as the control its metadata implies:
 * an enum becomes a select, a 0/1 becomes a switch, anything else becomes a
 * slider with a numeric readout in real units. */
function buildControl(meta, opts = {}) {
  const id = `${meta.address}.${meta.index}`;
  const row = document.createElement("div");
  row.className = "ctl";
  row.dataset.param = id;
  row.dataset.kind = meta.kind;

  const label = document.createElement("span");
  label.className = "ctl-label";
  label.textContent = opts.label ?? meta.name;

  const readout = document.createElement("span");
  readout.className = "ctl-value";
  readout.textContent = "--";

  row.append(label, readout);

  const holder = document.createElement("div");
  holder.className = "ctl-input";

  if (meta.kind === "toggle") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toggle";
    /* The name is in a sibling span, so without this the button has no
       accessible name at all - a screen reader reads 36 of these as
       "button", with no way to tell Mute from Bass Boost - and no
       pressed state either. */
    button.setAttribute("aria-label", String(opts.label ?? meta.name));
    button.setAttribute("aria-pressed", "false");
    if (/mute/i.test(meta.name)) button.dataset.danger = "1";
    button.addEventListener("click", () => {
      const next = !button.classList.contains("is-on");
      button.classList.toggle("is-on", next);
      button.setAttribute("aria-pressed", String(next));
      readout.textContent = next ? "On" : "Off";
      queueWrite(id, "/api/adi/value", { address: meta.address, index: meta.index, value: next ? 1 : 0 }, meta.name, 0);
    });
    holder.append(button);
    row.append(holder);
    return { row, meta, kind: "toggle", input: button, readout };
  }

  if (meta.kind === "enum") {
    const select = document.createElement("select");
    select.setAttribute("aria-label", String(opts.label ?? meta.name));
    // Shown until the device reports a value. Without it the list sits on
    // its first option, which reads as a setting the device never sent.
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "not reported";
    none.disabled = true;
    none.selected = true;
    select.append(none);
    (meta.options || []).forEach((option, i) => {
      const el = document.createElement("option");
      el.value = String(i);
      el.textContent = option;
      select.append(el);
    });
    select.addEventListener("change", () => {
      readout.textContent = select.options[select.selectedIndex]?.textContent ?? "";
      queueWrite(id, "/api/adi/value", { address: meta.address, index: meta.index, value: Number(select.value) }, meta.name, 0);
    });
    holder.append(select);
    row.append(holder);
    return { row, meta, kind: "enum", input: select, readout };
  }

  const slider = document.createElement("input");
  slider.type = "range";
  slider.setAttribute("aria-label", String(opts.label ?? meta.name));
  slider.min = String(meta.min);
  slider.max = String(meta.max);
  slider.step = String(meta.step || 1);
  slider.addEventListener("input", () => {
    const value = Number(slider.value);
    readout.textContent = formatValue(meta, value);
    queueWrite(id, "/api/adi/value", { address: meta.address, index: meta.index, value }, meta.name);
    if (meta.role) state.dirty.eq = true;
  });
  holder.append(slider);
  row.append(holder);
  return { row, meta, kind: "number", input: slider, readout };
}

const adiControls = new Map();

function rawValue(address, index) {
  return state.adiStatus?.[String(address)]?.[String(index)];
}

function displayValue(meta) {
  /* A write in flight wins over the shadow.
   *
   * The ADI-2 does not echo a parameter it was told to change, so the shadow
   * only moves once our own write has been sent and acknowledged. Until then
   * it still holds the old value - and paintEQ rebuilds the curve from here
   * on every frame of a drag. So dragging a handle used to fight you: the
   * write was queued with a 60 ms debounce, and in the meantime each repaint
   * put the handle back where the device last said it was. */
  const pendingValue = state.pending.get(`${meta.address}.${meta.index}`);
  if (pendingValue !== undefined) return pendingValue;
  const raw = rawValue(meta.address, meta.index);
  if (raw === undefined || raw === null) return undefined;
  // offset is where a list starts when that is not 0.
  const own = raw - (meta.offset || 0);
  return meta.scale ? own / meta.scale : own;
}

function buildADISections() {
  const model = state.adiModel;
  if (!model) return;
  const host = $("#adi-section");
  // "All" first and default. Comparing Line Out with Phones meant switching
  // tabs and remembering, on a page that was four-fifths empty space.
  const tabs = [{ address: "all", name: "All" }]
    .concat(model.sections.filter((s) => s.kind !== "eq"));
  host.innerHTML = tabs
    .map((s) => `<button data-address="${s.address}"${String(s.address) === String(state.adiSection) ? ' class="is-active"' : ""}>${esc(s.name)}</button>`)
    .join("");
  for (const button of $$("#adi-section button")) {
    button.addEventListener("click", () => {
      const value = button.dataset.address;
      state.adiSection = value === "all" ? "all" : Number(value);
      buildADISections();
      buildADIGroups();
    });
  }
}

/* What the unit is doing, as RME's ADI-2 Remote lays it out. Only what the
 * unit sends is here: it does not say what an "Auto" source resolved to, or
 * anything about its USB connection. */
function adiStateHTML() {
  const model = state.adiModel;
  const a = state.status?.adi;
  const st = a?.device_status;
  if (!model || !st?.seen) return "";
  const io = st.io;
  const dac = a.id === 0x71;
  const table = (title, columns, rows) => `<div><h3>${title}</h3>${madiReportHTML({ table: { columns, rows } })}</div>`;
  const text = (name, address) => {
    const got = adiNamed(name, address);
    return got ? `${got.value}${got.unit ? ` ${got.unit}` : ""}` : "--";
  };
  const isOn = (name, address) => {
    const v = adiNamed(name, address)?.value;
    return v !== undefined && v !== 0 && v !== "OFF";
  };

  const input = (name, i) => (i?.lock
    ? [name, { src: "lock", synced: "sync", unsteady: "drops out" }[i.sync_state] || "no sync", i.rate || "--", adiInputKind(i),
      i.bits_24 ? "24" : "up to 20", i.sync_state === "src" ? "on" : "--"]
    : [name, "no lock", "--", "--", "--", "--"]);
  const inputs = [input(`SPDIF ${String(io.spdif_source).toLowerCase()}`, io.spdif)];
  if (!dac) inputs.push(input("AES", io.aes));

  const plug = { 6: io.phones_1_plug, 9: dac ? undefined : io.phones_2_plug };
  const outputs = model.sections.filter((s) => s.kind === "channel" && s.address !== 0).map((s) => {
    const at = s.address;
    const says = [];
    // The one value of "active output" whose meaning is known.
    if (st.active_output === 1 && a.id === 0x72 && (at === 3 || at === 6)) says.push(at === 3 ? "on" : "off");
    if (isOn("Mute", at)) says.push("muted");
    if (isOn("Dim", at)) says.push("dimmed");
    if (plug[at] !== undefined) says.push(plug[at] ? "plugged in" : "not plugged in");
    // On the Pro, Phones 1/2 play what the line output plays.
    const source = text("Source", at);
    const volume = adiNamed("Volume", at)?.value;
    const dsp = [["EQ", "EQ Enable", at + 1], ["B/T", "Bass/Treble Enable", at + 1], ["Loudness", "Loudness Enable", at],
      ["Crossfeed", "Crossfeed", at], ["Mono", "Mono", at]].filter(([, name, where]) => isOn(name, where)).map(([label]) => label);
    return [s.name, says.join(", ") || "--", source === "--" && at === 6 ? text("Source", 3) : source,
      text("Ref Level", at), Number.isFinite(volume) ? `${volume.toFixed(1)} dB` : "--", dsp.join(" + ") || "none"];
  });

  const faults = (io.faults || []).map((f) => `<p class="adi-fault">${esc(f)}</p>`).join("");
  return faults + table("Device", ["Basic mode", "Clock", "Sample rate"],
    [[text("Basic Mode", 12), io.clock, io.rate || "--"]]) +
    table("Digital inputs", ["Input", "Sync", "Rate", "Format", "Bits", "SRC"], inputs) +
    table("Outputs", ["Output", "State", "Source", "Reference", "Volume", "DSP"], outputs) +
    (io.spdif?.sync_state === "unsteady" || io.aes?.sync_state === "unsteady"
      ? `<p class="hint adi-state-note">Sync drops out. That usually means the source and the ADI-2 are not on the same clock. Let one of them follow the other, or turn on SRC for this input.</p>` : "");
}

function paintADIState() {
  const host = $("#adi-state");
  const html = adiStateHTML();
  if (!host || host.adiHTML === html) return;
  host.adiHTML = html;
  host.innerHTML = html;
  host.hidden = !html;
}

function buildADIGroups() {
  const model = state.adiModel;
  const host = $("#adi-groups");
  host.innerHTML = "";
  adiCurves.length = 0;
  if (!model) return;

  const showAll = String(state.adiSection) === "all";
  const sections = showAll
    ? model.sections.filter((s) => s.kind !== "eq")
    : model.sections.filter((s) => s.address === state.adiSection);

  host.dataset.layout = showAll ? "all" : "one";

  let shown = 0;
  for (const section of sections) {
    const params = model.params[String(section.address)] || [];
    shown += params.length;
    host.append(buildADISectionPanel(section, params, showAll));
  }

  $("#adi-hint").textContent = showAll
    ? `${sections.length} sections · ${shown} parameters`
    : (() => {
        const s = sections[0];
        return s
          ? `address ${s.address} · ${shown} parameters${s.eq_left ? ` · eq ${s.eq_left}/${s.eq_right}` : ""}`
          : "";
      })();

  updateADIValues();
  paintADICurves();
}

/* One device section as a panel: its EQ curve, then its controls by group.
 *
 * The curve comes first because it is the only part you read rather than
 * operate, and because a section with a flat EQ and one with a 12 dB dip
 * should not look identical until you go hunting on another page. */
function buildADISectionPanel(section, params, compact) {
  const panel = document.createElement("section");
  panel.className = "adi-panel";
  panel.dataset.address = String(section.address);

  const head = document.createElement("header");
  head.className = "adi-panel-head";
  const title = document.createElement("h2");
  title.textContent = section.name;
  head.append(title);
  if (section.eq_left) {
    const jump = document.createElement("button");
    jump.type = "button";
    jump.className = "chip";
    jump.textContent = "EQ";
    jump.title = `Open the EQ page on ${section.name}`;
    jump.addEventListener("click", () => {
      state.eqChannel = section.address;
      switchView("eq");
      buildEQControls();
      state.dirty.eq = true;
    });
    head.append(jump);
  }
  panel.append(head);

  if (section.eq_left) {
    const wrap = document.createElement("div");
    wrap.className = "adi-curve";
    const canvas = document.createElement("canvas");
    wrap.append(canvas);
    panel.append(wrap);
    // Painted after layout: a canvas sized from a parent that has not been
    // laid out yet comes out at nothing, which looks like a broken EQ.
    adiCurves.push({ canvas, address: section.eq_left, compact: true });
  }

  const groups = new Map();
  for (const meta of params) {
    if (!groups.has(meta.group)) groups.set(meta.group, []);
    groups.get(meta.group).push(meta);
  }
  for (const [name, metas] of groups) {
    const group = document.createElement("div");
    group.className = "adi-group";
    const heading = document.createElement("h3");
    heading.textContent = name;
    group.append(heading);
    for (const meta of metas) {
      const control = buildControl(meta);
      adiControls.set(`${meta.address}.${meta.index}`, control);
      group.append(control.row);
    }
    panel.append(group);
  }
  if (compact) panel.dataset.compact = "1";
  return panel;
}

// Canvases to repaint when the ADI view is visible or the theme changes.
const adiCurves = [];

function paintADICurves() {
  for (const { canvas, address, compact } of adiCurves) {
    drawEQCurve(canvas, eqBands(address), {
      height: compact ? 88 : 180, compact, enabled: adiEQEnabled(address),
    });
  }
}

/* Show a value on its registered control straight away.
 *
 * updateADIValues() refreshes every control from the device shadow, but it
 * deliberately skips anything with a write in flight so feedback cannot
 * clobber what you are dragging - and a drag is exactly that state. So
 * dragging an EQ handle moved the curve, queued the write, and left the
 * band's own gain and freq boxes reading their old values until the write
 * landed and the next status frame arrived. The graph and the table
 * disagreed for as long as you kept dragging, which reads as the table being
 * dead rather than merely behind.
 *
 * The curve is already updated optimistically from the drag. This does the
 * same for the numbers beside it, so both halves of the page tell the same
 * story at the same time. */
function showADIValue(meta, value) {
  const control = adiControls.get(`${meta.address}.${meta.index}`);
  if (!control) return;
  control.readout.textContent = formatValue(meta, value);
  // Never fight the control the user is actually holding.
  if (document.activeElement !== control.input) control.input.value = String(value);
}

function updateADIValues() {
  // Builders for the ADI, EQ and overview panels all register here, and each
  // rebuilds independently. Drop anything whose row has left the document so
  // the registry cannot grow without bound or write into detached nodes.
  for (const [id, control] of adiControls) {
    if (!control.row.isConnected) adiControls.delete(id);
  }
  for (const [, control] of adiControls) {
    if (state.pending.has(`${control.meta.address}.${control.meta.index}`)) continue;
    const value = displayValue(control.meta);
    control.row.dataset.unknown = value === undefined ? "1" : "0";
    if (value === undefined) {
      control.readout.textContent = "--";
      if (control.kind === "enum") control.input.value = "";
      continue;
    }
    control.readout.textContent = formatValue(control.meta, value);
    // A button keeps the focus after a click, and has nothing half-typed to lose.
    if (document.activeElement === control.input && control.kind !== "toggle") continue;
    if (control.kind === "toggle") {
      control.input.classList.toggle("is-on", value !== 0);
      control.input.setAttribute("aria-pressed", String(value !== 0));
    }
    else control.input.value = String(value);
  }
  markMeterColour();
  renderDeviceQuick();
}

/* ------------------------------------------------------------- EQ curve */

/* Biquad magnitude response, RBJ cookbook. The ADI-2 runs its EQ at the
 * device sample rate; 48 kHz is close enough for a display curve and keeps
 * the shape honest where it matters. */
function biquad(type, freq, gainDB, q) {
  const A = Math.pow(10, gainDB / 40);
  const w0 = (2 * Math.PI * freq) / SAMPLE_RATE;
  const cosw = Math.cos(w0);
  const sinw = Math.sin(w0);
  const alpha = sinw / (2 * Math.max(q, 0.05));
  let b0, b1, b2, a0, a1, a2;

  switch (type) {
    case "lowshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * cosw + s);
      b1 = 2 * A * ((A - 1) - (A + 1) * cosw);
      b2 = A * ((A + 1) - (A - 1) * cosw - s);
      a0 = (A + 1) + (A - 1) * cosw + s;
      a1 = -2 * ((A - 1) + (A + 1) * cosw);
      a2 = (A + 1) + (A - 1) * cosw - s;
      break;
    }
    case "highshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cosw + s);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosw);
      b2 = A * ((A + 1) + (A - 1) * cosw - s);
      a0 = (A + 1) - (A - 1) * cosw + s;
      a1 = 2 * ((A - 1) - (A + 1) * cosw);
      a2 = (A + 1) - (A - 1) * cosw - s;
      break;
    }
    case "highpass":
      b0 = (1 + cosw) / 2; b1 = -(1 + cosw); b2 = (1 + cosw) / 2;
      a0 = 1 + alpha; a1 = -2 * cosw; a2 = 1 - alpha;
      break;
    case "lowpass":
      b0 = (1 - cosw) / 2; b1 = 1 - cosw; b2 = (1 - cosw) / 2;
      a0 = 1 + alpha; a1 = -2 * cosw; a2 = 1 - alpha;
      break;
    default: // peaking
      b0 = 1 + alpha * A; b1 = -2 * cosw; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cosw; a2 = 1 - alpha / A;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function magnitudeDB(c, freq) {
  const w = (2 * Math.PI * freq) / SAMPLE_RATE;
  const cos1 = Math.cos(w), sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w), sin2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * cos1 + c.b2 * cos2;
  const ni = -(c.b1 * sin1 + c.b2 * sin2);
  const dr = 1 + c.a1 * cos1 + c.a2 * cos2;
  const di = -(c.a1 * sin1 + c.a2 * sin2);
  const num = Math.sqrt(nr * nr + ni * ni);
  const den = Math.sqrt(dr * dr + di * di) || 1e-12;
  return 20 * Math.log10(num / den);
}

/* TotalMix's low cut: one first-order stage for each 6 dB of slope, together
 * 3 dB down at the frequency. The manual gives the 3 dB, and the stages were
 * fitted to TotalMix's own curve at 12 dB/oct (a Butterworth does not fit). */
function lowCutDB(freq, order, hz) {
  const stage = freq * Math.sqrt(2 ** (1 / order) - 1);
  return -order * 10 * Math.log10(1 + (stage / hz) ** 2);
}

function lowCutOf(prefix) {
  if (!ctlOn(`${prefix}/lowcut/enable`)) return null;
  const freq = Number(ctlValue(`${prefix}/lowcut/freq`));
  if (!(freq > 0)) return null;
  return { freq, order: clamp(Number(ctlValue(`${prefix}/lowcut/slope`) ?? 0), 0, 3) + 1 };
}

const BAND_TYPES = ["peaking", "lowshelf", "highpass", "lowpass"];
const BAND5_TYPES = ["peaking", "highshelf", "lowpass"];

/* eqBands assembles the five bands plus the bass and treble shelves for one
 * EQ address, in display units, from the model and the live status. */
function adiEQEnabled(address) {
  const meta = (state.adiModel?.params[String(address)] || [])
    .find((p) => p.name === "EQ Enable");
  return meta ? displayValue(meta) !== 0 : true;
}

function eqBands(address) {
  const model = state.adiModel;
  if (!model) return [];
  const params = model.params[String(address)] || [];
  const byBand = new Map();
  for (const meta of params) {
    if (!meta.band) continue;
    if (!byBand.has(meta.band)) byBand.set(meta.band, {});
    byBand.get(meta.band)[meta.role] = meta;
  }

  const bands = [];
  for (const [band, roles] of [...byBand].sort((a, b) => a[0] - b[0])) {
    const gain = roles.gain ? displayValue(roles.gain) : 0;
    const freq = roles.freq ? displayValue(roles.freq) : undefined;
    const q = roles.q ? displayValue(roles.q) : 1;
    if (freq === undefined) continue;

    let type = "peaking";
    if (band === 6) type = "lowshelf";
    else if (band === 7) type = "highshelf";
    else if (roles.type) {
      const index = Math.round(displayValue(roles.type) ?? 0);
      const table = band === 5 ? BAND5_TYPES : BAND_TYPES;
      type = table[index] ?? "peaking";
    }
    bands.push({
      band,
      label: band === 6 ? "Bass" : band === 7 ? "Treble" : `B${band}`,
      type,
      gain: gain ?? 0,
      freq,
      q: q ?? 1,
      roles,
    });
  }
  return bands;
}

const EQ_MIN_HZ = 20;
const EQ_MAX_HZ = 20000;
const EQ_RANGE_DB = 16;

const hzToX = (hz, w) =>
  ((Math.log10(clamp(hz, EQ_MIN_HZ, EQ_MAX_HZ)) - Math.log10(EQ_MIN_HZ)) /
    (Math.log10(EQ_MAX_HZ) - Math.log10(EQ_MIN_HZ))) * w;

const xToHz = (x, w) =>
  Math.pow(10, Math.log10(EQ_MIN_HZ) + (clamp(x, 0, w) / w) * (Math.log10(EQ_MAX_HZ) - Math.log10(EQ_MIN_HZ)));

const dbToY = (db, h, range = EQ_RANGE_DB) => h / 2 - (clamp(db, -range, range) / range) * (h / 2 - 10);
const yToDB = (y, h) => clamp(((h / 2 - y) / (h / 2 - 10)) * EQ_RANGE_DB, -12, 12);

function eqAddress() {
  const section = state.adiModel?.sections.find((s) => s.address === state.eqChannel);
  if (!section) return null;
  return state.eqSide === "right" ? section.eq_right : section.eq_left;
}

function paintEQ() {
  drawEQCurve($("#eq-curve"), eqBands(eqAddress()), {
    height: clamp(window.innerHeight - 548, 240, 560), enabled: adiEQEnabled(eqAddress()),
  });
}

/* Draw an EQ response onto any canvas.
 *
 * Factored out of paintEQ so a section can carry its own curve. The ADI-2's
 * EQ used to live on a page of its own, which meant the only way to see what
 * the Line Out EQ was doing was to leave the page showing the Line Out. The
 * curve is the one part of an EQ you read at a glance, so it belongs beside
 * the controls it describes.
 *
 * compact drops the grid labels and the per-band traces: at 90px there is no
 * room for them, and the shape is the whole point at that size. */
/* The curve is the same picture whatever produced the bands - the ADI-2's
 * parameter model or a TotalMix channel's per-band freq addresses - so it
 * takes the band list rather than looking one up. opts.enabled dims it when
 * the EQ is bypassed; opts.maxGain widens the dB axis for a room EQ. */
function drawEQCurve(canvas, bands, opts = {}) {
  if (!canvas) return;
  // TotalMix's bands reach 20 dB, the ADI-2's 12.
  const range = opts.range ? opts.range + 2 : EQ_RANGE_DB;
  const lines = opts.range ? { top: opts.range, step: 5, label: 10 } : { top: 12, step: 3, label: 3 };
  const compact = Boolean(opts.compact);
  const cssW = Math.max(80, (opts.width ?? canvas.parentElement.clientWidth) - (compact ? 2 : 16));
  const cssH = opts.height ?? 320;
  // This was a third hand-rolled copy of the hi-DPI dance, and like the
  // bridge's copy it set style.width without style.height - the one thing
  // hidpi() exists to stop, because CSS then stretches the bitmap and the
  // curve is drawn at one height and displayed at another.
  const ctx = hidpi(canvas, cssW, cssH);
  const t = theme();
  const colour = (n) => t[n] || "#888";
  ctx.clearRect(0, 0, cssW, cssH);

  // Grid: decade lines on a log axis, dB lines every 3 dB.
  ctx.font = `9px ${CANVAS_FONT}`;
  ctx.strokeStyle = colour("--line");
  ctx.fillStyle = colour("--text-faint");
  ctx.lineWidth = 1;
  for (const hz of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    const x = hzToX(hz, cssW);
    ctx.globalAlpha = hz === 100 || hz === 1000 || hz === 10000 ? 0.75 : 0.35;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, cssH - 12); ctx.stroke();
    ctx.globalAlpha = 1;
    if (!compact) {
      // A centred label at the first or last decade hangs half off the
      // canvas and is clipped, so 20 reads "0" and 20k reads "2". Anchor
      // the edges inward instead of centring them.
      const label = formatHz(hz);
      const half = ctx.measureText(label).width / 2;
      ctx.textAlign = "center";
      ctx.fillText(label, Math.min(Math.max(x, half + 1), cssW - half - 1), cssH - 2);
    }
  }
  for (let db = -lines.top; db <= lines.top; db += lines.step) {
    const y = dbToY(db, cssH, range);
    ctx.globalAlpha = db === 0 ? 0.8 : 0.3;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cssW, y); ctx.stroke();
    ctx.globalAlpha = 1;
    if (db !== 0 && !compact && db % lines.label === 0) {
      ctx.textAlign = "left";
      ctx.fillText(db > 0 ? `+${db}` : String(db), 3, y - 2);
    }
  }

  bands = bands || [];
  const enabled = opts.enabled !== false;

  if (!bands.length) {
    ctx.fillStyle = colour("--text-faint");
    ctx.textAlign = "center";
    ctx.fillText("no EQ data yet", cssW / 2, cssH / 2);
    return;
  }

  // Per-band contributions, faint.
  const points = 420;
  const sum = new Float64Array(points);
  bands.forEach((band, i) => {
    const coeffs = biquad(band.type, band.freq, band.gain, band.q);
    ctx.beginPath();
    for (let p = 0; p < points; p += 1) {
      const hz = xToHz((p / (points - 1)) * cssW, cssW);
      const db = magnitudeDB(coeffs, hz);
      sum[p] += db;
      const x = (p / (points - 1)) * cssW;
      const y = dbToY(db, cssH, range);
      p === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    if (compact) return;
    ctx.strokeStyle = bandColour(i, colour);
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  });

  // Summed response.
  ctx.beginPath();
  for (let p = 0; p < points; p += 1) {
    const x = (p / (points - 1)) * cssW;
    const y = dbToY(sum[p], cssH, range);
    p === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  const cut = opts.lowCut;
  const live = enabled && !cut;
  ctx.strokeStyle = live ? colour("--neon") : colour("--text-faint");
  ctx.lineWidth = live ? 2 : 1;
  ctx.shadowBlur = live ? 8 : 0;
  ctx.shadowColor = colour("--neon");
  ctx.stroke();

  /* The low cut has its own switch, so it is in the result with the EQ off
     too. It runs off the bottom instead of flattening at the last line. */
  if (cut) {
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, cssW, cssH - 12); ctx.clip();
    ctx.beginPath();
    for (let p = 0; p < points; p += 1) {
      const x = (p / (points - 1)) * cssW;
      const db = (enabled ? sum[p] : 0) + lowCutDB(cut.freq, cut.order, xToHz(x, cssW));
      const y = cssH / 2 - (db / range) * (cssH / 2 - 10);
      p === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = colour("--neon");
    ctx.lineWidth = 2;
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.restore();
  }
  ctx.shadowBlur = 0;

  // Draggable handles. A compact curve is a readout, not a control.
  const labelled = [];
  if (!compact) bands.forEach((band, i) => {
    const x = hzToX(band.freq, cssW);
    const y = dbToY(band.gain, cssH, range);
    ctx.fillStyle = bandColour(i, colour);
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = colour("--text");
    ctx.textAlign = "center";
    // Two bands close in frequency would print over each other, so the
    // second one goes under its handle.
    const half = ctx.measureText(band.label).width / 2 + 2;
    const hits = (ly) => labelled.some((l) => Math.abs(l.x - x) < l.half + half && Math.abs(l.y - ly) < 11);
    const ly = hits(y - 9) && !hits(y + 17) ? y + 17 : y - 9;
    labelled.push({ x, y: ly, half });
    ctx.fillText(band.label, x, ly);
  });

  canvas._bands = bands;
  canvas._size = { w: cssW, h: cssH };
}

const BAND_PALETTE = ["--neon", "--ok", "--warn", "--neon-2", "--bad", "--neon", "--neon-2"];

function bandColour(i, colour) {
  return colour(BAND_PALETTE[i % BAND_PALETTE.length]);
}

/* A band's tag, in the colour its dot has on the curve. */
function bandTag(i, text) {
  return `<span class="eq-band" style="--band:${bandColour(i, (name) => `var(${name})`)}">${text}</span>`;
}

function buildEQControls() {
  const address = eqAddress();
  const host = $("#eq-bands");
  const enableHost = $("#eq-enable");
  host.innerHTML = "";
  enableHost.innerHTML = "";
  if (address === null || !state.adiModel) return;

  const params = state.adiModel.params[String(address)] || [];
  for (const meta of params) {
    if (meta.name === "EQ Enable" || meta.name === "Bass/Treble Enable") {
      const control = buildControl(meta);
      adiControls.set(`${meta.address}.${meta.index}`, control);
      enableHost.append(control.row);
    }
  }

  const byBand = new Map();
  for (const meta of params) {
    if (!meta.band) continue;
    if (!byBand.has(meta.band)) byBand.set(meta.band, []);
    byBand.get(meta.band).push(meta);
  }

  const css = getComputedStyle(document.documentElement);
  const colour = (n) => css.getPropertyValue(n).trim();
  let index = 0;
  for (const [band, metas] of [...byBand].sort((a, b) => a[0] - b[0])) {
    const card = document.createElement("div");
    card.className = "band-card";
    card.style.setProperty("--band", bandColour(index, colour));
    const title = document.createElement("h3");
    title.textContent = band === 6 ? "Bass" : band === 7 ? "Treble" : `Band ${band}`;
    card.append(title);
    // The type goes last: only the outer bands have one, and first it pushed
    // their sliders out of line with the rest.
    for (const meta of [...metas].sort((x, y) => (x.role === "type") - (y.role === "type"))) {
      const control = buildControl(meta, { label: meta.role });
      adiControls.set(`${meta.address}.${meta.index}`, control);
      card.append(control.row);
    }
    host.append(card);
    index += 1;
  }

  const section = state.adiModel.sections.find((s) => s.address === address);
  $("#eq-hint").textContent = section ? `${section.name}` : "";
  updateADIValues();
  state.dirty.eq = true;
}

function buildEQSelectors() {
  const model = state.adiModel;
  if (!model) return;
  const channels = model.sections.filter((s) => s.kind === "channel" && s.eq_left);
  $("#eq-channel").innerHTML = channels
    .map((s) => `<button data-address="${s.address}"${s.address === state.eqChannel ? ' class="is-active"' : ""}>${esc(s.name)}</button>`)
    .join("");
  for (const button of $$("#eq-channel button")) {
    button.addEventListener("click", () => {
      state.eqChannel = Number(button.dataset.address);
      buildEQSelectors();
      buildEQControls();
    });
  }
  for (const button of $$("#eq-side button")) {
    button.classList.toggle("is-active", button.dataset.side === state.eqSide);
    button.onclick = () => {
      state.eqSide = button.dataset.side;
      buildEQSelectors();
      buildEQControls();
    };
  }
}

/* Dragging a handle sets that band's frequency and gain at once, the way a
 * real EQ behaves. */
function wireEQDrag() {
  const canvas = $("#eq-curve");
  let active = null;

  const pick = (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const bands = canvas._bands || [];
    const size = canvas._size;
    if (!size) return null;
    let best = null;
    let bestDistance = 18;
    bands.forEach((band) => {
      const bx = hzToX(band.freq, size.w);
      const by = dbToY(band.gain, size.h);
      const distance = Math.hypot(bx - x, by - y);
      if (distance < bestDistance) { best = band; bestDistance = distance; }
    });
    return best ? { band: best, size } : null;
  };

  canvas.addEventListener("pointerdown", (event) => {
    active = pick(event);
    if (active) canvas.setPointerCapture(event.pointerId);
  });

  canvas.addEventListener("pointermove", (event) => {
    canvas.style.cursor = pick(event) ? "grab" : "default";
    if (!active) return;
    const rect = canvas.getBoundingClientRect();
    const hz = Math.round(xToHz(event.clientX - rect.left, active.size.w));
    const db = Math.round(yToDB(event.clientY - rect.top, active.size.h) * 2) / 2;
    const { roles } = active.band;
    // Only move what there is a parameter for, and only as far as that
    // parameter goes. Setting band.freq/gain unconditionally moved the handle
    // for a band that has no such control, and moved it past limits the
    // device would clamp - either way the curve showed something that was
    // never going to be true.
    if (roles.freq) {
      const value = clamp(hz, roles.freq.min, roles.freq.max);
      active.band.freq = value;
      showADIValue(roles.freq, value);
      queueWrite(`${roles.freq.address}.${roles.freq.index}`, "/api/adi/value",
        { address: roles.freq.address, index: roles.freq.index, value }, "Freq", 60);
    }
    if (roles.gain) {
      const value = clamp(db, roles.gain.min, roles.gain.max);
      active.band.gain = value;
      showADIValue(roles.gain, value);
      queueWrite(`${roles.gain.address}.${roles.gain.index}`, "/api/adi/value",
        { address: roles.gain.address, index: roles.gain.index, value }, "Gain", 60);
    }
    state.dirty.eq = true;
  });

  const release = (event) => {
    if (active) canvas.releasePointerCapture?.(event.pointerId);
    active = null;
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
}

/* -------------------------------------------------------- mixer strips */

const stripNodes = new Map();

function visibleChannels(bus) {
  const needle = state.search.trim().toLowerCase();
  const feeds = feedsOnly() ? sendLookup(state.submix) : null;
  return state.channels.filter((ch) => {
    if (bus !== "all" && ch.type !== bus) return false;
    if (feeds && ch.type !== "output" && ch.key !== editorChannel && !sendIsOpen(feeds.get(ch.key))) return false;
    if (needle && !`${ch.name} ${ch.key}`.toLowerCase().includes(needle)) return false;
    if (state.hideSilent && !isAudible(ch)) return false;
    return true;
  });
}

/* Hide silent keeps a strip while its meter shows something and for ten
 * seconds after, so the rows do not jump at every gap in the music. The
 * chosen submix and the channel being edited stay whatever they do. */
const SILENT_AFTER_MS = 10000;
const heardAt = new Map();
let audibleSig = "";

function isAudible(ch) {
  if (ch.key === editorChannel) return true;
  if (ch.type === "output" && ch.index === state.submix) return true;
  return performance.now() - (heardAt.get(ch.key) ?? -Infinity) < SILENT_AFTER_MS;
}

function noteAudible() {
  const now = performance.now();
  const sounds = (key) => meterValues(key).some((db) => db > -60);
  for (const ch of state.channels) {
    if (sounds(ch.key) || (meterOpts.mixerSilentLoops && ch.type === "input"
        && Number(ctlValue(`/output/${ch.index}/loopback`) ?? 0) > 0.5 && sounds(`out/${ch.index}`))) {
      heardAt.set(ch.key, now);
    }
  }
}

/* Only the strips that feed the chosen output, when that is asked for. */
function feedsOnly() {
  return meterOpts.mixerFeeds === "only" && state.submix !== null && state.submix !== undefined;
}

/* The strips are rebuilt when the set changes, but never under a drag. */
function refreshSilent() {
  if (!state.hideSilent && !feedsOnly()) return;
  if (state.hideSilent) noteAudible();
  if (draggingControl) return;
  const sig = visibleChannels("all").map((c) => c.key).join(",");
  if (sig === audibleSig) return;
  audibleSig = sig;
  buildStrips();
  applySubmixHighlight();
}

/* The mixer is TotalMix's three rows: hardware in on top, software playback
 * under it, hardware out along the bottom. The bus filter hides rows rather
 * than filtering one flat list, because the rows are the layout. */
const MIX_ROWS = [
  { bus: "input", host: "#strips-input", count: "#mix-count-input" },
  { bus: "playback", host: "#strips-playback", count: "#mix-count-playback" },
  { bus: "output", host: "#strips-output", count: "#mix-count-output" },
];

/* ---- the FX rack and the control rail -----------------------------
 *
 * Everything below is built from addresses the desk actually publishes,
 * and a block whose addresses are absent is not rendered - the same rule
 * the channel strip's processing blocks follow. A UFX+ publishes all of
 * it; a smaller interface will show less, and nothing will claim a
 * control the device does not have.
 */

/* The reverb and echo rack. 21 addresses that had no UI at all. */
const FX_RACK = [
  {
    id: "reverb", title: "Reverb", enable: "/reverb/enable",
    select: { addr: "/reverb/type", names: REVERB_TYPES, cap: "type" },
    knobs: [
      { addr: "/reverb/predelay", min: 0, max: 999, step: 1, cap: "pre delay", unit: "ms" },
      { addr: "/reverb/roomscale", min: 0.5, max: 3, step: 0.01, cap: "room scale" },
      { addr: "/reverb/lowcut", min: 20, max: 500, step: 1, cap: "low cut", unit: "Hz" },
      { addr: "/reverb/highcut", min: 5000, max: 20000, step: 100, cap: "high cut", unit: "Hz" },
      { addr: "/reverb/highdamp", min: 5000, max: 20000, step: 100, cap: "damping", unit: "Hz" },
      { addr: "/reverb/attack", min: 5, max: 400, step: 1, cap: "attack", unit: "ms" },
      { addr: "/reverb/hold", min: 5, max: 400, step: 1, cap: "hold", unit: "ms" },
      { addr: "/reverb/release", min: 5, max: 400, step: 1, cap: "release", unit: "ms" },
      { addr: "/reverb/time", min: 0.1, max: 4.9, step: 0.1, cap: "time", unit: "s" },
      { addr: "/reverb/smooth", min: 0, max: 100, step: 1, cap: "smooth" },
      { addr: "/reverb/width", min: 0, max: 1, step: 0.01, cap: "width" },
      { addr: "/reverb/volume", min: -65, max: 6, step: 0.1, zero: 0, cap: "volume",
        unit: "dB", hue: "--neon-2" },
    ],
  },
  {
    id: "echo", title: "Echo", enable: "/echo/enable",
    select: { addr: "/echo/type", names: ECHO_TYPES, cap: "type" },
    knobs: [
      { addr: "/echo/delay", min: 0, max: 2, step: 0.01, cap: "delay", unit: "s" },
      { addr: "/echo/feedback", min: 0, max: 100, step: 1, cap: "feedback" },
      /* High cut is an enumeration, not a frequency: 0 Off, 1 16k, 2 12k,
       * 3 8k, 4 4k, 5 2k per the remote-protocol spec. Drawn as a knob it
       * would print "3" and mean 8 kHz, so it is a select. */
      { addr: "/echo/width", min: 0, max: 1, step: 0.01, cap: "width" },
      { addr: "/echo/volume", min: -65, max: 6, step: 0.1, zero: 0, cap: "volume",
        unit: "dB", hue: "--neon-2" },
    ],
    selects: [{ addr: "/echo/highcut", cap: "high cut", names: ECHO_HIGHCUT }],
  },
];

/* The FX rack lives in the rail, not in a pane of its own.
 *
 * Two asides side by side put the desk's controls in two columns with
 * a tall empty gutter under both, and nothing said which column held
 * what. TotalMix has one right-hand pane and a hide/show for the FX
 * section inside it, which is the same answer: one column, and the
 * part you are not using folds away. */
function fxRackMarkup() {
  const cards = FX_RACK.filter((fx) => ctlHas(fx.enable)).map((fx) => {
    const knobs = fx.knobs.filter((k) => ctlHas(k.addr))
      .map((k) => knobMarkup({ ...k, size: "sm" }, ctlValue(k.addr))).join("");
    const selects = [fx.select, ...(fx.selects || [])]
      .filter((sel) => sel && ctlHas(sel.addr))
      .map((sel) => `<label class="fx-sel"><span>${esc(sel.cap)}</span>`
        + ctlSelect(sel.addr, "", sel.names) + `</label>`).join("");
    return `<section class="fx-card" data-on="${ctlOn(fx.enable) ? 1 : 0}">
      <header><button class="fx-power" data-ctl="${esc(fx.enable)}" data-ctl-kind="toggle"
        aria-pressed="${ctlOn(fx.enable)}"${state.canWrite ? "" : " disabled"}
        title="${esc(fx.title)} on or off">${ctlOn(fx.enable) ? "ON" : "OFF"}</button>
        <h4>${esc(fx.title)}</h4></header>
      ${selects}<div class="fx-knobs">${knobs}</div></section>`;
  }).join("");
  return cards ? railBlock("FX", cards, "fx") : "";
}

/* Kept as a name because buildStrips and the controls frame both ask
 * for it; the rail is what actually renders now. */

/* The control rail: device, global switches, snapshots, groups and the
 * control room. All of it is addresses we already mirror and none of it
 * had a home. */
function renderMixRail() {
  const host = $("#mix-rail");
  if (!host) return;
  /* The generated blocks have their own container. The rail also holds
     the mixer's toolbar, which is written in index.html and must not be
     destroyed by an innerHTML write here - and the rail itself is never
     hidden now, because the toolbar is always wanted even on a desk that
     publishes no FX, snapshots or groups. */
  const slot = $("#mix-rail-blocks") || host;
  // What is reached for while mixing comes first; FX is the longest and last.
  const blocks = [railGlobals(), railGroups(), railControlRoom(), railSnapshots(), railScenes(),
    fxRackMarkup()].filter(Boolean).join("");
  slot.innerHTML = blocks;
  slot.hidden = !blocks;
  // The strips too: a group pressed here lights the M of its members.
  wireControlHost(host, () => { renderMixRail(); updateStripValues(); });
  if (host.dataset.gWired !== "1") {
    host.dataset.gWired = "1";
    /* On input, not change: a colour picker streams while you drag
       through it, and watching the strips follow is the whole point. */
    host.addEventListener("input", (event) => {
      const el = event.target.closest("[data-gcolour]");
      if (!el) return;
      const i = Number(el.dataset.gcolour) - 1;
      const next = [...(meterOpts.groupColours || ["", "", "", ""])];
      next[i] = el.value;
      meterOpts.groupColours = next;
      applyGroupColours();
      saveMeterOpts();
    });
    host.addEventListener("click", (event) => {
      const scene = event.target.closest("[data-scene-act]");
      if (scene) { sceneAction(scene.dataset.sceneAct, scene.dataset.scene); return; }
      const fold = event.target.closest("[data-railfold]");
      if (fold) { toggleRailBlock(fold.dataset.railfold); return; }
      if (!event.target.closest("[data-gcolour-reset]")) return;
      meterOpts.groupColours = ["", "", "", ""];
      applyGroupColours();
      saveMeterOpts();
      renderMixRail();
    });
  }
  /* The rail's blocks land after buildStrips has sized the strips, so
     the fit has to run again against the finished page. Without this
     the last measurement is of a layout the rail had not been added to,
     and the page kept a few pixels of scroll that nothing corrected. */
  fitMixerHeight();
}

/* Push the chosen group colours onto :root, so every mark that uses a
 * group hue - the M and S rings, the fader spine, the rail slots -
 * follows from one place. The CSS keeps the theme token as the
 * fallback, so an unset group needs no variable at all. */
function applyGroupColours() {
  const root = document.documentElement;
  (meterOpts.groupColours || []).forEach((hex, i) => {
    const name = `--group-${i + 1}`;
    if (hex) root.style.setProperty(name, hex);
    else root.style.removeProperty(name);
  });
}

/* The four pickers, under the groups grid. A native colour input is the
 * right control here: it is one click to a full picker, it is keyboard
 * and screen-reader accessible for free, and a hand-rolled swatch grid
 * would be a second colour UI to keep in step with the theme. */
function railGroupColours() {
  const row = [1, 2, 3, 4].map((n) => {
    const hex = (meterOpts.groupColours || [])[n - 1]
      || cssVar(`--group-${n}`, "") || groupFallbackHex(n);
    return `<label class="gcolour" title="Colour for group ${n}">`
      + `<input type="color" data-gcolour="${n}" value="${esc(hex)}">`
      + `<span>${n}</span></label>`;
  }).join("");
  return `<div class="gcolours">${row}`
    + `<button class="rail-slot gcolour-reset" data-gcolour-reset="1"`
    + ` title="Back to the theme's colours">reset</button></div>`;
}

/* What a group's colour is before anyone picks one. Read from the live
 * theme rather than hard-coded, so the light theme's groups are the
 * light theme's colours. */
function groupFallbackHex(n) {
  /* The same token the stylesheet falls back to, so the picker's
     swatch and the mark on the strip cannot disagree. These were the
     meter ramp's own colours and are now the group hues. */
  const v = cssVar(`--group-def-${n}`, "#8888ff");
  return /^#[0-9a-f]{6}$/i.test(v) ? v : "#8888ff";
}

/* Write the rack's, rail's and open channel panel's values into the nodes
 * that are already there. Rebuilding them on a controls frame would be correct and
 * unusable: innerHTML replaces the knob under the pointer, which ends
 * the drag - the same fault the strips were fixed for. A control the
 * user is holding is skipped for the same reason. */
function updateRackAndRail() {
  const panel = $(".chan-panel");
  for (const host of [document.getElementById("mix-rail"), panel]) {
    if (!host || host.hidden) continue;
    host.querySelectorAll("[data-ctl][data-ctl-kind='toggle']").forEach((el) => {
      const on = ctlOn(el.dataset.ctl) ? "1" : "0";
      if (el.dataset.on !== on) el.dataset.on = on;
      /* in step with the class, or a screen reader reads the state the
         page had when it was built rather than the one on screen */
      setPressed(el, on === "1");
      const word = on === "1" ? "ON" : "OFF";
      const power = el.classList.contains("fx-power");
      if ((power || el.classList.contains("ctl-toggle")) && el.textContent !== word) el.textContent = word;
      if (power) el.closest(".fx-card").dataset.on = on;
    });
    host.querySelectorAll('input[data-ctl-kind="number"], input[data-ctl-kind="text"]').forEach((el) => {
      if (document.activeElement === el) return;
      const v = ctlValue(el.dataset.ctl);
      if (v !== null && v !== undefined && el.value !== String(v)) el.value = String(v);
    });
    host.querySelectorAll("[data-snap]").forEach((el) => {
      const mark = snapshotMark(el.dataset.ctl);
      if (el.dataset.snap !== mark) el.dataset.snap = mark;
    });
    host.querySelectorAll("[data-knob]").forEach((knob) => {
      const input = knob.querySelector("input");
      if (!input || document.activeElement === input) return;
      const v = ctlValue(knob.dataset.knob);
      if (v === null || v === undefined) return;
      if (Number(input.value) === Number(v)) return;
      input.value = String(v);
      knobSet(knob, Number(v), { step: Number(input.step) || 0.1, unit: knobUnitOf(knob) });
    });
    host.querySelectorAll("select[data-ctl]").forEach((sel) => {
      if (document.activeElement === sel) return;
      const v = ctlValue(sel.dataset.ctl);
      if (v === null || v === undefined) return;
      if (String(sel.value) !== String(Math.round(Number(v)))) {
        sel.value = String(Math.round(Number(v)));
      }
    });
  }
  paintChannelCurves(panel);
}

/* A rail block folds, and each has its own header colour.
 *
 * TotalMix gives snapshots, groups, mixer layout and the recorder a
 * coloured header apiece and a caret that folds them, which is not
 * decoration: the rail is taller than the window on a small screen,
 * and the block you are not using is the one you want out of the way.
 * The fold state is per block in meterOpts, so a desk where nobody
 * touches the control room keeps it shut across reloads. */
function railBlockCR(body) { return railBlock("Control room", body, "cr"); }

function railBlock(title, body, hue) {
  if (!body) return "";
  const id = title.toLowerCase().replace(/[^a-z]+/g, "-");
  const shut = (meterOpts.railShut || []).includes(id);
  return `<section class="rail-block"${hue ? ` data-hue="${hue}"` : ""}`
    + ` data-shut="${shut ? 1 : 0}">`
    + `<h4><button class="rail-fold" data-railfold="${id}"`
    + ` aria-expanded="${shut ? "false" : "true"}"`
    + ` title="${esc(shut ? `Show ${title}` : `Hide ${title}`)}">`
    + `<i aria-hidden="true">\u25be</i>${esc(title)}</button></h4>`
    + `<div class="rail-body">${body}</div></section>`;
}

function toggleRailBlock(id) {
  const shut = new Set(meterOpts.railShut || []);
  if (shut.has(id)) shut.delete(id); else shut.add(id);
  meterOpts.railShut = [...shut];
  saveMeterOpts();
  renderMixRail();
}

function railGlobals() {
  const rows = [
    ctlHas("/globalmute") && railSwitch("/globalmute", "Mute", "Switch every mute that is set off, and on again"),
    ctlHas("/globalsolo") && railSwitch("/globalsolo", "Solo", "Switch every solo that is set off, and on again"),
    ctlHas("/controlroom/dim") && railSwitch("/controlroom/dim", "Dim", "Dim the main out"),
  ].filter(Boolean).join("");
  /* These three came with TotalMix FX 2.1, so they wait until this one has
     answered a refresh. */
  const desk = tmStatus().full_refresh ? [
    railAction("/undo", "Undo", "Undo the last change in TotalMix"),
    railAction("/redo", "Redo", "Redo in TotalMix"),
    railAction("/sendall", "Refresh", "Read every setting from TotalMix again"),
  ].join("") : "";
  return rows || desk ? `<section class="rail-block">`
    + (rows ? `<div class="rail-switches">${rows}</div>` : "")
    + (desk ? `<div class="rail-switches">${desk}</div>` : "") + `</section>` : "";
}

function railAction(address, label, title, confirmText = "") {
  return `<button class="rail-sw" data-ctl="${esc(address)}" data-ctl-kind="action"`
    + (confirmText ? ` data-confirm="${esc(confirmText)}"` : "")
    + ` title="${esc(title)}"${state.canWrite ? "" : " disabled"}>${esc(label)}</button>`;
}

function railSwitch(address, label, title) {
  return `<button class="rail-sw" data-ctl="${esc(address)}" data-ctl-kind="toggle"`
    + ` data-on="${ctlOn(address) ? 1 : 0}" aria-pressed="${ctlOn(address)}"`
    + ` title="${esc(title)}"${state.canWrite ? "" : " disabled"}>${esc(label)}</button>`;
}

/* Scenes are kept by RMEdiy, not by TotalMix. Its snapshots leave out Room
 * EQ and cannot be stored over OSC. */
let scenes = null;   // null until the first answer

async function loadScenes() {
  try { scenes = (await request("/api/scenes")).scenes || []; } catch { scenes = scenes || []; }
  renderMixRail();
}

function railScenes() {
  if (scenes === null || !ctlHas("/output/0/volume")) return "";
  const lock = state.canWrite ? "" : " disabled";
  const rows = scenes.map((s) => {
    const mix = s.parts.includes("mix");
    const saved = new Date(s.saved).toLocaleString();
    return `<div class="scene-row"${s.id === "undo" ? ` data-undo="1"` : ""}>`
      + `<button class="rail-slot" data-scene-act="recall" data-scene="${esc(s.id)}"${lock}`
      + ` title="${esc(`${mix ? "Outputs and mix" : "Outputs"}, saved ${saved}`)}">`
      + `${esc(s.name)}${mix ? " <i>+mix</i>" : ""}</button>`
      + `<button class="rail-slot scene-del" data-scene-act="delete" data-scene="${esc(s.id)}"${lock}`
      + ` aria-label="${esc(`Delete ${s.name}`)}" title="Delete">\u00d7</button></div>`;
  }).join("");
  return railBlock("Scenes", rows
    + `<div class="rail-grid"><button class="rail-slot" data-scene-act="save"${lock}`
    + ` title="Every output's level, mute, EQ, Room EQ, dynamics and delay">Save outputs</button>`
    + `<button class="rail-slot" data-scene-act="save-mix"${lock}`
    + ` title="The outputs and every send in the mix">Save + mix</button></div>`, "scene");
}

async function sceneAction(act, id) {
  const scene = (scenes || []).find((s) => s.id === id);
  try {
    if (act === "save" || act === "save-mix") {
      const name = prompt("Name this scene");
      if (!name || !name.trim()) return;
      const parts = act === "save-mix" ? ["outputs", "mix"] : ["outputs"];
      const saved = await request("/api/scenes", {
        method: "POST", body: JSON.stringify({ name: name.trim(), parts }),
      });
      notify(`Saved ${saved.name}: ${saved.values} values`);
    } else if (act === "recall" && scene) {
      // Asked fresh, because the desk has moved since the list was drawn.
      const now = (await request("/api/scenes")).scenes.find((s) => s.id === id);
      if (!now) { notify("That scene is gone", "error"); await loadScenes(); return; }
      if (!now.changes) { notify(`The desk already matches ${now.name}`); return; }
      if (!confirm(`Recall ${now.name}? This changes ${now.changes} values on the desk,`
        + ` levels included.\n\nThe current state is kept as a scene, so you can go back.`)) return;
      const done = await request(`/api/scenes/${encodeURIComponent(id)}/recall`, { method: "POST" });
      notify(`Recalled ${now.name}: ${done.applied} values`);
    } else if (act === "delete" && scene) {
      if (!confirm(`Delete the scene ${scene.name}?`)) return;
      await request(`/api/scenes/${encodeURIComponent(id)}`, { method: "DELETE" });
    }
  } catch (err) { notify(`Scene: ${err.message}`, "error"); }
  await loadScenes();
}

function railSnapshots() {
  const slots = snapshotSlots("rail-slot", "Mix ");
  if (!slots) return "";
  const store = tmStatus().full_refresh
    ? railAction("/snapshot/save", "Store", "Store the desk in the active snapshot",
      "Overwrite the active TotalMix snapshot with the desk as it is now?") : "";
  return railBlock("Snapshots", `<div class="rail-grid">${slots}</div>`
    + (store ? `<div class="rail-switches">${store}</div>` : ""), "snap");
}

/* The four mute, solo and fader groups.
 *
 * /mutegroup/N, /sologroup/N and /fadergroup/N are the group's own switch.
 * TotalMix sends it when the button is pressed on the desk and takes it back
 * the same way, so the slot is a plain toggle on that address. Membership is
 * separate, in groupflags, and can only be edited in TotalMix. */
function railGroups() {
  const kinds = [["mutegroup", "mute", "mute"], ["sologroup", "solo", "solo"],
    ["fadergroup", "fader", "fader"]];
  if (!kinds.some(([k]) => ctlHas(`/${k}/1`))) return "";
  const head = `<div class="rail-grow rail-grow--head">`
    + kinds.map(([, , label]) => `<span>${label}</span>`).join("") + `</div>`;
  let body = "";
  for (let n = 1; n <= 4; n += 1) {
    body += `<div class="rail-grow">` + kinds.map(([kind, key, label]) => {
      const addr = `/${kind}/${n}`;
      if (!ctlHas(addr)) return `<span></span>`;
      /* Membership and engagement are two different things, and the
       * panel has to show both: a group can hold six channels and be
       * switched off. TotalMix draws it as an underline for "has
       * members" and a fill for "engaged"; so does this. */
      const members = groupMemberCount(key, n);
      const armed = ctlOn(addr);
      const title = `${label} group ${n} - `
        + (members ? `${members} channel${members === 1 ? "" : "s"}` : "no members")
        + (armed ? ", on" : ", off");
      return `<button class="rail-slot" data-ctl="${esc(addr)}" data-ctl-kind="toggle"`
        + ` data-on="${armed ? 1 : 0}" aria-pressed="${armed}" data-g="${n}"`
        + ` data-members="${members ? 1 : 0}" title="${esc(title)}">`
        + `${label === "fader" ? n : label[0].toUpperCase() + n}`
        + (members ? `<i>${members}</i>` : "") + `</button>`;
    }).join("") + `</div>`;
  }
  return railBlock("Groups", head + body + railGroupColours(), "group");
}

/* The control room: its switches, trims and assignments. */
function railControlRoom() {
  const sw = [
    ["/controlroom/mainmono", "Mono"], ["/controlroom/speakerb", "Spk B"],
    ["/controlroom/linkab", "Link A/B"], ["/controlroom/mutefx", "Mute FX"],
    ["/controlroom/talkback", "Talk"], ["/controlroom/externalin", "Ext in"],
  ].filter(([a]) => ctlHas(a)).map(([a, l]) => railSwitch(a, l, l)).join("")
    + (ctlHas("/controlroom/recallvolume") && tmStatus().full_refresh
      ? railAction("/controlroom/recall", "Recall", "Set the main out to the recall volume") : "");
  const knobs = [
    { addr: "/controlroom/dimreduction", min: -60, max: 0, step: 0.5, zero: 0,
      cap: "dim", unit: "dB" },
    { addr: "/controlroom/recallvolume", min: -60, max: 6, step: 0.5, zero: 0,
      cap: "recall", unit: "dB" },
    { addr: "/controlroom/extingain", min: -60, max: 6, step: 0.5, zero: 0,
      cap: "ext in", unit: "dB" },
  ].filter((k) => ctlHas(k.addr))
    .map((k) => knobMarkup({ ...k, size: "sm" }, ctlValue(k.addr))).join("");
  const rows = ROOM_ASSIGN.map(ctlChannel).join("");
  const body = (sw ? `<div class="rail-switches">${sw}</div>` : "")
    + (knobs ? `<div class="rail-knobs">${knobs}</div>` : "") + rows;
  return railBlockCR(body);
}

function outputNameAt(index) {
  const ch = state.channels.find((c) => c.type === "output" && c.index === index);
  return ch?.name || ctlValue(`/output/${index}/name`) || "";
}

/* "3 of 39" while a filter is on, so hidden strips are not a mystery. */
function stripCount(bus, shown) {
  const all = stripLeaders(state.channels.filter((c) => c.type === bus)).length;
  if (shown === all) return all ? `${all}` : "none";
  return `${shown} of ${all}`;
}

function buildStrips() {
  if (draggingControl) { stripsStale = true; return; }
  stripsStale = false;
  renderMixRail();
  // A rename in progress owns the markup; rebuilding would delete the input
  // the user is typing into, which reads as the field refusing keystrokes.
  if (renamingKey !== null || movingStrip) return;
  const channels = [];
  for (const row of MIX_ROWS) {
    const host = $(row.host);
    const section = host?.parentElement;
    if (!host) continue;
    const shown = state.bus === "all" || state.bus === row.bus;
    if (section) {
      section.hidden = !shown;
      // Folded is not hidden: the header stays so the row can be unfolded,
      // and the strips are not built at all, which is also why folding a row
      // you are not using makes the page cheaper and not just shorter.
      section.dataset.folded = meterOpts.foldedRows.includes(row.bus) ? "1" : "0";
    }
    const folded = meterOpts.foldedRows.includes(row.bus);
    const rows = shown && !folded ? orderStrips(row.bus, stripLeaders(visibleChannels(row.bus))) : [];
    host.innerHTML = rows.map((ch) =>
      stripMarkup(ch) + (ch.key === editorChannel ? chanPanelMarkup(ch) : "")).join("");
    const reset = $(`[data-order-reset="${row.bus}"]`);
    if (reset) reset.hidden = !meterOpts.stripOrder?.[row.bus]?.length;
    const count = $(row.count);
    if (count) {
      count.textContent = folded
        ? `${visibleChannels(row.bus).length} folded`
        : stripCount(row.bus, rows.length);
    }
    channels.push(...rows);
  }
  $("#mixer-empty").hidden = state.status === null || channels.length > 0;

  renderChannelEditor();
  laneGeometry = null;
  stripNodes.clear();
  for (const ch of channels) {
    const root = $(`.strip[data-key="${CSS.escape(ch.key)}"]`);
    if (!root) continue;
    const meter = $(".strip-meter", root);
    stripNodes.set(ch.key, {
      root,
      fader: $(".fader", root),
      readout: $(".strip-readout", root),
      meter,
      peakBox: $(".strip-peaks", root),
      texts: [],
      lanes: stripIsStereo(ch) ? 2 : 1,
      loops: meter?.dataset.loopin ? (stripIsStereo(ch) ? 2 : 1) : 0,
      narrow: stripIsNarrow(ch),
      bus: ch.type,
      levels: [],
      mute: $('button[data-control="mute"]', root),
      solo: $('button[data-control="solo"]', root),
      cue: $('button[data-control="cue"]', root),
      pan: $(".strip-pan input", root),
      panKnob: $(".strip-pan", root),
      panLabel: $(".strip-pan span", root),
      chips: $$(".strip-chips button", root),
      send: $(".strip-send", root),
      width: $(".strip-width", root),
      keys: stripKeys(ch),
    });
  }
  /* Size the strips to the window now that they exist. Doing it before
     this point measures three empty rows - about a hundred pixels of
     headers - decides there is room for the maximum, and never looks
     again, which is how the first version came out pinned at 420px
     with the rows running 841px off the bottom of the screen. */
  fitMixerHeight();
  updateStripValues();
}

/* The dB scale down a strip, with a tick either side of each number.
 *
 * It is on every strip again. One sticky ruler per row was the right call
 * while the strips carried no numbers of their own - thirteen copies of
 * the same six numbers is most of what made the mixer look like noise -
 * but TotalMix prints the scale on every strip for a reason: it is what
 * makes the cap and the bar readable against each other, and a ruler
 * thirty columns back along the scroller is not a reference for either.
 *
 * Unsigned, as TotalMix prints it. The scale descends from 0 and a column
 * of minus signs at 8px is noise rather than information. */
/* The floors on offer are -40, -60 and -90, so the scale has to reach -90
 * or a strip at that setting prints nothing below -60 while its bar runs
 * another 30 dB past it - the numbers stop and the meter does not, which
 * reads as a bar that is pinned low rather than a scale that ran out.
 * stripScaleMarkup drops whatever is past the floor in use. */
/* The ruler beside a fader is the *fader's* scale, not the meter's.
 *
 * It was drawn with meterPercent, which puts 0 dBFS at 100% - the very
 * top of the column. But the fader's top is +6 dB, so 0 printed at the
 * top named a position the fader reaches six decibels before it stops,
 * and a cap sitting at unity landed below a line that said 0. Every
 * number under it was wrong by the same amount.
 *
 * TotalMix prints 0 a little below the top for exactly this reason,
 * with the headroom above it, and the numbers it chooses are
 * 0 6 10 20 40 60 - a fader set, not a meter set, which is why there
 * is no 12 and no 30 in it.
 *
 * The meter beside the ruler is read off the same ruler, so it uses the
 * same curve. It once ran straight from -60 to 0 over the full height, and
 * a channel at -9 stood level with the line that says 0. */
/* Canvases do not inherit the page's font. The same list as --ui. */
const CANVAS_FONT = '"Segoe UI Variable Text", "Segoe UI", Inter, system-ui, sans-serif';

const STRIP_SCALE = [6, 0, -6, -10, -20, -40, -60];

/* TotalMix's fader curve, from the "Fader curve" sheet of RME's Global OSC
 * table: position 0 to 1023, straight above -6 dB and parabolic below. The
 * fader input holds the position, so a cap sits where the desk's does. */
const FADER_TOP = 1023;

function faderPos(db) {
  if (!(db > MIN_DB)) return 0;
  const pos = db >= -6 ? (db + 26.8235294118) / 0.0320855615
    : 826 - Math.sqrt(Math.max(0, -34869 - 11033 * db));
  return clamp(Math.round(pos), 0, FADER_TOP);
}

function faderDb(pos) {
  const db = pos >= 649 ? pos * 0.0320855615 - 26.8235294118
    : pos * pos * (-1 / 11033) + pos * 0.1497326203 - 65;
  return db < -64.9 ? MIN_DB : Math.round(clamp(db, MIN_DB, MAX_DB) * 10) / 10;
}

/* Where a level sits on the strip. The cap is 14px tall and its middle marks
 * the value, so the scale is inset by half a cap at each end. */
const faderPlace = (db) => `calc(7px + (100% - 14px) * ${(faderPos(db) / FADER_TOP).toFixed(4)})`;

/* The same place as a share of a meter lane, whose ends the stylesheet insets
 * by that half cap. */
const rulerPercent = (db) => (faderPos(db) / FADER_TOP) * 100;

function setFader(input, db) {
  input.value = faderPos(db);
  input.setAttribute("aria-valuetext", `${formatDB(db)} dB`);
}

function stripScaleMarkup() {
  return STRIP_SCALE.map((db) => `<span style="bottom:${faderPlace(db)}"${
    db === 0 ? ' data-major="1"' : Math.abs(db) === 6 ? ' data-minor="1"' : ""}>${
    db > 0 ? `+${db}` : Math.abs(db)}</span>`).join("");
}

/* A line beside the fader's slot for each number, and none without one. */
function stripTicksMarkup() {
  return STRIP_SCALE.map((db) => `<i style="bottom:${faderPlace(db)}"${
    db === 0 ? ' data-major="1"' : Math.abs(db) === 6 ? ' data-minor="1"' : ""}></i>`).join("");
}

/* TotalMix's strip colours by index, sampled from its own window. 0 is a
 * channel hidden there, 1 its default grey, and 2 has not been seen; all
 * three stay untinted. TotalMix only sends this value, it cannot be set. */
const STRIP_COLOURS = ["", "", "", "#ff7a1f", "#ff4040", "#4a94ff", "#1fd64a", "#f1c300", "#b86bff"];

/* While a rename is open the strip list must not be rebuilt under it. */
let renamingKey = null;

function startRename(label, ch) {
  const input = document.createElement("input");
  input.className = "strip-rename";
  input.type = "text";
  input.value = ch.name || "";
  input.setAttribute("aria-label", `Rename ${ch.name || ch.key}`);
  renamingKey = ch.key;

  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const wanted = input.value.trim();
    renamingKey = null;
    input.replaceWith(label);
    if (!commit || !wanted || wanted === ch.name) return;
    try {
      await post("/api/totalmix/control",
        { address: `${chanPrefix(ch)}/name`, value: wanted }, "Rename");
      /* TotalMix does not echo a write back to the client that made it, so
       * the name is applied here or the strip shows the old one until
       * something else happens to refresh it. */
      ch.name = wanted;
      const mirrored = state.controls.find((c) => c.address === `${chanPrefix(ch)}/name`);
      if (mirrored) { mirrored.value = wanted; controlIndex.clear(); controlIndexAt = -1; }
      buildStrips();
    } catch { /* post() has already notified */ }
  };

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); finish(true); }
    if (event.key === "Escape") { event.preventDefault(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
  label.replaceWith(input);
  input.focus();
  input.select();
}

function stripColour(ch) {
  return STRIP_COLOURS[ch.color || 0] || "";
}

/* A generated name is "Output 12", so printing a 12 chip beside it spends a
 * fifth of a 62px strip saying the same number twice - and the name is what
 * gets ellipsised for it, which is how every strip came to read "Outpu...".
 * The chip earns its place only next to a real name, where the index is not
 * otherwise on screen. Both are in the title either way. */
function nameCarriesIndex(ch) {
  return new RegExp(`\\b${ch.index + 1}$`).test(ch.name || "");
}

/* The strip, laid out the way TotalMix lays one out.
 *
 * The order is theirs, because it is the order the desk teaches: the name
 * band, the pan knob, mute and solo, the two peak numbers, then the body -
 * meters hard left, the printed scale, the fader, and the chips that open
 * the processing - and the fader's own value underneath. Before this it
 * was name, one peak, meter and fader, then a stack of rows at the bottom
 * holding the buttons, a horizontal pan slider and the switches, which
 * spent most of a strip's height on controls that are not what anybody is
 * looking at and left the meter a sliver.
 *
 * The scale is printed on every strip again. One sticky ruler per row was
 * the right call when the strips carried no numbers of their own, and it
 * is the wrong one here: TotalMix prints 0 6 10 20 40 60 on every strip,
 * the scale is what makes the fader cap and the meter readable against
 * each other, and a ruler thirty columns away is not a reference.
 *
 * The switches are gone from the strip and live in the editor's settings
 * page, which is where TotalMix keeps them. They were a wrapping row of
 * four buttons on every strip, read as the busiest thing on it, and are
 * the controls you touch least.
 */
/* Is this strip a stereo pair?
 *
 * TotalMix shows a pair as one strip with two lanes and two peak numbers,
 * addressed at its even index - which is also why the fader write needs no
 * special case here: the right half has no address in the matrix, so the
 * leader's is the pair's.
 *
 * The grouping is channelGroups(), the same resolver the meter walls use,
 * including the user's own ST overrides. Two deciders would drift, and the
 * one that drifts is always the one nobody is looking at. */
function stripIsStereo(ch) {
  return channelGroups().byKey.get(ch.key)?.stereo === true;
}

/* The meter keys a strip draws: both halves of a pair, or its own. */
function stripKeys(ch) {
  const group = channelGroups().byKey.get(ch.key);
  return group ? group.members.map((m) => m.key) : [ch.key];
}

/* One strip per group, not per channel.
 *
 * Before this the right half of a stereo pair got a strip of its own, and
 * because it has no address in the matrix its fader wrote nothing and its
 * meter was the left half's level copied across - a strip that looked
 * exactly like a working one and was neither. It also meant a mono channel
 * drew two identical bars, since the painter fills both lanes from one
 * value when it only has one. */
function stripLeaders(channels) {
  const { byKey } = channelGroups();
  const seen = new Set();
  const out = [];
  for (const ch of channels) {
    const group = byKey.get(ch.key);
    if (!group) { out.push(ch); continue; }
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    out.push(group.members[0]);
  }
  return out;
}

function stripMarkup(ch) {
  /* Is this input fed by its matching output's loopback? The address
     is published on the output, so an input looks across at its own
     index. */
  const loopIn = ch.type === "input"
    && Number(ctlValue(`/output/${ch.index}/loopback`) ?? 0) > 0.5;
  const colour = stripColour(ch);
  const stereo = stripIsStereo(ch);
  const group = faderGroupOf(ch);
  return `
    <article class="strip" data-key="${esc(ch.key)}" data-id="${ch.id}" data-bus="${esc(ch.type)}"
             data-narrow="${stripIsNarrow(ch) ? "1" : "0"}"
             ${colour ? `style="--strip-colour:${colour}"` : ""} ${colour ? `data-coloured="1"` : ""}>
      <div class="strip-head">
        <span class="strip-name" title="${esc(ch.name)} - ${esc(ch.type)} ${ch.index + 1}. Drag to move, double-click to rename">${esc(shortName(ch))}</span>
      </div>
      <div class="strip-top">
        <span class="strip-sub">${nameCarriesIndex(ch) ? "" : ch.index + 1}</span>
        ${stripPanMarkup(ch, stereo)}
        <button class="strip-pair" data-pair="1" data-stereo="${stereo ? "1" : "0"}"
                aria-label="Stereo pair" aria-pressed="${stereo}"
                title="${stereo ? "Stereo pair" : "Mono"} - click to override">ST</button>
      </div>
      ${stripSwitchesMarkup(ch)}
      <div class="strip-peaks" aria-hidden="true"></div>
      <div class="strip-body">
        <div class="strip-meter"${loopIn ? ` data-loopin="1"` : ""} aria-hidden="true">
        </div>
        <div class="strip-scale" aria-hidden="true">${stripScaleMarkup()}</div>
        <div class="fader-rail"${group === null ? ""
          : ` data-group="${group}"`
            + `${faderGroupArmed(group) ? ` data-glive="1"` : ""}`
            + ` title="${esc(faderGroupLabel(ch))}"`}>
          <div class="fader-ticks" aria-hidden="true">${stripTicksMarkup()}</div>
          <input class="fader" type="range" min="0" max="${FADER_TOP}" step="1"
                 value="${faderPos(ch.level)}" aria-label="${esc(ch.name)} level">
        </div>
        ${stripChipsMarkup(ch)}
      </div>
      <div class="strip-foot">
        <div class="strip-readout">${formatDB(ch.level)}</div>
        ${stripDestMarkup(ch)}
        <button class="strip-width" data-strip-width="1" title="${esc(stripWidthLabel(ch, stripIsNarrow(ch)))}"
                aria-label="${esc(stripWidthLabel(ch, stripIsNarrow(ch)))}">${stripIsNarrow(ch) ? "+" : "\u2212"}</button>
      </div>
    </article>`;
}

/* Strips in the user's order. A channel that is not in it, because it was
 * added since, goes after the one it follows in TotalMix. */
function orderStrips(bus, leaders) {
  const saved = meterOpts.stripOrder?.[bus] || [];
  if (!saved.length) return leaders;
  const byKey = new Map(leaders.map((c) => [c.key, c]));
  const out = saved.filter((key) => byKey.has(key));
  const placed = new Set(out);
  leaders.forEach((ch, i) => {
    if (placed.has(ch.key)) return;
    out.splice(i ? out.indexOf(leaders[i - 1].key) + 1 : 0, 0, ch.key);
    placed.add(ch.key);
  });
  return out.map((key) => byKey.get(key));
}

const rowStrips = (bus) =>
  orderStrips(bus, stripLeaders(state.channels.filter((c) => c.type === bus)));

function saveStripOrder(bus, keys) {
  meterOpts.stripOrder = { ...meterOpts.stripOrder, [bus]: keys };
  saveMeterOpts();
  buildStrips();
}

/* Put one strip beside another of its row. The whole row's order is worked
 * on, so moving one while a search hides others leaves those in place. */
function moveStrip(bus, key, target, after) {
  if (key === target) return;
  const keys = rowStrips(bus).map((c) => c.key).filter((k) => k !== key);
  const at = keys.indexOf(target);
  if (at < 0) return;
  keys.splice(at + (after ? 1 : 0), 0, key);
  saveStripOrder(bus, keys);
}

/* One place left or right among the strips on screen. */
function nudgeStrip(ch, by) {
  const seen = orderStrips(ch.type, stripLeaders(visibleChannels(ch.type)));
  const target = seen[seen.findIndex((c) => c.key === ch.key) + by];
  if (target) moveStrip(ch.type, ch.key, target.key, by > 0);
}

/* Drag a strip by its name. A short movement is still a click, so choosing a
 * submix and double-clicking to rename work as before. Touch is left to
 * scroll the row; the channel panel has buttons that do the same. */
let movingStrip = false;
function wireStripMove(host) {
  host.addEventListener("pointerdown", (event) => {
    const head = event.target.closest(".strip-head");
    if (!head || event.button !== 0 || event.pointerType === "touch") return;
    if (event.target.closest("input, button")) return;
    const root = head.closest(".strip");
    const scroller = root.closest(".strips");
    const { key, bus } = root.dataset;
    const startX = event.clientX;
    let mark = null, after = false;
    const clear = () => { if (mark) delete mark.dataset.drop; mark = null; };
    const move = (e) => {
      if (!movingStrip) {
        if (Math.abs(e.clientX - startX) < 6) return;
        movingStrip = true;
        root.dataset.moving = "1";
      }
      e.preventDefault();
      const box = scroller.getBoundingClientRect();
      if (e.clientX < box.left + 40) scroller.scrollLeft -= 24;
      if (e.clientX > box.right - 40) scroller.scrollLeft += 24;
      clear();
      const over = [...scroller.querySelectorAll(".strip")].find((el) => {
        const r = el.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right;
      });
      if (!over || over === root) return;
      const r = over.getBoundingClientRect();
      after = e.clientX > r.left + r.width / 2;
      mark = over;
      mark.dataset.drop = after ? "after" : "before";
    };
    const end = (e) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", escape);
      if (!movingStrip) return;
      const target = e.type === "pointerup" ? mark?.dataset.key : null;
      clear();
      movingStrip = false;
      delete root.dataset.moving;
      if (e.type === "pointerup") {
        // The click that ends a drag must not also choose a submix.
        const swallow = (c) => { c.stopPropagation(); c.preventDefault(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      }
      if (target) moveStrip(bus, key, target, after); else buildStrips();
    };
    const escape = (e) => { if (e.key === "Escape") end(e); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", escape);
  });
}

/* Faders and pan knobs move on a drag, never on a click.
 *
 * A range input jumps to wherever you press. On a 30px knob that means a
 * stray click anywhere on it throws the pan hard one way, and on a fader
 * it slams the level to wherever the pointer happened to land - both of
 * them a write to the desk from a gesture nobody meant as one. It is the
 * kind of accident that is only noticed later, by ear.
 *
 * TotalMix does not work that way: a fader and a knob move when you grab
 * and drag them, and a click on either does nothing. This is that, done by
 * swallowing the pointerdown - which is what performs the jump - and
 * driving the value from the movement instead, relative to where the drag
 * started. Everything downstream is unchanged: the same input event goes
 * out, so the same handler writes it.
 *
 * The wheel is deliberately not wired as an alternative. The rows scroll,
 * and a control that eats the wheel inside a scroller is a page that stops
 * scrolling wherever the pointer happens to rest.
 *
 * The keyboard still works, because the input is still an input: tab to it
 * and the arrow keys step it, which is also the only way to set an exact
 * value now and is why the control was never replaced with a bare div. */
/* Narrow is an attribute on the strip, not a second strip renderer.
 *
 * The temptation is to build a stripped-down markup for it, which is how
 * two strip implementations come to disagree about what a mute button
 * does. There is one stripMarkup; narrow hides what does not fit and
 * rotates the name, and every handler, every meter key and every node
 * cache carries over untouched.
 *
 * It is a choice per strip, as in TotalMix: the - and + at the foot of a
 * strip. The button in a row's header sets the whole row and drops that
 * row's exceptions, so pressing it always does what it says. */
function stripIsNarrow(ch) {
  const own = meterOpts.stripWidths[ch.key];
  if (own === "wide") return false;
  if (own === "narrow") return true;
  return (meterOpts.narrowRows || []).includes(ch.type);
}

function setRowNarrow(bus, narrow) {
  const rows = new Set(meterOpts.narrowRows || []);
  if (narrow) rows.add(bus); else rows.delete(bus);
  meterOpts.narrowRows = [...rows];
  meterOpts.stripWidths = Object.fromEntries(Object.entries(meterOpts.stripWidths)
    .filter(([key]) => state.channelsByKey.get(key)?.type !== bus));
  saveMeterOpts();
  applyRowWidths();
}

function toggleStripWidth(key) {
  const ch = state.channelsByKey.get(key);
  if (!ch) return;
  const narrow = !stripIsNarrow(ch);
  const widths = { ...meterOpts.stripWidths };
  if (narrow === (meterOpts.narrowRows || []).includes(ch.type)) delete widths[key];
  else widths[key] = narrow ? "narrow" : "wide";
  meterOpts.stripWidths = widths;
  saveMeterOpts();
  applyRowWidths();
}

function stripWidthLabel(ch, narrow) {
  return `${narrow ? "Widen" : "Narrow"} ${ch.name}`;
}

/* The strips fill the page rather than being a fixed height.
 *
 * --strip-body-h was a constant, so the mixer was whatever tall it
 * happened to be: on a short window the three rows ran off the bottom
 * and the page scrolled, and on a tall one most of the screen was
 * empty below them. Both are wrong for the same reason - the fader
 * travel and the meter height are the two things worth spending
 * vertical space on, and how much there is to spend is a property of
 * the window, not of the stylesheet.
 *
 * So the body is measured: take what is left under the rows' own
 * chrome, divide it between the rows that are open, and subtract the
 * fixed parts of a strip. A folded row builds no strips and takes only
 * its header, so folding one gives its height to the others.
 *
 * Clamped at both ends. Below about 110px a fader cannot be placed by
 * hand and the printed scale collides with itself; above 420 the strip
 * is mostly empty slot, and the meter stops being readable as a shape
 * because the eye has to travel too far to compare two of them. */
const STRIP_W = 94;
const STRIP_BODY_MIN = 80;
const STRIP_BODY_MAX = 420;

function fitMixerHeight() {
  const host = $("#mix-rows");
  if (!host || state.view !== "mixer") return;
  if (window.innerWidth <= 760) {
    // The rail is under the rows here and the page scrolls anyway.
    document.documentElement.style.setProperty("--strip-body-h", "190px");
    host.dataset.short = "0";
    host.dataset.compact = "0";
    invalidateWidths();
    return;
  }
  const open = MIX_ROWS
    .map((row) => document.querySelector(`.mix-row[data-bus="${row.bus}"]`))
    .filter((el) => el && !el.hidden);
  const live = open.filter((el) => el.dataset.folded !== "1").length;
  if (!live) return;
  /* Nothing to measure against until the strips are actually in the
     rows. Three empty rows are about a hundred pixels of headers, which
     is tall enough to pass a bare height check and short enough to
     conclude that every strip can have the maximum. */
  if (!host.querySelector(".strip")) return;
  /* As many whole strips as the row holds, so the last one is not cut. */
  const wide = host.querySelector(".strips")?.clientWidth || 0;
  const count = Math.floor((wide + 3) / (STRIP_W + 3));
  if (count > 0) {
    document.documentElement.style.setProperty("--strip-w", `${((wide + 3) / count - 3).toFixed(3)}px`);
  }
  if (host.getBoundingClientRect().height < 20) return;

  /* Converge on the height rather than compute it.
   *
   * Two earlier versions tried to work out what is *not* strip body -
   * row padding and borders, headers, the horizontal scrollbars, the
   * gaps - and add it up. The first came out 21px short across three
   * rows; the second subtracted it from a block that had not finished
   * laying out and slammed into the clamp. Both are the same mistake:
   * modelling a layout the browser has already measured.
   *
   * So: set a height, ask where the bottom landed, and correct by the
   * miss divided between the live rows. Three passes is more than
   * enough - the relationship is linear, so pass two is usually exact
   * and pass three only confirms it. Each pass forces a synchronous
   * reflow, which is why this runs on resize, rebuild and view switch
   * and never from the paint loop. */
  /* The one thing measured is where the rows end against where the window
     does, less the page's own padding under them. Page overflow was used
     before and is not the same question: the rail adds to it too, and every
     call then settled on a different height. */
  const rail = $("#mix-rail");
  if (rail) rail.style.maxHeight = "0px";
  const below = parseFloat(getComputedStyle(host.closest("main") || host).paddingBottom) || 0;
  host.dataset.compact = "0";
  for (let pass = 0; pass < 8; pass += 1) {
    const now = parseFloat(getComputedStyle(document.documentElement)
      .getPropertyValue("--strip-body-h")) || 248;
    const bottom = host.getBoundingClientRect().bottom + (window.scrollY || 0);
    const spare = Math.floor((window.innerHeight - below - 1 - bottom) / live);
    const next = Math.max(STRIP_BODY_MIN, Math.min(STRIP_BODY_MAX, Math.round(now) + spare));
    if (next === now) {
      // At the shortest fader and still too tall: give up the peak numbers.
      if (spare < 0 && host.dataset.compact !== "1") { host.dataset.compact = "1"; continue; }
      break;
    }
    document.documentElement.style.setProperty("--strip-body-h", `${next}px`);
  }

  /* The rail is capped at the rows' height and scrolls inside itself.
     It holds the toolbar, the FX rack, the snapshots, the groups and
     the control room, which together are taller than the window on any
     desk that publishes all of them - so without this the rail, not
     the strips, is what makes the page scroll, and shrinking the
     strips to fit would never have helped. */
  const travel = parseFloat(getComputedStyle(document.documentElement)
    .getPropertyValue("--strip-body-h"));
  host.dataset.short = travel < 150 ? "1" : "0";
  if (rail) rail.style.maxHeight = `${Math.round(host.getBoundingClientRect().height)}px`;

  invalidateWidths();
}

function applyRowWidths() {
  const rows = new Set(meterOpts.narrowRows || []);
  MIX_ROWS.forEach((row) => {
    const section = document.querySelector(`.mix-row[data-bus="${row.bus}"]`);
    if (!section) return;
    const narrow = rows.has(row.bus);
    section.dataset.narrow = narrow ? "1" : "0";
    const button = section.querySelector("[data-narrow-row]");
    if (button) {
      button.dataset.on = narrow ? "1" : "0";
      button.title = narrow ? "Widen every strip in this row" : "Narrow every strip in this row";
      setPressed(button, narrow);
    }
  });
  for (const [key, nodes] of stripNodes) {
    const ch = state.channelsByKey.get(key);
    if (!ch) continue;
    const narrow = stripIsNarrow(ch);
    nodes.root.dataset.narrow = narrow ? "1" : "0";
    if (nodes.width) {
      setText(nodes.width, narrow ? "+" : "\u2212");
      nodes.width.title = stripWidthLabel(ch, narrow);
      nodes.width.setAttribute("aria-label", nodes.width.title);
    }
  }
}

let draggingControl = false;
let stripsStale = false;
function wireDragOnly(host) {
  /* Double-click centres anything with a centre: pan, balance, width, a band's
   * gain. A level has none, so a fader stays where it is. */
  host.addEventListener("dblclick", (event) => {
    const input = event.target.closest(".strip-pan input, .knob input");
    if (!input || input.disabled || Number(input.min) !== -Number(input.max)) return;
    event.preventDefault();
    if (Number(input.value) === 0) return;
    input.value = 0;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  host.addEventListener("pointerdown", (event) => {
    const input = event.target.closest(".fader, .strip-pan input, .knob input");
    if (!input || event.button !== 0) return;
    // This is the line that stops the jump. Everything else is bookkeeping.
    event.preventDefault();
    input.focus({ preventScroll: true });

    const min = Number(input.min), max = Number(input.max);
    const step = Number(input.step) || 1;
    let at = knobFrac(Number(input.value), min, max);
    let lastY = event.clientY;
    /* A drag of the control's own height covers its whole range, which is
     * what a fader does on a desk. The knob is small, so it is given a
     * longer throw than its own 30px or the pan would be unusable - a
     * pixel would be a twentieth of the sweep. */
    const box = input.getBoundingClientRect();
    const throwPx = Math.max(box.height, input.classList.contains("fader") ? 60 : 110);

    draggingControl = true;
    const move = (e) => {
      // Shift is for the last bit of an adjustment. Not clamped, so a pointer
      // that ran past the end has to come back to where it left.
      at += (lastY - e.clientY) / throwPx * (e.shiftKey ? 0.15 : 1);
      lastY = e.clientY;
      const next = clamp(Math.round(knobAt(at, min, max) / step) * step, min, max);
      if (Number(input.value) === next) return;
      input.value = next;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const up = () => {
      draggingControl = false;
      // What changed on the desk meanwhile waited, so as not to replace the
      // control under the pointer.
      if (stripsStale) buildStrips();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  });
}

/* The one knob markup, used by every knob on the console.
 *
 * `spec` is {addr, min, max, step, zero, unit, cap, fmt, size, hue}.
 * `zero` is where the arc starts in value terms - the centre for a
 * bipolar control such as pan or a dB gain, the minimum for a unipolar
 * one such as a frequency - and defaults to min.
 *
 * It renders a real <input type="range">, so the keyboard works and
 * wireDragOnly's click-versus-drag rule applies without a second
 * implementation. */
function knobMarkup(spec, value) {
  const frac = (x) => knobFrac(x, spec.min, spec.max);
  const { addr, min, max, step = 0.1, cap = "", unit = "", size = "", hue = "" } = spec;
  const zero = spec.zero === undefined ? min : spec.zero;
  const v = Number.isFinite(Number(value)) ? Number(value) : zero;
  const style = `--knob-turn:${frac(v).toFixed(4)};--knob-zero:${frac(zero).toFixed(4)}`
    + (hue ? `;--knob-hue:var(${hue})` : "");
  return `<label class="knob"${size ? ` data-size="${size}"` : ""} style="${style}"`
    + ` data-knob="${esc(addr)}" data-zero="${zero}" title="${esc(cap)}">`
    + `<span class="knob-dial"><span class="knob-val">${esc(knobText(v, spec))}</span></span>`
    + `<input type="range" min="${min}" max="${max}" step="${step}" value="${v}"`
    + ` aria-label="${esc(cap || addr)}">`
    + (cap ? `<span class="knob-cap">${esc(cap)}${unit ? ` ${unit}` : ""}</span>` : "")
    + `</label>`;
}

/* Where a value sits on a knob's travel, 0 to 1, and back. A wide range that
 * starts above zero - a frequency, a time - turns by ratio: straight, 20 Hz to
 * 20 kHz spent nine tenths of the knob above 2 kHz. */
const knobIsLog = (min, max) => min > 0 && max / min >= 25;
function knobFrac(v, min, max) {
  if (max === min) return 0;
  const x = clamp(v, min, max);
  return knobIsLog(min, max) ? Math.log(x / min) / Math.log(max / min) : (x - min) / (max - min);
}
function knobAt(frac, min, max) {
  const f = clamp(frac, 0, 1);
  return knobIsLog(min, max) ? min * Math.pow(max / min, f) : min + f * (max - min);
}

/* How a knob prints its value. Frequencies go to k above 1000 because
 * "12000" does not fit in a 26px dial and "12.0k" does. */
function knobText(v, spec) {
  if (spec.fmt) return spec.fmt(v);
  /* A dB control at or below the bottom of its travel is off, and
     TotalMix prints it as -inf. The number it actually reports there
     is -300, which is both wrong as a reading - nothing is 300 dB
     down - and six characters wide inside a 26px dial, where it ran
     over both edges. The strip's own readout has always printed the
     same value this way. */
  if (spec.unit === "dB" && (v < Number(spec.min) - 1 || v <= MIN_DB) && Number(spec.min) > -99) return "-\u221e";
  if (spec.unit === "Hz" && Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)}k`;
  const step = Number(spec.step ?? 0.1);
  const places = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  return v.toFixed(places);
}

/* Move a rendered knob without rebuilding it, writing only on change -
 * a style write per knob per frame is a style recalculation per knob
 * per frame, and a desk has hundreds. */
function knobSet(node, value, spec) {
  const input = node.querySelector("input");
  if (!input) return;
  const min = Number(input.min);
  const max = Number(input.max);
  const v = Number.isFinite(Number(value)) ? Number(value) : Number(node.dataset.zero);
  const turn = knobFrac(v, min, max).toFixed(4);
  if (node.style.getPropertyValue("--knob-turn") !== turn) {
    node.style.setProperty("--knob-turn", turn);
  }
  /* The knob's own min goes into the spec, because callers do not pass
     one - wireControlHost builds it from the step and the caption - and
     knobText needs it to know a dB control is at the bottom of its
     travel and should print -inf. Without this a knob rendered as -inf
     printed -300.0 the first time anything updated it. */
  const text = knobText(v, { step: 0.1, ...(spec || {}), min });
  const label = node.querySelector(".knob-val");
  if (label && label.textContent !== text) label.textContent = text;
  if (document.activeElement !== input && Number(input.value) !== v) input.value = v;
}

/* Every group a channel belongs to, decoded from its groupflags word.
 *
 * The whole mask, from the TotalMix remote-protocol spec:
 *
 *   bit 0       Mute Global membership
 *   bits 1-4    Mute Groups 1-4
 *   bit 6       Solo Global membership
 *   bits 7-10   Solo Groups 1-4
 *   bits 12-15  Fader Groups 1-4
 *   bit 16      the free (shift-click) fader group
 *   bits 5, 11  no meaning
 *
 * Two earlier readings of this word were wrong and both are worth
 * remembering. The first called channels sharing the low bits "grouped"
 * and turned one fader group into two. The second fixed the fader bits
 * and then threw the low bits away as "the cell's other flags" - which
 * discarded the mute membership that was sitting right there. On this
 * desk the low bits decode to Mute Group 1 holding Center, Back Center,
 * MADI 3 and MA 5/6, and Mute Group 2 holding Subwoofer and MADI 4,
 * which is exactly what TotalMix's own groups panel shows: M1 and M2
 * marked as having members, fader 1 lit as active.
 *
 * /mutegroup/N and friends say whether a group is on, and these bits say
 * who is in it. An output carries its own word. A source has one per submix
 * (/mix/in/3/0/groupflags), because a mute group acts on the routing it was
 * made in and not on the whole channel, so a source strip shows the word for
 * the submix it is showing the fader of. */
function groupFlagsAddress(ch) {
  if (ch.type === "output") return `/output/${ch.index}/groupflags`;
  const dest = state.submix ?? state.mainDestination;
  if (dest === null || dest === undefined) return null;
  return `/mix/${ch.type === "input" ? "in" : "pb"}/${ch.index}/${dest}/groupflags`;
}

function channelGroups_mask(ch) {
  const address = groupFlagsAddress(ch);
  const raw = address && ctlValue(address);
  if (raw === null || raw === undefined) return null;
  const bits = Number(raw);
  const pick = (base) => {
    const out = [];
    for (let g = 0; g < 4; g += 1) if (bits & (1 << (base + g))) out.push(g + 1);
    return out;
  };
  return {
    mute: pick(1), solo: pick(7), fader: pick(12),
    muteGlobal: !!(bits & 1), soloGlobal: !!(bits & (1 << 6)),
    free: !!(bits & (1 << 16)),
  };
}

function faderGroupsOf(ch) {
  const m = channelGroups_mask(ch);
  if (!m) return [];
  return m.free ? [...m.fader, 0] : m.fader;
}

function faderGroupOf(ch) {
  const groups = faderGroupsOf(ch);
  return groups.length ? groups[0] : null;
}

/* Mute and solo, with their group ring.
 *
 * A channel in mute group 2 gets a ring round its M in group 2's
 * colour. That is the whole mark: the button it affects is the button
 * that carries it, so there is nothing extra on the strip and nothing
 * to look up. Same for solo on S, and the fader group is already the
 * coloured spine behind the fader - three kinds of group, three marks,
 * each on the control it governs.
 *
 * A channel can be in only one group of each kind (the spec: stored
 * membership is exclusive), so one ring per button is enough. */
/* The switches TotalMix puts on the strip itself rather than behind
 * the settings page: phantom power, instrument, auto set and phase.
 * They are per-socket facts you check while listening, not things you
 * open a panel for - and on this desk only four inputs have 48 V at
 * all, so most strips render nothing here and the row collapses.
 *
 * A control the mirror does not carry is left out rather than drawn
 * disabled, which is the rule the processing blocks follow: an ADAT
 * return has no phantom power, and a dead switch on it is a worse
 * answer than no switch. */
/* The foot of a source strip names the submix its fader is writing,
 * the way TotalMix does. It had been a literal "--" on every strip.
 *
 * It matters because the fader's meaning changes with the submix: the
 * same strip at the same position is a different send depending on
 * which output is selected, and nothing else on the strip says which.
 * Clicking it brings that output into view, since that is the control
 * that changes what this button reports. An output strip has no
 * destination - it is one - so it prints its own bus instead. */
function stripDestMarkup(ch) {
  if (ch.type === "output") {
    return `<div class="strip-send" data-self="1">out</div>`;
  }
  const dest = state.submix;
  if (dest === null || dest === undefined) {
    return `<div class="strip-send" data-none="1" title="No submix is selected`
      + ` - the fader is writing the main destination">main</div>`;
  }
  const name = outputNameAt(dest) || `Out ${dest + 1}`;
  return `<button class="strip-send" data-dest="${dest}"`
    + ` title="${esc(`This fader is the send into ${name} - click to show it`)}">`
    + `${esc(shortDest(name))}</button>`;
}

/* Trim a destination name to what fits the foot of a 88px strip. The
 * tail is what distinguishes "ADAT 5/6" from "ADAT 7/8", so a long
 * name loses its middle rather than its end. */
function shortDest(name) {
  if (name.length <= 9) return name;
  return `${name.slice(0, 5)}\u2026${name.slice(-3)}`;
}

/* 48 V, instrument and auto set, which only the combo inputs have. They head
 * the button column; a row of their own left a gap on every other strip. */
function stripInputSwitches(ch) {
  const p = chanPrefix(ch);
  return [["48v", "48V", "Phantom power"], ["instrument", "INST", "Instrument input"],
    ["autoset", "AS", "Auto set"]]
    .filter(([k]) => ctlHas(`${p}/${k}`))
    .map(([k, label, title]) =>
      `<button class="strip-sw" data-ctl="${esc(`${p}/${k}`)}" data-ctl-kind="toggle"`
      + ` data-on="${ctlOn(`${p}/${k}`) ? 1 : 0}" aria-pressed="${ctlOn(`${p}/${k}`)}"`
      + ` title="${esc(`${title} - ${ch.name}`)}">${label}</button>`).join("");
}

function stripSwitchesMarkup(ch) {
  /* An output has no solo - it has CUE, as TotalMix's hardware
   * outputs row shows. There is no /output/N/solo anywhere in the
   * mirror either; soloing is a property of a send, not of an output
   * socket. Cue is one destination at a time: /controlroom/cuechan
   * holds the output's index, or -1 for none, which is the same index
   * space as mainout and phones1. */
  const second = ch.type === "output"
    ? `<button data-control="cue" data-cue="${ch.index}"`
      + ` aria-pressed="${ctlValue("/controlroom/cuechan") === ch.index}"`
      + `${ctlValue("/controlroom/cuechan") === ch.index ? ` class="is-on"` : ""}`
      + ` title="${esc(`Cue ${ch.name} to the control room`)}">CUE</button>`
    : `<button data-control="solo"`
      + ` aria-pressed="${!!ch.solo}" title="${esc(`Solo ${ch.name}`)}">S</button>`;
  return `<div class="strip-switches">
        <button data-control="mute"
          aria-pressed="${!!ch.mute}"
          title="${esc(`Mute ${ch.name}`)}">M</button
        >${second}
      </div>`;
}

/* How many outputs and sends are in a group, for the rail's counts. The
 * sends are every submix's, so the count does not change with the one in
 * view. Counted once per mirror: there are thousands of cells. */
const GROUP_BITS = { mute: 1, solo: 7, fader: 12 };
let groupCounts = { mirror: null, counts: null };
function groupMemberCount(kind, n) {
  if (groupCounts.mirror !== state.controls || !groupCounts.counts) {
    const counts = {};
    for (const c of state.controls || []) {
      const bits = Number(c.value);
      if (!bits || !c.address.endsWith("/groupflags")) continue;
      for (const [k, base] of Object.entries(GROUP_BITS)) {
        for (let g = 1; g <= 4; g += 1) {
          if (bits & (1 << (base + g - 1))) counts[k + g] = (counts[k + g] || 0) + 1;
        }
      }
    }
    groupCounts = { mirror: state.controls, counts };
  }
  return groupCounts.counts[kind + n] || 0;
}

/* The group that is muting (or soloing) this channel, or 0.
 *
 * TotalMix leaves a member's own mute address alone when its group is
 * pressed: only /mutegroup/N moves. So a strip has to look at both. */
function groupHolding(ch, kind) {
  const m = channelGroups_mask(ch);
  return m?.[kind].find((n) => ctlOn(`/${kind}group/${n}`)) || 0;
}

/* Solo belongs to a send, not a channel: the submix in view, or the main
 * destination's when none is chosen. Null for an output, which has CUE. */
function soloAddress(ch) {
  const dest = state.submix ?? state.mainDestination;
  if (ch.type === "output" || dest === null || dest === undefined) return null;
  return `/mix/${ch.type === "playback" ? "pb" : "in"}/${ch.index}/${dest}/solo`;
}

/* The one place an M or S button is drawn, from the channel's own switch
 * and its groups. Held by a group it is lit in that group's colour. */
function setStripSwitch(button, ch, kind) {
  const held = groupHolding(ch, kind);
  const send = kind === "solo" ? soloAddress(ch) : null;
  const own = send ? ctlOn(send) : !!ch[kind];
  button.classList.toggle("is-on", own || held > 0);
  button.classList.toggle("is-by-group", !own && held > 0);
  setPressed(button, own || held > 0);
  const verb = kind === "mute" ? "Mute" : "Solo";
  const n = held || channelGroups_mask(ch)?.[kind][0] || 0;
  const mates = n ? Math.max(0, groupMemberCount(kind, n) - 1) : 0;
  // The ring in the group's colour, on the button the group works on.
  if (n) button.dataset.g = String(n);
  else delete button.dataset.g;
  const title = !n ? `${verb} ${ch.name}`
    : held ? `${ch.name}: ${kind} group ${n} is on. Press ${kind[0].toUpperCase()}${n} under Groups to turn it off.`
      : `${verb} ${ch.name}. In ${kind} group ${n} with ${mates} other${mates === 1 ? "" : "s"}.`;
  if (button.title !== title) button.title = title;
  return own || held > 0;
}

/* Is this fader group armed?
 *
 * With it on, moving any member's fader moves the whole group, and with it
 * off the same fader moves only its own channel.
 */
function faderGroupArmed(n) {
  return !!n && ctlOn(`/fadergroup/${n}`);
}

function faderGroupLabel(ch) {
  const m = channelGroups_mask(ch);
  if (!m || !m.fader.length) return "";
  const n = m.fader[0];
  const mates = groupMemberCount("fader", n) - 1;
  return `Fader group ${n}, with ${mates} other channel${mates === 1 ? "" : "s"}`;
/* Said in the tooltip because the two states look similar at 17px and
   mean opposite things: armed, this fader drags the others with it. */
}

/* The pan knob, or the word MONO where there is nothing to pan.
 *
 * TotalMix's rule, read off a live desk rather than inferred: a mono
 * OUTPUT prints a greyed "MONO" where the knob would be, and a mono input
 * or playback keeps its knob. That is the physical distinction - an output
 * is one socket and has no second side to sit between, while a mono source
 * is panned into whichever stereo submix it feeds, which is exactly what
 * its send's balpan is for. Checked against the hardware outputs row,
 * where Front(TV) L, Center, Subwoofer and ADAT 1-4 all read MONO while
 * Back Center and ADAT 5/6 carry a knob, and against the inputs row, where
 * the mono Mic 11 and Mic 12 carry one.
 *
 * Drawing a knob there anyway is not a cosmetic slip: balance on a single
 * speaker feed is a control that cannot do anything, which is the one
 * thing this console is not supposed to put on screen. */
function stripPanMarkup(ch, stereo) {
  if (ch.type === "output" && !stereo) {
    return `<div class="strip-mono" title="${esc(ch.name)} is a single output - there is nothing to pan">MONO</div>`;
  }
  return `
      <label class="strip-pan" title="${esc(ch.name)} pan">
        <input type="range" min="-1" max="1" step="0.02" value="${ch.pan}" aria-label="${esc(ch.name)} pan">
        <span>${panLabel(ch.pan)}</span>
      </label>`;
}

/* The chips down the right of the body: settings, EQ, dynamics.
 *
 * A chip is offered only where the channel has the block behind it, the
 * same rule the editor's own panels follow - a playback strip has no EQ at
 * all, and a chip that opens an empty panel is worse than no chip. The
 * dot beside EQ or D is TotalMix's: it says the block is switched on, not
 * that it exists. */
/* Drawn, not typed. The gear, loop and phase characters came from whatever
 * font had them, so each was a different size and weight. */
const STRIP_ICONS = {
  loop: '<path d="M3 7a4 4 0 0 1 4-3h5M10 2l2.4 2L10 6M13 9a4 4 0 0 1-4 3H4M6 14l-2.4-2L6 10"/>',
  phase: '<circle cx="8" cy="8" r="4.2"/><path d="M12.6 3.4 3.4 12.6"/>',
  gear: '<path d="M2 5h6M12 5h2M2 11h2M8 11h6"/><circle cx="10" cy="5" r="1.9"/><circle cx="6" cy="11" r="1.9"/>',
};
const stripIcon = (name) =>
  `<svg class="ico" viewBox="0 0 16 16" aria-hidden="true">${STRIP_ICONS[name]}</svg>`;

function stripChipsMarkup(ch) {
  const has = (addr) => ctlValue(`/${ch.type}/${ch.index}${addr}`) !== null;
  const on = (addr) => Number(ctlValue(`/${ch.type}/${ch.index}${addr}`)) > 0.5;
  /* Loopback has two ends and both are worth marking.
   *
   * On an output it is a switch: the output is fed back into the
   * hardware input of the same number instead of that input's socket.
   * On that input it is a *reading* - the strip is not carrying its own
   * socket any more - so the input's mark is not clickable and says
   * where the signal is coming from instead. Only the output carries
   * the address; the two ends share an index, which holds along both
   * lists (output ADAT 1 is 14 and so is input ADAT 1). */
  const loopFromOutput = ch.type === "input"
    ? ctlValue(`/output/${ch.index}/loopback`) : null;
  const chips = [
    ["loopback", stripIcon("loop"), "Loopback to the matching hardware input",
      has("/loopback"), on("/loopback")],
    ["loopin", stripIcon("loop"),
      `Fed by loopback from ${outputNameAt(ch.index) || "the matching output"}`
      + " - this strip is not carrying its own input socket",
      loopFromOutput !== null && Number(loopFromOutput) > 0.5, true],
    ["phase", stripIcon("phase"), "Phase invert", ctlHas(`${chanPrefix(ch)}/phase`),
      ctlOn(`${chanPrefix(ch)}/phase`)],
    ["settings", stripIcon("gear"), "Settings", true, false],
    ["eq", "EQ", "EQ and low cut", has("/eq/band1gain"), chipBlockOn(ch, "eq")],
    ["dyn", "DYN", "Dynamics and auto level", has("/dynamics/gain"), chipBlockOn(ch, "dyn")],
  ];
  return `<div class="strip-chips">` + stripInputSwitches(ch) + chips
    .filter(([, , , present]) => present)
    .map(([page, label, title, , lit]) => {
      if (page === "loopback") {
        return `<button data-ctl="/${ch.type}/${ch.index}/loopback" data-ctl-kind="toggle"`
          + ` class="chip-loop" aria-pressed="${!!lit}" aria-label="${esc(title)}" title="${esc(title)}"${lit ? ' data-on="1"' : ""}>${label}</button>`;
      }
      if (page === "loopin") {
        /* A reading, not a switch. The input has no loopback address of
         * its own, and a button on this strip writing to another
         * channel's address is a control nobody could predict. */
        return `<span class="chip-loop chip-loop--in" data-on="1"`
          + ` title="${esc(title)}">${label}</span>`;
      }
      if (page === "phase") {
        // A device switch, not a panel: it writes rather than opening.
        return `<button data-ctl="${esc(`${chanPrefix(ch)}/phase`)}"`
          + ` data-ctl-kind="toggle" class="strip-sw chip-sw"`
          + ` aria-pressed="${!!lit}" aria-label="${esc(title)}"`
          + ` title="${esc(title)}"${lit ? ' data-on="1"' : ""}>${label}</button>`;
      }
      return `<button data-edit="${page}" aria-label="${esc(title)}" title="${esc(title)}"${lit ? ' data-on="1"' : ""}>${label}</button>`;
    })
    .join("") + `</div>`;
}

/* A mono source going into a mono output has no second side to pan to.
 * TotalMix prints MONO there, and gives the same strip its knob back when
 * the submix in view is a stereo one. */
function panIsMoot(ch) {
  if (stripIsStereo(ch)) return false;
  const dest = state.submix ?? state.mainDestination;
  if (dest === null || dest === undefined) return false;
  const out = state.channels.find((c) => c.type === "output" && c.index === dest);
  return !!out && !stripIsStereo(out);
}

/* Is the block behind a chip switched on? The EQ chip opens EQ and low
 * cut, and the D chip dynamics and auto level, so either half lights it.
 * The switch is /eq/enable: there is no bare /eq address, and reading one
 * left both chips dark on every channel. */
function chipBlockOn(ch, page) {
  const p = `/${ch.type}/${ch.index}`;
  return page === "eq"
    ? ctlOn(`${p}/eq/enable`) || ctlOn(`${p}/lowcut/enable`)
    : ctlOn(`${p}/dynamics/enable`) || ctlOn(`${p}/autolevel/enable`);
}

/* The knob's arc, as a turn fraction on the element.
 *
 * TotalMix's pan knob sweeps 270 degrees with centre at the top. The
 * gradient starts at the bottom of the dial and runs clockwise, so hard
 * left is an eighth of a turn, centre is a half and hard right is seven
 * eighths. */
function setPanAngle(knob, pan) {
  if (!knob) return;
  const turn = (0.5 + Math.max(-1, Math.min(1, Number(pan) || 0)) * 0.375).toFixed(4);
  if (knob.style.getPropertyValue("--pan-turn") !== turn) {
    knob.style.setProperty("--pan-turn", turn);
  }
}

const panLabel = (pan) =>
  Math.abs(pan) < 0.02 ? "C" : `${pan < 0 ? "L" : "R"}${Math.round(Math.abs(pan) * 100)}`;

function updateStripValues() {
  for (const [key, nodes] of stripNodes) {
    const ch = state.channelsByKey.get(key);
    if (!ch) continue;
    // The chips' dots are read back from the mirror rather than left on
    // whatever the last click set, so a block switched on in TotalMix
    // itself lights here too.
    for (const chip of nodes.chips || []) {
      const page = chip.dataset.edit;
      if (page !== "eq" && page !== "dyn") continue;
      const on = chipBlockOn(ch, page) ? "1" : "";
      if ((chip.dataset.on || "") !== on) chip.dataset.on = on;
      setPressed(chip, on === "1");
    }
    const busy = state.pending.has(key);
    // With a submix chosen an input or playback fader is that send, as it
    // is in TotalMix; with none it is the main destination's.
    const send = submixSendFor(ch);
    const level = send ? send.level : ch.level;
    const pan = send ? send.pan : ch.pan;
    if (document.activeElement !== nodes.fader && !busy) setFader(nodes.fader, level);
    if (!busy) setText(nodes.readout, formatDB(level));
    // A click is in flight: the frame that carries it back may not have
    // been built yet, and an older one must not undo it.
    if (!state.pending.has(`${key}:mute`)) {
      nodes.root.classList.toggle("is-muted", setStripSwitch(nodes.mute, ch, "mute"));
    }
    /* An output has no solo button - it has CUE, which is exclusive and
     * lives in one control-room address rather than per channel. The
     * node is therefore null on every output strip, and the
     * unguarded read threw "Cannot read properties of null (reading
     * 'classList')" out of updateStripValues - which runs from the
     * group-mute path, so the symptom was the rail's mute buttons
     * having stopped working. */
    if (nodes.solo && !state.pending.has(`${key}:solo`)) {
      setStripSwitch(nodes.solo, ch, "solo");
    }
    if (nodes.cue) {
      const cued = ctlValue("/controlroom/cuechan") === ch.index;
      nodes.cue.classList.toggle("is-on", cued);
      setPressed(nodes.cue, cued);
    }
    // A mono output has no knob at all, so every read of it is guarded.
    const noPan = !!nodes.pan && ch.type !== "output" && panIsMoot(ch);
    if (nodes.pan) {
      const flag = noPan ? "1" : "0";
      if (nodes.panKnob.dataset.nopan !== flag) {
        nodes.panKnob.dataset.nopan = flag;
        nodes.pan.disabled = noPan;
      }
    }
    if (noPan) setText(nodes.panLabel, "MONO");
    else if (nodes.pan && document.activeElement !== nodes.pan && !busy) {
      nodes.pan.value = pan;
      setText(nodes.panLabel, panLabel(pan));
    }
    // The knob's arc is CSS, driven from the value: a conic gradient needs
    // a turn fraction, and the pointer angle is the same number.
    setPanAngle(nodes.panKnob, pan);
  }
}

/* ---- the strips' bars and peak numbers ----
 *
 * One canvas for each row, as wide as its strips and scrolling with them. Both
 * were elements before. Every change to one made the browser paint or sort
 * its strip again, and with 134 strips the mixer ran at 20 frames a second. */
let laneGeometry = null;
let lanesDirty = true;

/* A lane's bar and peak mark, in thousandths of the ruler. */
function setLevel(nodes, i, lit, peak) {
  const q = Math.round(lit * 10);
  const p = peak === null ? -1 : Math.round(peak * 10);
  if (nodes.levels[i * 2] === q && nodes.levels[i * 2 + 1] === p) return;
  nodes.levels[i * 2] = q;
  nodes.levels[i * 2 + 1] = p;
  lanesDirty = true;
}

/* Read before the frame writes anything, so it costs no layout. */
function laneScroll() {
  return MIX_ROWS.map((row) => $(row.host)?.scrollLeft || 0);
}

function measureLanes() {
  return MIX_ROWS.map((row) => {
    const host = $(row.host);
    const strips = [...stripNodes.values()].filter((n) => n.bus === row.bus);
    if (!host || !host.clientWidth || !strips.length) return null;
    const view = host.getBoundingClientRect();
    const columns = {};
    const cells = strips.map((nodes) => {
      const x = nodes.root.offsetLeft;
      const kind = nodes.narrow ? "narrow" : "wide";
      if (!columns[kind]) {
        // Strips outside the view are not laid out inside, so measure one that is.
        const at = nodes.root.getBoundingClientRect();
        const box = nodes.meter.getBoundingClientRect();
        if (at.right > view.left && at.left < view.right && box.height) {
          const num = nodes.peakBox.getBoundingClientRect();
          columns[kind] = {
            dx: box.left - at.left, w: box.width, top: box.top - view.top, h: box.height,
            num: num.height ? { dx: num.left - at.left + 5, w: num.width - 10, h: num.height, up: box.top - num.top } : null,
          };
        }
      }
      return { nodes, x, w: nodes.root.offsetWidth, kind };
    });
    const some = columns.wide || columns.narrow;
    if (!some) return null;
    let canvas = host.querySelector("canvas.lanes");
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.className = "lanes";
      canvas.setAttribute("aria-hidden", "true");
      host.append(canvas);
    }
    const width = Math.max(...cells.map((c) => c.x + c.w));
    const dpr = Math.min(window.devicePixelRatio || 1, 16000 / width);
    // The numbers are above the bars, so y is 0 at the top of the bars.
    const up = columns.wide?.num?.up || 0;
    const tall = some.h + up;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(tall * dpr);
    canvas.style.cssText = `width:${width}px;height:${tall}px;top:${some.top - up}px`;
    const ctx = canvas.getContext("2d");
    const sy = canvas.height / tall;
    ctx.setTransform(canvas.width / width, 0, 0, sy, 0, up * sy);
    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    /* The ramp changes colour where the ruler has -20, -10, -3 and 0 dB. */
    const ramp = ctx.createLinearGradient(0, some.h - LANE_INSET, 0, LANE_INSET);
    [["--meter-low", -20], ["--meter-mid", -10], ["--meter-high", -3], ["--meter-clip", 0]]
      .forEach(([name, db]) => ramp.addColorStop(rulerPercent(db) / 100, cssVar(name, "#0ff")));
    return { ctx, cells, columns, ramp, width, h: some.h, up, view: host.clientWidth };
  });
}

/* Half the fader cap: the bar and the fader share one ruler. */
const LANE_INSET = 7;

function drawLanes(scrolled) {
  if (!laneGeometry) { laneGeometry = measureLanes(); lanesDirty = true; }
  const from = scrolled.join();
  if (!lanesDirty && drawLanes.from === from) return;
  lanesDirty = false;
  drawLanes.from = from;
  const mark = cssVar("--meter-peak", "#b388ff");
  const loop = cssVar("--warn", "#ffb020");
  const ink = cssVar("--text-dim", "#9fb0c0");
  const clip = cssVar("--meter-clip", "#ff3b30");
  laneGeometry.forEach((row, r) => {
    if (!row) return;
    const { ctx, h } = row;
    const left = scrolled[r] - row.view / 2;
    const right = scrolled[r] + row.view * 1.5;
    const travel = h - LANE_INSET * 2;
    ctx.clearRect(0, -row.up, row.width, h + row.up);
    for (const { nodes, x, w, kind } of row.cells) {
      if (x + w < left || x > right) continue;
      const column = row.columns[kind];
      if (!column) { laneGeometry = null; continue; }
      const loops = nodes.loops * 4;
      const n = nodes.lanes;
      if (column.num) {
        const each = column.num.w / n;
        const y = column.num.h / 2 - column.num.up;
        ctx.globalAlpha = 1;
        nodes.texts.forEach((text, i) => {
          if (!text) return;
          const mid = x + column.num.dx + each * (i + 0.5);
          const over = text[0] !== "-" || Number(text) >= -0.2;
          if (over) {
            ctx.fillStyle = clip;
            ctx.fillRect(mid - each / 2 + 1, y - 6.5, each - 2, 13);
          }
          ctx.fillStyle = over ? "#fff" : ink;
          ctx.fillText(text, mid, y + 0.5);
        });
      }
      const lane = Math.min(12, Math.floor((column.w - 2 - loops - (n - 1) * 2) / n));
      const x0 = Math.round(x + column.dx + (column.w - loops - n * lane - (n - 1) * 2) / 2);
      for (let i = 0; i < n + nodes.loops; i += 1) {
        const isLoop = i >= n;
        const at = isLoop ? x + column.dx + column.w - loops + (i - n) * 4 : x0 + i * (lane + 2);
        const wide = isLoop ? 3 : lane;
        const lit = (nodes.levels[i * 2] || 0) / 1000 * travel;
        if (lit > 0) {
          // Slightly see-through, so the digits show as strongly as in TotalMix.
          ctx.globalAlpha = isLoop ? 1 : 0.78;
          ctx.fillStyle = isLoop ? loop : row.ramp;
          ctx.fillRect(at, h - LANE_INSET - lit, wide, lit);
        }
        const peak = nodes.levels[i * 2 + 1];
        if (peak >= 0) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = mark;
          ctx.fillRect(at, h - LANE_INSET - peak / 1000 * travel - 1, wide, 2);
        }
      }
    }
  });
}

function paintStripMeters(now) {
  // Pure: none of the meter-face settings reach the mixer.
  if (movingStrip) laneGeometry = null;
  const scrolled = laneScroll();
  for (const [key, nodes] of stripNodes) {
    /* One value per lane, read from the group's own member keys. Reading
     * the leader's key alone and letting the painter copy it across is
     * what made a stereo pair draw two identical bars, which is exactly
     * the reading a pair exists to disprove. */
    /* The face is named rather than defaulted. meterValues already falls
     * back to "digital", so this changes nothing today - it is here so
     * that giving the mixer its own jitter delay later is one argument
     * and not a hunt for which call sites were relying on the default. */
    const values = (nodes.keys || [key]).map((k) => {
      const v = meterValues(k, "digital");
      return v.length ? Math.max(...v) : undefined;
    });
    let clipped = false;
    for (let i = 0; i < nodes.lanes; i += 1) {
      const raw = values[i];
      if (raw === undefined) { setLevel(nodes, i, 0, null); continue; }
      const db = ballistic(`strip:${key}:${i}`, raw, now);
      if (db >= -0.2) clipped = true;
      let peak = null;
      if (state.peakHold) {
        const held = deviceHold(values.length > 1 ? `${key}${i ? "R" : "L"}` : key, db)
          ?? peakFor(`${key}:${i}`, db, now);
        if (held > MIN_DB) peak = rulerPercent(held);
      }
      setLevel(nodes, i, rulerPercent(db), peak);
    }
    /* The loopback mirror, once for the strip and outside the per-lane
     * loop - a loopback-fed input usually has nothing of its own, that
     * being the point of loopback, so a lane with no reading returns
     * early and the mirror would never be drawn at all. Keyed on the
     * output so it never shares a ballistic with whatever the socket
     * itself is carrying. */
    if (nodes.loops) {
      /* Each mirror lane reads the output that matches its own strip
       * lane: in/14 mirrors out/14 and in/15 mirrors out/15, because a
       * stereo pair's loopback is two channels. Keyed on the output so
       * it never shares a ballistic with whatever the socket itself is
       * carrying - which may be live at the same time. */
      (nodes.keys || [key]).forEach((memberKey, i) => {
        if (i >= nodes.loops) return;
        const chan = state.channelsByKey?.get(memberKey);
        const outKey = chan ? `out/${chan.index}` : null;
        const lv = outKey ? meterValues(outKey, "digital") : [];
        const lraw = lv.length ? Math.max(...lv) : undefined;
        setLevel(nodes, nodes.lanes + i, lraw === undefined ? 0 : rulerPercent(ballistic(`loop:${outKey}`, lraw, now)), null);
      });
    }
    nodes.meter.classList.toggle("is-clipped", clipped);

    // One peak number per lane, as TotalMix prints them. A stereo strip
    // shows its two sides separately: the whole point of a pair on one
    // strip is being able to see the two halves differ.
    for (let i = 0; i < nodes.lanes; i += 1) {
      const db = values[i];
      const over = db !== undefined && db >= -0.2;
      if (!textFrame && !over) continue;
      const text = db === undefined ? "" : db <= -99 ? "-∞" : db.toFixed(1);
      if (nodes.texts[i] === text) continue;
      nodes.texts[i] = text;
      lanesDirty = true;
    }
  }
  drawLanes(scrolled);
}

/* Submix routing.
 *
 * In Global OSC a send is /mix/{bus}/{source}/{destination}/fader, so the
 * matrix already says which sources feed a given output pair. Selecting a
 * destination highlights exactly those strips and prints the send level on
 * each, which is how TotalMix shows a routing without opening a grid. */
/* Is this send actually feeding its destination?
 *
 * The test used to be level > -200, which let through every send sitting at
 * the bottom of TotalMix's fader. On this desk that is 52 of them at exactly
 * -65.0 dB, so most of the mixer lit up as feeding whichever submix you
 * picked and the highlight stopped meaning anything - right for the handful
 * of genuinely open sends, wrong for everything else.
 *
 * -300 is TotalMix's "off" and -65 is the fader's minimum. Both are silence;
 * only a fader somewhere above its own bottom is carrying signal. */
function sendIsOpen(send) {
  return Boolean(send) && send.level > MIN_DB;
}

/* The send a strip's fader stands for while a submix is chosen, or null
 * when the fader is the channel's own. Cached per sends frame and choice,
 * because updateStripValues asks once per strip and the matrix on a UFX+
 * is thousands of cells. */
let submixSendCache = { sends: null, destination: null, map: null };
function submixSendFor(ch) {
  if (!ch || ch.type === "output") return null;
  const destination = state.submix;
  if (destination === null || destination === undefined) return null;
  if (submixSendCache.sends !== state.sends || submixSendCache.destination !== destination) {
    submixSendCache = { sends: state.sends, destination, map: sendLookup(destination) };
  }
  return submixSendCache.map.get(ch.key)
    ?? { bus: ch.bus, source: ch.index, destination, level: MIN_DB, pan: 0, missing: true };
}

/* Copy one output's whole mix into another.
 *
 * RME agreed on their forum in 2013 that a "main out clone" was useful
 * and said they wanted to add it; TotalMix still has no way to do it,
 * and the usual answer is to drag 80 faders by hand. Nothing about it
 * is hard from here: a submix is 80 sources times fader and balpan in
 * the mirror, all of them writable, so the copy is 160 writes.
 *
 * Only fader and balpan are copied. solo is a monitoring state rather
 * than part of a mix, and groupflags is membership of a gang that
 * belongs to the channel, not to this submix - copying either would
 * carry something the person did not mean by "the same mix".
 *
 * It is one request, not 160. A round trip each is slow enough to
 * watch, and a half-copied submix nobody knows about is worse than a
 * refused one, so the server stops at the first failure and says how
 * many it had applied. */
function submixCopyWrites(from, into) {
  const writes = [];
  for (const bus of ["in", "pb"]) {
    for (let src = 0; src < 256; src += 1) {
      const head = `/mix/${bus}/${src}/`;
      for (const what of ["fader", "balpan"]) {
        const source = `${head}${from}/${what}`;
        if (!ctlHas(source)) continue;
        const target = `${head}${into}/${what}`;
        if (!ctlHas(target)) continue;
        writes.push({ address: target, value: ctlValue(source) });
      }
    }
  }
  return writes;
}

/* The pickable sources: every other output the matrix names as a
 * destination. An output that is not a destination has no mix to copy,
 * so offering it would be a click that does nothing - the same rule the
 * submix selection itself follows. */
function fillSubmixCopy(into) {
  const field = $("#submix-copy-field");
  const button = $("#submix-copy");
  const select = $("#submix-copy-src");
  const show = into !== null && into !== undefined && state.canWrite;
  if (field) field.hidden = !show;
  if (button) button.hidden = !show;
  if (!show || !select) return;
  const want = [...new Set((state.sends || []).map((x) => x.destination))]
    .filter((d) => d !== into).sort((a, b) => a - b);
  const signature = `${into}|${want.join(",")}`;
  if (select.dataset.signature === signature) return;
  select.dataset.signature = signature;
  const keep = select.value;
  // Nothing is preselected: the copy replaces a whole submix, so its source
  // has to be a choice and not whatever happened to be first.
  select.innerHTML = `<option value="">choose an output</option>` + want.map((d) => {
    const ch = state.channels.find((c) => c.type === "output" && c.index === d);
    return `<option value="${d}">${esc(ch ? ch.name : `Output ${d + 1}`)}</option>`;
  }).join("");
  select.value = keep !== "" && want.includes(Number(keep)) ? keep : "";
  if (button) button.disabled = select.value === "";
}

/* The values the last copy replaced. In memory only: it undoes a slip,
 * and after a reload the desk may have moved on. */
let submixUndo = null;

function submixUndoFor(writes) {
  return writes.map(({ address }) => ({ address, value: ctlValue(address) }));
}

function showSubmixUndo() {
  const button = $("#submix-undo");
  if (!button) return;
  button.hidden = !submixUndo;
  if (submixUndo) button.title = `Put back the sends into ${submixUndo.name}`;
}

async function undoSubmixCopy() {
  if (!submixUndo) return;
  const { writes, name } = submixUndo;
  try {
    await request("/api/totalmix/controls", { method: "POST", body: JSON.stringify({ writes }) });
    submixUndo = null;
    notify(`Put back the sends into ${name}`);
  } catch (err) {
    notify(`Undo failed: ${err.message}`, "error");
  }
  showSubmixUndo();
}

async function runSubmixCopy() {
  const into = state.submix;
  const select = $("#submix-copy-src");
  if (into === null || into === undefined || !select || select.value === "") return;
  const from = Number(select.value);
  const writes = submixCopyWrites(from, into);
  const nameOf = (d) => state.channels.find((c) => c.type === "output" && c.index === d)?.name
    || `output ${d + 1}`;
  if (!writes.length) {
    notify(`${nameOf(from)} has no sends to copy`, "error");
    return;
  }
  if (!confirm(`Replace every send into ${nameOf(into)} with ${nameOf(from)}'s?`
    + `\n\n${writes.length} values. Undo is available until this page reloads.`)) return;
  // Taken before the request, and kept if it fails: a copy that stopped
  // part way is the one that most needs putting back.
  submixUndo = { writes: submixUndoFor(writes), name: nameOf(into) };
  const button = $("#submix-copy");
  if (button) { button.disabled = true; button.textContent = "Copying..."; }
  try {
    const reply = await request("/api/totalmix/controls", {
      method: "POST", body: JSON.stringify({ writes }),
    });
    notify(`Copied ${reply.applied ?? writes.length} values from ${nameOf(from)}`);
  } catch (err) {
    notify(`Copy failed: ${err.message}`, "error");
  } finally {
    if (button) { button.disabled = false; button.textContent = "Copy into this submix"; }
  }
  showSubmixUndo();
}

/* ---- importing EQ filters ----------------------------------------------
 *
 * Reads the text REW exports as "filter settings", which Equalizer APO and
 * AutoEq write too, and fits it to a Room EQ or an ADI-2 EQ:
 *
 *   Preamp: -6.0 dB
 *   Filter  1: ON  PK       Fc    63.0 Hz   Gain  -5.0 dB  Q  4.00
 *
 * The hardware has fewer bands than those programs and only its outermost
 * ones can be shelves or cuts, so a file does not always fit. Whatever is
 * left out or limited is listed before anything is written. */
const EQ_FILTER_SHAPES = {
  PK: "peaking", PEQ: "peaking", LS: "lowshelf", LSC: "lowshelf", LSQ: "lowshelf",
  HS: "highshelf", HSC: "highshelf", HSQ: "highshelf",
  LP: "lowpass", LPQ: "lowpass", HP: "highpass", HPQ: "highpass",
};

/* REW writes numbers in the system's locale, so a comma is a decimal point
 * unless it groups thousands, which only a frequency can reach. */
function eqNumber(text, grouped) {
  let s = String(text).replace(/\s/g, "");
  if (s.includes(",") && s.includes(".")) {
    s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (grouped && /^\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, "");
  else s = s.replace(",", ".");
  return Number(s);
}

function parseEQFilters(text) {
  const out = { preamp: null, filters: [], skipped: [] };
  for (const line of String(text).split(/\r?\n/)) {
    const pre = line.match(/^\s*Preamp\s*:\s*([-+]?[\d.,]+)\s*dB/i);
    if (pre) { out.preamp = eqNumber(pre[1]); continue; }
    const m = line.match(/^\s*Filter\s*\d*\s*:\s*(ON|OFF)\s+([A-Za-z]+)(.*)$/i);
    if (!m || m[1].toUpperCase() === "OFF" || /^none$/i.test(m[2])) continue;
    const shape = EQ_FILTER_SHAPES[m[2].toUpperCase()];
    const fc = m[3].match(/Fc\s+([\d.,\s]+?)\s*(k?)Hz/i);
    const freq = fc ? eqNumber(fc[1], true) * (fc[2] ? 1000 : 1) : NaN;
    const gain = m[3].match(/Gain\s+([-+]?[\d.,]+)\s*dB/i);
    const q = m[3].match(/\bQ\s+([\d.,]+)/i);
    const bw = m[3].match(/BW\s+Oct\s+([\d.,]+)/i);
    if (!shape || !(freq > 0)) { out.skipped.push(line.trim()); continue; }
    let width = 0.7;
    if (q) width = eqNumber(q[1]);
    else if (bw) { const k = 2 ** eqNumber(bw[1]); width = Math.sqrt(k) / (k - 1); }
    out.filters.push({ shape, freq, gain: gain ? eqNumber(gain[1]) : 0, q: width });
  }
  return out;
}

const EQ_SHAPE_NAMES = {
  peaking: "peak", lowshelf: "low shelf", highshelf: "high shelf", lowpass: "low pass", highpass: "high pass",
};
const eqHz = (hz) => (hz >= 1000 ? `${+(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`);

/* Give each filter a band that can take it. Shelves and cuts go first since
 * few bands accept them; then peaks in frequency order, on fixed bands where
 * possible. With more filters than bands the smallest gains are left out. */
function fitEQFilters(filters, bands) {
  const isCut = (f) => f.shape === "lowpass" || f.shape === "highpass";
  const weight = (f) => (isCut(f) ? 1000 : Math.abs(f.gain));
  const ranked = [...filters].sort((a, b) => weight(b) - weight(a));
  const left = ranked.slice(bands.length).map((f) => ({ f, why: "no band left" }));
  const keep = ranked.slice(0, bands.length);
  const free = new Set(bands);
  const placed = new Map();
  const place = (f, order) => {
    const band = order.find((b) => free.has(b)
      && (b.shapes ? b.shapes.includes(f.shape) : f.shape === "peaking") && f.freq >= b.freq[0]);
    if (!band) { left.push({ f, why: `no free band takes a ${EQ_SHAPE_NAMES[f.shape]} at ${eqHz(f.freq)}` }); return; }
    free.delete(band);
    placed.set(band, f);
  };
  for (const f of keep.filter((x) => x.shape !== "peaking")) {
    place(f, f.shape === "lowshelf" || f.shape === "highpass" ? bands : [...bands].reverse());
  }
  const peaks = [...bands.filter((b) => !b.shapes), ...bands.filter((b) => b.shapes)];
  for (const f of keep.filter((x) => x.shape === "peaking").sort((a, b) => a.freq - b.freq)) place(f, peaks);

  const limited = [];
  const values = bands.map((band) => {
    const f = placed.get(band);
    // An unused band is made flat, or the old curve would stay under the new.
    if (!f) return { band, gain: 0, type: band.shapes ? 0 : null };
    const fit = (name, [lo, hi, step]) => {
      const v = clamp(f[name], lo, hi);
      if (v !== f[name]) limited.push(`${eqHz(f.freq)}: ${name === "q" ? "Q" : name} ${+f[name].toFixed(2)} limited to ${v}`);
      return +(Math.round(v / step) * step).toFixed(2);
    };
    return {
      band, filter: f, type: band.shapes ? band.shapes.indexOf(f.shape) : null,
      freq: fit("freq", band.freq), gain: fit("gain", band.gain), q: fit("q", band.q),
    };
  });
  return { values, left, limited };
}

/* What an import writes to. `at` names the four controls of a band. */
function roomEQTarget(prefix) {
  const ch = state.channels.find((c) => c.type === "output" && `/output/${c.index}` === prefix);
  const bands = tmixBands(prefix, 9, "roomeq").map((b) => ({
    label: b.label, at: b.addresses, shapes: ctlHas(b.addresses.type) ? bandTypeTable(Number(b.label.slice(1))).shapes : null,
    freq: [20, 20000, 1], gain: [-20, 20, 0.1], q: [0.4, 9.9, 0.1],
  }));
  return {
    name: `Room EQ of ${ch ? ch.name : prefix}`, bands,
    preamp: ctlHas(`${prefix}/gain`) ? { at: `${prefix}/gain`, range: [-24, 3] } : null,
    read: (at) => ctlValue(at),
    write: (writes) => request("/api/totalmix/controls", {
      method: "POST", body: JSON.stringify({ writes: writes.map((w) => ({ address: w.at, value: w.value })) }),
    }),
  };
}

const ADI_BAND_SHAPES = {
  1: ["peaking", "lowshelf", "highpass", "lowpass"],
  5: ["peaking", "highshelf", "lowpass"],
};

function adiEQTarget(address) {
  const params = state.adiModel?.params[String(address)] || [];
  const section = state.adiModel?.sections.find((s) => s.address === address);
  const bands = [1, 2, 3, 4, 5].map((n) => {
    const at = {};
    const range = {};
    for (const m of params.filter((p) => p.band === n)) {
      at[m.role] = m;
      range[m.role] = [m.min, m.max, m.step];
    }
    return { label: `B${n}`, at, shapes: at.type ? ADI_BAND_SHAPES[n] : null, ...range };
  }).filter((b) => b.at.gain);
  return {
    name: `ADI-2 ${section ? section.name : "EQ"}`, bands, preamp: null,
    read: (meta) => displayValue(meta),
    write: async (writes) => {
      for (const { at, value } of writes) {
        await request("/api/adi/value", {
          method: "POST", body: JSON.stringify({ address: at.address, index: at.index, value }),
        });
      }
    },
  };
}

function eqImportWrites(target, plan, preamp) {
  const writes = [];
  for (const v of plan.values) {
    if (v.type !== null) writes.push({ at: v.band.at.type, value: v.type });
    if (v.filter) {
      writes.push({ at: v.band.at.freq, value: v.freq }, { at: v.band.at.q, value: v.q });
    }
    writes.push({ at: v.band.at.gain, value: v.gain });
  }
  if (preamp !== null && target.preamp) {
    writes.push({ at: target.preamp.at, value: clamp(preamp, ...target.preamp.range) });
  }
  return writes;
}

let eqImport = null; // { target, writes, undo }

function openEQImport(target) {
  const sheet = $("#eq-import");
  if (!sheet || !target.bands.length) return;
  eqImport = { target, writes: null, undo: null };
  $("#eq-import-title").textContent = `Import into ${target.name}`;
  $("#eq-import-undo").hidden = true;
  previewEQImport();
  if (sheet.open) sheet.close();
  sheet.showModal();
}

function previewEQImport() {
  const { target } = eqImport;
  const parsed = parseEQFilters($("#eq-import-text").value);
  const out = $("#eq-import-preview");
  const apply = $("#eq-import-apply");
  eqImport.writes = null;
  apply.disabled = true;
  if (!parsed.filters.length) {
    out.innerHTML = `<p class="hint">${$("#eq-import-text").value.trim()
      ? "No filters found. Each should be a line such as: Filter 1: ON PK Fc 63 Hz Gain -5.0 dB Q 4.0"
      : `${target.bands.length} bands available.`}</p>`;
    return;
  }
  const plan = fitEQFilters(parsed.filters, target.bands);
  eqImport.writes = eqImportWrites(target, plan, parsed.preamp);
  apply.disabled = !state.canWrite;
  const rows = plan.values.map((v) => (v.filter
    ? `<tr><th>${v.band.label}</th><td>${EQ_SHAPE_NAMES[v.filter.shape]}</td><td>${eqHz(v.freq)}</td>`
      + `<td>${v.gain.toFixed(1)} dB</td><td>Q ${v.q.toFixed(1)}</td></tr>`
    : `<tr class="is-flat"><th>${v.band.label}</th><td colspan="4">flat</td></tr>`)).join("");
  const notes = [
    ...plan.left.map(({ f, why }) => `Left out ${EQ_SHAPE_NAMES[f.shape]}, ${eqHz(f.freq)}, ${f.gain} dB: ${why}`),
    ...plan.limited,
    ...parsed.skipped.map((l) => `Not supported: ${l}`),
  ];
  if (parsed.preamp !== null) {
    notes.push(target.preamp ? `Preamp ${parsed.preamp} dB goes to Volume cal.`
      : `Preamp ${parsed.preamp} dB is not applied: this EQ has no gain of its own, so lower the volume to match`);
  }
  out.innerHTML = `<table>${rows}</table>`
    + (notes.length ? `<ul>${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : "");
}

async function writeEQImport(writes, done) {
  const apply = $("#eq-import-apply");
  apply.disabled = true;
  try {
    await eqImport.target.write(writes);
    notify(done);
    return true;
  } catch (err) {
    notify(`Import failed: ${err.message}`, "error");
    return false;
  } finally {
    apply.disabled = false;
  }
}

function wireEQImport() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-eqimport]");
    if (!button) return;
    const at = button.dataset.eqimport;
    if (at !== "adi") openEQImport(roomEQTarget(at));
    else if (eqAddress() !== null) openEQImport(adiEQTarget(eqAddress()));
  });
  $("#eq-import-text")?.addEventListener("input", previewEQImport);
  $("#eq-import-file")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    $("#eq-import-text").value = await file.text();
    event.target.value = "";
    previewEQImport();
  });
  $("#eq-import-apply")?.addEventListener("click", async () => {
    if (!eqImport?.writes) return;
    const { target, writes } = eqImport;
    // Taken before writing and kept on failure: a half-written EQ is the one
    // that most needs putting back.
    eqImport.undo ||= writes.map(({ at }) => ({ at, value: target.read(at) }))
      .filter((w) => w.value !== null && w.value !== undefined);
    $("#eq-import-undo").hidden = false;
    await writeEQImport(writes, `Filters written to ${target.name}`);
  });
  $("#eq-import-undo")?.addEventListener("click", async () => {
    if (!eqImport?.undo) return;
    if (await writeEQImport(eqImport.undo, `Put back ${eqImport.target.name}`)) {
      eqImport.undo = null;
      $("#eq-import-undo").hidden = true;
    }
  });
}

/* ---- Room correction with REW --------------------------------------------
 *
 * REW measures and works out the filters, RMEdiy moves them to the Room EQ of
 * one output and shows what changed. A sweep over REW's API needs REW Pro, so
 * the user presses Measure in REW and the new measurement is picked up here.
 *
 * Nothing is written to the desk without a button press, and what was there
 * before the first write is kept in the browser until Undo. */
const ROOM_UNDO_KEY = "rmediy.roomeq.undo";
let roomCorr = null;

const roomUndoAll = () => {
  try { return JSON.parse(localStorage.getItem(ROOM_UNDO_KEY)) || {}; } catch { return {}; }
};

function setRoomUndo(prefix, writes) {
  const all = roomUndoAll();
  if (writes) all[prefix] = writes; else delete all[prefix];
  localStorage.setItem(ROOM_UNDO_KEY, JSON.stringify(all));
}

/* Everything a correction may touch, as it is now. */
function roomEQNow(target, enable) {
  const at = target.bands.flatMap((b) => [b.at.type, b.at.freq, b.at.q, b.at.gain]);
  return [...at, enable].map((a) => ({ at: a, value: ctlValue(a) })).filter((w) => w.value !== null);
}

const REW_SHAPES = { PK: "peaking", LS: "lowshelf", HS: "highshelf" };

/* REW's filters on TotalMix's bands, with the Room EQ switched on last. */
function roomCorrPlan(target, enable, filters) {
  const usable = filters.filter((f) => REW_SHAPES[f.type] && f.frequency > 0);
  const plan = fitEQFilters(usable.map((f) => ({
    shape: REW_SHAPES[f.type], freq: f.frequency, gain: f.gaindB || 0, q: f.q || 0.7,
  })), target.bands);
  const notes = [
    ...filters.filter((f) => !usable.includes(f)).map((f) => `Left out: RMEdiy cannot write REW's ${f.type} filter`),
    ...plan.left.map(({ f, why }) => `Left out ${EQ_SHAPE_NAMES[f.shape]} at ${eqHz(f.freq)}: ${why}`),
    ...plan.limited,
  ];
  return { plan, notes, writes: [...eqImportWrites(target, plan, null), { at: enable, value: 1 }] };
}

const curveAt = (curve, hz) => {
  const i = Math.log2(hz / curve.start) * curve.ppo;
  const lo = Math.floor(i);
  if (lo < 0 || lo + 1 >= curve.db.length) return null;
  return curve.db[lo] + (curve.db[lo + 1] - curve.db[lo]) * (i - lo);
};

/* How far a response is from the target over a range, in dB: the average (RMS)
 * and the highest peak above it. Both, because a deep dip cannot be filled and
 * can hide in the average that every peak is gone. */
function curveMiss(curve, target, from, to) {
  let sum = 0;
  let n = 0;
  let peak = -Infinity;
  for (let hz = from; hz <= to; hz *= 2 ** (1 / 48)) {
    const a = curveAt(curve, hz);
    const b = curveAt(target, hz);
    if (a === null || b === null) continue;
    sum += (a - b) ** 2;
    peak = Math.max(peak, a - b);
    n += 1;
  }
  return n ? { average: Math.sqrt(sum / n), peak } : null;
}

/* ---- getting ready to measure ----
 *
 * REW gets its own playback pair, routed to the one speaker and nowhere else.
 * Which Windows device is which pair is read from the names: "Analog (11+12)"
 * is the playback whose name ends in 11/12 at index 10. Where no pair matches
 * both ways, the user routes REW by hand. */
const isMeasureMic = (name) => /umik|minidsp|dayton|omnimic|umm-?6/i.test(name) && !name.startsWith("EXCL:");

function roomPlayback(outputs) {
  const pairs = [];
  for (const device of outputs) {
    const m = device.match(/^Analog \((\d+)\+(\d+)\) \(RME (?!ADI)/);
    if (!m || outputs.filter((d) => d === device).length !== 1) continue;
    const index = Number(m[1]) - 1;
    const ch = state.channels.find((c) => c.type === "playback" && c.index === index);
    if (ch && ch.name.endsWith(` ${m[1]}/${m[2]}`)) pairs.push({ device, index, name: ch.name, key: ch.key });
  }
  // The last pair is the least likely to be in use; one with sound on it is not free.
  return pairs.reverse().find((p) => (state.meters[p.key] ?? -120) < -90) || null;
}

/* The server routes the pair, keeps what was there, and puts it back when this
 * window closes or the page goes away. */
async function roomPrepare(rc) {
  const audio = rc.audio;
  if (audio.level_unit !== "dBFS") throw new Error("set REW's sweep level to dBFS in its Measure window");
  const want = { input: $("#room-corr-mic").value, cal: $("#room-corr-cal").value };
  const playback = roomPlayback(audio.outputs);
  if (playback) {
    want.output = playback.device;
    // One side only: a mono speaker would get the sum of both.
    want.channel = rc.prefix === rc.enable.replace(/\/roomeq\/enable$/, "") ? "L" : "R";
  }
  const level = clamp(Number($("#room-corr-level").value) || 0, -60, 0);
  const send = clamp(Math.round((level - audio.level) * 10) / 10, -60, 0);
  rc.ready = "";
  const got = await request("/api/rew/session", {
    method: "POST",
    body: JSON.stringify({ enable: rc.enable, playback: playback ? playback.index : -1, send, audio: want }),
  });
  rc.prepared = true;
  rc.eqWasOn = got.eq_was_on;
  const real = +(audio.level + send).toFixed(1);
  rc.ready = !playback ? "REW is set up. Route its sound to this speaker in TotalMix, then press Measure in REW."
    : `Ready. REW plays through ${playback.name} to this speaker${got.also.length
      ? ` and to ${got.also.join(", ")}, which TotalMix has linked to it,` : " only,"} at ${real} dBFS`
      + `${Math.abs(real - level) > 0.05 ? ", as near as REW's own level allows" : ""}. Press Measure in REW.`;
}

async function roomPutBack(rc) {
  await request("/api/rew/session", { method: "DELETE" });
  if (rc) { rc.prepared = false; rc.ready = ""; }
}

const roomKeep = (rc) => request("/api/rew/session", { method: "PUT", body: JSON.stringify({ corrected: rc.written }) });

async function loadRoomAudio(rc) {
  try { rc.audio = await request("/api/rew/audio"); rc.audioError = ""; } catch (err) { rc.audio = null; rc.audioError = err.message; }
  if (rc !== roomCorr || !rc.audio) return;
  const fill = (id, list, chosen, none) => {
    const html = (chosen ? "" : `<option value="">${none}</option>`)
      + list.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    const el = $(id);
    if (el._html === html) return;
    const keep = el.value;
    el.innerHTML = html; el._html = html;
    el.value = keep && list.includes(keep) ? keep : chosen;
  };
  const inputs = rc.audio.inputs.filter((n) => !n.startsWith("EXCL:"));
  fill("#room-corr-mic", inputs, inputs.find(isMeasureMic) || "", "choose the microphone");
  const cals = [...rc.audio.calibrations].sort((a, b) => a.length - b.length);
  fill("#room-corr-cal", cals, cals.find((n) => !/90deg/i.test(n)) || "", "none found, load it in REW");
}

function openRoomCorr(prefix, enable) {
  const sheet = $("#room-corr");
  const target = roomEQTarget(prefix);
  if (!sheet || !target.bands.length) return;
  clearInterval(roomCorr?.timer);
  roomCorr = {
    prefix, enable, target, rew: null, seen: null, busy: false,
    before: "", after: "", written: false, result: null, plan: null, afterCurve: null, room: null,
    audio: null, audioError: "", ready: "", prepared: false, eqWasOn: false,
  };
  $("#room-corr-title").textContent = `Room correction of ${target.name.replace(/^Room EQ of /, "")}`;
  $("#room-corr-room").checked = false;
  // Below its own low cut a speaker is meant to be quiet, not corrected.
  const strip = enable.replace(/\/roomeq\/enable$/, "");
  $("#room-corr-from").value = ctlOn(`${strip}/lowcut/enable`)
    ? Math.max(30, Math.round(ctlValue(`${strip}/lowcut/freq`) ?? 30)) : 30;
  if (sheet.open) sheet.close();
  sheet.showModal();
  paintRoomCorr();
  pollRoomCorr();
  roomCorr.timer = setInterval(pollRoomCorr, 1500);
}

async function pollRoomCorr() {
  const rc = roomCorr;
  if (!rc || rc.polling) return;
  rc.polling = true;
  try {
    rc.rew = await request("/api/rew");
  } catch (err) {
    rc.rew = { available: false, reason: err.message };
  } finally {
    rc.polling = false;
  }
  if (rc !== roomCorr) return;
  if (rc.prepared && !rc.busy) {
    const still = await roomKeep(rc).catch(() => null);
    if (still && !still.active && !rc.busy) { rc.prepared = false; rc.ready = ""; }
    if (rc !== roomCorr) return;
  }
  if (rc.rew.available) {
    const ids = rc.rew.measurements.map((m) => m.uuid);
    const fresh = rc.seen ? ids.filter((id) => !rc.seen.includes(id)).pop() : null;
    rc.seen = ids;
    for (const slot of ["before", "after"]) if (rc[slot] && !ids.includes(rc[slot])) setRoomMeasurement(slot, "");
    // A new sweep belongs to the step the user is on.
    if (fresh) {
      setRoomMeasurement(rc.written ? "after" : "before", fresh);
      if (!rc.written) roomTask("The calculation", roomCalculate);
    }
    // A microphone plugged in later shows up here.
    if (!rc.audio || !rc.audio.inputs.some(isMeasureMic)) await loadRoomAudio(rc);
    if (rc !== roomCorr) return;
  }
  paintRoomCorr();
}

function setRoomMeasurement(slot, id) {
  const rc = roomCorr;
  if (rc[slot] === id) return;
  rc[slot] = id;
  if (slot === "before") {
    rc.result = null; rc.plan = null;
    if (id) loadRoomCurve(id, "measured").then((c) => { if (rc.before === id) { rc.beforeCurve = c; paintRoomCorr(); } });
    else rc.beforeCurve = null;
  } else {
    rc.afterCurve = null;
    if (id) loadRoomCurve(id, "measured").then((c) => { if (rc.after === id) { rc.afterCurve = c; paintRoomCorr(); } });
  }
}

async function loadRoomCurve(id, kind) {
  try { return await request(`/api/rew/measurements/${id}/${kind}`); } catch (err) {
    notify(`Reading the measurement failed: ${err.message}`, "error");
    return null;
  }
}

const roomRange = () => ({
  from: Math.round(Number($("#room-corr-from").value)),
  to: Math.round(Number($("#room-corr-to").value)),
  boost: Math.round(Number($("#room-corr-boost").value)),
});

async function roomTask(what, run) {
  const rc = roomCorr;
  if (!rc || rc.busy) return;
  rc.busy = true;
  paintRoomCorr();
  try { await run(rc); } catch (err) { notify(`${what} failed: ${err.message}`, "error"); } finally {
    rc.busy = false;
    if (rc === roomCorr) paintRoomCorr();
  }
}

/* The first write keeps what was there; later ones must not replace it. */
async function roomWrite(rc, writes) {
  if (!roomUndoAll()[rc.prefix]) {
    // Prepare may have switched the Room EQ off; it was on before that.
    setRoomUndo(rc.prefix, roomEQNow(rc.target, rc.enable)
      .map((w) => (rc.eqWasOn && w.at === rc.enable ? { at: w.at, value: 1 } : w)));
  }
  await rc.target.write(writes);
}

/* Outputs with a signal, so a sweep that reaches the wrong speaker shows. */
function roomPlaying() {
  return state.channels.filter((c) => c.type === "output" && (state.meters[c.key] ?? -120) > -60).map((c) => c.name);
}

function paintRoomCorr() {
  const rc = roomCorr;
  if (!rc || !$("#room-corr")?.open) return;
  const rew = rc.rew;
  const up = Boolean(rew?.available);
  const say = (id, text) => { const el = $(id); if (el.textContent !== text) el.textContent = text; };
  say("#room-corr-status", !rew ? "Looking for REW" : !up ? rew.reason
    : [rew.version, `input: ${rew.input || "not reported"}`,
      rew.calibration ? `calibration: ${rew.calibration.split(/[\\/]/).pop()}` : "no microphone calibration file loaded"].join(" · "));
  $("#room-corr-status").dataset.warn = rew && (!up || !rew.calibration) ? "1" : "0";

  const on = ctlOn(rc.enable);
  const mic = $("#room-corr-mic").value;
  $("#room-corr-prepare").disabled = !rc.audio || !mic || rc.busy || !state.canWrite;
  $("#room-corr-putback").hidden = !(rc.prepared || rew?.prepared);
  $("#room-corr-putback").disabled = rc.busy || !state.canWrite;
  const strip = rc.enable.replace(/\/roomeq\/enable$/, "");
  say("#room-corr-ready", rc.audioError || (ctlOn(`${strip}/mute`) ? "This output is muted in TotalMix, so a sweep would be silent."
    : rc.ready || (rc.audio && !mic ? "REW lists no measurement microphone. Plug it in; if it does not appear, restart REW." : "")));
  say("#room-corr-eq", on ? "Room EQ is on" : "Room EQ is off");
  const playing = roomPlaying();
  say("#room-corr-playing", playing.length ? `Outputs with a signal now: ${playing.join(", ")}` : "No output has a signal now");

  const list = up ? rew.measurements : [];
  for (const slot of ["before", "after"]) {
    const select = $(`#room-corr-${slot}`);
    const html = `<option value="">${list.length ? "choose a measurement" : "no measurements in REW"}</option>`
      + list.map((m) => `<option value="${esc(m.uuid)}">${esc(`${m.index}: ${m.title}`)}</option>`).join("");
    if (select._html !== html) { select.innerHTML = html; select._html = html; }
    if (select.value !== rc[slot]) select.value = rc[slot];
    select.disabled = !list.length;
  }
  $("#room-corr-calc").disabled = !rc.before || rc.busy || !state.canWrite;
  say("#room-corr-calc", rc.busy ? "Working" : "Calculate");
  $("#room-corr-write").disabled = !rc.plan || rc.busy || !state.canWrite;
  $("#room-corr-undo").hidden = !roomUndoAll()[rc.prefix];
  $("#room-corr-undo").disabled = rc.busy || !state.canWrite;

  const out = $("#room-corr-filters");
  const html = !rc.plan ? "" : `<table>${rc.plan.plan.values.filter((v) => v.filter).map((v) => `<tr><th>${v.band.label}</th>`
    + `<td>${EQ_SHAPE_NAMES[v.filter.shape]}</td><td>${eqHz(v.freq)}</td><td>${v.gain.toFixed(1)} dB</td>`
    + `<td>Q ${v.q.toFixed(1)}</td></tr>`).join("") || "<tr><td>REW found nothing to correct in this range</td></tr>"}</table>`
    + (rc.plan.notes.length ? `<ul>${rc.plan.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : "");
  if (out._html !== html) { out.innerHTML = html; out._html = html; }

  const { from, to } = rc.range || roomRange();
  const miss = (label, c) => {
    const v = c && rc.result ? curveMiss(c, rc.result.target, from, to) : null;
    return v && `${label} ${v.average.toFixed(1)} dB, highest peak ${v.peak >= 0 ? "+" : ""}${v.peak.toFixed(1)}`;
  };
  const parts = [miss("before", rc.beforeCurve), miss("predicted", rc.result?.predicted), miss("measured after", rc.afterCurve)].filter(Boolean);
  say("#room-corr-result", parts.length ? `Average distance from the target, ${from} to ${to} Hz: ${parts.join(" · ")}` : "");
  drawRoomCorr();
}

function roomTraces(rc) {
  const traces = [
    { name: "target", curve: rc.result?.target, colour: "--text-dim", width: 1 },
    { name: "before", curve: rc.beforeCurve, colour: "--warn", width: 1.5 },
    { name: "predicted", curve: rc.result?.predicted, colour: "--neon-2", width: 1.5 },
    { name: "after", curve: rc.afterCurve, colour: "--neon", width: 2 },
  ];
  if (rc.room) {
    // The simulator knows the room, not the volume, so it is moved to the
    // measured level and only its shape is compared.
    const base = rc.beforeCurve || rc.result?.target;
    const mean = (c) => { let s = 0; let n = 0; for (let hz = 30; hz <= 200; hz *= 1.03) { const v = curveAt(c, hz); if (v !== null) { s += v; n += 1; } } return n ? s / n : 0; };
    const shift = base ? mean(base) - mean(rc.room) : 0;
    traces.unshift({ name: "room simulator", curve: { ...rc.room, db: rc.room.db.map((v) => v + shift) }, colour: "--ok", width: 1 });
  }
  return traces.filter((t) => t.curve?.db.length);
}

function drawRoomCorr() {
  const canvas = $("#room-corr-graph");
  const rc = roomCorr;
  if (!canvas || !rc) return;
  const w = Math.max(80, canvas.parentElement.clientWidth);
  const h = 230;
  const ctx = hidpi(canvas, w, h);
  const t = theme();
  ctx.clearRect(0, 0, w, h);
  ctx.font = `9px ${CANVAS_FONT}`;
  const traces = roomTraces(rc);
  const bottom = h - 14;
  const top = 16;
  // 50 dB in view, placed on the loudest part of what is drawn.
  let peak = -Infinity;
  for (const tr of traces) for (let hz = 20; hz < 20000; hz *= 1.05) peak = Math.max(peak, curveAt(tr.curve, hz) ?? -Infinity);
  const hi = Number.isFinite(peak) ? Math.ceil((peak + 3) / 10) * 10 : 100;
  const y = (db) => top + ((hi - db) / 50) * (bottom - top);
  const { from, to } = rc.range || roomRange();
  if (from < to) {
    ctx.fillStyle = t["--line"];
    ctx.globalAlpha = 0.25;
    ctx.fillRect(hzToX(from, w), top, hzToX(to, w) - hzToX(from, w), bottom - top);
    ctx.globalAlpha = 1;
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = t["--line"];
  ctx.fillStyle = t["--text-dim"];
  for (const hz of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    const x = hzToX(hz, w);
    ctx.globalAlpha = 0.4;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.globalAlpha = 1;
    const label = formatHz(hz);
    const half = ctx.measureText(label).width / 2;
    ctx.textAlign = "center";
    ctx.fillText(label, clamp(x, half + 1, w - half - 1), h - 3);
  }
  ctx.textAlign = "left";
  for (let db = hi; db >= hi - 50; db -= 10) {
    ctx.globalAlpha = 0.4;
    ctx.beginPath(); ctx.moveTo(0, y(db)); ctx.lineTo(w, y(db)); ctx.stroke();
    ctx.globalAlpha = 1;
    if (traces.length && db > hi - 50 && db < hi) ctx.fillText(`${db} dB`, 3, y(db) - 2);
  }
  if (!traces.length) {
    ctx.textAlign = "center";
    ctx.fillText("Measure in REW and the response appears here", w / 2, h / 2);
    return;
  }
  let lx = 3;
  for (const tr of traces) {
    ctx.save();
    ctx.beginPath(); ctx.rect(0, top, w, bottom - top); ctx.clip();
    ctx.strokeStyle = t[tr.colour];
    ctx.lineWidth = tr.width;
    ctx.beginPath();
    let open = false;
    for (let x = 0; x <= w; x += 1) {
      const v = curveAt(tr.curve, xToHz(x, w));
      if (v === null) { open = false; continue; }
      if (open) ctx.lineTo(x, y(v)); else ctx.moveTo(x, y(v));
      open = true;
    }
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = t[tr.colour];
    ctx.fillRect(lx, 5, 10, 3);
    ctx.fillText(tr.name, lx + 14, 10);
    lx += ctx.measureText(tr.name).width + 28;
  }
}

async function roomCalculate(rc) {
  const range = roomRange();
  const id = rc.before;
  const result = await request(`/api/rew/measurements/${id}/correct`, { method: "POST", body: JSON.stringify(range) });
  if (rc.before !== id) return;
  rc.range = range;
  rc.result = result;
  rc.beforeCurve = result.measured;
  rc.plan = roomCorrPlan(rc.target, rc.enable, result.filters);
}

function wireRoomCorr() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-roomcorr]");
    if (button) openRoomCorr(button.dataset.roomcorr, button.dataset.enable);
  });
  const sheet = $("#room-corr");
  if (!sheet) return;
  sheet.addEventListener("close", () => {
    if (sheet.open) return; // closed and opened again for another speaker
    clearInterval(roomCorr?.timer);
    const rc = roomCorr;
    roomCorr = null;
    if (!rc || !(rc.prepared || rc.busy || rc.rew?.prepared)) return;
    roomPutBack(null).then(() => notify("The routing is as it was"))
      .catch((err) => notify(`The routing could not be put back yet: ${err.message}. RMEdiy keeps trying`, "error"));
  });
  // A page that is reloaded or closed; the server notices by itself, but later.
  window.addEventListener("pagehide", () => {
    if (roomCorr && (roomCorr.prepared || roomCorr.busy)) request("/api/rew/session", { method: "DELETE", keepalive: true }).catch(() => {});
  });
  // Enter in a number field would press the first button, which is Close.
  sheet.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.tagName === "INPUT") e.preventDefault(); });
  for (const slot of ["before", "after"]) {
    $(`#room-corr-${slot}`).addEventListener("change", (e) => { setRoomMeasurement(slot, e.target.value); paintRoomCorr(); });
  }
  $("#room-corr-prepare").addEventListener("click", () => roomTask("Preparing", roomPrepare));
  $("#room-corr-putback").addEventListener("click", () => roomTask("Putting the routing back", roomPutBack));
  $("#room-corr-calc").addEventListener("click", () => roomTask("The calculation", roomCalculate));
  $("#room-corr-write").addEventListener("click", () => roomTask("Writing", async (rc) => {
    await roomWrite(rc, rc.plan.writes);
    rc.written = true;
    if (rc.prepared) await roomKeep(rc);
    notify(`Written to ${rc.target.name}. Measure again in REW to check it`);
  }));
  $("#room-corr-undo").addEventListener("click", () => roomTask("Undo", async (rc) => {
    await rc.target.write(roomUndoAll()[rc.prefix]);
    setRoomUndo(rc.prefix, null);
    rc.written = false;
    if (rc.prepared) await roomKeep(rc);
    notify(`Put back ${rc.target.name}`);
  }));
  $("#room-corr-room").addEventListener("change", (e) => roomTask("Reading the room simulator", async (rc) => {
    rc.room = e.target.checked ? await request("/api/rew/room") : null;
  }));
  window.addEventListener("resize", () => { if (sheet.open) drawRoomCorr(); });
}

/* ---- ADI-2 backup and restore -------------------------------------------
 *
 * The unit keeps its settings in itself and offers no way to get them out.
 * A backup is every parameter it reports, in display units, with names so
 * the file can be read. Restoring writes only what differs. */
const ADI_BACKUP_FORMAT = "rmediy-adi2-settings";
const ADI_LEVEL_NAMES = ["Volume", "Mute", "Dim"];

function adiParams() {
  return Object.values(state.adiModel?.params || {}).flat();
}

function adiSectionName(address) {
  return state.adiModel?.sections.find((s) => s.address === address)?.name || `Address ${address}`;
}

function adiValueText(meta, value) {
  if (value === undefined) return "not reported";
  if (meta.options?.length) return meta.options[value] ?? String(value);
  if (meta.kind === "toggle") return value ? "on" : "off";
  return `${+Number(value).toFixed(2)}${meta.unit ? ` ${meta.unit}` : ""}`;
}

function adiBackupData() {
  const settings = [];
  for (const meta of adiParams()) {
    const value = displayValue(meta);
    if (value === undefined) continue;
    settings.push({
      section: adiSectionName(meta.address), name: meta.name, value, reads: adiValueText(meta, value),
      address: meta.address, index: meta.index,
    });
  }
  return { format: ADI_BACKUP_FORMAT, version: 1, device: state.adiModel?.device, saved: new Date().toISOString(), settings };
}

/* What restoring would change. Throws, in words for the user, on a file that
 * cannot be used: the lists behind the numbers differ between models, so a
 * backup only goes back to the model it came from. */
function adiRestorePlan(text, withLevels) {
  let file;
  try { file = JSON.parse(text); } catch { throw new Error("This is not a backup file."); }
  if (file?.format !== ADI_BACKUP_FORMAT || !Array.isArray(file.settings)) throw new Error("This is not an ADI-2 backup.");
  if (file.version !== 1) throw new Error("This backup was made by a newer RMEdiy.");
  if (file.device !== state.adiModel?.device) {
    throw new Error(`This backup is from ${file.device || "another model"}, and ${state.adiModel?.device || "no ADI-2"} is connected.`);
  }
  const known = new Map(adiParams().map((m) => [`${m.address}.${m.index}`, m]));
  const changes = [];
  const skipped = [];
  for (const s of file.settings) {
    const meta = known.get(`${s.address}.${s.index}`);
    const value = Number(s.value);
    const now = meta && displayValue(meta);
    if (!meta || typeof s.value !== "number" || !(value >= meta.min && value <= meta.max)) {
      skipped.push(`${s.section} ${s.name}: not a setting this unit accepts`);
      continue;
    }
    // The bands are restored one by one. Selecting a preset would load it
    // over them.
    if (meta.name === "EQ Preset Select") continue;
    if (now === undefined) { skipped.push(`${s.section} ${s.name}: not reported by the unit now`); continue; }
    if (Math.abs(now - value) < 1e-6) continue;
    if (!withLevels && ADI_LEVEL_NAMES.includes(meta.name)) {
      skipped.push(`${s.section} ${s.name}: left at ${adiValueText(meta, now)}`);
      continue;
    }
    changes.push({ meta, from: now, value });
  }
  // The device's own settings first: Basic Mode decides what the rest mean.
  // Volume last, so it lands after the reference level it is relative to.
  const rank = ({ meta }) => (meta.address === 12 ? 0 : ADI_LEVEL_NAMES.includes(meta.name) ? 2 : 1);
  changes.sort((a, b) => rank(a) - rank(b));
  return { changes, skipped, saved: file.saved };
}

async function writeADISettings(changes) {
  for (const { meta, value } of changes) {
    await request("/api/adi/value", {
      method: "POST", body: JSON.stringify({ address: meta.address, index: meta.index, value }),
    });
  }
}

let adiRestore = { text: null, plan: null, undo: null };

function previewADIRestore() {
  const out = $("#adi-restore-preview");
  const apply = $("#adi-restore-apply");
  adiRestore.plan = null;
  apply.disabled = true;
  if (adiRestore.text === null) {
    out.innerHTML = `<p class="hint">Open a backup to see what it would change. Nothing is written until you press Restore.</p>`;
    return;
  }
  let plan;
  try { plan = adiRestorePlan(adiRestore.text, $("#adi-restore-levels").checked); } catch (err) {
    out.innerHTML = `<p class="hint">${esc(err.message)}</p>`;
    return;
  }
  adiRestore.plan = plan;
  apply.disabled = !plan.changes.length || !state.canWrite;
  const rows = plan.changes.map(({ meta, from, value }) => `<tr><td>${esc(adiSectionName(meta.address))}</td>`
    + `<td>${esc(meta.name)}</td><td>${esc(adiValueText(meta, from))}</td><td>${esc(adiValueText(meta, value))}</td></tr>`).join("");
  out.innerHTML = (rows ? `<table><tr><th>Section</th><th>Setting</th><th>Now</th><th>Backup</th></tr>${rows}</table>`
    : `<p class="hint">The ADI-2 already matches this backup.</p>`)
    + (plan.skipped.length ? `<ul>${plan.skipped.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "");
}

async function runADIRestore(changes, done) {
  const apply = $("#adi-restore-apply");
  apply.disabled = true;
  try {
    await writeADISettings(changes);
    notify(done);
    /* The unit does not confirm a write, and the server shows a written value
     * until the next poll. So read it all back after one and compare. */
    setTimeout(() => {
      const missed = changes.filter(({ meta, value }) => Math.abs((displayValue(meta) ?? NaN) - value) > 1e-6);
      if (missed.length) {
        notify(`The ADI-2 did not take ${missed.length}: ${missed.slice(0, 3).map((c) => c.meta.name).join(", ")}`, "error");
      }
      if ($("#adi-restore-sheet").open) previewADIRestore();
    }, 12000);
    return true;
  } catch (err) {
    notify(`Restore stopped: ${err.message}`, "error");
    return false;
  }
}

function wireADIBackup() {
  $("#adi-backup")?.addEventListener("click", () => {
    const data = adiBackupData();
    if (!data.settings.length) { notify("The ADI-2 has not reported its settings yet", "error"); return; }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    link.download = `adi-2-${data.saved.slice(0, 16).replace(/[T:]/g, "-")}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    notify(`Saved ${data.settings.length} settings`);
  });
  $("#adi-restore")?.addEventListener("click", () => {
    adiRestore = { text: null, plan: null, undo: null };
    $("#adi-restore-file").value = "";
    $("#adi-restore-undo").hidden = true;
    previewADIRestore();
    const sheet = $("#adi-restore-sheet");
    if (sheet.open) sheet.close();
    sheet.showModal();
  });
  $("#adi-restore-file")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    adiRestore.text = await file.text();
    previewADIRestore();
  });
  $("#adi-restore-levels")?.addEventListener("change", previewADIRestore);
  $("#adi-restore-apply")?.addEventListener("click", () => {
    const { plan } = adiRestore;
    if (!plan?.changes.length) return;
    adiRestore.undo = plan.changes.map(({ meta, from, value }) => ({ meta, from: value, value: from }));
    $("#adi-restore-undo").hidden = false;
    runADIRestore(plan.changes, `Wrote ${plan.changes.length} settings`);
  });
  $("#adi-restore-undo")?.addEventListener("click", async () => {
    if (adiRestore.undo && await runADIRestore(adiRestore.undo, "Put the previous settings back")) {
      adiRestore.undo = null;
      $("#adi-restore-undo").hidden = true;
    }
  });
}

function sendLookup(destination) {
  const map = new Map();
  for (const send of state.sends || []) {
    if (send.destination !== destination) continue;
    map.set(`${send.bus}/${send.source}`, send);
  }
  return map;
}

/* Which outputs the device actually reports as submix destinations.
 *
 * Previously this filled a dropdown. The dropdown is gone - you pick a
 * submix by clicking an output - so this marks the outputs that *can* be
 * picked, and leaves the rest looking inert, which is more honest than
 * offering a click that does nothing. */
function buildSubmixOptions() {
  const destinations = new Set((state.sends || []).map((s) => s.destination));
  for (const [key, nodes] of stripNodes) {
    if (nodes.root.dataset.bus !== "output") continue;
    const index = state.channelsByKey.get(key)?.index;
    nodes.root.dataset.submixable = destinations.has(index) ? "1" : "0";
  }
  // If the chosen submix has gone away, stop pretending it is selected.
  if (state.submix !== null && state.submix !== undefined && destinations.size
      && !destinations.has(state.submix)) {
    state.submix = null;
  }
  applySubmixHighlight();
}

/* Selecting a submix means clicking an output.
 *
 * This used to be a dropdown in the toolbar with the highlight applied to
 * every strip at once, including the outputs - which is not how TotalMix
 * works and does not read as anything. In TotalMix you click an output and
 * the two rows above it show what they are sending into it; the output you
 * picked is the one that looks selected, and the others are simply other
 * outputs, not unrouted sources. */
function applySubmixHighlight() {
  const rows = $("#mix-rows");
  const chosen = state.submix;
  const active = chosen !== null && chosen !== undefined;
  if (rows) {
    rows.dataset.submix = active && meterOpts.mixerFeeds !== "off" ? "1" : "0";
    rows.dataset.feeds = meterOpts.mixerFeeds;
  }

  const clear = $("#submix-clear");
  if (clear) clear.hidden = !active;
  fillSubmixCopy(active ? chosen : null);

  const sends = active ? sendLookup(chosen) : new Map();
  const chosenKey = active
    ? (state.channels.find((c) => c.type === "output" && c.index === chosen)?.key ?? null)
    : null;

  const hint = $("#submix-hint");
  if (hint) {
    const name = chosenKey ? state.channelsByKey.get(chosenKey)?.name : null;
    hint.textContent = active
      ? `faders show and set the sends into ${name || `output ${chosen}`}`
      : "click an output to show and set what feeds it";
  }

  for (const [key, nodes] of stripNodes) {
    const isOutput = nodes.root.dataset.bus === "output";
    if (nodes.send && !isOutput) nodes.send.dataset.none = active ? "" : "1";
    if (isOutput) {
      // An output is never "routed into the submix" - it *is* the submix, or
      // it is one of the others.
      nodes.root.dataset.routed = "0";
      nodes.root.dataset.selected = key === chosenKey ? "1" : "0";
      /* An output is the destination, so it says so rather than
         printing a dash that reads as "nothing here". */
      if (nodes.send) nodes.send.textContent = key === chosenKey ? "submix" : "out";
      continue;
    }
    nodes.root.dataset.selected = "0";
    const send = active ? sends.get(key) : undefined;
    // A send at the floor is routed but closed; treat it as not feeding.
    const routed = sendIsOpen(send);
    nodes.root.dataset.routed = routed ? "1" : "0";
    /* The foot names the destination this fader is writing, which is
     * the fact that changes underneath you: the same strip at the same
     * position is a different send depending on which output is
     * selected, and nothing else on the strip said which. It had
     * printed the send's level, which the readout above it already
     * carries once a submix is chosen - and "--" otherwise, on every
     * strip, which is no information at all. */
    if (nodes.send) {
      const dest = state.submix;
      if (dest === null || dest === undefined) {
        nodes.send.textContent = "main";
        nodes.send.title = "No submix is selected - the fader writes the"
          + " main destination";
      } else {
        const name = outputNameAt(dest) || `Out ${dest + 1}`;
        nodes.send.textContent = shortDest(name);
        nodes.send.title = routed
          ? `Sending ${send.level.toFixed(1)} dB into ${name}`
          : `Not feeding ${name} - this send is closed`;
      }
    }
  }
  updateStripValues();
}

/* Clicking an output selects it; clicking the selected one clears it. */
function selectSubmix(index) {
  state.submix = state.submix === index ? null : index;
  if (meterOpts.mixerFeeds === "only") buildStrips();
  applySubmixHighlight();
}

/* -------------------------------------------------------- meter bridge */

function bridgeChannels() {
  return state.channels.filter((ch) => {
    if (state.meterBus !== "all" && ch.type !== state.meterBus) return false;
    if (state.hideIdle && !meterValues(ch.key).length) return false;
    return true;
  });
}

let bridgeHeight = 0;   // measured once per layout, see invalidateWidths
function paintBridge(now) {
  const canvas = $("#bridge");
  const channels = bridgeChannels();
  const wide = hostWidth(canvas, 800) - 20;
  const slot = Math.max(22, Math.min(60, (wide - 34) / Math.max(1, channels.length)));
  const cssW = Math.max(wide, channels.length * slot + 34);
  if (!bridgeHeight) {
    const above = canvas.getBoundingClientRect().top + (window.scrollY || 0);
    bridgeHeight = clamp(window.innerHeight - above - 36, 320, 900) || 360;
  }
  const cssH = bridgeHeight;
  const ctx = hidpi(canvas, cssW, cssH);
  const t = theme();
  const colour = (n) => t[n] || "#888";
  ctx.clearRect(0, 0, cssW, cssH);

  const top = 12;
  const bottom = cssH - 92;   // room for a rotated name
  const height = bottom - top;
  const floor = meterFloor(now);

  ctx.font = `11px ${CANVAS_FONT}`;
  ctx.strokeStyle = colour("--line");
  ctx.fillStyle = colour("--text-faint");
  const marks = floor >= 90 ? [0, -12, -24, -36, -48, -60, -72, -84]
    : floor >= 60 ? [0, -6, -12, -18, -24, -30, -40, -50, -60]
      : [0, -3, -6, -9, -12, -18, -24, -30, -40];
  for (const db of marks) {
    if (-db > floor) continue;
    const y = top + height - (meterPercent(db, floor) / 100) * height;
    ctx.globalAlpha = db === 0 ? 0.8 : 0.35;
    ctx.beginPath(); ctx.moveTo(30, y); ctx.lineTo(cssW, y); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
    ctx.fillText(String(db), 2, y + 4);
  }

  if (!channels.length) {
    ctx.fillStyle = colour("--text-faint");
    ctx.textAlign = "center";
    ctx.fillText("no channels reporting", cssW / 2, cssH / 2);
    return;
  }

  const barWidth = Math.min(34, slot - 7);
  const groups = channelGroups().byKey;
  channels.forEach((ch, i) => {
    const x = 32 + i * slot;
    const values = meterValues(ch.key);
    ctx.fillStyle = colour("--meter-track");
    ctx.fillRect(x, top, barWidth, height);

    const halves = values.length === 1 ? [values[0]] : values;
    const half = halves.length > 1 ? (barWidth - 1) / 2 : barWidth;
    halves.forEach((rawDB, side) => {
      const db = ballistic(`bridge:${ch.key}:${side}`, rawDB, now);
      const barHeight = (meterPercent(db, floor) / 100) * height;
      const gradient = ctx.createLinearGradient(0, bottom, 0, top);
      gradient.addColorStop(0, colour("--meter-low"));
      gradient.addColorStop(0.55, colour("--meter-low"));
      gradient.addColorStop(0.74, colour("--meter-mid"));
      gradient.addColorStop(0.9, colour("--meter-high"));
      gradient.addColorStop(1, colour("--meter-clip"));
      ctx.fillStyle = gradient;
      ctx.fillRect(x + side * (half + 1), bottom - barHeight, half, barHeight);

      if (state.peakHold) {
        const peak = deviceHold(halves.length > 1 ? `${ch.key}${side ? "R" : "L"}` : ch.key, db)
          ?? peakFor(`bridge:${ch.key}:${side}`, db, now);
        if (peak > -floor) {
          ctx.fillStyle = peak >= -0.2 ? colour("--meter-clip") : colour("--meter-peak");
          const peakY = bottom - (meterPercent(peak, floor) / 100) * height;
          ctx.fillRect(x + side * (half + 1), peakY - 1, half, 2);
        }
      }
    });

    ctx.save();
    ctx.translate(x + barWidth / 2, bottom + 8);
    ctx.rotate(-Math.PI / 2.5);
    ctx.textAlign = "right";
    ctx.fillStyle = ch.mute ? colour("--bad") : colour("--text-faint");
    const pair = groups.get(ch.key);
    const label = pair && pair.members[0].key !== ch.key ? ""
      : ch.name.replace(/^(Input|Playback|Output) /, (m) => m[0]);
    ctx.fillText(label.length > 15 ? `${label.slice(0, 14)}…` : label, 0, 0);
    ctx.restore();
  });
}

/* --------------------------------------------------------- overview bits */

// Each room can monitor a different endpoint. An ADI-2 reports gain, but
// no audio samples, so remember its upstream meter pair separately.
const monitor = { layout: "grouped", selected: null, feeds: {}, pairs: {}, cards: [] };
try {
  if (localStorage.getItem("rmediy.monitorLayout") === "split") monitor.layout = "split";
  const saved = JSON.parse(localStorage.getItem("rmediy.monitors"));
  if (Array.isArray(saved)) monitor.selected = saved;
  monitor.feeds = JSON.parse(localStorage.getItem("rmediy.feeds")) || {};
} catch { /* per-tab preferences */ }

function monitorOptions(node, entries, value) {
  const signature = JSON.stringify(entries);
  if (node.dataset.choices !== signature) {
    node.dataset.choices = signature;
    node.innerHTML = entries.map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join("");
  }
  if (node.value !== value) node.value = value;
  node.disabled = entries.length < 2;
}

function updateMonitor() {
  const targets = [];
  const feeds = [];
  const devices = (state.devices || []).filter((d) => d.status !== "absent");
  for (const device of devices) {
    if (device.kind === "adi2") {
      for (const section of state.adiModel?.sections || []) {
        const params = state.adiModel.params[section.address] || [];
        const find = (name) => params.find((p) => p.name === name);
        const volume = find("Volume");
        if (!volume || ![3, 6, 9].includes(section.address)) continue;
        targets.push({ id: "adi:" + section.address, name: device.name + " · " + section.name,
          online: device.online && state.status?.adi?.status_loaded, volume, mute: find("Mute"), dim: find("Dim") });
      }
    }
    if (device.kind !== "totalmix") continue;
    const pair = monitor.pairs[device.id];
    const primary = device.primary;
    const main = primary ? ctlValue("/controlroom/mainout") : null;
    const output = primary ? state.channelsByKey.get("out/" + main) : pair?.output;
    const online = primary ? state.status?.totalmix?.online : pair?.online;
    const label = device.name + " · " + (output?.name || "Main");
    const prefix = "monitor/" + encodeURIComponent(device.id);
    const keys = !online || !output ? [] : primary
      ? [output.key, "out/" + (output.index + 1)]
      : [prefix + "/left/" + output.index, prefix + "/right/" + output.index];
    const target = { id: "tm:" + device.id, name: label, online, device, output, keys,
      dim: primary ? ctlValue("/controlroom/dim") : pair?.dim };
    targets.push(target);
    feeds.push(target);
    if (primary) {
      for (const ch of state.channels) {
        if (ch.type !== "output" || ch.index % 2) continue;
        feeds.push({ id: device.id + ":" + ch.index,
          name: device.name + " · " + ch.name + " (" + (ch.index + 1) + "/" + (ch.index + 2) + ")",
          keys: online ? [ch.key, "out/" + (ch.index + 1)] : [] });
      }
    }
  }
  const selected = monitor.selected || targets.filter((t) => t.device || t.id === "adi:3").map((t) => t.id);
  const picker = $("#monitor-choices");
  const choices = targets.map((t) => `<label><input type="checkbox" value="${esc(t.id)}"> ${esc(t.name)}</label>`).join("")
    || '<span class="hint">No controllable outputs found</span>';
  if (picker.dataset.choices !== choices) {
    picker.dataset.choices = choices;
    picker.innerHTML = choices;
    for (const input of $$("input", picker)) input.checked = selected.includes(input.value);
  }
  const visible = targets.filter((t) => selected.includes(t.id));
  const grid = $("#monitor-grid");
  const signature = JSON.stringify(visible.map((t) => [t.id, t.name, t.output?.id, t.volume]));
  if (grid.dataset.signature !== signature || grid.dataset.layout !== monitor.layout) {
    grid.dataset.signature = signature;
    grid.dataset.layout = monitor.layout;
    grid.innerHTML = visible.length ? "" : '<p class="hint">Choose a monitor in Outputs when a device is available.</p>';
    if (visible.length && monitor.layout === "grouped") {
      grid.innerHTML = '<section class="panel monitor-bank" aria-label="Controls"></section>'
        + '<section class="panel meter-bank" aria-label="Meters"></section>';
    }
    monitor.cards = visible.map((t) => buildMonitorCard(grid, t));
    invalidateWidths();
  }
  monitor.cards.forEach((card, i) => {
    const t = visible[i];
    card.target = t;
    const id = t.device ? t.id : monitor.feeds[t.id] || feeds[0]?.id || "";
    const feed = feeds.find((f) => f.id === id);
    const options = (t.device ? [t] : feeds).map((f) => [f.id, f.name]);
    if (t.device && monitor.layout === "grouped") {
      const index = t.output?.index;
      options[0][1] = index == null ? "Main unavailable" : `Outputs ${index + 1}/${index + 2}`;
    }
    if (!feed) options.unshift([id, "No meter source"]);
    monitorOptions(card.select, options, id);
    card.cells = (feed?.keys || []).map((key, j) => ({
      key: t.id + ":" + key, keys: [key], label: j ? "R" : "L",
    }));
    paintMonitor(card);
  });
}

function buildMonitorCard(grid, target) {
  const root = $("#monitor-template").content.firstElementChild.cloneNode(true);
  root.dataset.kind = target.device ? "totalmix" : "adi";
  $("h3", root).textContent = target.name;
  const spec = target.volume || { min: MIN_DB, max: MAX_DB, step: 0.1 };
  const dial = $(".monitor-dial", root);
  dial.innerHTML = knobMarkup({ ...spec, addr: target.id, cap: target.name + " volume" }, spec.min);
  const card = { target, dial: $(".knob", dial), input: $("input", dial),
    readout: $(".big-readout span", root), presets: $$("[data-level]", root),
    mute: $(".monitor-mute", root), dim: $(".monitor-dim", root),
    canvas: $("canvas", root), label: $(".meter-scale-label", root), select: $("select", root) };
  const presets = $(".monitor-presets", root);
  if (monitor.layout === "grouped") {
    const controls = $(".monitor-section", root);
    const signal = $(".monitor-signal", root);
    controls.dataset.kind = signal.dataset.kind = root.dataset.kind;
    $("label span", signal).textContent = target.name;
    $(".monitor-bank", grid).append(controls);
    $(".meter-bank", grid).append(signal);
  } else {
    grid.append(root);
  }
  wireDragOnly(dial);
  card.input.title = "Drag vertically to adjust · Shift for fine control";
  card.input.addEventListener("input", () => writeMonitor(card, "volume", Number(card.input.value)));
  card.select.setAttribute("aria-label", target.name + " meter source");
  card.select.addEventListener("change", () => {
    monitor.feeds[target.id] = card.select.value;
    try { localStorage.setItem("rmediy.feeds", JSON.stringify(monitor.feeds)); } catch { /* private mode */ }
    updateMonitor();
  });
  for (const field of ["mute", "dim"]) {
    const button = card[field];
    button.setAttribute("aria-label", field + " " + target.name);
    button.addEventListener("click", () =>
      writeMonitor(card, field, monitorValue(card.target, field) ? 0 : 1));
  }
  for (const button of card.presets) {
    button.addEventListener("click", () => {
      writeMonitor(card, "volume", Number(button.dataset.level));
      presets.open = false;
    });
  }
  return card;
}

function monitorKey(t, field) {
  const param = t[field];
  return t.device ? "monitor:" + t.id + ":" + t.output?.id + ":" + field : param.address + "." + param.index;
}

function monitorValue(t, field) {
  if (!t?.online) return;
  if (!t.device) return t[field] ? displayValue(t[field]) : undefined;
  if (!t.output) return;
  return state.pending.get(monitorKey(t, field)) ??
    (field === "dim" ? t.dim : field === "volume" ? t.output.level : t.output.mute);
}

function paintMonitor(card) {
  const { target: t, input } = card;
  const level = monitorValue(t, "volume");
  const disabled = !state.canWrite || level == null;
  if (input.disabled !== disabled) input.disabled = disabled;
  const db = level == null ? "--" : level < MIN_DB && t.device ? "−∞" : level.toFixed(1);
  setText(card.readout, db);
  knobSet(card.dial, level ?? Number(input.min));
  if (!draggingControl && level != null && Number(input.value) !== level) input.value = level;
  for (const field of ["mute", "dim"]) {
    const button = card[field];
    const value = monitorValue(t, field);
    const locked = !state.canWrite || value == null;
    if (button.disabled !== locked) button.disabled = locked;
    setPressed(button, Boolean(value));
  }
  for (const button of card.presets) if (button.disabled !== disabled) button.disabled = disabled;
}

function writeMonitor(card, field, value) {
  if (!card.input.isConnected) return;
  const t = card.target;
  if (!state.canWrite || monitorValue(t, field) == null) return;
  const key = monitorKey(t, field);
  if (!t.device) {
    const { address, index } = t[field];
    queueWrite(key, "/api/adi/value", { address, index, value }, field);
  } else {
    const query = "?device=" + encodeURIComponent(t.device.id);
    if (field === "dim") {
      queueWrite(key, "/api/totalmix/control" + query, { address: "/controlroom/dim", value }, "Dim");
    } else {
      const action = field === "volume" ? "level" : "mute";
      queueWrite(key, "/api/totalmix/channel/" + t.output.id + "/" + action + query,
        { value: field === "mute" ? Boolean(value) : value }, action);
    }
  }
  paintMonitor(card);
}

function wireMonitor() {
  // Both faces use the same range input, drag handling and hardware state.
  const faces = $$("#monitor-face button");
  function showFace(face) {
    $("#monitor-grid").dataset.face = face;
    for (const button of faces) {
      const active = button.dataset.face === face;
      button.classList.toggle("is-active", active);
      setPressed(button, active);
    }
  }
  let face = "knobs";
  try {
    if (localStorage.getItem("rmediy.monitorFace") === "faders") face = "faders";
  } catch { /* private mode */ }
  showFace(face);
  for (const button of faces) {
    button.addEventListener("click", () => {
      showFace(button.dataset.face);
      try { localStorage.setItem("rmediy.monitorFace", button.dataset.face); } catch { /* private mode */ }
    });
  }
  const buttons = $$("#monitor-layout button");
  const markLayout = () => {
    for (const button of buttons) {
      const active = button.dataset.layout === monitor.layout;
      button.classList.toggle("is-active", active);
      setPressed(button, active);
    }
  };
  markLayout();
  for (const button of buttons) {
    button.addEventListener("click", () => {
      monitor.layout = button.dataset.layout;
      try { localStorage.setItem("rmediy.monitorLayout", monitor.layout); } catch { /* private mode */ }
      markLayout();
      updateMonitor();
    });
  }
  const picker = $("#monitor-picker");
  $("#monitor-choices").addEventListener("change", () => {
    monitor.selected = $$("#monitor-choices input:checked").map((node) => node.value);
    try { localStorage.setItem("rmediy.monitors", JSON.stringify(monitor.selected)); } catch { /* private mode */ }
    updateMonitor();
  });
  document.addEventListener("click", (event) => {
    if (picker.open && !picker.contains(event.target)) picker.open = false;
  });
  picker.addEventListener("keydown", (event) => {
    if (event.key === "Escape") picker.open = false;
  });
}

// Swatches for the six ADI-2 meter colours, so a chip shows the colour it
// sets rather than only naming it.
const METER_COLOUR_SWATCH = {
  Green: "#00ff00", Cyan: "#00ffff", Amber: "#c8bf00",
  Monochrome: "#ffffff", Red: "#ff0000", Orange: "#ffa500",
};

function buildMeterColours() {
  const model = state.adiModel;
  const host = $("#meter-colors");
  host.innerHTML = "";
  if (!model) return;
  const meta = (model.params["12"] || []).find((p) => p.name === "Meter Color");
  if (!meta) return;
  meta.options.forEach((name, index) => {
    const button = document.createElement("button");
    button.className = "chip";
    button.textContent = name;
    button.dataset.colour = String(index);
    button.style.setProperty("--swatch", METER_COLOUR_SWATCH[name] || "currentColor");
    button.addEventListener("click", async () => {
      try {
        await request(`/metercolor/${index}`);
        notify(`Meter colour · ${name.toLowerCase()}`);
      } catch (err) { notify(`Meter colour: ${err.message}`, "error"); }
    });
    host.append(button);
  });
  markMeterColour();
}

function markMeterColour() {
  const current = rawValue(12, 33);
  if (current === undefined) return;
  for (const button of $$("#meter-colors .chip")) {
    button.classList.toggle("is-on", Number(button.dataset.colour) === current);
  }
}

/* The sync row shows three things at once: whether the loop is running, the
 * colour it last read off the screen, and which of the six meter colours that
 * maps to. Without the mapping the detected colour is not actionable. */
function renderMeterSync(sync) {
  if (!sync) return;
  const toggle = $("#rgb-sync-toggle");
  toggle.classList.toggle("is-on", Boolean(sync.enabled));
  toggle.disabled = !sync.available;

  const detected = $("#rgb-detected");
  const hex = sync.detected?.hex;
  if (hex && hex !== "#000000") {
    detected.style.background = hex;
    detected.style.color = hex;
    detected.dataset.live = sync.enabled ? "1" : "0";
    $("#rgb-detected-text").textContent = hex.toUpperCase();
  } else {
    detected.style.background = "";
    detected.dataset.live = "0";
    $("#rgb-detected-text").textContent = "not sampled";
  }

  const mappedName = sync.mapped_name || "--";
  const mapped = $("#rgb-mapped");
  mapped.style.background = METER_COLOUR_SWATCH[mappedName] || "";
  $("#rgb-mapped-text").textContent = mappedName;

  const parts = [];
  if (!sync.available) parts.push("no ADI-2 connected");
  else parts.push(`${sync.refresh_rate} ms refresh`);
  if (sync.last_sync) parts.push(`last ${new Date(sync.last_sync).toLocaleTimeString()}`);
  if (sync.set_by) parts.push(`set by ${sync.set_by}`);
  // Without these, a SignalRGB that is not sending looks identical to one
  // whose writes are being refused - both just sit there.
  if (sync.pushes) parts.push(`${sync.pushes} pushed`);
  if (sync.refused) parts.push(`${sync.refused} refused`);
  if (sync.last_refusal) parts.push(sync.last_refusal);
  if (sync.error) parts.push(sync.error);
  $("#rgb-sync-note").textContent = parts.join(" · ");

  renderPushLiveness(sync);
}

/* Is the pushing source actually there?
 *
 * SignalRGB has no connection to look at - it POSTs a colour and nothing is
 * held open - so a push count and a timestamp were all the console could
 * show, leaving the reader to work out whether "263 pushed" meant live or
 * meant it stopped an hour ago. The plugin re-sends an unchanged colour every
 * 5 s precisely so that silence is meaningful, and the server turns that into
 * source_live. This just says it in words. */
function renderPushLiveness(sync) {
  const row = $("#rgb-live");
  if (!row) return;

  const pushSource = sync.source === "signalrgb";
  row.hidden = !pushSource;
  if (!pushSource) return;

  const label = sync.source === "signalrgb" ? "SignalRGB" : sync.source;
  let stateName;
  let text;

  if (!sync.last_push) {
    stateName = "waiting";
    text = `${label}: never pushed. Is the "RMEdiy ADI-2" device enabled in SignalRGB?`;
  } else if (sync.source_live) {
    stateName = "live";
    text = `${label} connected · ${sync.pushes} pushed`;
  } else {
    stateName = "stale";
    const silent = sync.silent_for_s || 0;
    const ago = silent < 120 ? `${silent}s` : `${Math.round(silent / 60)} min`;
    text = `${label} silent for ${ago} · last colour still showing`;
  }

  row.dataset.state = stateName;
  $("#rgb-live-text").textContent = text;

  // Offer to install the plugin only when it would help: the source is
  // SignalRGB and nothing has ever pushed. Offering it to someone whose
  // lighting is already working is noise.
  if (stateName === "waiting") refreshPluginOffer();
  else {
    const box = $("#plugin-install");
    if (box) box.hidden = true;
    pluginOfferCheckedAt = -Infinity;
  }
}

/* renderPushLiveness runs from renderStatus, i.e. on every status frame, and
 * "waiting" is the normal state whenever SignalRGB is not pushing - so an
 * unguarded check here is an HTTP request several times a second, forever.
 * The answer changes only when someone installs the plugin or enables the
 * device, so once every 30 s is plenty, and the install itself refreshes the
 * panel directly. */
let pluginOfferCheckedAt = -Infinity;
let pluginOfferInFlight = false;
const PLUGIN_OFFER_INTERVAL_MS = 30000;

/* "Never pushed" has two causes that look identical: the plugin is not
 * installed, or it is installed and the device is switched off in SignalRGB.
 * Asking the server which one it is turns a dead end into one click or one
 * instruction. */
async function refreshPluginOffer(force = false) {
  const box = $("#plugin-install");
  if (!box) return;
  const now = performance.now();
  if (!force && (pluginOfferInFlight || now - pluginOfferCheckedAt < PLUGIN_OFFER_INTERVAL_MS)) return;
  pluginOfferCheckedAt = now;
  pluginOfferInFlight = true;
  try {
    const info = await request("/api/signalrgb/plugin");
    if (!info.supported) { box.hidden = true; return; }

    const text = $("#plugin-install-text");
    const button = $("#plugin-install-go");
    box.hidden = false;

    if (info.installed && info.up_to_date) {
      text.textContent = `Plugin installed at ${info.path}. Enable the ` +
        `"RMEdiy ADI-2" device in SignalRGB, or restart SignalRGB if you just added it.`;
      button.hidden = true;
    } else if (info.installed) {
      text.textContent = `An older copy of the plugin is at ${info.path}.`;
      button.hidden = false;
      button.textContent = "Update plugin";
    } else if ((info.candidates || []).length) {
      text.textContent = `The SignalRGB plugin is not installed. Found SignalRGB at ` +
        `${info.candidates[0]}.`;
      button.hidden = false;
      button.textContent = "Install plugin";
    } else {
      text.textContent = info.note ||
        "Could not find SignalRGB's Plugins folder - its location is a setting, so it cannot be guessed.";
      button.hidden = true;
    }
  } catch {
    box.hidden = true;
  } finally {
    pluginOfferInFlight = false;
  }
}

async function installSignalRGBPlugin() {
  const text = $("#plugin-install-text");
  const button = $("#plugin-install-go");
  if (!text || !button) return;
  button.disabled = true;
  try {
    const res = await request("/api/signalrgb/plugin/install", { method: "POST" });
    text.textContent = `Installed to ${res.dir}. ${res.next}`;
    button.hidden = true;
    // Re-read rather than trust the write: the panel should now say the
    // plugin is present and current, from the server's own view of disk.
    pluginOfferCheckedAt = -Infinity;
  } catch (err) {
    text.textContent = err.message;
  } finally {
    button.disabled = false;
  }
}

/* Every connected device in a few lines, on the overview. The rows are picked
 * from the ones the Hardware page shows, so the two cannot disagree. */
const QUICK_FACTS = {
  adi2: /^(clock|AES in|SPDIF in|phones|fault|last reply)/,
  totalmix: /^(mode|channels|DSP load|last feedback|parse errors)/,
  madi: /^(clock|digital in|analog in|active input|format|MADI|lock|sync)/i,
};

function renderDeviceQuick() {
  const host = $("#device-quick");
  if (!host) return;
  const html = (state.devices || []).map((device) => {
    const madi = device.kind === "madi" ? (state.madi?.devices || [])
      .find((m) => `madi-${m.model_id}-${m.device_id}` === device.id) : null;
    const want = QUICK_FACTS[device.kind];
    const rows = rigFacts(device, madi).filter(([name]) => want?.test(name)).slice(0, 6);
    if (device.online === false) rows.unshift(["status", "not answering", "bad"]);
    if (!rows.length) return "";
    return `<div class="dev-block" data-device="${esc(device.id)}" title="Open this device">`
      + `<h3>${esc(device.name || device.model)}</h3>`
      + `${rows.map(([name, value, tone]) => devField(name, value ?? "--", tone)).join("")}</div>`;
  }).join("");
  const next = html ? `<div class="dev-grid">${html}</div>` : `<p class="empty">No device connected.</p>`;
  if (host.dataset.html === next) return;
  host.dataset.html = next;
  host.innerHTML = next;
}

/* The main output pair, metered. In Global OSC the physical main out is the
 * submix destination RMEdiy mirrors, so its two output channels are the
 * meters that matter most. */
function mainOutKeys() {
  const dest = state.mainDestination;
  if (dest === undefined || dest === null) return [];
  return [`out/${dest}`, `out/${dest + 1}`];
}

function paintMainVU(now, card) {
  const { cells, canvas, label } = card;
  const style = state.meterStyle;
  const loudest = paintMeterCells(now, canvas, cells, style, {
    minWidth: 200, fallbackWidth: 260, stackDorrough: true,
    forceCols: style === "digital" && !isVertical() ? 1 : 2,
  });
  if (textFrame) {
    setHidden(label, style === "dorrough" && !isVertical() && cells.length === 2);
    setText(label, loudest === null ? "No signal" : `${loudest.toFixed(1)} dBFS`);
  }
}

/* The Signal list as a wall of VU dials.
 *
 * "Analogue" means a needle, not a softer bar - the same drawVU the surround
 * panel uses, laid out in a grid over whichever channels the filter shows. */
/* The cell grid for a wall of faces.
 *
 * An upright meter wants a narrow tall cell and a horizontal one wants a
 * wide short cell, so the natural cell size is a function of both the face
 * and the orientation - which is why this is one calculator rather than a
 * pair of magic numbers at each call site. */
function meterGrid(width, count, style, pairs = false) {
  const gap = 8;
  const vertical = isVertical();
  /* The ADI-8 QS's ladder has a fixed eight segments and a legend under
   * them, so its natural size is its own - and it has no vertical form,
   * because its legend is eight thresholds wide and would be unreadable
   * turned on its side. It ignores the orientation for that reason. */
  /* An upright face is the horizontal one turned on its side: the cell
   * is the horizontal cell transposed, so a bar is as thick and as long
   * whichever way up it is drawn. The Dorrough's 260x62 strip stands as
   * 62x260. The digital ladder's 240x34 stands as 46x240 rather than 34,
   * because its upright bar takes four pads out of the width and needs 46
   * to reach the 14px the horizontal bar is. */
  const perCell = style === "adi8qs" ? 260
    : style === "dorrough"
    ? (vertical ? (pairs ? 100 : 62) : 260)
    : style === "analogue" ? 150
    : (vertical ? 46 : 240);
  const fit = Math.max(1, Math.floor((width + gap) / (perCell + gap)));
  const cols = Math.max(1, Math.min(count || 1, meterOpts.columns || fit));
  /* An upright meter does not widen at all. Stretching it to the room
   * available made a wall with fewer cells than room - one Main Out
   * across a dash, or fewer columns than fit - into slabs: a stereo
   * Dorrough 2,500px wide, and after a cap of twice its width, still a
   * bar several times thicker than the same meter lying down. The space
   * is left beside the meters instead. A horizontal strip has no such
   * limit; it is meant to run the width. */
  const maxW = uprightFace(style, vertical) ? perCell : Infinity;
  const cellW = Math.min(maxW, (width - gap * (cols - 1)) / cols);
  return { cols, cellW, cellH: cellHeightFor(style, cellW, vertical, pairs), gap, maxW };
}

/* The shortest an upright cell is squeezed to when a box is too short
 * for its natural height. layout-check tests every upright face at it. */
const UPRIGHT_MIN_H = 110;

/* Whether a face is drawn upright, which is what caps its cell width. */
function uprightFace(style, vertical = isVertical()) {
  return vertical && (style === "dorrough" || style === "digital");
}

/* A face's natural height for a cell width. One function, because
 * paintFaceGrid recomputes the width when a card pins its columns, and a
 * second copy of these numbers there is how the two would drift. */
function cellHeightFor(style, cellW, vertical = isVertical(), pairs = false) {
  if (style === "adi8qs") return 48;
  if (style === "analogue") return Math.max(104, cellW * 0.72);
  // Upright: the horizontal cell's width, as the cell is that one
  // transposed - not a multiple of its own width, which grew with it.
  // A pair needs room for the fine scale between its bars.
  if (style === "dorrough") return vertical ? 260 : pairs ? 74 : 62;
  return vertical ? 240 : 34;
}

/* Collapse the visible channel list into cells, pairing stereo halves exactly
 * the way the mixer strips do. Without this the canvas faces walked the raw
 * channel list and drew "Spotify" and "Playback 64" as two separate meters,
 * while the mixer showed the one strip they really are. */
function signalCells(channels) {
  const { byKey } = channelGroups();
  const seen = new Set();
  const cells = [];
  for (const ch of channels) {
    const group = byKey.get(ch.key);
    if (!group) {
      cells.push({ key: ch.key, keys: [ch.key], label: shortName(ch) });
      continue;
    }
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    cells.push({
      key: group.key,
      keys: group.members.map((m) => m.key),
      label: group.name || shortName(group.members[0]),
    });
  }
  return cells;
}

/* forceCols lets a dash card pin its own column count. meterGrid's own
 * answer is the right default for a wall that fills the page, but a card
 * showing one receiver's eight returns usually wants them in one row. */
/* The meter wall, and the only code that draws one.
 *
 * A cell is {key, keys, label} and nothing else, so anything that can produce
 * a list of those gets a wall for free - which is the point. Main Out used to
 * be a second copy of this function with its own grid arithmetic, its own
 * resolveLevel loop and its own drawFace loop, differing only in where the
 * channels came from and what the cells were called. Two copies of a layout
 * calculation drift: this one already had the 8px gutter and the meterGrid
 * cell sizes while Main Out still carried a flat 90px floor.
 *
 * Returns the loudest displayed level, or null, because a caller that wants
 * to print a number should read the one the faces drew rather than start a
 * second integrator for it.
 */
/* The grid itself: sizes the canvas, lays the cells out and draws a face in
 * each. It takes levels that are already resolved, because the two walls get
 * theirs from different places - the Signal and dash walls resolve a list of
 * meter keys, the surround wall is handed the levels paintSurround already
 * resolved once for the scope and the balance rows. Everything after that
 * point was identical and was written twice, so the gutter, the meterGrid
 * cell sizes and the minimum height all had to be kept in step by hand.
 */
/* Whether a meter key is one of an ADI-8 QS's channels. The converter
 * reports a band, not a level, so its channels are drawn with its own
 * ladder whatever face the wall around them uses: a Dorrough over one
 * printed "avg -12.0 pk -12.0", a reading made of a band edge the unit
 * never sent, which is the thing drawADI8QS exists to stop. */
function isADI8QSKey(key) {
  const parts = String(key || "").split("/");
  if (parts.length !== 5 || parts[0] !== "madi" || (parts[3] !== "ad" && parts[3] !== "da")) return false;
  const unit = madiUnitFor(Number(parts[1]), Number(parts[2]));
  return !!unit && /adi-?8\s*qs/i.test(unit.model || "");
}

function paintFaceGrid(now, canvas, levels, chosenStyle, opts = {}) {
  if (!canvas || !canvas.parentElement) return;
  // A wall of nothing but converter channels takes the ladder's own cell
  // size; a mixed wall keeps the chosen face's and fits the ladder in it.
  const qs = levels.map((l) => isADI8QSKey(l.key));
  const style = levels.length && qs.every(Boolean) ? "adi8qs" : chosenStyle;
  const width = Math.max(opts.minWidth || 240, hostWidth(canvas, opts.fallbackWidth || 640));
  const pairs = levels.some(dorroughIsPair);
  const grid = meterGrid(width, levels.length, style, pairs);
  const { gap } = grid;
  let cellH = grid.cellH;
  let cols = grid.cols;
  if (opts.forceCols > 0) cols = Math.min(opts.forceCols, Math.max(1, levels.length));
  // A horizontal Dorrough is a wide strip, so a narrow wall stacks it
  // rather than sitting two side by side. An upright one is a narrow bar,
  // and stacking it gave the one bar the whole width of the card.
  const stack = opts.stackDorrough && style === "dorrough" && !uprightFace(style);
  if (stack) cols = 1;
  cols = Math.max(1, Math.min(cols, Math.max(1, levels.length)));
  let cellW = grid.cellW;
  if (cols !== grid.cols || opts.forceCols || stack) {
    cellW = Math.min(grid.maxW, (width - (cols - 1) * gap) / cols);
    cellH = cellHeightFor(style, cellW, isVertical(), pairs);
  }
  const rows = Math.ceil(levels.length / cols) || 1;
  /* fillHeight: take the box's height rather than the cell's natural one.
   *
   * meterGrid returns the height a face reads well at, which is right for
   * a wall of 196 channels and wrong for one channel in a panel with a
   * screen's worth of space beside it - a 34px ladder at the foot of an
   * empty column. The stretch is bounded, because a horizontal strip
   * three times its own height is a box with a thin line in it; past
   * that the space is better left empty. */
  /* The ADI-8 QS's ladder is excepted. It has a fixed eight segments and
   * a legend under them, so there is nothing in it that grows: every
   * pixel the stretch adds is blank panel between one channel and the
   * next, which is the same "a control that only pads" fault the dash's
   * height buttons were removed for. */
  if (opts.fillHeight > 0 && style !== "adi8qs") {
    const want = (opts.fillHeight - (rows - 1) * gap) / rows;
    cellH = Math.max(cellH, Math.min(want, cellH * (opts.fillMax || 2.6)));
  }
  /* Fit a short box. A dash card has a fixed height, and upright cells
   * are now as tall as a horizontal strip is long, so a card shorter than
   * that cut the bottom of every meter off - the scale, the readout and
   * the quiet end of the bar. An upright face shrinks to the room, down
   * to the shortest it still reads at; horizontal and needle faces keep
   * their height, because what is in them is text with no slack. */
  const box = canvas.dataset.dash === undefined ? 0 : hostHeight(canvas, 0);
  if (box > 0 && uprightFace(style)) {
    const fit = (box - (rows - 1) * gap) / rows;
    if (fit < cellH) cellH = Math.max(UPRIGHT_MIN_H, fit);
  }
  const horizontal = style === "dorrough" && !isVertical();
  if (horizontal && opts.stackDorrough && canvas.className === "main-vu" && levels.length === 2) {
    drawMonitorPair(canvas, width, levels, now);
    return;
  }
  const overviewFace = horizontal && cellW >= 280 && canvas.id === "overview-vu";
  if (overviewFace) cellH = pairs ? 108 : 90;
  const height = rows * cellH + (rows - 1) * gap;
  const ctx = hidpi(canvas, width, hostHeight(canvas, Math.max(opts.minHeight || 0, height)));
  ctx.clearRect(0, 0, width, Math.max(opts.minHeight || 0, height));
  levels.forEach((level, i) => {
    if (overviewFace) level.overview = true;
    drawFace(ctx, (i % cols) * (cellW + gap), Math.floor(i / cols) * (cellH + gap),
      cellW, cellH, level, now, qs[i] ? "adi8qs" : style);
  });
}

/* A wall over meter keys: resolve each cell, then hand the grid the levels. */
function paintMeterCells(now, canvas, cells, style = state.meterStyle, opts = {}) {
  if (!canvas || !canvas.parentElement) return null;
  let loudest = null;
  const levels = cells.map((cell) => {
    const values = cell.keys.flatMap((k) => meterValues(k, style));
    const raw = values.length ? Math.max(...values) : undefined;
    const level = resolveLevel({
      key: cell.key,
      keys: cell.keys,
      db: raw === undefined ? MIN_DB : raw,
      label: cell.label,
      present: raw !== undefined,
    }, now, style);
    if (raw !== undefined) {
      loudest = loudest === null ? level.db : Math.max(loudest, level.db);
    }
    return level;
  });
  paintFaceGrid(now, canvas, levels, style, opts);
  return loudest;
}

// Kept because the harnesses and several call sites name it: a wall over a
// list of channels, paired into cells the way the channel list says.
function paintSignalVU(now, canvas, channels, style = state.meterStyle, forceCols = 0) {
  return paintMeterCells(now, canvas, signalCells(channels), style, { forceCols });
}

/* The Signal panel, modelled on DigiCheck's Level Meter: a labelled row per
 * channel with a shared dB ruler, peak hold and a latching OVER flag.
 *
 * The previous version was a grid of identical tiles showing -100 dB on every
 * idle channel - 48 cells of nothing. This shows the bus groups, defaults to
 * channels actually passing signal, and reads by shape rather than by number. */

const SIGNAL_TICKS = [-60, -50, -40, -30, -20, -12, -6, 0];
const OVER_DB = -0.2;
const overCounts = new Map();

/* Which channels the Signal panel shows.
 *
 * The values change constantly but the *set* barely does, so this is cached
 * and only recomputed when the filter or the channel list changes, or twice a
 * second. Recomputing it per frame was most of the overview's cost. */
let signalCache = { list: [], at: 0, signature: "" };
const SIGNAL_RECHECK_MS = 500;

/* busOver lets a dash card ask for a bus of its own without disturbing the
 * Signal page's filter, which is a control the user sets by hand. */
function signalChannels(now, busOver = "") {
  const bus = busOver || state.signalBus || "active";
  const signature = `${bus}|${signalFloor(now)}|${state.channels.length}|${meterOpts.activeHold}`;
  if (busOver) {
    // A card's own filter must not read or write the shared cache, or two
    // cards with different buses would hand each other the wrong list.
    return state.channels.filter((ch) => dashBusMatch(ch, bus, now));
  }
  if (signature === signalCache.signature && now - signalCache.at < SIGNAL_RECHECK_MS) {
    return signalCache.list;
  }
  const list = state.channels.filter((ch) => dashBusMatch(ch, bus, now));
  signalCache = { list, at: now, signature };
  return list;
}

function renderOverviewMeters(now = performance.now()) {
  const host = $("#overview-meters");
  // A chosen set wins over the bus filter: it is the whole point of choosing.
  const chosen = meterOpts.signalChans
    ? dashChannels(meterOpts.signalChans) : null;
  const channels = chosen && chosen.length ? chosen : signalChannels(now);
  const floor = meterFloor(now);

  setText($("#signal-count"), channels.length
    ? `${channels.length} shown${chosen && chosen.length ? " · chosen" : ""}`
    : (meterOpts.signalChans
      ? "none of the chosen channels exist"
      : "nothing above the floor"));

  /* Analogue is a wall of needles, not a softer bar.
   *
   * The toggle used to reach only the Main Out meter and the surround view,
   * so the list that is actually on screen never changed at all. */
  const style = state.meterStyle;
  // The Signal list *is* the horizontal digital face, built in DOM so its
  // rows can carry the ruler and the OVER flags. Every other combination is
  // drawn on the canvas wall.
  const drawn = style !== "digital" || isVertical();
  const vu = $("#overview-vu");
  if (vu) {
    setHidden(vu, !drawn || !channels.length);
    setHidden(host, drawn && channels.length > 0);
    if (drawn && channels.length) {
      const cols = style === "dorrough" && !isVertical() && !meterOpts.columns
        ? clamp(Math.floor(hostWidth(vu, 640) / 365), 1, 3) : 0;
      paintSignalVU(now, vu, channels, style, cols);
      return;
    }
  }

  if (!channels.length) {
    if (host.dataset.empty !== "1") {
      host.innerHTML = `<p class="hint" style="grid-column:1/-1">no channel above −${floor} dB</p>`;
      host.dataset.empty = "1";
      host._keys = "";
    }
    return;
  }

  // Rebuild only when the visible set changes; values are written in place.
  // The signature is kept in JS rather than a data attribute so this is not a
  // DOM read plus a 190-key string build on every paint.
  /* A stereo pair is one strip with two bars, not two strips.
   *
   * Grouping happens after the filter, but a group is kept whole once any of
   * its members is visible: a pair whose right side has momentarily dropped
   * below the floor is still a stereo pair, and splitting the strip in half
   * every time the mix goes quiet on one side would be unreadable. */
  const { byKey } = channelGroups();
  const seen = new Set();
  const strips = [];
  for (const ch of channels) {
    const group = byKey.get(ch.key) || { key: ch.key, name: ch.name, stereo: false, members: [ch] };
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    strips.push(group);
  }

  const wanted = strips.length + ":" + (strips[0]?.key || "") + ":" + (strips[strips.length - 1]?.key || "")
    + ":" + (meterOpts.stereo ? "st" : "mo");
  if (host._keys !== wanted) {
    host._keys = wanted;
    host.dataset.empty = "0";

    const ruler = SIGNAL_TICKS.map((db) => {
      const left = meterPercent(db, floor);
      return `<span style="left:${left}%">${db}</span><i style="left:${left}%"></i>`;
    }).join("");

    let html = `<div class="lvl-ruler">${ruler}</div><div></div><div></div>`;
    let bus = null;
    for (const group of strips) {
      const lead = group.members[0];
      if (lead.bus !== bus) {
        bus = lead.bus;
        html += `<div class="lvl-bus">${esc(busLabel(bus))}</div>`;
      }
      const sides = group.members.map(() =>
        `<div class="lvl-side"><div class="lvl-bar"></div><div class="lvl-peak"></div></div>`).join("");
      const label = group.stereo ? group.name : shortName(lead);
      const title = group.stereo
        ? `${group.name} - stereo (${group.members.map((m) => m.name).join(", ")})`
        : lead.name;
      html += `
        <div class="lvl-name" title="${esc(title)}">${esc(label)}<i class="lvl-st${
          group.stereo ? " is-on" : ""}" data-pair="${esc(pairKey(lead))}"${
          adjacentTo(lead) ? "" : " hidden"} title="${
          group.stereo ? "Stereo pair - click for two mono strips" : "Mono - click to pair as stereo"
        }">ST</i></div>
        <div class="lvl-track${group.stereo ? " lvl-track--stereo" : ""}" data-key="${esc(group.key)}">
          ${sides}
        </div>
        <div class="lvl-db">--</div>
        <div class="lvl-over">OVR</div>`;
    }
    host.innerHTML = html;

    // Cache the nodes so the paint loop does no querying.
    host._rows = strips.map((group) => {
      const track = $(`.lvl-track[data-key="${CSS.escape(group.key)}"]`, host);
      const sides = $$(".lvl-side", track);
      return {
        key: group.key,
        keys: group.members.map((m) => m.key),
        bars: sides.map((side) => $(".lvl-bar", side)),
        peaks: sides.map((side) => $(".lvl-peak", side)),
        name: track.previousElementSibling,
        db: track.nextElementSibling,
        over: track.nextElementSibling.nextElementSibling,
      };
    });
  }

  for (const row of host._rows || []) {
    // One bar per member, so a stereo strip shows both sides moving
    // independently - which is the entire reason to pair them.
    let loudest = null;
    row.keys.forEach((key, i) => {
      const values = meterValues(key);
      const raw = values.length ? Math.max(...values) : null;
      const bar = row.bars[i];
      const pip = row.peaks[i];
      if (raw === null) { if (bar) bar.style.clipPath = "inset(0 100% 0 0)"; if (pip) pip.style.opacity = "0"; return; }
      // Only the digital face reaches here - the other two paint a canvas and
      // return above - so this is always peak ballistics.
      const peak = ballistic(`signal:${key}`, raw, now);
      loudest = loudest === null ? peak : Math.max(loudest, peak);
      // Clipped, not resized: a width is a layout per bar per frame, and it
      // squeezed the whole colour ramp into however long the bar was.
      if (bar) bar.style.clipPath = `inset(0 ${(100 - meterPercent(peak, floor)).toFixed(2)}% 0 0)`;
      if (pip) {
        if (state.peakHold) {
          const held = deviceHold(key, peak) ?? peakFor(`signal:${key}`, peak, now);
          pip.style.opacity = held > -200 ? "0.9" : "0";
          pip.style.transform = `translateX(calc(${meterPercent(held, floor).toFixed(2)}% - 2px))`;
        } else pip.style.opacity = "0";
      }
    });
    if (loudest === null) continue;
    const peak = loudest;
    if (textFrame) setText(row.db, peak <= -99 ? "-∞" : peak.toFixed(1));

    // OVER latches until reset, the way a real meter bridge behaves.
    if (peak >= OVER_DB) overCounts.set(row.key, (overCounts.get(row.key) || 0) + 1);
    const over = overCounts.get(row.key) || 0;
    const flag = over ? "1" : "0";
    // Written on change only: setting an attribute restyles the row even
    // when the value is the one it already had.
    if (row.db.dataset.over !== flag) { row.db.dataset.over = flag; row.over.dataset.over = flag; }
    setText(row.over, over ? String(Math.min(over, 99)) : "OVR");
    const silent = peak <= -99 ? "1" : "0";
    if (row.db.dataset.silent !== silent) { row.db.dataset.silent = silent; row.name.dataset.silent = silent; }
  }
}

function busLabel(bus) {
  return { in: "Hardware inputs", pb: "Software playback", out: "Hardware outputs" }[bus] || bus;
}

function shortName(ch) {
  // "Input 12" rather than a truncated "Input …": the column is sized for it.
  return ch.name.replace(/^Playback /, "PB ").replace(/^Input /, "IN ").replace(/^Output /, "OUT ");
}

/* ------------------------------------------------------- control mirror */

function renderControls() {
  const filter = $("#osc-filter").value.trim();
  const unmatchedOnly = $("#osc-unmatched").checked;
  const rows = state.controls
    .filter((c) => (!filter || c.address.includes(filter)) && (!unmatchedOnly || c.matched === "unmatched"));
  $("#osc-count").textContent = `${rows.length} / ${state.controls.length} addresses`;
  $("#osc-rows").innerHTML = rows.slice(0, 400).map((c) => `
    <tr data-address="${esc(c.address)}">
      <td class="addr">${esc(c.address)}</td>
      <td>${esc(typeof c.value === "number" ? String(Number(c.value.toFixed(3))) : c.value)}</td>
      <td class="muted">${esc(c.type)}</td>
      <td class="muted">${c.matched === "unmatched" ? "" : esc(c.matched)}</td>
    </tr>`).join("");
  for (const row of $$("#osc-rows tr")) {
    row.addEventListener("click", () => {
      $("#osc-address").value = row.dataset.address;
      const control = state.controls.find((c) => c.address === row.dataset.address);
      if (control && control.value !== undefined) $("#osc-value").value = String(control.value);
    });
  }
}

function logOSC(line) {
  const log = $("#osc-log");
  const stamp = new Date().toLocaleTimeString();
  log.textContent = `${stamp}  ${line}\n${log.textContent}`.split("\n").slice(0, 150).join("\n");
}

/* --------------------------------------------------------------- setup */

function flatten(config, prefix = "", out = {}) {
  for (const [key, value] of Object.entries(config || {})) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) flatten(value, path, out);
    else out[path] = value;
  }
  return out;
}

/* The config's `totalmix` key is a list - one entry per mixer host - but the
 * setup form only edits the first. A form field named `totalmix.port` has to
 * land on `totalmix[0].port`, or the value is written onto the array object
 * itself and silently thrown away by JSON.stringify. */
function resolveConfigPath(target, path) {
  const parts = path.split(".");
  if (parts[0] === "totalmix" && Array.isArray(target.totalmix)) {
    if (!target.totalmix.length) target.totalmix.push({});
    parts.splice(1, 0, "0");
  }
  return parts;
}

function getConfigValue(target, path) {
  let node = target;
  for (const part of resolveConfigPath(target, path)) {
    if (node === undefined || node === null) return undefined;
    node = node[part];
  }
  return node;
}

function setConfigValue(target, path, value) {
  const parts = resolveConfigPath(target, path);
  let node = target;
  for (const part of parts.slice(0, -1)) {
    node[part] = node[part] ?? {};
    node = node[part];
  }
  node[parts.at(-1)] = value;
}

async function loadConfig() {
  try {
    const config = await request("/api/config");
    $("#config-editor").value = JSON.stringify(config, null, 2);
    for (const field of $$("#setup-form [name]")) {
      const value = getConfigValue(config, field.name);
      if (value === undefined || value === null) continue;
      field.value = typeof value === "boolean" ? String(value) : value;
    }
    await loadMIDIPorts();
  } catch (err) { notify(`Config: ${err.message}`, "error"); }
}

async function loadMIDIPorts() {
  try {
    const ports = await request("/api/midi/ports");
    fillPortSelect('[name="device.midi_port_in"]', ports.inputs, ports.active?.midi_port_in);
    fillPortSelect('[name="device.midi_port_out"]', ports.outputs, ports.active?.midi_port_out);
    const found = ports.discovery?.found;
    $("#discover-note").textContent = found
      ? `${ports.discovery.model} via ${ports.discovery.method}`
      : ports.discovery?.detail || "no detection run yet";
  } catch (err) { $("#discover-note").textContent = err.message; }
}

function fillPortSelect(selector, ports, active) {
  let field = $(selector);
  if (!field || !Array.isArray(ports)) return;
  if (field.tagName !== "SELECT") {
    const select = document.createElement("select");
    select.name = field.name;
    field.replaceWith(select);
    field = select;
  }
  field.innerHTML = [`<option value="-1">Auto detect</option>`]
    .concat(ports.map((p) => `<option value="${p.number}">${p.number}: ${esc(p.name)}${p.match ? " *" : ""}</option>`))
    .join("");
  field.value = String(active ?? -1);
}

/* --------------------------------------------------------------- surround */

/* A surround display built from what RMEdiy actually receives.
 *
 * DigiCheck's panel is driven by audio: its goniometer, phase correlation
 * and spectrum all need samples. TotalMix's OSC feed carries peak levels per
 * channel and nothing else, so those three cannot be computed here and are
 * not faked. What levels do support is the part that matters most - where
 * the energy sits across the speaker layout - plus the level difference
 * between pairs, which is labelled as such rather than as correlation.
 *
 * Angles are the ITU layout, clockwise from straight ahead. */
const SURROUND_LAYOUTS = {
  stereo: [
    { id: "L", label: "L", angle: -30 },
    { id: "R", label: "R", angle: 30 },
  ],
  quad: [
    { id: "L", label: "L", angle: -45 },
    { id: "R", label: "R", angle: 45 },
    { id: "SL", label: "SL", angle: -135 },
    { id: "SR", label: "SR", angle: 135 },
  ],
  "5.1": [
    { id: "L", label: "L", angle: -30 },
    { id: "R", label: "R", angle: 30 },
    { id: "C", label: "C", angle: 0 },
    { id: "LFE", label: "LFE", angle: 180, lfe: true },
    { id: "SL", label: "SL", angle: -110 },
    { id: "SR", label: "SR", angle: 110 },
  ],
  "7.1": [
    { id: "L", label: "L", angle: -30 },
    { id: "R", label: "R", angle: 30 },
    { id: "C", label: "C", angle: 0 },
    { id: "LFE", label: "LFE", angle: 180, lfe: true },
    { id: "SL", label: "SL", angle: -90 },
    { id: "SR", label: "SR", angle: 90 },
    { id: "RL", label: "RL", angle: -150 },
    { id: "RR", label: "RR", angle: 150 },
  ],
};

/* Which pairs are worth comparing, per layout. */
const SURROUND_PAIRS = {
  stereo: [["L", "R"]],
  quad: [["L", "R"], ["SL", "SR"], ["L", "SL"], ["R", "SR"]],
  "5.1": [["L", "C"], ["C", "R"], ["L", "R"], ["L", "SL"], ["R", "SR"], ["SL", "SR"]],
  "7.1": [["L", "C"], ["C", "R"], ["L", "R"], ["SL", "SR"], ["RL", "RR"], ["L", "SL"], ["R", "SR"]],
};

const surroundState = { layout: "5.1", bus: "out", base: 0, style: "digital" };

/* A surround config is { layout, patch? }. The page's own is surroundState;
 * a dash card builds one from its options (dashSurroundCfg), so two scopes
 * can watch different speakers - the inputs on one, the outputs on another.
 * Anything a card leaves unset falls back to what the page does. */
function surroundSpeakers(cfg = surroundState) {
  return SURROUND_LAYOUTS[cfg.layout] || SURROUND_LAYOUTS["5.1"];
}

/* Speaker n reads meter key `{bus}/{base + n}`. The order is the channel
 * order of the layout, which is how interfaces lay surround out. */
/* The speakers and their raw levels.
 *
 * Raw, deliberately. This used to run everything through ballistic() here,
 * and then each face integrated again on top - drawVU with a 300 ms VU
 * constant, so two low-passes in series and an effective settling time of
 * about a second. That is what made the surround view feel unresponsive
 * while the same data on the home page felt fine: not the paint, which takes
 * 0.6 ms, but a meter being smoothed twice.
 *
 * It also quietly broke the Dorrough: its floating segment is supposed to be
 * the true peak, and it was reading an already peak-smoothed value, so the
 * gap to the average - the whole point of the display - was too small.
 *
 * So the levels leave here untouched and every consumer applies exactly one
 * ballistic, the one its face calls for. */
/* ------------------------------------------------- surround speaker patch */

/* Build the patch dialog's rows: one select per speaker in the current
 * layout, listing every channel RMEdiy knows about. The option value is the
 * meter key, so a speaker can sit on any bus rather than being stuck on the
 * one the toolbar has selected - a monitor controller fed from playback
 * while the rest of the layout is on outputs is an ordinary thing to have. */
function buildSurroundPatch() {
  const host = $("#surround-patch-rows");
  if (!host) return;
  const patch = meterOpts.surroundPatch?.[surroundState.layout] || {};
  const channels = (state.channels || []).slice().sort((a, b) =>
    a.type === b.type ? a.index - b.index : a.type.localeCompare(b.type));

  host.textContent = "";
  for (const [i, speaker] of surroundSpeakers().entries()) {
    const fallback = `${surroundState.bus}/${surroundState.base + i}`;
    const row = document.createElement("label");
    row.className = "patch-row";

    const name = document.createElement("span");
    name.className = "patch-label";
    name.textContent = speaker.label + (speaker.lfe ? " (LFE)" : "");
    row.appendChild(name);

    const select = document.createElement("select");
    select.dataset.speaker = speaker.id;

    const auto = document.createElement("option");
    auto.value = "";
    const fallbackName = state.channelsByKey.get(fallback)?.name;
    auto.textContent = `Default — ${fallback}${fallbackName ? ` (${fallbackName})` : ""}`;
    select.appendChild(auto);

    for (const ch of channels) {
      const opt = document.createElement("option");
      opt.value = ch.key;
      opt.textContent = `${ch.key} — ${ch.name}`;
      select.appendChild(opt);
    }
    select.value = patch[speaker.id] || "";
    row.appendChild(select);
    host.appendChild(row);
  }

  const note = $("#surround-patch-note");
  if (note) {
    note.textContent = surroundIsPatched()
      ? "Patched. First channel no longer applies to the speakers set here."
      : "Following First channel in the layout's own order.";
  }
}

function setSurroundPatch(speakerID, key) {
  if (!meterOpts.surroundPatch) meterOpts.surroundPatch = {};
  const layout = surroundState.layout;
  const patch = { ...(meterOpts.surroundPatch[layout] || {}) };
  if (key) patch[speakerID] = key;
  else delete patch[speakerID];
  // Drop an empty layout rather than keeping {} around, so surroundIsPatched
  // and the saved options both stay honest about whether anything is set.
  if (Object.keys(patch).length) meterOpts.surroundPatch[layout] = patch;
  else delete meterOpts.surroundPatch[layout];
  saveMeterOpts();
  state.dirty.meters = true;
}

function clearSurroundPatch() {
  if (meterOpts.surroundPatch) delete meterOpts.surroundPatch[surroundState.layout];
  saveMeterOpts();
  state.dirty.meters = true;
}

/* Which channel a speaker reads.
 *
 * The default is positional - speaker n is channel base+n, in the layout's
 * own order - because that is how interfaces usually lay surround out. It is
 * only usually, though, and a wrong guess here is not obviously wrong on
 * screen: the scope draws a plausible shape out of whatever channels it was
 * handed. On this rig the 5.1 default puts SL on output 4, which is a Back
 * Center speaker, and nothing about the picture says so.
 *
 * So the patch wins where it is set, per layout, and anything unset falls
 * back to the old behaviour. Keeping it per layout means switching between
 * 5.1 and 7.1 does not throw away the mapping for the one you left. */
function surroundKeyFor(speaker, index, cfg = surroundState) {
  // A card's own choice for this speaker, then the page's patch for the
  // layout, then the page's bus and first channel in layout order.
  const own = cfg.patch?.[speaker.id];
  if (own) return own;
  const mapped = meterOpts.surroundPatch?.[cfg.layout || surroundState.layout]?.[speaker.id];
  if (mapped) return mapped;
  return `${surroundState.bus}/${surroundState.base + index}`;
}

function surroundIsPatched() {
  const patch = meterOpts.surroundPatch?.[surroundState.layout];
  return Boolean(patch && Object.keys(patch).length);
}

function surroundLevels(now, cfg = surroundState, face = "digital") {
  const speakers = surroundSpeakers(cfg);
  return speakers.map((speaker, i) => {
    const key = surroundKeyFor(speaker, i, cfg);
    const raw = meterLevel(key, face);
    return { ...speaker, key, db: raw ?? MIN_DB, present: raw !== undefined };
  });
}

/* Resolve one channel's raw level into what its face should show.
 *
 * Called exactly once per channel per frame - the ballistics are keyed in a
 * shared map, so calling twice advances the integrator twice and silently
 * halves the time constant. Every painter takes resolved levels rather than
 * resolving its own.
 *
 * `db` is what the face draws. `raw` is kept alongside because a Dorrough
 * needs both: the bar is the VU average and the floating segment is the true
 * peak, and the gap between them is the only reason to have the display.
 */
// Which meter keys are currently an LFE. The trim has to be applied in
// resolveLevel - the one place a raw level becomes a displayed one - or the
// same channel reads one way in the scope and another in the meter faces
// beside it, which is exactly what happened: the scope added the trim at its
// own draw site and nothing else did. The flat walls have no speaker table,
// so they need the mapping resolved to keys.
let lfeKeyCache = new Set(), lfeKeySig = null, lfeKeyPatch = null;
function lfeKeys() {
  const patch = meterOpts.surroundPatch?.[surroundState.layout] || null;
  const sig = `${surroundState.layout}|${surroundState.bus}|${surroundState.base}`;
  if (sig !== lfeKeySig || patch !== lfeKeyPatch) {
    lfeKeySig = sig;
    lfeKeyPatch = patch;
    lfeKeyCache = new Set(surroundSpeakers()
      .map((sp, i) => (sp.lfe ? surroundKeyFor(sp, i) : null))
      .filter(Boolean));
  }
  return lfeKeyCache;
}

function resolveLevel(speaker, now, asked) {
  const style = levelFace(asked);
  const raw = speaker.db;
  const isLfe = !!speaker.lfe || lfeKeys().has(speaker.key);
  let db;
  let peak;
  if (style === "analogue") {
    // A real VU integrates the signal, not its level, and 300 ms is the
    // standard. It is slow on purpose; that is what a VU is.
    db = vuBallistic(`vu:${speaker.key}`, raw, now);
  } else if (style === "dorrough") {
    db = averageBallistic(`avg:${speaker.key}`, raw, now);
    /* The Dorrough's second reading is an instantaneous *peak*, which on
     * the hardware is a detector - fast attack, defined release - not the
     * bare sample. Drawn from the bare sample it sat below the average
     * whenever the signal was decaying, because the average is an
     * integrator and lags above a falling level: the face printed
     * "avg -48.1  pk -48.5", a negative crest factor, which cannot
     * happen on a peak meter. Same detector the digital ladders use, on
     * its own key so two faces over one channel never advance each
     * other's integrator - the fault paintSurround was built to avoid.
     * Resolved here because resolveLevel is the one place a raw level
     * becomes a displayed one, once per channel per frame. */
    peak = ballistic(`dpk:${speaker.key}`, raw, now) ?? MIN_DB;
  } else {
    db = ballistic(`pk:${speaker.key}`, raw, now) ?? MIN_DB;
  }
  // A stereo cell is two mono meters side by side, the way TotalMix draws it -
  // not one bar showing the louder half. Each side integrates under its own
  // key, so they move independently.
  let sides;
  if (speaker.keys && speaker.keys.length > 1) {
    sides = speaker.keys.map((key, i) => {
      const values = meterValues(key, style);
      const sraw = values.length ? Math.max(...values) : undefined;
      const input = sraw === undefined ? MIN_DB : sraw;
      let sdb;
      let speak;
      if (style === "dorrough") {
        sdb = averageBallistic(`avg:${key}`, input, now);
        speak = ballistic(`dpk:${key}`, input, now) ?? MIN_DB;
      } else if (style === "analogue") {
        sdb = vuBallistic(`vu:${key}`, input, now);
      } else {
        sdb = ballistic(`pk:${key}`, input, now) ?? MIN_DB;
      }
      return { key, lfe: isLfe, raw: input, db: lfeTrimmed(sdb, isLfe), dbTrue: sdb,
        peak: speak === undefined ? undefined : lfeTrimmed(speak, isLfe),
        present: sraw !== undefined, side: i ? "R" : "L" };
    });
  }
  /* The trim shifts only what is drawn. dbTrue stays the real level, which
   * is what the numeric readouts print, and they say the trim is on.
   *
   * It has to move the peak with the bar. It did not, so on the one
   * channel it applies to - the LFE - the Dorrough's persistence bar sat
   * 10 dB above its own peak dot, which is impossible on a peak meter,
   * and at a quiet moment the untrimmed dot fell off the bottom of the
   * scale and the face printed "avg -41.4  pk --". That is what the
   * subwoofer looking wrong and jumpy was: not the data, which arrives
   * at 21 Hz with no stalls, but two marks on one channel being drawn
   * against different scales. */
  return {
    ...speaker, raw, db: lfeTrimmed(db, isLfe), dbTrue: db, lfe: isLfe, sides,
    peak: peak === undefined ? undefined : lfeTrimmed(peak, isLfe),
  };
}

/* A flat offset, the same at every level, so the sub moves exactly as its
 * data does - one dB of signal is one dB of bar.
 *
 * Two earlier versions each made the sub stutter. All or nothing at MIN_DB
 * (-65) jumped ten dB every time the level crossed it, and a sub's peak
 * reading is a sawtooth that decays through -65 after every note. Fading the
 * trim in over -65..-55 removed the jump but drew every dB in that band as
 * two, which is where a quiet sub lives, and it looked worse.
 *
 * Only "no data" is exempt: a channel with no reading resolves to exactly
 * MIN_DB, and lifting that would float an LFE that is not there onto the
 * scale. A real reading below -65 is lifted like any other and simply stays
 * under the floor. */
function lfeTrimmed(db, isLfe) {
  const trim = meterOpts.lfeTrim || 0;
  if (!isLfe || !trim || db === MIN_DB || !(db > -Infinity)) return db;
  return db + trim;
}

/* The level to print. The trim moves the marks on the face, never a figure:
 * a number is read as what the device reported. */
function printedLevel(db, speaker) {
  return speaker.lfe && db > MIN_DB ? db - (meterOpts.lfeTrim || 0) : db;
}

/* Split a bar run into one lane per side. Two mono meters in a stereo cell
 * share the cell's bar rectangle rather than each getting a full-width one,
 * so a stereo strip stays the same width as a mono strip beside it. */
function barLanes(start, extent, count, gap = 2) {
  if (count <= 1) return [{ start, extent }];
  const lane = (extent - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, i) => ({ start: start + i * (lane + gap), extent: lane }));
}

/* The Dorrough average.
 *
 * Not a VU. Integrating amplitude and then taking the logarithm, as a VU
 * does, is very slow in dB terms near the bottom of the scale - measured at
 * the time against a throttled 4 Hz level stream it came out at an effective
 * 1736 ms, against TotalMix's own 453 ms, and that is what made the display
 * feel dead. The conclusion holds at 20 Hz; only the source rate has moved.
 *
 * A Dorrough is a fast, readable loudness display, so this smooths in the dB
 * domain instead, where the response is symmetric and the time constant means
 * what it says. */
const averageTau = () => meterOpts.avgTauMs / 1000;
const averageLevels = new Map();

function averageBallistic(key, db, now) {
  if (steppedThisFrame("a|", key, now) && averageLevels.has(key)) return averageLevels.get(key);
  const dt = lastFrameAt ? Math.min((now - lastFrameAt) / 1000, 0.25) : 0;
  const target = db === undefined || db === null ? MIN_DB : db;
  const previous = averageLevels.get(key);
  if (previous === undefined || dt <= 0) {
    averageLevels.set(key, target);
    return target;
  }
  const alpha = 1 - Math.exp(-dt / averageTau());
  const value = previous + (target - previous) * alpha;
  averageLevels.set(key, value);
  return value;
}

/* VU ballistics, for the analogue style.
 *
 * A VU meter is not a peak meter: it integrates, reaching 99% of a step in
 * about 300 ms, and it falls at the same rate. That lag is the whole point -
 * it reads loudness rather than peaks - so it is modelled as a first-order
 * lag on the linear amplitude, not on dB. */
const vuTau = () => meterOpts.vuTauMs / 1000;
// 0 VU in dBFS. -18 is the EBU alignment and the usual default; -20 is
// SMPTE, and some broadcast chains use -14. A setting, read per frame.
const vuReference = () => meterOpts.reference;
const vuLevels = new Map();

function vuBallistic(key, db, now) {
  if (steppedThisFrame("v|", key, now) && vuLevels.has(key)) {
    const held = vuLevels.get(key);
    return held <= 0 ? -Infinity : 20 * Math.log10(held);
  }
  const dt = lastFrameAt ? Math.min((now - lastFrameAt) / 1000, 0.25) : 0;
  const target = db === undefined || db === null ? 0 : Math.pow(10, db / 20);
  const previous = vuLevels.get(key) ?? 0;
  // 1 - e^(-dt/tau) is the exact step response, so the lag is right at any
  // frame rate rather than only at 60 fps.
  const alpha = dt > 0 ? 1 - Math.exp(-dt / vuTau()) : 0;
  const value = previous + (target - previous) * alpha;
  vuLevels.set(key, value);
  return value <= 0 ? -Infinity : 20 * Math.log10(value);
}

/* Container widths, measured at most once per frame.
 *
 * hidpi() writes canvas.style.width and the next line read
 * parentElement.clientWidth, which forces the engine to lay the page out
 * again before it can answer - a synchronous reflow on every canvas, every
 * frame. Measurements are cached and dropped on resize, theme change and
 * view switch, which is when they can actually differ. */
/* A WeakMap, because the keys are DOM nodes. The rows are rebuilt whenever
 * the visible set changes, and a strong Map would hold every discarded
 * parent alive for the life of the page. */
let widthCache = new WeakMap();
let heightCache = new WeakMap();
// The rig screens' own sizes; see screenSize().
let screenSizes = new WeakMap();

/* A dash card has a height of its own, so a painter inside one fills it
 * rather than computing one. Everywhere else the parent has no height and
 * the painter's own figure stands - which is why this tests for the dash
 * attribute rather than for a non-zero clientHeight: .dash-canvas and the
 * overview panels both have a CSS min-height, so "the parent has a height"
 * is true in places where it means nothing. */
function hostHeight(canvas, fallback) {
  if (canvas.dataset.dash === undefined) return fallback;
  const parent = canvas.parentElement;
  if (!parent) return fallback;
  let h = heightCache.get(parent);
  if (h === undefined) {
    h = parent.clientHeight || 0;
    heightCache.set(parent, h);
  }
  return h > 24 ? h : fallback;
}

function hostWidth(canvas, fallback) {
  const parent = canvas.parentElement;
  if (!parent) return fallback;
  let w = widthCache.get(parent);
  if (w === undefined) {
    w = parent.clientWidth || fallback;
    widthCache.set(parent, w);
  }
  return w;
}

function invalidateWidths() {
  laneGeometry = null;
  bridgeHeight = 0;
  widthCache = new WeakMap();
  heightCache = new WeakMap();
  screenSizes = new WeakMap();
}

/* Every cached size is a measurement of a box, so the box changing is the
 * one signal that matters - and relying on each call site to remember is
 * how the dash ended up painting canvases at the size a card used to be.
 * A drag-resize, a neighbour reflowing the grid and a font change all land
 * here; the window listener below stays for the cases with no observed box. */
const sizeWatch = typeof ResizeObserver === "function"
  ? new ResizeObserver(() => { invalidateWidths(); })
  : null;
function watchSize(el) {
  if (sizeWatch && el && !el.dataset.sizeWatched) {
    el.dataset.sizeWatched = "1";
    sizeWatch.observe(el);
  }
}

window.addEventListener("resize", () => {
  invalidateWidths();
  invalidateTheme();
  /* The strips are sized from the window, so a resize re-measures.
     It runs before the repaint below rather than after, or the canvases
     size themselves against the height the strips are about to stop
     having. */
  fitMixerHeight();
  // A canvas keeps its last frame forever, so a section curve left unpainted
  // after a resize shows the old width's drawing stretched.
  state.dirty.adi = true;
  state.dirty.eq = true;
});

function hidpi(canvas, cssWidth, cssHeight) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(cssWidth));
  const h = Math.max(1, Math.round(cssHeight));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  // Both dimensions, or CSS stretches the bitmap: the square scope became an
  // ellipse and the meter grid was drawn at one width and displayed at
  // another, which is what cut the labels and the bar outlines.
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/* Theme colours, read once.
 *
 * These were read with getComputedStyle on every draw call - ten or more per
 * channel, per frame. getComputedStyle forces a style resolution, so a
 * six-channel surround view at 30 fps asked the engine to recompute styles
 * about two thousand times a second. That, not the data rate, is what made
 * the meters stutter: the levels arrive over the websocket already, nothing
 * in the paint path waits on a request.
 *
 * The values only change when the theme does, so they are cached and the
 * cache is dropped on the theme toggle. */
let themeCache = null;

const THEME_KEYS = [
  "--line", "--line-hot", "--text", "--text-dim", "--text-faint",
  "--neon", "--neon-2", "--ok", "--warn", "--bad", "--sunken", "--panel",
  "--meter-low", "--meter-mid", "--meter-high", "--meter-clip",
  "--meter-track", "--meter-peak",
];

function theme() {
  if (themeCache) return themeCache;
  const style = getComputedStyle(document.documentElement);
  themeCache = {};
  for (const key of THEME_KEYS) {
    themeCache[key] = style.getPropertyValue(key).trim() || "#888";
  }
  // Pre-mixed translucent fills: color-mix() in a canvas fillStyle is parsed
  // on every assignment, so the strings are built once too.
  themeCache.scopeFill = `color-mix(in srgb, ${themeCache["--neon"]} 22%, transparent)`;
  themeCache.lfeFill = `color-mix(in srgb, ${themeCache["--neon-2"]} 30%, transparent)`;
  return themeCache;
}

function invalidateTheme() { themeCache = null; laneGeometry = null; }

function cssVar(name, fallback) {
  const value = theme()[name];
  return value && value !== "#888" ? value : fallback;
}

/* The polar scope: a spoke per speaker, its length the level, and the
 * enclosing polygon filled so the shape of the mix is readable at a glance. */
/* The surround scope, modelled on DigiCheck's.
 *
 * Three things separate a readable scope from a scribble, and this had none
 * of them.
 *
 * The points must be walked in *angular* order. They were being connected in
 * channel order, which for 7.1 is L(-30) R(30) C(0) SL(-90) SR(90) RL(-150)
 * RR(150) - a path that crosses itself four times, so the display was a star
 * of intersecting lines rather than an outline of where the energy is.
 *
 * The outline is a closed spline, not a polygon. Straight chords between
 * seven samples read as a spiky star; DigiCheck's bulges smoothly between
 * speakers, which is what makes a shape rather than a graph.
 *
 * And there are two traces: a filled instantaneous shape and a peak-hold
 * outline standing off it. The gap between the two is the information -
 * one trace alone cannot show you that a channel just transient-ed. */

/* The outline, built in polar form so it cannot cross itself.
 *
 * A closed Catmull-Rom through the points in Cartesian space is the obvious
 * way to smooth seven samples, and it is wrong here: with neighbouring
 * speakers at very different levels the curve overshoots, loops past the
 * centre and crosses itself. A meter whose outline knots is lying about the
 * field. Interpolating the *radius* as a function of angle instead gives a
 * curve that is star-shaped about the centre by construction - every ray
 * from the middle meets it exactly once - so it is always simple, however
 * lopsided the mix. The smoothing is a Catmull-Rom on r over the angle gaps,
 * clamped to the samples so the curve never reads higher than the data. */
function radialOutline(ctx, cx, cy, samples, steps = 14) {
  const n = samples.length;
  if (n === 0) return;
  if (n < 3) {
    samples.forEach((p, i) => {
      const x = cx + Math.cos(p.rad) * p.r;
      const y = cy + Math.sin(p.rad) * p.r;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    return;
  }
  const at = (i) => samples[((i % n) + n) % n];
  // Angles unwrapped so the step from the last sample back to the first is a
  // forward arc rather than a sweep all the way round backwards.
  const TAU = Math.PI * 2;
  let first = true;
  for (let i = 0; i < n; i++) {
    const a = at(i);
    const b = at(i + 1);
    const r0 = at(i - 1).r;
    const r1 = a.r;
    const r2 = b.r;
    const r3 = at(i + 2).r;
    let span = b.rad - a.rad;
    while (span <= 0) span += TAU;
    const lo = Math.min(r1, r2);
    const hi = Math.max(r1, r2);
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      // Catmull-Rom on the radius, then clamped between the two samples it
      // joins: smoothing may round a corner, never invent a louder channel.
      const r = Math.min(hi, Math.max(lo, 0.5 * (
        2 * r1 +
        (r2 - r0) * t +
        (2 * r0 - 5 * r1 + 4 * r2 - r3) * t2 +
        (3 * r1 - r0 - 3 * r2 + r3) * t3)));
      const rad = a.rad + span * t;
      const x = cx + Math.cos(rad) * r;
      const y = cy + Math.sin(rad) * r;
      if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
    }
  }
}

const SCOPE_MAX = 640;

function paintSurroundScope(now, levels, target) {
  const canvas = target || $("#surround-scope");
  if (!canvas || !canvas.parentElement) return;
  /* Fill the box and centre in it, rather than draw a square of one size on
   * a canvas of another.
   *
   * The scope used to clamp itself to 420px and size the bitmap to that,
   * while .dash-canvas canvas carries width: 100% - which beats the inline
   * width hidpi sets, so the browser stretched a 420px bitmap across a wider
   * card and left its height alone. Every coordinate was then computed from
   * the pre-stretch size, so the plot sat up and to the left of the rings a
   * reader measures it against, and the whole picture was subtly oval. It
   * looks like a centring bug and is really a sizing one.
   *
   * The radius still comes from the smaller dimension, so the field stays
   * round in a card of any shape; only the empty margin changes. */
  /* Bounded, because a square that follows its column's width has no
   * upper limit and the column is half a desktop window.
   *
   * The 420px clamp that used to be here was removed when the dash card
   * needed the scope to fill it, and nothing replaced it on the surround
   * page - where .scope-wrap is width:100%, so on a 2560px display the
   * field came out about 1240px across with a ring of empty space round
   * it, beside a channel panel holding six 70px meters. Bigger is not
   * more readable past the point where the whole picture stops fitting
   * in one look: the useful size is set by the screen's shorter axis,
   * not its longer one. A dash card still fills itself, because there
   * the user chose the card's size. */
  let boxW = Math.max(200, hostWidth(canvas, 320));
  let boxH = Math.max(160, hostHeight(canvas, boxW));
  if (canvas.dataset.dash === undefined) {
    const vh = Number(window.innerHeight) || 900;
    boxW = Math.max(200, Math.min(boxW, Math.round(vh * 0.68), SCOPE_MAX));
    boxH = boxW;
  }
  const ctx = hidpi(canvas, boxW, boxH);
  const cx = boxW / 2;
  const cy = boxH / 2;
  const radius = Math.min(boxW, boxH) / 2 - 34;

  ctx.clearRect(0, 0, boxW, boxH);
  const t = theme();
  const line = t["--line"];
  const dim = t["--text-dim"];
  const neon = t["--neon"];
  const neon2 = t["--neon-2"];

  // Rings every 10 dB down from the top of the scale, the outermost solid so
  // the edge of the field is unambiguous.
  ctx.lineWidth = 1;
  ctx.font = `9px ${CANVAS_FONT}`;
  for (let i = 1; i <= 4; i++) {
    const r = (radius * i) / 4;
    ctx.strokeStyle = line;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  const floor = meterFloor(now);
  const spokes = levels.filter((sp) => !sp.lfe);
  const points = [];
  const peaks = [];

  for (const speaker of spokes) {
    const rad = ((speaker.angle - 90) * Math.PI) / 180;
    const fraction = meterPercent(speaker.db, floor) / 100;
    /* The scope holds its own peaks rather than taking TotalMix's.
     *
     * The device holds come off a second OSC slot that only sends when
     * a hold *moves*, which is right for a ladder - every reading is
     * still exact and a missed frame costs nothing. The scope is one
     * closed outline through every speaker at once, so a trace whose
     * vertices update at different moments is not a shape the desk
     * ever had: one spoke jumps while its neighbours sit, and the
     * outline flexes in a way that reads as the mix moving. The local
     * ballistic advances every spoke on the same frame clock, so the
     * held trace stays a coherent outline, and the fall rate is the
     * one in the settings sheet rather than the device's own. */
    const peakDb = state.peakHold
      ? peakFor(`scope:${speaker.key || speaker.id}`, speaker.db, now)
      : speaker.db;
    points.push({ rad, r: radius * fraction, angle: speaker.angle });
    peaks.push({ rad, r: radius * (meterPercent(peakDb, floor) / 100), angle: speaker.angle });

    ctx.strokeStyle = line;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(rad) * radius, cy + Math.sin(rad) * radius);
    ctx.stroke();

    // Ticks along the spoke at each ring, so a radius can be read off the
    // axis it belongs to instead of counting circles.
    for (let i = 1; i <= 4; i++) {
      const rr = (radius * i) / 4;
      const nx = -Math.sin(rad);
      const ny = Math.cos(rad);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(rad) * rr - nx * 3, cy + Math.sin(rad) * rr - ny * 3);
      ctx.lineTo(cx + Math.cos(rad) * rr + nx * 3, cy + Math.sin(rad) * rr + ny * 3);
      ctx.stroke();
    }

    const lx = cx + Math.cos(rad) * (radius + 16);
    const ly = cy + Math.sin(rad) * (radius + 16);
    ctx.fillStyle = speaker.present ? t["--text"] : dim;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(speaker.label, lx, ly);
  }

  // Angular order, not channel order. Without this the path self-intersects.
  const byAngle = (a, b) => a.angle - b.angle;
  points.sort(byAngle);
  peaks.sort(byAngle);

  if (points.length >= 2) {
    if (state.peakHold && peaks.length >= 2) {
      // Not --neon-2: that is the LFE disc sitting in the middle of the same
      // picture, and two unrelated things in one colour read as one thing.
      // The peak trace is the meter-peak violet every other face uses for a
      // held peak, and it is told apart from the live edge by weight and
      // opacity rather than by a dash: a hairline at partial alpha against
      // a 2px solid neon. Nothing else in this design dashes a line, and a
      // dashed stroke here read as a selection marquee rather than as a
      // reading.
      ctx.beginPath();
      radialOutline(ctx, cx, cy, peaks);
      ctx.closePath();
      ctx.strokeStyle = holdColour(t) || t["--meter-high"];
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    radialOutline(ctx, cx, cy, points);
    ctx.closePath();
    ctx.fillStyle = t.scopeFill;
    ctx.fill();
    ctx.strokeStyle = neon;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // The sub has no direction, so it gets no spoke: a filled disc at the
  // centre, in the second accent so it never reads as a directional channel.
  const lfe = levels.find((sp) => sp.lfe);
  if (lfe) {
    // The sub carries a band, not a full-range mix, so it sits well below
    // the other channels and on a shared scale reads as nearly silent. The
    // trim is a display offset only - the number in the note is untouched.
    const fraction = meterPercent(lfe.db, floor) / 100;
    const lfeR = 6 + radius * 0.3 * fraction;
    ctx.beginPath();
    ctx.arc(cx, cy, lfeR, 0, Math.PI * 2);
    ctx.fillStyle = t.lfeFill;
    ctx.fill();
    ctx.strokeStyle = neon2;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // In the disc it names. Below it, the outline ran through the letters.
    ctx.fillStyle = lfe.present ? theme()["--text"] : dim;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("LFE", cx, cy);
  }

  const note = [];
  const live = levels.filter((sp) => sp.present).length;
  note.push(`${live}/${levels.length} channels reporting`);
  if (lfe) {
    const trueDb = lfe.dbTrue ?? lfe.db;
    note.push(`LFE ${trueDb <= MIN_DB ? "--" : trueDb.toFixed(1)} dB${
      meterOpts.lfeTrim ? ` (+${meterOpts.lfeTrim} shown)` : ""}`);
  }
  note.push(`${surroundState.bus}/${surroundState.base}\u2026`);
  const noteEl = $("#surround-note");
  if (noteEl) noteEl.textContent = note.join(" · ");
}

/* The channel strip beside the scope, in whichever style is selected. */
function paintSurroundMeters(now, levels, target, style = surroundState.style) {
  paintFaceGrid(now, target || $("#surround-meters"), levels, style,
    { minWidth: 220, fallbackWidth: 320, minHeight: 120 });
}

/* A moving-coil VU face: the arc, the scale, and a needle. */
/* Dorrough-style loudness meter.
 *
 * The thing a Dorrough 40-A does that a VU and a PPM cannot do separately is
 * show both at once on one scale: a solid bar for the average, and a single
 * floating segment running ahead of it for the peak. The gap between the two
 * is the crest factor, read at a glance - a wide gap is a peaky, dynamic
 * signal, a narrow one is something squashed.
 *
 * So the bar uses the VU integration and the floating segment uses the peak
 * ballistics with a hold, which is exactly the pairing the hardware makes.
 * The scale is the 40-A's: -40 to +14 around a 0 reference, with 0 VU at
 * -18 dBFS like the rest of this console. */
/* ------------------------------------------- the ADI-8 QS's own ladder */

/* The ADI-8 QS does not report a level. It reports which of eight bands a
 * channel is in, and drawing that on a continuous scale misrepresents it
 * twice over: the bar lands on an exact number the converter never sent,
 * and the bands are nothing like evenly spaced, so equal steps of the
 * hardware come out as wildly unequal lengths of bar.
 *
 * Chapter 19.2's table: bits 0-2 are the level as eight thresholds and
 * bits 3-5 are limiter gain reduction, A/D channels only. Each step means
 * "below this threshold", so what the unit is saying about step 3 is
 * "somewhere between -12 and -6 dBFS" - a range, not a reading. This face
 * draws the range and prints it as one, because a meter that turns a band
 * into a number is the same mistake as a meter that overstates.
 *
 * The segments are the front panel's own: seven plus OVR, equal width, so
 * one step of the hardware is one segment here. That is the whole point of
 * giving it its own face rather than reusing the dB ladders. */
const ADI8QS_EDGES = [null, -60, -30, -12, -6, -3, -1, 0];
const ADI8QS_LABELS = ["-60", "-30", "-12", "-6", "-3", "-1", "0", "OVR"];

function adi8qsBand(step) {
  if (step <= 0) return "below -60 dBFS";
  if (step >= 7) return "over 0 dBFS";
  return `${ADI8QS_EDGES[step]} to ${ADI8QS_EDGES[step + 1]} dBFS`;
}

function adi8qsSegColour(t, i) {
  if (i >= 7) return t["--meter-clip"];
  if (i >= 5) return t["--meter-high"];
  if (i >= 3) return t["--meter-mid"];
  return t["--meter-low"];
}

function drawADI8QS(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);

  const step = adi8qsStep(speaker.raw !== undefined ? speaker.raw : speaker.db);
  /* The limiter's own reading, on the key madi_levels publishes beside the
   * level. It is A/D only - the table says so - so a D/A channel simply has
   * no gr key and the row is not drawn, rather than drawn empty. */
  const grKey = speaker.key && speaker.key.includes("/ad/")
    ? speaker.key.replace("/ad/", "/gr/") : null;
  const grValues = grKey ? meterValues(grKey) : [];
  const gr = grValues.length ? Math.max(...grValues) : null;

  ctx.font = `600 10px ${CANVAS_FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  ctx.fillText(speaker.label, x + 8, y + 6);

  ctx.textAlign = "right";
  ctx.fillStyle = t["--text-dim"];
  ctx.font = `10px ${CANVAS_FONT}`;
  const note = gr ? `${adi8qsBand(step)}  lim -${gr.toFixed(0)}` : adi8qsBand(step);
  ctx.fillText(note, x + w - 8, y + 6);

  const left = x + 8;
  const span = Math.max(16, w - 16);
  const barY = y + 22;
  const barH = Math.max(7, Math.min(14, h - 40));
  const segW = span / ADI8QS_LABELS.length;
  const gap = segW > 6 ? 2 : 1;
  for (let i = 0; i < ADI8QS_LABELS.length; i += 1) {
    const lit = step >= i + 1;
    ctx.fillStyle = adi8qsSegColour(t, i + 1);
    ctx.globalAlpha = lit ? 1 : 0.22;
    ctx.fillRect(left + i * segW, barY, Math.max(1, segW - gap), barH);
  }
  ctx.globalAlpha = 1;

  /* The limiter row, under the level and only where there is one. The
   * panel's limiter lamps are a separate column of LEDs, not part of the
   * level ladder, and merging them would make a limited channel read as a
   * louder one. */
  let below = barY + barH;
  if (gr !== null && gr > 0 && h >= 52) {
    const grY = barY + barH + 3;
    const grH = Math.max(3, Math.min(5, h - barH - 36));
    const steps = Math.min(7, Math.max(1, Math.round(gr)));
    for (let i = 0; i < 7; i += 1) {
      ctx.fillStyle = t["--meter-clip"];
      ctx.globalAlpha = i < steps ? 0.85 : 0.14;
      ctx.fillRect(left + i * segW, grY, Math.max(1, segW - gap), grH);
    }
    ctx.globalAlpha = 1;
    below = grY + grH;
  }

  // The thresholds, printed under the segments they belong to. They are the
  // panel's own legend and they are what makes the uneven bands readable.
  /* Directly under the bar, not at the bottom of the cell. Pinned to the
   * cell it left a band of empty panel between the segments and the
   * numbers that name them, which reads as two unrelated rows rather than
   * as one meter with a scale. */
  if (h >= 44 && segW >= 18) {
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.fillStyle = t["--text-faint"];
    const ty = Math.min(below + 4, y + h - 12);
    for (let i = 0; i < ADI8QS_LABELS.length; i += 1) {
      ctx.fillText(ADI8QS_LABELS[i], left + i * segW + (segW - gap) / 2, ty);
    }
  }
}

function drawFace(ctx, x, y, w, h, speaker, now, style) {
  // The dial has no orientation to have - it is round.
  /* The converter's own ladder is not a style the user picks. It is what
   * the ADI-8 QS reports, and every other face would turn its eight bands
   * into a number it never sent. */
  if (style === "adi8qs") return drawADI8QS(ctx, x, y, w, h, speaker, now);
  if (style === "analogue") return drawVU(ctx, x, y, w, h, speaker, now);
  if (style === "dorrough") return drawDorrough(ctx, x, y, w, h, speaker, now);
  return drawDigital(ctx, x, y, w, h, speaker, now);
}

const isVertical = () => meterOpts.orientation === "vertical";

/* ------------------------------------------------------- stereo pairing */

/* TotalMix does tell us which channels are stereo - in the matrix, not in a
 * flag.
 *
 * There is no `/stereo` address and `groupflags` is 0 on every send, so the
 * first version of this guessed from channel names and got two of them
 * wrong. The real signal is how TotalMix *addresses* a channel: a stereo
 * pair is one strip, so it appears only at its even index, while two mono
 * channels are each addressed on their own.
 *
 *   /mix/pb/62/.../fader   present      Spotify, left half
 *   /mix/pb/63/.../fader   never sent   because 62+63 are one stereo strip
 *   out as destination 0   present  }   Front(TV) L and R are two discrete
 *   out as destination 1   present  }   mono speaker feeds, so both exist
 *
 * Checked against every pairing the user confirmed - Front L/R, Center and
 * Subwoofer mono; Spotify, Main, Phones 1 and 2 stereo - and it agrees with
 * all eight, which the name heuristic did not. It also covers all 196
 * channels on this desk, because the matrix mentions every one of them.
 *
 * Names are kept only as a fallback for a pair the matrix has not mentioned
 * yet, which happens in the seconds before TotalMix's dump arrives. */

const GENERATED_NAME = /^(Input|Output|Playback|AN|PH|ADAT|AES|SPDIF)\s+\d+$/i;
const SLASH_PAIR = /\d+\s*\/\s*\d+\s*$/;

/* What the pair's own names say, or null where they say nothing.
 *
 * A left-hand name ending "N/M" is TotalMix's label for a stereo pair, and
 * a left-hand name ending in a single number that is this channel's own is
 * its label for a mono one. Both are read back against the indices, so a
 * name only speaks for the channels it actually describes:
 *
 *   index 4,5  "ADAT 5/6"  + anything        -> stereo
 *   index 0,1  "ADAT 1"    + "ADAT 2"        -> mono, two real names
 *   index 4,5  "Mix 1/2"                     -> null, the numbers are not 5/6
 *
 * Returning null rather than false where the names are silent matters: the
 * matrix is the next signal and it is better than a guess. */
function slashPairNames(left, right) {
  const ln = (left.name || "").trim();
  const slash = ln.match(/(\d+)\s*\/\s*(\d+)\s*$/);
  if (slash) {
    const a = Number(slash[1]), b = Number(slash[2]);
    /* Consecutive, odd first - TotalMix's own pair naming. The numbers are
     * NOT checked against the channel index, which is what the first
     * version did and it cost the obvious case: software playback 15/16 is
     * named "ADAT 1/2", because the number is the port within its own
     * block and not the position in the bus. That check rejected the name,
     * fell through to the matrix, and split the pair into "ADAT 1/2" and
     * "Playback 16" - two strips where TotalMix shows one. */
    if (b === a + 1 && a % 2 === 1) return true;
    return null;
  }
  // Two real names, each ending in its own number, is two channels. This is
  // the "ADAT 1" beside "ADAT 2" case, where the matrix can be silent
  // because neither is routed anywhere yet.
  const lone = (ch) => {
    const n = (ch.name || "").trim();
    const m = n.match(/(\d+)\s*$/);
    return Boolean(m) && Number(m[1]) === ch.index + 1 && !/\//.test(n);
  };
  if (lone(left) && lone(right) && !isDefaultName(left) && !isDefaultName(right)) return false;
  return null;
}

/* A name TotalMix or RMEdiy made up, rather than one someone typed. */
function isDefaultName(ch) {
  const n = (ch.name || "").trim();
  if (SLASH_PAIR.test(n)) return false;
  if (!GENERATED_NAME.test(n)) return false;
  const num = Number(n.match(/(\d+)\s*$/)?.[1]);
  return Number.isFinite(num) && Math.abs(num - (ch.index + 1)) <= 1;
}

function pairKey(ch) { return `${ch.bus}/${ch.index}`; }

/* Which indices the matrix addresses, per bus. Inputs and playbacks appear
 * as sources; outputs are the destinations, whatever bus feeds them. */
function addressedIndices() {
  const pools = { in: new Set(), pb: new Set(), out: new Set() };
  for (const send of state.sends || []) {
    if (pools[send.bus]) pools[send.bus].add(send.source);
    pools.out.add(send.destination);
  }
  return pools;
}

/* Can this channel head a pair at all? Only an even index with the next one
 * present, so the badge is hidden where toggling would mean nothing. */
function adjacentTo(ch) {
  if (ch.index % 2 !== 0) return false;
  return state.channels.some((c) => c.bus === ch.bus && c.index === ch.index + 1);
}

/* The guess is exact wherever the matrix has spoken, but a user can still
 * disagree - and before the dump lands there is only the name to go on - so
 * every strip carries an override that is remembered. */
function togglePair(key) {
  const group = channelGroups().groups.find((g) => pairKey(g.members[0]) === key);
  meterOpts.pairOverrides[key] = group && group.stereo ? "mono" : "stereo";
  saveMeterOpts();
  pairCache.signature = "";
  const host = $("#overview-meters");
  if (host) host._keys = "";
  signalCache.signature = "";
  state.dirty.overview = state.dirty.bridge = true;
}

/* The pairing for the current channel list, recomputed only when that list,
 * the matrix or the settings change. */
let pairCache = { signature: "", groups: [], byKey: new Map() };

function channelGroups() {
  const signature = [
    state.channels.length,
    (state.sends || []).length,
    meterOpts.stereo,
    JSON.stringify(meterOpts.pairOverrides),
    /* The device's stereo flags. They arrive with the enable dump, after
       the channels do, so a cache keyed only on the channel list would
       keep serving the inferred pairing for the life of the page. */
    state.channels.map((c) => ctlValue(`/${c.type}/${c.index}/stereo`) ?? "").join(""),
    state.channels[0]?.key, state.channels[state.channels.length - 1]?.key,
  ].join("|");
  if (pairCache.signature === signature) return pairCache;

  const pools = addressedIndices();
  const groups = [];
  const byKey = new Map();
  const buses = new Map();
  for (const ch of state.channels) {
    if (!buses.has(ch.bus)) buses.set(ch.bus, []);
    buses.get(ch.bus).push(ch);
  }

  for (const [bus, rows] of buses) {
    const pool = pools[bus] || new Set();
    rows.sort((a, b) => a.index - b.index);
    for (let i = 0; i < rows.length; i += 1) {
      const left = rows[i];
      const right = rows[i + 1];
      const adjacentPair = right && left.index % 2 === 0 && right.index === left.index + 1;
      let stereo = false;
      let name = left.name;

      if (meterOpts.stereo && adjacentPair) {
        /* Three signals, in order of how directly they say it.
         *
         * 1. A slash name on the left - "ADAT 5/6", "MA 33/34", "PH 9/10".
         *    That is TotalMix naming the pair itself, and it is checked
         *    against the indices rather than taken on sight, so a channel
         *    someone called "Mix 1/2" sitting at 7 and 8 does not claim a
         *    pairing it is not. It is not a heuristic and it outranks the
         *    matrix: the recording of a live desk has "ADAT 1" through
         *    "ADAT 4" as four monos beside "ADAT 5/6" and "ADAT 7/8" as
         *    two pairs, which is the distinction the names carry and the
         *    send pool does not always reach.
         *
         * 2. The matrix. A stereo pair is one strip, so TotalMix addresses
         *    it only at its even index; two monos are each addressed.
         *
         * 3. The naming convention, for the seconds before the dump lands:
         *    one real name with the right half left on its default.
         */
        /* 0. The device's own answer, which outranks all three below.
         *
         * `/{bus}/{n}/stereo` is published on every channel of every bus -
         * 39 inputs, 41 playback, 54 outputs on this desk - and it agrees
         * with every pairing Udit has confirmed: Front(TV) L and R, Center
         * and Subwoofer read 0, Main, Phones 1, Phones 2 and Spotify read
         * 1. A note in AGENTS.md said this address does not exist over
         * Global OSC and that the pairing therefore had to be inferred;
         * that was wrong, and the three signals below are what the guess
         * cost. They stay only for the seconds before the dump lands. */
        const flag = ctlValue(`/${left.type}/${left.index}/stereo`);
        const slash = slashPairNames(left, right);
        const leftAddressed = pool.has(left.index);
        const rightAddressed = pool.has(right.index);
        if (flag !== null && flag !== undefined) {
          stereo = Number(flag) === 1;
        } else if (slash !== null) {
          stereo = slash;
        } else if (leftAddressed || rightAddressed) {
          stereo = leftAddressed && !rightAddressed;
        } else {
          stereo = !isDefaultName(left) && isDefaultName(right);
        }
        if (stereo && isDefaultName(right)) name = left.name;
      }

      const override = meterOpts.pairOverrides[pairKey(left)];
      if (override === "mono") stereo = false;
      else if (override === "stereo" && adjacentPair) stereo = true;

      const group = stereo
        ? { key: left.key, name, stereo: true, members: [left, right] }
        : { key: left.key, name: left.name, stereo: false, members: [left] };
      groups.push(group);
      for (const m of group.members) byKey.set(m.key, group);
      if (stereo) i += 1;
    }
  }

  pairCache = { signature, groups, byKey };
  return pairCache;
}

/* The real 40-A's scale, from its manual.
 *
 * -25 dB at the first LED to +14 dB at the last, over 40 LEDs, so almost
 * exactly one per dB. This was -40 to +14 over 54 segments, which is not a
 * Dorrough.
 *
 * The spacing is uniform in dB. The manual's own words are "since the
 * desired display is to be logarithmic, the signals are fed to corresponding
 * linear/logarithmic converters" - logarithmic in amplitude, which is the
 * same thing as linear in dB, which is what evenly spaced dB markings mean.
 * There is no expansion around 0 as on some meters.
 *
 * Dorrough calls the bar PERSISTENCE and the dot PEAK, and when the two
 * agree "the last displayed LED [is] brighter than the remainder".
 */
/* The scale is dBFS, and it is the reading, not a translation of it.
 *
 * This face was drawn in VU for a while: the level was shifted by the
 * alignment reference and the readout said VU. On a 40-AES/EBU that is
 * simply wrong - it is an AES/EBU digital meter and its printed scale is
 * dBFS, 0 at the right. Shifting by 18 also made every number on screen
 * disagree with every other number in RMEdiy by 18 dB, so a channel the
 * API reported at -19.3 dBFS read -1.3 on the meter beside it. A meter
 * that has to be mentally un-shifted to be believed is worse than no
 * meter. dB is dB here.
 *
 * The top is 0 dBFS, which is where the scale ends on the hardware, and
 * the bottom is the floor setting - the same one the digital ladders and
 * the surround faces use, so all three agree about what nothing is. There
 * is no cap: a deep floor gives a long scale, which is what a deep floor
 * means, and capping it was how the Floor control came to do nothing at
 * two of its three settings.
 */
const DORROUGH_HI = 0;

function dorroughLo() {
  return Math.round(-meterFloor());
}

/* The fine scale printed between the two bars: plus and minus 2 dB around R,
 * the reference. One LED is 0.1 dB from it, the next 0.2, then 0.2 each, so
 * eleven LEDs either side, which is exactly the width of the amber bands. */
const DORROUGH_FINE = [0.1, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 1.8, 2];
let dorroughFineCache = { ref: null, marks: [] };
function dorroughFineMarks() {
  const ref = vuReference();
  if (dorroughFineCache.ref === ref) return dorroughFineCache.marks;
  const text = (v) => (v < 1 ? String(v).slice(1) : v.toFixed(1));
  // In order of importance, for when there is not room for all of them.
  const steps = [10, 5, 7, 3, 8, 6, 4, 2, 9, 1, 0];
  const marks = [{ db: ref, label: "R" }, { db: DORROUGH_HI, label: "FS" }];
  for (const i of steps) {
    for (const side of [1, -1]) marks.push({ db: ref + side * (i + 1), label: text(DORROUGH_FINE[i]) });
  }
  dorroughFineCache = { ref, marks };
  return marks;
}

/* Where a level stands on the fine scale, as the LED that shows it. */
const dorroughIsFine = () => meterOpts.dorroughMode === "fine";
function dorroughFine(level, lo) {
  if (level <= lo) return lo;
  const ref = vuReference();
  const off = level - ref + 1e-6;
  if (off >= 0) return ref + DORROUGH_FINE.filter((v) => v <= off).length;
  const below = DORROUGH_FINE.findIndex((v) => -v <= off);
  return Math.max(lo, ref - (below < 0 ? DORROUGH_FINE.length + 1 : below + 1));
}

/* Ticks in dBFS: the close marks near the top where the resolution is
 * wanted, then a regular run down through the quiet end, which would
 * otherwise be a long unlabelled stretch. The step is chosen from the
 * span so a -40 floor and a -90 floor both carry a handful of marks. */
let dorroughTickCache = { lo: null, ticks: [] };
function dorroughTicks() {
  const lo = dorroughLo();
  if (dorroughTickCache.lo === lo) return dorroughTickCache.ticks;
  const ticks = [0, -3, -6, -10, -14, -18, -20].filter((v) => v >= lo);
  const extent = -20 - lo;
  const step = extent <= 0 ? 10 : extent <= 20 ? 5 : extent <= 45 ? 10 : 20;
  for (let v = -20 - step; v > lo; v -= step) ticks.push(v);
  /* The end of the scale is always marked, but the regular run may have
   * already put a tick within a couple of dB of it, and two labels that
   * close collide at any width. The nearer one gives way. */
  const lowest = Math.min(...ticks);
  if (lowest - lo >= 4) ticks.push(lo);
  else ticks[ticks.indexOf(lowest)] = lo;
  ticks.sort((a, b) => a - b);
  dorroughTickCache = { lo, ticks };
  return ticks;
}

const dorroughPeaks = new Map();

// dorroughPeak is a fast-attack, held, then slowly falling peak - the
// floating segment. Separate from the shared peakFor() because it has its
// own hold and fall independent of the ladders'.
function dorroughPeak(key, value, now) {
  const held = dorroughPeaks.get(key);
  if (!held || value >= held.value) {
    dorroughPeaks.set(key, { value, at: now });
    return value;
  }
  if (now - held.at < peakHoldMs()) return held.value;
  const dt = (now - held.at - peakHoldMs()) / 1000;
  const fallen = held.value - releaseDbS() * 0.5 * dt;
  if (fallen <= value) {
    dorroughPeaks.set(key, { value, at: now });
    return value;
  }
  return fallen;
}

/* The bands printed on the face, which are what the meter is read by.
 *
 * A Dorrough's scale is not a ramp from quiet to loud. It carries five
 * printed bands - the green persistence range, the gold upper persistence
 * range, the two red reference marks, the amber Normal Peak Range and the
 * red top - and knowing which band the bar has reached is the reading.
 * This face had three thresholds spread over the whole scale instead, so
 * at a -60 dB floor two thirds of it came out one flat colour with no
 * band visible anywhere.
 *
 * The anchors are the hardware's, in dBFS. The colours are this theme's,
 * so the face belongs to the rest of the console; what is copied is the
 * structure - where the bands change, and that the reference marks are a
 * hard break in the middle rather than a step in a gradient. */
/* The colour a held peak is drawn in, for every face that draws one.
 *
 * One resolver so the digital ladder, the VU and both Dorrough
 * orientations cannot disagree - a setting that moves three of the four
 * is worse than no setting, because the one it misses looks like the
 * face is broken rather than like the option did not apply. Returns null
 * for "band", meaning draw the held peak in the colour that part of the
 * scale already uses. */
const HOLD_COLOURS = {
  peak: "--meter-peak",
  clip: "--meter-clip",
  neon: "--neon",
  neon2: "--neon-2",
  text: "--text",
};
function holdColour(t) {
  const token = HOLD_COLOURS[meterOpts.holdColour];
  if (!token) return null;
  return (t && t[token]) || cssVar(token, "#b388ff");
}

/* The per-lane values a Dorrough face draws: one entry for a mono
 * channel, one per side for a stereo pair.
 *
 * It exists because the two faces each built this by hand and drifted.
 * The horizontal one wrote its mono lane as `[{ avg, peak }]` and left
 * `hold` out, so `holdAt` came back null and the held maximum was never
 * drawn - on a mono channel the white marker simply did not appear, and
 * what was on screen was the live peak in its band colour, which is
 * indistinguishable from a peak hold that is working and happens to sit
 * on the peak. The vertical face had it. Nothing threw, and no harness
 * compares one face against the other.
 *
 * `own` is the value the caller already resolved for its readout, passed
 * in rather than recomputed: dorroughValues advances a hold ballistic
 * keyed per channel, so calling it twice in a frame would halve the hold
 * time the same way two painters sharing an integrator halve a time
 * constant. */
function dorroughSides(speaker, now, own) {
  const sides = speaker.sides && speaker.sides.length > 1 ? speaker.sides : null;
  const lanes = sides ? sides.map((side) => dorroughValues(side, now)) : [own];
  if (!dorroughIsFine()) return lanes;
  return lanes.map(({ lo, avg, peak, hold, key }) => ({
    lo, key, avg: dorroughFine(avg, lo), peak: dorroughFine(peak, lo),
    hold: hold === null ? null : dorroughFine(hold, lo),
  }));
}

/* The afterglow round the dot. One LED is the peak; the ones it has just left
 * fade out behind it, and the ones either side of it catch some of its light.
 * Kept per channel and faded by the clock, so a channel on two cards does not
 * fade twice as fast. */
const DORROUGH_GLOW_MS = 70;
const DORROUGH_SPILL = [1, 0.4, 0.16];
const dorroughGlows = new Map();   // key -> { at, dot, led: Map(dB -> 0..1) }

function dorroughGlow(key, dotAt, now) {
  let g = dorroughGlows.get(key);
  if (!g) dorroughGlows.set(key, g = { at: now, dot: null, led: new Map() });
  const fade = Math.exp(-Math.max(0, now - g.at) / DORROUGH_GLOW_MS);
  for (const [db, v] of g.led) {
    if (v * fade < 0.04) g.led.delete(db); else g.led.set(db, v * fade);
  }
  if (dotAt !== null) {
    // Falling, it passes through every LED on the way; rising, it jumps.
    if (g.dot !== null) for (let db = Math.min(g.dot, dotAt + 6); db > dotAt; db -= 1) g.led.set(db, Math.max(g.led.get(db) || 0, 0.7));
    g.led.set(dotAt, 1);
  }
  g.at = now;
  g.dot = dotAt;
  return (db) => Math.max(g.led.get(db) || 0, dotAt === null ? 0 : DORROUGH_SPILL[Math.abs(db - dotAt)] || 0);
}

/* The dark LEDs under the dot and under the held mark.
 *
 * When the bar and the dot come closer than this many LEDs the bar gives way, so the dot is
 * always separate. The average in figures is not touched. The held mark's gap stops above the dot, or above the bar
 * when there is no dot. */
const DORROUGH_GAP_MAX = 12;

function dorroughGap(db, topLit, dotAt, holdAt) {
  const width = Math.max(0, Math.min(DORROUGH_GAP_MAX, Number(meterOpts.dorroughGap) || 0));
  if (!width) return false;
  if (dotAt !== null && db < dotAt && db >= dotAt - width) return true;
  const below = dotAt === null ? topLit : dotAt;
  return holdAt !== null && db < holdAt && db >= Math.max(holdAt - width, below + 1);
}

/* The bands lie symmetrically about the reference: three LEDs on it, ten of
 * amber either side, red above and green below. On a 380-D set to -20 that
 * is red from -8, amber -9 to -18, the marks at -19 to -21, amber to -31. */
function dorroughZone(db) {
  const off = db - vuReference();
  if (Math.abs(off) <= 1) return "ref";
  if (off >= 12) return "top";
  if (off > 0) return "range";
  if (off >= -11) return "upper";
  return "low";
}

function dorroughColour(db) {
  const t = theme();
  switch (dorroughZone(db)) {
    case "ref": return t["--meter-clip"];
    case "top": return t["--meter-clip"];
    case "range": return t["--meter-high"];
    case "upper": return t["--meter-mid"];
    default: return t["--meter-low"];
  }
}

/* How bright a segment is drawn. An unlit segment keeps its own band's
 * colour knocked back rather than going flat grey - that is what makes
 * the bands readable before the bar ever reaches them, and it is how the
 * hardware looks with the signal low: dark olive through the peak range
 * and dark red across the top, not an empty trough. */
/* How bright a segment is. The unlit figure is the one that decides
 * whether the face reads as a meter at all.
 *
 * It was 0.26, and against a dark theme that is not "off" - it is
 * "dimmer". So the whole scale sat there in full colour at a third
 * strength, the lit part was distinguished only by being brighter, and
 * the eye had to find a brightness edge instead of the end of a shape.
 * Put beside TotalMix's own meters, where everything above the bar is
 * plain background, the difference is the entire reason theirs reads
 * better: a bar against nothing, not a bar against a dim copy of
 * itself.
 *
 * It is also what swallowed the floating dot. The gap between the bar
 * and the peak is already dark on the hardware, whatever its width -
 * punching one segment out of a scale that is lit end to end cannot
 * produce that, and a dot sitting in a run of 0.26 neighbours is not
 * floating. At 0.10 the span between them goes to near-background.
 *
 * The three reference marks are a little brighter when unlit, as a landmark,
 * but plainly unlit: on a 380-D they are dim until the bar reaches them. */
function dorroughAlpha(db, lit, brightest) {
  if (brightest) return 1;
  if (lit) return 0.92;
  return dorroughZone(db) === "ref" ? 0.28 : 0.1;
}

/* What the Dorrough is showing, independent of which way it is pointing.
 *
 * Three readings, which is what the instrument is for. From the technical
 * manual, Operation / Peak Display Functions: "By default, average and
 * instantaneous peak are always displayed, however, the maximum peak can
 * be turned on or off and has two modes" - 3-second auto reset, or hold
 * until reset.
 *
 * So the held maximum is the optional one and the instantaneous peak is
 * not. This face had them the wrong way round: one floating segment that
 * was the held peak when peak hold was on and the instantaneous peak when
 * it was off, so turning hold on *replaced* the live peak rather than
 * adding a mark beside it. The gap between average and live peak is the
 * crest factor and is the whole reason the meter exists; losing it to a
 * setting is losing the instrument.
 *
 *   avg     the bar: received peaks, smoothed. Not an average of the signal
 *   peak    instantaneous, always drawn
 *   hold    the held maximum, only when peak hold is on, null otherwise
 */
function dorroughValues(speaker, now) {
  const lo = dorroughLo();
  const avgDB = speaker.db;
  const avg = avgDB === -Infinity ? lo : avgDB;
  const heldOver = (level) => (state.peakHold
    ? deviceHold(speaker.key, level, speaker.lfe) ?? dorroughPeak(`dor:${speaker.key}`, level, now)
    : null);
  // One reading, so no dot: a peak at the bottom of the scale is not drawn.
  if (dorroughIsLevel()) return { lo, avg, peak: lo, hold: heldOver(clamp(avg, lo, DORROUGH_HI)) };
  /* speaker.peak is the detector resolveLevel ran; speaker.raw is the bare
   * sample, kept as the fallback for a caller that hands this face a level
   * it resolved itself. */
  const src = speaker.peak !== undefined && speaker.peak !== null
    ? speaker.peak
    : (speaker.raw === undefined ? speaker.db : speaker.raw);
  /* The peak can never read below the average it is drawn beside. The two
   * marks are fed the same level but through different time constants -
   * the peak falls at the Peak release setting, the bar at the Dorrough
   * average - and nothing says the first is the slower of the two. With
   * the defaults it is not: 267 ms against 300 ms, so on a decay the bar
   * overtakes the dot and the face prints "avg -10.7  pk -11.1", a
   * negative crest factor, which is the one reading this display exists
   * to show and cannot produce. Clamping here rather than forcing the
   * two constants into a fixed order keeps both settings free. */
  const peak = clamp(
    Math.max(src === undefined || src === null ? lo : src, avg),
    lo, DORROUGH_HI);
  /* The bar is the average of TotalMix's readings and nothing more. Those are
   * peaks - OSC has no RMS - so it sits closer to the dot than on a meter fed
   * with audio. An offset copied from one was tried and taken out: it is a
   * property of the music, not a constant, so the bar would be made up. */
  return { lo, avg, peak, hold: heldOver(peak), key: speaker.key };
}

/* Segments are drawn one fillRect at a time, and that is the fast way.
 *
 * Collecting them into a path per colour was tried, on the theory that a
 * Dorrough's ~90 LEDs a channel meant ~90 fillStyle changes and ~90 fills
 * that could be cut to about a dozen of each. Measured at DPR 2 over 32
 * cells it was no faster and slightly slower - 1.9 ms median before,
 * 2.4 ms after, at a -90 dB floor. fillRect is a fast path in the
 * rasteriser; a path of 90 rectangles has to be tessellated first. The
 * batching was removed again rather than left in as complexity that pays
 * nothing.
 */

/* measureText is a text-shaping call, and the tick labels are the same
 * dozen short strings in the same font on every cell of a wall. A
 * 32-channel Dorrough wall was asking for ~320 measurements a frame to
 * lay out numbers that never change. The cache is keyed by font as well
 * as string, so a theme or size change still measures afresh. */
const textWidthCache = new Map();
function textWidth(ctx, text) {
  const key = `${ctx.font}|${text}`;
  let w = textWidthCache.get(key);
  if (w === undefined) {
    w = ctx.measureText(text).width;
    if (textWidthCache.size > 400) textWidthCache.clear();
    textWidthCache.set(key, w);
  }
  return w;
}

/* The tick list in drawing order: most important first, so a crowded
 * scale thins from the middle and keeps its ends. Sorted once per scale
 * rather than once per cell - it was re-sorting a fresh copy of the array
 * for every channel on the wall. */
let dorroughRankCache = { lo: null, ticks: [] };
function dorroughTicksByRank() {
  const lo = dorroughLo();
  if (dorroughRankCache.lo === lo) return dorroughRankCache.ticks;
  const rank = (v) => (v === 0 ? 0 : v % 20 === 0 ? 1 : v % 10 === 0 ? 2 : 3);
  const ticks = [...dorroughTicks()].sort((a, b) => rank(a) - rank(b));
  dorroughRankCache = { lo, ticks };
  return ticks;
}

function drawDorrough(ctx, x, y, w, h, speaker, now) {
  return isVertical()
    ? drawDorroughV(ctx, x, y, w, h, speaker, now)
    : drawDorroughH(ctx, x, y, w, h, speaker, now);
}

/* One bar of LEDs, for either orientation. `at` is where the first LED
 * starts, `step` is signed: up the page is negative. */
function drawDorroughLeds(ctx, t, v, upright, at, step, across, thick, now, overview = false) {
  const size = Math.abs(step);
  const gap = overview ? Math.max(1, Math.round(size * 0.2)) : (size > 3 ? 1 : 0);
  const len = Math.max(1, size - gap);
  const topLit = Math.floor(v.avg);
  const dotAt = v.peak > v.lo ? Math.floor(v.peak) : null;
  const holdAt = v.hold !== null && v.hold > v.lo ? Math.floor(v.hold) : null;
  const glow = dorroughIsLevel() ? null : dorroughGlow(v.key, dotAt, now);
  for (let db = v.lo; db <= DORROUGH_HI; db += 1) {
    const isDot = dotAt === db;
    const isHold = holdAt === db && !isDot;
    const gapped = !isDot && !isHold && dorroughGap(db, topLit, dotAt, holdAt);
    const lit = !gapped && db <= topLit && v.avg > v.lo;
    const held = isHold && !lit ? holdColour(t) : null;
    ctx.fillStyle = held || dorroughColour(db);
    ctx.globalAlpha = held ? 0.9 : dorroughAlpha(db, lit, isDot || isHold || (lit && db === topLit));
    if (glow && !held && !isDot) ctx.globalAlpha = Math.max(ctx.globalAlpha, 0.65 * glow(db));
    const start = at + (db - v.lo) * step + (step < 0 ? step : 0);
    if (upright) ctx.fillRect(across, start, thick, len);
    else if (overview) ctx.fillRect(Math.round(start), across, Math.max(1, Math.round(start + step) - Math.round(start) - gap), thick);
    else ctx.fillRect(start, across, len, thick);
  }
  ctx.globalAlpha = 1;
}

/* The labels that fit, the important ones first. */
function dorroughFit(marks, pos, half) {
  const taken = [];
  return marks.filter((m) => {
    const p = pos(m.db), s = half(m.label);
    if (taken.some((o) => p - s < o[1] && p + s > o[0])) return false;
    taken.push([p - s, p + s]);
    return true;
  });
}

/* The main scale, or the fine one where that is what the bar shows and there
 * is no column between two bars to print it in. */
const dorroughMainMarks = () => (dorroughIsFine() ? dorroughFineMarks()
  : dorroughTicksByRank().map((db) => ({ db, label: String(db) })));

const dorroughIsPair = (speaker) => !!(speaker.sides && speaker.sides.length > 1);

function dorroughPanel(ctx, t, x, y, w, h) {
  ctx.fillStyle = t["--sunken"];
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  ctx.strokeStyle = t["--line"];
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
}

/* Upright, for a row of channels side by side. A pair is drawn as the
 * hardware is: a scale down each outside edge and the fine scale between the
 * bars. The text stays horizontal; rotated labels are unreadable at 8px. */
function drawDorroughV(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  const own = dorroughValues(speaker, now);
  const { lo, avg, peak } = own;
  const lanes = dorroughSides(speaker, now, own);
  const centre = lanes.length === 2 && w >= 90 ? 18 : 0;

  ctx.save();
  dorroughPanel(ctx, t, x, y, w, h);
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  ctx.fillText(speaker.label, x + w / 2, y + 10);

  const top = y + 19;
  const bottom = y + h - (meterOpts.readout ? 13 : 3);
  const segH = Math.max(1, bottom - top) / (DORROUGH_HI - lo + 1);
  const posFor = (db) => bottom - (clamp(db, lo, DORROUGH_HI) - lo + 0.5) * segH;

  // One bar keeps its width in a wall of pairs, centred in the wider cell.
  const room = centre ? w : Math.min(w, 62);
  const left = x + (w - room) / 2 + (centre ? 5 : 7);
  const scaleW = w >= 46 ? 20 : 0;
  const barX = left + (centre ? scaleW : 0);
  const barW = Math.max(6, room - (centre ? 10 + 2 * scaleW : 14 + scaleW));
  const lane = barLanes(barX, barW, lanes.length, centre || 2);
  lanes.forEach((v, i) => drawDorroughLeds(ctx, t, v, true, bottom, -segH, lane[i].start, lane[i].extent, now));

  ctx.font = `8px ${CANVAS_FONT}`;
  if (centre) {
    ctx.textAlign = "center";
    ctx.fillStyle = dorroughIsFine() ? t["--text"] : t["--text-faint"];
    const mid = barX + barW / 2;
    for (const m of dorroughFit(dorroughFineMarks(), posFor, () => 4.5)) ctx.fillText(m.label, mid, posFor(m.db));
  }
  // On the fine scale the outer one would be a second, wrong answer.
  if (scaleW && !(centre && dorroughIsFine())) {
    for (const m of dorroughFit(dorroughMainMarks(), posFor, () => 4.5)) {
      const py = posFor(m.db);
      ctx.strokeStyle = ctx.fillStyle = m.db >= 0 ? t["--meter-clip"] : t["--text-faint"];
      for (const side of centre ? [-1, 1] : [1]) {
        const edge = side > 0 ? barX + barW : barX;
        ctx.beginPath();
        ctx.moveTo(edge + side, py);
        ctx.lineTo(edge + side * 4, py);
        ctx.stroke();
        ctx.textAlign = side > 0 ? "left" : "right";
        ctx.fillText(m.label, edge + side * 6, py);
      }
    }
  }

  if (meterOpts.readout) {
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.fillStyle = t["--text-dim"];
    const shown = dorroughIsLevel() ? avg : peak;
    // Under the bar, not the cell: at the 62px an upright cell is, the
    // cell's centre puts the number under the scale's bottom label.
    ctx.fillText(shown <= lo ? "--" : printedLevel(shown, speaker).toFixed(1), barX + barW / 2, y + h - 7);
  }
  ctx.restore();
}

// Both sides share one scale. Size the LEDs from their horizontal pitch
// so they keep a similar aspect ratio as the panel or floor changes.
function drawMonitorPair(canvas, width, levels, now) {
  const t = theme();
  const left = 34;
  const right = width - (width < 410 ? 54 : 82);
  const lo = dorroughLo();
  const step = (right - left) / (DORROUGH_HI - lo + 1);
  const thick = clamp(Math.round(step * 2.5), 15, 40);
  const space = 30;
  const height = 2 * thick + space + 36;
  const ctx = hidpi(canvas, width, height);
  ctx.clearRect(0, 0, width, height);
  dorroughPanel(ctx, t, 0, 0, width, height);
  ctx.textBaseline = "middle";
  levels.forEach((level, i) => {
    const y = 18 + i * (thick + space);
    const v = dorroughValues(level, now);
    const [lane] = dorroughSides(level, now, v);
    drawDorroughLeds(ctx, t, lane, false, left, step, y, thick, now, true);
    ctx.font = `600 13px ${CANVAS_FONT}`;
    ctx.fillStyle = t["--text"];
    ctx.textAlign = "center";
    ctx.fillText(level.label, 17, y + thick / 2);
    const db = dorroughIsLevel() ? v.avg : v.peak;
    ctx.fillStyle = db >= 0 ? t["--meter-clip"] : t["--text"];
    ctx.textAlign = "right";
    ctx.fillText(db <= lo ? "--" : db.toFixed(1), width - 12, y + thick / 2);
  });
  ctx.font = `11px ${CANVAS_FONT}`;
  ctx.fillStyle = t["--text-dim"];
  ctx.fillText("dBFS", width - 12, height / 2);
  ctx.textAlign = "center";
  const position = (db) => left + (db - lo + 0.5) * step;
  const marks = dorroughMainMarks().filter((m) => m.db >= lo && m.db <= DORROUGH_HI);
  for (const m of dorroughFit(marks, position, (s) => textWidth(ctx, s) / 2 + 3)) {
    const x = Math.round(position(m.db));
    ctx.fillStyle = m.db === 0 ? t["--meter-clip"] : t["--text-dim"];
    ctx.fillText(m.label, x, height / 2);
    ctx.fillRect(x, 20 + thick, 1, 4);
    ctx.fillRect(x, 18 + thick + space - 6, 1, 4);
  }
}

/* Lying down. L is over R, with the fine scale between them. */
function drawDorroughH(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  // Already integrated by paintSurround(); see the note there.
  const own = dorroughValues(speaker, now);
  const { lo, avg, peak } = own;
  const lanes = dorroughSides(speaker, now, own);
  const centre = lanes.length === 2 && h >= 74 ? 11 : 0;

  ctx.save();
  dorroughPanel(ctx, t, x, y, w, h);
  const large = speaker.overview;
  const pad = large ? 16 : 10;
  const left = x + pad;
  const right = x + w - pad;
  const segW = Math.max(1, right - left) / (DORROUGH_HI - lo + 1);
  const posFor = (db) => left + (clamp(db, lo, DORROUGH_HI) - lo + 0.5) * segW;

  ctx.font = large ? `600 14px ${CANVAS_FONT}` : `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  /* No PHASE lamp. The hardware carries one in the upper left of a stereo
   * face, and it cannot be driven from anything RMEdiy receives: a
   * correlator needs the two waveforms, and Global OSC sends one level
   * number per channel. */
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  const labelY = y + (large ? 18 : 12);
  if (large) ctx.fillText(speaker.label, left, labelY, w * 0.48);
  else ctx.fillText(speaker.label, left, labelY);
  ctx.textAlign = "right";
  ctx.font = large ? `12px ${CANVAS_FONT}` : `9px ${CANVAS_FONT}`;
  ctx.fillStyle = t["--text-dim"];
  const figure = (v) => (v <= lo ? "--" : printedLevel(v, speaker).toFixed(1));
  ctx.fillText(dorroughIsLevel() ? `${figure(avg)} dBFS`
    // The bar is smoothed peaks, so its figure would pass for an average that
    // nobody measured. These two are what TotalMix sent.
    : `pk ${figure(peak)}${own.hold === null ? "" : `  hold ${figure(own.hold)}`} dBFS`, right, labelY);

  const barH = large ? Math.min(h - 62, clamp(Math.round(segW * 2.5), 12, 26) * lanes.length + centre)
    : centre ? 20 + centre : Math.max(8, Math.min(16, h - 42));
  const barY = y + (large ? 34 + Math.floor((h - 62 - barH) / 2) : 22);
  const lane = barLanes(barY, barH, lanes.length, centre || 1);
  lanes.forEach((v, i) => drawDorroughLeds(ctx, t, v, false, left, segW, lane[i].start, lane[i].extent, now, large));

  ctx.font = large ? `11px ${CANVAS_FONT}` : `8px ${CANVAS_FONT}`;
  ctx.textAlign = "center";
  const half = (label) => textWidth(ctx, label) / 2 + 2;
  if (centre && (!large || dorroughIsFine())) {
    ctx.fillStyle = dorroughIsFine() ? t["--text"] : t["--text-faint"];
    for (const m of dorroughFit(dorroughFineMarks(), posFor, half)) {
      ctx.fillText(m.label, posFor(m.db), barY + barH / 2);
    }
  }
  ctx.textBaseline = "top";
  if (!(centre && dorroughIsFine())) {
    const marks = dorroughMainMarks();
    const fits = new Set(dorroughFit(marks, posFor, half));
    for (const m of marks) {
      const px = posFor(m.db);
      ctx.strokeStyle = ctx.fillStyle = m.db >= 0 ? t["--meter-clip"] : t["--text-faint"];
      ctx.beginPath();
      ctx.moveTo(px, barY + barH + 1);
      ctx.lineTo(px, barY + barH + 4);
      ctx.stroke();
      if (fits.has(m)) ctx.fillText(m.label, px, barY + barH + 5);
    }
  }
  ctx.restore();
}

function drawVU(ctx, x, y, w, h, speaker, now) {
  // Already integrated by the caller; see paintSurround().
  /* The needle points at the level TotalMix sent, in dBFS, on a scale
   * printed in dBFS. It used to subtract a 0 VU alignment (-18 dBFS) and
   * draw a -20..+3 VU face, so a -12 dBFS channel - ordinary for mastered
   * playback - read +6 VU and pinned in the red, while every other face on
   * the page said -12. A reading that has to be converted in your head
   * before it agrees with the digital ladder beside it is a wrong reading.
   * The 300 ms integration stays: that is how the needle moves, not what
   * it says. */
  const LO = -meterFloor(now);
  const db = speaker.db;
  const vu = db === -Infinity || db === undefined || db === null || Number.isNaN(db) ? LO : db;

  // The label gets a reserved band at the top and the dial is sized from what
  // is left, so the arc can never reach up into the name. Deriving the radius
  // from the full height instead put the two on the same pixels in any cell
  // shorter than about 110px, which is every cell in a four-up grid.
  const pad = 8;
  const labelBand = 18;
  const cx = x + w / 2;
  const cy = y + h - pad;
  const dialTop = y + labelBand + 4;
  const r = Math.max(10, Math.min(w / 2 - pad, cy - dialTop));

  ctx.save();
  ctx.fillStyle = cssVar("--sunken", "#05080d");
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  ctx.strokeStyle = cssVar("--line", "#16212f");
  ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);

  // The floor at the left stop, 0 dBFS at the right, across 120 degrees:
  // the same range as the digital ladders, so the two faces agree.
  const HI = 0;
  const RED = -3;
  const A0 = Math.PI * 1.17;
  const A1 = Math.PI * 1.83;
  const angleFor = (v) => A0 + ((clamp(v, LO, HI) - LO) / (HI - LO)) * (A1 - A0);

  ctx.lineWidth = 1;
  ctx.strokeStyle = cssVar("--line-hot", "#22384f");
  ctx.beginPath();
  ctx.arc(cx, cy, r, A0, A1);
  ctx.stroke();

  // the last 3 dB before full scale
  ctx.strokeStyle = cssVar("--bad", "#ff3b30");
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, angleFor(RED), A1);
  ctx.stroke();

  // Every tick gets its mark, but a small dial cannot carry every number,
  // so numbers are accepted in order of how much they matter and only while
  // they still clear the ones already placed.
  const ticks = [0, -3, -6, -10, -20, -30, -40, -50, -60, -70, -80, -90]
    .filter((t) => t >= LO);
  const bottom = ticks[ticks.length - 1];
  const priority = [0, bottom, -20, -10, -40, -6, -30, -60, -3, -50, -70, -80, -90]
    .filter((t, i, all) => ticks.includes(t) && all.indexOf(t) === i);
  const labelR = Math.max(1, r - 13);
  ctx.font = `8px ${CANVAS_FONT}`;
  // Measure the numbers rather than assuming a width: "-20" is half again as
  // wide as "0", so a single fixed gap either lets the long ones touch or
  // throws away room the short ones did not need.
  const halfArc = (tick) => (ctx.measureText(String(tick)).width / 2 + 3) / labelR;
  const keep = [];
  for (const tick of priority) {
    const a = angleFor(tick);
    const clears = keep.every((k) =>
      Math.abs(a - angleFor(k)) >= halfArc(tick) + halfArc(k));
    if (clears) keep.push(tick);
  }

  ctx.fillStyle = cssVar("--text-dim", "#7d93aa");
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const tick of ticks) {
    const a = angleFor(tick);
    const inner = r - 5;
    ctx.strokeStyle = tick >= RED ? cssVar("--bad", "#ff3b30") : cssVar("--text-faint", "#4d6076");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    ctx.stroke();
    if (keep.includes(tick)) {
      ctx.fillText(String(tick), cx + Math.cos(a) * labelR, cy + Math.sin(a) * labelR);
    }
  }

  const a = angleFor(vu);
  ctx.strokeStyle = vu >= RED ? cssVar("--bad", "#ff3b30") : cssVar("--neon", "#00e5ff");
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(a) * (r - 3), cy + Math.sin(a) * (r - 3));
  ctx.stroke();

  ctx.fillStyle = cssVar("--text", "#d8e6f2");
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.fillText(speaker.label, cx, y + labelBand / 2);
  ctx.restore();
}

/* The digital face: a segmented dBFS bar with peak hold, matching the rest
 * of the console. */
function drawDigital(ctx, x, y, w, h, speaker, now) {
  return isVertical()
    ? drawDigitalV(ctx, x, y, w, h, speaker, now)
    : drawDigitalH(ctx, x, y, w, h, speaker, now);
}

/* A horizontal ladder, matching the Signal list's rows: name, bar, number.
 * The same segmented fill as upright, so the two read as one meter turned
 * on its side rather than as two different instruments. */
/* The digital face is a continuous bar.
 *
 * It used to be drawn as 28 or 32 discrete blocks, which quantises the
 * reading to about 2 dB a step at a -60 floor - coarser than the data, and
 * the gaps throw away a fifth of the bar. The colour zones are kept, as a
 * gradient, because they are what makes a glance readable. The stops match
 * the CSS on the DOM ladder so the two faces of the same meter agree. */
function meterGradient(ctx, x0, y0, x1, y1, t) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, t["--meter-low"]);
  g.addColorStop(0.52, t["--meter-low"]);
  g.addColorStop(0.72, t["--meter-mid"]);
  g.addColorStop(0.88, t["--meter-high"]);
  g.addColorStop(1, t["--meter-clip"]);
  return g;
}

/* A name cut to the room it has. Measured once per name and width: this runs
 * for every cell of every paint. */
const fitted = new Map();
function fitText(ctx, text, room) {
  const key = `${ctx.font}|${Math.round(room)}|${text}`;
  let out = fitted.get(key);
  if (out === undefined) {
    out = String(text);
    while (out.length > 1 && ctx.measureText(out).width > room) {
      out = `${out.replace(/\u2026$/, "").slice(0, -1).trimEnd()}\u2026`;
      if (out === "\u2026") break;
    }
    if (fitted.size > 2000) fitted.clear();
    fitted.set(key, out);
  }
  return out;
}

function drawDigitalH(ctx, x, y, w, h, speaker, now) {
  const t = theme();
  const floor = meterFloor(now);
  const padX = 8;
  const nameW = Math.min(88, Math.max(34, w * 0.28));
  const readW = meterOpts.readout ? 44 : 0;
  const barX = x + padX + nameW;
  const barW = Math.max(12, w - padX * 2 - nameW - readW);
  const barH = Math.max(7, Math.min(14, h - 10));
  const barY = y + (h - barH) / 2;

  ctx.save();
  ctx.fillStyle = t["--meter-track"];
  ctx.fillRect(barX, barY, barW, barH);
  ctx.strokeStyle = t["--line"];
  ctx.lineWidth = 1;
  ctx.strokeRect(barX, barY, barW, barH);

  // Horizontal: the lanes stack, so a stereo cell is L over R.
  const sides = speaker.sides && speaker.sides.length > 1 ? speaker.sides : [speaker];
  const lanes = barLanes(barY, barH, sides.length, 1);
  const fillStyle = meterGradient(ctx, barX, 0, barX + barW, 0, t);
  sides.forEach((side, si) => {
    const { start: ly, extent: lh } = lanes[si];
    const run = (meterPercent(side.db, floor) / 100) * barW;
    if (run > 0.5) {
      ctx.fillStyle = fillStyle;
      ctx.fillRect(barX + 1, ly + 1, Math.max(1, run - 2), Math.max(1, lh - 2));
    }
    if (state.peakHold) {
      const peak = deviceHold(side.key, side.db, speaker.lfe) ?? peakFor(`sur:${side.key}`, side.db, now);
      if (peak > MIN_DB) {
        const px = barX + (meterPercent(peak, floor) / 100) * barW;
        ctx.fillStyle = holdColour(t) || t["--meter-high"];
        ctx.fillRect(px - 1, ly, 2, lh);
      }
    }
  });

  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = speaker.present ? t["--text"] : t["--text-faint"];
  ctx.fillText(fitText(ctx, speaker.label, nameW - 6), x + padX, y + h / 2);
  if (meterOpts.readout) {
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.textAlign = "right";
    ctx.fillStyle = t["--text-dim"];
    ctx.fillText(speaker.db <= MIN_DB ? "--" : printedLevel(speaker.db, speaker).toFixed(1), x + w - padX, y + h / 2);
  }
  ctx.restore();
}

function drawDigitalV(ctx, x, y, w, h, speaker, now) {
  const pad = 8;
  const floor = meterFloor(now);
  const barW = Math.min(26, w - pad * 4);
  const bx = x + (w - barW) / 2;
  const by = y + 22;
  const bh = h - 44;

  ctx.save();
  ctx.fillStyle = cssVar("--meter-track", "#070c12");
  ctx.fillRect(bx, by, barW, bh);
  ctx.strokeStyle = cssVar("--line", "#16212f");
  ctx.strokeRect(bx, by, barW, bh);

  const sides = speaker.sides && speaker.sides.length > 1 ? speaker.sides : [speaker];
  const lanes = barLanes(bx, barW, sides.length);
  // Bottom to top, so the gradient's clip end is at the top of the track.
  const fillStyle = meterGradient(ctx, 0, by + bh, 0, by, theme());
  sides.forEach((side, s) => {
    const { start: lx, extent: lw } = lanes[s];
    const run = (meterPercent(side.db, floor) / 100) * bh;
    if (run > 0.5) {
      ctx.fillStyle = fillStyle;
      ctx.fillRect(lx + 1, by + bh - run + 1, Math.max(1, lw - 2), Math.max(1, run - 2));
    }
    if (state.peakHold) {
      const peak = deviceHold(side.key, side.db, speaker.lfe) ?? peakFor(`sur:${side.key}`, side.db, now);
      if (peak > MIN_DB) {
        const py = by + bh - (meterPercent(peak, floor) / 100) * bh;
        ctx.fillStyle = holdColour(null) || cssVar("--meter-high", "#ffffff");
        ctx.fillRect(lx, py - 1, lw, 2);
      }
    }
  });

  ctx.fillStyle = cssVar("--text", "#d8e6f2");
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(speaker.label, x + w / 2, y + 11);
  ctx.fillStyle = cssVar("--text-dim", "#7d93aa");
  ctx.font = `9px ${CANVAS_FONT}`;
  ctx.fillText(speaker.db <= MIN_DB ? "--" : printedLevel(speaker.db, speaker).toFixed(1), x + w / 2, y + h - 10);
  ctx.restore();
}

/* Level difference between pairs.
 *
 * Deliberately not called correlation: correlation is a phase measurement
 * and needs samples. This is how much louder one side of a pair is than the
 * other, which the level stream does support and which still catches a dead
 * speaker or a lopsided mix. */
/* Level balance.
 *
 * This used to rebuild its innerHTML on every animation frame - six rows of
 * markup parsed, laid out and painted thirty times a second, for values that
 * only move a pixel. The rows are built once per layout now and the frame
 * only writes the pip offset and the number. */

/* The channel-difference rows: how far apart the two halves of each pair
 * are. Written as a canvas painter taking a target, like every other face,
 * rather than as DOM bound to one element id - which is what kept it on the
 * surround page and off everything else. The surround page and any dashboard
 * now draw the same function.
 */
function paintBalance(now, levels, target, layout = surroundState.layout) {
  const canvas = target || $("#surround-balance");
  if (!canvas) return;
  const pairs = SURROUND_PAIRS[layout] || [];
  const width = Math.max(200, hostWidth(canvas, 420));
  const rowH = 26;
  const height = Math.max(rowH, pairs.length * rowH);
  const ctx = hidpi(canvas, width, hostHeight(canvas, height));
  const t = theme();
  ctx.clearRect(0, 0, width, height);

  if (!pairs.length) {
    ctx.fillStyle = t["--text-faint"];
    ctx.font = `11px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("No pairs in this layout.", width / 2, height / 2);
    return;
  }

  const byId = new Map(levels.map((sp) => [sp.id, sp]));
  const labelW = 86;
  const valW = 64;
  const trackX = labelW + 8;
  const trackW = Math.max(40, width - labelW - valW - 24);

  ctx.textBaseline = "middle";
  pairs.forEach(([a, b], i) => {
    const y = i * rowH + rowH / 2;
    const left = byId.get(a);
    const right = byId.get(b);

    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.textAlign = "left";
    ctx.fillStyle = t["--text-dim"];
    ctx.fillText(`${a} / ${b}`, 0, y);

    // The track, with a centre mark: dead centre is the two sides matched.
    ctx.fillStyle = t["--meter-track"];
    ctx.fillRect(trackX, y - 3, trackW, 6);
    ctx.fillStyle = t["--line"];
    ctx.fillRect(trackX + trackW / 2 - 0.5, y - 6, 1, 12);

    if (!left || !right) {
      ctx.textAlign = "right";
      ctx.fillStyle = t["--text-faint"];
      ctx.fillText("--", width, y);
      return;
    }

    const quiet = left.db <= MIN_DB && right.db <= MIN_DB;
    // +-24 dB across the track; beyond that one side is effectively silent.
    const diff = quiet ? 0 : clamp(right.db - left.db, -24, 24);
    const px = trackX + ((diff + 24) / 48) * trackW;

    ctx.fillStyle = quiet ? t["--text-faint"] : t["--neon"];
    ctx.beginPath();
    ctx.arc(px, y, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.textAlign = "right";
    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.fillStyle = quiet ? t["--text-faint"] : t["--text"];
    ctx.fillText(quiet ? "silent" : `${diff > 0 ? "+" : ""}${diff.toFixed(1)} dB`,
      width, y);
  });
}

/* One frame of the surround view.
 *
 * The levels are integrated once, here, and handed to all three painters.
 * They used to call surroundLevels() separately, and since the ballistics
 * are keyed per channel in a shared map, three calls meant the integrator
 * advanced three times per frame - a time constant three times shorter than
 * asked for, and dependent on how many panels happened to be drawn. Doing it
 * once is both correct and cheaper. */
function paintSurround(now) {
  const levels = surroundResolved(now);
  paintSurroundScope(now, levels);
  paintSurroundMeters(now, levels);
  paintBalance(now, levels);
}

let explicitMeterStyle = false;
function initSurround() {
  const style = (() => {
    try { return localStorage.getItem("rmediy.meterStyle"); } catch { return null; }
  })();
  if (METER_STYLES.includes(style)) {
    explicitMeterStyle = true;
    surroundState.style = style;
    state.meterStyle = style;
  }
  markMeterStyle();

  const pick = $("#signal-pick");
  if (pick) {
    pick.addEventListener("click", openSignalPicker);
    // Long-press/right-click is not discoverable, so clearing is a second
    // click on an already-on button only when nothing is chosen - otherwise
    // the picker opens and "tick nothing" is the clear.
    pick.dataset.on = meterOpts.signalChans ? "1" : "";
    const filter = $("#signal-filter");
    if (filter) filter.dataset.off = meterOpts.signalChans ? "1" : "";
  }
  for (const button of $$("#meter-style button")) {
    button.addEventListener("click", () => setMeterStyle(button.dataset.style));
  }
  const layout = $("#surround-layout");
  if (layout) layout.addEventListener("change", () => {
    surroundState.layout = layout.value;
    meterOpts.surroundLayout = layout.value;
    saveMeterOpts();
    // A different layout has different speakers, and its own patch.
    buildSurroundPatch();
  });
  const bus = $("#surround-bus");
  if (bus) bus.addEventListener("change", () => {
    surroundState.bus = bus.value;
    meterOpts.surroundBus = bus.value;
    saveMeterOpts();
  });
  const base = $("#surround-base");
  if (base) base.addEventListener("change", () => {
    surroundState.base = Math.max(0, Number(base.value) || 0);
    meterOpts.surroundBase = surroundState.base;
    saveMeterOpts();
  });
  const reset = $("#surround-reset");
  if (reset) reset.addEventListener("click", () => { state.peaks.clear(); vuLevels.clear(); });

  const patchSheet = $("#surround-patch");
  const patchOpen = $("#surround-patch-open");
  if (patchSheet && patchOpen) {
    patchOpen.addEventListener("click", () => {
      buildSurroundPatch();
      // showModal() throws InvalidStateError on an already-open dialog,
      // which would leave the button permanently dead.
      if (patchSheet.open) patchSheet.close();
      patchSheet.showModal();
    });
    // Delegated, because the rows are rebuilt every time the sheet opens and
    // per-select listeners would be re-registered on each build.
    patchSheet.addEventListener("change", (event) => {
      const select = event.target.closest("select[data-speaker]");
      if (!select) return;
      setSurroundPatch(select.dataset.speaker, select.value);
      buildSurroundPatch();
    });
    const patchReset = $("#surround-patch-reset");
    if (patchReset) patchReset.addEventListener("click", () => {
      clearSurroundPatch();
      buildSurroundPatch();
    });
  }
}

/* The meter face is one setting, shown on two pages.
 *
 * The home page and the surround view each have a Digital/Analogue control;
 * both call this, so flipping either one moves the other and the choice is
 * remembered. */
const METER_STYLES = ["digital", "analogue", "dorrough"];

function setMeterStyle(style) {
  explicitMeterStyle = true;
  if (!METER_STYLES.includes(style)) style = "digital";
  state.meterStyle = style;
  surroundState.style = style;
  state.dirty.overview = true;
  // Switching the face swaps a DOM ladder for a canvas, so the cached
  // parent widths describe a layout that no longer exists - a canvas sized
  // from the width its parent had while it was display:none paints at
  // nothing, which looks identical to a frozen meter.
  invalidateWidths();
  // With the floors kept apart, the face that just appeared has its own, so
  // every floor control has to move onto it or they read the previous face's
  // number while the meter draws this one's.
  if (meterOpts.floorPerFace) showFloor(activeFloor());
  try { localStorage.setItem("rmediy.meterStyle", style); } catch { /* private mode */ }
  markMeterStyle();
}

function markMeterStyle() {
  // The sheet's select is a third copy of the same setting, so it moves with
  // the button groups. A control that disagrees with the thing it sets is
  // worse than no control.
  const sel = $("#opt-face");
  if (sel && sel.value !== surroundState.style) sel.value = surroundState.style;
  for (const group of ["#meter-style", "#overview-style"]) {
    for (const button of $$(`${group} button`)) {
      button.classList.toggle("is-active", button.dataset.style === surroundState.style);
    }
  }
}

/* ------------------------------------------------- colour source + region */

/* The meter colour can come from three places, and only one may drive the
 * device at a time: with the screen sampler and SignalRGB both writing, the
 * meters flicker between whatever each picked and neither looks broken enough
 * to diagnose. The server enforces that; this picks it. */
const SOURCE_NOTE = {
  manual: "Nothing changes the colour automatically. Use the chips on the overview.",
  screen: "RMEdiy samples the display and region below, and picks the nearest meter colour.",
  signalrgb: "SignalRGB's \u201cRMEdiy ADI-2\u201d device pushes its canvas colour in, so the DAC follows the rest of the PC's lighting. RMEdiy's own sampler stays off.",
  pulse: "RMEdiy cycles the meter colours on a timer. The ADI-2 has no brightness control, so a pulse can only change hue - there is nothing to fade.",
};

const regionState = {
  display: 0,
  displays: [],
  // The region in real display pixels; zero width or height means all of it.
  rect: { x: 0, y: 0, width: 0, height: 0 },
  scale: 1,
};

function markSource(source) {
  for (const button of $$("#rgb-source button")) {
    button.classList.toggle("is-active", button.dataset.source === source);
  }
  $("#rgb-source-note").textContent = SOURCE_NOTE[source] || "";
  // The region only matters when RMEdiy is doing the sampling.
  const picker = $("#region-stage");
  const dim = source !== "screen";
  if (picker) picker.style.opacity = dim ? "0.45" : "1";
  for (const el of $$(".region-controls input, .region-controls select")) el.disabled = dim;
}

async function setColourSource(source) {
  try {
    const result = await request("/api/adi/metercolor/sync", {
      method: "POST", body: JSON.stringify({ source }),
    });
    markSource(result.sync?.source || source);
    renderMeterSync(result.sync);
    notify(`Colour source · ${source}`);
  } catch (err) { notify(`Colour source: ${err.message}`, "error"); }
}

// Reflect whether this binary can capture a screen at all. The form goes, but
// the source button and a line of explanation stay: someone looking for the setting should find it and be told
// why it is unavailable, not conclude the console has lost a feature.
function applyCaptureAvailability(available, note) {
  state.captureAvailable = available;

  const controls = $("#region-controls");
  if (controls) {
    // Nothing here can work without capture, so it is not shown at all.
    controls.hidden = !available;
    controls.querySelectorAll("input, select, button").forEach((el) => {
      el.disabled = !available;
    });
  }
  const stage = $("#region-stage");
  if (stage) stage.hidden = !available;

  const screenButton = document.querySelector('[data-source="screen"]');
  if (screenButton) {
    screenButton.disabled = !available;
    screenButton.title = available ? "" :
      "This copy of RMEdiy has no screen capture. Use the rmediy-screencapture download instead.";
  }

  const banner = $("#no-capture-note");
  if (banner) {
    banner.hidden = available;
    banner.textContent = available ? "" :
      "Screen needs the rmediy-screencapture download; the other sources work in this build.";
  }
}

async function loadDisplays() {
  const select = $("#region-display");
  if (!select) return;
  try {
    const info = await request("/api/displays");

    // A build made without -tags screencapture cannot sample a display at
    // all. Leaving these controls live means Apply writes a region that will
    // never be read and the Screen source can be selected to no effect -
    // which looks like a broken sampler rather than a build without one.
    applyCaptureAvailability(info.capture_available !== false, info.capture_note);

    regionState.displays = info.displays || [];
    regionState.display = info.selected ?? 0;
    regionState.rect = {
      x: info.region?.x || 0, y: info.region?.y || 0,
      width: info.region?.width || 0, height: info.region?.height || 0,
    };
    select.innerHTML = regionState.displays.map((d) =>
      `<option value="${d.index}">${d.index}: ${d.width}\u00d7${d.height}` +
      `${d.primary ? " (primary)" : ` at ${d.x},${d.y}`}</option>`).join("");
    select.value = String(regionState.display);
    $("#region-note").hidden = state.captureAvailable === false;
    if (info.error) $("#region-note").textContent = info.error;
    // Asking for a preview this build cannot produce just renders a broken
    // image over the "no preview" label. Mark the stage empty and stop.
    if (info.capture_available === false) {
      const stage = $("#region-stage");
      if (stage) stage.dataset.empty = "1";
      const img = $("#region-preview");
      if (img) img.removeAttribute("src");
      return;
    }
    await loadPreview();
  } catch (err) {
    $("#region-note").textContent = err.message;
  }
}

function loadPreview() {
  const img = $("#region-preview");
  const stage = $("#region-stage");
  if (!img) return Promise.resolve();
  return new Promise((resolve) => {
    img.onload = () => {
      stage.dataset.empty = "0";
      const display = regionState.displays.find((d) => d.index === regionState.display);
      // Everything on screen is in preview pixels; everything saved is in
      // display pixels. One scale factor converts between them.
      regionState.scale = display && img.naturalWidth
        ? display.width / img.naturalWidth
        : 1;
      drawRegion();
      resolve();
    };
    img.onerror = () => { stage.dataset.empty = "1"; img.removeAttribute("src"); resolve(); };
    img.src = `/api/displays/preview?display=${regionState.display}&t=${Date.now()}`;
  });
}

/* Put the rectangle where the numbers say, and keep the number boxes in step. */
function drawRegion() {
  const box = $("#region-box");
  const img = $("#region-preview");
  if (!box || !img) return;
  const r = regionState.rect;
  $("#region-x").value = String(r.x);
  $("#region-y").value = String(r.y);
  $("#region-w").value = String(r.width);
  $("#region-h").value = String(r.height);

  const display = regionState.displays.find((d) => d.index === regionState.display);
  if (!r.width || !r.height) {
    // The whole display: show the rectangle filling it rather than hiding it,
    // so it is obvious what is being captured.
    box.style.left = "0px";
    box.style.top = "0px";
    box.style.width = `${img.clientWidth}px`;
    box.style.height = `${img.clientHeight}px`;
    $("#region-note").textContent = display
      ? `Capturing the whole display: ${display.width}\u00d7${display.height}.`
      : "Capturing the whole display.";
    return;
  }
  // display pixels per rendered pixel, so the box tracks the image at any
  // layout width
  const unit = display && img.clientWidth ? display.width / img.clientWidth : 1;
  box.style.left = `${r.x / unit}px`;
  box.style.top = `${r.y / unit}px`;
  box.style.width = `${r.width / unit}px`;
  box.style.height = `${r.height / unit}px`;
  $("#region-note").textContent =
    `Capturing ${r.width}\u00d7${r.height} at ${r.x},${r.y} on display ${regionState.display}.`;
}

function clampRegion() {
  const display = regionState.displays.find((d) => d.index === regionState.display);
  if (!display) return;
  const r = regionState.rect;
  r.x = Math.max(0, Math.min(Math.round(r.x), display.width - 1));
  r.y = Math.max(0, Math.min(Math.round(r.y), display.height - 1));
  r.width = Math.max(0, Math.min(Math.round(r.width), display.width - r.x));
  r.height = Math.max(0, Math.min(Math.round(r.height), display.height - r.y));
}

let regionPickerWired = false;

function initRegionPicker() {
  const stage = $("#region-stage");
  const box = $("#region-box");
  const img = $("#region-preview");
  if (!stage || !box || !img || regionPickerWired) return;
  regionPickerWired = true;

  for (const button of $$("#rgb-source button")) {
    button.addEventListener("click", () => setColourSource(button.dataset.source));
  }

  $("#region-display").addEventListener("change", async (e) => {
    regionState.display = Number(e.target.value);
    await loadPreview();
  });
  $("#region-refresh").addEventListener("click", () => loadPreview());
  $("#region-full").addEventListener("click", () => {
    regionState.rect = { x: 0, y: 0, width: 0, height: 0 };
    drawRegion();
  });
  for (const id of ["x", "y", "w", "h"]) {
    $(`#region-${id}`).addEventListener("change", () => {
      regionState.rect = {
        x: Number($("#region-x").value) || 0,
        y: Number($("#region-y").value) || 0,
        width: Number($("#region-w").value) || 0,
        height: Number($("#region-h").value) || 0,
      };
      clampRegion();
      drawRegion();
    });
  }
  $("#region-apply").addEventListener("click", applyRegion);
  const pluginGo = $("#plugin-install-go");
  if (pluginGo) pluginGo.addEventListener("click", () => installSignalRGBPlugin());

  // Drag to move, drag the grip to resize, drag on bare preview to draw a new
  // rectangle. All three are the same gesture with a different starting rect.
  let drag = null;

  /* Pointer position in display pixels.
   *
   * Measured against the *image*, not the stage: those were the same thing
   * only while the stage happened to be exactly the picture's width. It is
   * also clamped to the picture, so a drag that strays past the edge stops
   * there rather than running on and being clamped afterwards - which is
   * what put the rectangle somewhere other than where it was dropped.
   *
   * x and y get their own scale. The preview keeps the display's aspect
   * ratio so they agree today, but deriving the vertical scale from the
   * horizontal one is an assumption with nothing enforcing it. */
  const pointerPos = (event) => {
    const display = regionState.displays.find((d) => d.index === regionState.display);
    const rect = img.getBoundingClientRect();
    if (!display || !rect.width || !rect.height) return null;
    const px = Math.min(Math.max(event.clientX - rect.left, 0), rect.width);
    const py = Math.min(Math.max(event.clientY - rect.top, 0), rect.height);
    return {
      x: px * (display.width / rect.width),
      y: py * (display.height / rect.height),
    };
  };

  const pointerDown = (event) => {
    if (event.button !== 0) return;
    const at = pointerPos(event);
    if (!at) return;
    const grip = event.target.classList.contains("region-grip");
    const inside = event.target === box || grip;
    drag = {
      mode: grip ? "resize" : inside ? "move" : "draw",
      startX: at.x,
      startY: at.y,
      origin: { ...regionState.rect },
    };
    if (drag.mode === "draw") {
      regionState.rect = { x: at.x, y: at.y, width: 1, height: 1 };
      drag.origin = { ...regionState.rect };
    }
    stage.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  };

  const pointerMove = (event) => {
    if (!drag) return;
    const at = pointerPos(event);
    if (!at) return;
    const { x, y } = at;
    const dx = x - drag.startX;
    const dy = y - drag.startY;
    if (drag.mode === "move") {
      regionState.rect.x = drag.origin.x + dx;
      regionState.rect.y = drag.origin.y + dy;
    } else if (drag.mode === "resize") {
      regionState.rect.width = Math.max(1, drag.origin.width + dx);
      regionState.rect.height = Math.max(1, drag.origin.height + dy);
    } else {
      regionState.rect.x = Math.min(drag.startX, x);
      regionState.rect.y = Math.min(drag.startY, y);
      regionState.rect.width = Math.max(1, Math.abs(dx));
      regionState.rect.height = Math.max(1, Math.abs(dy));
    }
    clampRegion();
    drawRegion();
  };

  const pointerUp = () => { drag = null; };

  stage.addEventListener("pointerdown", pointerDown);
  stage.addEventListener("pointermove", pointerMove);
  stage.addEventListener("pointerup", pointerUp);
  stage.addEventListener("pointercancel", pointerUp);
  window.addEventListener("resize", drawRegion);
}

/* The region is part of the config, so applying it is a config save - but of
 * only these fields, so an unrelated half-filled form field cannot ride along
 * with it. */
async function applyRegion() {
  try {
    const current = await request("/api/config");
    current.sync = current.sync || {};
    current.sync.rgb = current.sync.rgb || {};
    current.sync.rgb.display = regionState.display;
    current.sync.rgb.region = { ...regionState.rect };
    const saved = await request("/api/config", {
      method: "PUT", body: JSON.stringify(current),
    });
    $("#config-editor").value = JSON.stringify(saved.config, null, 2);
    notify(`Capture region · display ${regionState.display}`);
    $("#region-note").textContent = regionState.rect.width
      ? `Saved: ${regionState.rect.width}\u00d7${regionState.rect.height} at ` +
        `${regionState.rect.x},${regionState.rect.y} on display ${regionState.display}.`
      : `Saved: the whole of display ${regionState.display}.`;
  } catch (err) { notify(`Region: ${err.message}`, "error"); }
}

async function saveConfig(event) {
  event.preventDefault();
  try {
    const base = JSON.parse($("#config-editor").value || "{}");
    for (const field of $$("#setup-form [name]")) {
      let value = field.value;
      const current = getConfigValue(base, field.name);

      if (value === "true" || value === "false") {
        value = value === "true";
      } else if (typeof current === "number" || field.type === "number") {
        // An empty box means "leave it alone", not "set it to zero", and a
        // select hands back a string even when the config wants a number.
        if (value === "") continue;
        const n = Number(value);
        if (!Number.isFinite(n)) continue;
        value = n;
      } else if (typeof current === "boolean") {
        value = value === "true" || value === "1";
      }
      setConfigValue(base, field.name, value);
    }
    const saved = await request("/api/config", { method: "PUT", body: JSON.stringify(base) });
    $("#config-editor").value = JSON.stringify(saved.config, null, 2);
    $("#save-note").textContent = "Saved. Restart for MIDI, OSC and port changes.";
    notify("Config saved");
  } catch (err) { notify(`Save failed: ${err.message}`, "error"); }
}

/* ----------------------------------------------------------- paint loop */

/* Meters repaint on their own clock, not the display's.
 *
 * Painting every animation frame meant that on a 190-channel interface the
 * overview re-filtered every channel, took a Math.max per channel and built a
 * 190-key string sixty times a second. That is far more than meters need and
 * it made the whole page sluggish - including the buttons, which is why the
 * colour sync toggle felt dead when the server side was working perfectly.
 *
 * 30 fps is smoother than the ~10 fps the device reports at, and half the
 * work. The EQ is not metered, so it still paints only when marked dirty. */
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
    dropped_frames: Math.max(0, Math.round(windowMS / (1000 / 60)) - perf.frames),
    meter_frames: perf.meterFrames,
    meter_hz: +(perf.meterFrames / (windowMS / 1000)).toFixed(1),
    data_age_p50_ms: +percentile(ages, 50).toFixed(1),
    data_age_max_ms: +(ages[ages.length - 1] || 0).toFixed(1),
    socket_open: !!(liveSocket && liveSocket.readyState === 1),
    reconnects: perf.reconnects,
    channels: (state.channels || []).length,
    meter_keys: Object.keys(state.meters || {}).length,
  };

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

let silentCheckedAt = 0;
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
      paintDash(now);
      notePerfFrame(now, performance.now() - t0);
      lastFrameAt = now;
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
    lastFrameAt = now;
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
      /* A socket's tone is lock and routing state, which changes on a
       * scale of seconds. It was recomputed on every paint - every socket
       * of every unit, plus a DOM query - which is work in the same frame
       * as the meters for nothing that moves. */
      if (now - rigTonesAt >= 500) { rigTonesAt = now; refreshRigTones(); }
      refreshRigLamps();
      notePerfFrame(now, performance.now() - t0);
    }
    lastFrameAt = now;
    requestAnimationFrame(frame);
    return;
  }

  if (state.view === "eq") {
    const t0 = performance.now();
    if (state.dirty.eq) { paintEQ(); state.dirty.eq = false; }
    notePerfFrame(now, performance.now() - t0);
    lastFrameAt = now;
    requestAnimationFrame(frame);
    return;
  }

  if (now - lastPaintAt >= meterFrameMs()) {
    const t0 = performance.now();
    lastPaintAt = now;
    openTextWindow(now);
    if (state.view === "surround") {
      paintSurround(now);
    } else if (state.view === "mixer") {
      if (now - silentCheckedAt >= 500) { silentCheckedAt = now; refreshSilent(); }
      paintStripMeters(now); state.dirty.strips = false; }
    else if (state.view === "meters") { paintBridge(now); state.dirty.bridge = false; }
    else if (state.view === "overview") {
      for (const { canvas, spec, slug } of headerScreens) {
        RIG_SCREENS[spec.draw](canvas.getContext("2d"), canvas.width, canvas.height, now, spec, rigScanFor(slug));
      }
      updatePanelLamps(headerLamps);
      for (const card of monitor.cards) {
        const t = card.target;
        if (textFrame && t.device) {
          const pair = monitor.pairs[t.device.id];
          const next = t.device.primary ? state.channelsByKey.get("out/" + ctlValue("/controlroom/mainout")) : pair?.output;
          if (next?.id !== t.output?.id) { updateMonitor(); break; }
          t.output = next;
          t.dim = t.device.primary ? ctlValue("/controlroom/dim") : pair?.dim;
        }
        if (textFrame) paintMonitor(card);
        paintMainVU(now, card);
      }
      renderOverviewMeters();
      state.dirty.overview = false;
    }
    notePerfFrame(now, performance.now() - t0);
    lastFrameAt = now;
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

/* ----------------------------------------------------------------- rig

The Rig view answers one question the rest of the console does not: what is
plugged into what, and is that link actually carrying anything.

Nothing here is configured. The topology is read off the hardware. A MADI
converter reports the MIDI port it answered on - "UFX+ Midi Port 3" - and
that port belongs to an interface RMEdiy already knows about, so the MADI
cable must run between those two units. That is the same reasoning a person
does looking at the back of the rack, and it is the only evidence there is:
MADI itself carries no "who is at the other end".

The photographs are RME's own press shots. They are shown only when the
model is the one in the picture, because an ADI-2 Pro and an ADI-2/4
Pro SE are different units and a confident picture of the wrong one is
worse than no picture.
*/

const RIG_PHOTOS = [
  { test: /6432/, slug: "adi6432", of: "ADI-6432" },
  { test: /ufx\+/, slug: "ufx", of: "Fireface UFX+" },
  { test: /adi-?8\s*qs/, slug: "adi8qs", of: "ADI-8 QS" },
  { test: /adi-?2 pro(?! se)/, slug: "adi2", of: "ADI-2 Pro FS Black Edition" },
  // From RME's press archive.
  ...[
    [/adi-?2 dac/, "adi2dac", "ADI-2 DAC"],
    [/adi-?642/, "adi642", "ADI-642"], [/adi-?648/, "adi648", "ADI-648"],
    [/dmc-?842/, "dmc842", "DMC-842"], [/micstasy/, "micstasy", "Micstasy"],
    [/octamic xtc/, "octamicxtc", "OctaMic XTC"],
    [/m-?32 ad(?! pro)/, "m32ad", "M-32 AD"], [/m-?32 da(?! pro)/, "m32da", "M-32 DA"],
    [/m-?16 ad/, "m16ad", "M-16 AD"], [/m-?16 da/, "m16da", "M-16 DA"],
    [/fireface 802(?! ?fs)/, "ff802", "Fireface 802"], [/ufx ?(ii|2)(?!i)/, "ufx2", "Fireface UFX II"],
    [/fireface ucx(?! ?(ii|2))/, "ucx", "Fireface UCX"],
    [/madiface xt(?! ?(ii|2))/, "madifacext", "MADIface XT"],
  ].map(([test, slug, of]) => ({ test, slug, of, ext: "webp" })),
];

/* Where the sockets are on each rear photograph, as fractions of the image,
 * measured off the picture rather than guessed. Only the ports that carry
 * something RMEdiy knows about are marked: a dot over every XLR on a 6432
 * would be 32 dots saying nothing.
 *
 * A marker says one of three things. live: the unit reports a signal there.
 * idle: it reports none. unknown: we cannot tell which of two sockets it is,
 * which is the honest answer for an I64 card - it auto-selects between its
 * optical and coaxial inputs and does not say which it chose. */

/* Which TotalMix channels come out of which socket.
 *
 * Read off the desk rather than taken from a table of models. TotalMix
 * names a channel it has never been told about with its own default -
 * "Output 6", "Input 14" - and names the blocks it does know: "Mic 9",
 * "AES", "ADAT 1", "Phones 1", "MA 1/2". Those two together say where
 * the hardware boundaries are without anybody having to look up a
 * channel count per interface. On this UFX+ the outputs read
 *
 *   0..7   analog, defaults "Output 6", "Output 8"
 *   8..11  "Phones 1" and "Phones 2", a stereo pair each
 *   12..13 "AES"
 *   14..21 "ADAT 1".."ADAT 7/8"      - the first ADAT port
 *   22..29 "ADAT 9/10".."ADAT 15/16" - the second
 *   30..   MADI
 *
 * and the inputs the same, with "Mic 9".."Mic 12" at 8..11 for the four
 * combo jacks that are on the front rather than the back - which is why
 * the eight rear line inputs are channels 1..8 and not 5..12.
 *
 * The ranges below are those boundaries. They are per socket, not per
 * model: a unit whose names say something different gets no mapping and
 * its sockets stay unlabelled, rather than being given this one's. */
/* Eight rear lines, four mic inputs and two phones pairs: the analog side of
 * the UFX family and the 802. */
const RIG_ANALOG_12 = {
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => [
    [`in-${n}`, ["in", n - 1, 1]], [`out-${n}`, ["out", n - 1, 1]]])),
  ...Object.fromEntries([9, 10, 11, 12].map((n) => [`in-${n}`, ["in", n - 1, 1]])),
  phones1: ["out", 8, 2], phones2: ["out", 10, 2],
};

/* `total` is the channel count these digital sockets hold for. ADAT carries
 * fewer channels at double speed and everything after it moves, so with any
 * other count the digital sockets are left alone. From each manual's chapter
 * on channels. */
const RIG_DIGITAL_30 = {
  total: 30,
  "aes-out": ["out", 12, 2], "aes-in": ["in", 12, 2],
  "adat1-out": ["out", 14, 8], "adat1-in": ["in", 14, 8],
  "adat2-out": ["out", 22, 8], "adat2-in": ["in", 22, 8],
};
const RIG_DIGITAL = {
  ff802: RIG_DIGITAL_30,
  ufx2: RIG_DIGITAL_30,
  ucx: {
    total: 18, "spdif-in": ["in", 8, 2], "spdif-out": ["out", 8, 2],
    "adat1-in": ["in", 10, 8], "adat1-out": ["out", 10, 8],
  },
};

const RIG_SOCKET_CHANNELS = {
  ff802: RIG_ANALOG_12,
  ufx2: RIG_ANALOG_12,
  ucx: {
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`in-${n}`, ["in", n - 1, 1]])),
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`out-${n}`, ["out", n - 1, 1]])),
    phones1: ["out", 6, 2],
  },
  // Its manual does not say where AES and MADI start in the list.
  madifacext: {
    "in-1": ["in", 0, 1], "in-2": ["in", 1, 1],
    "out-1": ["out", 0, 1], "out-2": ["out", 1, 1], phones1: ["out", 2, 2],
  },
  ufx: {
    ...RIG_ANALOG_12,
    "aes-out": ["out", 12, 2], "aes-in": ["in", 12, 2],
    "adat1-out": ["out", 14, 8], "adat2-out": ["out", 22, 8],
    "adat1-in": ["in", 14, 8], "adat2-in": ["in", 22, 8],
    "madi-opt-out": ["out", 30, 64], "madi-opt-in": ["in", 30, 64],
  },
  /* The ADI-6432's AES breakouts, which are TotalMix channels like any
   * other socket on the desk.
   *
   * These were skipped on the grounds that nothing reports where a
   * converter's analogue sockets land - the rule written for the ADI-8
   * QS, whose eight A/D channels sit somewhere inside a block of eight
   * and the unit does not say where. The 6432 is not that case. It is a
   * 1:1 breakout: it converts all 64 MADI channels to AES and back, the
   * panel prints the block under each connector ("Channel 1-8" and so
   * on), and the mapping is the identity. The two facts needed to turn
   * that into a TotalMix channel are both confirmed - the panel's own
   * legend, and that the UFX+ numbers MADI from index 30, which
   * TotalMix settles itself by naming in/62 "MA 33/34".
   *
   * Each connector is AES I/O, so it carries both directions: the AES
   * outputs are the desk's MADI sends and the AES inputs are its MADI
   * returns.
   *
   * One caveat is real and is stated on the socket rather than hidden:
   * MADI 33-40 is also the ADI-8 QS's block, so on that one connector
   * whichever converter is last in the ring owns the return half. */
  adi6432: {
    "aes-1-4": [["out", 30, 8], ["in", 30, 8]],
    "aes-5-8": [["out", 38, 8], ["in", 38, 8]],
    "aes-9-12": [["out", 46, 8], ["in", 46, 8]],
    "aes-13-16": [["out", 54, 8], ["in", 54, 8]],
    "aes-17-20": [["out", 62, 8], ["in", 62, 8]],
    "aes-21-24": [["out", 70, 8], ["in", 70, 8]],
    "aes-25-28": [["out", 78, 8], ["in", 78, 8]],
    "aes-29-32": [["out", 86, 8], ["in", 86, 8]],
  },
};

// The one connector whose return half the ADI-8 QS takes over.
const RIG_6432_QS_OVERLAP = "aes-17-20";

/* The ADI-8 QS's sockets, which resolve to two different things.
 *
 * It has no TotalMix channels of its own - it is on the far end of a
 * MADI cable, and TotalMix has never heard of it. So a socket here maps
 * to the converter's own A/D or D/A meter, which it reports over SysEx
 * in reply to 11h, *and* to the UFX+ MADI channel the same audio lands
 * on, which is where you would reach for it in the mixer.
 *
 * The block is channels 33-40, worked out from the panel ID (19.1: the
 * low nibble is the device ID, 9.5 numbers the panel from 1, 12.3 says
 * one block of eight is replaced; wire nibble 4 means panel ID 5 means
 * 33-40). The UFX+ numbers MADI from in/30, so channel 33 is in/62 -
 * and TotalMix names that channel "MA 33/34" itself, which is what
 * checked the arithmetic rather than being where it came from.
 *
 * Both halves are worth showing. The converter's meter says what its
 * A/D actually sees; the desk channel says where that signal is. A
 * socket that is silent on one and not the other is the useful case. */
const ADI8QS_MADI_FIRST = 33;
const UFX_MADI_IN_BASE = 30; // MADI channel 1 is in/30 and out/30

/* The desk strips the QS's MADI block lands on, named the way TotalMix
 * names them. A stereo pair is addressed only at its even index, so the
 * block is four strips rather than eight channels. */
function adi8qsDeskStrips() {
  const first = UFX_MADI_IN_BASE + ADI8QS_MADI_FIRST - 1;
  const names = [];
  for (let i = first; i < first + 8; i += 2) {
    const ch = state.channelsByKey?.get(`in/${i}`);
    if (ch) names.push(ch.name);
  }
  return names.length ? names.join(", ") : `in/${first}\u2013${first + 7}`;
}

function adi8qsSocket(portID) {
  let m = /^(in|out)-([1-8])$/.exec(portID);
  if (m) {
    const side = m[1] === "in" ? "ad" : "da";
    const i = Number(m[2]) - 1;
    return { side, from: i, count: 1 };
  }
  m = /^analog-(in|out)-dsub$/.exec(portID);
  if (m) return { side: m[1] === "in" ? "ad" : "da", from: 0, count: 8 };
  return null;
}

/* Whether the unit's A/D is actually in circuit.
 *
 * The INPUT selector chooses what feeds the unit's MADI block, and with
 * "Digital input" chosen that is the AES or ADAT input, not the A/D -
 * the unit is a digital patch and the analogue inputs are out of the
 * path. RMEdiy was marking all eight of them from the 11h level reply
 * anyway, and opening an "Analog inputs" meter on them, which is a
 * reading about a converter that is not converting anything. The D/A
 * side is unaffected: MADI to analogue out runs whatever the input
 * selector is doing. */
function adi8qsADLive() {
  const st = rigScanFor("adi8qs")?.state_8qs;
  if (!st || st.analog_input === undefined) return true;
  return !String(st.analog_input).toLowerCase().includes("digital");
}

// The side of the converter a socket is on, or null when that side is
// not in circuit.
function adi8qsLiveSocket(portID) {
  const sock = adi8qsSocket(portID);
  if (!sock) return null;
  if (sock.side === "ad" && !adi8qsADLive()) return null;
  return sock;
}

/* The channels on a socket, as channel records, skipping any the desk
 * has not mentioned - a MADI range is declared 64 wide and the desk may
 * report fewer. */
function rigSocketChannels(slug, portID) {
  let spec = RIG_SOCKET_CHANNELS[slug]?.[portID];
  const digital = RIG_DIGITAL[slug]?.[portID];
  if (!spec && digital) {
    const count = (state.channels || []).filter((c) => c.bus === "out").length;
    if (count === RIG_DIGITAL[slug].total) spec = digital;
  }
  if (!spec) return [];
  // One block, or several: an AES breakout carries a send block and a
  // return block on the same connector.
  const blocks = Array.isArray(spec[0]) ? spec : [spec];
  const out = [];
  for (const [bus, from, count] of blocks) {
    for (let i = from; i < from + count; i++) {
      const ch = state.channelsByKey?.get(`${bus}/${i}`);
      if (ch) out.push(ch);
    }
  }
  return out;
}

/* Where the sockets, lamps and displays are on each picture. It is geometry
 * traced from the pictures, kept in img/panels.json and fetched the first time
 * the page needs it: a thousand positions have no business in the script
 * every other page loads. */
const RIG_PORTS = {};
const RIG_PANELS = {};

function useRigPanels(file) {
  for (const [slug, panel] of Object.entries(file?.devices || {})) {
    RIG_PANELS[slug] = panel;
    RIG_PORTS[slug] = panel.ports.map((port) => (
      port.clip ? { ...port, clip: file.clips?.[port.clip] || port.clip } : port));
  }
}

/* The label on the line between a host and a converter. Every clause is
 * something a unit actually reported; a socket type appears only when the
 * unit names it, and the line reads "socket not reported" rather than
 * picking one when it does not. */
function rigLinkText(scan, allScans) {
  const s = scan?.state;
  const t = rigTransport(scan, allScans);
  const bits = [];

  if (t.over === "MADI") bits.push("MIDI over MADI, on the channel 56 user bit");
  else if (t.over === "DIN") bits.push("MIDI over a DIN cable");
  else bits.push("MIDI, carrier not reported");

  if (s?.active_input) {
    bits.push(`${s.active_input === "Optical" ? "optical" : "coaxial"} input (the unit reports it)`);
  } else if (t.over === "MADI") {
    bits.push("socket not reported");
  }

  if (scan?.port_name) bits.push(rigPortName(scan.port_name));

  // Lock is only known for a unit that reports it. No report is not "dead".
  const tone = s ? (s.madi_lock ? "live" : "dead") : null;
  return [t.over === "MADI" ? "MADI" : "MIDI", bits.join(" \u00b7 "), tone];
}

/* Whether a converter is reached over MADI or over a DIN cable, and on what
 * evidence. The port number is not evidence: ScanMADI sweeps every RME port,
 * DIN ones included, so "answered on Midi Port 3" says nothing by itself.
 *
 * Two things do. A unit that reports its own remote source - the ADI-6432
 * has midi_remote in its dump - settles its own case. And a unit that cannot
 * report it, like the ADI-8 QS, is still settled if another unit on the same
 * MIDI port says that port carries MADI-embedded MIDI, because one port
 * carries one transport.
 *
 * Anything else returns "unknown", which is the whole point: a label that
 * says optical when nobody measured optical is how today went. */
function rigTransport(scan, allScans) {
  if (!scan) return { over: null, why: "no scan for this unit" };
  const own = scan.state?.midi_remote;
  if (own === "MADI") {
    return { over: "MADI", why: "the unit reports its remote source as MADI" };
  }
  if (own === "DIN") {
    return { over: "DIN", why: "the unit reports its remote source as the DIN sockets" };
  }
  const sibling = (allScans || []).find((o) =>
    o !== scan && o.port_name === scan.port_name && o.state?.midi_remote === "MADI");
  if (sibling) {
    return {
      over: "MADI",
      why: `${sibling.model} answers on the same port and reports MADI, and one port carries one transport`,
    };
  }
  return { over: null, why: "this unit does not report its remote source" };
}

/* What each marked socket is doing, from what the unit reports. Returns
 * {state, why} so the title can say why a dot is lit, which matters when
 * the answer is "we cannot tell". */
/* The one test for "RMEdiy has something to show for this socket".
 *
 * There were two, and they disagreed. The marker asked
 * rigSocketChannels, which is TotalMix only, so every ADI-8 QS socket
 * came back empty and none of them got the pointer cursor - while the
 * panel knew better and opened the converter's own A/D meter anyway.
 * And the click handler asked nothing at all, so a socket with no
 * reading of any kind opened a panel whose entire content was "No
 * TotalMix channel is mapped to this socket", which is a sentence about
 * RMEdiy rather than about the rig. The mains inlet said it. */
/* The converter's own meter keys for a socket, in panel order.
 *
 * madi_levels publishes these as madi/<model>/<device>/<ad|da>/<n>,
 * model 65 being 0x41, the ADI-8 QS. The prefix was built inline in the
 * panel, which meant rigPortState could not see these meters at all and
 * marked every analogue socket on the unit "RMEdiy has no status for
 * this port" - so the eight sockets whose levels RMEdiy actually polls
 * were the eight it drew nothing on. */
function adi8qsMeterKeys(portID) {
  const sock = adi8qsLiveSocket(portID);
  if (!sock) return [];
  const dev = (state.devices || []).find((d) => d.id?.startsWith("madi-65-"));
  const ids = /madi-(\d+)-(\d+)/.exec(dev?.id || "madi-65-4");
  const keys = [];
  for (let i = sock.from; i < sock.from + sock.count; i += 1) {
    keys.push(`madi/${ids[1]}/${ids[2]}/${sock.side}/${i}`);
  }
  return keys;
}

/* The channels a converter meters itself on a socket: {side, from, count}.
 * An input the unit says is not in use has none. */
function madiSocket(slug, portID) {
  if (slug === "adi8qs") return adi8qsLiveSocket(portID);
  const scan = rigScanFor(slug);
  if (!scan?.report || scan.report.sockets?.[portID]?.state === "idle") return null;
  let m = /^(in|inst|out)-(\d+)$/.exec(portID);
  let got = m && { side: m[1] === "out" ? "da" : "ad", from: Number(m[2]) - 1, count: 1 };
  m = /^dsub-(in|out)-(\d+)$/.exec(portID);
  if (m) got = { side: m[1] === "out" ? "da" : "ad", from: Number(m[2]) - 1, count: 8 };
  m = slug === "octamicxtc" && /^phones(\d)$/.exec(portID);
  if (m) got = { side: "da", from: (Number(m[1]) - 1) * 2, count: 2 };
  if (!got) return null;
  const key = `madi/${scan.model_id}/${scan.device_id}/${got.side}/${got.from}`;
  return state.meters?.[key] === undefined ? null : got;
}

function madiSocketKeys(slug, portID) {
  if (slug === "adi8qs") return adi8qsMeterKeys(portID);
  const sock = madiSocket(slug, portID);
  const scan = sock && rigScanFor(slug);
  return sock ? Array.from({ length: sock.count },
    (_, i) => `madi/${scan.model_id}/${scan.device_id}/${sock.side}/${sock.from + i}`) : [];
}

function rigSocketKnown(slug, portID) {
  return rigSocketChannels(slug, portID).length > 0 || madiSocket(slug, portID) !== null
    || rigSocketInfo(slug, portID) !== null;
}

/* What is known about a socket that has no meter: {why, rows}, or null. The
 * sentence is the one its mark carries, the rows are the settings and readings
 * that belong to that socket. */
function rigSocketInfo(slug, portID) {
  const port = (RIG_PORTS[slug] || []).find((x) => x.id === portID);
  if (!port) return null;
  const madi = rigScanFor(slug);
  const got = rigPortState(slug, port, rigDeviceFor(slug), madi);
  if (got.state === "unknown" || !got.why) return null;
  const rows = slug === "adi2" || slug === "adi2dac" ? adiSocketRows(portID)
    : madi ? madiSocketRows(madi, portID) : [];
  return { why: got.why, rows };
}

/* A converter's own facts that are about this kind of socket. */
function madiSocketRows(madi, portID) {
  const about = /^madi/.test(portID) ? /madi|active input|format|redundancy|^lock$/i
    : /^word/.test(portID) ? /clock|word/i
    : /^midi/.test(portID) ? /remote/i
    : /^(in|inst|analog-in|dsub-in)/.test(portID) ? /analog in|limiter|trim/i
    : /^(out|analog-out|dsub-out)/.test(portID) ? /analog out|^level$/i
    : /^(aes|adat)/.test(portID) ? /digital|aes|adat/i : null;
  return about ? madiFacts(madi).filter(([name]) => about.test(name)) : [];
}

/* The settings and readings behind one ADI-2 socket. A name the connected
 * model does not have is left out. */
function adiSocketRows(portID) {
  const io = state.status?.adi?.device_status?.seen ? state.status.adi.device_status.io : null;
  const set = (address, names) => names.flatMap((name) => {
    const meta = (state.adiModel?.params?.[String(address)] || []).find((m) => m.name === name);
    const value = meta && displayValue(meta);
    return value === undefined ? [] : [[name, formatValue(meta, value)]];
  });
  const input = (name, i) => (!i?.lock ? [[name, "no lock"]] : [
    [name, { src: "locked, SRC on", synced: "locked and synced", unsteady: "sync drops out" }[i.sync_state] || "locked, not synced"],
    ...(i.rate ? [[`${name} rate`, i.rate]] : []),
    [`${name} format`, [adiInputKind(i), i.bits_24 && "24 bit", i.emphasis && "emphasis"].filter(Boolean).join(", ")],
  ]);
  const OUTPUT = ["Source", "Volume", "Mute", "Dim", "Ref Level", "Auto Ref Level", "Balance", "Mono", "Width",
    "Polarity", "Crossfeed", "DA Filter", "De-Emphasis", "Loudness Enable", "Lock Volume", "Loopback to USB"];
  const clock = io ? [["Clock", [io.clock, io.rate].filter(Boolean).join(", ")]] : [];

  if (/^out-/.test(portID)) {
    const rear = /^out-trs/.test(portID) && String(adiNamed("Rear TRS Source", 3)?.value ?? "").toLowerCase().startsWith("ph");
    return [...set(rear ? 9 : 3, OUTPUT), ...clock];
  }
  const phones = { "phones-12": 6, phones: 6, "phones-34": 9, iem: 9 }[portID];
  if (phones) return [...set(phones, OUTPUT), ...set(12, ["Dual Phones", "Bal. TRS Phones Mode"]), ...clock];
  if (portID === "in-l" || portID === "in-r") {
    return [...set(0, ["Ref Level", "Auto Ref Level", portID === "in-l" ? "Trim Gain Left" : "Trim Gain Right",
      "Phase Invert", "M/S-Proc", "AD Filter", "AD Conversion", "DC Filter"]), ...clock];
  }
  if (/^(spdif-.*in|aes3)$/.test(portID)) {
    const optical = io?.spdif_source === "Optical";
    return [
      ...(portID === "aes3" ? input("AES", io?.aes) : []),
      ...((portID === "aes3" || portID === "spdif-coax-in") === !optical ? input("SPDIF", io?.spdif) : []),
      ...set(12, ["SPDIF Input", "SRC Mode", "SRC Gain dig."]), ...clock];
  }
  if (portID === "spdif-out") return [...set(12, ["Digital Out Source", "Optical Out Source"]), ...clock];
  if (portID === "usb") {
    const a = state.status.adi;
    return [["MIDI ports", `in ${a.midi_port_in}, out ${a.midi_port_out}`], ["Last reply", rigAgo(a.last_update)],
      ...[[3, "Line Out"], [6, "Phones 1/2"], [9, "Phones 3/4"]].flatMap(([address, name]) =>
        set(address, ["Loopback to USB"]).map(([, value]) => [`${name} loopback`, value])), ...clock];
  }
  return clock;
}

function rigInfoHTML({ why, rows }) {
  return `<p class="hint">${esc(why.charAt(0).toUpperCase() + why.slice(1))}</p>`
    + rows.map(([name, value, tone]) => devField(name, value ?? "--", tone)).join("");
}

// Keeps the open panel's readings current without rebuilding it.
function refreshRigInfo() {
  const box = $("#rig-detail .rig-info");
  if (!box || !state.rigPort) return;
  const info = rigSocketInfo(state.rigPort.slug, state.rigPort.id);
  const html = info ? rigInfoHTML(info) : "";
  if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
}

function rigPortState(slug, port, device, madi) {
  const s6432 = madi?.state;
  const s8qs = madi?.state_8qs;
  const out = /-out$/.test(port.id);

  /* A socket with TotalMix channels on it is never unknown.
   *
   * The note below is from when the only evidence about a UFX+ socket
   * was the shape of the rig around it, so 29 of its 32 sockets were
   * drawn as "RMEdiy cannot tell" and then dropped. That was true of the
   * cable - nothing reports whether one is plugged in - but not of the
   * socket: the desk says what channel comes out of it, what that
   * channel is called, what level it is at and what is feeding it. That
   * is more than enough to mark it and let it be clicked.
   *
   * Live means the channel is passing something, so the ring tracks
   * signal rather than cabling and never claims a cable is there. An
   * unmuted channel sitting silent is a candidate; a muted one is left
   * as a plain mark. */
  const chans = rigSocketChannels(slug, port.id);
  if (chans.length) {
    let best = -Infinity;
    let anyOpen = false;
    for (const ch of chans) {
      if (!ch.mute) anyOpen = true;
      best = Math.max(best, ...meterValues(ch.key));
    }
    const names = chans.slice(0, 3).map((c) => c.name).join(", ")
      + (chans.length > 3 ? ` and ${chans.length - 3} more` : "");
    if (best > -60) {
      return { state: "live", why: `${names} - passing ${formatDB(best)}` };
    }
    if (anyOpen) return { state: "candidate", why: `${names} - open, silent` };
    return { state: "idle", why: `${names} - muted` };
  }

  /* A socket the converter meters itself, same rule as a TotalMix one.
   *
   * The ADI-8 QS is on the far end of a MADI cable and TotalMix has
   * never heard of it, so rigSocketChannels is empty for all sixteen of
   * its analogue sockets - but the unit answers 11h with a level per
   * A/D and D/A channel, which is a better reading than most of this
   * panel has. It is eight steps rather than a continuous level, so
   * "passing" is any step above the bottom one. */
  if (slug === "adi8qs") {
    if (adi8qsSocket(port.id)?.side === "ad" && !adi8qsADLive()) {
      // Worth saying rather than leaving blank: this is the answer to
      // "why is nothing coming in on my analogue inputs".
      return {
        state: "idle",
        why: "the INPUT selector is on Digital input, so the A/D is out of "
          + "circuit and these sockets feed nothing",
      };
    }
  }
  const own = madiSocketKeys(slug, port.id);
  if (own.length) {
    const best = Math.max(...own.map((k) => Math.max(MIN_DB, ...meterValues(k))));
    const what = madiSocket(slug, port.id).side === "ad" ? "A/D" : "D/A";
    if (best > -100) return { state: "live", why: `${what} - passing ${formatDB(best)}` };
    return { state: "candidate", why: `${what} - the unit reports silence` };
  }
  // Every other converter says for itself which sockets it has a reading for.
  if (madi?.report) {
    const got = madi.report.sockets?.[port.id];
    return got ? { state: got.state, why: got.why }
      : { state: "unknown", why: "the unit reports nothing about this socket" };
  }

  /* The UFX+ is the host, so what RMEdiy knows about it is not a status dump
   * but the shape of the rig it sits in. Three sockets can be spoken for
   * with evidence, and the rest cannot - and saying so is the point of the
   * exercise, because the alternative is 32 markers that all mean "there is
   * a socket here", which the photograph already says. */
  /* The ADI-2 Pro. Its SysEx dump says which digital input is selected
   * and whether the unit is answering, and that is all the evidence there
   * is - nothing reports whether a cable is in a socket. So USB is live
   * when the unit answers, the selected digital input is a candidate, and
   * the analogue sockets stay unknown rather than being drawn as though
   * the device had confirmed them. */
  if (slug === "adi2" || slug === "adi2dac") {
    const a = state.status?.adi;
    if (!a?.status_loaded) return { state: "unknown" };
    if (port.id === "usb") {
      return { state: "live", why: "the unit is answering SysEx over USB" };
    }
    // Lock comes from the unit's status message. A clock set to SPDIF says
    // nothing about whether a signal is there.
    const io = a.device_status?.seen ? a.device_status.io : null;
    const plugged = { "phones-12": ["phones_1_plug", 6], phones: ["phones_1_plug", 6],
      "phones-34": ["phones_2_plug", 9], iem: ["phones_2_plug", 9] }[port.id];
    if (plugged) {
      if (!io) return { state: "unknown" };
      if (!io[plugged[0]]) return { state: "idle", why: "nothing plugged in" };
      const vol = adiNamed("Volume", plugged[1])?.value;
      return { state: "live", why: `plugged in${vol === undefined || vol === null ? "" : ` \u00b7 ${vol} dB`}` };
    }
    if (port.id === "spdif-coax-in" || port.id === "spdif-opt-in") {
      if (!io) return { state: "unknown" };
      const mine = io.spdif_source === (port.id === "spdif-opt-in" ? "Optical" : "Coax");
      if (!mine) return { state: "idle", why: "the unit is using the other SPDIF input" };
      return io.spdif.lock ? { state: "live", why: `SPDIF ${adiInputText(io.spdif)}` }
        : { state: "idle", why: "no signal locked" };
    }
    if (port.id === "spdif-in" || port.id === "aes3") {
      if (!io) return { state: "unknown" };
      const optical = io.spdif_source === "Optical";
      const mine = port.id === "spdif-in"
        ? [optical && ["SPDIF", io.spdif]]
        // The breakout cable carries AES and coaxial SPDIF.
        : [["AES", io.aes], !optical && ["coaxial SPDIF", io.spdif]];
      const locked = mine.filter((m) => m && m[1].lock);
      if (locked.length) {
        return { state: "live", why: locked.map(([n, i]) => `${n} ${adiInputText(i)}`).join(" \u00b7 ") };
      }
      if (port.id === "spdif-in" && io.adat) return { state: "live", why: "ADAT signal detected" };
      if (port.id === "spdif-in" && !optical) return { state: "idle", why: "the unit is using the coaxial input" };
      return { state: "idle", why: "no signal locked" };
    }

    /* The analogue outputs, from the parameters the unit really reports.
     *
     * The XLR and TRS pairs are not the same output. Line Out always
     * feeds the XLRs; the rear TRS pair is switchable and the unit says
     * which way it is set, in "Rear TRS Source" - Line 1/2 or Ph. 3/4.
     * That one parameter is the whole reason these four sockets can be
     * marked at all, and it is documented rather than inferred.
     *
     * Not read: the status message's "active output" and "active line
     * output". RME's table names the fields and not their values. */
    const lineOutLabel = (what) => {
      const source = adiNamed("Source", 3)?.value;
      const vol = adiNamed("Volume", 3);
      const muted = Number(adiNamed("Mute", 3)?.value) === 1;
      const bits = [what];
      if (source) bits.push(`fed from ${source}`);
      if (vol && vol.value !== undefined && vol.value !== null) bits.push(`${vol.value} dB`);
      if (muted) bits.push("muted");
      return bits.join(" \u00b7 ");
    };

    if (port.id === "out-xlr-l" || port.id === "out-xlr-r") {
      const muted = Number(adiNamed("Mute", 3)?.value) === 1;
      return { state: muted ? "idle" : "live", why: lineOutLabel("Line Out, on the XLRs") };
    }
    if (port.id === "out-rca-l" || port.id === "out-rca-r") {
      const muted = Number(adiNamed("Mute", 3)?.value) === 1;
      return { state: muted ? "idle" : "live", why: lineOutLabel("Line Out, on the RCAs") };
    }
    if (port.id === "out-trs-l" || port.id === "out-trs-r") {
      const trs = String(adiNamed("Rear TRS Source", 3)?.value ?? "");
      // Only the ADI-2/4 has the switch. On an ADI-2 Pro the TRS pair is
      // always Line Out 1/2 (manual, 21.2), so no switch is an answer too.
      const switchable = !state.adiModel
        || (state.adiModel.params?.["3"] || []).some((m) => m.name === "Rear TRS Source");
      if (!trs && switchable) return { state: "unknown" };
      if (trs.toLowerCase().startsWith("ph")) {
        const vol = adiNamed("Volume", 9);
        const bits = ["Phones 3/4, switched to the rear TRS jacks"];
        if (vol && vol.value !== undefined && vol.value !== null) bits.push(`${vol.value} dB`);
        return { state: "live", why: bits.join(" \u00b7 ") };
      }
      const muted = Number(adiNamed("Mute", 3)?.value) === 1;
      return { state: muted ? "idle" : "live", why: lineOutLabel("Line Out, on the rear TRS jacks") };
    }

    /* The analogue inputs are in circuit when something is listening to
     * them. The three outputs each name their own source, so "Analog"
     * anywhere means the A/D is feeding something. */
    if (port.id === "in-l" || port.id === "in-r") {
      const listeners = [[3, "Line Out"], [6, "Phones 1/2"], [9, "Phones 3/4"]]
        .filter(([addr]) => String(adiNamed("Source", addr)?.value ?? "").toLowerCase() === "analog")
        .map(([, name]) => name);
      if (!listeners.length) {
        return { state: "idle", why: "no output is taking the analogue input" };
      }
      return { state: "live", why: `feeding ${listeners.join(" and ")}` };
    }

    if (port.id === "spdif-out") {
      const dig = adiNamed("Digital Out Source", 12)?.value;
      return dig
        ? { state: "live", why: `digital output carrying ${dig}` }
        : { state: "unknown" };
    }

    /* Everything else - the mains inlet - has no reading, and an arm
     * that ends in a bare return prints its last sentence on whatever
     * it did not test for. */
    return { state: "unknown" };
  }

  if (RIG_INTERFACES[slug] && slug !== "ufx") {
    const { host } = RIG_INTERFACES[slug];
    if (host.includes(port.id)) {
      if (!rigHostUp(slug)) return { state: "idle", why: "no host connection" };
      return host.length === 1
        ? { state: "live", why: "TotalMix is reachable, so the host link is up" }
        : { state: "candidate", why: "a host is connected; which of its connections it uses is not reported" };
    }
    return { state: "unknown", why: "RMEdiy has no reading for this socket" };
  }

  if (slug === "ufx") {
    if (port.id === "usb") {
      return { state: "live", why: "TotalMix is reachable, so the host link is up" };
    }
    if (port.id === "madi-opt-out" || port.id === "madi-opt-in") {
      // A converter answering on this unit's MIDI port 3 is MIDI carried in
      // the MADI stream's channel 56, so the optical MADI pair is carrying
      // it. Which of the two physical sockets each end of the ring uses is
      // not reported by anything, so both are marked as candidates rather
      // than one being picked.
      const viaMadi = (state.madi?.devices || []).some((d) => d.port_name);
      if (viaMadi) {
        return {
          state: "candidate",
          why: "a converter answers over MIDI-over-MADI, so the ring is up - "
            + "nothing reports which of the two sockets each leg uses",
        };
      }
      return { state: "idle", why: "no converter is answering over MADI" };
    }
    if (/^midi1-/.test(port.id)) {
      return { state: "unknown", why: "RMEdiy cannot see what is plugged in here" };
    }
    // Every other socket is a real socket RMEdiy has no reading for. The
    // photograph already shows it is there.
    return { state: "unknown", why: "RMEdiy has no reading for this socket" };
  }

  if (/^midi-/.test(port.id)) {
    // A unit on MADI remote is not using its DIN sockets, and says so.
    const remote = s6432?.midi_remote;
    if (remote === "MADI") return { state: "idle", why: "remote is on MADI, so the DIN sockets are unused" };
    if (remote === "DIN") return { state: "live", why: "remote is on the DIN sockets" };
    // The ADI-8 QS's dump does not carry a remote field, but RMEdiy knows
    // how it reached the unit: a converter answering on a MADI port is not
    // being driven through its DIN sockets. That is evidence from this end
    // of the link rather than a reading off the device, so it is phrased
    // that way.
    if (madi?.port_name) {
      return { state: "idle", why: "RMEdiy reaches this unit over MADI, so the DIN sockets are not in use" };
    }
    return { state: "unknown", why: "RMEdiy cannot see what is plugged in here" };
  }

  /* The AES breakouts carry real evidence, which is unusual on a rear
   * panel: the 6432 reports lock and audio per AES port, and the panel
   * prints which four ports each D-sub carries. So a connector is live
   * when one of its four is locked, and says how many - which is the one
   * thing you want to know when a channel has gone missing and you are
   * standing behind the rack deciding which cable to pull. */
  const aesRange = /^aes-(\d+)-(\d+)$/.exec(port.id);
  if (aesRange && (s6432 || s8qs)) {
    const lock = (s6432 || s8qs).aes_lock || [];
    const first = Number(aesRange[1]) - 1;
    const last = Number(aesRange[2]) - 1;
    const slice = lock.slice(first, last + 1);
    const n = slice.filter(Boolean).length;
    if (!slice.length) return { state: "unknown", why: "the unit reports no lock for these ports" };
    if (!n) return { state: "idle", why: "none of these AES ports is locked" };
    return {
      state: "live",
      why: `${n} of ${slice.length} AES ports on this connector are locked`,
    };
  }

  if (slug === "adi8qs" && s8qs) {
    if (port.id === "aes-io") {
      const n = (s8qs.aes_lock || []).filter(Boolean).length;
      if (!n) return { state: "idle", why: "no AES port is locked" };
      return { state: "live", why: `${n} AES port(s) locked` };
    }
    if (port.id === "adat-in-main") {
      return s8qs.adat1_lock
        ? { state: "live", why: "ADAT 1 is locked" }
        : { state: "idle", why: "ADAT 1 reports no lock" };
    }
    if (port.id === "adat-in-aux") {
      return s8qs.adat2_lock
        ? { state: "live", why: "ADAT 2 is locked" }
        : { state: "idle", why: "ADAT 2 reports no lock" };
    }
    if (port.id === "word-in") {
      // The clock section says whether word clock is the reference; it
      // does not say whether a cable is in the socket when it is not.
      return String(s8qs.clock_source || "").toLowerCase().includes("word")
        ? { state: "live", why: "word clock is the clock source" }
        : { state: "unknown", why: "word clock is not the clock source" };
    }
    if (/^madi-(opt|bnc)-in$/.test(port.id)) {
      const optical = String(s8qs.digital_input || "").toLowerCase().includes("option");
      if (!optical) return { state: "idle", why: "the option card is not the selected input" };
      // Which of the card's two sockets carries it is not reported.
      return {
        state: "candidate",
        why: "the option card is the selected input; the unit does not say which of its two sockets",
      };
    }
  }

  /* Scoped to the MADI inputs, because it used to be the fall-through.
   *
   * "The unit reports it is listening on Optical" is a true sentence
   * about madi-bnc-in and a meaningless one about the mains inlet, the
   * RS-232 port and the word clock sockets - which is where it was
   * being printed, in an idle ring, on a photograph. Each of those got
   * a mark asserting something the dump says nothing about. A reading
   * that is about one socket has to be tested against that socket. */
  if (slug === "adi6432" && s6432 && /^madi-(opt|bnc)-(in|out)$/.test(port.id)) {
    if (out) {
      // The dump has nothing about the outputs. A downstream unit reporting
      // lock is the only evidence they carry anything, and it still does not
      // say which of the two sockets the cable is in.
      return { state: "unknown", why: "the unit reports no state for its outputs" };
    }
    const chosen = s6432.active_input === "Optical" ? "madi-opt-in" : "madi-bnc-in";
    if (port.id !== chosen) {
      return { state: "idle", why: `the unit reports it is listening on ${s6432.active_input}` };
    }
    if (!s6432.madi_lock) return { state: "idle", why: "selected by the unit, but nothing is locked" };
    return {
      state: "live",
      why: `the unit reports this input selected and locked${s6432.madi_sync ? " and synced" : ", but NOT synced"}`,
    };
  }

  /* Scoped for the same reason. As the fall-through this marked the
   * mains inlet, the remote socket, both ADAT outputs and both analogue
   * D-subs as candidates carrying "MADI is locked and synced, on one of
   * these two" - a reading about the I64 card's two sockets, printed on
   * eight that are not them. */
  if (slug === "adi8qs" && s8qs && /^madi-(opt|coax)-(in|out)$/.test(port.id)) {
    if (out) return { state: "unknown", why: "the unit reports no state for its outputs" };
    if (!s8qs.option_lock) return { state: "idle", why: "the MADI input reports no lock" };
    // The card picks between its two inputs by itself and does not report
    // which, so naming one would be a guess dressed up as a reading. Marking
    // both says the true thing - the signal is arriving on one of these -
    // which is more use than marking neither.
    return {
      state: "candidate",
      why: `MADI is locked${s8qs.option_sync ? " and synced" : ", but NOT synced"}`
        + ", on one of these two - the I64 card does not report which",
    };
  }

  return { state: "unknown", why: "RMEdiy has no status for this port" };
}

// One face of one device: the photograph, plus the socket markers if it is
// the rear. The markers are a percentage of the photograph, so their
// containing block has to be the photograph and nothing else. They used to
// sit on .rig-shot, which carries 10px of padding, so every position was a
// percentage of a box 20px wider than the picture inside it - a drift that
// is nearly nothing at the left edge and half a socket by the right, which
// is what made the coaxial markers sit on their labels while the optical
// ones looked fine.
/* The named facts a MADI converter reports. RME publish the parameter table
 * for both of these models - the ADI-6432's in its manual's MIDI appendix and
 * the ADI-8 QS's in chapter 19.3 - so the values are decoded rather than
 * listed by index. One list, read by the Rig tab and by the device panel, so
 * the two cannot drift apart. */
function madiFacts(madi) {
  const s8 = madi?.state_8qs;
  if (s8) {
    // Where this unit's eight channels sit in the 64 channel MADI stream,
    // and the ID as the front panel shows it - which is one more than the
    // number on the wire, so printing the wire value alone sends somebody
    // looking at the wrong setting.
    const block = madi.madi_first
      ? [["MADI block", `ch ${madi.madi_first}-${madi.madi_last} (panel ID ${madi.panel_id})`]]
      : [];
    return [
      ...block,
      ["clock", `${s8.clock_source} · ${s8.clock_range}`],
      ["digital in", s8.digital_input],
      ["analog in", s8.analog_input],
      ["analog out", s8.analog_output],
      ["limiter", s8.limiter === "Off" ? "Off" : `${s8.limiter} · drive ${s8.limiter_drive}`],
      ["level", s8.level_enabled
        ? `out ${s8.output_level}${s8.output_dim ? ", dimmed" : ""} · stored ${s8.reference_level}`
        : "global level off, fixed at 0 dB"],
      ["trim", s8.trim_enabled ? "on" : "off"],
      ["digital to digital", s8.digital_to_digital],
      // Reported only while something is patched; see madi_8qs.go.
      ...(s8.patch || []).map((p) => [`${p.output} out`, `from ${p.source}`]),
      ["delay comp", s8.delay_compensation ? "on" : "off"],
      ["auto device", s8.auto_device ? "on" : "off"],
      // Lock without sync is the state worth seeing: a signal is present and
      // will not play cleanly, and one "connected" flag cannot say that.
      ["MADI input", s8.option_lock
        ? `locked${s8.option_sync ? " and synced" : ", NOT synced - check the clock source"}`
        : "no lock"],
    ];
  }
  const s6 = madi?.state;
  if (s6) {
    return [
      ["MADI input", s6.madi_input],
      ["active input", s6.active_input],
      ["format", `${s6.madi_format} · ${s6.madi_frame} frame`],
      ["clock", `${s6.clock_source} · ${s6.clock_range}`],
      ["MIDI remote", s6.midi_remote],
      ["redundancy", s6.redundancy ? "on" : "off"],
      ["lock", s6.madi_lock
        ? `locked${s6.madi_sync ? " and synced" : ", NOT synced - check the clock source"}`
        : "no lock"],
    ];
  }
  // Every other model describes itself; see madi_report.go.
  const block = madi?.madi_first
    ? [["MADI block", `ch ${madi.madi_first}-${madi.madi_last} (panel ID ${madi.panel_id})`]]
    : [];
  return madi?.report ? [...block, ...(madi.report.facts || []).map((f) => [f.name, f.value, f.state])] : [];
}

/* The channel table and routing of a report, for the Hardware page and the device
 * page alike. */
function madiReportHTML(report) {
  let html = "";
  if (report?.table) {
    const cells = (row, tag) => row.map((c) => `<${tag}>${esc(c)}</${tag}>`).join("");
    html += `<div class="report-scroll"><table class="report-table"><thead><tr>${cells(report.table.columns, "th")}</tr></thead>` +
      `<tbody>${report.table.rows.map((r) => `<tr>${cells(r, "td")}</tr>`).join("")}</tbody></table></div>`;
  }
  if (report?.routing?.length) {
    html += `<h5 class="report-head">Routing</h5><div class="report-routes">${report.routing.map(
      (r) => `<div><span>${esc(r.name)}</span><b>${esc(r.value)}</b></div>`).join("")}</div>`;
  }
  return html;
}

/* The server itself. Its readings are chips, like every device's under it; a
 * stale or cached page is one running code older than the server's. */
function rigHostCard() {
  const st = state.serverStats;
  const card = document.createElement("article");
  card.className = "rig-node rig-node--host";
  const hub = st?.hub || {};
  const src = st?.source || {};
  const sent = hub.frames_sent || 0;
  const drop = hub.frames_dropped || 0;
  const dropPct = sent ? (100 * drop) / sent : 0;
  const old = (st?.stale_pages || 0) + (st?.cached_pages || 0);
  const facts = !st ? [] : [
    ["uptime", st.uptime_seconds === undefined ? "--" : rigDuration(st.uptime_seconds)],
    ["build", st.asset_version || "--"],
    ["clients", `${hub.clients ?? 0}, ${hub.browser_clients ?? hub.browser ?? 0} in browsers`],
    ["outdated pages", String(old), old ? "bad" : ""],
    ["meters", String(src.meter_keys ?? 0)],
    ["level messages", String(src.level_messages ?? "--")],
    ["frames sent", String(sent)],
    ["frames dropped", `${drop} (${dropPct.toFixed(1)}%)`, dropPct >= 20 ? "bad" : ""],
  ];
  card.innerHTML = `<header><h3>RMEdiy server</h3><span class="hint">${esc(location.host)}</span>`
    + `<div class="rig-pills">${facts.map(([k, v, tone]) =>
      `<span class="rig-pill"${tone ? ` data-tone="${tone}"` : ""}><b>${esc(k)}</b>${esc(v)}</span>`).join("")}</div></header>`;
  return card;
}

function rigDuration(secs) {
  const s = Math.max(0, Math.round(secs));
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

const KIND_NAMES = { adi2: "ADI-2", totalmix: "TotalMix", madi: "MADI" };

/* One digital input of the ADI-2, as the unit reports it. */
function adiInputKind(input) {
  return input.adat ? "ADAT" : input.dsd ? "DSD" : input.non_audio ? "bitstream" : "PCM";
}

function adiInputText(input) {
  if (!input?.lock) return "no lock";
  const bits = [{ src: "locked, SRC on", synced: "locked and synced", unsteady: "locked, sync drops out" }[input.sync_state] || "locked, NOT synced"];
  if (input.rate) bits.push(input.rate);
  bits.push(adiInputKind(input));
  if (input.bits_24) bits.push("24 bit");
  if (input.emphasis) bits.push("emphasis");
  return bits.join(", ");
}

function adiIOFacts(status, dac) {
  const io = status?.seen ? status.io : null;
  if (!io) return [];
  return [
    ["clock", [io.clock, io.rate].filter(Boolean).join(" · ")],
    ...(dac ? [] : [["AES in", adiInputText(io.aes)]]),
    [`SPDIF in, ${String(io.spdif_source).toLowerCase()}`, adiInputText(io.spdif)],
    ...(io.adat && !io.spdif?.adat ? [["optical in", "ADAT detected"]] : []),
    [dac ? "phones socket" : "phones 1/2 socket", io.phones_1_plug ? "plugged in" : "empty"],
    // The DAC has one headphone amp to report and no AES input.
    ...(dac ? [] : [["phones 3/4 socket", io.phones_2_plug ? "plugged in" : "empty"]]),
    ...(io.faults || []).map((f) => ["fault", f]),
  ];
}

function rigFacts(device, madi) {
  if (device.kind === "madi") return madiFacts(madi);

  if (device.kind === "adi2") {
    const a = state.status?.adi;
    if (!a || !a.name) return [];
    return [
      ["model", a.name],
      ["MIDI ports", `in ${a.midi_port_in} / out ${a.midi_port_out}`],
      ["parameter sets", a.status_loaded ? String(a.parameter_sets) : "not loaded"],
      ["last reply", rigAgo(a.last_update)],
      ["last change", rigAgo(a.last_change)],
      ...adiIOFacts(a.device_status, a.id === 0x71),
    ];
  }

  if (device.kind === "totalmix") {
    const t = state.status?.totalmix;
    if (!t) return [];
    const chans = (state.channels || []).length;
    const metered = Object.keys(state.meters || {}).length;
    const rows = [
      ["device", t.reported?.device || t.device || t.name || "--"],
      ["OSC", `${t.host}:${t.port} <- :${t.listen_port}`],
      // A mode mismatch is the single most common reason nothing works, so
      // it is said outright rather than left to be compared by eye.
      ["mode", t.mode_mismatch
        ? `${t.observed_mode} on the wire, ${t.mode} configured`
        : t.observed_mode || t.mode],
      ["channels", `${chans} known · ${metered} metered`],

      ["controls mirrored", t.controls_dropped
        ? `${t.controls} (${t.controls_dropped} refused)`
        : String(t.controls ?? "--")],
      ["last feedback", rigAgo(t.last_feedback)],
    ];
    if (t.reported?.dsp !== undefined) rows.push(["DSP load", `${t.reported.dsp}%`]);
    if (t.parse_errors) rows.push(["parse errors", String(t.parse_errors)]);
    return rows;
  }

  return [];
}

/* Front-panel LEDs, as fractions of the front photograph, measured off it.
 * The point is that a lit LED should simply look lit - the photograph already
 * shows the unlit ones, so the overlay adds a small glow exactly where the
 * lamp is and nothing else. No rings, no labels, no markers over the ones
 * that are off.
 *
 * Only lamps that can be driven from state the unit actually reports are
 * here. The ADI-8 QS's REMOTE row (AES / MIDI / OPTN) is deliberately absent:
 * nothing in the status dump says which is selected, and a lamp lit on a
 * guess is worse than a lamp left alone. Same for the individual AES and
 * ADAT ports in DIGITAL INPUT - the dump names the family, not the port.
 */
/* The ADI-6432's input state matrix.
 *
 * Four rows of lamps across the middle of the panel, and the one part of
 * this unit that says at a glance what is arriving on it. Its geometry was
 * measured off the photograph: 32 columns from x 0.337 stepping 0.010484,
 * and four rows - AES sync, AES audio, MADI sync, MADI audio.
 *
 * The MADI sync row is a single lamp rather than 32, which is not a
 * simplification but what the panel does: the unit reports one sync state
 * for the whole MADI stream, and the photograph shows one lamp at the far
 * left of that row with the rest dark. Drawing 32 there would invent 31
 * readings.
 *
 * The AES rows are 32 wide because the dump carries 32 entries each, and
 * the MADI audio row likewise - those are channel pairs, which is why 32
 * lamps cover 64 channels and the scale printed under them runs 1, 5, 9 to
 * 61 rather than 1 to 32.
 */
const ADI6432_MATRIX = {
  /* Re-measured against a render with the overlay on, which is the only
   * way to see a few pixels of drift: every row sat about 0.004 low and the
   * discs were wider than the lamps they cover, so the matrix read as a
   * second grid laid near the first rather than as the first lit up. */
  x0: 0.337, dx: 0.010494, r: 0.0027,
  rows: [
    { y: 0.2335, field: "aes_sync", label: "AES sync" },
    { y: 0.2748, field: "aes_audio", label: "AES audio" },
    { y: 0.3264, field: "madi_sync", single: true, label: "MADI sync" },
    { y: 0.3760, field: "madi_audio", label: "MADI audio" },
  ],
};

function adi6432MatrixLeds(st) {
  const out = [];
  const { x0, dx, r } = ADI6432_MATRIX;
  for (const row of ADI6432_MATRIX.rows) {
    const value = st[row.field];
    if (row.single) {
      out.push({ x: x0, y: row.y, r, tone: "green", lit: !!value,
        dark: true, why: row.label });
      continue;
    }
    if (!Array.isArray(value)) continue;
    for (let i = 0; i < Math.min(32, value.length); i++) {
      // The pair, not the channel: lamp i covers channels 2i+1 and 2i+2.
      out.push({
        x: x0 + i * dx, y: row.y, r, tone: "green", lit: !!value[i], dark: true,
        why: `${row.label} ${i * 2 + 1}/${i * 2 + 2}${value[i] ? "" : ": none"}`,
      });
    }
  }
  return out;
}

/* The ADI-8 QS's DIGITAL INPUT STATE block: four AES lamps, two ADAT and
 * one OPTN. The four AES lamps were missing while the dump has carried all
 * four since Lock/Sync 3 was decoded, so the panel showed nothing where the
 * most useful reading on the unit is.
 *
 * Lock and sync are two readings on one lamp here, because the panel has
 * one lamp per port: lit for lock, and the title says whether it is also
 * synced. A port that is locked but not synced is the state worth catching
 * - the signal is there and the clock is wrong - so it is drawn amber
 * rather than green instead of being hidden in the tooltip.
 */
function adi8qsDigitalInLeds(s) {
  const out = [];
  const x = [0.6082, 0.6186, 0.6289, 0.6396];
  for (let i = 0; i < 4; i++) {
    const lock = !!(s.aes_lock || [])[i];
    const sync = !!(s.aes_sync || [])[i];
    out.push({
      x: x[i], y: 0.4665, tone: lock && !sync ? "amber" : "green", lit: lock,
      why: `AES ${i + 1}: ` + (lock ? (sync ? "locked and synced" : "locked, NOT synced") : "no lock"),
    });
  }
  out.push({ x: x[0], y: 0.5775, tone: "green", lit: !!s.adat1_lock,
    why: `ADAT 1: ${s.adat1_lock ? "locked" : "no lock"}` });
  out.push({ x: x[1], y: 0.5775, tone: "green", lit: !!s.adat2_lock,
    why: `ADAT 2: ${s.adat2_lock ? "locked" : "no lock"}` });
  out.push({ x: x[0], y: 0.6938, tone: "green", lit: !!s.option_lock,
    why: `Option card: ${s.option_lock ? (s.option_sync ? "locked and synced" : "locked, NOT synced") : "no lock"}` });
  return out;
}

/* The unit's own level meter, driven by the levels it reports.
 *
 * Eight columns of seven lamps, and the scale printed beside them - 0, -1,
 * -3, -6, -12, -30, -60 - is exactly the eight-step ladder the level byte
 * encodes, which is not a coincidence: the SysEx field and the front panel
 * are the same meter. So this is the one display on any of these units that
 * can be reproduced exactly rather than approximated, and a ladder lights
 * from the bottom to the step the channel reached.
 *
 * It is drawn from the AD levels. The real panel shows input or output
 * depending on which the user has selected on it, and nothing in the dump
 * says which - so rather than guess, this is always the inputs and the
 * tooltip says so.
 */
/* Both of the unit's meters: INPUT STATE on the left, OUTPUT STATE on the
 * right. Eight columns of seven lamps each, and the scale printed beside
 * them - OVR, -1, -3, -6, -12, -30, -60 - is exactly the eight-step ladder
 * the level byte encodes. That is not a coincidence: the SysEx field and
 * the front panel are the same meter, so this is the one display on any of
 * these units that is reproduced rather than approximated.
 *
 * The first version drew one block from the AD levels. The block it had
 * measured was the output meter, so the inputs were being drawn where the
 * outputs belong and the input meter was left showing the photograph.
 */
const ADI8QS_METERS = [
  {
    side: "ad", x0: 0.2397, dx: 0.010484,
    rows: [
      { y: 0.3867, step: 7, tone: "red", label: "over" },
      { y: 0.4492, step: 6, tone: "amber", label: "-1" },
      { y: 0.5032, step: 5, tone: "green", label: "-3" },
      { y: 0.5589, step: 4, tone: "green", label: "-6" },
      { y: 0.6146, step: 3, tone: "green", label: "-12" },
      { y: 0.6737, step: 2, tone: "green", label: "-30" },
      { y: 0.7311, step: 1, tone: "green", label: "-60" },
    ],
  },
  {
    side: "da", x0: 0.6774, dx: 0.010531,
    rows: [
      { y: 0.3952, step: 7, tone: "red", label: "over" },
      { y: 0.4526, step: 6, tone: "amber", label: "-1" },
      { y: 0.5066, step: 5, tone: "green", label: "-3" },
      { y: 0.5623, step: 4, tone: "green", label: "-6" },
      { y: 0.6180, step: 3, tone: "green", label: "-12" },
      { y: 0.6737, step: 2, tone: "green", label: "-30" },
      { y: 0.7311, step: 1, tone: "green", label: "-60" },
    ],
  },
];

/* dB back to the step it came from. The server reports the lower edge of
 * each band, so this is exact rather than a nearest match - but it is
 * written as a threshold walk anyway, because a lookup keyed on an exact
 * float would break the first time anything rounded. */
/* Back to the step the converter sent, from the band edge madi_levels
 * publishes as the dB. One definition: the face and the front-panel lamps
 * both read it, and a second copy written beside the face would have
 * shadowed this one - last declaration wins, with nothing thrown. */
function adi8qsStep(db) {
  if (db === undefined || db === null) return 0;
  if (db >= 0) return 7;
  if (db >= -1) return 6;
  if (db >= -3) return 5;
  if (db >= -6) return 4;
  if (db >= -12) return 3;
  if (db >= -30) return 2;
  if (db >= -60) return 1;
  return 0;
}

function adi8qsMeterLeds(madi) {
  // Keyed on the unit that is actually there, not on the ids this rig
  // happens to use: a second ADI-8 QS answers on a different device id and
  // would otherwise draw the first one's levels.
  const model = madi?.model_id ?? 0x41;
  const device = madi?.device_id ?? 0;
  const out = [];
  for (const block of ADI8QS_METERS) {
    for (let ch = 0; ch < 8; ch++) {
      const values = meterValues(`madi/${model}/${device}/${block.side}/${ch}`);
      const step = values.length ? adi8qsStep(Math.max(...values)) : 0;
      for (const row of block.rows) {
        out.push({
          x: block.x0 + ch * block.dx, y: row.y, r: 0.0030, tone: row.tone,
          dark: true,
          lit: step >= row.step,
          why: `${block.side === "ad" ? "In" : "Out"} ${ch + 1} ${row.label}`,
        });
      }
    }
  }
  return out;
}

/* The Fireface UFX+'s front panel.
 *
 * Three of its lamp groups can be read and two cannot, and saying which is
 * which is the point of mapping it at all.
 *
 * The four MIC/LINE strips are readable. TotalMix mirrors /input/N/48v and
 * /input/N/instrument for exactly four channels - the unit's four combo
 * inputs - and the level stream gives each one a signal. They are
 * zero-based and offset: the panel's channel 9 is /input/8, whose name
 * comes back as "Mic 9", which is how the offset was confirmed rather than
 * assumed.
 *
 * The STATE block cannot be read at all. There is no clock or sync address
 * anywhere in a 21,069-entry mirror off a live UFX+ - /status carries
 * connection, device and dsp and nothing else - so WC, AES, ADAT and MADI
 * lock, and the five MIDI lamps beside them, are unknown. The press
 * photograph has all ten lit, which would have the page assert that every
 * input on the unit is locked. They are drawn knocked back and labelled
 * instead, the same rule the 6432's ERROR columns follow: an unknown shown
 * as unknown beats a photograph's guess shown as a reading.
 *
 * TRS is the same case per channel. The lamp means a jack rather than an
 * XLR is in the combo socket, which is a property of the connector and is
 * not in the mirror; the Inst switch next to it is a different setting and
 * using it here would be wrong in a way nobody would notice. */

/* The interfaces TotalMix drives. `ports` is how the driver names the unit's
 * MIDI ports, `host` the sockets that can carry the host. */
const RIG_INTERFACES = {
  ufx: { ports: /ufx\+\s*midi/i, host: ["usb"] },
  ufx2: { ports: /ufx ?(ii|2)\b.*midi/i, host: ["usb"] },
  ff802: { ports: /802.*midi/i, host: ["usb", "fw400", "fw800"] },
  ucx: { ports: /ucx\b(?! ?(ii|2)).*midi/i, host: ["usb", "fw400"] },
  madifacext: { ports: /madiface xt.*midi/i, host: ["usb", "pcie"] },
};

/* Two proofs of a host link. The driver lists the unit's MIDI ports only while
 * it is connected, and TotalMix answers only while it runs. */
function rigHostUp(slug) {
  return midiPortsPresent(RIG_INTERFACES[slug].ports) || !!state.status?.totalmix?.online;
}

/* One lamp on an interface: {lit, why}. A lamp TotalMix has no address for is
 * dark and says so, because the picture shows most of them lit. */
function interfaceLamp(slug, id, label) {
  const channel = /^(sig|clip|48v)-(\d+)$/.exec(id);
  if (channel) {
    const [, kind, number] = channel;
    const src = Number(number) - 1;
    if (kind === "48v") {
      const on = ctlValue(`/input/${src}/48v`);
      const inst = slug === "ff802" ? ctlValue(`/input/${src}/instrument`) : null;
      if (on === null || on === undefined) return { lit: false, why: `${label}: not reported` };
      if (on !== 1 && inst === 1) return { lit: true, why: `channel ${number}: instrument` };
      return { lit: on === 1, why: `${label} ${on === 1 ? "on" : "off"}` };
    }
    const lv = meterValues(`in/${src}`);
    const db = lv.length ? Math.max(...lv) : MIN_DB;
    const lit = kind === "clip" ? db >= 0 : db > -60;
    return { lit, why: `${label}: ${lit ? `${db.toFixed(1)} dB` : "off"}` };
  }
  if (id.startsWith("host-")) {
    const up = rigHostUp(slug);
    if (id === "host-err") return { lit: !up, why: up ? "host connected" : "no host connection" };
    if (up && RIG_INTERFACES[slug].host.length > 1) {
      return { lit: false, why: `${label}: a host is connected, by which link is not reported` };
    }
    return { lit: up, why: up ? "host connected" : "no host connection" };
  }
  if (slug === "ufx" && id === "lock-madi") {
    // MIDI embedded in MADI only arrives over a locked input.
    const port = (state.madi?.devices || []).map((d) => d.port_name || "").find((n) => /port\s*[34]/i.test(n));
    if (port) return { lit: true, why: `MADI: locked, a converter answers over it on ${rigPortName(port)}` };
  }
  return { lit: false, why: `${label}: not reported` };
}

/* A converter's lamps, as its own dump gives them. The signal lamps are not in
 * the dump and come from its levels. */
function converterLamp(scan, id, label) {
  const sig = /^sig-(\d+)$/.exec(id);
  if (sig) {
    const lv = meterValues(`madi/${scan?.model_id}/${scan?.device_id}/ad/${Number(sig[1]) - 1}`);
    const db = lv.length ? Math.max(...lv) : null;
    return { lit: db !== null && db > -60, why: `${label}: ${db === null ? "not reported" : formatDB(db)}` };
  }
  const got = scan?.report?.panel?.[id];
  if (!got) return { lit: false, why: `${label}: not reported` };
  return { lit: got !== "off", flash: got === "flash", why: `${label}: ${got === "flash" ? "flashing" : got}` };
}

const RIG_LEDS = {
  /* The status lamps along the bottom of the ADI-6432, plus its matrix.
   * Only lamps the dump can drive are here - there is no ERROR field in it,
   * so the ERROR lamps in each group are absent rather than drawn dark,
   * which would be a claim that there is no error. */
  adi6432: (st) => {
    if (!st) return [];
    const on = [];
    // Every lamp, lit or not. These are RME press photographs and a press
    // photograph has the whole panel lit at once, so drawing only what is
    // on leaves every lamp RMEdiy reports as OFF still glowing underneath -
    // the panel then claims a clock source this unit is not using, and the
    // one lamp genuinely on has nothing to set it apart.
    const led = (x, y, lit, tone, why) =>
      on.push({ x, y, tone, lit: !!lit, why: lit ? why : `${why}: off` });
    on.push(...adi6432MatrixLeds(st));
    // MADI INPUT: which socket, and what the stream looks like
    led(0.1221, 0.6820, st.madi_input === "BNC", "green", "MADI input: BNC");
    led(0.1221, 0.7376, st.madi_input === "Optical", "green", "MADI input: optical");
    led(0.1694, 0.7376, st.madi_in_64ch, "green", "MADI in: 64 channel");
    led(0.1694, 0.7938, st.madi_in_96k_frame, "amber", "MADI in: 96k frame");
    /* The STATE columns. These were left undrawn, so each showed whatever
     * the press photograph had lit - which included a bright red ERROR on
     * WORD INPUT, on a unit reporting no error at all. A false alarm is the
     * worst thing a status panel can show, so every lamp in these columns
     * is drawn even where the dump has no field for it: an ERROR we cannot
     * read is knocked back and says so, which suppresses the photograph's
     * claim without making one of our own. */
    /* An ERROR lamp is about the input the unit is *using*. A desk with
     * nothing in its word clock socket is not in error, it simply is not
     * clocked from word clock - and `!word_lock` alone said it was, which
     * put a bright red ERROR on a healthy unit. That is the same false
     * alarm this block was written to remove, arriving by the other door.
     * So a missing lock is only an error on the input the clock section
     * has selected. */
    const ref = String(st.clock_source || "");
    led(0.1694, 0.6820, ref === "MADI" && st.madi_lock === false, "red",
      "MADI in: no lock on the selected clock source");
    led(0.2270, 0.6820, false, "red", "AES in error: not reported");
    led(0.2270, 0.7376, st.aes_in_192k, "amber", "AES in: quad speed");
    led(0.2270, 0.7938, st.aes_in_96k, "amber", "AES in: double speed");
    led(0.2998, 0.6820, ref.startsWith("Word") && !st.word_lock, "red",
      "word clock: selected as the clock source, no lock");
    led(0.2998, 0.7376, st.word_192k, "amber", "word clock: quad speed");
    led(0.2998, 0.7938, st.word_96k, "amber", "word clock: double speed");
    // CLOCK SECTION
    /* The clock section is three choices, not five lamps.
     *
     * AES or MADI says which digital input is the reference; INPUT, WCK or
     * INT says where the clock comes from; 48 or 44.1 is the internal rate
     * when it is internal. The first version compared clock_source against
     * "Input", "Word" and "Internal" - none of which it ever reports, since
     * the values are "Word clock" and "Internal 48 kHz" - so three of the
     * five were dark whatever the unit said, and 48 and 44.1 were not drawn
     * at all, which left the photograph's own lamps showing: both rates lit
     * at once, which the hardware cannot do. */
    const clk = String(st.clock_source || "");
    const internal = clk.startsWith("Internal");
    const fromInput = clk === "AES" || clk === "MADI";
    led(0.3611, 0.6820, clk === "AES", "green", "clock reference: AES");
    led(0.3611, 0.7376, clk === "MADI", "green", "clock reference: MADI");
    led(0.3980, 0.6820, fromInput, "green", "clock: from a digital input");
    led(0.3980, 0.7376, clk.startsWith("Word"), "green", "clock: word clock");
    led(0.3980, 0.7938, internal, "green", "clock: internal");
    led(0.4530, 0.6820, internal && clk.includes("48"), "green",
      "internal rate: 48 kHz");
    led(0.4530, 0.7376, internal && clk.includes("44.1"), "green",
      "internal rate: 44.1 kHz");
    led(0.4912, 0.6820, st.clock_range === "Quad Speed", "amber", "quad speed");
    led(0.4912, 0.7376, st.clock_range === "Double Speed", "amber", "double speed");
    // MADI OUTPUT
    led(0.5493, 0.6820, st.madi_frame === "96k", "green", "MADI out: 96k frame");
    led(0.5493, 0.7376, st.madi_frame === "48k", "green", "MADI out: 48k frame");
    led(0.5939, 0.6820, st.madi_format === "64ch", "green", "MADI out: 64 channel");
    led(0.5939, 0.7376, st.madi_format === "56ch", "green", "MADI out: 56 channel");
    // REMOTE, MIDI INPUT, COM, LOCK KEYS
    led(0.6530, 0.6820, st.midi_remote === "DIN", "green", "remote: DIN");
    led(0.6530, 0.7376, st.midi_remote === "MADI", "green", "remote: MADI");
    led(0.7143, 0.6820, st.midi_in_din, "green", "MIDI in: DIN");
    led(0.7143, 0.7376, st.midi_in_madi, "green", "MIDI in: MADI");
    led(0.7773, 0.6820, st.com_rx, "amber", "COM: RX");
    led(0.7773, 0.7376, st.com_tx, "amber", "COM: TX");
    led(0.8386, 0.7093, st.lock_keys, "red", "keys locked");
    return on;
  },

  adi8qs: (s, madi) => {
    if (!s) return [];
    const on = [];
    on.push(...adi8qsDigitalInLeds(s));
    on.push(...adi8qsMeterLeds(madi));
    // Every lamp, lit or not. These are RME press photographs and a press
    // photograph has the whole panel lit at once, so drawing only what is
    // on leaves every lamp RMEdiy reports as OFF still glowing underneath -
    // the panel then claims a clock source this unit is not using, and the
    // one lamp genuinely on has nothing to set it apart.
    const led = (x, y, lit, tone, why) =>
      on.push({ x, y, tone, lit: !!lit, why: lit ? why : `${why}: off` });

    // CLOCK - exactly one of six, from clock_source.
    const clk = s.clock_source;
    led(0.4746, 0.4651, clk === "Option card", "green", "clock: Option card");
    led(0.4746, 0.5795, clk === "AES", "green", "clock: AES");
    led(0.4746, 0.6938, clk === "ADAT", "green", "clock: ADAT");
    led(0.5061, 0.4651, clk === "Word clock", "green", "clock: word clock");
    led(0.5061, 0.5775, clk === "Internal 48 kHz", "green", "clock: internal 48 kHz");
    led(0.5061, 0.6938, clk === "Internal 44.1 kHz", "green", "clock: internal 44.1 kHz");

    // STATE - lit only above single speed, which is what the panel does.
    led(0.5593, 0.4651, s.clock_range === "Quad Speed", "amber", "quad speed");
    led(0.5593, 0.5814, s.clock_range === "Double Speed", "amber", "double speed");

    // INPUT reference, and DIG when the analog inputs are off.
    const ain = s.analog_input;
    led(0.1229, 0.3915, ain === "+24 dBu", "green", "input +24 dBu");
    led(0.1229, 0.5039, ain === "+19 dBu", "green", "input +19 dBu");
    led(0.1229, 0.6202, ain === "+13 dBu", "green", "input +13 dBu");
    led(0.1229, 0.7364, ain === "+4 dBu", "green", "input +4 dBu");
    led(0.1489, 0.3915, ain === "Digital input", "green", "input: digital");

    /* LIMITER. The analogue lamp is blue on this panel, not amber - it is
     * the one lamp on either unit that is not in the green/amber/red
     * family, and drawing it amber left a blue ring showing round it. */
    const lim = s.limiter || "";
    led(0.1896, 0.4651, lim.includes("Analog"), "blue", `limiter: ${lim}`);
    led(0.1896, 0.5814, lim.includes("Digital") || lim === "Analog + digital",
      "amber", `limiter: ${lim}`);

    /* METER and REMOTE.
     *
     * Peak hold is in the dump - Off, Auto reset, Manual or Reset - so the
     * PH block is read rather than left to the photograph, and GR AUTO is
     * Setup 4's display mode. The three REMOTE lamps are not: nothing in the parameter
     * dump says which remote source the unit is listening to, which is
     * awkward because that setting is the whole reason this unit answers
     * at all (it has to be OPTN alone). They are still drawn, knocked back
     * and labelled "not reported", because the press photograph has
     * some of them lit and leaving them uncovered would have the page
     * assert a setting nobody read. An unknown shown as unknown is the
     * only honest option. */
    const ph = s.peak_hold || "";
    led(0.3854, 0.4651, ph && ph !== "Off", "green", `peak hold: ${ph || "not reported"}`);
    led(0.3854, 0.5775, ph === "Auto reset", "green", "peak hold: auto reset");
    led(0.3502, 0.4651, s.gr_auto === true, "green", `gain-reduction meter, auto: ${s.gr_auto ? "on" : "off"}`);
    led(0.4268, 0.4651, false, "green", "remote: MIDI: not reported");
    led(0.4271, 0.5775, false, "green", "remote: Option card: not reported");

    // OUTPUT reference
    const aout = s.analog_output;
    led(0.8311, 0.3915, aout === "+24 dBu", "green", "output +24 dBu");
    led(0.8311, 0.5078, aout === "+19 dBu", "green", "output +19 dBu");
    led(0.8311, 0.6202, aout === "+13 dBu", "green", "output +13 dBu");
    led(0.8311, 0.7364, aout === "+4 dBu", "green", "output +4 dBu");
    return on;
  },
};

/* What an unlit lamp looks like is a property of the photograph.
 *
 * One flat off-colour cannot serve both units. The ADI-8 QS was shot under
 * enough light that its dark lamps read as a visible forest green
 * (#21602b) and its unlit amber and blue ones as plain grey; the ADI-6432
 * was shot darker, so an unlit green there is nearly black (#002806) and
 * an unlit amber is olive. Drawing the QS's lamps in the 6432's near-black
 * put a row of holes next to the photograph's own off lamps, which is what
 * "the unlit ones look off" meant: the reference is the lamps already in
 * that same picture, and nothing else.
 *
 * The diameter is measured the same way, by tools/portfind, because a disc
 * narrower than the lamp underneath leaves a bright ring of the
 * photograph's own glow around an off lamp - which reads as half-lit.
 * `off` is drawn 1.2x oversize with a feathered rim for the same reason:
 * it has to cover the glow, and a hard edge at that size would be a
 * visible disc of its own. */
const RIG_LED_STYLE = {
  adi6432: {
    size: 0.0071,
    off: { green: "#002806", amber: "#8d881b", red: "#55201e", blue: "#1b3a52" },
    offDark: "#070714",
  },
  adi8qs: {
    size: 0.0064,
    /* Sampled off this photograph's own unlit lamps and then taken down
       to about 60% of that. The sampled #21602b is right beside the
       picture's lamps at 4x and wrong at the size the page actually draws
       them: a flat disc of mid-green with no specular highlight reads as
       a lamp dimly on, and four unlocked AES ports looked locked. The
       photograph's lamp has shading to tell you it is dark; a disc has
       only its value. */
    off: { green: "#153c1b", amber: "#3b3c3a", red: "#3b3331", blue: "#2f3a40" },
    offDark: "#080605",
  },
};

// The state a model's lamps are driven from. Kept separate from the table
// above so a model whose photograph has no mapping yet simply draws nothing.
function rigLedsFor(slug, madi) {
  const table = RIG_PANELS[slug]?.lamps;
  if (table) {
    return table.at.map(([id, x, y, tone, label, off]) => ({
      id, x, y, tone, off,
      ...(RIG_INTERFACES[slug] ? interfaceLamp(slug, id, label) : converterLamp(madi, id, label)),
    }));
  }
  const fn = RIG_LEDS[slug];
  if (!fn) return [];
  const lamps = slug === "adi8qs" ? fn(madi?.state_8qs, madi) : fn(madi?.state);
  // These two list every lamp in a fixed order, so its place is its id. A lamp
  // without one is drawn once and never refreshed.
  return lamps.map((l, i) => ({ id: `lamp-${i}`, ...l }));
}

/* The display on the front of the unit, drawn live.
 *
 * Both photographs were taken with the screen on, so the Hardware page showed a
 * UFX+ whose meters were frozen on whatever RME's studio was playing when
 * the shot was taken, and an ADI-2 reading "Main Output 1/2  -4.2  AES
 * 44.1" for a unit set to something else. A still photograph of a display
 * is the one part of a product shot that is actively wrong, and it is
 * wrong in the most convincing way there is: a screen full of plausible
 * numbers is exactly what a working screen looks like.
 *
 * RMEdiy has the real numbers for both - TotalMix's level stream for the
 * UFX+, the SysEx parameter model for the ADI-2 - so the screen area is
 * covered with a canvas and painted from them. The rectangles are measured
 * off each photograph at the zoom it needed, as fractions of the image, so
 * they hold at any render size.
 *
 * A field with no reading behind it is left blank rather than filled with
 * something plausible, which is the entire reason this exists.
 */
const SCREEN_MONO = 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace';

const RIG_SCREENS = {
  mixer: drawUFXScreen,
  adi2: drawADI2Screen,
  leds: drawLEDWindow,
  digits: drawDigits,
  octamic: drawOctaMicScreen,
  blank: drawBlankScreen,
};

const SCREEN_TITLES = {
  leds: "levels, from the unit",
  digits: "gain, from the unit",
  blank: "display: not reported",
};

/* A block of meter LEDs: one column a channel, one row a threshold. A row
 * named "lim" is the limiter's lamp. */
function drawLEDWindow(ctx, w, h, now, spec, scan) {
  ctx.fillStyle = "#05060a";
  ctx.fillRect(0, 0, w, h);
  const size = Math.max(1, Math.min(3, h * spec.dy * 0.55));
  const wide = spec.count === 1 ? size * 1.6 : size;
  for (let c = 0; c < spec.count; c += 1) {
    const base = `madi/${scan?.model_id}/${scan?.device_id}`;
    const lv = meterValues(`${base}/${spec.side}/${spec.from + c}`);
    const db = lv.length ? Math.max(...lv) : MIN_DB;
    const reduction = Number(state.meters?.[`${base}/gr/${spec.from + c}`]) || 0;
    spec.rows.forEach((row, r) => {
      const lit = row === "lim" ? reduction > 0 : db >= row;
      const [on, off] = row === "lim" ? ["#4d6bff", "#141a33"] : row === 0 ? ["#ff4a42", "#2b1010"]
        : row === -1 ? ["#ffd24d", "#2b2410"] : ["#35e06c", "#0d2414"];
      ctx.fillStyle = lit ? on : off;
      ctx.fillRect(w * (spec.x0 + c * spec.dx) - wide / 2, h * (spec.y0 + r * spec.dy) - size / 2, wide, size);
    });
  }
}

/* A seven-segment gain display. Segments a to g, as the bits of each digit. */
const SEVEN = { 0: 63, 1: 6, 2: 91, 3: 79, 4: 102, 5: 109, 6: 125, 7: 7, 8: 127, 9: 111, "-": 64 };

function drawDigits(ctx, w, h, now, spec, scan) {
  drawBlankScreen(ctx, w, h);
  const text = scan?.report?.displays?.[spec.n] || "";
  const digits = [...text.replace(".", "")];
  const point = text.indexOf(".") - 1;
  const dh = h * 0.68;
  const dw = Math.min(dh * 0.5, (w * 0.86) / Math.max(1, digits.length) * 0.7);
  const step = dw * 1.45;
  const left = (w - step * digits.length + step - dw) / 2;
  ctx.strokeStyle = "#2dff62";
  ctx.fillStyle = "#2dff62";
  ctx.lineWidth = Math.max(1, dw * 0.17);
  digits.forEach((ch, i) => {
    const on = SEVEN[ch] || 0;
    const x = left + i * step;
    const y = (h - dh) / 2;
    const m = dh / 2;
    const seg = [[0, 0, dw, 0], [dw, 0, dw, m], [dw, m, dw, dh], [0, dh, dw, dh], [0, m, 0, dh], [0, 0, 0, m], [0, m, dw, m]];
    ctx.beginPath();
    seg.forEach(([x1, y1, x2, y2], bit) => {
      if (on >> bit & 1) { ctx.moveTo(x + x1, y + y1); ctx.lineTo(x + x2, y + y2); }
    });
    ctx.stroke();
    if (i === point) ctx.fillRect(x + dw * 1.12, y + dh - ctx.lineWidth / 2, ctx.lineWidth, ctx.lineWidth);
  });
}

function drawBlankScreen(ctx, w, h) {
  ctx.fillStyle = "#0b0d0c";
  ctx.fillRect(0, 0, w, h);
}

// The OctaMic XTC's display: each mic's gain, which its dump carries.
function drawOctaMicScreen(ctx, w, h, now, spec, scan) {
  drawBlankScreen(ctx, w, h);
  const rows = scan?.report?.table?.rows || [];
  ctx.textBaseline = "middle";
  ctx.font = `${Math.max(6, h * 0.12)}px ${SCREEN_MONO}`;
  rows.forEach((row, i) => {
    const x = i < 4 ? 0.04 : 0.53;
    const y = h * (0.16 + (i % 4) * 0.225);
    ctx.textAlign = "left";
    ctx.fillStyle = "#6f7782";
    ctx.fillText(row[0], w * x, y);
    ctx.textAlign = "right";
    ctx.fillStyle = "#e8eef6";
    ctx.fillText(row[1], w * (x + 0.43), y);
  });
}

// Canvases to repaint while the Hardware page is open. Rebuilt by renderRig,
// because the cards are rebuilt wholesale and a canvas from the previous
// render is detached and would be painted into nothing.
let rigScreens = [];
// Canvases on the Hardware page driven by the shared meter painter.
let rigMeters = [];

/* Re-read every socket marker's state on the frame, in place.
 *
 * The tones were decided in renderRig and then left alone, and renderRig
 * runs on the device poll and on a toolbar click - so a marker whose
 * reading is a live meter was a snapshot from up to several seconds ago
 * and only moved when something else happened to rebuild the page. On
 * the ADI-2, whose markers hang off the SysEx dump, that meant turning
 * Show connections on and seeing nothing change until a poll landed.
 *
 * Rebuilding the cards every frame is not the answer - the comment on
 * the delegated click listener says why - so this walks the markers that
 * are already there and writes the three attributes that can move. A
 * marker that drops to "unknown" is hidden rather than removed, so the
 * set of nodes stays put and nothing relayouts. */
function refreshRigTones() {
  if (!state.rigConns) return;
  for (const dot of $$("#rig-chain .rig-port")) {
    const slug = dot.dataset.slug;
    const port = (RIG_PORTS[slug] || []).find((x) => x.id === dot.dataset.port);
    if (!port) continue;
    const { state: tone, why } =
      rigPortState(slug, port, rigDeviceFor(slug), rigScanFor(slug));
    if (tone === "unknown") { dot.hidden = true; continue; }
    dot.hidden = false;
    if (dot.dataset.tone !== tone) dot.dataset.tone = tone;
    const label = `${port.label}${why ? ` - ${why}` : ""}`;
    if (dot.title !== label) dot.title = label;
    const has = rigSocketKnown(slug, port.id) ? "1" : "";
    if ((dot.dataset.has || "") !== has) {
      if (has) dot.dataset.has = "1";
      else dot.removeAttribute("data-has");
    }
  }
  refreshRigInfo();
}

/* The front lamps, from the reading that is in now. Some of them are meters,
 * so this runs with every meter frame and not with the sockets above. */
let rigLampsFrame = null;

function refreshRigLamps() {
  if (!state.rigConns || rigLampsFrame === state.meters) return;
  rigLampsFrame = state.meters;
  updatePanelLamps($$("#rig-chain .rig-led[data-lamp]"));
}

function updatePanelLamps(elements) {
  const lamps = new Map();
  for (const el of elements) {
    const { slug, lamp } = el.dataset;
    if (!lamps.has(slug)) {
      lamps.set(slug, new Map(rigLedsFor(slug, rigScanFor(slug)).map((l) => [l.id, l])));
    }
    const l = lamps.get(slug).get(lamp);
    if (!l) continue;
    const lit = l.lit ? "1" : "0";
    if (el.dataset.lit !== lit) el.dataset.lit = lit;
    if (!!el.dataset.flash !== !!l.flash) {
      if (l.flash) el.dataset.flash = "1"; else delete el.dataset.flash;
    }
    if (el.title !== l.why) el.title = l.why;
  }
}

function paintRigMeters(now) {
  // A canvas whose panel has been replaced is detached; drop it rather
  // than painting into nothing for the rest of the session.
  if (rigMeters.some((m) => !m.canvas.isConnected)) {
    rigMeters = rigMeters.filter((m) => m.canvas.isConnected);
  }
  for (const m of rigMeters) {
    /* A canvas may name its own face. The ADI-8 QS reports eight bands
     * rather than a level, so its meters are drawn as the converter's own
     * ladder whatever face the rest of the console is set to - a style is
     * a display choice, and this is what the hardware sends. */
    paintMeterCells(now, m.canvas, m.cells, m.style || state.meterStyle,
      { forceCols: 1, minWidth: 180, fallbackWidth: 300, fillHeight: m.fill || 0 });
  }
}

let rigTonesAt = 0;

/* A screen's size is measured once per layout, not per paint. Reading
 * clientWidth straight after hidpi() has written the canvas's style forces
 * a synchronous layout, and that ran every frame for each screen. The cache
 * is the one invalidateWidths() drops on resize, theme and view changes. */
function screenSize(canvas) {
  let size = screenSizes.get(canvas);
  if (!size) {
    size = { w: canvas.clientWidth, h: canvas.clientHeight };
    screenSizes.set(canvas, size);
  }
  return size;
}

function paintRigScreens(now = performance.now()) {
  for (const { canvas, spec, slug } of rigScreens) {
    if (!canvas.isConnected) continue;
    const { w, h } = screenSize(canvas);
    if (w < 4 || h < 4) continue;
    const ctx = hidpi(canvas, w, h);
    RIG_SCREENS[spec.draw](ctx, w, h, now, spec, rigScanFor(slug));
  }
}

// The UFX+'s screen is two meter blocks - inputs above outputs - over a
// status strip. Ours is the same, fed from the OSC level stream.
function drawUFXScreen(ctx, w, h, now = performance.now()) {
  ctx.fillStyle = "#07090b";
  ctx.fillRect(0, 0, w, h);

  const strip = Math.max(8, h * 0.12);
  const blockH = (h - strip) / 2;
  drawScreenMeters(ctx, 0, 0, w, blockH, screenLevels("in", now), "IN");
  drawScreenMeters(ctx, 0, blockH, w, blockH, screenLevels("out", now), "OUT");

  const t = state.status?.totalmix;
  ctx.fillStyle = "#c9ced6";
  ctx.fillRect(0, h - strip, w, strip);
  ctx.fillStyle = "#13161a";
  ctx.font = `${Math.max(6, strip * 0.62)}px ${SCREEN_MONO}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const bits = [];
  if (t?.reported?.dsp !== undefined) bits.push(`DSP ${t.reported.dsp}%`);
  if (t?.online !== undefined) bits.push(t.online ? "OSC" : "OFFLINE");
  ctx.fillText(bits.join("  "), 3, h - strip / 2);
}

// The first 32 of a bus, in index order, stopping at the first gap. The
// hardware screen shows a fixed set of blocks; this shows what is there.
/* The UFX+ screen's bars, read the way every other meter is: through the
 * jitter buffer and a ballistic. They read state.meters raw, so they moved
 * in TotalMix's uneven steps - a bar standing still for a missed update and
 * then jumping - while the meters beside them on the same page were
 * smoothed. That was the stutter on the Hardware page. */
function screenLevels(bus, now = performance.now()) {
  const out = [];
  for (let i = 0; i < 32; i++) {
    const key = `${bus}/${i}`;
    if (state.meters?.[key] === undefined) break;
    const values = meterValues(key, "digital");
    const raw = values.length ? Math.max(...values) : MIN_DB;
    out.push(ballistic(`screen:${key}`, raw, now));
  }
  return out;
}

function drawScreenMeters(ctx, x, y, w, h, levels, label) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const head = Math.max(5, h * 0.18);
  ctx.fillStyle = "#6f7782";
  ctx.font = `${Math.max(5, head * 0.78)}px ${SCREEN_MONO}`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText(label, x + 2, y + 1);
  if (levels.length) {
    const floor = signalFloor();
    const top = y + head;
    const barH = Math.max(2, h - head - 2);
    const gap = levels.length > 24 ? 0 : 1;
    const barW = Math.max(1, (w - 4) / levels.length - gap);
    levels.forEach((db, i) => {
      const frac = Math.max(0, Math.min(1, (db - floor) / (MAX_DB - floor)));
      const bh = frac * barH;
      ctx.fillStyle = db >= -0.5 ? "#ff5050" : db >= -6 ? "#ffd24d" : "#4ddc6a";
      ctx.fillRect(x + 2 + i * (barW + gap), top + barH - bh, barW, bh);
    });
  }
  ctx.restore();
}

/* The ADI-2 reports no levels over SysEx, so its screen carries what it
 * does report. Note that these come from the parameter model and not from
 * /api/status.adi, which holds the port numbers and the timestamps and no
 * audio settings at all - a mistake already made once on the dashboard
 * card, where every row read "-". */
function adiNamed(name, address) {
  const model = state.adiModel;
  if (!model) return null;
  const lists = address === undefined
    ? Object.values(model.params || {})
    : [model.params?.[String(address)] || []];
  for (const list of lists) {
    const meta = list.find((m) => m.name === name);
    if (!meta) continue;
    const v = displayValue(meta);
    if (v === undefined || v === null) continue;
    if (meta.options) {
      const label = meta.options[Math.round(v)];
      if (label === undefined) continue;
      return { value: label, unit: "" };
    }
    return { value: v, unit: meta.unit || "" };
  }
  return null;
}

/* The ADI-2's screen, laid out the way the unit lays it out.
 *
 * The reference is a photograph of the real display: two output blocks,
 * each with its name and big right-aligned volume, its reference level
 * under that and its bass and treble under that, over a status strip
 * reading "1/2 -32.0  3/4 -16.0  INT  44.1".
 *
 * What was here printed "ADI-2 PRO" in the strip - which the card's own
 * heading says two centimetres above - and then spent two of its three
 * body rows on CLK and RATE because the strip was not carrying them. One
 * line repeated the page and two did the strip's job.
 *
 * Which second block is shown is the unit's own answer: bit 6 of the
 * status message is "Phones 34 active", so the screen follows whichever
 * headphone output is in use rather than always naming one.
 */
function adi2PhonesName(address) {
  const dac = rigDeviceFor("adi2dac");
  if (address === 9) return dac ? "IEM" : "Phones 3/4";
  return dac ? "Phones" : "Phones 1/2";
}

function adi2Blocks() {
  const a = state.status?.adi;
  const phones = a?.device_status?.phones_34 ? 9 : 6;
  const out = [];
  for (const [name, address] of [["Main Out 1/2", 3],
    [adi2PhonesName(phones), phones]]) {
    const vol = adiNamed("Volume", address);
    if (vol === null || vol.value === undefined || vol.value === null) continue;
    const ref = adiNamed("Ref Level", address);
    /* Bass and Treble are the tone controls in the output's own EQ
     * section - address+1, which is that output's EQ L: 4 for Line Out,
     * 7 for Phones 1/2, 10 for Phones 3/4. The first version read
     * "Loudness Bass Gain" from the output section instead, which is a
     * different control on the same unit, and printed its value as the
     * tone setting: the screen said B 1.4 T 1.4 on a unit sitting at
     * 0.0. Both parameters exist, both are real, and only one of them
     * is what the hardware prints here.
     *
     * With Bass/Treble switched off the unit shows the band flat rather
     * than hiding it, so a disabled band reads 0.0. */
    const eq = address + 1;
    const on = adiNamed("Bass/Treble Enable", eq);
    const bass = adiNamed("Bass Gain", eq);
    const treble = adiNamed("Treble Gain", eq);
    const enabled = !on || Number(on.value) !== 0;
    const num = (m) => (enabled && m && m.value !== undefined && m.value !== null
      ? Number(m.value).toFixed(1) : "0.0");
    out.push({
      name,
      vol: Number(vol.value).toFixed(1),
      ref: ref && ref.value !== undefined && ref.value !== null ? String(ref.value) : "",
      tone: bass || treble ? `B ${num(bass)}  T ${num(treble)}` : "",
    });
  }
  return out;
}

/* The strip: clock source, rate and basic mode, in the unit's shorthand.
 * Anything the device has not reported is left out rather than filled
 * in, so a short strip means a quiet device and never a guessed one. */
function adi2StatusBar() {
  const bits = [];
  for (const name of ["Clock Source", "Sample Rate", "Basic Mode"]) {
    const got = adiNamed(name, 12);
    if (got === null || got.value === undefined || got.value === null) continue;
    bits.push(String(got.value).replace(/\s*kHz$/i, "k"));
  }
  return bits.length ? bits.join("  ") : "no reply";
}

function drawADI2Screen(ctx, w, h) {
  ctx.fillStyle = "#07090b";
  ctx.fillRect(0, 0, w, h);
  const a = state.status?.adi;
  const strip = Math.max(9, h * 0.16);
  ctx.textBaseline = "middle";

  const blocks = a?.status_loaded ? adi2Blocks() : [];
  if (!blocks.length) {
    ctx.textAlign = "center";
    ctx.fillStyle = "#6f7782";
    ctx.font = `${Math.max(7, h * 0.14)}px ${SCREEN_MONO}`;
    ctx.fillText(a?.status_loaded ? "no values yet" : "no reply", w / 2, h * 0.4);
  }

  const body = h - strip;
  const slot = body / Math.max(1, blocks.length);
  blocks.forEach((b, n) => {
    const top = n * slot;
    ctx.textAlign = "left";
    ctx.fillStyle = "#e8eef6";
    ctx.font = `${Math.max(6, slot * 0.26)}px ${SCREEN_MONO}`;
    ctx.fillText(b.name, 4, top + slot * 0.21);
    // The volume is the number you are looking for, so it is the one
    // drawn big - as it is on the unit.
    ctx.textAlign = "right";
    ctx.fillStyle = "#79d7e4";
    ctx.font = `${Math.max(9, slot * 0.46)}px ${SCREEN_MONO}`;
    ctx.fillText(b.vol, w - 4, top + slot * 0.52);
    ctx.textAlign = "left";
    ctx.fillStyle = "#6f7782";
    ctx.font = `${Math.max(5, slot * 0.21)}px ${SCREEN_MONO}`;
    if (b.ref) ctx.fillText(b.ref, 4, top + slot * 0.52);
    if (b.tone) ctx.fillText(b.tone, 4, top + slot * 0.80);
  });

  ctx.fillStyle = "#c9ced6";
  ctx.fillRect(0, h - strip, w, strip);
  ctx.fillStyle = "#13161a";
  ctx.textAlign = "left";
  ctx.font = `${Math.max(6, strip * 0.58)}px ${SCREEN_MONO}`;
  ctx.fillText(adi2StatusBar(), 4, h - strip / 2);
}

function rigPanel(photo, face, device, madi, screens = rigScreens) {
  const thumbnail = screens === headerScreens;
  const frame = document.createElement("div");
  frame.className = "rig-frame";
  frame.dataset.face = face;

  const img = document.createElement("img");
  img.src = `/img/${photo.slug}-${face}.${photo.ext || "png"}`;
  img.alt = `${photo.of}, ${face === "back" ? "rear" : "front"} panel`;
  img.title = `RME press photograph of the ${photo.of}`;
  img.loading = "lazy";
  frame.append(img);

  // A lit lamp needs no toggle: it is what the unit is doing, drawn where
  // the unit draws it, and it does not obscure the picture the way a ring
  // round a socket does.
  /* The lamps are part of Show connections, like the rear markers.
   *
   * Off by default is the right resting state for the same reason it is on
   * the back: most of the time the question is "what is this unit", and the
   * photograph answers that better without an overlay on it. The toggle is
   * for the other question - what is this unit doing - and it should light
   * the front and mark the back in one go rather than being two separate
   * ideas the user has to discover independently. */
  if (face === "front" && (thumbnail || state.rigConns)) {
    for (const l of rigLedsFor(photo.slug, madi)) {
      const lamp = document.createElement("i");
      lamp.className = "rig-led";
      lamp.dataset.tone = l.tone;
      // An off lamp is knocked back rather than painted in a guessed
      // background colour: the matrix sits on black and the status lamps on
      // blue-grey, and one flat colour cannot match both.
      lamp.dataset.lit = l.lit === false ? "0" : "1";
      if (l.flash) lamp.dataset.flash = "1";
      if (l.id) { lamp.dataset.lamp = l.id; lamp.dataset.slug = photo.slug; }
      lamp.style.left = `${l.x * 100}%`;
      lamp.style.top = `${l.y * 100}%`;
      const sty = RIG_PANELS[photo.slug]?.lamps || RIG_LED_STYLE[photo.slug];
      const size = l.r ? l.r * 2 : sty?.size;
      if (size) lamp.style.setProperty("--led-size", `${size * 100}%`);
      /* A lamp inside an LED window is a different problem from one on
         the panel. The 6432's matrix and the QS's meters sit on black, so
         an off cell there is the window itself - #070714 and #080605 as
         sampled - while an off status lamp on the blue-grey panel is a
         dark tint of its own colour. One value for both left a grid of
         grey-green dots in a black window, which reads as a meter stuck
         at its bottom segment rather than one that is off. */
      /* A lamp may name its own off colour. The UFX+ needs it: its four
         mic strips are on a silver panel where an off lamp is plain grey,
         and its STATE block is on blue four centimetres away where the
         same lamp off is a dark tint. One map per device cannot describe
         both, and the grey discs looked like holes punched in the blue. */
      const off = l.off ?? (l.dark ? sty?.offDark : sty?.off?.[l.tone]);
      if (off) lamp.style.setProperty("--led-off", off);
      lamp.title = l.why;
      frame.append(lamp);
    }
  }

  /* The screen is live whether or not Show connections is on. It is not
   * an overlay explaining the photograph; it is the photograph's one
   * actively misleading part replaced by the real thing. */
  for (const screen of (face === "front" && RIG_PANELS[photo.slug]?.screens) || []) {
    const canvas = document.createElement("canvas");
    canvas.className = "rig-screen";
    canvas.style.left = `${screen.x * 100}%`;
    canvas.style.top = `${screen.y * 100}%`;
    canvas.style.width = `${screen.w * 100}%`;
    canvas.style.height = `${screen.h * 100}%`;
    canvas.title = SCREEN_TITLES[screen.draw] || "live, from the device - not the photograph";
    frame.append(canvas);
    screens.push({ canvas, spec: screen, slug: photo.slug });
    // Render small LCDs at a readable resolution. CSS scales the bitmap
    // in proportion to the photograph, even before the image has loaded.
    if (thumbnail) {
      canvas.width = 160;
      canvas.height = 90;
      img.addEventListener("load", () => {
        canvas.height = Math.round(canvas.width * screen.h * img.naturalHeight / (screen.w * img.naturalWidth));
      });
    }
  }

  if (!thumbnail && state.rigConns) {
    for (const port of RIG_PORTS[photo.slug] || []) {
      if ((port.face || "back") !== face) continue;
      const { state: tone, why } = rigPortState(photo.slug, port, device, madi);
      // A marker that says "RMEdiy cannot tell" on every socket is clutter,
      // not information - it was 17 of 18 on this rig. Only a port RMEdiy
      // can say something definite about is drawn.
      if (tone === "unknown") continue;
      const dot = document.createElement("span");
      dot.className = "rig-port";
      dot.dataset.tone = tone;
      dot.style.left = `${port.x * 100}%`;
      dot.style.top = `${port.y * 100}%`;
      // The ring is the size of the socket it rings, so it reads as that
      // port being highlighted rather than as a dot floating near it.
      if (port.w) {
        /* A D-sub or an IEC inlet is not round, and a circle over one
         * either misses its ends or swallows its neighbours. Nor is a
         * D-sub a trapezoid: its shell has a flange that steps out top
         * and bottom, its corners are rounded, and its sides rake about
         * a third as much as a hand-written clip-path assumes. So the
         * outline is not described here at all - `clip` carries the
         * shape traced out of the photograph by .tmp/portfind, which is
         * the connector's own silhouette and cannot be wrong about a
         * connector nobody has looked at closely. A socket with no
         * trace falls back to its bounding rectangle. */
        dot.dataset.shape = "rect";
        dot.style.width = `${port.w * 100}%`;
        dot.style.height = `${(port.h ?? port.w / 3) * 100}%`;
        if (port.clip) dot.style.clipPath = port.clip;
      } else {
        dot.style.setProperty("--d", `${(port.r ?? 0.026) * 100}%`);
      }
      dot.title = `${port.label} - ${why}`;
      dot.dataset.port = port.id;
      dot.dataset.slug = photo.slug;
      /* No name printed on the picture.
       *
       * Every marked socket used to carry its own label, and on a rear
       * panel with 32 of them that is 32 captions overlapping each other
       * and the silkscreen underneath - which already says ANALOG
       * OUTPUTS and ADAT OUT, because it is a photograph of a panel with
       * the names printed on it. The labels hid the thing they were
       * labelling and repeated what was already legible. What is not on
       * the panel is which TotalMix channel comes out of a socket, and
       * that does not fit on the picture either: it is a name, a level
       * and a list of what feeds it. So the marker is just a ring, and
       * clicking it opens that beside the photo. */
      const chans = rigSocketChannels(photo.slug, port.id);
      if (rigSocketKnown(photo.slug, port.id)) dot.dataset.has = "1";
      const open = state.rigPort && state.rigPort.slug === photo.slug
        && state.rigPort.id === port.id;
      if (open) dot.dataset.open = "1";
      /* One label at a time, on the socket you are pointing at.
       *
       * Printing it on all of them was 32 captions fighting each other
       * and the silkscreen; printing it on none lost the thing that made
       * a single highlighted socket readable in the first place. The
       * label is in the markup for every marker and shown for the one
       * under the pointer or the one that is open, so the picture stays
       * a picture and still answers "what is this socket" without a
       * click. The channel name is the useful half where there is one,
       * because the socket's own name is printed on the panel already. */
      const named = chans.length
        ? `${port.label} · ${chans.slice(0, 2).map((c) => c.name).join(", ")}`
        : port.label;
      dot.append(Object.assign(document.createElement("b"), { textContent: named }));
      frame.append(dot);
    }
  }
  return frame;
}

/* The device and the MADI scan behind a photograph's slug.
 *
 * renderRig had both to hand as locals, which was fine while it was the
 * only thing that read a socket's state. The frame loop now re-reads
 * every marker, and a marker knows only its slug, so the lookup has to
 * exist outside that one function. The registry's id for a MADI device
 * is madi-<model>-<device> in decimal, which is exactly what the scan
 * record carries. */
function rigDeviceFor(slug) {
  return (state.devices || []).find((d) => rigPhoto(d)?.slug === slug) || null;
}

function rigScanFor(slug) {
  const device = rigDeviceFor(slug);
  if (!device) return null;
  return (state.madi?.devices || [])
    .find((m) => `madi-${m.model_id}-${m.device_id}` === device.id) || null;
}

function rigPhoto(device) {
  const name = `${device.model || ""} ${device.name || ""}`.toLowerCase();
  if (/adi-?2\/4/.test(name)) return null;      // the SE is a different unit
  return RIG_PHOTOS.find((p) => p.test.test(name)) || null;
}

/* The interface a MADI converter is hanging off, found by the MIDI port it
 * answered on. "UFX+ Midi Port 3" names the UFX+; matching on the leading
 * word of the port against the device's own name is what ties them. */
function rigCarrier(portName, devices) {
  const port = (portName || "").toLowerCase();
  if (!port) return null;
  return devices.find((d) => {
    if (d.kind === "madi") return false;
    const words = `${d.model || ""} ${d.name || ""}`.toLowerCase()
      .split(/[^a-z0-9+]+/).filter((w) => w.length >= 3);
    return words.some((w) => port.includes(w));
  }) || null;
}

/* gomidi appends the port index to every name, so the UFX+'s third port
 * arrives as "UFX+ Midi Port 3 2". discovery.go strips it before comparing
 * names; printing it unstripped just looks like a typo. */
function rigPortName(name) {
  return String(name || "").replace(/\s+\d+$/, "");
}

function rigPill(label, value, tone) {
  const el = document.createElement("span");
  el.className = "rig-pill";
  if (tone) el.dataset.tone = tone;
  // The value on its own, so a caller can ask whether a row already says
  // it without having to strip the label back off the text.
  el.dataset.value = String(value);
  el.dataset.key = label;
  el.innerHTML = `<b>${esc(label)}</b>${esc(String(value))}`;
  return el;
}

/* One row of the ADI-6432's front panel: 32 lamps, as the unit reports them.
 * Labelled every 8 so a lit one can be counted without counting. */
function rigLamps(label, flags, tone) {
  const row = document.createElement("div");
  row.className = "rig-lamps";
  const name = document.createElement("span");
  name.className = "rig-lamps-name";
  name.textContent = label;
  row.append(name);
  const strip = document.createElement("div");
  strip.className = "rig-lamp-strip";
  (flags || []).forEach((on, i) => {
    const lamp = document.createElement("i");
    if (on) lamp.dataset.on = "1";
    if (tone) lamp.dataset.tone = tone;
    lamp.title = `${label} ${i + 1}`;
    strip.append(lamp);
  });
  row.append(strip);
  const count = document.createElement("span");
  count.className = "rig-lamps-count";
  const lit = (flags || []).filter(Boolean).length;
  count.textContent = lit ? `${lit}` : "--";
  row.append(count);
  return row;
}

function rigStatePills(device, madi) {
  const out = [];
  if (device.kind === "madi" && madi && madi.state) {
    const s = madi.state;
    out.push(rigPill("in", s.active_input, s.madi_lock ? "ok" : "bad"));
    out.push(rigPill("lock", s.madi_lock ? "yes" : "no", s.madi_lock ? "ok" : "bad"));
    out.push(rigPill("sync", s.madi_sync ? "yes" : "no", s.madi_sync ? "ok" : "warn"));
    out.push(rigPill("format", `${s.madi_format} ${s.madi_frame}`));
    out.push(rigPill("clock", s.clock_source));
    out.push(rigPill("rate", s.clock_range));
    out.push(rigPill("remote", s.midi_remote, s.midi_remote === "Off" ? "warn" : "ok"));
    if (s.redundancy) out.push(rigPill("redundancy", "active", "warn"));
    if (s.lock_keys) out.push(rigPill("keys", "locked", "warn"));
    return out;
  }
  if (device.kind === "totalmix") {
    const tm = state.status?.totalmix;
    // No status frame yet is not the same as a mixer that has gone away.
    if (!tm) out.push(rigPill("OSC", "waiting", "warn"));
    else out.push(rigPill("OSC", tm.online ? "online" : "offline", tm.online ? "ok" : "bad"));
    if (!tm) return out;
    if (tm.mode) out.push(rigPill("mode", tm.mode));
    if (tm.channels) out.push(rigPill("channels", tm.channels));
    return out;
  }
  if (device.kind === "adi2") {
    const adi = state.status?.adi;
    if (!adi) { out.push(rigPill("MIDI", "waiting", "warn")); return out; }
    out.push(rigPill("MIDI", adi.status_loaded ? "answering" : "silent",
      adi.status_loaded ? "ok" : "bad"));
    if (adi.midi_port_in !== undefined) {
      out.push(rigPill("ports", `in ${adi.midi_port_in} / out ${adi.midi_port_out}`));
    }
    return out;
  }
  out.push(rigPill("status", device.status || "--", device.online ? "ok" : "bad"));
  return out;
}

/* The panel a socket opens.
 *
 * A rear panel photograph can say which socket is live and nothing more -
 * there is no room on it for a name, a level and a routing list, and the
 * attempt to print even the name over every socket buried the picture.
 * So the picture marks, and this says what is on the mark.
 *
 * For an output the interesting part is not the output: it is what is
 * feeding it. TotalMix is a matrix, so "Main" is whatever has a send
 * open into out/6, and that list is the answer to the question somebody
 * walks up to the rack with - why is there nothing coming out of this
 * socket. A send sitting at the floor is routed but closed and is left
 * out, the same rule the mixer's highlight follows.
 */
/* The strip a channel belongs to, which is not always itself.
 *
 * A stereo pair is one strip in TotalMix and is addressed only at its
 * even index: out/4 and out/5 are Back Center's two halves, every send
 * into the pair is addressed to destination 4, and /output/5/volume
 * does not exist. So asking out/5 what is feeding it and where its
 * fader sits answers "nothing" and "-oo" - which is what Line out 6
 * showed while its meter was plainly reading -16 dB. The level is
 * per-channel and real; the routing and the volume belong to the pair.
 *
 * channelGroups() already works all of this out for the mixer, from the
 * matrix first and the naming convention second, and honours the user's
 * ST overrides. Going through it here means the socket panel cannot
 * disagree with the strip about what is stereo. */
function chanStrip(ch) {
  const group = channelGroups().byKey.get(ch.key);
  return group?.members?.[0] || ch;
}

/* An output's fader is not ch.level.
 *
 * ch.level carries the matrix send for the channel, which an output
 * does not have - an output has a volume, published at
 * /output/N/volume. So every output read -oo in the socket panel while
 * its real volume was 0.0, which is indistinguishable from a closed
 * output and is the first thing somebody would misread off this panel. */
function chanFader(ch) {
  const strip = chanStrip(ch);
  if (strip.bus === "out") {
    const v = ctlValue(`/output/${strip.index}/volume`);
    if (v !== null && v !== undefined) return Number(v);
  }
  return strip.level;
}

function rigPortPanel(slug, portID) {
  const port = (RIG_PORTS[slug] || []).find((x) => x.id === portID);
  if (!port) return null;
  const chans = rigSocketChannels(slug, portID);

  const panel = document.createElement("div");
  panel.className = "rig-panel rig-panel--port";

  const head = document.createElement("header");
  head.innerHTML = `<h4>${esc(port.label)}</h4>`;
  const close = Object.assign(document.createElement("button"),
    { className: "chip", textContent: "close", title: "Close this socket" });
  close.dataset.portClose = "1";
  head.append(close);
  panel.append(head);

  const qs = slug === "adi8qs" ? adi8qsLiveSocket(portID) : null;
  if (qs) {
    const cells = adi8qsMeterKeys(portID).map((key, n) => ({
      key, keys: [key],
      label: `${qs.side === "ad" ? "A/D" : "D/A"} ${qs.from + n + 1}`,
    }));
    /* Which MADI channel an analogue socket lands on is deliberately not
     * stated. The block is 33-40 - that much is read off the panel ID
     * and confirmed by TotalMix naming in/62 "MA 33/34" - but which
     * socket sits on which channel inside the block is a routing
     * question, not an arithmetic one. Socket 1 to channel 33 in order
     * is the obvious guess and it is wrong on this rig, and it would in
     * any case depend on the INPUT selector, since with "Digital input"
     * chosen the A/D is not what feeds MADI. Nothing in the 11h reply or
     * the parameter dump says which. So the panel shows the meter the
     * converter does report and names the block, and leaves the rest
     * open rather than printing a mapping nobody checked. */
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = (qs.side === "ad"
      ? "The converter's own A/D meter. Eight steps, not a continuous "
        + "reading - it is the front panel's ladder, so it moves in bands. "
      : "The converter's own D/A meter. ")
      + `The unit fills MADI channels ${ADI8QS_MADI_FIRST}-${ADI8QS_MADI_FIRST + 7}`
      + ` (${adi8qsDeskStrips()}); which socket is on which of them is not reported.`;
    panel.append(note);
    const canvas = document.createElement("canvas");
    canvas.className = "rig-portmeter";
    panel.append(canvas);
    rigMeters.push({ canvas, cells, style: "adi8qs" });
    return panel;
  }

  const metered = chans.length ? null : madiSocket(slug, portID);
  if (metered) {
    const names = rigScanFor(slug)?.report?.[metered.side === "ad" ? "ad_names" : "da_names"];
    const cells = madiSocketKeys(slug, portID).map((key, n) => ({
      key, keys: [key],
      label: names?.[metered.from + n] || `${metered.side === "ad" ? "In" : "Out"} ${metered.from + n + 1}`,
    }));
    const canvas = document.createElement("canvas");
    canvas.className = "rig-portmeter";
    panel.append(canvas);
    rigMeters.push({ canvas, cells });
    return panel;
  }

  if (!chans.length) {
    const info = rigSocketInfo(slug, portID);
    if (!info) return null;
    const box = document.createElement("div");
    box.className = "rig-info";
    box.innerHTML = rigInfoHTML(info);
    panel.append(box);
    if (slug === "adi2" || slug === "adi2dac") {
      const go = Object.assign(document.createElement("button"),
        { type: "button", className: "chip", textContent: "Change these on the ADI-2 page" });
      go.addEventListener("click", () => switchView("adi"));
      panel.append(go);
    }
    return panel;
  }

  /* An AES breakout says two things the desk cannot: whether the
   * converter has lock on each of its four AES inputs, and - on the one
   * connector that collides with the ADI-8 QS's block - that the return
   * half is not this unit's. Both belong here rather than in the ring's
   * tooltip, because this is where somebody stands when a channel has
   * gone missing and they are deciding which cable to pull. */
  const aesRange = slug === "adi6432" ? /^aes-(\d+)-(\d+)$/.exec(portID) : null;
  if (aesRange) {
    const st = (state.madi?.devices || []).find((d) => d.state)?.state;
    const lock = (st?.aes_lock || []).slice(Number(aesRange[1]) - 1, Number(aesRange[2]));
    const bits = [];
    if (lock.length) {
      const n = lock.filter(Boolean).length;
      bits.push(n
        ? `${n} of its ${lock.length} AES inputs ${n === 1 ? "is" : "are"} locked.`
        : `None of its ${lock.length} AES inputs is locked, so nothing is coming in on them.`);
    }
    bits.push("A 1:1 breakout - the panel prints this connector's MADI block, "
      + "and the desk numbers MADI from in/30, so these are its strips.");
    if (portID === RIG_6432_QS_OVERLAP) {
      bits.push("These are also the ADI-8 QS's channels: whichever converter "
        + "is last in the MADI ring owns the return half.");
    }
    panel.append(Object.assign(document.createElement("p"),
      { className: "hint", textContent: bits.join(" ") }));
  }

  /* The meters here are the meters. Not a bar drawn for this panel.
   *
   * This had its own name-bar-readout row, which meant a second meter
   * implementation with its own idea of the floor, no ballistics, and
   * no notion of the face the user picked - so the socket panel showed
   * a flat bar while the page behind it showed their Dorrough. Every
   * wall on this console goes through paintMeterCells, which resolves a
   * level once per channel per frame and hands it to the chosen face,
   * and so does this: one meter, drawn the same way, wherever it
   * appears. Changing the face or the floor in the settings sheet
   * changes it here too, which is the whole point. */
  /* Strips, not channel indices - signalCells is the one place that
   * knows how the desk pairs them, and it is what every other wall on
   * this console is drawn from.
   *
   * Listing the channels raw put both halves of every stereo pair in
   * the panel, so a breakout carrying four AES pairs came out as eight
   * rows: "MA 33/34" followed by "Output 64", which is that same strip's
   * right half wearing its generated default name. Sixteen rows of that
   * on an eight-channel connector is why the panel needed a scrollbar of
   * its own inside a page that already had one. */
  const chanCells = signalCells(chans).map((cell) => {
    const ch = state.channelsByKey?.get(cell.key);
    return ch?.mute ? { ...cell, label: `${cell.label} (muted)` } : cell;
  });
  const chanCanvas = document.createElement("canvas");
  chanCanvas.className = "rig-portmeter";
  panel.append(chanCanvas);
  rigMeters.push({ canvas: chanCanvas, cells: chanCells });

  const fdr = document.createElement("div");
  fdr.className = "rig-portfdr";
  fdr.innerHTML = chans.map((ch) =>
    `<span>${chans.length > 1 ? esc(ch.name) + " " : ""}volume</span>` +
    `<b>${esc(formatDB(chanFader(ch)))}</b>`).join("");
  panel.append(fdr);

  // What feeds it. Outputs only - an input is a source, it has none -
  // and not on a breakout, where the sends into the first two of sixteen
  // channels say nothing about the connector.
  if (chans[0].bus === "out" && !aesRange) {
    for (const ch of chans.slice(0, 2)) {
      // The same test the mixer's routed highlight uses, so the two
      // cannot disagree about whether a send is open. A send parked at
      // the floor is routed but closed and must not be listed.
      const dest = chanStrip(ch).index;
      const srcs = (state.sends || [])
        .filter((x) => x.destination === dest && sendIsOpen(x))
        .sort((a, b) => b.level - a.level)
        .slice(0, 16);
      const box = document.createElement("div");
      box.className = "rig-portsrc";
      const stripName = chanStrip(ch).name;
      box.innerHTML = `<h5>Feeding ${esc(stripName)}` +
        `${stripName === ch.name ? "" : " (this socket's pair)"}</h5>`;
      if (!srcs.length) {
        box.append(Object.assign(document.createElement("p"),
          { className: "hint", textContent: "Nothing is sending into it." }));
      } else {
        /* A source gets a meter too, for the same reason the output
         * does: "Spotify is feeding this at -12" does not say whether
         * Spotify is playing. The send level and the signal on it are
         * different questions and the panel is there to answer the
         * second one. */
        /* Paired through signalCells, the same way every other wall in
         * the console pairs channels. A stereo strip sends from its even
         * index only - Spotify is pb/62 and pb/63 is never addressed -
         * so listing the send's source channel on its own drew Spotify
         * as a mono meter here while the mixer, the overview and
         * TotalMix itself all show it as one stereo strip. The send
         * level is attached afterwards rather than being built into a
         * second copy of the pairing rule. */
        const levelByKey = new Map();
        const srcChans = [];
        for (const x of srcs) {
          const key = `${x.bus}/${x.source}`;
          levelByKey.set(key, x.level);
          const src = state.channelsByKey?.get(key);
          if (src) srcChans.push(src);
          else srcChans.push({ key, bus: x.bus, index: x.source, name: `${x.bus} ${x.source + 1}` });
        }
        const cells = signalCells(srcChans).map((cell) => {
          const lv = levelByKey.get(cell.key);
          return lv === undefined ? cell : { ...cell, label: `${cell.label}  ${formatDB(lv)}` };
        });
        const canvas = document.createElement("canvas");
        canvas.className = "rig-portmeter";
        box.append(canvas);
        rigMeters.push({ canvas, cells });
      }
      panel.append(box);
    }
  }
  return panel;
}

function rigDeviceCard(device, madi) {
  const card = document.createElement("article");
  card.className = "rig-node";
  card.dataset.online = device.online ? "1" : "0";

  /* Every reading appears once, and the short ones live in the header.
   *
   * The page kept saying the same thing twice. The ADI-2's title read
   * "ADI-2 PRO" with a MODEL row underneath repeating it, and its hint
   * read "MIDI in 5 / out 6" with a MIDI PORTS row repeating that. The
   * header is the more compact of the two, so where they collide the row
   * is what goes.
   *
   * What is left splits by length rather than by category. A reading of a
   * few characters - 12 parameter sets, mode global, DSP 4% - is a chip:
   * it reads at a glance and costs no height, because the header band is
   * there whether or not anything is in it. A longer one, or one worth
   * lining up against the reading above it, stays a row. That is what
   * makes the panel short enough to sit level with the photograph.
   *
   * A device whose readings all fit in the header gets no panel, and the
   * pair collapses to one column: a heading over nothing is worse than
   * no heading. */
  const title = String(device.name || device.model || "device");
  const hint = String(device.transport || device.kind || "");
  const norm = (v) => String(v ?? "").trim().toLowerCase();
  const sameAs = (a, b) => {
    const x = norm(a);
    const y = norm(b);
    if (!x || !y) return false;
    // "OSC 127.0.0.1:7001 <- :9001" against "127.0.0.1:7001 <- :9001" is
    // one reading with a label stuck on the front, so the tail counts too.
    return x === y || y.endsWith(x) || x.endsWith(y);
  };

  const all = (device.kind === "madi" ? madiFacts(madi) : rigFacts(device, madi))
    .filter(([, v]) => !sameAs(v, title) && !sameAs(v, hint));

  /* Every reading is a chip. There is no readings panel any more.
   *
   * It went through three shapes - tiles under the photograph, a column
   * beside it, a column of one-line rows - and each was the same handful
   * of readings given a box, a heading and a column of its own. Six or
   * eight short values do not need that: they are chips, they sit in the
   * header band that exists anyway, and the card is then a photograph
   * with a line of readings over it, which is the whole thing. */
  const chips = all;

  const head = document.createElement("header");
  head.innerHTML = `<h3>${esc(title)}</h3>` +
    (hint ? `<span class="hint">${esc(hint)}</span>` : "");
  card.append(head);

  const photo = rigPhoto(device);
  const shot = document.createElement("div");
  shot.className = "rig-shot";
  if (photo) {
    // One panel, built the same way whichever face it is. "both" draws the
    // two side by side, which is what the rear markers are usually read
    // against - a socket means more next to the knob it belongs to.
    const faces = state.rigFace === "both" ? ["front", "back"] : [state.rigFace];
    shot.dataset.faces = String(faces.length);
    for (const face of faces) shot.append(rigPanel(photo, face, device, madi));
  } else {
    shot.dataset.empty = "1";
    shot.textContent = "no photograph for this model";
  }
  /* The photograph and the readings sit side by side rather than stacked.
   *
   * A rack panel is very wide and very short - the ADI-8 QS is 1400x132 -
   * so a card holding one is mostly empty either side of it, while the
   * facts underneath pushed the next device off the screen. Four units
   * stacked that way could not be seen at once, which is the one thing a
   * page called Rig is for. The facts take the space the panel was wasting,
   * and a narrow window puts them back underneath. */
  card.append(shot);

  /* The readings are their own panel beside the photograph, not a column
   * inside the same box. Glued in, one border round the pair said "these
   * are one thing" while the contents are two: a picture of a unit, and
   * what it is reporting. Two panels say that, and the readings keep a
   * heading of their own. */
  const body = document.createElement("div");
  body.className = "rig-pair";
  body.append(card);

  // A socket that has been clicked opens its panel beside the photograph,
  // which is what the second column of the pair exists for.
  /* The socket panel is not in here.
   *
   * It was, beside the photograph inside the card, and that was wrong
   * twice over. A rear panel photograph is wide and short - the UFX+ is
   * about 200px tall - and a socket feeding six sources is 450, so
   * opening one doubled the card's height and shoved the rest of the
   * page down: clicking a socket moved the thing you had just clicked.
   * And it took its width out of the photograph, which is the one thing
   * on this page that must not shrink. The page has margin going spare
   * at either side of the chain; the panel lives there now, in a rail
   * of its own, and the cards do not move at all when it opens. */

  /* One chip, in the header, next to the name.
   *
   * The pill row and the labelled rows underneath were the same readings
   * twice: the 6432 showed IN Optical, LOCK yes, SYNC yes, FORMAT 64ch
   * 48k, CLOCK MADI, RATE Single Speed, REMOTE MADI as chips, and then
   * MADI INPUT Optical, FORMAT 64ch // 48k frame, CLOCK MADI // Single
   * Speed, MIDI REMOTE MADI, LOCK locked and synced as rows. Four lines
   * of panel to say what was already said, and the rows say it better
   * because they are labelled and aligned.
   *
   * What a chip is good for is the one reading you want before you read
   * anything - is this thing answering - and the header has room for it
   * at no height at all. So the first pill, which is the liveness one for
   * every device kind, goes there and the rest go. */
  const pills = document.createElement("div");
  pills.className = "rig-pills";
  const words = (v) => String(v ?? "").toLowerCase().match(/[a-z0-9]+/g) || [];
  const said = new Set(all.map(([, v]) => norm(v)));
  const saidWords = all.map(([, v]) => new Set(words(v)));
  let locked = false;
  for (const pill of rigStatePills(device, madi)) {
    // A state pill that only restates a reading goes. What is kept is
    // liveness, which no reading carries.
    if (said.has(norm(pill.dataset.value))) continue;
    // "64ch 48k" is already in "64ch // 48k frame".
    const mine = words(pill.dataset.value);
    if (mine.length && saidWords.some((set) => mine.every((w) => set.has(w)))) continue;
    if (norm(pill.dataset.key) === "lock") locked = true;
    pills.append(pill);
  }
  for (const [k, v, tone] of chips) {
    // The lock and sync chips above say this, and carry the colour.
    if (locked && norm(k) === "lock") continue;
    pills.append(rigPill(k, v, { good: "ok", bad: "bad" }[tone]));
  }
  if (pills.children.length) head.append(pills);

  // A device that is not a MADI converter used to get two pills and nothing
  // else, which is most of why this page looked empty.

  // The ADI-6432 reports its whole front panel, so draw it.
  if (device.kind === "madi" && madi?.state) {
    const s = madi.state;
    const panel = document.createElement("div");
    panel.className = "rig-panel";

    /* The lamp rows are the same four rows the photograph's input matrix
     * shows, so they are the fallback rather than a second copy: with Show
     * connections on they are on the panel where they belong, next to the
     * labels RME printed for them, and repeating them underneath is 128
     * lamps of duplicate. With it off there is nowhere else to read them.
     * Same data, one place at a time. */
    if (!state.rigConns) {
      /* 32 lamps is wider than any side column should be, so this row
       * block spans the pair and sits underneath both. The narrow column
       * is for readings you scan; a 64-channel map is something you look
       * across, and it needs the width. */
      const rows = document.createElement("div");
      rows.className = "rig-panel rig-panel--wide";
      rows.append(rigLamps("MADI audio", s.madi_audio, "audio"));
      rows.append(rigLamps("AES lock", s.aes_lock, "lock"));
      rows.append(rigLamps("AES sync", s.aes_sync, "lock"));
      rows.append(rigLamps("AES audio", s.aes_audio, "audio"));
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = "One lamp per stereo pair, so 32 lamps is 64 channels. "
        + "Turn on Show connections to read these off the panel itself.";
      rows.append(note);
      body.append(rows);
    }
  }

  // The ADI-8 QS reports its panel too, in a different shape: eight trims
  // each way and a clock section rather than 128 lamps.
  if (device.kind === "madi" && madi?.state_8qs) {
    const s = madi.state_8qs;
    const panel = document.createElement("div");
    /* --wide as well, which is what puts it in a card. Without it the
       block has a top border and nothing else, so on the Hardware page the
       QS's four lamp rows floated on the page background between its card
       and the 6432's - reading as rows belonging to neither unit. The
       6432's equivalent block had the class and looked right, which is
       why it took a screenshot to notice. */
    panel.className = "rig-panel rig-panel--wide";
    // Eight lamps a row rather than 32, so these sit under the photograph.
    panel.append(rigLamps("trim in", s.trim_in?.map((v) => v !== 0), "audio"));
    panel.append(rigLamps("muted out", s.mute_outputs, "lock"));
    // Four AES ports, not one. Lock/Sync 3 carries AES 2-4 and went
    // undecoded for a while, so the panel used to show AES 1 alone.
    panel.append(rigLamps("AES lock", s.aes_lock, "lock"));
    panel.append(rigLamps("AES sync", s.aes_sync, "lock"));
    body.append(panel);
  }

  const report = device.kind === "madi" ? madi?.report : null;
  if (report?.lamps || report?.table || report?.routing) {
    const panel = document.createElement("div");
    panel.className = "rig-panel rig-panel--wide";
    for (const l of report.lamps || []) panel.append(rigLamps(l.name, l.on, l.tone));
    panel.insertAdjacentHTML("beforeend", madiReportHTML(report));
    body.append(panel);
  }
  return body;
}

function rigLink(label, detail, tone) {
  const link = document.createElement("div");
  link.className = "rig-link";
  if (tone) link.dataset.tone = tone;
  link.innerHTML = `<span class="rig-link-line"></span>` +
    `<span class="rig-link-label"><b>${esc(label)}</b>` +
    `${detail ? esc(detail) : ""}</span>` +
    `<span class="rig-link-line"></span>`;
  return link;
}

function rigAgo(iso) {
  if (!iso) return "never";
  const secs = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return secs < 90 ? `${Math.round(secs)}s ago` : `${Math.round(secs / 60)}m ago`;
}

/* The detail rail. Rendered beside the chain rather than inside a card,
 * and separately from it, so opening or closing a socket never relays
 * out a single device panel. */
function renderRigDetail() {
  const rail = $("#rig-detail");
  if (!rail) return;
  rail.innerHTML = "";
  rigMeters = rigMeters.filter((m) => m.canvas.isConnected);
  if (!state.rigPort) { rail.hidden = true; return; }
  const before = rigMeters.length;
  const panel = rigPortPanel(state.rigPort.slug, state.rigPort.id);
  if (!panel) { rail.hidden = true; return; }
  rail.hidden = false;
  rail.append(panel);

  /* Spend the column's height on the meters.
   *
   * meterGrid sizes a cell the way a cell reads well in a wall of them,
   * which for one horizontal ladder is 34px - and the rail is a column
   * the height of the window with one socket's worth of content in it,
   * so a socket opened from the unit at the foot of the chain drew a
   * 34px line under a screen of nothing. The budget is the window less
   * the panel's own furniture, split between however many meters the
   * panel asked for, and paintFaceGrid caps the stretch so a strip does
   * not become a box with a line in it. */
  const mine = rigMeters.slice(before);
  if (mine.length) {
    const room = Math.max(0, (Number(window.innerHeight) || 900) - 200);
    const each = Math.floor(room / mine.length);
    for (const m of mine) m.fill = each;
  }

  /* Beside the device it belongs to, not at the top of the page.
   *
   * The rail is a column of its own next to a chain several screens
   * long, so a panel opened from the 6432 at the bottom was drawn level
   * with the ADI-2 at the top - a reading next to the wrong unit, which
   * is worse than no reading. It is offset to the card whose socket was
   * clicked, and sticks only once that card has scrolled past the top,
   * so it stays on screen while you are looking at that unit and does
   * not wander up to another one. */
  positionRigRail();
}

/* Beside its device, but never below the fold.
 *
 * Anchoring to the card is right and was not enough: the chain is
 * several screens long, so a socket on the last unit put the panel at
 * the very bottom of the page with the whole right-hand column empty
 * above it - a sliver of meter in the last 190px of the window. The
 * anchor is now the card's top or the lowest point that still leaves
 * the whole panel on screen, whichever is higher, so the panel rises
 * into the empty space instead of hanging off the end. Sticky still
 * handles scrolling the other way, and this runs on scroll as well as
 * on render, because both numbers move when the user scrolls. */
function positionRigRail() {
  const rail = $("#rig-detail");
  const chain = $("#rig-chain");
  if (!rail || rail.hidden || !chain || !state.rigPort) return;
  const card = [...$$(".rig-node")].find((n) =>
    n.querySelector(`.rig-port[data-slug="${state.rigPort.slug}"]`));
  if (!card) return;
  const chainTop = chain.getBoundingClientRect().top;
  const cardTop = card.getBoundingClientRect().top - chainTop;
  const panelH = rail.firstElementChild
    ? rail.firstElementChild.getBoundingClientRect().height : 0;
  const vh = Number(window.innerHeight) || 900;
  const lowest = vh - 12 - panelH - chainTop;
  const top = Math.min(cardTop, Math.max(0, lowest));
  rail.style.setProperty("--rig-rail-top", `${Math.max(0, Math.round(top))}px`);
}

function renderRig() {
  // The cards are rebuilt wholesale, so a canvas from the previous render
  // is detached; painting into it is painting into nothing.
  rigScreens = [];
  renderRigDetail();
  const host = $("#rig-chain");
  if (!host) return;
  const devices = state.devices || [];
  const scans = state.madi?.devices || [];
  // Two panels in one card need the width that is otherwise empty either
  // side; the CSS reads this rather than every card deciding for itself.
  host.dataset.faces = state.rigFace === "both" ? "2" : "1";
  // The registry's id for a MADI device is madi-<model>-<device>, decimal,
  // which is exactly what the scan record carries.
  const scanFor = (d) => scans.find((m) => `madi-${m.model_id}-${m.device_id}` === d.id) || null;

  host.replaceChildren();
  if (!devices.length) {
    host.innerHTML = `<p class="hint">No devices yet. RMEdiy looks for them at startup.</p>`;
    return;
  }

  const converters = devices.filter((d) => d.kind === "madi");
  const direct = devices.filter((d) => d.kind !== "madi");
  const carrier = new Map();
  for (const c of converters) {
    const scan = scanFor(c);
    carrier.set(c, scan ? rigCarrier(scan.port_name, devices) : null);
  }

  host.append(rigHostCard());

  for (const device of direct) {
    const branch = document.createElement("div");
    branch.className = "rig-branch";
    branch.append(rigLink("USB", device.kind === "adi2" ? "MIDI SysEx" : "OSC over UDP",
      device.online ? "live" : "dead"));
    branch.append(rigDeviceCard(device, null));
    for (const conv of converters) {
      if (carrier.get(conv) !== device) continue;
      const scan = scanFor(conv);
      branch.append(rigLink(...rigLinkText(scan, scans)));
      branch.append(rigDeviceCard(conv, scan));
    }
    host.append(branch);
  }

  // A converter whose carrier could not be worked out still belongs here;
  // saying "somewhere on this MIDI port" is better than leaving it out.
  for (const conv of converters) {
    if (carrier.get(conv)) continue;
    const scan = scanFor(conv);
    const branch = document.createElement("div");
    branch.className = "rig-branch";
    branch.append(rigLink(...rigLinkText(scan, scans)));
    branch.append(rigDeviceCard(conv, scan));
    host.append(branch);
  }

  const hint = $("#rig-hint");
  if (hint) {
    hint.textContent = `${devices.length} device${devices.length === 1 ? "" : "s"}`
      + (state.madi?.scanned_at ? ` · MADI scanned ${rigAgo(state.madi.scanned_at)}` : "");
  }
}

async function loadRig() {
  // Both, and not just the scan. The rail is populated by whatever else
  // happened to run first, so opening the Rig view straight after a reload
  // found state.devices empty and drew "no devices" over a working rig.
  const jobs = [
    request("/api/midi/madi").then((m) => { state.madi = m; }),
    // The server's own numbers, for the host card. A failure here must not
    // take the rig down with it - the page is still useful without them.
    request("/api/console/stats").then((st) => { state.serverStats = st; })
      .catch(() => { state.serverStats = null; }),
  ];
  if (!(state.devices || []).length) jobs.push(loadDevices());
  if (!Object.keys(RIG_PANELS).length) jobs.push(request("/img/panels.json").then(useRigPanels));
  await Promise.allSettled(jobs);
  renderRig();
}

/* ------------------------------------------------------------- wiring */

/* A view is addressable as #mixer, #surround and so on. Without this a
 * reload always lands on the overview, the back button leaves the console
 * entirely, and a view cannot be linked to - including by anything that
 * drives the console to capture it. The hash is the view name rather than a
 * route because there is nothing below a view to address. */
function viewFromHash() {
  const hash = decodeURIComponent((location.hash || "").replace(/^#/, ""));
  const want = hash === "rig" ? "hardware" : hash; // its name before v0.4
  return $$(".tab").some((t) => t.dataset.view === want) ? want : null;
}

function switchView(view) {
  // First visit only. Keep the original default everywhere else, and
  // always honour a face the listener has explicitly chosen.
  if (!explicitMeterStyle) {
    state.meterStyle = surroundState.style = view === "overview" ? "dorrough" : "digital";
    markMeterStyle();
  }
  // A new page starts at its top, not wherever the last one was scrolled to.
  if (state.view !== view) window.scrollTo?.(0, 0);
  state.view = view;
  // Guarded, because assigning the hash fires hashchange, which calls back
  // into here.
  if (viewFromHash() !== view) location.hash = view;
  for (const tab of $$(".tab")) {
    const on = tab.dataset.view === view;
    tab.classList.toggle("is-active", on);
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on) tab.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }
  for (const section of $$(".view")) section.classList.toggle("is-active", section.id === view);
  // A hidden panel measures 0, so every cached width is stale after a switch.
  invalidateWidths();
  Object.keys(state.dirty).forEach((k) => { state.dirty[k] = true; });
  if (view === "setup") loadConfig();
  if (view === "device") renderDevice();
  if (view === "dash") { invalidateWidths(); buildDash(); }
  if (view === "osc") renderControls();
  if (view === "hardware") loadRig();
  /* The strips are sized from where they sit in the window, which
     cannot be measured while the view is hidden - a hidden section's
     getBoundingClientRect is all zeros, so a fit done before the switch
     would size every strip to the minimum. */
  if (view === "mixer") { loadScenes(); fitMixerHeight(); }
}

function wireViewNavigation() {
  const nav = $(".view-nav");
  const list = $(".tabs");
  const prev = $("#tabs-prev"), next = $("#tabs-next");
  const tabs = $$(".tab");
  for (const tab of tabs) tab.addEventListener("click", () => switchView(tab.dataset.view));
  list.addEventListener("keydown", (event) => {
    const visible = tabs.filter(tab => !tab.hidden);
    const i = visible.indexOf(event.target);
    if (i < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    let index;
    switch (event.key) {
      case "Home": index = 0; break;
      case "End": index = visible.length - 1; break;
      case "ArrowLeft": index = (i + visible.length - 1) % visible.length; break;
      case "ArrowRight": index = (i + 1) % visible.length; break;
      default: return;
    }
    event.preventDefault();
    visible[index].focus();
    visible[index].click();
  });
  function updateEdges() {
    prev.disabled = list.scrollLeft <= 1;
    next.disabled = list.scrollLeft + list.clientWidth >= list.scrollWidth - 1;
  }
  function fitTabs() {
    // Compare against the whole row so showing the arrows cannot keep them visible.
    prev.hidden = next.hidden = list.scrollWidth <= nav.clientWidth;
    $(".tab.is-active", list)?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
    updateEdges();
  }
  for (const button of [prev, next]) {
    button.addEventListener("click", () => {
      list.scrollLeft += (button === prev ? -1 : 1) * Math.max(60, list.clientWidth - 80);
    });
  }
  list.addEventListener("scroll", updateEdges, { passive: true });
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(fitTabs);
    observer.observe(nav);
    for (const tab of tabs) observer.observe(tab);
  }
  fitTabs();
}

function wire() {
  $("#device-quick")?.addEventListener("click", (event) => {
    const block = event.target.closest("[data-device]");
    if (block) openDevice(block.dataset.device);
  });
  wireEQImport();
  wireRoomCorr();
  wireADIBackup();
  wireViewNavigation();

  const rigConns = $("#rig-conns");
  if (rigConns) {
    // Not disabled on the front any more. It was, back when connections
    // meant rear sockets only and there was nothing to show on the front -
    // but the front lamps are part of the same idea now, and a control that
    // is dead on one of three views is a control nobody finds.
    rigConns.addEventListener("click", () => {
      state.rigConns = !state.rigConns;
      rigConns.classList.toggle("is-on", state.rigConns);
      renderRig();
    });
  }

  /* One delegated listener for the whole chain, because renderRig
   * rebuilds it on every frame that touches a device - anything bound to
   * a marker would be thrown away with the marker. */
  const chain = $("#rig-chain");
  if (chain) {
    chain.addEventListener("click", (event) => {
      if (event.target.closest("[data-port-close]")) {
        state.rigPort = null;
        for (const el of $$(".rig-port[data-open]")) delete el.dataset.open;
        renderRigDetail();
        return;
      }
      const dot = event.target.closest(".rig-port");
      if (!dot) return;
      if (dot.dataset.has !== "1") return;
      const pick = { slug: dot.dataset.slug, id: dot.dataset.port };
      // Clicking the open socket again closes it, so the panel is not a
      // thing you can only get rid of by finding its close button.
      state.rigPort = (state.rigPort && state.rigPort.slug === pick.slug
        && state.rigPort.id === pick.id) ? null : pick;
      /* Move the open mark and redraw the rail, rather than rebuilding
       * the whole chain. A rebuild throws away every panel's live screen
       * canvas and repaints four devices just to change which of 71
       * markers is ringed, and that flicker is visible. */
      for (const el of $$(".rig-port[data-open]")) delete el.dataset.open;
      if (state.rigPort) dot.dataset.open = "1";
      renderRigDetail();
    });
  }

  const rigFace = $("#rig-face");
  if (rigFace) {
    rigFace.addEventListener("click", () => {
      // front -> rear -> both. The label names what the next press gives,
      // which is how every other toggle on this page reads.
      const next = { front: "back", back: "both", both: "front" };
      state.rigFace = next[state.rigFace] || "front";
      rigFace.textContent = { front: "Rear panels", back: "Both panels",
        both: "Front panels" }[state.rigFace];
      rigFace.classList.toggle("is-on", state.rigFace !== "front");
      // The connections toggle only means anything on a rear panel.
      const cb = $("#rig-conns");
      if (cb) cb.disabled = state.rigFace === "front";
      renderRig();
    });
  }
  const rigRescan = $("#rig-rescan");
  if (rigRescan) {
    rigRescan.addEventListener("click", async () => {
      rigRescan.disabled = true;
      rigRescan.textContent = "Scanning...";
      try {
        // The full sweep, which is what the button is for: it asks every
        // device id rather than broadcasting, so it finds a unit whose
        // MIDI Remote offset has been moved off the default.
        state.madi = await request("/api/midi/madi/scan", { method: "POST" });
        renderRig();
      } catch (error) {
        reportError("rig-rescan", error);
      } finally {
        rigRescan.disabled = false;
        rigRescan.textContent = "Rescan MADI";
      }
    });
  }
  window.addEventListener("hashchange", () => {
    const view = viewFromHash();
    if (view && view !== state.view) switchView(view);
  });

  const stored = (() => { try { return localStorage.getItem("rmediy.theme"); } catch { return null; } })();
  if (stored) document.documentElement.dataset.theme = stored;
  $("#theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("rmediy.theme", next); } catch { /* private mode */ }
    invalidateTheme();
    invalidateWidths();
    state.dirty.bridge = state.dirty.eq = true;
  });

  const key = (() => { try { return localStorage.getItem("rmediy.key"); } catch { return null; } })();
  if (key) $("#api-key").value = key;
  $("#api-key").addEventListener("change", (e) => {
    try { localStorage.setItem("rmediy.key", e.target.value.trim()); } catch { /* ignore */ }
    loadIdentity();
  });

  for (const button of $$("#bus-filter button")) {
    button.addEventListener("click", () => {
      state.bus = button.dataset.bus;
      for (const b of $$("#bus-filter button")) b.classList.toggle("is-active", b === button);
      buildStrips();
    });
  }
  $("#channel-search").addEventListener("input", (e) => { state.search = e.target.value; buildStrips(); });
  for (const fold of $$(".mix-fold")) {
    fold.addEventListener("click", (event) => {
      event.stopPropagation();
      const bus = fold.dataset.row;
      const at = meterOpts.foldedRows.indexOf(bus);
      if (at === -1) meterOpts.foldedRows.push(bus);
      else meterOpts.foldedRows.splice(at, 1);
      saveMeterOpts();
      buildStrips();
      applySubmixHighlight();
    });
  }

  const submixClear = $("#submix-clear");
  if (submixClear) submixClear.addEventListener("click", () => {
    state.submix = null;
    if (meterOpts.mixerFeeds === "only") buildStrips();
    applySubmixHighlight();
  });
  $("#submix-copy-src")?.addEventListener("change", (e) => {
    const button = $("#submix-copy");
    if (button) button.disabled = e.target.value === "";
  });
  const submixCopy = $("#submix-copy");
  if (submixCopy) submixCopy.addEventListener("click", () => { runSubmixCopy(); });
  $("#submix-undo")?.addEventListener("click", () => { undoSubmixCopy(); });
  const refilterStrips = () => {
    saveMeterOpts();
    heardAt.clear();
    noteAudible();
    audibleSig = "";
    buildStrips();
    applySubmixHighlight();
  };
  $("#hide-silent").addEventListener("change", (e) => {
    state.hideSilent = meterOpts.mixerHideSilent = e.target.checked;
    $("#hide-silent-loops").hidden = !e.target.checked;
    refilterStrips();
  });
  $("#hide-silent-loops").addEventListener("change", (e) => {
    meterOpts.mixerSilentLoops = e.target.checked;
    refilterStrips();
  });
  $("#mixer-feeds").addEventListener("change", (e) => {
    meterOpts.mixerFeeds = e.target.value;
    refilterStrips();
  });

  /* One delegated listener for all three rows. The rows are rebuilt on every
   * filter change, so a listener on a row host would survive but one on a
   * strip would not. */
  wireSettingsSync();
  const strips = $("#mix-rows");
  wireDragOnly(strips);
  /* One position is 0.03 dB, so the arrow keys step half a dB instead. */
  strips.addEventListener("keydown", (event) => {
    const up = { ArrowUp: 0.5, ArrowRight: 0.5, ArrowDown: -0.5, ArrowLeft: -0.5 }[event.key];
    const input = event.target.closest(".fader");
    if (!up || !input) return;
    event.preventDefault();
    input.value = faderPos(clamp(faderDb(Number(input.value)) + up, MIN_DB, MAX_DB));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  /* The loopback chip writes a device address, and the strips host is
   * not a wireControlHost host - the FX rack, the rail, the device
   * detail and the channel editor are. So every click on it went
   * nowhere, which is indistinguishable from a switch TotalMix
   * refused. Scoped to the chip rather than wiring the whole strips
   * container, because the channel editor sits inside a row and is
   * already wired: a second handler over the same subtree would toggle
   * twice and land back where it started. */
  strips.addEventListener("click", (event) => {
    const el = event.target.closest("button.chip-loop[data-ctl], button.strip-sw[data-ctl]");
    if (!el || el.disabled) return;
    /* Optimistic, like every other switch here: TotalMix does not echo
     * a write back to the client that made it, and waiting for
     * confirmation that never comes is how a button springs back. */
    const next = ctlOn(el.dataset.ctl) ? 0 : 1;
    el.dataset.on = next ? "1" : "0";
    sendControl(el.dataset.ctl, next, buildStrips);
  });
  document.querySelectorAll("[data-narrow-row]").forEach((button) => {
    button.addEventListener("click", () => {
      const bus = button.dataset.narrowRow;
      setRowNarrow(bus, !(meterOpts.narrowRows || []).includes(bus));
    });
  });
  document.querySelectorAll("[data-order-reset]").forEach((button) => {
    button.addEventListener("click", () => saveStripOrder(button.dataset.orderReset, []));
  });
  wireStripMove(strips);
  applyRowWidths();
  applyGroupColours();
  strips.addEventListener("input", (event) => {
    const root = event.target.closest(".strip");
    if (!root) return;
    const id = Number(root.dataset.id);
    const key = root.dataset.key;
    const send = submixSendFor(state.channelsByKey.get(key));
    if (event.target.classList.contains("fader")) {
      const db = faderDb(Number(event.target.value));
      event.target.setAttribute("aria-valuetext", `${formatDB(db)} dB`);
      $(".strip-readout", root).textContent = formatDB(db);
      if (send) {
        if (!send.missing) send.level = db;
        queueWrite(key, `/api/totalmix/mix/${send.bus}/${send.source}/${send.destination}`,
          { value: db }, "Send");
      } else {
        queueWrite(key, `/api/totalmix/channel/${id}/level`, { value: db }, "Level");
      }
    } else if (event.target.closest(".strip-pan")) {
      const pan = Number(event.target.value);
      $(".strip-pan span", root).textContent = panLabel(pan);
      if (send) {
        if (!send.missing) send.pan = pan;
        queueWrite(key, "/api/totalmix/control",
          { address: `/mix/${send.bus}/${send.source}/${send.destination}/balpan`, value: pan }, "Pan");
      } else {
        queueWrite(key, `/api/totalmix/channel/${id}/pan`, { value: pan }, "Pan");
      }
    }
  });
  strips.addEventListener("click", (event) => {
    // Before the submix pick, or clicking the chip would also reroute the
    // desk on the way to opening a dialog.
    const edit = event.target.closest("button[data-edit]");
    if (edit) {
      event.stopPropagation();
      openChannelEditor(edit.closest(".strip").dataset.key, edit.dataset.edit);
      return;
    }
    const tab = event.target.closest("button[data-chanpage]");
    if (tab) {
      event.stopPropagation();
      editorPage = tab.dataset.chanpage;
      buildStrips();
      return;
    }
    const nudge = event.target.closest("button[data-chanmove]");
    if (nudge) {
      event.stopPropagation();
      const by = nudge.dataset.chanmove;
      const ch = state.channelsByKey.get(editorChannel);
      if (ch) nudgeStrip(ch, Number(by));
      // The panel was rebuilt under the button; keep the focus for the next press.
      $(`button[data-chanmove="${by}"]`)?.focus();
      return;
    }
    if (event.target.closest("button[data-chanclose]")) {
      event.stopPropagation();
      editorChannel = null;
      buildStrips();
      return;
    }
    // The ST badge: nothing on the wire says whether a named mono beside an
    // unused channel is a pair, so the user's own answer wins and is kept.
    const pair = event.target.closest("button[data-pair]");
    if (pair) {
      event.stopPropagation();
      const ch = state.channelsByKey.get(pair.closest(".strip").dataset.key);
      if (ch) { togglePair(pairKey(ch)); buildStrips(); }
      return;
    }
    // A switch goes out as a raw OSC write, not through the channel REST
    // route, because those three verbs are mute, solo and fader and these
    // are a different set per channel. It is applied optimistically for the
    // usual reason: TotalMix does not echo a write back to its author.
    const toggle = event.target.closest("button[data-toggle]");
    if (toggle) {
      event.stopPropagation();
      const next = toggle.dataset.on === "1" ? 0 : 1;
      toggle.dataset.on = next ? "1" : "";
      // The redraw is the strips' own value writer. This passed `false`,
      // and sendControl calls it: every switch threw "redraw is not a
      // function" after the write had gone out.
      sendControl(toggle.dataset.toggle, next, updateStripValues);
      // Phase is stored per side, and one button on the strip means both.
      const half = toggle.dataset.toggle.match(/^\/(\w+)\/(\d+)\/phase$/);
      if (half && ctlOn(`/${half[1]}/${half[2]}/stereo`)) {
        sendControl(`/${half[1]}/${Number(half[2]) + 1}/phase`, next, false);
      }
      return;
    }
    const width = event.target.closest("button[data-strip-width]");
    if (width) { toggleStripWidth(width.closest(".strip").dataset.key); return; }
    const button = event.target.closest("button[data-control]");
    if (!button) {
      // Letting go of a fader or a knob is not a click on the strip.
      if (event.target.closest(".fader, .strip-pan input, .knob input")) return;
      // Anywhere else on an output strip picks it as the submix. Clicking
      // the chosen one again clears the selection.
      const strip = event.target.closest(".strip");
      if (strip && strip.dataset.bus === "output" && strip.dataset.submixable !== "0") {
        const index = state.channelsByKey.get(strip.dataset.key)?.index;
        if (index !== undefined) selectSubmix(index);
      }
      return;
    }
    const root = button.closest(".strip");
    const id = Number(root.dataset.id);
    const control = button.dataset.control;
    /* Cue is exclusive: one output at a time, held in a single
     * control-room address rather than a switch per channel. Clicking
     * the cued output clears it, the way clicking the chosen submix
     * clears that. */
    if (control === "cue") {
      const here = Number(button.dataset.cue);
      const next = ctlValue("/controlroom/cuechan") === here ? -1 : here;
      sendControl("/controlroom/cuechan", next, buildStrips);
      return;
    }
    /* The state is read from the channel, not from the button's class.
     * The class was toggled here and the channel left alone, so the next
     * frame wrote the old value back onto the button and the click after
     * that sent the same value again - a mute that only ever went one way.
     * The channel takes the write optimistically, as the server's does,
     * and the pending mark stops a frame built before it from undoing it. */
    const ch = state.channelsByKey.get(root.dataset.key);
    /* Solo on a source strip is a property of the *send*, not of the
     * channel.
     *
     * There is no /input/N/solo or /playback/N/solo anywhere in a live
     * mirror - the only solo addresses are the 4205
     * /mix/{in,pb}/{src}/{dst}/solo, one per matrix cell. So soloing a
     * source means soloing it into the submix you are looking at,
     * which is the same rule the fader already follows: with a submix
     * chosen the fader writes that send, and without one it writes the
     * main destination's. Routing the channel endpoint instead wrote
     * an address the desk does not have.
     *
     * An output keeps the channel path - it has no send to solo, and
     * its second button is CUE anyway. */
    const send = control === "solo" && ch ? soloAddress(ch) : null;
    if (send) {
      sendControl(send, ctlOn(send) ? 0 : 1, updateStripValues);
      return;
    }
    const current = ch ? Boolean(ch[control]) : button.classList.contains("is-on");
    const next = !current;
    if (ch) ch[control] = next;
    if (ch) {
      const lit = setStripSwitch(button, ch, control);
      if (control === "mute") root.classList.toggle("is-muted", lit);
    }
    const mark = `${root.dataset.key}:${control}`;
    state.pending.set(mark, undefined);
    post(`/api/totalmix/channel/${id}/${control}`, { value: next }, control)
      .catch(() => { if (ch) ch[control] = current; })
      .finally(() => { state.pending.delete(mark); updateStripValues(); });
  });

  /* The level source is a device setting, not a display one, so it does not
   * live in meterOpts with the rest of the sheet: it changes what TotalMix
   * puts on the wire for every client, and it needs the API key. It was a
   * config value only, which meant editing config.yaml and restarting to
   * switch between peak and RMS. */
  /* Double-click a strip name to rename it, the way TotalMix and oscmix both
   * do. The input replaces the name rather than sitting beside it, because a
   * 62px strip has no room for both.
   *
   * The trap is the rebuild: buildStrips() replaces every strip's markup
   * whenever the channel set or filter changes, and a level message can
   * create a channel at any moment - so an edit in progress was destroyed
   * mid-keystroke, which reads as the field refusing to accept typing.
   * renamingKey holds the rebuild off, the same way a fader being dragged
   * holds off a value write.
   */
  strips.addEventListener("dblclick", (event) => {
    const name = event.target.closest(".strip-name");
    if (!name || !state.canWrite) return;
    const strip = name.closest(".strip");
    const ch = state.channelsByKey.get(strip.dataset.key);
    if (!ch) return;
    startRename(name, ch);
  });

  wireChannelEditor();

  for (const button of $$("#meter-filter button")) {
    button.addEventListener("click", () => {
      state.meterBus = button.dataset.bus;
      for (const b of $$("#meter-filter button")) b.classList.toggle("is-active", b === button);
      state.dirty.bridge = true;
    });
  }
  // The Meters tab and the home page carry the same three settings, so they
  // share one applier and each mirrors the other's control.
  const applyFloor = (value) => {
    if (meterOpts.floorPerFace) {
      meterOpts.floorBy = { ...meterOpts.floorBy, [state.meterStyle]: Number(value) };
    } else {
      state.meterFloor = Number(value);
    }
    meterOpts.floor = Number(value);
    state.dirty.bridge = state.dirty.strips = state.dirty.overview = true;
    // The printed scale is baked into the markup, so the strips are rebuilt.
    buildStrips();
    $("#overview-meters")._keys = "";
    signalCache.signature = "";
    showFloor(value);
    saveMeterOpts();
  };
  const applyPeakHold = (on) => {
    state.peakHold = on;
    state.dirty.bridge = state.dirty.overview = true;
    for (const id of ["#peak-hold", "#overview-peak-hold", "#opt-peak-hold"]) {
      const node = $(id);
      if (node && node.checked !== on) node.checked = on;
    }
  };

  /* The settings sheet.
   *
   * Floor and peak hold appear both in the panel header and here, so each
   * writes through the same applier and mirrors the other - a setting that
   * reads differently in two places is worse than one that is hard to find. */
  const applyMeterOpts = ({ rebuild = true } = {}) => {
    // Geometry and scale both change, so nothing cached survives.
    invalidateWidths();
    dorroughTickCache.lo = null;
    signalCache.signature = "";
    const host = $("#overview-meters");
    if (host) host._keys = "";
    state.dirty.overview = state.dirty.bridge = state.dirty.strips = true;
    if (rebuild) buildStrips();
    saveMeterOpts();
  };

  const syncOptForm = () => {
    const hs = $("#opt-hold-source");
    if (hs) hs.value = meterOpts.holdSource === "local" ? "local" : "device";
    const hsNote = $("#opt-hold-source-note");
    if (hsNote) {
      hsNote.textContent = meterOpts.holdSource === "local"
        ? "Peaks are held here, using Hold time below."
        : holdFeedLive()
          ? "Using TotalMix's held peaks now. TotalMix sets how long they hold and how fast they fall."
          : "No peak hold feed from TotalMix, so peaks are held here. To use TotalMix's, " +
            "turn on a second OSC remote with Peak Hold ticked and point it at RMEdiy.";
    }
    const set = (id, value) => { const n = $(id); if (n) n.value = String(value); };
    const check = (id, on) => { const n = $(id); if (n) n.checked = !!on; };
    set("#opt-orientation", meterOpts.orientation);
    set("#opt-columns", meterOpts.columns);
    set("#opt-reference", meterOpts.reference);
    set("#opt-hold-ms", meterOpts.holdMs);
    set("#opt-floor", activeFloor());
    check("#opt-floor-per-face", meterOpts.floorPerFace);
    set("#opt-lfe-trim", meterOpts.lfeTrim);
    set("#opt-face", surroundState.style);
    set("#surround-lfe-trim", meterOpts.lfeTrim);
    check("#opt-stereo", meterOpts.stereo);
    set("#opt-peak-attack", meterOpts.peakAttackMs);
    set("#opt-peak-release", meterOpts.peakReleaseDbS);
    set("#opt-avg-tau", meterOpts.avgTauMs);
    set("#opt-vu-tau", meterOpts.vuTauMs);
    set("#opt-peak-fall", meterOpts.peakFallDbS);
    const preset = $("#opt-ballistics-preset");
    if (preset) {
      const nameNow = ballisticPresetName();
      // "Custom" is a readout, not a choice: it is disabled in the markup and
      // only ever selected by this.
      preset.value = nameNow;
    }
    const hold = $("#opt-active-hold");
    if (hold) hold.value = String(meterOpts.activeHold ?? 8);
    const pf = $("#opt-paint-fps");
    if (pf) pf.value = String(meterOpts.paintFps ?? 60);
    for (const [id, k] of [["#opt-delay-digital", "delayDigital"], ["#opt-delay-analogue", "delayAnalogue"],
                           ["#opt-delay-dorrough", "delayDorrough"]]) {
      const el = $(id);
      if (el) el.value = String(meterOpts[k] ?? 0);
    }
    const hc = $("#opt-hold-colour");
    if (hc) hc.value = String(meterOpts.holdColour ?? "peak");
    const dg = $("#opt-dorrough-gap");
    if (dg) dg.value = String(meterOpts.dorroughGap ?? 5);
    const dm = $("#opt-dorrough-mode");
    if (dm) dm.value = meterOpts.dorroughMode;
    check("#opt-auto-scale", meterOpts.autoScale);
    check("#opt-peak-hold", state.peakHold);
    check("#opt-readout", meterOpts.readout);
    // Auto scale owns the floor while it is on, so the manual control says so
    // rather than sitting there looking live and doing nothing.
    for (const id of ["#opt-floor", "#overview-scale", "#meter-scale", "#surround-scale"]) {
      const n = $(id);
      if (!n) continue;
      n.disabled = meterOpts.autoScale;
      n.title = "";
      n.dataset.held = "";
    }
  };

  // The markup carries the defaults, so every mirrored control has to be
  // moved onto the loaded value once at startup - otherwise a saved -90 dB
  // floor is in effect while all three selects read -60.
  applyFloor(state.meterFloor);
  applyPeakHold(state.peakHold);
  syncOptForm();

  const signalHost = $("#overview-meters");
  if (signalHost) {
    // Delegated, because the rows are rebuilt whenever the visible set
    // changes and a listener bound to a row would go with it.
    signalHost.addEventListener("click", (event) => {
      const badge = event.target.closest?.(".lvl-st[data-pair]");
      if (badge) togglePair(badge.dataset.pair);
    });
  }

  const sheet = $("#meter-settings");
  const openSheet = $("#meter-settings-open");
  if (sheet && openSheet) {
    const openTheSheet = guard("Meter settings", () => {
      // Proof the click arrived. Without this a dead button is ambiguous:
      // an unbound listener, a covered element and a throw inside the
      // handler all look identical from the server.
      syncOptForm();
      // showModal() throws InvalidStateError if the dialog is already open,
      // which would otherwise leave the button permanently dead.
      if (sheet.open) sheet.close();
      sheet.showModal();
      if (!sheet.open) {
        throw new Error("the dialog did not open - <dialog> unsupported or display suppressed");
      }
    });
    openSheet.addEventListener("click", openTheSheet);
    // Every view that shows meters opens the same sheet. There is one set of
    // display settings - floor, LFE trim, peak hold, ballistics - because a
    // dash card showing the same channels as the home page has to read the
    // same way, and a setting that differs per page is a setting nobody can
    // find twice.
    const dashGear = $("#dash-meter-opts");
    if (dashGear) dashGear.addEventListener("click", openTheSheet);

    const bindSelect = (id, apply) => {
      const node = $(id);
      if (node) node.addEventListener("change", () => { apply(node.value); syncOptForm(); });
    };
    const bindCheck = (id, apply) => {
      const node = $(id);
      if (node) node.addEventListener("change", () => { apply(node.checked); syncOptForm(); });
    };

    bindSelect("#opt-face", (v) => { setMeterStyle(v); });
    bindSelect("#opt-orientation", (v) => {
      meterOpts.orientation = v === "vertical" ? "vertical" : "horizontal";
      applyMeterOpts();
    });
    bindSelect("#opt-columns", (v) => {
      meterOpts.columns = Math.max(0, Number(v) || 0);
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-reference", (v) => {
      meterOpts.reference = Number(v) || -18;
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-hold-ms", (v) => {
      meterOpts.holdMs = Math.max(100, Number(v) || PEAK_HOLD_MS_DEFAULT);
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-active-hold", (v) => {
      meterOpts.activeHold = Math.max(0, Number(v) || 0);
      // The cached Active list is keyed on the hold, so it re-filters on
      // the next tick rather than keeping the set the old hold produced.
      signalCache.signature = "";
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-hold-colour", (v) => {
      meterOpts.holdColour = String(v || "peak");
      applyMeterOpts({ rebuild: false });
    });
    for (const [id, k] of [["#opt-delay-digital", "delayDigital"], ["#opt-delay-analogue", "delayAnalogue"],
                           ["#opt-delay-dorrough", "delayDorrough"]]) {
      bindSelect(id, (v) => {
        meterOpts[k] = Math.max(0, Number(v) || 0);
        applyMeterOpts({ rebuild: false });
      });
    }
    bindSelect("#opt-hold-source", (v) => {
      meterOpts.holdSource = v === "local" ? "local" : "device";
      applyMeterOpts({ rebuild: false });
      syncOptForm();
    });
    bindSelect("#opt-dorrough-mode", (v) => {
      meterOpts.dorroughMode = ["level", "fine"].includes(v) ? v : "loudness";
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-dorrough-gap", (v) => {
      meterOpts.dorroughGap = Math.max(0, Math.min(DORROUGH_GAP_MAX, Number(v) || 0));
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-paint-fps", (v) => {
      meterOpts.paintFps = Math.max(1, Number(v) || 60);
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-floor", (v) => applyFloor(v));
    bindCheck("#opt-floor-per-face", (on) => {
      meterOpts.floorPerFace = on;
      // Turning it on seeds each face from the shared value, so nothing jumps
      // at the moment of the switch; turning it off hands the face that is
      // showing back to the shared floor, which is the value on screen.
      if (on) {
        const shared = Math.abs(state.meterFloor || 60);
        meterOpts.floorBy = { digital: shared, analogue: shared, dorrough: shared };
      } else {
        state.meterFloor = activeFloor();
      }
      showFloor(activeFloor());
      applyMeterOpts();
    });
    bindCheck("#opt-auto-scale", (on) => {
      meterOpts.autoScale = on;
      // Re-choose immediately rather than at the next recheck tick, so the
      // scale moves while the user is looking at the control they just hit.
      autoScaleState.at = -1e9;
      applyMeterOpts();
    });
    bindCheck("#opt-peak-hold", (on) => { applyPeakHold(on); saveMeterOpts(); });
    bindCheck("#opt-readout", (on) => { meterOpts.readout = on; applyMeterOpts({ rebuild: false }); });
    bindCheck("#opt-stereo", (on) => {
      meterOpts.stereo = on;
      pairCache.signature = "";
      applyMeterOpts({ rebuild: false });
    });
    for (const id of ["#opt-lfe-trim", "#surround-lfe-trim"]) {
      bindSelect(id, (v) => {
        meterOpts.lfeTrim = Math.max(0, Number(v) || 0);
        applyMeterOpts({ rebuild: false });
      });
    }
    const BALLISTIC_FIELDS = {
      "#opt-peak-attack": "peakAttackMs",
      "#opt-peak-release": "peakReleaseDbS",
      "#opt-avg-tau": "avgTauMs",
      "#opt-vu-tau": "vuTauMs",
      "#opt-peak-fall": "peakFallDbS",
    };
    for (const [id, key] of Object.entries(BALLISTIC_FIELDS)) {
      bindSelect(id, (v) => {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) meterOpts[key] = n;
        applyMeterOpts({ rebuild: false });
      });
    }
    bindSelect("#opt-ballistics-preset", (v) => {
      const preset = BALLISTIC_PRESETS[v];
      if (preset) Object.assign(meterOpts, preset);
      applyMeterOpts({ rebuild: false });
    });

    // The surround view carries its own copy of the floor and the gear, so
    // the scale can be changed without leaving the page it applies to.
    bindSelect("#surround-scale", (v) => applyFloor(v));
    const surroundGear = $("#surround-settings-open");
    if (surroundGear) {
      surroundGear.addEventListener("click", openTheSheet);
    }

    // Reported once at boot so "the button does nothing" can be told apart
    // from "the button is 4px wide behind an overflow".
    setTimeout(() => {
      try {
        const r = openSheet.getBoundingClientRect();
        const cs = getComputedStyle(openSheet);
        const atPoint = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        reportError("wiring",
          `gear w=${Math.round(r.width)} h=${Math.round(r.height)} ` +
          `x=${Math.round(r.left)} y=${Math.round(r.top)} ` +
          `display=${cs.display} visibility=${cs.visibility} pointer=${cs.pointerEvents} ` +
          `topmost=${atPoint ? (atPoint.id || atPoint.className || atPoint.tagName) : "none"} ` +
          `dialog=${!!sheet} tag=${sheet && sheet.tagName} ` +
          `showModal=${!!(sheet && sheet.showModal)}`);
      } catch (err) { reportError("wiring", `probe failed: ${err && err.message}`); }
    }, 1200);

    const reset = $("#opt-reset");
    if (reset) {
      reset.addEventListener("click", () => {
        Object.assign(meterOpts, {
          orientation: "horizontal", autoScale: false, activeHold: 8, paintFps: 60, delayDigital: 60, delayAnalogue: 100, delayDorrough: 100, dorroughGap: 5, dorroughMode: "level", holdSource: "device", holdColour: "peak", reference: -18,
          holdMs: PEAK_HOLD_MS_DEFAULT, columns: 0, readout: true,
          stereo: true, pairOverrides: {}, lfeTrim: 10, foldedRows: [],
          ...BALLISTIC_DEFAULTS,
        });
        pairCache.signature = "";
        applyFloor(60);
        applyPeakHold(true);
        autoScaleState.at = -1e9;
        applyMeterOpts();
        syncOptForm();
      });
    }
  }

  $("#meter-scale").addEventListener("change", (e) => applyFloor(e.target.value));
  $("#overview-scale")?.addEventListener("change", (e) => applyFloor(e.target.value));
  $("#overview-peak-hold")?.addEventListener("change", (e) => applyPeakHold(e.target.checked));
  for (const button of $$("#overview-style button")) {
    button.addEventListener("click", () => setMeterStyle(button.dataset.style));
  }
  $("#peak-hold").addEventListener("change", (e) => applyPeakHold(e.target.checked));
  $("#hide-idle").addEventListener("change", (e) => { state.hideIdle = e.target.checked; state.dirty.bridge = true; });
  $("#reset-peaks").addEventListener("click", () => {
    displayedLevels.clear();
    state.peaks.clear();
    state.dirty.bridge = state.dirty.strips = true;
  });

  wireMonitor();

  $("#logout-button").addEventListener("click", async () => {
    try {
      await post("/auth/logout", {}, "Sign out");
      await loadIdentity();
      notify("Signed out");
    } catch { /* reported */ }
  });

  $("#scan-madi").addEventListener("click", async () => {
    $("#madi-note").textContent = "scanning MIDI ports for MADI devices...";
    try {
      const scan = await post("/api/midi/madi/scan", {}, "MADI scan");
      state.madi = scan;
      $("#madi-note").textContent = `${scan.detail} (${scan.duration}) · scanned: ${(scan.scanned || []).join(", ") || "nothing"}`;
      await loadDevices();
    } catch (err) { $("#madi-note").textContent = err.message; }
  });

  for (const button of $$("#signal-filter button")) {
    button.addEventListener("click", () => {
      state.signalBus = button.dataset.bus;
      for (const b of $$("#signal-filter button")) b.classList.toggle("is-active", b === button);
      $("#overview-meters")._keys = "";
      signalCache.signature = "";
      state.dirty.overview = true;
    });
  }
  $("#signal-reset").addEventListener("click", () => {
    overCounts.clear();
    state.peaks.clear();
    state.dirty.overview = true;
  });

  $("#device-back").addEventListener("click", () => switchView("overview"));
  $("#device-refresh").addEventListener("click", async () => {
    const device = (state.devices || []).find((d) => d.id === state.deviceId);
    if (device?.kind === "madi") {
      $("#device-title").textContent = "re-querying the MIDI bus...";
      try { state.madi = await post("/api/midi/madi/scan", {}, "MADI scan"); } catch { /* reported */ }
    }
    await loadDevices();
    renderDevice();
  });

  $("#refresh-adi").addEventListener("click", loadADI);

  $("#rgb-sync-toggle").addEventListener("click", async () => {
    const next = !$("#rgb-sync-toggle").classList.contains("is-on");
    try {
      const result = await post("/api/adi/metercolor/sync", { enabled: next }, "Meter sync");
      renderMeterSync(result.sync);
      notify(`Meter colour sync ${next ? "on" : "off"}`);
    } catch { /* reported */ }
  });
  $("#rgb-sample").addEventListener("click", async () => {
    try {
      const result = await post("/api/adi/metercolor/sync", { sample: true }, "Sample");
      renderMeterSync(result.sync);
    } catch { /* reported */ }
  });

  $("#osc-filter").addEventListener("input", renderControls);
  $("#osc-unmatched").addEventListener("change", renderControls);
  $("#osc-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const address = $("#osc-address").value.trim();
    const text = $("#osc-value").value.trim();
    const value = text === "" ? null : Number.isNaN(Number(text)) ? text : Number(text);
    try {
      await post("/api/totalmix/control", { address, value }, "OSC");
      logOSC(`-> ${address} ${value}`);
    } catch (err) { logOSC(`!! ${address} ${err.message}`); }
  });

  wireDash();
  wireDashDrag();

  $("#setup-form").addEventListener("submit", saveConfig);
  $("#reload-config").addEventListener("click", loadConfig);
  $("#discover-adi").addEventListener("click", async () => {
    $("#discover-note").textContent = "probing...";
    try {
      const result = await post("/api/adi/discover", {}, "Detect");
      const found = result.discovery;
      if (!found?.found) { $("#discover-note").textContent = found?.detail || "nothing found"; return; }
      $("#discover-note").textContent = `${found.model} via ${found.method}`;
      await loadMIDIPorts();
      notify(`Detected ${found.model}`);
    } catch (err) { $("#discover-note").textContent = err.message; }
  });

  wireEQDrag();
  window.addEventListener("resize", () => { state.dirty.bridge = state.dirty.eq = true; });

  /* The socket rail's anchor depends on where the page is scrolled to,
     so it is recomputed on scroll - coalesced to a frame, because a
     scroll fires far faster than anything needs to move. */
  let railQueued = false;
  const nudgeRail = () => {
    if (railQueued) return;
    railQueued = true;
    requestAnimationFrame(() => { railQueued = false; positionRigRail(); });
  };
  window.addEventListener("scroll", nudgeRail, { passive: true });
  window.addEventListener("resize", nudgeRail);
}

/* ---------------------------------------------------------------- boot */

/* Who are we, and may we change anything? The console stays fully readable
 * either way; read-only just takes the controls out of service. */
async function loadIdentity() {
  try {
    const me = await request("/api/auth/me");
    state.identity = me.identity;
    state.canWrite = Boolean(me.can_write);

    const box = $("#identity");
    box.hidden = false;
    box.dataset.role = me.identity?.role || "anonymous";
    // "Required for writes" is wrong for someone who can already write
    // without one. Kept where a key is stored, so it can still be changed.
    const keyField = $(".field--key");
    if (keyField) keyField.hidden = me.identity?.role === "admin" && !$("#api-key").value;
    $("#identity-role").textContent = me.identity?.role || "anon";
    // Prefer a human name over the account id. An OIDC "sub" is an opaque
    // UUID, and a chip reading 7611c454-5892-4cf1-9094-a2a2167a75dd tells
    // nobody who they are signed in as. Fall back through name -> user ->
    // email so something readable always wins if the provider sent one.
    const who = me.identity?.name || me.identity?.user || me.identity?.email;
    const userEl = $("#identity-user");
    userEl.textContent = who || (me.mode === "apikey" ? "api key" : "not signed in");
    // Keep the full identity reachable without putting it on screen.
    userEl.title = [me.identity?.user, me.identity?.email,
      (me.identity?.groups || []).length ? `groups: ${me.identity.groups.join(", ")}` : ""]
      .filter(Boolean).join("\n") || "";

    // A signed-in user with no groups is the signature of a provider that
    // did not send the groups claim, not of someone who has been denied
    // anything - and it reads identically on screen. Say which it is.
    const noGroups = me.identity?.authenticated && me.identity?.via === "oidc" &&
      !(me.identity?.groups || []).length;
    if (noGroups) {
      userEl.title = (userEl.title ? userEl.title + "\n\n" : "") +
        "The provider sent no groups claim, so no admin group could match. " +
        "Check the client's claims policy includes groups.";
    }
    box.dataset.nogroups = noGroups ? "1" : "0";
    $("#login-link").hidden = !(me.login_url && !me.identity?.authenticated);
    if (me.login_url) $("#login-link").href = `${me.login_url}?return=${encodeURIComponent(location.pathname)}`;
    $("#logout-button").hidden = !(me.identity?.authenticated && me.identity?.via === "oidc");

    document.body.dataset.readonly = me.can_write ? "0" : "1";
  } catch {
    // An older server without the endpoint: assume the API key path.
    state.canWrite = true;
    document.body.dataset.readonly = "0";
  }
}

async function loadDevices() {
  try {
    const payload = await request("/api/devices");
    state.devices = payload.devices || [];
    renderStatus();
  } catch { /* the rail falls back to empty */ }
}

async function loadMADI() {
  try {
    state.madi = await request("/api/midi/madi");
  } catch { /* optional */ }
}

/* The MIDI port list, for the UFX+'s HOST lamp.
 *
 * HOST means a host is attached over USB. Lighting it from "TotalMix is
 * answering" is never a false positive - nothing else can produce that
 * feed - but it is a false negative the moment TotalMix is closed: the
 * cable is still in, the panel's lamp is still lit, and ours goes dark.
 *
 * The driver enumerating the unit's four MIDI ports is the direct read.
 * Windows only lists them while the interface is attached and the driver
 * has claimed it, which is exactly what the lamp is about, and it stays
 * true with TotalMix shut. */
async function loadMIDIPortList() {
  try {
    const ports = await request("/api/midi/ports");
    state.midiPorts = []
      .concat(ports.inputs || [], ports.outputs || [])
      .map((p) => String(p.name || ""));
  } catch { /* optional: the lamp falls back to the TotalMix feed */ }
}

/* Whether the driver is enumerating this model's own MIDI ports. */
function midiPortsPresent(match) {
  return (state.midiPorts || []).some((n) => match.test(n));
}

async function loadADI() {
  try {
    const [model, status] = await Promise.all([
      request("/api/adi/model"),
      request("/api/adi/status"),
    ]);
    state.adiModel = model;
    state.adiStatus = status || {};
    buildADISections();
    buildADIGroups();
    buildEQSelectors();
    buildEQControls();
    updateMonitor();
    buildMeterColours();
    markMeterColour();
    renderDeviceQuick();
  } catch (err) { notify(`ADI-2: ${err.message}`, "error"); }
}

async function boot() {
  // Before wire(), so the controls it binds start on the saved values.
  loadMeterOpts();
  state.hideSilent = $("#hide-silent").checked = Boolean(meterOpts.mixerHideSilent);
  $("#hide-silent-loops").hidden = !state.hideSilent;
  const loops = $("#hide-silent-loops input");
  if (loops) loops.checked = Boolean(meterOpts.mixerSilentLoops);
  $("#mixer-feeds").value = meterOpts.mixerFeeds;
  restoreSurroundPage();
  loadDash();
  buildBoardBar();
  // ?embed=1 is the form a Home Assistant webpage card points at: the page
  // without its header or tabs, so the card shows meters rather than
  // chrome.
  if (new URLSearchParams(location.search).get("embed") === "1") {
    document.body.dataset.embed = "1";
  }
  state.meterFloor = meterOpts.floor;
  state.peakHold = meterOpts.peakHold;
  wire();
  // A scrollbar appearing narrows the page without a window resize.
  watchSize($("main"));
  switchView(viewFromHash() || "overview");
  connect();
  requestAnimationFrame(frame);
  // The screen picker is about screen capture, not the ADI-2. It used to be
  // set up inside loadADI, so it never appeared when that request failed and
  // it re-registered every listener each time the model reloaded.
  initRegionPicker();
  loadDisplays();
  initSurround();
  try {
    const [status, channels] = await Promise.all([
      request("/api/status"),
      request("/api/totalmix/channels").catch(() => []),
    ]);
    state.status = status;
    setChannels(channels || []);
    renderStatus();
  } catch (err) { notify(`Cannot reach RMEdiator: ${err.message}`, "error"); }
  await loadIdentity();
  await loadADI();
  await Promise.allSettled([loadMADI(), loadMIDIPortList(),
    request("/img/panels.json").then(useRigPanels)]);
  await loadDevices();
  try { state.controls = await request("/api/totalmix/controls"); } catch { /* optional */ }
  try {
    const sends = await request("/api/totalmix/sends");
    state.sends = sends.sends || [];
    state.mainDestination = sends.main_destination;
    buildSubmixOptions();
  } catch { /* optional */ }
  renderStatus();
}

boot();
