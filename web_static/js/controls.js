/* TotalMix's mirrored controls: reading one, drawing one, writing one. */

/* The UFX+'s own controls.
 *
 * TotalMix publishes its entire feature set over Global OSC - per-channel EQ
 * and dynamics, room EQ, the FX sections, the control room, snapshots - and
 * RMEdiy has mirrored all 17,098 addresses of it since the first enable dump.
 * Until now the only way to see any of it was the raw address table on the
 * OSC page, which is a debug tool: it shows /controlroom/speakerb = 0 and
 * leaves you to know what that means. These blocks are that mirror given a
 * face. Nothing new is fetched; it is all already in state.controls. */
const controlIndex = new Map();
let controlIndexAt = -1;
function dropControlIndex() { controlIndex.clear(); controlIndexAt = -1; }
/* The mirror was replaced by one with these entries changed. */
function carryControlIndex(changed, mirror) {
  for (const c of changed) controlIndex.set(c.address, c.value);
  controlIndex.set("#src", mirror);
  controlIndexAt = mirror.length;
}
function ctlValue(address) {
  // state.controls is replaced wholesale on every controls frame, so the
  // index is rebuilt when the array identity changes rather than per lookup -
  // these blocks ask for about sixty addresses each render.
  if (controlIndexAt !== state.controls.length || controlIndex.get("#src") !== state.controls) {
    controlIndex.clear();
    for (const c of state.controls) controlIndex.set(c.address, c.value);
    controlIndex.set("#src", state.controls);
    controlIndexAt = state.controls.length;
  }
  const v = controlIndex.get(address);
  return v === undefined ? null : v;
}
const ctlHas = (address) => ctlValue(address) !== null;
const ctlOn = (address) => Number(ctlValue(address)) > 0;
/* The control room's assignments. Each is a channel number, -1 for none.
 * Talkback and external in take an input, the rest an output. */
const ROOM_ASSIGN = [
  ["/controlroom/mainout", "Main", "output"], ["/controlroom/mainoutb", "Main B", "output"],
  ["/controlroom/phones1", "Phones 1", "output"], ["/controlroom/phones2", "Phones 2", "output"],
  ["/controlroom/phones3", "Phones 3", "output"], ["/controlroom/phones4", "Phones 4", "output"],
  ["/controlroom/cuechan", "Cue", "output"], ["/controlroom/talkchannel", "Talkback", "input"],
  ["/controlroom/extinchannel", "Ext. in", "input"],
];
function ctlChannel([address, label, type]) {
  if (!ctlHas(address)) return "";
  const now = Math.round(Number(ctlValue(address)));
  const list = stripLeaders(state.channels.filter((c) => c.type === type));
  const options = [[-1, "None"], ...list.map((c) => [c.index, c.name])];
  if (!options.some(([i]) => i === now)) options.push([now, `${type} ${now + 1}`]);
  return `<label class="ctl-assign"><span>${esc(label)}</span>` +
    `<select class="ctl-sel" data-ctl="${esc(address)}" data-ctl-kind="select"` +
    `${state.canWrite ? "" : " disabled"}>` +
    options.map(([i, name]) =>
      `<option value="${i}"${i === now ? " selected" : ""}>${esc(name)}</option>`).join("") +
    `</select></label>`;
}
function ctlToggle(address, label) {
  if (!ctlHas(address)) return "";
  const on = ctlOn(address);
  return `<div class="dev-field dev-field--act"><span>${esc(label)}</span>` +
    `<button class="ctl-toggle" data-ctl="${esc(address)}" data-ctl-kind="toggle"` +
    ` aria-pressed="${on}"${state.canWrite ? "" : " disabled"}>${on ? "ON" : "OFF"}</button></div>`;
}
function ctlNumber(address, label, unit, step, range = {}) {
  if (!ctlHas(address)) return "";
  const v = Number(ctlValue(address));
  return `<div class="dev-field dev-field--act"><span>${esc(label)}</span>` +
    `<span class="ctl-num"><input type="number" data-ctl="${esc(address)}" data-ctl-kind="number" aria-label="${esc(label)}"` +
    ` value="${Number.isFinite(v) ? v : 0}" step="${step || 1}"` +
    `${range.min === undefined ? "" : ` min="${range.min}" max="${range.max}"`}${state.canWrite ? "" : " disabled"}>` +
    `<i>${esc(unit || "")}</i></span></div>`;
}
/* Reverb and echo types are an enumeration TotalMix sends as a float with no
 * key. The names are RME's, read off the FX panel; an index with no name
 * still shows its number rather than being dropped. */
