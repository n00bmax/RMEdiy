/* A/B, saved curves and undo for the ADI-2's EQ.
 *
 * A curve is the settings of one EQ by parameter index, so it can be loaded
 * into any output. Only what differs is written. Presets are left alone:
 * selecting one would load it over the bands. */
const EQ_CURVES_KEY = "rmediy.eqCurves";
const eqCompare = { slots: new Map(), busy: false };
function eqCurveParams(address) {
  return eqParams(address)
    .filter((m) => m.band || m.name === "EQ Enable" || m.name === "Bass/Treble Enable");
}
function eqCurveNow(address) {
  const curve = {};
  for (const meta of eqCurveParams(address)) {
    const value = displayValue(meta);
    if (value !== undefined) curve[meta.index] = value;
  }
  return curve;
}
function eqCurveChanges(address, curve) {
  return eqCurveParams(address).filter((meta) => {
    const value = curve[meta.index];
    const now = displayValue(meta);
    return typeof value === "number" && value >= meta.min && value <= meta.max
      && now !== undefined && Math.abs(now - value) > 1e-6;
  }).map((meta) => ({ meta, value: curve[meta.index] }));
}
/* The curve to draw behind the one playing: the other of A and B, or what a load
 * replaced. Nothing when it is the same. */
function eqBefore(address) {
  const slots = eqCompare.slots.get(address);
  if (!slots) return null;
  const other = slots.on === "A" ? "B" : "A";
  const [name, curve] = slots[other] ? [other, slots[other]] : ["Before the load", slots.undo];
  if (!curve || !eqCurveChanges(address, curve).length) return null;
  const enable = eqParams(address).find((m) => m.name === "EQ Enable");
  const bands = eqBands(address, (meta) => curve[meta.index]);
  // Switched off, it is a flat line. With this one off too, compare the shapes.
  const flat = enable && curve[enable.index] === 0 && adiEQEnabled(address);
  return { name: slots[other] ? `Compared with ${other}` : name, bands: flat ? [] : bands };
}
/* A or B of the EQ on screen. The first press of B keeps what is playing. */
function eqSlots(address) {
  if (!eqCompare.slots.has(address)) eqCompare.slots.set(address, { on: "A", A: null, B: null, undo: null });
  return eqCompare.slots.get(address);
}
async function writeEQCurve(address, curve) {
  const changes = eqCurveChanges(address, curve);
  eqCompare.busy = true;
  paintEQCompare();
  try {
    await writeADISettings(changes);
    // Until the server's next frame the page still reads the old curve, and
    // a quick second press would keep that one as the new one.
    for (let i = 0; i < 20 && eqCurveChanges(address, curve).length; i++) await new Promise((r) => setTimeout(r, 100));
    const left = eqCurveChanges(address, curve).length;
    if (left) notify(`Written, but the ADI-2 has not confirmed ${left} ${left === 1 ? "setting" : "settings"}`, "error");
    return left ? "unconfirmed" : "applied";
  } catch (err) {
    notify(`EQ not written: ${err.message}`, "error");
    return false;
  } finally {
    eqCompare.busy = false;
    paintEQCompare();
    state.dirty.eq = true;
  }
}
async function chooseEQSlot(address, to) {
  const slots = eqSlots(address);
  if (slots.on === to || eqCompare.busy) return;
  const now = eqCurveNow(address);
  slots[slots.on] = now;
  slots[to] ||= now;
  if (await writeEQCurve(address, slots[to])) slots.on = to;
  paintEQCompare();
}
async function loadEQCurve(address, curve, name) {
  if (eqCompare.busy) return;
  const slots = eqSlots(address);
  // Kept before writing, so a load that stops half way can be undone too.
  slots.undo = eqCurveNow(address);
  if (await writeEQCurve(address, curve) === "applied") notify(`Loaded ${name}`);
}
function savedEQCurves() {
  try {
    const list = JSON.parse(localStorage.getItem(EQ_CURVES_KEY));
    return Array.isArray(list) ? list.filter((c) => c?.name && c.values) : [];
  } catch { return []; }
}
function keepEQCurves(list) {
  try { localStorage.setItem(EQ_CURVES_KEY, JSON.stringify(list)); } catch { notify("This browser does not allow saving", "error"); }
  paintEQCompare();
}
function paintEQCompare() {
  const address = eqAddress();
  const slots = address === null ? null : eqSlots(address);
  const off = !slots || eqCompare.busy || !state.canWrite;
  for (const button of $$("#eq-ab button")) {
    const on = slots?.on === button.dataset.slot;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-pressed", String(on));
    button.disabled = off;
  }
  const pick = $("#eq-curves");
  const names = savedEQCurves().map((c) => c.name);
  pick.innerHTML = `<option value="">${names.length ? "Choose a curve" : "None saved"}</option>`
    + names.map((n) => `<option>${esc(n)}</option>`).join("");
  pick.disabled = off || !names.length;
  $("#eq-curve-delete").hidden = !names.length;
  $("#eq-curve-undo").hidden = !slots?.undo;
  $("#eq-curve-undo").disabled = off;
  paintEQBypass(address);
}
function wireEQCompare() {
  for (const button of $$("#eq-ab button")) {
    button.addEventListener("click", () => { if (eqAddress() !== null) chooseEQSlot(eqAddress(), button.dataset.slot); });
  }
  $("#eq-curves").addEventListener("change", (event) => {
    const curve = savedEQCurves().find((c) => c.name === event.target.value);
    if (curve && eqAddress() !== null) loadEQCurve(eqAddress(), curve.values, curve.name);
  });
  $("#eq-curve-undo").addEventListener("click", async () => {
    const address = eqAddress();
    if (address === null || !eqSlots(address).undo) return;
    if (await writeEQCurve(address, eqSlots(address).undo)) eqSlots(address).undo = null;
    paintEQCompare();
  });
  $("#eq-curve-save").addEventListener("click", () => {
    const address = eqAddress();
    const values = address === null ? {} : eqCurveNow(address);
    if (!Object.keys(values).length) { notify("The ADI-2 has not reported this EQ yet", "error"); return; }
    const name = prompt("Name this curve")?.trim();
    if (!name) return;
    const rest = savedEQCurves().filter((c) => c.name !== name);
    if (rest.length < savedEQCurves().length && !confirm(`Replace the saved curve "${name}"?`)) return;
    keepEQCurves([...rest, { name, values }].sort((a, b) => a.name.localeCompare(b.name)));
  });
  $("#eq-curve-delete").addEventListener("click", () => {
    const name = prompt(`Which saved curve should be deleted?\n${savedEQCurves().map((c) => c.name).join("\n")}`)?.trim();
    if (name) keepEQCurves(savedEQCurves().filter((c) => c.name !== name));
  });
}
