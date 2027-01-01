/* ADI-2 settings: one control per parameter, and the page that holds them. */

/* buildControl renders one parameter as the control its metadata implies:
 * an enum becomes a select, a 0/1 becomes a switch, anything else becomes a
 * slider with a numeric readout in real units. */
function buildControl(meta, opts = {}) {
  const id = `${meta.address}.${meta.index}`;
  const row = document.createElement("div");
  row.className = "ctl";
  row.dataset.param = id;
  row.dataset.setting = meta.name;
  row.dataset.kind = meta.kind;

  const label = document.createElement("span");
  label.className = "ctl-label";
  label.textContent = opts.label ?? meta.name;

  const readout = document.createElement("span");
  readout.className = "ctl-value";
  readout.textContent = "--";

  row.append(label, readout);

  const holder = document.createElement("div");
  holder.className = "ctl-input";

  if (meta.kind === "toggle") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toggle";
    /* The name is in a sibling span, so without this the button has no
       accessible name at all - a screen reader reads 36 of these as
       "button", with no way to tell Mute from Bass Boost - and no
       pressed state either. */
    button.setAttribute("aria-label", String(opts.label ?? meta.name));
    button.setAttribute("aria-pressed", "false");
    if (meta.name === "Mute") button.dataset.danger = "1";
    button.addEventListener("click", () => {
      const next = !button.classList.contains("is-on");
      button.classList.toggle("is-on", next);
      button.setAttribute("aria-pressed", String(next));
      readout.textContent = next ? "On" : "Off";
      queueWrite(id, "/api/adi/value", { address: meta.address, index: meta.index, value: next ? 1 : 0 }, meta.name, 0);
    });
    holder.append(button);
    row.append(holder);
    return { row, meta, kind: "toggle", input: button, readout };
  }

  if (meta.kind === "enum") {
    const select = document.createElement("select");
    select.setAttribute("aria-label", String(opts.label ?? meta.name));
    // Shown until the device reports a value. Without it the list sits on
    // its first option, which reads as a setting the device never sent.
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "not reported";
    none.disabled = true;
    none.selected = true;
    select.append(none);
    (meta.options || []).forEach((option, i) => {
      const el = document.createElement("option");
      el.value = String(i);
      el.textContent = option;
      select.append(el);
    });
    select.addEventListener("change", () => {
      readout.textContent = select.options[select.selectedIndex]?.textContent ?? "";
      queueWrite(id, "/api/adi/value", { address: meta.address, index: meta.index, value: Number(select.value) }, meta.name, 0);
    });
    holder.append(select);
    row.append(holder);
    return { row, meta, kind: "enum", input: select, readout };
  }

  const slider = document.createElement("input");
  slider.type = "range";
  slider.setAttribute("aria-label", String(opts.label ?? meta.name));
  slider.min = String(meta.min);
  slider.max = String(meta.max);
  slider.step = String(meta.step || 1);
  slider.addEventListener("input", () => {
    const value = Number(slider.value);
    readout.textContent = formatValue(meta, value);
    queueWrite(id, "/api/adi/value", { address: meta.address, index: meta.index, value }, meta.name);
    if (meta.role) state.dirty.eq = true;
  });
  holder.append(slider);
  row.append(holder);
  return { row, meta, kind: "number", input: slider, readout };
}
/* Every control on the page that shows an ADI-2 parameter. The ADI-2 page and
 * the EQ page can both show one, and both have to follow it. */
const adiControls = new Set();
function rawValue(address, index) {
  return state.adiStatus?.[String(address)]?.[String(index)];
}
function displayValue(meta) {
  /* A write in flight wins over the shadow.
   *
   * The ADI-2 does not echo a parameter it was told to change, so the shadow
   * only moves once our own write has been sent and acknowledged. Until then
   * it still holds the old value - and paintEQ rebuilds the curve from here
   * on every frame of a drag. So dragging a handle used to fight you: the
   * write was queued with a 60 ms debounce, and in the meantime each repaint
   * put the handle back where the device last said it was. */
  const pendingValue = state.pending.get(`${meta.address}.${meta.index}`);
  if (pendingValue !== undefined) return pendingValue;
  const raw = rawValue(meta.address, meta.index);
  if (raw === undefined || raw === null) return undefined;
  // offset is where a list starts when that is not 0.
  const own = raw - (meta.offset || 0);
  return meta.scale ? own / meta.scale : own;
}
/* What a listener changes day to day. The rest is one press away. */
const ADI_EVERYDAY = new Set(["Source", "Ref Level", "Auto Ref Level", "Volume", "Balance", "Mute", "Dim", "Mono", "Crossfeed",
  "Loudness Enable", "Trim Gain Left", "Trim Gain Right", "Basic Mode", "Clock Source", "Sample Rate", "SPDIF Input",
  "SRC Mode", "Digital Out Source", "Meter Color", "AutoDark Mode"]);
