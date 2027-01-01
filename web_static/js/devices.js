/* The device header, status readings and the page for one device. */

/* The two lists at the foot of the Overview, only while they are open. A status comes every
 * second, and writing them unseen was part of a late frame each time. */
function renderStatusDetails() {
  const quick = $("#device-quick"), raw = $("#status-json");
  if (quick?.closest("details")?.open !== false) renderDeviceQuick();
  if (raw.closest?.("details")?.open !== false) setText(raw, JSON.stringify(state.status, null, 2));
}
function wireStatusDetails() {
  for (const id of ["#device-quick", "#status-json"]) $(id).closest("details")?.addEventListener("toggle", renderStatusDetails);
}
function renderStatus() {
  const s = state.status;
  if (!s) return;
  const adi = s.adi || {};
  const tm = s.totalmix || {};
  const server = s.server || {};

  renderLink();
  renderDeviceRail(server);
  renderMeterSync(s.meter_sync);
  renderStatusDetails();
  if (s.meter_sync?.source) markSource(s.meter_sync.source);

  if (state.view === "setup") renderAudioState(s.audio);
  setLine($("#brand-sub"), `${adi.name || "No ADI-2"} · ${tm.enabled ? (tm.device || tm.name) : "TotalMix off"}`);
  /* How many channels there are is not a fact about the desk - it is a
   * count of what TotalMix has mentioned since RMEdiy connected. The only
   * full listing is the dump TotalMix sends when its remote controller is
   * enabled, so a RMEdiy that started afterwards sees nothing but the
   * channels that have since carried signal or had a send changed: a UFX+
   * with 94 inputs shows nine, and the other 85 look as though they do not
   * exist. The mirrored control count is the tell - a dump brings thousands
   * of addresses, and without one there are a handful - so say so here
   * rather than leaving a short list to be read as the whole desk. */
  const partial = tm.enabled && (tm.controls ?? 0) < 100;
  const hint = $("#mixer-hint");
  hint.textContent = tm.enabled
    ? `${state.channels.length} ch · ${tm.mode} osc${partial ? " · partial" : ""}`
    : "totalmix disabled";
  hint.title = partial
    ? "TotalMix only lists every channel in the dump it sends when its remote "
      + "controller is enabled, and RMEdiy started after that one. Silent "
      + "channels never announce themselves, so this list is the channels "
      + "that have carried signal since. Toggle In Use off and on in "
      + "TotalMix's OSC settings to get the rest; they are then cached and "
      + "survive the next restart."
    : "";
  hint.dataset.partial = partial ? "1" : "";
  hint.hidden = tm.enabled && !partial; // the rows already show their counts
}
function tmFps() {
  const stale = performance.now() - state.lastMeterAt > 2000;
  return stale ? "idle" : `${state.fps} fps`;
}
const headerScreens = [];
let headerLamps = [];
function renderDeviceRail(server) {
  const rail = $("#device-rail");
  const devices = (state.devices || []).filter((d) => d.status !== "absent");
  overviewMonitor.update();
  setText($("#server-summary"), `RMEdiy :${server.port} · ${server.clients || 0} clients · ${tmFps()}`);

  // Keep the LCD canvases mounted across status ticks and channel count changes.
  const signature = JSON.stringify([Object.keys(RIG_PANELS), devices.map((d) =>
    [d.id, d.name, d.model, d.online, d.status, d.transport])]);
  if (rail.dataset.signature === signature) { updateCardFacts(devices); return; }
  rail.dataset.signature = signature;
  const focused = document.activeElement?.closest?.("#device-rail .device-card")?.dataset.device;
  headerScreens.length = 0;
  rail.innerHTML = devices.map(deviceCard).join("");
  $$(".device-card", rail).forEach((card, i) => {
    const device = devices[i];
    const photo = rigPhoto(device);
    if (photo && device.online && (device.kind !== "totalmix" || device.primary)) {
      const scan = madiUnitByID(device.id);
      card.prepend(rigPanel(photo, "front", device, scan, headerScreens));
    }
    if (device.id === focused) card.focus();
  });
  headerLamps = $$(".rig-led[data-lamp]", rail);
  updateCardFacts(devices);
  if (rail.dataset.wired === "1") return;
  rail.dataset.wired = "1";
  const open = (event) => {
    const card = event.target.closest(".device-card");
    if (!card?.dataset.device) return;
    event.preventDefault();
    openDevice(card.dataset.device);
  };
  rail.addEventListener("click", open);
  rail.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") open(event);
  });
}
/* Device detail, laid out after RME's MIDI Remote front-panel view: labelled
 * field blocks with lit values, then whatever state the device reports. */
