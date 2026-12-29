/* Bypass for the ADI-2's EQ: switches the bands and Bass/Treble off together,
 * and puts both back as they were. What they were is kept in this browser, so
 * a reload in between does not lose it. */
const EQ_BYPASS_KEY = "rmediy.eqBypass";
const eqSwitches = (address) => eqParams(address).filter((m) => m.name === "EQ Enable" || m.name === "Bass/Treble Enable");
function eqBypassStore() {
  try { return JSON.parse(localStorage.getItem(EQ_BYPASS_KEY)) || {}; } catch { return {}; }
}
/* The two sides share their switches, so both find the same entry. */
const eqBypassId = (address) => {
  const [first] = eqSwitches(address);
  return first ? `${state.adiModel.device}/${first.address}` : null;
};
/* What the switches were before the bypass, or null when there is none. One that
 * was switched on again at the unit is over. */
function eqBypassed(address) {
  const was = eqBypassStore()[eqBypassId(address)];
  if (!was) return null;
  return eqSwitches(address).every((m) => !displayValue(m)) ? was : null;
}
let eqBypassAt = -Infinity;   // when a bypass was last written
async function toggleEQBypass(address) {
  const id = eqBypassId(address), store = eqBypassStore();
  if (id === null) return;
  const was = eqBypassed(address);
  if (!was) {
    const on = eqSwitches(address).filter((m) => displayValue(m));
    if (!on.length) { notify("This EQ is already off"); return; }
    // Noted before the write, and added to what an earlier try noted: one that
    // stopped half way has some of the switches off already.
    store[id] = { ...store[id], ...Object.fromEntries(on.map((m) => [m.index, 1])) };
    localStorage.setItem(EQ_BYPASS_KEY, JSON.stringify(store));
    eqBypassAt = performance.now();
  }
  const curve = was || Object.fromEntries(eqSwitches(address).map((m) => [m.index, 0]));
  if (await writeEQCurve(address, curve, newStep(`${adiSectionName(address)} EQ bypass`)) === "applied" && was) {
    const rest = eqBypassStore();
    delete rest[id];
    localStorage.setItem(EQ_BYPASS_KEY, JSON.stringify(rest));
  }
  paintEQCompare();
}
function paintEQBypass(address) {
  const button = $("#eq-bypass"), off = address === null || eqCompare.busy || !state.canWrite;
  const on = address !== null && !!eqBypassed(address);
  // Switched on again somewhere else, so there is nothing left to restore. A
  // bypass just written may still be on its way.
  if (!off && !on && performance.now() - eqBypassAt > 15000 && eqSwitches(address).some((m) => displayValue(m))) {
    const store = eqBypassStore(), id = eqBypassId(address);
    if (store[id]) { delete store[id]; localStorage.setItem(EQ_BYPASS_KEY, JSON.stringify(store)); }
  }
  setText(button, on ? "Bypassed. Restore" : "Bypass");
  button.dataset.on = on ? "1" : "0";
  button.setAttribute("aria-pressed", String(on));
  button.disabled = off || (!on && !eqSwitches(address).some((m) => displayValue(m)));
}
function wireEQBypass() {
  $("#eq-bypass").addEventListener("click", () => { if (eqAddress() !== null) toggleEQBypass(eqAddress()); });
}
