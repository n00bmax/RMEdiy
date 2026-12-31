/* The Dash page: boards, cards, their options, dragging. */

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
      paintSurroundMeters(now, surroundResolved(now, face, surroundCardCfg(o)), canvas, face);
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
      paintSurroundScope(now, surroundResolved(now, surroundState.style, surroundCardCfg(o)), canvas),
  },
  // The same rows the surround page draws, from the same function. This is
  // what an element being an element is supposed to mean: it was DOM bound
  // to one id, so it could only live on that page.
  balance: {
    name: "Channel difference", w: 4, h: 5, opts: ["link", "surround"],
    paint: (now, canvas, o = {}) => {
      const cfg = surroundCardCfg(o);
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
      const prefix = chanPrefix(ch);
      const bands = tmixBands(prefix, 3);
      if (!bands.length) {
        dashPlaceholder(canvas, `${ch.name || ch.key} has no EQ.`);
        return;
      }
      dashPlaceholder(canvas, null);
      drawEQCurve(canvas, bands, { compact: true, height: 150, range: 20,
        enabled: ctlOn(`${prefix}/eq/enable`), lowCut: lowCutOf(prefix), behind: spectrumBehind(ch, now) });
    },
  },
  spectrum: {
    name: "Spectrum", w: 6, h: 7, opts: ["measured", "reference"],
    mount: (host, o) => mountSpectrum(host, o),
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
  path: {
    name: "Signal path", w: 6, h: 8, opts: ["path"],
    mount: (host, o) => mountPath(host, o),
  },
  phase: {
    name: "Phase", w: 4, h: 8, opts: ["measuredpair"],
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
    o: over.o ?? { ...spec.o },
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
  // An embedded page shows the board of its link and has none of its own.
  if (isEmbedded()) return;
  try {
    localStorage.setItem("rmediy.dashboards",
      JSON.stringify({ active: state.dashId, list: dashBoards() }));
  } catch { /* private mode */ }
  /* A layout arriving in the URL is a starting point, not a permanent one.
   * Leaving ?panels= in the address bar meant the next reload read it again
   * and silently threw away whatever had been chosen since. */
  try {
    const url = new URL(location.href);
    if (url.searchParams.has("panels") || url.searchParams.has("dash")) {
      url.searchParams.delete("panels");
      url.searchParams.delete("dash");
      history.replaceState(null, "", url.toString());
    }
  } catch { /* no URL support */ }
}
/* The board of a link, beside the ones this browser has. Alone in the list, the
 * first change to it would have saved over all of them. */
function openLinkedBoard(made) {
  readSavedBoards();
  const own = state.dashBoards || [], same = (b) => b.name === made.name && JSON.stringify(b.items) === JSON.stringify(made.items);
  const known = own.find(same);
  state.dashBoards = known ? own : [...own, made];
  state.dashId = (known || made).id;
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
        openLinkedBoard(made);
        return;
      }
    }
    const panels = q.get("panels");
    if (panels !== null) {
      openLinkedBoard(newBoard("Shared", panels.split(",").filter(Boolean)));
      return;
    }
  } catch { /* a malformed link falls through to storage */ }
  readSavedBoards();
}
function readSavedBoards() {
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
const dashMounts = new Map();   // the cards that keep their own nodes, by place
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
  dashMounts.clear();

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
    const title = item.o.title || spec.name;
    const body = spec.mount ? `<div class="dash-body" data-dash-mount="${i}"></div>` : spec.html
      ? `<div class="dash-body">${spec.html(item.o)}</div>`
      : `<div class="dash-canvas"><canvas data-dash="${i}"></canvas></div>`;
    return `<section class="panel dash-card" draggable="false" data-i="${i}" data-t="${esc(item.t)}"` +
      `${spec.square ? ' data-square="1"' : ""}` +
      ` style="--x:${item.x + 1};--y:${item.y + 1};--w:${item.w};--h:${item.h}">` +
      `<h2 data-dash-grab="1">${esc(title)} <span class="hint" data-dash-sub="${i}">` +
        `${esc(dashSubText(item))}</span></h2>` +
      `<div class="dash-tools">` +
        `<button class="chip" data-dash-act="opts">Options</button>` +
        `<button class="chip danger" data-dash-act="remove" title="Remove">&times;</button>` +
      `</div>${body}` +
      `<span class="dash-grip" data-dash-resize="1" title="Drag to resize"></span>` +
      `</section>`;
  }).join("");

  for (const host of $$("#dash-grid [data-dash-mount]")) {
    const i = Number(host.dataset.dashMount);
    dashMounts.set(i, DASH_ELEMENTS[items[i].t].mount(host, items[i].o));
  }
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
    const pair = item.t === "phase" && phaseCells().find((cell) => cell.key === item.o.chan);
    if (pair || ch) bits.push(pair ? pair.label : ch.name || ch.key);
  } else if (["spectrum", "spectrogram", "phase"].includes(item.t)) bits.push(measuredName(item.t));
  else if (["analyser", "stereo"].includes(item.t)) bits.push(pastCell(item.o)?.label);
  if (["spectrum", "spectrogram", "phase"].includes(item.t)) {
    const cell = measuredCell(item.o, item.t === "phase" ? phaseCells() : audioCells(), item.t), at = cell && measuredElsewhere(cell.keys);
    if (at) bits.push(`measured on ${at}`);
  }
  if (DASH_ELEMENTS[item.t].opts.includes("minutes")) bits.push(`${pastSeconds(item.o) / 60} min`);
  const scope = linkedScope(item.o);
  if (scope) bits.push(`with ${scopeName(scope)}`);
  if (item.o.bus && item.o.bus !== "active") bits.push(item.o.bus);
  if (item.o.face) bits.push(item.o.face);
  return bits.filter(Boolean).join(" · ");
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
  for (const [i, update] of dashMounts) {
    if (textFrame || update.everyFrame) {
      try { update(now); } catch (err) { reportError("dash-paint", `${items[i]?.t}: ${err.message}`); }
    }
  }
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
 * for the same speakers. `src` and `from` do that in one step: a bus and its
 * first channel, after which nothing follows the page but the layout. Null
 * means nothing is set: draw the page's own. */