function adiDetail() {
  try { return localStorage.getItem("rmediy.adiDetail") === "all" ? "all" : "everyday"; } catch { return "everyday"; }
}
function wireADIDetail() {
  // The volumes are among these, so a click on a slider must not jump there.
  for (const id of ["#adi-groups", "#eq-bands"]) wireDragOnly($(id));
  const show = () => { for (const b of $$("#adi-detail button")) b.classList.toggle("is-active", b.dataset.detail === adiDetail()); };
  for (const button of $$("#adi-detail button")) {
    button.addEventListener("click", () => {
      try { localStorage.setItem("rmediy.adiDetail", button.dataset.detail); } catch { /* private mode */ }
      show();
      buildADIGroups();
    });
  }
  show();
}
function openADIEQ(address) {
  state.eqChannel = address;
  switchView("eq");
  buildEQControls();
  state.dirty.eq = true;
}
/* Go to one setting, opening the full list if it is not an everyday one. */
function showADISetting(meta) {
  if (!ADI_EVERYDAY.has(meta.name) && adiDetail() === "everyday") $('#adi-detail [data-detail="all"]').click();
  switchView("adi");
  state.adiSection = "all";
  buildADISections();
  buildADIGroups();
  const host = $("#adi-groups");
  markFound([...adiControls].find((c) => c.meta.address === meta.address && c.meta.index === meta.index && host.contains(c.row))?.row);
}
function buildADISections() {
  const model = state.adiModel;
  if (!model) return;
  const host = $("#adi-section");
  // "All" first and default. Comparing Line Out with Phones meant switching
  // tabs and remembering, on a page that was four-fifths empty space.
  const tabs = [{ address: "all", name: "All" }]
    .concat(model.sections.filter((s) => s.kind !== "eq"));
  host.innerHTML = tabs
    .map((s) => `<button data-address="${s.address}"${String(s.address) === String(state.adiSection) ? ' class="is-active"' : ""}>${esc(s.name)}</button>`)
    .join("");
  for (const button of $$("#adi-section button")) {
    button.addEventListener("click", () => {
      const value = button.dataset.address;
      state.adiSection = value === "all" ? "all" : Number(value);
      buildADISections();
      buildADIGroups();
    });
  }
}
/* What the unit is doing, as RME's ADI-2 Remote lays it out. Only what the
 * unit sends is here: it does not say what an "Auto" source resolved to, or
 * anything about its USB connection. */