const REVERB_TYPES = ["Small Room", "Medium Room", "Large Room", "Walls", "Shorty",
  "Attack", "Swagger", "Old School", "Echoistic", "8plus9", "Grand Wide",
  "Thicker", "Space", "Envelope", "Gated"];
const ECHO_TYPES = ["Stereo Echo", "Stereo Cross", "Pong Echo"];
/* Echo high cut is an enumeration, not a frequency: this table is the
   remote-protocol spec's own. Drawn as a number it would print 3 and
   mean 8 kHz. */
const ECHO_HIGHCUT = ["Off", "16 kHz", "12 kHz", "8 kHz", "4 kHz", "2 kHz"];
/* The writable form. An index TotalMix sends that the name table does not
 * cover is kept as an option of its own, so choosing another type cannot
 * silently rewrite an unknown one to 0. */
/* A channel's name and colour are writable over Global OSC and were read
 * only, which is most of what "the mixer is incomplete" meant: TotalMix lets
 * you name a strip and colour it, and those are the two things that make a
 * desk of 196 channels navigable at all. The name is a string control, so it
 * is the one place coerceOSCValue is handed something that is not a number.
 */
/* A labelled row whose control is the shared knob rather than a number
 * field. The settings page is a two column grid of label-and-control
 * rows, so the knob goes where the field would have been and keeps the
 * same width as every select and switch in that column. */
function ctlKnobField(address, label, min, max, step, unit, zero) {
  if (!ctlHas(address)) return "";
  return `<div class="dev-field dev-field--act dev-field--knob"><span>${esc(label)}</span>`
    + knobMarkup({ addr: address, min, max, step, unit, size: "sm",
        zero: zero === undefined ? min : zero, hue: "--neon-2" }, ctlValue(address))
    + `</div>`;
}
function ctlText(address, label) {
  if (!ctlHas(address)) return "";
  const v = ctlValue(address);
  return `<div class="dev-field dev-field--act dev-field--wide"><span>${esc(label)}</span>` +
    `<input class="ctl-text" type="text" data-ctl="${esc(address)}" data-ctl-kind="text" aria-label="${esc(label)}"` +
    ` value="${esc(v === null ? "" : String(v))}"${state.canWrite ? "" : " disabled"}></div>`;
}
function ctlSelect(address, label, names) {
  if (!ctlHas(address)) return "";
  const i = Math.round(Number(ctlValue(address)));
  const options = names.map((n, n_i) =>
    `<option value="${n_i}"${n_i === i ? " selected" : ""}>${esc(n)}</option>`);
  if (!names[i] && Number.isFinite(i)) {
    options.push(`<option value="${i}" selected>type ${i}</option>`);
  }
  return `<div class="dev-field dev-field--act"><span>${esc(label)}</span>` +
    `<select class="ctl-sel" data-ctl="${esc(address)}" data-ctl-kind="select" aria-label="${esc(label)}"` +
    `${state.canWrite ? "" : " disabled"}>${options.join("")}</select></div>`;
}
/* `redraw` is optional. It used to be called unconditionally, and two
 * call sites passed `false` to mean "do not redraw" - which threw
 * "redraw is not a function" after the write had already gone out. The
 * write lands, the mirror updates, and then the handler dies before the
 * control is repainted, so the button springs back and the page looks
 * like it ignored the click. */