function openDevice(id) {
  state.deviceId = id;
  $('.tab[data-view="device"]').hidden = false;
  switchView("device");
  renderDevice();
}
function devField(label, value, level) {
  return `<div class="dev-field"><span>${esc(label)}</span>` +
    `<b${level ? ` data-state="${level}"` : ""}>${esc(value)}</b></div>`;
}
function devBlock(title, body) {
  return `<div class="dev-block"><h3>${esc(title)}</h3>${body}</div>`;
}
function renderDevice() {
  const host = $("#device-detail");
  const devices = state.devices || [];
  /* Open on the first device rather than on nothing.
   *
   * state.deviceId is only set by clicking the rail, so arriving at the tab
   * any other way - the nav, a #device link, a reload that remembers the
   * view - left it unset and fell into the branch below, which says "that
   * device is no longer reported". Nothing had gone missing and nothing had
   * ever been picked; the page was reporting a device loss that had not
   * happened, on a tab the user had simply opened. The two cases need
   * different words, and the first needs no words at all - just show a
   * device. */
  if (!state.deviceId && devices.length) state.deviceId = devices[0].id;
  const device = devices.find((d) => d.id === state.deviceId);
  if (!device) {
    host.innerHTML = devices.length
      ? `<p class="empty">That device is no longer reported.</p>`
      : `<p class="empty">No devices yet. RMEdiy lists them as it finds them.</p>`;
    $("#device-title").textContent = "";
    return;
  }
  $("#device-title").textContent = `${device.name} · ${device.transport}`;
  if (device.kind !== "network") host.dataset.net = "";
  else if (netUnitDrawn(host, device)) return;

  const blocks = [devBlock("Identity", [
    devField("Model", device.model || "--"),
    devField("Transport", device.transport || "--"),
    devField("State", device.status, device.online ? "good" : "bad"),
    devField("Detail", device.detail || "--"),
  ].join(""))];

  if (device.kind === "totalmix") {
    blocks.push(...controlRoomBlocks(), ...fxBlocks(), ...snapshotBlock(),
      ...durecBlock(), ...totalmixBlocks(device));
  }
  if (device.kind === "madi") blocks.push(...madiBlocks(device));
  if (device.kind === "network") blocks.push(...networkBlocks(device));
  if (device.kind === "adi2") blocks.push(...adiBlocks());

  host.innerHTML = `<div class="dev-grid">${blocks.join("")}</div>`;
  wireDeviceControls();
}
function controlRoomBlocks() {
  if (!ctlHas("/controlroom/mainout") && !ctlHas("/controlroom/dim")) return [];
  const blocks = [];

  blocks.push(devBlock("Control room", [
    ctlToggle("/controlroom/dim", "Dim"),
    ctlToggle("/controlroom/mainmono", "Mono"),
    ctlToggle("/controlroom/speakerb", "Speaker B"),
    ctlToggle("/controlroom/talkback", "Talkback"),
    ctlToggle("/controlroom/externalin", "External in"),
    ctlToggle("/controlroom/mutefx", "Mute FX"),
    ctlToggle("/controlroom/linkab", "Link A/B"),
    ...ROOM_LEVELS.map((k) => ctlNumber(k.addr, k.name, k.unit, k.step, k)),
  ].join("")));

  blocks.push(devBlock("Monitoring routing", ROOM_ASSIGN.map(ctlChannel).join("")));

  const global = [
    ctlToggle("/globalmute", "TotalMix's global mute"),
    ctlToggle("/globalsolo", "Global solo"),
  ].filter(Boolean).join("");
  if (global) blocks.push(devBlock("Global", global));

  const groups = [1, 2, 3, 4].flatMap((n) => [
    ctlToggle(`/fadergroup/${n}`, `Fader ${n}`),
    ctlToggle(`/mutegroup/${n}`, `Mute ${n}`),
    ctlToggle(`/sologroup/${n}`, `Solo ${n}`),
  ]).join("");
  if (groups) blocks.push(devBlock("Groups", groups));

  return blocks;
}
function fxBlocks() {
  return FX_RACK.filter((fx) => ctlHas(fx.enable)).map((fx) => devBlock(fx.title, [
    ctlToggle(fx.enable, "Enabled"),
    ...[fx.select, ...(fx.selects || [])].map((s) => ctlSelect(s.addr, s.cap, s.names)),
    ...fxKnobs(fx).map((k) => ctlNumber(k.addr, k.cap, k.unit, k.step, k)),
  ].join("")));
}
/* TotalMix reports each slot as 0 off, 2 active or 3 active and changed since
 * it was loaded. */