function adiStateHTML() {
  const model = state.adiModel;
  const a = state.status?.adi;
  const st = a?.device_status;
  if (!model || !st?.seen) return "";
  const io = st.io;
  const dac = a.id === 0x71;
  const table = (title, columns, rows) => `<div><h3>${title}</h3>${madiReportHTML({ table: { columns, rows } })}</div>`;
  const text = (name, address) => {
    const got = adiNamed(name, address);
    return got ? `${got.value}${got.unit ? ` ${got.unit}` : ""}` : "--";
  };
  const isOn = (name, address) => {
    const v = adiNamed(name, address)?.value;
    return v !== undefined && v !== 0 && v !== "OFF";
  };

  const input = (name, i) => (i?.lock
    ? [name, { src: "lock", synced: "sync", unsteady: "drops out" }[i.sync_state] || "no sync", i.rate || "--", adiInputKind(i),
      i.bits_24 ? "24" : "up to 20", i.sync_state === "src" ? "on" : "--"]
    : [name, "no lock", "--", "--", "--", "--"]);
  const inputs = [input(`SPDIF ${String(io.spdif_source).toLowerCase()}`, io.spdif)];
  if (!dac) inputs.push(input("AES", io.aes));

  const plug = { 6: io.phones_1_plug, 9: dac ? undefined : io.phones_2_plug };
  const paths = model.sections.filter((s) => s.kind === "channel" && s.address !== 0).map((s) => {
    const at = s.address;
    const says = [];
    const off = at === 6 ? adiPhonesOff("phones-12", st) : at === 3 ? adiLineOff(st) : "";
    // The one value of "active output" whose meaning is known.
    if (st.active_output === 1 && a.id === 0x72 && (at === 3 || at === 6)) says.push(at === 3 ? "on" : "off");
    if (isOn("Mute", at)) says.push("muted");
    if (isOn("Dim", at)) says.push("dimmed");
    if (plug[at] !== undefined) says.push(plug[at] ? "plugged in" : "not plugged in");
    // On the Pro, Phones 1/2 play what the line output plays.
    const source = text("Source", at);
    const volume = adiNamed("Volume", at)?.value;
    const have = [["EQ", "EQ Enable", at + 1], ["B/T", "Bass/Treble Enable", at + 1], ["Loudness", "Loudness Enable", at],
      ["Crossfeed", "Crossfeed", at], ["Mono", "Mono", at]].filter(([, name, where]) => adiNamed(name, where));
    const from = source === "--" && at === 6 ? text("Source", 3) : source;
    // The state of the digital input this output plays. USB reports nothing.
    const feed = from === "SPDIF" ? inputs[0] : from === "AES" && !dac ? inputs[1] : null;
    const stops = [
      [from === "--" ? "source not reported" : from, feed ? feed.slice(1, 4).filter((v) => v !== "--").join(" \u00b7 ") : ""],
      null,
      [Number.isFinite(volume) ? `${volume.toFixed(1)} dB` : "--", text("Ref Level", at)],
    ];
    const stop = ([main, sub]) => `<span class="path-stop"><b>${esc(main)}</b><small>${esc(sub)}</small></span>`;
    const dsp = `<span class="path-stop path-dsp">${have.map(([label, name, where]) =>
      `<i data-on="${isOn(name, where) ? 1 : 0}" title="${esc(`${label}: ${isOn(name, where) ? "on" : "off"}`)}">${label}</i>`).join("") || "<small>not reported</small>"}</span>`;
    return `<li data-off="${off || isOn("Mute", at) ? 1 : 0}"><span class="path-name"><b>${esc(s.name)}</b><small>${esc(off || says.join(", "))}</small></span>`
      + `${stop(stops[0])}${dsp}${stop(stops[2])}</li>`;
  }).join("");

  const faults = (io.faults || []).map((f) => `<p class="adi-fault">${esc(f)}</p>`).join("");
  return faults + table("Device", ["Basic mode", "Clock", "Sample rate"],
    [[text("Basic Mode", 12), io.clock, io.rate || "--"]]) +
    table("Digital inputs", ["Input", "Sync", "Rate", "Format", "Bits", "SRC"], inputs) +
    `<div><h3>Signal path</h3><ul class="adi-path">${paths}</ul></div>` +
    (io.spdif?.sync_state === "unsteady" || io.aes?.sync_state === "unsteady"
      ? `<p class="hint adi-state-note">Sync drops out. That usually means the source and the ADI-2 are not on the same clock. Let one of them follow the other, or turn on SRC for this input.</p>` : "");
}
function paintADIState() {
  const host = $("#adi-state");
  const html = adiStateHTML();
  if (!host || host.adiHTML === html) return;
  host.adiHTML = html;
  host.innerHTML = html;
  host.hidden = !html;
}
function buildADIGroups() {
  const model = state.adiModel;
  const host = $("#adi-groups");
  host.innerHTML = "";
  adiCurves.length = 0;
  if (!model) return;

  const showAll = String(state.adiSection) === "all";
  const sections = showAll
    ? model.sections.filter((s) => s.kind !== "eq")
    : model.sections.filter((s) => s.address === state.adiSection);

  host.dataset.layout = showAll ? "all" : "one";

  let shown = 0;
  let total = 0;
  const everyday = adiDetail() === "everyday";
  for (const section of sections) {
    const all = model.params[String(section.address)] || [];
    const params = everyday ? all.filter((m) => ADI_EVERYDAY.has(m.name)) : all;
    shown += params.length;
    total += all.length;
    host.append(buildADISectionPanel(section, params, showAll));
  }

  $("#adi-hint").textContent = everyday ? `${shown} of ${total} settings` : `${total} settings`;

  updateADIValues();
  paintADICurves();
}
/* One device section as a panel: its EQ curve, then its controls by group.
 *
 * The curve comes first because it is the only part you read rather than
 * operate, and because a section with a flat EQ and one with a 12 dB dip
 * should not look identical until you go hunting on another page. */