function sendControl(address, value, redraw, step) {
  return latestWrite(`ctl ${address}`, () => sendControlNow(address, value, redraw, step));
}
async function sendControlNow(address, value, redraw, step) {
  const focused = captureFocus();
  try {
    await post("/api/totalmix/control", { address, value }, "Control", step);
    // TotalMix does not echo a write back to the client that made it, so
    // the mirror is updated here or the control springs back.
    const hit = state.controls.find((c) => c.address === address);
    if (hit) { hit.value = value; dropControlIndex(); }
    if (typeof redraw === "function") redraw();
    restoreFocus(focused);
  } catch (err) {
    // post() has already shown the user the failure; this is for the
    // diagnostics ring, which is the only way a handler fault is visible
    // from the server side.
    reportError("device-control", `${address}: ${err.message}`);
    putControlBack(address);
    if (typeof redraw === "function") redraw();
  }
}
/* After a refused write, what the desk has, also on the control that has the focus. */
function putControlBack(address) {
  const v = ctlValue(address);
  if (v === null) return;
  for (const el of $$("[data-ctl], [data-knob]")) {
    if ((el.dataset.ctl ?? el.dataset.knob) !== address) continue;
    const kind = el.dataset.ctlKind;
    if (kind === "toggle") el.dataset.on = Number(v) > 0 ? "1" : "0";
    else if (kind === "select") el.value = String(Math.round(Number(v)));
    else if (kind) el.value = String(v);
    else {
      const input = $("input", el);
      if (!input) continue;
      input.value = String(v);
      knobSet(el, Number(v), { step: Number(input.step) || 0.1, unit: knobUnitOf(el) });
    }
  }
}
function wireControlHost(host, redraw) {
  if (!host || host.dataset.ctlWired === "1") return;
  host.dataset.ctlWired = "1";
  wireDragOnly(host);
  host.addEventListener("click", async (event) => {
    const preset = event.target.closest("[data-preset]");
    if (preset) { choosePreset(preset.dataset.preset, preset.dataset.at); return; }
    if (event.target.closest("[data-mute-all]")) { pressMuteAll(); return; }
    const el = event.target.closest("[data-ctl]");
    if (!el || el.disabled) return;
    const kind = el.dataset.ctlKind;
    if (el.dataset.ctl === "/globalmute" && !anyMuteSet()) {
      notify("No mute is set, so TotalMix's Global Mute has nothing to switch. Mute all silences every output.", "info");
      return;
    }
    if (kind === "toggle") sendControl(el.dataset.ctl, ctlOn(el.dataset.ctl) ? 0 : 1, redraw);
    if (kind === "action") {
      if (el.dataset.confirm && !await askYes(el.dataset.confirm)) return;
      // A command, not a value: the mirror keeps what TotalMix last reported.
      post("/api/totalmix/control", { address: el.dataset.ctl, value: 1 }, "Control").catch(() => {});
    }
  });
  host.addEventListener("change", (event) => {
    const el = event.target.closest('[data-ctl-kind="number"], [data-ctl-kind="select"], '
      + '[data-ctl-kind="text"]');
    if (!el || el.disabled) return;
    /* A name is a string, and every other control is a number. Coercing the
     * lot with Number() turned a rename into NaN, which the guard below then
     * dropped without a word - the field would accept the text, the write
     * would never leave, and the old name would come back on the next redraw.
     */
    if (el.dataset.ctlKind === "text") {
      sendControl(el.dataset.ctl, el.value, redraw);
      return;
    }
    let v = Number(el.value);
    if (!Number.isFinite(v)) return;
    // The browser enforces min and max on the arrows but not on typing.
    if (el.max) v = clamp(v, Number(el.min), Number(el.max));
    sendControl(el.dataset.ctl, v, redraw);
  });
  /* Knobs write on input, not change: a drag has to be followed, and a
   * range input fires change only when the pointer goes up. The dial and
   * the number are moved here too rather than waiting for a redraw, so
   * the knob tracks the hand - feedback for most of these addresses
   * comes back, but a control that lags its own drag feels broken even
   * when the write landed. */
  host.addEventListener("input", (event) => {
    const input = event.target.closest(".knob input");
    if (!input) return;
    const knob = input.closest(".knob");
    const address = knob?.dataset.knob;
    if (!address) return;
    const v = Number(input.value);
    if (!Number.isFinite(v)) return;
    knobSet(knob, v, { step: Number(input.step) || 0.1, unit: knobUnitOf(knob) });
    // The curve beside a band knob follows the drag; nothing else redraws.
    sendControl(address, v, () => paintChannelCurves(host));
  });
}
/* The unit a knob prints with, recovered from its caption. Kept out of a
 * data attribute because the caption already carries it and two copies
 * of the same string is how they come to disagree. */
function knobUnitOf(knob) {
  const cap = knob.querySelector(".knob-cap")?.textContent || "";
  return /(Hz|dB)$/.exec(cap)?.[0] || "";
}
