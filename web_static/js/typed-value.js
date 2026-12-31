/* Click a printed level and type the one wanted. One implementation for every
 * readout: Enter sets it, Escape or clicking away leaves it as it was. */
let typing = null;
const typingOpen = () => typing !== null;
/* What was typed, as dB. A comma is a decimal point, and "off" is the bottom
 * where the bottom is silence. An ADI-2's lowest volume is not. */
function readLevel(text, min, max, off = true, plain = false) {
  const t = String(text).trim().toLowerCase().replace(/[−–]/g, "-").replace(",", ".").replace(/\s*db$/, "");
  if (/^(off|-?inf|-?∞)$/.test(t)) return off ? min : null;
  // A frequency may be typed as 1.2k.
  const kilo = plain && t.match(/^([+-]?[\d.]+)\s*k$/);
  if (kilo) return clamp(Number(kilo[1]) * 1000, min, max);
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  return clamp(Number(t), min, max);
}
/* spec: { now, min, max, off, label, key, apply }. `now` reads the level the control
 * has at that moment, or null when it is gone or works on something else. It is
 * asked again at Enter: the level can move while the number is being typed, and a
 * large rise is judged from where it is then. `key` names the control for that. */
function typeLevel(node, spec) {
  if (typing || !state.canWrite) return;
  const value = spec.now();
  if (value == null) { notify("This level is not available now"); return; }
  const input = document.createElement("input");
  input.className = "typed-value";
  input.type = "text";
  input.inputMode = "text";
  input.value = spec.plain ? String(value) : value > spec.min || spec.off === false ? value.toFixed(1) : "off";
  input.setAttribute("aria-label", spec.plain ? spec.label : `${spec.label}, dB`);
  typing = input;
  const close = () => {
    if (typing !== input) return;
    typing = null;
    const restoreFocus = document.activeElement === input;
    input.replaceWith(node);
    releaseStrips();
    if (restoreFocus && node.isConnected) node.focus({ preventScroll: true });
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") { close(); return; }
    if (event.key !== "Enter") return;
    event.preventDefault();
    const level = readLevel(input.value, spec.min, spec.max, spec.off, spec.plain);
    input.setAttribute("aria-invalid", level === null ? "true" : "false");
    if (level === null) return;
    const from = spec.now();
    if (from == null) {
      close();
      notify("Not set: this control has changed. Open it again.", "error");
      return;
    }
    if (!spec.plain && !riseAllowed(spec.key, from, level, spec.min)) return;
    close();
    spec.apply(level);
  });
  for (const kind of ["click", "dblclick", "pointerdown"]) input.addEventListener(kind, (event) => event.stopPropagation());
  input.addEventListener("blur", close);
  node.replaceWith(input);
  input.focus();
  input.select();
}
