/* The one knob, and the rule that a control moves on a drag and never on a click. */

let draggingControl = false;
let stripsStale = false;
/* A rebuild would replace the control being dragged, so it waits for the end. */
function stripsMustWait() {
  stripsStale = Boolean(draggingControl) || typingOpen();
  return stripsStale;
}
/* For a control that is dragged some other way, such as a cell of the matrix. */
function holdStrips(on) { draggingControl = on; }
function releaseStrips() {
  if (stripsStale) buildStrips();
}
function setControl(input, value) {
  if (Number(input.value) === value) return;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
/* As in TotalMix: Ctrl+click or a double click puts a control back. A fader goes to 0 dB,
 * anything with a centre to the centre. A pan goes hard left with Shift and hard right
 * with Shift and Ctrl, and Shift on a fader puts it into the temporary group. */
function clickControl(input, event) {
  const strip = input.classList.contains("fader") ? input.closest(".strip") : null;
  const centred = Number(input.min) === -Number(input.max);
  const ctrl = event.ctrlKey || event.metaKey;
  if (event.shiftKey) {
    if (strip) { if (!ctrl) toggleGang(strip.dataset.key); }
    else if (input.closest(".strip-pan") || isPanAddress(input.closest(".knob")?.dataset.knob)) {
      setControl(input, Number(ctrl ? input.max : input.min));
    }
  } else if (ctrl) {
    if (strip) resetFader(strip);
    else if (centred) setControl(input, 0);
  }
}
/* A double click on a knob without a centre, such as a frequency, types its value. */
function typeKnob(input) {
  const label = input.closest(".knob"), text = label && $(".knob-val", label);
  if (!text) return;
  const cap = $(".knob-cap", label)?.textContent || "", step = Number(input.step) || 1;
  typeLevel(text, {
    now: () => (input.isConnected && !input.disabled ? Number(input.value) : null),
    min: Number(input.min), max: Number(input.max), off: false, plain: label.dataset.unit !== "dB",
    label: cap, key: `knob:${label.dataset.knob}`,
    apply: (value) => setControl(input, Number((Math.round(value / step) * step).toFixed(4))),
  });
}
const DRAGGED = ".fader, .strip-pan input, .strip-fxsend input, .knob input, .ctl-input input[type=range]";
function wireDragOnly(host) {
  host.addEventListener("dblclick", (event) => {
    const input = event.target.closest(DRAGGED);
    if (event.defaultPrevented || !input || input.disabled || !meterOpts.doubleClick) return;
    // The second click of two with a key held has done its own work.
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (Number(input.min) === -Number(input.max)) setControl(input, 0);
    else if (!input.classList.contains("fader")) typeKnob(input);
    else if (input.closest(".strip")) resetFader(input.closest(".strip"));
  });
  host.addEventListener("pointerdown", (event) => {
    const input = event.target.closest(DRAGGED);
    // A panel inside a row that is wired as well has been here already.
    if (event.defaultPrevented || !input || input.disabled || event.button !== 0) return;
    // This is the line that stops the jump. Everything else is bookkeeping.
    event.preventDefault();
    input.focus({ preventScroll: true });

    const min = Number(input.min), max = Number(input.max);
    const step = Number(input.step) || 1;
    // A slider that lies down is dragged sideways and has an even scale.
    const flat = !!input.closest(".ctl-input");
    let at = flat ? (Number(input.value) - min) / (max - min) : knobFrac(Number(input.value), min, max);
    const along = (e) => (flat ? e.clientX : -e.clientY);
    let last = along(event);
    /* A drag of the control's own height covers its whole range, which is
     * what a fader does on a desk. The knob is small, so it is given a
     * longer throw than its own 30px or the pan would be unusable - a
     * pixel would be a twentieth of the sweep. */
    const box = input.getBoundingClientRect();
    const throwPx = flat ? Math.max(box.width, 60) : Math.max(box.height, input.classList.contains("fader") ? 60 : 110);

    draggingControl = true;
    let moved = false;
    const from = [event.clientX, event.clientY];
    const move = (e) => {
      // A hand that shakes during a click with a key held is not a drag.
      if (!moved && Math.hypot(e.clientX - from[0], e.clientY - from[1]) < (event.shiftKey || event.ctrlKey || event.metaKey ? 4 : 0.5)) return;
      moved = true;
      // Shift is for the last bit of an adjustment. Not clamped, so a pointer
      // that ran past the end has to come back to where it left.
      at += (along(e) - last) / throwPx * (e.shiftKey ? 0.15 : 1);
      last = along(e);
      const want = flat ? min + clamp(at, 0, 1) * (max - min) : knobAt(at, min, max);
      const next = clamp(Number((Math.round(want / step) * step).toFixed(4)), min, max);
      if (Number(input.value) === next) return;
      input.value = next;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const up = (e) => {
      draggingControl = false;
      if (!moved && e.type === "pointerup") clickControl(input, event);
      // What changed on the desk meanwhile waited, so as not to replace the
      // control under the pointer.
      releaseStrips();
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
    + (isPanAddress(addr) ? ` data-side="${panSide(v)}"` : "")
    + ` data-knob="${esc(addr)}" data-unit="${esc(unit)}" data-zero="${zero}" title="${esc(cap)}">`
    + `<span class="knob-dial"><span class="knob-val">${esc(knobText(v, spec))}</span></span>`
    + `<input type="range" min="${min}" max="${max}" step="${step}" value="${v}"`
    + ` aria-label="${esc(cap || addr)}">`
    + (cap ? `<span class="knob-cap">${esc(cap)}${unit ? ` ${unit}` : ""}</span>` : "")
    + `</label>`;
}
/* Which side a pan leans to: "L", "R", or "C" in the middle. Every pan is
 * coloured and labelled by it. */
const panSide = (pan) => (Math.abs(pan) < 0.02 ? "C" : pan < 0 ? "L" : "R");
const isPanAddress = (addr) => String(addr).endsWith("/balpan");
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
    if (isPanAddress(node.dataset.knob)) node.dataset.side = panSide(v);
  }
  /* The knob's own min goes into the spec, because callers do not pass
     one - wireControlHost builds it from the step and the caption - and
     knobText needs it to know a dB control is at the bottom of its
     travel and should print -inf. Without this a knob rendered as -inf
     printed -300.0 the first time anything updated it. */
  const text = knobText(v, { step: 0.1, unit: node.dataset.unit, ...(spec || {}), min });
  const label = node.querySelector(".knob-val");
  if (label && label.textContent !== text) label.textContent = text;
  if (document.activeElement !== input && Number(input.value) !== v) input.value = v;
}
