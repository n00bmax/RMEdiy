/* A preset or a typed value moves a volume at once, where a drag passes through
 * every level between. So a large step up asks for the same press again. Going
 * down is never held back. */
const LARGE_RISE_DB = 12;
let riseAsked = null;
/* `key` names the one control being changed, with the mix it goes into. `min` is
 * the bottom of its own range: an ADI-2 goes far below a TotalMix fader. */
function riseAllowed(key, from, to, min = MIN_DB, now = performance.now()) {
  const rise = to - Math.max(from ?? min, min);
  const asked = riseAsked;
  riseAsked = null;
  if (rise <= LARGE_RISE_DB) return true;
  if (asked && asked.key === key && asked.to === to && now - asked.at < 4000) return true;
  riseAsked = { key, to, at: now };
  notify(`That is ${rise.toFixed(0)} dB louder. Press again to confirm.`);
  return false;
}