function snapshotSlots(cls, label) {
  const out = [];
  for (let i = 1; i <= 8; i += 1) {
    const addr = `/snapshot/load/${i}`;
    if (!ctlHas(addr)) continue;
    const mark = snapshotMark(addr);
    out.push(`<button class="${cls}" data-ctl="${addr}" data-ctl-kind="action" data-snap="${mark}"`
      + ` title="${esc(snapshotTitle(i))}"${state.canWrite ? "" : " disabled"}>${esc(snapshotName(i) || `${label}${i}`)}</button>`);
  }
  return out.join("");
}
const snapshotName = (i) => slotName("snapshot", i);
const snapshotTitle = (i) => `Load snapshot ${i}${snapshotName(i) ? `, ${snapshotName(i)}` : ""}`;
function snapshotMark(address) {
  const v = Number(ctlValue(address));
  return v === 3 ? "changed" : v === 2 ? "active" : "";
}
function snapshotBlock() {
  const slots = snapshotSlots("chip", "");
  return slots ? [devBlock("Snapshots", `<div class="ctl-row">${slots}</div>`)] : [];
}
function durecBlock() {
  const st = ctlValue("/durec/state");
  if (st === null) return [];
  return [devBlock("DURec", devField("State", String(st)))];
}
function wireDeviceControls() {
  wireControlHost($("#device-detail"), renderDevice);
}
function totalmixBlocks(device) {
  const extra = device.extra || {};
  const meters = totalMixMeters();
  const blocks = [devBlock("OSC", [
    devField("Dialect", extra.observed_mode || extra.mode || "--",
      extra.mode_mismatch ? "bad" : "good"),
    devField("Configured", extra.mode || "--"),
    devField("Send to", `${extra.host || ""}:${extra.port || ""}`),
    devField("Listen", `:${extra.listen_port || ""}`),
    devField("Parse errors", String(extra.parse_errors ?? 0),
      extra.parse_errors ? "bad" : "idle"),
    devField("Cached", extra.restored ? "yes" : "no", extra.restored ? "idle" : "good"),
    devField("Peak hold",
      !extra.hold_feed?.port ? "held here"
        : extra.hold_feed.live && extra.hold_feed.short ? "held here (TotalMix's is short)"
        : extra.hold_feed.live ? `TotalMix, from :${extra.hold_feed.port}`
        : `held here (nothing on :${extra.hold_feed.port})`,
      extra.hold_feed?.live ? "good" : "idle"),
  ].join(""))];

  blocks.push(devBlock("Signal", [
    devField("Channels", String(state.channels.length)),
    devField("Metered", String(meters), meters ? "good" : "idle"),
    devField("Sends", String((state.sends || []).length)),
    devField("Main out", `${formatDB(extra.master)} dB`),
  ].join("")));

  const reported = extra.reported || {};
  if (Object.keys(reported).length) {
    blocks.push(devBlock("Reported", Object.entries(reported)
      .map(([k, v]) => devField(k === "dsp" ? "DSP load" : k, String(v))).join("")));
  }

  // Which sources feed the selected submix, as the mixer highlight shows.
  const destinations = [...new Set((state.sends || []).map((x) => x.destination))].sort((a, b) => a - b);
  if (destinations.length) {
    blocks.push(devBlock("Submix destinations", destinations.slice(0, 16).map((d) => {
      const feeding = (state.sends || []).filter((x) => x.destination === d && sendIsOpen(x)).length;
      const channel = state.channelsByKey.get(`out/${d}`);
      return devField(channel ? channel.name : `Output ${d + 1}`, `${feeding} src`, feeding ? "good" : "idle");
    }).join("") + (destinations.length > 16 ? `<p class="hint">+${destinations.length - 16} more in the mixer</p>` : "")));
  }
  return blocks;
}
function adiBlocks() {
  const adi = state.status?.adi || {};
  const sync = state.status?.meter_sync || {};
  return [
    devBlock("MIDI", [
      devField("In port", String(adi.midi_port_in ?? "--")),
      devField("Out port", String(adi.midi_port_out ?? "--")),
      devField("Status", adi.status_loaded ? "synced" : "waiting", adi.status_loaded ? "good" : "idle"),
      devField("Parameter sets", String(adi.parameter_sets ?? 0)),
    ].join("")),
    devBlock("Meter colour", [
      devField("Screen sync", sync.enabled ? "on" : "off", sync.enabled ? "good" : "idle"),
      devField("Detected", sync.detected?.hex || "--"),
      devField("Maps to", sync.mapped_name || "--"),
    ].join("")),
  ];
}
/* The MADI panel mirrors what RME's MIDI Remote shows. The decoded state
 * comes first, because that is what anybody reading this wants; the raw
 * register dump stays underneath it for the indices the manual's table does
 * not name. Both models are decoded - see madiFacts. */
