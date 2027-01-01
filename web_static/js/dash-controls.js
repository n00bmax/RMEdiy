/* Dashboard cards that control something or show how the equipment is.
 *
 * Each is mounted into its card once and gives back a function that brings it up
 * to date. The controls themselves are the ones the Overview and the mixer use. */

/* Rebuilds a card only when its markup differs, so a press is never lost to a
 * button being replaced under the finger. */
function mountMarkup(host, markup, refresh = () => {}) {
  let shown = null;
  return () => {
    const html = markup();
    if (html !== shown) { shown = html; host.innerHTML = html; }
    refresh(host);
  };
}
const DASH_ROOM = [["/globalmute", "TM mute"], ["/controlroom/dim", "Dim"], ["/controlroom/mainmono", "Mono"],
  ["/controlroom/speakerb", "Speaker B"], ["/controlroom/talkback", "Talkback"], ["/controlroom/externalin", "External in"],
  ["/controlroom/mutefx", "Mute FX"]];
function dashRoomMarkup() {
  const present = DASH_ROOM.filter(([address]) => ctlHas(address));
  if (!present.length) return '<p class="empty">TotalMix has not reported its control room yet.</p>';
  const key = present.map(([address, label]) => [address, label, state.canWrite]).join();
  if (dashRoomMarkup.key !== key) {
    dashRoomMarkup.key = key;
    dashRoomMarkup.html = `<div class="dash-keys">${ctlHas("/output/0/mute") ? muteAllButton() : ""}${present.map(([address, label]) => railSwitch(address, label, address === "/globalmute" ? GLOBAL_MUTE_IS : label)).join("")}</div>`;
  }
  return dashRoomMarkup.html;
}
function dashScenesMarkup() {
  const lock = state.canWrite ? "" : " disabled";
  const slots = [];
  for (let i = 1; i <= 8; i += 1) {
    if (ctlHas(`/snapshot/load/${i}`)) slots.push(`<button class="rail-slot" data-ctl="/snapshot/load/${i}" data-ctl-kind="action" data-snap="" title="${esc(snapshotTitle(i))}"${lock}>${i}${snapshotName(i) && ` ${esc(snapshotName(i))}`}</button>`);
  }
  const saved = (scenes || []).map((s) =>
    `<button class="rail-slot" data-dash-scene="${esc(s.id)}"${lock}>${esc(s.name)}</button>`).join("");
  return (slots.length ? `<h3>TotalMix snapshots</h3><div class="dash-keys dash-keys--small">${slots.join("")}</div>` : "")
    + `<h3>RMEdiy scenes</h3>${saved ? `<div class="dash-keys">${saved}</div>` : '<p class="hint">None saved. Save one in the mixer.</p>'}`;
}
/* The events are asked for every ten seconds, and only while a card shows them. */
let dashEvents = { list: [], at: -Infinity };
async function loadDashEvents() {
  if (performance.now() - dashEvents.at < 10000) return;
  dashEvents.at = performance.now();
  try { dashEvents.list = (await request("/api/connections")).events || []; } catch { /* the list keeps what it had */ }
}
function dashEquipmentMarkup() {
  loadDashEvents();
  const parts = linkParts(liveSocket?.readyState === 1, state.devices);
  const events = dashEvents.list.slice(0, 6);
  return `<ul class="dash-parts">${parts.map((p) => `<li data-up="${p.up ? 1 : 0}"><b>${esc(p.name)}</b><span>${esc(p.note)}</span></li>`).join("")}</ul>`
    + (events.length ? `<h3>Last changes</h3><ul class="dash-parts dash-parts--events">${events.map((e) =>
      `<li><time>${esc(linkEventTime(e.at))}</time><b>${esc(e.name)}</b><span>${esc(linkEventText(e))}</span></li>`).join("")}</ul>` : "");
}
const dashAgo = (iso) => {
  if (!iso) return "never";
  const secs = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return secs < 90 ? `${Math.round(secs)} s ago` : `${Math.round(secs / 60)} min ago`;
};
function dashAdiMarkup() {
  const adi = state.status?.adi;
  if (!adi?.name) return '<p class="empty">No ADI-2 connected.</p>';
  const io = adi.device_status?.seen ? adi.device_status.io : null;
  const volume = (address) => { const level = adiNamed("Volume", address)?.value; return level === undefined ? [] : `${Number(level).toFixed(1)} dB${speakerReading(`adi:${address}`).mute ? ", muted" : ""}`; };
  const more = meterOpts.extraFigures === "off" ? [] : [...adi2Outputs().map(([address, name]) => [name, volume(address)]),
    ...adiIOFacts(adi.device_status, adi.id === 0x71).filter(([name]) => /^(AES|SPDIF|phones|fault)/.test(name)).map(([name, says]) => [name[0].toUpperCase() + name.slice(1), says])]
    .filter(([, says]) => says.length);
  const rows = [["Device", adi.name], ["Clock", [io?.rate, io?.clock].filter(Boolean).join(", ") || "not reported"], ...more,
    ["MIDI ports", `in ${adi.midi_port_in}, out ${adi.midi_port_out}`],
    ["Settings", adi.status_loaded ? `${adi.parameter_sets} groups read` : "not read yet"],
    ["Last reply", dashAgo(adi.last_update)], ["Last change", dashAgo(adi.last_change)]];
  return `<dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(String(v))}</dd>`).join("")}</dl>`;
}
/* The Meters page's list of highest levels. A name opens that channel there. */
function mountHighest(host, o) {
  host.addEventListener("click", (event) => {
    const row = event.target.closest("[data-key]");
    if (!row || isEmbedded()) return;
    chooseMeterChannel(row.dataset.key);
    switchView("meters");
  });
  const bus = { in: "input", pb: "playback", out: "output" }[dashBusCode(o.bus)] || "all";
  return mountMarkup(host, () => `<p class="hint">Since ${clockTime(session.since)}, on this page</p><div class="session-list">${sessionMarkup(bus)}</div>`);
}
const DASH_CONTROLS = {
  volume: {
    name: "Volume and mute", w: 4, h: 6, opts: ["target"],
    mount: (host, o) => overviewMonitor.mount(host, o.target || ""),
  },
  speakers: {
    name: "Speaker sets", w: 6, h: 5, opts: [],
    mount: (host) => {
      const panel = document.createElement("div");
      panel.className = "speaker-panel";
      host.append(panel);
      return mountSpeakers(panel, '<p class="empty">No speaker sets yet. Make them on the Overview.</p>');
    },
  },
  quickmix: {
    name: "Quick mix", w: 12, h: 8, opts: ["quick", "chans"],
    mount: (host, o) => mountQuickMix(host, o), onlyDraws: true,
  },
  hardware: {
    name: "Hardware picture", w: 6, h: 4, opts: ["hardware"],
    mount: (host, o) => mountHardware(host, o), onlyDraws: true,
  },
  room: {
    name: "Control room", w: 4, h: 4, opts: [],
    mount: (host) => {
      wireControlHost(host, () => updateControlNodes(host));
      return mountMarkup(host, dashRoomMarkup, updateControlNodes);
    },
  },
  scenes: {
    name: "Snapshots and scenes", w: 4, h: 4, opts: [],
    mount: (host) => {
      if (scenes === null) loadScenes();
      wireControlHost(host, () => updateControlNodes(host));
      host.addEventListener("click", (event) => {
        const scene = event.target.closest("[data-dash-scene]");
        if (scene) sceneAction("recall", scene.dataset.dashScene);
      });
      return mountMarkup(host, dashScenesMarkup, updateControlNodes);
    },
  },
  adi: { name: "ADI-2 status", w: 4, h: 7, opts: [], mount: (host) => mountMarkup(host, dashAdiMarkup) },
  lighting: {
    name: "PC lighting", w: 6, h: 7, opts: [],
    mount: (host) => mountLighting(host),
  },
  equipment: {
    name: "Equipment", w: 4, h: 7, opts: [],
    mount: (host) => mountMarkup(host, dashEquipmentMarkup),
  },
};
function dashTargetField(o) {
  const groups = new Map();
  for (const t of overviewMonitor.targets()) {
    if (!groups.has(t.group)) groups.set(t.group, []);
    groups.get(t.group).push(t);
  }
  return `<label class="field"><span>Volume of</span><select data-dopt="target"><option value="">The main output</option>`
    + [...groups].map(([name, list]) => `<optgroup label="${esc(name)}">${list.map((t) =>
      `<option value="${esc(t.id)}"${t.id === o.target ? " selected" : ""}>${esc(t.name)}</option>`).join("")}</optgroup>`).join("")
    + "</select></label>";
}
/* A dashboard alone on the screen: full screen here, or a window of its own to
 * move to a second monitor. */
function wireDashPresent() {
  wireFullScreen($("#dash-full"), $("#dash"));
  $("#dash-window").addEventListener("click", () => {
    if (!window.open(dashLink(true), "_blank", "popup,width=1280,height=800")) notify("The browser blocked the new window", "warn");
  });
}
