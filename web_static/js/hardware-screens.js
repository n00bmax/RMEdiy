/* The displays on the pictured devices, and meters in their panels. */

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
  xt: drawXTScreen,
  ucx: drawUCXScreen,
};
const SCREEN_TITLES = {
  leds: "levels, from the unit",
  digits: "gain, from the unit",
  xt: "every input above, every output below, from TotalMix",
  adi2: "An ADI-2 does not send its display. The volumes are its own. The analyser is measured by RMEdiy on the channel you chose as its source",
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
    const base = `madi/${madiKeyOf(scan)}`;
    const lv = meterValues(`${base}/${spec.side}/${spec.from + c}`);
    const db = lv.length ? Math.max(...lv) : NO_LEVEL;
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
/* A seven-segment gain display, leaning as the real ones do, with its dark segments
 * visible. Segments a to g, as the bits of each digit. */
const SEVEN = { 0: 63, 1: 6, 2: 91, 3: 79, 4: 102, 5: 109, 6: 125, 7: 7, 8: 127, 9: 111, "-": 64 };
function drawDigits(ctx, w, h, now, spec, scan) {
  ctx.fillStyle = "#1b1a1d";
  ctx.fillRect(0, 0, w, h);
  const text = scan?.report?.displays?.[spec.n] || "", digits = [...text.replace(".", "")], point = text.indexOf(".") - 1;
  const places = Math.max(2, digits.length), dh = h * 0.72, lean = dh * 0.16;
  const dw = Math.min(dh * 0.5, (w - lean) / (places * 1.5)), step = dw * 1.5, thick = Math.max(1, dw * 0.19);
  const left = (w - lean - step * places + step - dw) / 2, y = (h - dh) / 2, m = dh / 2, gap = thick * 0.35;
  const seg = [[0, 0, dw, 0], [dw, 0, dw, m], [dw, m, dw, dh], [0, dh, dw, dh], [0, m, 0, dh], [0, 0, 0, m], [0, m, dw, m]];
  const at = (x, down) => [x + lean * (1 - down / dh), y + down];
  ctx.lineWidth = thick;
  for (let i = 0; i < places; i += 1) {
    const on = SEVEN[digits[i - (places - digits.length)]] || 0, x = left + i * step;
    for (const lit of [false, true]) {
      ctx.strokeStyle = lit ? "#22ee22" : "#302f33";
      ctx.beginPath();
      seg.forEach(([x1, y1, x2, y2], bit) => {
        if (Boolean(on >> bit & 1) !== lit) return;
        const across = x1 === x2 ? 0 : gap, down = across ? 0 : gap;
        ctx.moveTo(...at(x + x1 + across, y1 + down));
        ctx.lineTo(...at(x + x2 - across, y2 - down));
      });
      ctx.stroke();
    }
    ctx.fillStyle = digits.length && i - (places - digits.length) === point ? "#22ee22" : "#302f33";
    ctx.beginPath();
    ctx.arc(x + dw + thick * 1.25, y + dh, thick * 0.6, 0, 2 * Math.PI);
    ctx.fill();
  }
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
/* The cards are rebuilt wholesale, so a canvas from before is detached and
 * painting into it is painting into nothing. */
function dropRigScreens() { rigScreens = []; }
function dropDetachedRigMeters() {
  if (rigMeters.some((m) => !m.canvas.isConnected)) rigMeters = rigMeters.filter((m) => m.canvas.isConnected);
}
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
/* The same for a canvas that fills a box of fixed size. */
const boxSize = screenSize;
function paintRigScreens(now = performance.now(), screens = rigScreens) {
  for (const { canvas, spec, slug, unit } of screens) {
    if (!canvas.isConnected) continue;
    // From the picture and not from the canvas, which keeps the size it was last given.
    const frame = canvas.parentElement;
    watchSize(frame);
    const size = screenSize(frame), w = size.w * spec.w, h = size.h * spec.h;
    if (w < 4 || h < 4) continue;
    const ctx = hidpi(canvas, w, h, 2);   // small, with fine lines: always two dots for a pixel
    forRigUnit(unit, () => RIG_SCREENS[spec.draw](ctx, w, h, now, spec, rigScanFor(slug)));
  }
}