function madiBlocks(device) {
  const madi = madiUnitByID(device.id) || {};
  const params = madi.parameters || {};
  const entries = Object.entries(params).sort((a, b) => Number(a[0]) - Number(b[0]));

  const blocks = [devBlock("Remote", [
    devField("Model id", `0x${(madi.model_id || 0).toString(16)}`),
    devField("Device id", String(madi.device_id ?? "--")),
    devField("MIDI port", rigPortName(madi.port_name) || "--"),
    devField("Last seen", madi.first_seen ? new Date(madi.first_seen).toLocaleTimeString() : "--"),
    devField("Parameters", String(entries.length), entries.length ? "good" : "idle"),
  ].join(""))];

  const facts = madiFacts(madi);
  if (facts.length) {
    blocks.push(devBlock("Reported state", facts.map(
      ([k, v, tone]) => devField(k, v ?? "?", tone)).join("")));
  }

  const report = madiReportHTML(madi.report);
  if (report) blocks.push(`<div class="dev-block" style="grid-column:1/-1">${report}</div>`);

  if (entries.length) {
    blocks.push(`<div class="dev-block" style="grid-column:1/-1">
      <h3>Raw registers</h3>
      <p class="hint" style="margin-bottom:6px">
        Every parameter as the device returned it, by index. The named state
        above is decoded from these; the rest are indices RME's published
        table does not give a meaning.
      </p>
      <div class="dev-params">${entries.map(([index, value]) =>
        `<div class="dev-param" data-zero="${Number(value) ? 0 : 1}">` +
        `<i>P${String(index).padStart(2, "0")}</i><b>${value}</b></div>`).join("")}</div>
    </div>`);
  }
  return blocks;
}
function deviceCard(device) {
  const level = device.status === "dialect!" ? "warn" : device.online ? "good" : "bad";
  return `<article class="device-card" role="button" tabindex="0" data-state="${level}"
    data-device="${esc(device.id)}" title="${esc(device.transport)}">
    <div class="card-text"><span class="name">${esc(device.name)}</span>
    <span class="state">${esc(device.online ? device.status : "Offline")}</span>
    <dl class="card-facts"></dl></div></article>`;
}
/* The few readings beside each picture in the header. Only what the device
 * reported, so a card can hold fewer. */
const CARD_FACTS = {
  adi2: /^(clock|SPDIF in|AES in)/, totalmix: /^(DSP load|channels|mode)$/,
  madi: /^(clock|MADI block|digital in|format|lock|MADI input)$/,
  network: /^(clock|clock state|preset)$/,
};
/* The first part of a long reading. The whole of it is the tooltip. */
function shortFact(value) {
  const text = String(value).replace(/ \(.*\)$/, "");
  if (text.length <= 18) return text;
  return text.includes(" · ") ? text.split(" · ")[0] : text.split(", ").slice(0, 2).join(", ");
}
function updateCardFacts(devices) {
  $$("#device-rail .device-card").forEach((card, i) => {
    const device = devices[i];
    const host = $(".card-facts", card);
    if (!device || !host) return;
    const madi = madiUnitByID(device.id);
    const rows = device.online === false ? []
      : rigFacts(device, madi).filter(([name, value]) => CARD_FACTS[device.kind]?.test(name) && value).slice(0, 3);
    const html = rows.map(([name, value]) => `<div title="${esc(`${name}: ${value}`)}"><dt>${esc(name.split(",")[0])}</dt><dd>${esc(shortFact(value))}</dd></div>`).join("");
    if (host.dataset.html !== html) { host.dataset.html = html; host.innerHTML = html; }
  });
}
/* Every connected device in a few lines, on the overview. The rows are picked
 * from the ones the Hardware page shows, so the two cannot disagree. */
const QUICK_FACTS = {
  adi2: /^(clock|AES in|SPDIF in|phones|fault|last reply)/,
  totalmix: /^(mode|channels|DSP load|last feedback|parse errors)/,
  madi: /^(clock|digital in|analog in|active input|format|MADI|lock|sync)/i,
  network: /^(name|clock|MADI|temperature|preset)/i,
};
function renderDeviceQuick() {
  const host = $("#device-quick");
  if (!host) return;
  const html = (state.devices || []).map((device) => {
    const madi = device.kind === "madi" ? madiUnitByID(device.id) : null;
    const want = QUICK_FACTS[device.kind];
    const rows = rigFacts(device, madi).filter(([name]) => want?.test(name)).slice(0, 6);
    if (device.online === false) rows.unshift(["status", "not answering", "bad"]);
    if (!rows.length) return "";
    return `<div class="dev-block" data-device="${esc(device.id)}" title="Open this device">`
      + `<h3>${esc(device.name || device.model)}</h3>`
      + `${rows.map(([name, value, tone]) => devField(name, value ?? "--", tone)).join("")}</div>`;
  }).join("");
  const next = html ? `<div class="dev-grid">${html}</div>` : `<p class="empty">No device connected.</p>`;
  if (host.dataset.html === next) return;
  host.dataset.html = next;
  host.innerHTML = next;
}
