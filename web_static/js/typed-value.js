/* Click a printed level and type the one wanted. One implementation for every
 * readout: Enter sets it, Escape or clicking away leaves it as it was. */
let typing = null;
const typingOpen = () => typing !== null;
/* What was typed, as dB. A comma is a decimal point, and "off" is the bottom
 * where the bottom is silence. An ADI-2's lowest volume is not. */
function readLevel(text, min, max, off = true) {
  const t = String(text).trim().toLowerCase().replace(/[−–]/g, "-").replace(",", ".").replace(/\s*db$/, "");
  if (/^(off|-?inf|-?∞)$/.test(t)) return off ? min : null;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  return clamp(Number(t), min, max);
}
/* spec: { value, min, max, off, label, key, apply }. `key` names the control for the
 * check on large rises; without it there is none. */
function typeLevel(node, spec) {
  if (typing || !state.canWrite) return;
  const input = document.createElement("input");
  input.className = "typed-value";
  input.type = "text";
  input.inputMode = "text";
  input.value = spec.value > spec.min || spec.off === false ? spec.value.toFixed(1) : "off";
  input.setAttribute("aria-label", `${spec.label}, dB`);
  typing = input;
  const close = () => {
    if (typing !== input) return;
    typing = null;
    input.replaceWith(node);
    releaseStrips();
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") { close(); return; }
    if (event.key !== "Enter") return;
    event.preventDefault();
    const level = readLevel(input.value, spec.min, spec.max, spec.off);
    input.setAttribute("aria-invalid", level === null ? "true" : "false");
    if (level === null) return;
    if (spec.key && !riseAllowed(spec.key, spec.value, level, spec.min)) return;
    close();
    spec.apply(level);
  });
  input.addEventListener("click", (event) => event.stopPropagation());
  input.addEventListener("blur", close);
  node.replaceWith(input);
  input.focus();
  input.select();
}
