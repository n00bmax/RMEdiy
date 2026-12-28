/* Overview monitor controls and stereo meters. Loaded before app.js.
 * The console supplies shared state, REST writes and canvas helpers at call time.
 * The existing animation frame owns painting and the text refresh cadence. */
const overviewMonitor = (() => {
  // Each room can monitor a different endpoint. An ADI-2 reports gain, but
  // no audio samples, so remember its upstream meter pair separately.
  const monitor = { layout: "grouped", selected: null, feeds: {}, pairs: {}, cards: [] };
  try {
    if (localStorage.getItem("rmediy.monitorLayout") === "split") monitor.layout = "split";
    const saved = JSON.parse(localStorage.getItem("rmediy.monitors"));
    if (Array.isArray(saved)) monitor.selected = saved;
    monitor.feeds = JSON.parse(localStorage.getItem("rmediy.feeds")) || {};
  } catch { /* per-tab preferences */ }

  function monitorOptions(node, entries, value) {
    const signature = JSON.stringify(entries);
    if (node.dataset.choices !== signature) {
      node.dataset.choices = signature;
      node.innerHTML = entries.map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join("");
    }
    if (node.value !== value) node.value = value;
    node.disabled = entries.length < 2;
  }

  // Only use reported values. Clock source alone does not prove input lock.
  function updateContext(connected = !liveSocket || liveSocket.readyState === 1) {
    const clock = $("#monitor-clock");
    const snapshot = $("#monitor-snapshot");
    const adi = state.status?.adi;
    const io = connected && adi?.device_status?.seen && state.devices?.some(d => d.kind === "adi2" && d.online)
      ? adi.device_status.io : null;
    const timing = [io?.rate, io?.clock].filter(Boolean).join(" · ");
    setText(clock, timing ? "ADI-2  " + timing : "");
    setHidden(clock, !timing);

    let slot = 0, mark = "";
    if (connected && state.status?.totalmix?.online) {
      for (let i = 1; i <= 8; i++) {
        const current = snapshotMark("/snapshot/load/" + i);
        if (!current) continue;
        if (slot) { slot = 0; break; } // Incomplete transition between snapshots.
        slot = i;
        mark = current;
      }
    }
    if (snapshot.dataset.mark !== mark) snapshot.dataset.mark = mark;
    setText(snapshot, slot ? "Snapshot " + slot + (mark === "changed" ? " · modified" : "") : "");
    setHidden(snapshot, !slot);
  }

  function updateMonitor() {
    updateContext();
    const targets = [];
    const feeds = [];
    const devices = (state.devices || []).filter((d) => d.status !== "absent");
    for (const device of devices) {
      if (device.kind === "adi2") {
        for (const section of state.adiModel?.sections || []) {
          const params = state.adiModel.params[section.address] || [];
          const find = (name) => params.find((p) => p.name === name);
          const volume = find("Volume");
          if (!volume || ![3, 6, 9].includes(section.address)) continue;
          targets.push({ id: "adi:" + section.address, name: device.name + " · " + section.name,
            online: device.online && state.status?.adi?.status_loaded, volume, mute: find("Mute"), dim: find("Dim") });
        }
      }
      if (device.kind !== "totalmix") continue;
      const pair = monitor.pairs[device.id];
      const primary = device.primary;
      const main = primary ? ctlValue("/controlroom/mainout") : null;
      const output = primary ? state.channelsByKey.get("out/" + main) : pair?.output;
      const online = primary ? state.status?.totalmix?.online : pair?.online;
      const label = device.name + " · " + (output?.name || "Main");
      const prefix = "monitor/" + encodeURIComponent(device.id);
      const keys = !online || !output ? [] : primary
        ? [output.key, "out/" + (output.index + 1)]
        : [prefix + "/left/" + output.index, prefix + "/right/" + output.index];
      const target = { id: "tm:" + device.id, name: label, online, device, output, keys,
        dim: primary ? ctlValue("/controlroom/dim") : pair?.dim };
      targets.push(target);
      feeds.push(target);
      if (primary) {
        for (const ch of state.channels) {
          if (ch.type !== "output" || ch.index % 2) continue;
          feeds.push({ id: device.id + ":" + ch.index,
            name: device.name + " · " + ch.name + " (" + (ch.index + 1) + "/" + (ch.index + 2) + ")",
            keys: online ? [ch.key, "out/" + (ch.index + 1)] : [] });
        }
      }
    }
    const selected = monitor.selected || targets.filter((t) => t.device || t.id === "adi:3").map((t) => t.id);
    const picker = $("#monitor-choices");
    const choices = targets.map((t) => `<label><input type="checkbox" value="${esc(t.id)}"> ${esc(t.name)}</label>`).join("")
      || '<span class="hint">No controllable outputs found</span>';
    if (picker.dataset.choices !== choices) {
      picker.dataset.choices = choices;
      picker.innerHTML = choices;
      for (const input of $$("input", picker)) input.checked = selected.includes(input.value);
    }
    const visible = targets.filter((t) => selected.includes(t.id));
    const grid = $("#monitor-grid");
    const signature = JSON.stringify(visible.map((t) => [t.id, t.name, t.output?.id, t.volume]));
    if (grid.dataset.signature !== signature || grid.dataset.layout !== monitor.layout) {
      grid.dataset.signature = signature;
      grid.dataset.layout = monitor.layout;
      grid.innerHTML = visible.length ? "" : '<p class="hint">Choose a monitor in Outputs when a device is available.</p>';
      if (visible.length && monitor.layout === "grouped") {
        grid.innerHTML = '<section class="panel monitor-bank" aria-label="Controls"></section>'
          + '<section class="panel meter-bank" aria-label="Meters"></section>';
      }
      monitor.cards = visible.map((t) => buildMonitorCard(grid, t));
      invalidateWidths();
    }
    monitor.cards.forEach((card, i) => {
      const t = visible[i];
      card.target = t;
      const id = t.device ? t.id : monitor.feeds[t.id] || feeds[0]?.id || "";
      const feed = feeds.find((f) => f.id === id);
      const options = (t.device ? [t] : feeds).map((f) => [f.id, f.name]);
      if (t.device && monitor.layout === "grouped") {
        const index = t.output?.index;
        options[0][1] = index == null ? "Main unavailable" : `Outputs ${index + 1}/${index + 2}`;
      }
      if (!feed) options.unshift([id, "No meter source"]);
      monitorOptions(card.select, options, id);
      card.cells = (feed?.keys || []).map((key, j) => ({
        key: t.id + ":" + key, keys: [key], label: j ? "R" : "L",
      }));
      paintMonitor(card);
    });
  }

  function buildMonitorCard(grid, target) {
    const root = $("#monitor-template").content.firstElementChild.cloneNode(true);
    root.dataset.kind = target.device ? "totalmix" : "adi";
    $("h3", root).textContent = target.name;
    const spec = target.volume || { min: MIN_DB, max: MAX_DB, step: 0.1 };
    const dial = $(".monitor-dial", root);
    dial.innerHTML = knobMarkup({ ...spec, addr: target.id, cap: target.name + " volume" }, spec.min);
    const card = { target, dial: $(".knob", dial), input: $("input", dial),
      readout: $(".big-readout span", root), presets: $$("[data-level]", root),
      mute: $(".monitor-mute", root), dim: $(".monitor-dim", root),
      canvas: $("canvas", root), label: $(".meter-scale-label", root), select: $("select", root) };
    const presets = $(".monitor-presets", root);
    if (monitor.layout === "grouped") {
      const controls = $(".monitor-section", root);
      const signal = $(".monitor-signal", root);
      controls.dataset.kind = signal.dataset.kind = root.dataset.kind;
      $("label span", signal).textContent = target.name;
      $(".monitor-bank", grid).append(controls);
      $(".meter-bank", grid).append(signal);
    } else {
      grid.append(root);
    }
    wireDragOnly(dial);
    card.input.title = "Drag vertically to adjust · Shift for fine control";
    card.input.addEventListener("input", () => writeMonitor(card, "volume", Number(card.input.value)));
    card.select.setAttribute("aria-label", target.name + " meter source");
    card.select.addEventListener("change", () => {
      monitor.feeds[target.id] = card.select.value;
      try { localStorage.setItem("rmediy.feeds", JSON.stringify(monitor.feeds)); } catch { /* private mode */ }
      updateMonitor();
    });
    for (const field of ["mute", "dim"]) {
      const button = card[field];
      button.setAttribute("aria-label", field + " " + target.name);
      button.addEventListener("click", () =>
        writeMonitor(card, field, monitorValue(card.target, field) ? 0 : 1));
    }
    for (const button of card.presets) {
      button.addEventListener("click", () => {
        const level = Number(button.dataset.level);
        if (!riseAllowed(card.target.id, monitorValue(card.target, "volume"), level)) return;
        writeMonitor(card, "volume", level);
        presets.open = false;
      });
    }
    return card;
  }

  function monitorKey(t, field) {
    const param = t[field];
    return t.device ? "monitor:" + t.id + ":" + t.output?.id + ":" + field : param.address + "." + param.index;
  }

  function monitorValue(t, field) {
    if (!t?.online) return;
    if (!t.device) return t[field] ? displayValue(t[field]) : undefined;
    if (!t.output) return;
    return state.pending.get(monitorKey(t, field)) ??
      (field === "dim" ? t.dim : field === "volume" ? t.output.level : t.output.mute);
  }

  function paintMonitor(card) {
    const { target: t, input } = card;
    const level = monitorValue(t, "volume");
    const disabled = !state.canWrite || level == null;
    if (input.disabled !== disabled) input.disabled = disabled;
    const db = level == null ? "--" : level < MIN_DB && t.device ? "−∞" : level.toFixed(1);
    setText(card.readout, db);
    knobSet(card.dial, level ?? Number(input.min));
    if (!draggingControl && level != null && Number(input.value) !== level) input.value = level;
    for (const field of ["mute", "dim"]) {
      const button = card[field];
      const value = monitorValue(t, field);
      const locked = !state.canWrite || value == null;
      if (button.disabled !== locked) button.disabled = locked;
      setPressed(button, Boolean(value));
    }
    for (const button of card.presets) if (button.disabled !== disabled) button.disabled = disabled;
  }

  function writeMonitor(card, field, value) {
    if (!card.input.isConnected) return;
    const t = card.target;
    if (!state.canWrite || monitorValue(t, field) == null) return;
    const key = monitorKey(t, field);
    if (!t.device) {
      const { address, index } = t[field];
      queueWrite(key, "/api/adi/value", { address, index, value }, field);
    } else {
      const query = "?device=" + encodeURIComponent(t.device.id);
      if (field === "dim") {
        queueWrite(key, "/api/totalmix/control" + query, { address: "/controlroom/dim", value }, "Dim");
      } else {
        const action = field === "volume" ? "level" : "mute";
        queueWrite(key, "/api/totalmix/channel/" + t.output.id + "/" + action + query,
          { value: field === "mute" ? Boolean(value) : value }, action);
      }
    }
    paintMonitor(card);
  }

  function wireMonitor() {
    // Both faces use the same range input, drag handling and hardware state.
    const faces = $$("#monitor-face button");
    function showFace(face) {
      $("#monitor-grid").dataset.face = face;
      for (const button of faces) {
        const active = button.dataset.face === face;
        button.classList.toggle("is-active", active);
        setPressed(button, active);
      }
    }
    let face = "knobs";
    try {
      if (localStorage.getItem("rmediy.monitorFace") === "faders") face = "faders";
    } catch { /* private mode */ }
    showFace(face);
    for (const button of faces) {
      button.addEventListener("click", () => {
        showFace(button.dataset.face);
        try { localStorage.setItem("rmediy.monitorFace", button.dataset.face); } catch { /* private mode */ }
      });
    }
    const buttons = $$("#monitor-layout button");
    const markLayout = () => {
      for (const button of buttons) {
        const active = button.dataset.layout === monitor.layout;
        button.classList.toggle("is-active", active);
        setPressed(button, active);
      }
    };
    markLayout();
    for (const button of buttons) {
      button.addEventListener("click", () => {
        monitor.layout = button.dataset.layout;
        try { localStorage.setItem("rmediy.monitorLayout", monitor.layout); } catch { /* private mode */ }
        markLayout();
        updateMonitor();
      });
    }
    const picker = $("#monitor-picker");
    $("#monitor-choices").addEventListener("change", () => {
      monitor.selected = $$("#monitor-choices input:checked").map((node) => node.value);
      try { localStorage.setItem("rmediy.monitors", JSON.stringify(monitor.selected)); } catch { /* private mode */ }
      updateMonitor();
    });
    document.addEventListener("click", (event) => {
      if (picker.open && !picker.contains(event.target)) picker.open = false;
    });
    picker.addEventListener("keydown", (event) => {
      if (event.key === "Escape") picker.open = false;
    });
  }

  function paintMainVU(now, card) {
    const { cells, canvas, label } = card;
    const style = state.meterStyle;
    const loudest = paintMeterCells(now, canvas, cells, style, {
      minWidth: 200, fallbackWidth: 260, stackDorrough: true,
      forceCols: style === "digital" && !isVertical() ? 1 : 2,
    });
    if (textFrame) {
      setHidden(label, style === "dorrough" && !isVertical() && cells.length === 2);
      setText(label, loudest === null ? "No signal" : `${loudest.toFixed(1)} dBFS`);
    }
  }

  function paint(now) {
    for (const card of monitor.cards) {
      const t = card.target;
      if (textFrame && t.device) {
        const pair = monitor.pairs[t.device.id];
        const next = t.device.primary ? state.channelsByKey.get("out/" + ctlValue("/controlroom/mainout")) : pair?.output;
        if (next?.id !== t.output?.id) { updateMonitor(); break; }
        t.output = next;
        t.dim = t.device.primary ? ctlValue("/controlroom/dim") : pair?.dim;
      }
      if (textFrame) paintMonitor(card);
      paintMainVU(now, card);
    }
  }

  function setPairs(pairs) {
    monitor.pairs = pairs || {};
  }

  function level(key) {
    const [, id, side, index] = key.split("/");
    const pair = monitor.pairs[decodeURIComponent(id)];
    return pair?.online && pair.output?.index === Number(index) ? pair[side] : undefined;
  }

  return { update: updateMonitor, updateContext, wire: wireMonitor, paint, setPairs, level,
    model: monitor, value: monitorValue, key: monitorKey };
})();
