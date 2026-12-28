/* Small helpers for text, numbers and page nodes. */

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
 * times a second is not readable anyway. The containment in mixer.css is the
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
/* Open a popover under a button, or at a point, and keep it inside the window. */
function openMenuAt(menu, at) {
  const box = at.getBoundingClientRect ? at.getBoundingClientRect() : { left: at.x, bottom: at.y - 4 };
  menu.showPopover();
  menu.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(box.bottom + 4, window.innerHeight - menu.offsetHeight - 8))}px`;
}
/* A page's own full screen button. */
function wireFullScreen(button, page) {
  button.addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else page.requestFullscreen();
  });
  document.addEventListener("fullscreenchange", () => {
    setText(button, document.fullscreenElement === page ? "Leave full screen" : "Full screen");
    invalidateWidths();
  });
}
