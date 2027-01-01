/* What the page knows, and the display choices kept in this browser. */
const $ = (q, root = document) => root.querySelector(q);
const $$ = (q, root = document) => Array.from(root.querySelectorAll(q));
const MIN_DB = -65;
/* A meter without a reading. Below any level a device sends: -65 is the end of a
 * fader, and as a level it is a reading like any other. */
const NO_LEVEL = -200;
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
  /* The control room block: null follows TotalMix's assignments, a list is the user's own. */
  dock: null, dockOff: false, dockNarrow: false,
  favourites: [], pinned: [], channelColours: {}, mixerFavourites: false,
  mixerMatrix: false, matrixUnused: false,
  alarmDb: "",               // the level watched on every channel; "" is none
  alarms: {},                // one channel's own: key -> dB as text, or "off"
  alarmTell: "list",         // list | page | browser
  meterLabels: {},           // key -> the name shown on the meters
  historyMinutes: 10,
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
  submix: -1,               // the output chosen last, for the next time the page opens
  mixerMeters: "both",       // peak | rms | both, for the bars on the strips
  trimAll: false,            // every input and playback fader moves all its open sends
  trimmed: [],               // or only these channels'
  mixerBalance: true,        // which side of a pair is louder, under its two figures
  mouseWheel: true,          // the wheel moves the fader or pan under the pointer
  doubleClick: true,         // a double click sets a fader to 0 dB
  mixerPoint: "post",        // post | pre: after or before low cut, EQ and dynamics
  meterPoint: "post",        // the same for every other meter
  /* Which rail blocks are folded shut, by id. */
  railShut: [],
  railOrder: [],             // the blocks of the mixer's right-hand column
  railOpen: [],              // parts of a rail block that start closed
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
  dorroughMode: "loudness",
  phaseLinks: {},        // channel -> its other side for the phase, "" for none; else by name
  balanceMarks: true,    // which side of a pair is louder, on the VU and the Dorrough
  extraFigures: "auto",  // figures in the height a card leaves empty: auto | on | off
  speakerColours: {},    // speaker set -> its colour in the monitor control
  phaseDots: false,      // the correlation of a pair as a dot; it opens an audio stream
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
  vuDial: "studio",          // the needle meter: "studio" (dBFS), "vu" (-20 to +3) or "theme"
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
  mixerFollows: false,       // the mixer shows the mix of the speakers chosen last
  peakHold: true,            // mirrors state.peakHold
  stereo: true,              // pair channels and show dual meters
  pairOverrides: {},         // "bus/index" -> "stereo" | "mono"
  /* layout -> { speakerId: "bus/index" }. Empty means derive positionally
     from First channel, which is what every version before this did. */
  surroundPatch: {},
  /* The Surround page's own layout, bus and first channel. They lived only
   * in memory, so every reload - and the console reloads itself after every
   * rebuild - put a page set to 7.1 back on 5.1. */
  signalHide: [],            // devices left out of the active signals
  surroundLayout: "5.1",
  surroundBus: "out",
  surroundBase: 0,
  scopeFit: true,            // its scale follows the level
  scopeTrail: true,          // and where it was in the last six seconds
  scopeDot: true,            // the surround scope's dot, where the levels lean
  scopeOverall: false,       // a red circle at the level of all speakers together
  lfeTrim: 10,               // dB added to the LFE before it is displayed
  foldedRows: [],            // mixer rows collapsed to their header

  /* Ballistics. These were five constants scattered across the file, which
   * made "the meters feel slow" an argument rather than a setting. The
   * defaults are the measured ones documented below; changing them changes
   * what tools/ballistics-check.mjs measures, which is the point. */
  peakAttackMs: 12,          // digital rise, near-instant
  peakReleaseDbS: 48,        // digital fall, dB per second
  avgTauMs: 120,             // Dorrough average, dB-domain
  vuTauMs: 65,               // a VU shows 99% of a tone after 300 ms, which is this time constant
  peakFallDbS: 22,           // how fast a held peak slides once the hold ends
  balanceSeen: true,         // saved since the balance was turned on for everybody once
  vuTimes: 2,                // saved with the VU times of the presets as they are now
};
const BALLISTIC_KEYS = ["peakAttackMs", "peakReleaseDbS", "avgTauMs", "vuTauMs", "peakFallDbS"];
const BALLISTIC_DEFAULTS = { peakAttackMs: 12, peakReleaseDbS: 48, avgTauMs: 120, vuTauMs: 65, peakFallDbS: 22 };
/* Three named points on the same curve, so "make it quicker" is one click
 * rather than five numbers the user has to reason about together. */