function buildADISectionPanel(section, params, compact) {
  const panel = document.createElement("section");
  panel.className = "adi-panel";
  panel.dataset.address = String(section.address);

  const head = document.createElement("header");
  head.className = "adi-panel-head";
  const title = document.createElement("h2");
  title.textContent = section.name;
  head.append(title);
  if (section.eq_left) {
    const jump = document.createElement("button");
    jump.type = "button";
    jump.className = "chip";
    jump.textContent = "EQ";
    jump.title = `Open the EQ page on ${section.name}`;
    jump.addEventListener("click", () => openADIEQ(section.address));
    head.append(jump);
  }
  panel.append(head);

  if (section.eq_left) {
    const wrap = document.createElement("div");
    wrap.className = "adi-curve";
    const canvas = document.createElement("canvas");
    wrap.append(canvas);
    panel.append(wrap);
    // Painted after layout: a canvas sized from a parent that has not been
    // laid out yet comes out at nothing, which looks like a broken EQ.
    adiCurves.push({ canvas, address: section.eq_left, compact: true });
  }

  const groups = new Map();
  for (const meta of params) {
    if (!groups.has(meta.group)) groups.set(meta.group, []);
    groups.get(meta.group).push(meta);
  }
  for (const [name, metas] of groups) {
    const group = document.createElement("div");
    group.className = "adi-group";
    const heading = document.createElement("h3");
    heading.textContent = name;
    // The Input section has a group of the same name, right below its own title.
    if (name !== section.name) group.append(heading);
    for (const meta of metas) {
      const control = buildControl(meta);
      adiControls.add(control);
      group.append(control.row);
    }
    panel.append(group);
  }
  const unsent = document.createElement("p");
  unsent.className = "hint adi-unsent";
  unsent.textContent = "Settings the unit does not send for this output are left out.";
  panel.append(unsent);
  if (compact) panel.dataset.compact = "1";
  return panel;
}
// Canvases to repaint when the ADI view is visible or the theme changes.
const adiCurves = [];
function paintADICurves() {
  for (const { canvas, address, compact } of adiCurves) {
    drawEQCurve(canvas, eqBands(address), {
      height: compact ? 88 : 180, compact, enabled: adiEQEnabled(address),
    });
  }
}
/* Show a value on its registered control straight away.
 *
 * updateADIValues() refreshes every control from the device shadow, but it
 * deliberately skips anything with a write in flight so feedback cannot
 * clobber what you are dragging - and a drag is exactly that state. So
 * dragging an EQ handle moved the curve, queued the write, and left the
 * band's own gain and freq boxes reading their old values until the write
 * landed and the next status frame arrived. The graph and the table
 * disagreed for as long as you kept dragging, which reads as the table being
 * dead rather than merely behind.
 *
 * The curve is already updated optimistically from the drag. This does the
 * same for the numbers beside it, so both halves of the page tell the same
 * story at the same time. */
function showADIValue(meta, value) {
  for (const control of adiControls) {
    if (control.meta.address !== meta.address || control.meta.index !== meta.index) continue;
    control.readout.textContent = formatValue(control.meta, value);
    // Never fight the control the user is actually holding.
    if (document.activeElement !== control.input) control.input.value = String(value);
  }
}
/* `back` is the control whose write was refused: it is put back even with the focus. */
function updateADIValues(back = null) {
  // Builders for the ADI, EQ and overview panels all register here, and each
  // rebuilds independently. Drop anything whose row has left the document so
  // the registry cannot grow without bound or write into detached nodes.
  for (const control of adiControls) {
    if (!control.row.isConnected) adiControls.delete(control);
  }
  for (const control of adiControls) {
    if (state.pending.has(`${control.meta.address}.${control.meta.index}`)) continue;
    const value = displayValue(control.meta);
    control.row.dataset.unknown = value === undefined ? "1" : "0";
    if (value === undefined) {
      control.readout.textContent = "--";
      if (control.kind === "enum") control.input.value = "";
      continue;
    }
    control.readout.textContent = formatValue(control.meta, value);
    // A button keeps the focus after a click, and has nothing half-typed to lose.
    if (document.activeElement === control.input && control.kind !== "toggle"
      && back !== `${control.meta.address}.${control.meta.index}`) continue;
    if (control.kind === "toggle") {
      control.input.classList.toggle("is-on", value !== 0);
      control.input.setAttribute("aria-pressed", String(value !== 0));
    }
    else control.input.value = String(value);
  }
  markMeterColour();
  renderStatusDetails();
}
