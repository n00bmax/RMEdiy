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
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync("web_static/app.js", "utf8");

/* A context that records extents instead of rasterising.
 *
 * Text is modelled rather than measured: measureText on a real canvas knows
 * the font, here 0.6 em a character is close enough for a monospace face to
 * catch a label that overhangs by a word, which is the failure that matters.
 */
function recorder() {
  const marks = [];
  let path = null;
  const state = { font: "10px monospace", textAlign: "start", textBaseline: "alphabetic", lineWidth: 1 };
  const stack = [];
  const fontPx = () => parseFloat(state.font) || 10;

  const note = (kind, x0, y0, x1, y1) => {
    if ([x0, y0, x1, y1].some((v) => !Number.isFinite(v))) return;
    marks.push({ kind, x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) });
  };
  const grow = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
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

const stubNode = () => ({
  addEventListener: () => {}, removeEventListener: () => {},
  classList: { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false },
  dataset: {}, style: {}, value: "", checked: false, textContent: "", innerHTML: "",
  hidden: false, querySelector: () => stubNode(), querySelectorAll: () => [],
  appendChild: () => {}, getContext: () => null,
  getBoundingClientRect: () => ({ width: 0, height: 0, left: 0, top: 0 }),
  parentElement: null, previousElementSibling: null, nextElementSibling: null,
});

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
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  addEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
  fetch: () => Promise.resolve({ ok: true, json: async () => ({}) }),
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.document = {
  documentElement: { dataset: {}, style: {} },
  querySelector: () => stubNode(),
  querySelectorAll: () => [],
  addEventListener: () => {},
  createElement: () => stubNode(),
  body: stubNode(),
};
vm.createContext(sandbox);
vm.runInContext(
  src + "\n;globalThis.__api = { drawFace, surroundState, resolveLevel, meterGrid, meterOpts };",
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
const PANELS = [320, 480, 640, 900, 1280];
const COUNTS = [1, 2, 4, 6, 8, 12];
const STYLES = ["digital", "analogue", "dorrough"];
const ORIENTATIONS = ["horizontal", "vertical"];
const TOLERANCE = 0.5;        // half a pixel of rounding is not an overlap
const failures = [];
let checked = 0;

function cellsFor(style) {
  const seen = new Map();
  for (const width of PANELS) {
    for (const count of COUNTS) {
      const g = api.meterGrid(width, count, style);
      // Round to the pixel: two panel widths often land on the same cell, and
      // there is no point drawing it twice.
      const w = Math.round(g.cellW);
      const h = Math.round(g.cellH);
      const key = `${w}x${h}`;
      if (!seen.has(key)) seen.set(key, { label: `${g.cols}-up @${width}`, w, h });
    }
  }
  return [...seen.values()];
}

for (const orientation of ORIENTATIONS) {
  api.meterOpts.orientation = orientation;
  for (const style of STYLES) {
  for (const cell of cellsFor(style)) {
    checked += 1;
    const { ctx, marks } = recorder();
    const x = 40;            // a non-zero origin catches absolute coordinates
    const y = 25;
    api.drawFace(ctx, x, y, cell.w, cell.h, speaker("out/0", "Front L"), 1000, style);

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
api.meterOpts.orientation = "horizontal";

if (failures.length) {
  console.error("layout check FAILED\n");
  for (const f of [...new Set(failures)]) console.error("  " + f);
  console.error(`\n${new Set(failures).size} distinct problems`);
  process.exit(1);
}
console.log(`layout check passed: ${checked} face/cell combinations, every mark inside its cell`);
