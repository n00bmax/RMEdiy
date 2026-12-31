/* Checks that a meter face paints inside the cell it was given.
 *
 * "The drawings in the surround thingy overlap" is a geometry bug, and
 * eyeballing a canvas does not localise it: every primitive lands on one
 * shared bitmap, so a dial that reaches past its cell looks exactly like a
 * neighbour drawn too wide. This records the bounding box of every drawing
 * call a face makes and compares it with the cell rectangle, which says
 * which face, at which size, by how many pixels, and in which direction.
 *
 * It also checks the two collisions that are inside a single cell and so
 * would pass a pure bounds test: the name label sitting on top of the dial
 * arc, and the left and right header texts running into each other.
 */
import { source as src } from "./lib/console-source.mjs";
import { tokenColour, makeStyle, makeElement } from "./lib/sandbox.mjs";
import vm from "node:vm";


/* A context that records extents instead of rasterising.
 *
 * Text is modelled rather than measured: measureText on a real canvas knows
 * the font, here 0.6 em a character is close enough for a monospace face to
 * catch a label that overhangs by a word, which is the failure that matters.
 */
function recorder() {
  const marks = [];
  let path = null, last = [0, 0];
  const state = { font: "10px monospace", textAlign: "start", textBaseline: "alphabetic", lineWidth: 1 };
  const stack = [];
  /* The px size, not the first number in the string. A font of
  // "600 10px ui-monospace" parsed with parseFloat gives 600, so every
  // text measured under a weighted font came out sixty times too wide -
  // which reads as a label escaping its cell by two thousand pixels, a
  // fault in the stub reported as a fault in the face. */
  const fontPx = () => {
    const m = /([\d.]+)px/.exec(state.font || "");
    return m ? parseFloat(m[1]) : 10;
  };

  const note = (kind, x0, y0, x1, y1) => {
    if ([x0, y0, x1, y1].some((v) => !Number.isFinite(v))) return;
    marks.push({ kind, fill: ctx.fillStyle, alpha: ctx.globalAlpha,
      x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) });
  };
  const grow = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    last = [x, y];
    if (!path) path = { x0: x, y0: y, x1: x, y1: y };
    else {
      path.x0 = Math.min(path.x0, x); path.y0 = Math.min(path.y0, y);
      path.x1 = Math.max(path.x1, x); path.y1 = Math.max(path.y1, y);
    }
  };

  const ctx = {
    canvas: { width: 1200, height: 900 },
    get font() { return state.font; }, set font(v) { state.font = v; },
    get textAlign() { return state.textAlign; }, set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; }, set textBaseline(v) { state.textBaseline = v; },
    get lineWidth() { return state.lineWidth; }, set lineWidth(v) { state.lineWidth = v; },
    fillStyle: "", strokeStyle: "", globalAlpha: 1,
    save() { stack.push({ ...state }); },
    restore() { Object.assign(state, stack.pop() || state); },
    translate() {}, rotate() {}, scale() {}, setTransform() {}, clip() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: (t) => ({ width: String(t).length * fontPx() * 0.6 }),
    clearRect() {},
    fillRect(x, y, w, h) { note("fillRect", x, y, x + w, y + h); },
    strokeRect(x, y, w, h) { note("strokeRect", x, y, x + w, y + h); },
    beginPath() { path = null; },
    closePath() {},
    moveTo(x, y) { grow(x, y); },
    lineTo(x, y) { grow(x, y); },
    // Rectangles added to a path, which is how the Dorrough fills a whole
    // band of segments in one call. Recorded the same way a fillRect is,
    // or a batched face would report no marks at all and pass every check
    // by drawing nothing the harness can see.
    rect(x, y, w, h) { grow(x, y); grow(x + w, y + h); },
    roundRect(x, y, w, h) { grow(x, y); grow(x + w, y + h); },
    arc(cx, cy, r, a0, a1) {
      // Sample the swept arc rather than its whole circle, so a 120 degree
      // dial is not reported as a full disc.
      const steps = 24;
      for (let i = 0; i <= steps; i += 1) {
        const a = a0 + ((a1 - a0) * i) / steps;
        grow(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      }
    },
    quadraticCurveTo(ax, ay, x, y) {
      const from = last;
      for (let i = 1; i <= 12; i += 1) {
        const k = i / 12, m = 1 - k;
        grow(m * m * from[0] + 2 * m * k * ax + k * k * x, m * m * from[1] + 2 * m * k * ay + k * k * y);
      }
    },
    ellipse(cx, cy, rx, ry, turn, a0, a1) {
      for (let i = 0; i <= 24; i += 1) {
        const a = a0 + ((a1 - a0) * i) / 24;
        grow(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
      }
    },
    stroke() { if (path) note("stroke", path.x0 - state.lineWidth, path.y0 - state.lineWidth, path.x1 + state.lineWidth, path.y1 + state.lineWidth); },
    fill() { if (path) note("fill", path.x0, path.y0, path.x1, path.y1); },
    fillText(text, x, y) {
      const w = String(text).length * fontPx() * 0.6;
      const h = fontPx();
      let x0 = x;
      if (state.textAlign === "center") x0 = x - w / 2;
      else if (state.textAlign === "right" || state.textAlign === "end") x0 = x - w;
      let y0 = y - h * 0.8;
      if (state.textBaseline === "middle") y0 = y - h / 2;
      else if (state.textBaseline === "top") y0 = y;
      marks.push({ kind: "text", text: String(text), x0, y0, x1: x0 + w, y1: y0 + h });
    },
    strokeText(t, x, y) { ctx.fillText(t, x, y); },
  };
  return { ctx, marks };
}

