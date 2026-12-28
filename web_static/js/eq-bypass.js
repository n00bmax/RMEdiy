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
async function toggleEQBypass(address) {
  const id = eqBypassId(address), store = eqBypassStore();
  if (id === null) return;
  const was = eqBypassed(address);
  if (was) delete store[id];
  else {
    const on = eqSwitches(address).filter((m) => displayValue(m));
    if (!on.length) { notify("This EQ is already off"); return; }
    store[id] = Object.fromEntries(on.map((m) => [m.index, 1]));
  }
  const curve = was || Object.fromEntries(eqSwitches(address).map((m) => [m.index, 0]));
  const before = localStorage.getItem(EQ_BYPASS_KEY);
  // Noted before the write: if that stops half way, pressing again still restores.
  if (!was) localStorage.setItem(EQ_BYPASS_KEY, JSON.stringify(store));
  if (await writeEQCurve(address, curve)) localStorage.setItem(EQ_BYPASS_KEY, JSON.stringify(store));
  else if (!was && before === null) localStorage.removeItem(EQ_BYPASS_KEY);
  else if (!was) localStorage.setItem(EQ_BYPASS_KEY, before);
  paintEQCompare();
}
function paintEQBypass(address) {
  const button = $("#eq-bypass"), off = address === null || eqCompare.busy || !state.canWrite;
  const on = address !== null && !!eqBypassed(address);
  // Switched on again somewhere else, so there is nothing left to restore.
  if (!off && !on && eqSwitches(address).some((m) => displayValue(m))) {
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
