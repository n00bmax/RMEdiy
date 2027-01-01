/* What every canvas needs: measured widths, sharp pixels, theme colours, fitted text. */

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
  if (canvas.dataset.dash === undefined && canvas.dataset.fill === undefined) return fallback;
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
/* A file that keeps its own measurement or colour says here how to drop it. */
const measured = [];
const coloured = [];
function invalidateWidths() {
  for (const drop of measured) drop();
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
/* Whether a box is in view or close to it. A page can be far taller than the window, and
 * what nobody sees need not be drawn. Only for what just draws: a card that measures or
 * keeps a past has to go on. */
const outOfView = new WeakSet();
const viewWatch = typeof IntersectionObserver === "function"
  ? new IntersectionObserver((seen) => { for (const e of seen) { if (e.isIntersecting) outOfView.delete(e.target); else outOfView.add(e.target); } }, { rootMargin: "200px" })
  : null;
function inView(el) {
  if (!viewWatch || !el) return true;
  if (!el.dataset.viewWatched) {
    el.dataset.viewWatched = "1";
    viewWatch.observe(el);
  }
  return !outOfView.has(el);
}
/* The part of a tall or wide canvas that can be seen, in its own pixels, with some more on
 * every side so that scrolling never meets an empty place. */
const SEEN_MORE = 240;
const seenParts = new WeakMap();
let scrolledTimes = 0;
for (const kind of ["scroll", "resize"]) window.addEventListener(kind, () => { scrolledTimes += 1; }, { capture: true, passive: true });
function seenPart(canvas, now) {
  let part = seenParts.get(canvas);
  if (part && part.times === scrolledTimes && now - part.at < 250) return part;
  const box = canvas.getBoundingClientRect();
  part = { at: now, times: scrolledTimes, left: -box.left - SEEN_MORE, top: -box.top - SEEN_MORE,
    right: window.innerWidth - box.left + SEEN_MORE, bottom: window.innerHeight - box.top + SEEN_MORE };
  seenParts.set(canvas, part);
  return part;
}
/* Pixels of a canvas for one of the page. Where a computer cannot keep up, mostly one without
 * a graphics card, the canvases are drawn at one each, and the browser enlarges them. */
let plainDrawing = false;
const screenScale = () => { const dpr = window.devicePixelRatio || 1; return plainDrawing ? Math.min(dpr, 1) : dpr; };
function setPlainDrawing(on) {
  if (plainDrawing === on) return;
  plainDrawing = on;
  invalidateWidths();
}
/* What does not change from frame to frame is drawn once, in pixels of the screen, and then
 * copied. `draw` gets a context where the picture's corner is 0, 0. With `part` only that
 * piece of it is copied, to where it belongs. It says false where there are no pictures,
 * and the caller then draws the thing itself. */
const canPicture = () => typeof OffscreenCanvas !== "undefined";
const onPixel = (v) => { const dpr = screenScale(); return Math.round(v * dpr) / dpr; };
const pictures = new Map();
coloured.push(() => pictures.clear());
function drawPicture(ctx, name, x, y, w, h, draw, part) {
  if (!canPicture()) return false;
  const dpr = screenScale(), px = (v) => Math.round(v * dpr), pw = Math.max(1, Math.ceil(w * dpr - 0.01)), ph = Math.max(1, Math.ceil(h * dpr - 0.01));
  const id = `${name}|${pw}|${ph}|${dpr}`, fill = (on) => { on.setTransform(dpr, 0, 0, dpr, 0, 0); draw(on); };
  const from = part ? { x: clamp(px(part.x), 0, pw), y: clamp(px(part.y), 0, ph) } : { x: 0, y: 0, w: pw, h: ph };
  if (part) { from.w = clamp(px(part.x + part.w), 0, pw) - from.x; from.h = clamp(px(part.y + part.h), 0, ph) - from.y; }
  if (from.w < 1 || from.h < 1) return true;
  if (ctx.picture) { ctx.picture(id, px(x), px(y), pw, ph, fill, from); return true; }
  let kept = pictures.get(id);
  if (!kept) {
    if (pictures.size >= 160) pictures.delete(pictures.keys().next().value);
    kept = new OffscreenCanvas(pw, ph);
    fill(kept.getContext("2d"));
    if (kept.transferToImageBitmap) kept = kept.transferToImageBitmap();
    pictures.set(id, kept);
  }
  ctx.drawImage(kept, from.x, from.y, from.w, from.h, px(x) / dpr + from.x / dpr, px(y) / dpr + from.y / dpr, from.w / dpr, from.h / dpr);
  return true;
}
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
function hidpi(canvas, cssWidth, cssHeight, least = 0) {
  const dpr = Math.max(least, screenScale());
  const w = Math.max(1, Math.round(cssWidth));
  const h = Math.max(1, Math.round(cssHeight));
  // Whole pixels, or at 125% scaling the sizes never match and every frame
  // allocates the bitmap again.
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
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
  "--band-1", "--band-2", "--band-3", "--band-4", "--band-5", "--band-6", "--band-7", "--band-8", "--band-9",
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
  themeCache.lfeFill = `color-mix(in srgb, ${themeCache["--meter-mid"]} 32%, transparent)`;
  return themeCache;
}
function invalidateTheme() {
  themeCache = null;
  for (const drop of coloured) drop();
}
function cssVar(name, fallback) {
  const known = theme();
  if (known[name] === undefined) known[name] = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const value = known[name];
  return value && value !== "#888" ? value : fallback;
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
 * lay out numbers that never change. The figures of a full page are some thousands of
 * strings, and a limit under that empties the cache again and again. The cache is keyed by font as well
 * as string, so a theme or size change still measures afresh. */
const textWidthCache = new Map();
function textWidth(ctx, text) {
  const key = `${ctx.font}|${text}`;
  let w = textWidthCache.get(key);
  if (w === undefined) {
    w = ctx.measureText(text).width;
    if (textWidthCache.size > 6000) textWidthCache.clear();
    textWidthCache.set(key, w);
  }
  return w;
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