const stubNode = () => makeElement();

const sandbox = {
  URLSearchParams,
  URL,
  console, performance, Math, Date, JSON, Object, Array, Number, String, Map, Set,
  requestAnimationFrame: () => 0,
  setInterval: () => 0, clearInterval: () => {},
  setTimeout: () => 0, clearTimeout: () => {},
  WebSocket: function () { this.addEventListener = () => {}; this.readyState = 0; },
  CSS: { escape: (v) => v },
  location: { protocol: "http:", host: "localhost", hash: "" },
  /* Each token its own colour, through the shared resolver.
   *
   * This stub returned "" for every custom property, so theme() filled
   * its whole map with the "#888" fallback and every colour in every
   * face came out identical. Any check that asks "is this mark drawn in
   * a different colour from the one beside it" was therefore vacuously
   * false, which is how a held peak that was never drawn at all passed
   * for years. It is the shared helper and not a third copy because
   * that is how the two stubs came to disagree in the first place. */
  getComputedStyle: () => ({ getPropertyValue: tokenColour }),
  addEventListener: () => {},
  navigator: {}, localStorage: { getItem: () => null, setItem: () => {} },
  fetch: () => Promise.resolve({ ok: true, json: async () => ({}) }),
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.document = {
  documentElement: { dataset: {}, style: makeStyle() },
  querySelector: () => stubNode(),
  querySelectorAll: () => [],
  addEventListener: () => {},
  createElement: () => stubNode(),
  body: stubNode(),
};
vm.createContext(sandbox);
vm.runInContext(
  src + "\n;globalThis.__api = { drawFace, drawMonitorPair, surroundState, resolveLevel, meterGrid, meterOpts, state, holdColour, UPRIGHT_MIN_H, DIAL_MIN_H };",
  sandbox,
  { filename: "app.js" },
);
const api = sandbox.__api;
if (typeof api.drawFace !== "function") {
  console.error("layout-check: app.js does not export drawFace");
  process.exit(1);
}

const speaker = (key, label) => ({
  key, label, present: true, db: -8, raw: -5, level: -8,
});

/* The cells are derived, not listed.
 *
 * They used to be a hand-written table of shapes that looked plausible, which
 * drifts from the real grid the moment the layout changes - and did: a cell
 * the table still tested had become unreachable while a shape the grid really
 * produced was never tried. meterGrid() is the one calculator both walls use,
 * so the check asks it what the cells are at a range of panel widths and
 * channel counts, and tests those. A new face or a new orientation is covered
 * without touching this file.
 */
const PANELS = [320, 480, 640, 900, 1280, 2560];
const COUNTS = [1, 2, 4, 6, 8, 12];
/* The ADI-8 QS's ladder is in here even though no user can choose it.
 * It is a face, it paints into a shared bitmap like every other one, and
 * a mark escaping its cell looks exactly the same whether the face was
 * picked from a menu or forced by the hardware it represents. */
const STYLES = ["digital", "analogue", "dorrough", "adi8qs", "adi8qs-bar", "adi8qs-dial"];
const ORIENTATIONS = ["horizontal", "vertical"];
const TOLERANCE = 0.5;        // half a pixel of rounding is not an overlap
const failures = [];
let checked = 0;

// A single scale between the main L/R lanes. The number of LEDs is set
// by the floor, while their aspect ratio follows the available width.
const originalFloor = api.state.meterFloor;
for (const width of [280, 390, 640, 840, 1100]) {
  for (const floor of [40, 60, 90]) {
    api.state.meterFloor = floor;
    const { ctx, marks } = recorder();
    const canvas = { style: {}, getContext: () => ctx };
    api.drawMonitorPair(canvas, width, [speaker("out/0", "L"), speaker("out/1", "R")], 1000);
    const leds = marks.filter(m => m.kind === "fillRect" && m.y1 - m.y0 >= 10 && m.x1 - m.x0 < width / 2);
    if (leds.length !== 2 * (floor + 1) || new Set(leds.map(m => m.y0)).size !== 2 ||
        leds.some(m => m.y1 - m.y0 <= m.x1 - m.x0)) {
      failures.push(`main pair at ${width}px / -${floor}: incorrect LED geometry`);
    }
    if (marks.some(m => m.x0 < 0 || m.x1 > width || m.y0 < 0 || m.y1 > canvas.height)) {
      failures.push(`main pair at ${width}px / -${floor}: mark outside canvas`);
    }
    checked++;
  }
}
api.state.meterFloor = originalFloor;

function cellsFor(style, pairs) {
  const seen = new Map();
  for (const width of PANELS) {
    for (const count of COUNTS) {
      const g = api.meterGrid(width, count, style, pairs);
      // Round to the pixel: two panel widths often land on the same cell, and
      // there is no point drawing it twice.
      const w = Math.round(g.cellW);
      const h = Math.round(g.cellH);
      const key = `${w}x${h}`;
      if (!seen.has(key)) seen.set(key, { label: `${g.cols}-up @${width}`, w, h });
      // A short dash card squeezes an upright cell to UPRIGHT_MIN_H, so
      // that shape is reachable and has to be drawn cleanly too.
      if (api.meterOpts.orientation === "vertical" && (style === "digital" || style === "dorrough")) {
        const short = `${w}x${api.UPRIGHT_MIN_H}`;
        if (!seen.has(short)) seen.set(short, { label: `${g.cols}-up @${width} squeezed`, w, h: api.UPRIGHT_MIN_H });
      }
      if (style === "analogue") {
        const low = `${w}x${api.DIAL_MIN_H}`;
        if (!seen.has(low)) seen.set(low, { label: `${g.cols}-up @${width} squeezed`, w, h: api.DIAL_MIN_H });
      }
    }
  }
  return [...seen.values()];
}

/* An upright meter stops widening. One Main Out across a 2,560px dash
 * came out as a single upright Dorrough 2,500px wide - a slab, not a
 * meter - because nothing capped the cell when there were fewer cells
 * than room. A horizontal strip is meant to run the width, so only the
 * upright faces are held to it. */
api.meterOpts.orientation = "vertical";
for (const style of ["digital", "dorrough"]) {
  for (const count of [1, 2]) {
    const g = api.meterGrid(2560, count, style);
    // The horizontal cell's height is the upright cell's width.
    api.meterOpts.orientation = "horizontal";
    const lying = api.meterGrid(2560, count, style);
    api.meterOpts.orientation = "vertical";
    // Transposed: no wider than the strip is tall (the digital bar needs
    // its 46), and as tall as the strip's natural length.
    const limit = style === "digital" ? 46 : lying.cellH;
    const long = style === "digital" ? 240 : 260;
    if (g.cellW > limit + 0.5 || Math.abs(g.cellH - long) > 0.5) {
      failures.push(`upright ${style}: ${count} cell(s) on a 2560px panel are ` +
        `${Math.round(g.cellW)}x${Math.round(g.cellH)}, want at most ${limit}x${long}`);
    }
  }
}

for (const orientation of ORIENTATIONS) {
  api.meterOpts.orientation = orientation;
  for (const style of STYLES) {
  for (const dial of style === "analogue" ? ["theme", "studio", "vu"] : ["studio"]) {
  api.meterOpts.vuDial = dial;
  if (style === "adi8qs-bar" && orientation === "vertical") continue;   // upright it is the ladder
  // A pair has its own cell size and, on a Dorrough, a scale between its bars;
  // a mixed wall draws a single channel in a pair's cell.
  const paired = style === "dorrough" || style === "analogue";
  for (const dots of paired ? [false, true] : [false]) {
  api.meterOpts.phaseDots = dots;
  for (const [cells, pair, mode] of style === "dorrough"
    ? [[false, false, "loudness"], [true, true, "loudness"], [true, false, "loudness"], [true, true, "fine"], [false, false, "fine"]]
    : [[false, false, "loudness"]]) {
  api.meterOpts.dorroughMode = mode;
  for (const cell of cellsFor(style === "adi8qs-dial" ? "analogue" : style, cells)) {   // the converter's dial stands among needles
    checked += 1;
    const { ctx, marks } = recorder();
    const x = 40;            // a non-zero origin catches absolute coordinates
    const y = 25;
    if (dots) {
      api.state.channelsByKey = new Map([["out/0", { name: "Front L" }], ["out/1", { name: "Front R" }]]);
      api.state.status = { ...api.state.status, audio: { built: true, enabled: true, channels: ["out/0", "out/1"], problem: "" } };
    }
    api.drawFace(ctx, x, y, cell.w, cell.h, { ...speaker("out/0", "Front L"),
      ...(dots ? { lean: 3, phase: 0.5 } : {}),
      ...(pair ? { sides: [speaker("out/0", "L"), speaker("out/1", "R")] } : {}) }, 1000, style);

    for (const m of marks) {
      const over = [
        m.x0 < x - TOLERANCE ? `${(x - m.x0).toFixed(1)}px left` : null,
        m.y0 < y - TOLERANCE ? `${(y - m.y0).toFixed(1)}px above` : null,
        m.x1 > x + cell.w + TOLERANCE ? `${(m.x1 - x - cell.w).toFixed(1)}px right` : null,
        m.y1 > y + cell.h + TOLERANCE ? `${(m.y1 - y - cell.h).toFixed(1)}px below` : null,
      ].filter(Boolean);
      if (over.length) {
        failures.push(
          `${style}/${orientation} @ ${cell.label} (${cell.w}x${cell.h}): ${m.kind}` +
          `${m.text ? ` "${m.text}"` : ""} escapes the cell ${over.join(", ")}`,
        );
      }
    }

    // The label must not sit on the dial, the bar or the LED row.
    const labels = marks.filter((m) => m.kind === "text" && m.text === "Front L");
    const art = marks.filter((m) => m.kind !== "text");
    for (const label of labels) {
      for (const a of art) {
        // The panel backing and its border legitimately sit under everything.
        if (a.kind === "fillRect" || a.kind === "strokeRect") continue;
        // So does the frame of a dial, which has round corners.
        if (a.kind === "fill" && a.x1 - a.x0 > cell.w * 0.85 && a.y1 - a.y0 > cell.h * 0.85) continue;
        const hit = label.x0 < a.x1 - TOLERANCE && label.x1 > a.x0 + TOLERANCE
                 && label.y0 < a.y1 - TOLERANCE && label.y1 > a.y0 + TOLERANCE;
        if (hit) {
          failures.push(
            `${style}/${orientation} @ ${cell.label}: the "${a.kind}" artwork runs under the channel label`,
          );
          break;
        }
      }
    }

    // Two header texts in one row must not collide.
    const texts = marks.filter((m) => m.kind === "text");
    for (let i = 0; i < texts.length; i += 1) {
      for (let j = i + 1; j < texts.length; j += 1) {
        const a = texts[i];
        const b = texts[j];
        const hit = a.x0 < b.x1 - TOLERANCE && a.x1 > b.x0 + TOLERANCE
                 && a.y0 < b.y1 - TOLERANCE && a.y1 > b.y0 + TOLERANCE;
        if (hit) {
          failures.push(
            `${style}/${orientation} @ ${cell.label}: text "${a.text}" overlaps text "${b.text}"`,
          );
        }
      }
    }
  }
  }
  }
  }
  }
}
api.meterOpts.vuDial = "studio";
api.meterOpts.phaseDots = false;
api.meterOpts.dorroughMode = "loudness";
api.meterOpts.orientation = "horizontal";

/* Both Dorrough orientations have to draw the held maximum, and a mono
 * channel has to get it as surely as a stereo pair does.
 *
 * The two faces each built their own per-lane values by hand and drifted:
 * the horizontal one left `hold` out of its mono lane, so the white
 * marker was never drawn and what was on screen was the live peak in its
 * band colour - indistinguishable from a peak hold that is working and
 * sitting on the peak. Nothing threw and no other check compares one
 * orientation against the other. */
{
  /* Asserted by difference rather than against a colour value: the face
   * resolves its colours through theme() and the check would otherwise be
   * comparing two different resolutions of the same token and failing on
   * the string. With peak hold off the face must not paint anything the
   * same face paints with it on. */
  const holdCases = [
    ["mono", { key: "out/0", label: "Mono", present: true, db: -30, dbTrue: -30, raw: -24, peak: -24 }],
    ["stereo", { key: "out/0", label: "Pair", present: true, db: -30, dbTrue: -30, raw: -24, peak: -24,
      sides: [
        { key: "out/0", side: "L", present: true, db: -30, dbTrue: -30, raw: -24, peak: -24 },
        { key: "out/1", side: "R", present: true, db: -32, dbTrue: -32, raw: -26, peak: -26 },
      ] }],
  ];
  const was = api.state.peakHold;
  const fillsAfterDecay = (speaker, on, tag) => {
    api.state.peakHold = on;
    // The hold has to be charged by a loud frame and then left behind by
    // a quiet one, which is the only moment it is a separate mark.
    const warm = recorder();
    api.drawFace(warm.ctx, 0, 0, 260, 120, { ...speaker, key: `${speaker.key}:${tag}` }, 1000, "dorrough");
    const quiet = { ...speaker, key: `${speaker.key}:${tag}`, db: -50, dbTrue: -50, raw: -48, peak: -48,
      sides: speaker.sides && speaker.sides.map((o) => ({ ...o, db: -50, dbTrue: -50, raw: -48, peak: -48 })) };
    const rec = recorder();
    api.drawFace(rec.ctx, 0, 0, 260, 120, quiet, 1400, "dorrough");
    return new Set(rec.marks.map((m) => m.fill));
  };
  for (const [what, speaker] of holdCases) {
    for (const orientation of ["horizontal", "vertical"]) {
      api.meterOpts.orientation = orientation;
      const tag = `${what}-${orientation}`;
      const on = fillsAfterDecay(speaker, true, `${tag}-on`);
      const off = fillsAfterDecay(speaker, false, `${tag}-off`);
      const extra = [...on].filter((c) => !off.has(c));
      if (!extra.length) {
        failures.push(`dorrough ${orientation} ${what}: peak hold draws nothing the same face does not draw with hold off, so the held maximum has no mark of its own`);
      }
    }
  }
  api.state.peakHold = was;
  api.meterOpts.orientation = "horizontal";
}

if (failures.length) {
  console.error("layout check FAILED\n");
  for (const f of [...new Set(failures)]) console.error("  " + f);
  console.error(`\n${new Set(failures).size} distinct problems`);
  process.exit(1);
}
console.log(`layout check passed: ${checked} face/cell combinations, every mark inside its cell`);