const SURROUND_SOURCES = [["in", "Hardware inputs", "input"], ["pb", "Software playback", "playback"], ["out", "Hardware outputs", "output"]];
function dashSurroundCfg(o = {}) {
  const src = SURROUND_SOURCES.some(([v]) => v === o.src) ? o.src : "";
  if (!o.lay && !o.spk && !src) return null;
  const layout = SURROUND_LAYOUTS[o.lay] ? o.lay : surroundState.layout;
  const patch = {};
  for (const pair of String(o.spk || "").split(",")) {
    const at = pair.indexOf(":");
    if (at > 0) patch[pair.slice(0, at)] = pair.slice(at + 1);
  }
  const from = Math.max(0, Number(o.from) || 0);
  return { layout, patch, src, from, sig: `${layout}|${o.spk || ""}|${src}${src ? from : ""}` };
}
/* The meters and the difference rows can take their speakers from a scope on the
 * same dashboard, so each group is set up once. A scope gets its id when it is
 * offered. A card whose scope was removed goes back to its own settings. */
function dashScopes() {
  return (dashBoard().items || []).filter((item) => item.t === "scope");
}
function scopeId(item) {
  item.o ||= {};
  item.o.id ||= `s${Math.random().toString(36).slice(2, 8)}`;
  return item.o.id;
}
function scopeName(item) {
  if (item.o?.title) return item.o.title;
  const scopes = dashScopes();
  const n = scopes.findIndex((s) => s === item || (s.o?.id && s.o.id === item.o?.id));
  return scopes.length > 1 ? `Surround scope ${n + 1}` : "Surround scope";
}
function linkedScope(o) {
  return o.link ? dashScopes().find((item) => item.o?.id === o.link) : undefined;
}
function surroundCardCfg(o = {}) {
  return dashSurroundCfg(linkedScope(o)?.o || o);
}
function scopeLinkField(o) {
  const scopes = dashScopes();
  if (!scopes.length) return "";
  const linked = linkedScope(o);
  return `<label class="field"><span>Speakers</span><select data-dopt="link"><option value="">Set here</option>`
    + scopes.map((item) => `<option value="${esc(scopeId(item))}"${item === linked ? " selected" : ""}>Same as ${esc(scopeName(item))}</option>`).join("")
    + "</select></label>";
}
function surroundCardField(o) {
  if (linkedScope(o)) return '<p class="hint">Layout and channels come from that scope and change with it.</p>';
  const cfg = dashSurroundCfg(o) || { layout: surroundState.layout, patch: {} };
  const layouts = Object.keys(SURROUND_LAYOUTS);
  const list = allChannels();
  const nameOf = (key) => state.channelsByKey.get(key)?.name || key;
  let html = `<label class="field"><span>Layout</span><select data-dopt="lay">` +
    `<option value="">Follow the page (${esc(surroundState.layout)})</option>` +
    layouts.map((l) => `<option value="${l}"${o.lay === l ? " selected" : ""}>${esc(l)}</option>`).join("") +
    `</select></label>`;
  html += `<label class="field"><span>Channels</span><select data-dopt="src"><option value="">Follow the Surround page</option>`
    + SURROUND_SOURCES.map(([v, n]) => `<option value="${v}"${cfg.src === v ? " selected" : ""}>${n}</option>`).join("") + "</select></label>";
  if (cfg.src) {
    const type = SURROUND_SOURCES.find(([v]) => v === cfg.src)[2];
    html += `<label class="field"><span>First channel</span><select data-dopt="from">`
      + list.filter((c) => c.type === type).map((c) => `<option value="${c.index}"${c.index === cfg.from ? " selected" : ""}>${esc(c.name || c.key)}</option>`).join("") + "</select></label>";
  }
  html += `<p class="hint">${cfg.src ? "The speakers take the channels from there on, in this order." : "Each speaker follows the Surround page."} Any speaker can have another channel.</p>`;
  surroundSpeakers(cfg).forEach((speaker, i) => {
    const own = cfg.patch[speaker.id] || "";
    const fallback = surroundKeyFor(speaker, i, { ...cfg, patch: null });
    html += `<label class="field"><span>${esc(speaker.label)}</span><select data-dspk="${esc(speaker.id)}">` +
      `<option value="">${cfg.src ? "In order" : "As the page"}: ${esc(nameOf(fallback))}</option>` +
      list.map((c) => `<option value="${esc(c.key)}"${own === c.key ? " selected" : ""}>` +
        `${esc(c.name || c.key)}</option>`).join("") +
      `</select></label>`;
  });
  return html;
}
function dashOptField(kind, item) {
  const o = item.o;
  if (kind === "target") return dashTargetField(o);
  if (kind === "measured") return measuredField(o, audioCells());
  if (kind === "measuredpair") return measuredField(o, phaseCells());
  if (kind === "reference") return referenceField(o);
  if (kind === "minutes") return minutesField(o);
  if (kind === "resolution") {
    return `<label class="field"><span>Resolution</span><select data-dopt="res"><option value="">Fine, 48 steps an octave</option>`
      + `<option value="bands"${o.res === "bands" ? " selected" : ""}>31 bands, as in the Spectrum</option></select></label>`
      + `<p class="hint">Fine tells close bass notes apart. It listens to them for longer, so the bass at the right edge comes 0.7 s after the treble.</p>`;
  }
  if (kind === "cell") return cellField(o, false);
  if (kind === "pair") return cellField(o, true);
  if (kind === "range") return rangeField(o);
  if (kind === "what") return activityFields(o);
  if (kind === "path") return pathFields(o);
  if (kind === "link") return scopeLinkField(o);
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
    return `<div class="field"><span>Channels on this card` +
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
  $("#dash-card-title").textContent = spec.name;
  drawCardBody((item.t === "note" ? "" : `<label class="field"><span>Name</span><input type="text" data-dopt="title" maxlength="60"`
    + ` value="${esc(item.o.title || "")}" placeholder="${esc(spec.name)}"></label>`) + spec.opts.map((k) => dashOptField(k, item)).join(""));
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
  $("#dash-card-title").textContent = "Signal channels";
  drawSignalPicker();
  if (!sheet.open) sheet.showModal();
}
function drawSignalPicker() {
  const item = { t: "meters", o: { chans: meterOpts.signalChans || "" } };
  drawCardBody(`<p class="hint">Chosen channels are shown in this order. Choose none to ` +
    `go back to the bus filter.</p>` + dashOptField("chans", item));
}
/* Each tick redraws the list, which must not lose the search or the place. */
function drawCardBody(html) {
  const open = $("#dash-card-settings").open;
  const search = open ? $("#dash-chan-filter")?.value || "" : "";
  const scrolled = open ? $("#dash-card-body .dash-chans")?.scrollTop || 0 : 0;
  $("#dash-card-body").innerHTML = html;
  if (search && $("#dash-chan-filter")) {
    $("#dash-chan-filter").value = search;
    filterChanRows(search);
  }
  if (scrolled && $("#dash-card-body .dash-chans")) $("#dash-card-body .dash-chans").scrollTop = scrolled;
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
  wireDashPresent();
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
    const added = dashItem(button.dataset.dashAdd);
    // With one scope on the board, its speakers are the ones meant.
    const scopes = dashScopes();
    if (scopes.length === 1 && DASH_ELEMENTS[added.t].opts.includes("link")) added.o.link = scopeId(scopes[0]);
    dashBoard().items.push(added);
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
    if (event.target.dataset.dchan !== undefined) {
      if (pickTarget === "signal") drawSignalPicker();
      else openCardOptions(optsIndex);
    }
    // A new layout has different speakers, so their rows have to be redrawn.
    // Another bus numbers its channels anew.
    if (["lay", "src", "from", "link"].includes(event.target.dataset.dopt)) openCardOptions(optsIndex);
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
  $("#dash-rename")?.addEventListener("click", async () => {
    const board = dashBoard();
    const name = await askName("Rename this dashboard", board.name, "Rename");
    if (!name) return;
    board.name = name;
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
  $("#dash-delete")?.addEventListener("click", async () => {
    const list = dashBoards();
    if (list.length < 2) { notify("The last dashboard cannot be deleted", "warn"); return; }
    const board = dashBoard();
    if (!await askYes(`Delete "${board.name}"?`, "Delete", { danger: true })) return;
    state.dashBoards = dashBoards().filter((b) => b.id !== board.id);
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