const BALLISTIC_PRESETS = {
  fast:     { peakAttackMs: 5,  peakReleaseDbS: 90, avgTauMs: 60,  vuTauMs: 40,  peakFallDbS: 40 },
  standard: { ...BALLISTIC_DEFAULTS },
  slow:     { peakAttackMs: 30, peakReleaseDbS: 20, avgTauMs: 300, vuTauMs: 150, peakFallDbS: 10 },
  // How a broadcaster's peak meter falls, after IEC 60268-10. Its slow rise, which hides
  // the shortest peaks, is not copied: the levels are true peaks already.
  din:      { ...BALLISTIC_DEFAULTS, peakAttackMs: 5, peakReleaseDbS: 11.8, peakFallDbS: 10 },   // type I: 20 dB in 1.7 s
  ebu:      { ...BALLISTIC_DEFAULTS, peakAttackMs: 5, peakReleaseDbS: 8.6, peakFallDbS: 10 },    // type II: 24 dB in 2.8 s
};
/* The VU time of the presets until v0.7.0, when 300 ms was taken for the time constant.
 * A saved preset stays that preset. A time somebody picked alone is left as it is. */
const OLD_VU_TAU = { fast: 150, standard: 300, slow: 600 };
function correctVUTime(opts) {
  for (const [name, preset] of Object.entries(BALLISTIC_PRESETS)) {
    if (BALLISTIC_KEYS.every((k) => opts[k] === (k === "vuTauMs" ? OLD_VU_TAU[name] : preset[k]))) opts.vuTauMs = preset.vuTauMs;
  }
}
function ballisticPresetName() {
  for (const [name, preset] of Object.entries(BALLISTIC_PRESETS)) {
    if (BALLISTIC_KEYS.every((k) => meterOpts[k] === preset[k])) return name;
  }
  return "custom";
}
function loadMeterOpts() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(METER_OPTS_KEY) || "null"); } catch { /* private mode */ }
  takeMeterOpts(saved);
  if (saved && saved.vuTimes === undefined) correctVUTime(meterOpts);
  if (saved && saved.balanceSeen === undefined) meterOpts.balanceMarks = true;
}

/* Only what this build knows, and of the right type: another build may have saved it. */
function takeMeterOpts(saved) {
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
  set("#surround-base", surroundState.base + 1);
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
function wireSettingsSync(redraw) {
  window.addEventListener("storage", (event) => {
    if (event.key !== METER_OPTS_KEY || !event.newValue) return;
    if (Date.now() - meterOptsWroteAt < 150) return;
    let next;
    try { next = JSON.parse(event.newValue); } catch { return; }
    if (!next || typeof next !== "object") return;
    takeMeterOpts(next);
    // The two with a header control are mirrored into state, as on load.
    if (next.floor !== undefined) state.meterFloor = Math.abs(next.floor);
    if (next.peakHold !== undefined) state.peakHold = !!next.peakHold;
    redraw();
    applyGroupColours();
    applyRowWidths();
    invalidateWidths();
    buildStrips();
    showStripMeters();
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
  devicesLoaded: false,
  meters: {},
  rms: {}, // [RMS, held peak] per channel, from TotalMix's Network Remote
  rmsAt: -1e9,
  peaks: new Map(),
  view: "overview",
  bus: "all",
  meterBus: "all",
  meterFloor: 60,
  overBoard: null,    // the Overview's own cards
  dashBoards: null,   // null = never chosen, so the default board applies
  dashId: null,
  meterStyle: "digital",
  signalBus: "active",
  submix: null,
  deviceId: null,
  // Rig view: the last MADI scan, and which side of the units to show.
  madi: null,
  network: [], // converters read over the network
  rigFace: "both",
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
