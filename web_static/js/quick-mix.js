/* Quick mix: a few channels with their level, meter, mute and solo, as a card. The
 * levels are the ones they have in one mix, the main output's unless another is chosen. */

const QUICK_MOST = 16;
const quickInto = (o) => (o.into ? Number(o.into) : ctlValue("/controlroom/mainout") ?? state.mainDestination ?? null);
/* The channels of a card. Nothing chosen means the favourites, and without any of those
 * the ones that are heard in this mix now. */
function quickChannels(o) {
  if (o.chans) return stripLeaders(dashChannels(o.chans));
  const marked = stripLeaders(state.channels.filter(isFavourite));
  if (marked.length) return marked.slice(0, QUICK_MOST);
  const heard = sendLookup(quickInto(o));
  return stripLeaders(state.channels.filter((c) => c.type !== "output")).filter((c) => (heard.get(c.key)?.level ?? MIN_DB) > MIN_DB).slice(0, 8);
}
function quickField(o) {
  const outputs = stripLeaders(state.channels.filter((c) => c.type === "output"));
  return `<label class="field"><span>Mix to</span><select data-dopt="into"><option value="">The main output</option>`
    + outputs.map((c) => `<option value="${c.index}"${String(c.index) === o.into ? " selected" : ""}>${esc(c.name)}</option>`).join("")
    + '</select></label><p class="hint">Choose no channels to show your favourites from the mixer, or else what is playing into this mix.</p>';
}
function quickChannelMarkup(ch) {
  const second = ch.type === "output" ? "" : '<button type="button" class="chip" data-quick="solo" aria-pressed="false">S</button>';
  const kind = { input: "in", playback: "play", output: "out" }[ch.type];
  return `<div class="quick-channel" data-bus="${ch.type}" data-key="${esc(ch.key)}">
    <header><b title="${esc(ch.name)}">${esc(ch.name)}</b><small>${kind} ${stripKeys(ch).map((k) => Number(k.split("/")[1]) + 1).join("/")}</small></header>
    <div class="quick-body">
      <div class="quick-meter"><div class="strip-scale">${stripScaleMarkup()}</div><canvas aria-hidden="true"></canvas></div>
      <div class="fader-rail"><div class="fader-ticks">${stripTicksMarkup()}</div><input class="fader" type="range" min="0" max="${FADER_TOP}" step="1" aria-label="${esc(ch.name)} level"></div>
    </div>
    <button type="button" class="quick-level" title="Type a level in dB">--</button>
    <div class="quick-keys"><button type="button" class="chip" data-quick="mute" aria-pressed="false">M</button>${second}</div>
  </div>`;
}
function paintQuickMeter(node, ch, now) {
  const canvas = node.canvas, box = canvas.parentElement;
  const { w, h } = boxSize(box);
  if (w < 4 || h < 30) return;
  const ctx = hidpi(canvas, w, h);
  ctx.clearRect(0, 0, w, h);
  const keys = stripKeys(ch), wide = Math.min(12, Math.floor((w - 4 - (keys.length - 1) * 2) / keys.length));
  const left = Math.round((w - keys.length * wide - (keys.length - 1) * 2) / 2);
  keys.forEach((key, i) => {
    const values = meterValues(key, "digital");
    if (!values.length) return;
    const db = ballistic(`strip:${ch.key}:${i}`, Math.max(...values), now);
    const average = stripMeters() === "peak" ? undefined : rmsReading([key], now, "digital")?.avg;
    const held = state.peakHold ? heldMark(ch.key, key, i, keys.length, db, now) : null;
    drawLaneBar(ctx, { at: left + i * (wide + 2), wide, h, ramp: laneRamp(ctx, h), lit: rulerPercent(average ?? db) / 100,
      soft: stripMeters() === "both" && average !== undefined ? rulerPercent(db) / 100 : 0, held: held > METER_END ? rulerPercent(held) / 100 : null });
  });
}
function mountQuickMix(host, o) {
  let shape = null, picked = null, nodes = [], show = "all";
  const target = (ch) => ({ id: `ch:${ch.key}`, device: (state.devices || []).find((d) => d.kind === "totalmix" && d.primary) || {},
    online: Boolean(state.status?.totalmix?.online), output: ch, into: ch.type === "output" ? undefined : quickInto(o) });
  const channelOf = (el) => state.channelsByKey.get(el.closest(".quick-channel")?.dataset.key);
  const levelKey = (ch) => overviewMonitor.key(target(ch), "volume");
  const levelOf = (ch) => overviewMonitor.value(target(ch), "volume");
  const setLevel = (ch, db) => { if (state.canWrite) overviewMonitor.send(target(ch), "volume", db); };
  const solo = (ch) => soloAddress(ch, quickInto(o));
  wireDragOnly(host);
  wireFaderKeys(host);
  host.addEventListener("input", (event) => {
    const ch = event.target.classList.contains("fader") && channelOf(event.target);
    if (ch) setLevel(ch, faderDb(Number(event.target.value)));
  });
  host.addEventListener("click", (event) => {
    const filter = event.target.closest("[data-quick-show]");
    if (filter) { show = filter.dataset.quickShow; shape = null; return; }
    const ch = channelOf(event.target);
    if (!ch) return;
    const readout = event.target.closest(".quick-level");
    if (readout) {
      typeLevel(readout, { now: () => levelOf(state.channelsByKey.get(ch.key)), min: MIN_DB, max: MAX_DB, label: `${ch.name} level`,
        key: levelKey(ch), off: true, apply: (db) => setLevel(ch, db) });
      return;
    }
    const kind = event.target.closest("[data-quick]")?.dataset.quick;
    if (kind === "mute") switchChannel(ch, "mute", refresh);
    else if (kind === "solo") sendControl(solo(ch), ctlOn(solo(ch)) ? 0 : 1, refresh);
  });
  function build() {
    // The first list stays while the card does, or a level pulled down would take its channel away.
    if (o.chans || !picked?.length) picked = quickChannels(o).map((c) => c.key);
    const all = picked.map((k) => state.channelsByKey.get(k)).filter(Boolean);
    const next = JSON.stringify([show, state.canWrite, all.map((c) => [c.key, c.name, stripKeys(c), meterOpts.channelColours?.[c.key]])]);
    if (next === shape) return;
    shape = next;
    const types = new Set(all.map((c) => c.type));
    const names = { all: "All channels", input: "Inputs", playback: "Playback", output: "Outputs" };
    const filter = types.size < 2 ? "" : `<div class="segmented quick-filter" role="group" aria-label="Channels shown">${["all", ...types].map((t) =>
      `<button type="button" data-quick-show="${t}" aria-pressed="${t === show}"${t === show ? ' class="is-active"' : ""}>${names[t]}</button>`).join("")}</div>`;
    const shown = all.filter((c) => show === "all" || c.type === show);
    host.innerHTML = all.length ? `${filter}<div class="quick-mix">${shown.map(quickChannelMarkup).join("")}</div>`
      : '<p class="empty">Nothing is playing into this mix. Choose channels under Options.</p>';
    nodes = $$(".quick-channel", host).map((root) => ({ key: root.dataset.key, root, canvas: $("canvas", root), fader: $(".fader", root), level: $(".quick-level", root), mute: $('[data-quick="mute"]', root), solo: $('[data-quick="solo"]', root) }));
    for (const node of nodes) {
      const own = meterOpts.channelColours?.[node.key];
      if (own) node.root.style.setProperty("--hue", own);
      watchSize(node.canvas.parentElement);
    }
    invalidateWidths();
  }
  function refresh() {
    for (const node of nodes) {
      const ch = state.channelsByKey.get(node.key);
      if (!ch) continue;
      const level = levelOf(ch), off = !state.canWrite || level == null;
      for (const el of [node.fader, node.level, node.mute, node.solo]) if (el && el.disabled !== off) el.disabled = off;
      setText(node.level, level == null ? "--" : level <= MIN_DB ? "−∞" : level.toFixed(1));
      if (!draggingControl) setFader(node.fader, level ?? MIN_DB);
      node.root.classList.toggle("is-muted", setStripSwitch(node.mute, ch, "mute"));
      if (node.solo) setStripSwitch(node.solo, ch, "solo", quickInto(o));
    }
  }
  const update = (now) => {
    if (textFrame) { build(); refresh(); }
    for (const node of nodes) {
      const ch = state.channelsByKey.get(node.key);
      if (ch) paintQuickMeter(node, ch, now);
    }
  };
  update.everyFrame = true;
  return update;
}
