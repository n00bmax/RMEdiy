/* What can be placed: one definition for each card, used by the dashboards and the Overview. */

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
    opts: ["link", "surround", "face"],
    w: 4, h: 7,
    // Already resolved speakers rather than channels, so this source hands
    // its levels to the surround painter instead of the generic wall.
    // "Follow the page" is the surround page's face, which is what this
    // card showed before it had a choice of its own.
    painter: (now, canvas, o = {}) => {
      const face = o.face || surroundState.style;
      const levels = surroundResolved(now, face, surroundCardCfg(o));
      paintSurroundMeters(now, levels, canvas, face);
      paintExtra(canvas, o, now, () => surroundExtra(levels));
    },
    cells: () => [],
    empty: () => "No surround layout.",
  },
};
// The cells a source resolves to, by name. Exported in effect: anything that
// wants a wall asks for one of these rather than knowing how it is built.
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
    opts: [...(spec.opts || []), "extra"],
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
      paintExtra(canvas, o, now, () => wallExtra(cells, now));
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
      paintSurroundScope(now, surroundResolved(now, surroundState.style, surroundCardCfg(o)), canvas),
  },
  // The same rows the surround page draws, from the same function. This is
  // what an element being an element is supposed to mean: it was DOM bound
  // to one id, so it could only live on that page.
  balance: {
    name: "Channel difference", w: 4, h: 5, opts: ["link", "surround", "extra"],
    paint: (now, canvas, o = {}) => {
      const cfg = surroundCardCfg(o);
      const levels = surroundResolved(now, surroundState.style, cfg);
      paintBalance(now, levels, canvas, cfg ? cfg.layout : surroundState.layout);
      paintExtra(canvas, o, now, () => surroundExtra(levels));
    },
  },
  eq: {
    name: "EQ curve", w: 6, h: 6, opts: ["chan", "extra"],
    paint: (now, canvas, o) => {
      const ch = (state.channels || []).find((c) => c.key === o.chan);
      if (!ch) {
        dashPlaceholder(canvas, o.chan
          ? `Channel ${o.chan} is not on this device.`
          : "No channel chosen yet - open Options.");
        return;
      }
      const prefix = chanPrefix(ch);
      const bands = tmixBands(prefix, 3);
      if (!bands.length) {
        dashPlaceholder(canvas, `${ch.name || ch.key} has no EQ.`);
        return;
      }
      dashPlaceholder(canvas, null);
      const height = Math.max(120, hostHeight(canvas, 150));
      drawEQCurve(canvas, bands, { compact: true, height, range: 20,
        enabled: ctlOn(`${prefix}/eq/enable`), lowCut: lowCutOf(prefix), behind: spectrumBehind(ch, now) });
      spareOf.set(canvas, height - 150);   // what is above that the curve can do without
      paintExtra(canvas, o, now, () => eqExtra(prefix, bands));
    },
  },
  spectrum: {
    name: "Spectrum", w: 6, h: 7, opts: ["measured", "reference"],
    mount: (host, o) => mountSpectrum(host, o),
  },
  curve: {
    name: "Spectrum analyser", w: 8, h: 9, opts: ["measured", "curve"],
    mount: (host, o) => mountCurve(host, o),
  },
  spectrogram: {
    name: "Spectrogram", w: 6, h: 6, o: { minutes: "1" }, opts: ["measured", "minutes", "resolution"],
    paint: (now, canvas, o) => (o?.res === "bands" ? paintSpectrogram : paintFineSpectrogram)(now, canvas, o),
  },
  analyser: {
    name: "Analyser", w: 8, h: 8, opts: ["cell", "minutes"],
    paint: (now, canvas, o) => afterEffects(() => paintAnalyser(now, canvas, o)),
  },
  activity: {
    name: "Activity", w: 12, h: 9, opts: ["bus", "what", "minutes", "chans"],
    mount: (host, o) => mountActivity(host, o),
  },
  stereo: {
    name: "Stereo balance", w: 4, h: 6, opts: ["pair", "range", "minutes"],
    mount: (host, o) => mountStereoBalance(host, o),
  },
  global: {
    name: "Global level meter", w: 12, h: 6, opts: [],
    paint: (now, canvas) => paintGlobalMeter(now, canvas),
  },
  highest: {
    name: "Highest levels", w: 4, h: 7, opts: ["bus"],
    mount: (host, o) => mountHighest(host, o),
  },
  diagram: {
    name: "Block diagram", w: 12, h: 10, opts: ["diagram"],
    mount: (host, o) => mountDiagramCard(host, o),
  },
  path: {
    name: "Signal path", w: 6, h: 8, opts: ["path"],
    mount: (host, o) => mountPath(host, o),
  },
  phase: {
    name: "Phase", w: 4, h: 8, opts: ["measuredpair", "axes", "corners"],
    paint: (now, canvas, o) => paintPhase(canvas, o),
  },
  loudness: {
    name: "Loudness", w: 6, h: 6, opts: ["chans"],
    mount: (host, o) => mountLoudness(host, o),
  },
  ...DASH_CONTROLS,
  note: {
    name: "Note", w: 4, h: 3, opts: ["text"],
    html: (o) => `<p class="dash-note-body">${esc(o.text || "Open Options to write something here.")}</p>`,
  },
};
/* A channel list is stored as keys, so it survives a reorder of the desk,
 * and resolved in the order the user chose rather than the order the device
 * reports - the point of picking them by hand is deciding the order. */
function dashChannels(keys) {
  if (!keys) return [];
  const list = String(keys).split(",").filter(Boolean);
  const byKey = new Map(allChannels().map((c) => [c.key, c]));
  return list.map((k) => byKey.get(k)).filter(Boolean);
}
// The dash's name for the registry. Same object, not a copy.
const DASH_ELEMENTS = ELEMENTS;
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
