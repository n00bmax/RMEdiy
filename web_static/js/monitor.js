/* Overview monitor controls and stereo meters. Loaded before app.js.
 * The console supplies shared state, REST writes and canvas helpers at call time.
 * The existing animation frame owns painting and the text refresh cadence. */
const overviewMonitor = (() => {
  // RMEdiy gets no levels from an ADI-2. Which channel feeds each of its
  // outputs is wiring that nothing reports, so it is asked and never guessed.
  const monitor = { layout: "compact", selected: null, feeds: {}, feedOn: {}, into: {}, pairs: {}, cards: [] };
  try {
    const layout = localStorage.getItem("rmediy.monitorLayout");
    if (["grouped", "split"].includes(layout)) monitor.layout = layout;
    const saved = JSON.parse(localStorage.getItem("rmediy.monitors"));
    if (Array.isArray(saved)) monitor.selected = saved;
    monitor.feeds = JSON.parse(localStorage.getItem("rmediy.feeds")) || {};
    for (const [id, feed] of Object.entries(monitor.feeds)) { // saved as "device:index" before 0.5
      const index = /^(?!tm:|ch:).*:(\d+)$/.exec(feed)?.[1];
      if (index) monitor.feeds[id] = "ch:out/" + index;
    }
    monitor.feedOn = JSON.parse(localStorage.getItem("rmediy.feedOn")) || {};
    monitor.follow = JSON.parse(localStorage.getItem("rmediy.monitorFollow")) === true;
    monitor.into = JSON.parse(localStorage.getItem("rmediy.monitorInto")) || {};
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
    setText(snapshot, slot ? "Snapshot " + slot + (snapshotName(slot) && " " + snapshotName(slot)) + (mark === "changed" ? " · modified" : "") : "");
    setHidden(snapshot, !slot);
  }

  const keep = (name, value) => {
    try { localStorage.setItem(name, JSON.stringify(value)); } catch { /* private mode */ }
  };
  const standard = (targets) =>
    targets.filter((t) => t.main || t.id === "adi:3").map((t) => t.id);
  let known = [], knownFeeds = [];
  const picked = () => monitor.selected || standard(known);
  // With this on, the cards are the outputs of the speaker set that is chosen.
  const setOutputs = () => (monitor.follow && speakerSet()?.speakers.map((sp) => sp.target)) || [];
  const chosen = () => (setOutputs().length ? setOutputs() : picked());
  function follow(on) {
    monitor.follow = on;
    keep("rmediy.monitorFollow", on);
    updateMonitor();
  }
  /* Compact has everything about an output in one column. A phone has no room for columns,
   * and there the controls lie side by side as in Grouped. */
  const layoutNow = () => (monitor.layout === "compact" && window.matchMedia?.("(max-width: 760px)").matches ? "grouped" : monitor.layout);
  let drawPicker = null;

  // The interface a source was chosen on, by its id in the config. The same
  // channel number on another one is another signal, and two can share a name.
  const desks = () => (state.devices || []).filter((d) => d.kind === "totalmix");
  const feedDevice = () => desks().find((d) => d.primary)?.id || "";
  /* Its name was kept before. That still says which one when only one has it. */
  function feedOnID(target) {
    const kept = monitor.feedOn[target];
    if (!kept || desks().some((d) => d.id === kept)) return kept;
    const named = desks().filter((d) => d.name === kept);
    if (named.length !== 1) return kept;
    monitor.feedOn[target] = named[0].id;
    keep("rmediy.feedOn", monitor.feedOn);
    return named[0].id;
  }
  /* The channels the user said feed an ADI-2's output, on the interface they said it of. */
  function feedKeys(id) {
    const chose = monitor.feeds[id];
    if (!chose || (chose.startsWith("ch:") && feedOnID(id) !== feedDevice())) return [];
    return knownFeeds.find((f) => f.id === chose)?.keys || [];
  }
  function setFeed(id, feed) {
    monitor.feeds[id] = feed;
    monitor.feedOn[id] = feedDevice();
    keep("rmediy.feeds", monitor.feeds);
    keep("rmediy.feedOn", monitor.feedOn);
    updateMonitor();
  }
  /* The meters of a desk's main out: one for a mono output, two for a pair. */
  function mainMeters(device, output, online) {
    if (!online || !output) return [];
    if (device.primary) return mainOutKeys();
    const at = (side) => `monitor/${encodeURIComponent(device.id)}/${side}/${output.index}`;
    return monitor.pairs[device.id]?.stereo === false ? [at("left")] : [at("left"), at("right")];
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
          targets.push({ id: "adi:" + section.address, group: device.name, name: device.name + " · " + section.name,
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
      const keys = mainMeters(device, output, online);
      const target = { id: "tm:" + device.id, group: "Main out", main: true, name: label, online, device, output, keys,
        dim: primary ? ctlValue("/controlroom/dim") : pair?.dim };
      targets.push(target);
      feeds.push(target);
      if (primary) {
        const channels = channelTargets(device, monitor.into);
        targets.push(...channels);
        const side = { output: "out", input: "in", playback: "playback" };
        feeds.push(...channels.map((t) => ({ ...t, name: `${t.name} (${side[t.output.type]} ${t.output.index + 1})` })));
      }
    }
    known = targets;
    knownFeeds = feeds;
    const byId = new Map(targets.map((t) => [t.id, t]));
    const visible = chosen().map((id) => byId.get(id)).filter(Boolean);
    const grid = $("#monitor-grid"), layout = layoutNow();
    const signature = targets.length ? JSON.stringify(visible.map((t) => [t.id, t.name, t.output?.id, t.volume, t.into])) : "none";
    if (grid.dataset.signature !== signature || grid.dataset.layout !== layout) {
      grid.dataset.signature = signature;
      grid.dataset.layout = layout;
      grid.innerHTML = visible.length || !targets.length ? "" : '<p class="hint">Use Choose controls to add a channel.</p>';
      if (visible.length && layout === "compact") grid.innerHTML = '<section class="panel monitor-columns"></section>';
      if (visible.length && layout === "grouped") {
        grid.innerHTML = '<section class="panel monitor-bank" aria-label="Controls"></section>'
          + (visible.length > 1 ? `<nav class="bank-names" aria-label="Choose a control">${visible.map((t) => `<button type="button">${esc(t.name)}</button>`).join("")}</nav>` : "")
          + '<section class="panel meter-bank" aria-label="Meters"></section>';
        if (visible.length > 1) wireBankNames($(".monitor-bank", grid), $$(".bank-names button", grid));
      }
      monitor.cards = visible.map((t) => buildMonitorCard(t, (root, controls, signal) => {
        if (layout === "compact") {
          root.classList.remove("panel");
          $("label span", signal).textContent = "";
          $(".monitor-columns", grid).append(root);
          return;
        }
        if (layout !== "grouped") { grid.append(root); return; }
        controls.dataset.kind = signal.dataset.kind = root.dataset.kind;
        $("label span", signal).textContent = t.name;
        $(".monitor-bank", grid).append(controls);
        $(".meter-bank", grid).append(signal);
      }));
      invalidateWidths();
    }
    monitor.cards.forEach((card, i) => {
      const t = visible[i];
      card.target = t;
      const id = t.device ? t.id : monitor.feeds[t.id] || "";
      const on = feedDevice();
      if (id && !t.device && on && !monitor.feedOn[t.id]) {
        monitor.feedOn[t.id] = on; // chosen before this was kept
        keep("rmediy.feedOn", monitor.feedOn);
      }
      const moved = !t.device && id.startsWith("ch:") && on && feedOnID(t.id) !== on;
      const feed = t.device ? t : moved ? null : feeds.find((f) => f.id === id);
      const options = (t.device ? [t] : feeds).map((f) => [f.id, t.device ? f.name : "Fed by " + f.name]);
      if (!t.device) options.unshift(["", "Choose meter source"]);
      if (t.device && layout !== "split") {
        const index = t.output?.index;
        const kind = { input: "Input", playback: "Playback" }[t.output?.type] || "Output";
        options[0][1] = index == null ? "Main unavailable"
          : t.keys.length > 1 ? `${kind}${kind === "Playback" ? "" : "s"} ${index + 1}/${index + 2}` : `${kind} ${index + 1}`;
        setText(card.where, layout === "compact" && index != null ? `${{ Input: "In", Playback: "Play" }[kind] || "Out"} ${index + 1}${t.keys.length > 1 ? `/${index + 2}` : ""}` : "");
      }
      if (!feed && id) {
        options.splice(0, options.length, [id, moved ? "Source was on " + (desks().find((d) => d.id === monitor.feedOn[t.id])?.name || monitor.feedOn[t.id]) : "Source not connected"],
          ...options.filter(([o]) => o !== id));
      }
      card.unfed = !t.device && !id;
      card.signal.dataset.unfed = card.unfed ? "1" : "0";
      monitorOptions(card.select, options, id);
      card.cells = (feed?.keys || []).map((key, j) => ({
        key: t.id + ":" + key, keys: [key], label: j ? "R" : feed.keys.length > 1 ? "L" : "",
      }));
      card.signal.dataset.pair = card.cells.length > 1 ? "1" : "0";
      paintMonitor(card);
    });
  }

  /* `place` puts the card, or only its controls or its meter, where they go. */
  function buildMonitorCard(target, place) {
    const root = $("#monitor-template").content.firstElementChild.cloneNode(true);
    root.dataset.kind = target.device ? "totalmix" : "adi";
    $("h3", root).textContent = target.name;
    const spec = target.volume || { min: MIN_DB, max: MAX_DB, step: 0.1 };
    const dial = $(".monitor-dial", root);
    dial.innerHTML = knobMarkup({ ...spec, addr: target.id, cap: target.name + " volume" }, spec.min) + dialNumbers(spec);
    const card = { target, where: $(".monitor-where", root), dial: $(".knob", dial), input: $("input", dial),
      readout: $(".monitor-value", root), ref: $(".monitor-ref", root), presets: $$("[data-level]", root), steps: $$("[data-step]", root),
      mute: $(".monitor-mute", root), dim: $(".monitor-dim", root),
      canvas: $("canvas", root), label: $(".meter-scale-label", root), figures: $(".monitor-figures", root), select: $(".monitor-signal select", root), signal: $(".monitor-signal", root) };
    const presets = $(".monitor-presets", root);
    card.dim.hidden = target.device ? !target.main : !target.dim;
    const into = $(".monitor-into", root);
    into.hidden = target.into === undefined;
    if (!into.hidden) {
      into.innerHTML = stripLeaders(state.channels.filter((c) => c.type === "output"))
        .map((c) => `<option value="${c.index}">into ${esc(c.name)}</option>`).join("");
      into.value = String(target.into);
      into.setAttribute("aria-label", target.name + " is heard on");
      into.addEventListener("change", () => {
        monitor.into[target.id] = Number(into.value);
        keep("rmediy.monitorInto", monitor.into);
        updateMonitor();
      });
    }
    place(root, $(".monitor-section", root), $(".monitor-signal", root));
    wireDragOnly(dial);
    card.input.title = "Drag vertically to adjust · Shift for fine control";
    card.readout.title = "Type a level in dB";
    card.readout.setAttribute("aria-label", "Set " + target.name + " volume in dB");
    $("summary", presets).setAttribute("aria-label", target.name + " volume presets");
    card.input.addEventListener("input", () => writeMonitor(card, "volume", Number(card.input.value)));
    card.select.setAttribute("aria-label", target.name + " meter source");
    card.select.addEventListener("change", () => setFeed(target.id, card.select.value));
    for (const field of ["mute", "dim"]) {
      const button = card[field];
      button.setAttribute("aria-label", field + " " + target.name);
      button.addEventListener("click", () =>
        writeMonitor(card, field, monitorValue(card.target, field) ? 0 : 1));
    }
    card.readout.addEventListener("click", () => {
      const key = monitorKey(card.target, "volume");
      typeLevel(card.readout, {
        now: () => (card.input.isConnected && monitorKey(card.target, "volume") === key ? monitorValue(card.target, "volume") : null), min: Number(card.input.min), max: Number(card.input.max),
        label: target.name + " volume", key, off: Boolean(card.target.device), apply: (db) => writeMonitor(card, "volume", db) });
    });
    for (const button of card.steps) {
      button.addEventListener("click", () => {
        const level = monitorValue(card.target, "volume");
        const min = Number(card.input.min), max = Number(card.input.max);
        if (level != null) writeMonitor(card, "volume", clamp(Math.max(level, min) + Number(button.dataset.step), min, max));
      });
    }
    for (const button of card.presets) {
      button.addEventListener("click", () => {
        const level = Number(button.dataset.level);
        if (!riseAllowed(monitorKey(card.target, "volume"), monitorValue(card.target, "volume"), level, Number(card.input.min))) return;
        writeMonitor(card, "volume", level);
        presets.open = false;
      });
    }
    return card;
  }

  /* A channel the mixer and Quick mix have too, so they share its waiting value. */
  const ownDesk = (t) => Boolean(t.device?.primary);
  function monitorKey(t, field) {
    const param = t[field];
    if (ownDesk(t) && t.output && field !== "dim") {
      return field === "mute" ? `${t.output.key}:mute` : t.into === undefined ? t.output.key : sendKeyOf(targetSend(t));
    }
    return t.device ? "monitor:" + t.id + ":" + t.output?.id + ":" + (t.into ?? "") + ":" + field : param.address + "." + param.index;
  }

  function monitorValue(t, field) {
    if (!t?.online) return;
    if (!t.device) return t[field] ? displayValue(t[field]) : undefined;
    if (!t.output) return;
    return state.pending.get(monitorKey(t, field)) ??
      (field === "dim" ? t.dim : field === "volume" ? (t.into === undefined ? t.output.level : targetSend(t).level) : t.output.mute);
  }

  function paintMonitor(card) {
    const { target: t, input } = card;
    const level = monitorValue(t, "volume");
    const disabled = !state.canWrite || level == null;
    if (input.disabled !== disabled) input.disabled = disabled;
    if (card.readout.disabled !== disabled) card.readout.disabled = disabled;
    const db = level == null ? "--" : level < MIN_DB && t.device ? "−∞" : level.toFixed(1);
    setText(card.readout, db);
    knobSet(card.dial, level ?? Number(input.min));
    // What 0 dB comes out as, where the unit reports it.
    const ref = !t.device && t.online ? adiNamed("Ref Level", t.volume.address)?.value : "";
    setText(card.ref, ref ? "Ref Level " + ref : "");
    if (!(draggingControl && document.activeElement === input) && level != null && Number(input.value) !== level) input.value = level;
    for (const field of ["mute", "dim"]) {
      const button = card[field];
      const value = monitorValue(t, field);
      const locked = !state.canWrite || value == null;
      if (button.disabled !== locked) button.disabled = locked;
      setPressed(button, Boolean(value));
    }
    for (const button of [...card.presets, ...card.steps]) if (button.disabled !== disabled) button.disabled = disabled;
  }

  function writeMonitor(card, field, value) {
    if (!card.input.isConnected) return;
    if (!state.canWrite || monitorValue(card.target, field) == null) return;
    sendMonitor(card.target, field, value);
    paintMonitor(card);
  }

  function sendMonitor(t, field, value) {
    const key = monitorKey(t, field);
    if (!t.device) {
      const { address, index } = t[field];
      queueWrite(key, "/api/adi/value", { address, index, value }, field);
    } else {
      const query = "?device=" + encodeURIComponent(t.device.id);
      if (ownDesk(t) && field === "mute") { switchChannel(state.channelsByKey.get(t.output.key) || t.output, "mute", () => {}, undefined, Boolean(value)); return; }
      if (ownDesk(t) && field === "volume" && t.into === undefined) {
        queueSend(key, t.output, "level", value, `/api/totalmix/channel/${t.output.id}/level${query}`, { value }, "Level");
        return;
      }
      if (field === "volume" && t.into !== undefined) {
        queueSendLevel(key, targetSend(t), value, query);
      } else if (field === "dim") {
        queueWrite(key, "/api/totalmix/control" + query, { address: "/controlroom/dim", value }, "Dim");
      } else {
        const action = field === "volume" ? "level" : "mute";
        queueWrite(key, "/api/totalmix/channel/" + t.output.id + "/" + action + query,
          { value: field === "mute" ? Boolean(value) : value }, action);
      }
    }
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
    drawPicker = wireMonitorPicker($("#monitor-choices"), { targets: () => known, chosen: picked,
      choose: (ids) => { monitor.selected = ids; keep("rmediy.monitors", ids); follow(false); } });
    picker.addEventListener("toggle", () => { if (picker.open) drawPicker(); });
    document.addEventListener("click", (event) => {
      if (picker.open && !picker.contains(event.target)) picker.open = false;
    });
    picker.addEventListener("keydown", (event) => {
      if (event.key === "Escape") picker.open = false;
    });
  }

  /* The numbers round a dial, every 20 dB, at the angle the pointer has there. */
  function dialNumbers({ min, max }) {
    let html = "";
    for (let db = 0; db >= min; db -= 20) {
      const turn = (knobFrac(db, min, max) * 270 - 135) * Math.PI / 180;
      html += `<i class="dial-number" style="--dx:${Math.sin(turn).toFixed(3)};--dy:${(-Math.cos(turn)).toFixed(3)}">${db}</i>`;
    }
    return html;
  }
  /* The same signal in figures. What is not measured has no figure. */
  function paintFigures(now, card, drawn, style) {
    const sides = drawn.filter((level) => level.present).map((level) => shownFigures(level, now, style));
    const most = (field) => (sides.some((side) => side[field] !== null) ? Math.max(...sides.map((side) => side[field] ?? NO_LEVEL)) : null);
    const peak = most("peak"), rms = most("rms"), held = most("hold"), rows = [];
    if (sides.length) {
      rows.push(["Peak", peak, "dBFS"]);
      if (rms !== null) rows.push(["RMS", rms, "dBFS"], [$("#monitor-grid").dataset.layout === "compact" ? "Gap" : "Peak over RMS", peak > -99 && rms > -99 ? peak - rms : null, "dB", "How far the peak is above the RMS"]);
      if (held !== null) rows.push(["Hold", held, "dBFS"]);
    }
    setHidden(card.figures, !rows.length);
    const shape = rows.map(([name]) => name).join();
    if (card.figures.dataset.shape !== shape) {
      card.figures.dataset.shape = shape;
      card.figures.innerHTML = rows.map(([name, , unit, title]) => `<div${title ? ` title="${title}"` : ""}><dt>${name}</dt><dd></dd><small>${unit}</small></div>`).join("");
    }
    $$("dd", card.figures).forEach((node, i) => setText(node, rows[i][1] === null ? "--" : rows[i][1] > -99 ? rows[i][1].toFixed(1) : "-\u221e"));
  }
  /* An ADI-2's output has no level to show, but how it is set. */
  function paintFacts(card) {
    const address = meterOpts.extraFigures !== "off" && card.target.id.startsWith("adi:") ? Number(card.target.id.slice(4)) : 0;
    const rows = ["Source", "Ref Level", "DA Filter", "Crossfeed"].map((name) => [name, address ? adiNamed(name, address)?.value : undefined]).filter(([, v]) => v !== undefined);
    setHidden(card.figures, !rows.length);
    const html = rows.map(([name, v]) => `<div><dt>${esc(name)}</dt><dd>${esc(String(v))}</dd></div>`).join("");
    if (card.figures.dataset.shape !== html) { card.figures.dataset.shape = html; card.figures.innerHTML = html; }
  }
  function paintMainVU(now, card) {
    const { cells, canvas, label } = card;
    const style = state.meterStyle;
    setHidden(canvas, !cells.length);
    if (card.unfed) {
      paintFacts(card);
      setHidden(label, false);
      setText(label, "This output reports its volume only, no level.");
      return;
    }
    let drawn = [];
    const loudest = paintMeterCells(now, canvas, cells, style, {
      drew: (levels) => { drawn = levels; },
      minWidth: $("#monitor-grid").dataset.layout === "compact" ? 150 : 200, fallbackWidth: 260, stackDorrough: true, scale: true,
      beside: new Set(monitor.cards.flatMap((c) => c.cells.flatMap((cell) => cell.keys))),
      forceCols: style === "digital" && !isVertical() ? 1 : 2,
    });
    if (textFrame) {
      paintFigures(now, card, drawn, style);
      // Nothing there, nothing sent and silence are three different things. A
      // face that prints the level itself is not repeated below.
      const guessed = style === "analogue" && loudest > -99 && !drawn.some((level) => level.rms);   // smoothed peaks, and no RMS
      setHidden(label, loudest !== null && !guessed && (style === "analogue" || (style === "dorrough" && !isVertical())));
      const inBars = style === "digital" && !isVertical() && meterOpts.readout;   // printed beside each bar
      setText(label, !cells.length ? "Not connected" : loudest === null ? "No level reported"
        : loudest <= -99 ? "Silent" : guessed ? "Needle estimated from peaks" : inBars ? "dBFS" : `${loudest.toFixed(1)} dBFS`);
    }
  }

  /* The channel's present values. False when the main out is another output now, or
   * became mono or stereo, which needs the targets built again. */
  function refreshTarget(t) {
    if (t.channel) {
      t.output = state.channelsByKey.get(t.channel) || t.output;
    } else if (t.device) {
      const pair = monitor.pairs[t.device.id];
      const next = t.device.primary ? state.channelsByKey.get("out/" + ctlValue("/controlroom/mainout")) : pair?.output;
      const online = t.device.primary ? state.status?.totalmix?.online : pair?.online;
      if (next?.id !== t.output?.id || mainMeters(t.device, next, online).join() !== t.keys.join()) return false;
      t.output = next;
      t.dim = t.device.primary ? ctlValue("/controlroom/dim") : pair?.dim;
    }
    return true;
  }
  /* On a phone the controls lie side by side and only one is on screen. Their names
   * below say that there are more, and lead there. */
  function wireBankNames(bank, buttons) {
    const mark = () => {
      const step = (bank.scrollWidth - bank.clientWidth) / (buttons.length - 1);
      const at = step > 0 ? Math.round(bank.scrollLeft / step) : 0;
      buttons.forEach((b, i) => b.setAttribute("aria-current", String(i === at)));
    };
    buttons.forEach((b, i) => b.addEventListener("click", () => bank.children[i]?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" })));
    bank.addEventListener("scroll", mark, { passive: true });
    mark();
  }
  /* One control on its own, for a dashboard. No id means the main output. */
  function mount(host, id) {
    let card = null, shape = null;
    return () => {
      const find = () => known.find((t) => (id ? t.id === id : t.main));
      let t = find();
      if (!t || !refreshTarget(t)) { updateMonitor(); t = find(); }
      const next = t ? JSON.stringify([t.name, t.output?.id, t.volume, t.into]) : "";
      if (next !== shape) {
        shape = next;
        host.innerHTML = t ? '<div class="over-grid dash-volume"><div class="monitor-bank"></div></div>'
          : `<p class="empty">${id ? "This output is not connected." : "No main output reported."}</p>`;
        card = t ? buildMonitorCard(t, (root, controls) => {
          controls.dataset.kind = root.dataset.kind;
          $(".monitor-bank", host).append(controls);
        }) : null;
      }
      if (!card) return;
      card.target = t;
      paintMonitor(card);
    };
  }

  let waited = -1;
  function paint(now) {
    const waits = waited;
    waited = waitingChanged;
    for (const card of monitor.cards) {
      const t = card.target;
      if (textFrame && !refreshTarget(t)) { updateMonitor(); break; }
      if (textFrame || waits !== waitingChanged) paintMonitor(card);
      if (inView($("#monitor-grid"))) paintMainVU(now, card);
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

  return { feedKeys, setFeed, feeds: () => knownFeeds, chosenFeed: (id) => monitor.feeds[id] || "", update: updateMonitor, updateContext, wire: wireMonitor, paint, setPairs, level, mount, targets: () => known, follow, following: () => Boolean(monitor.follow),
    model: monitor, value: monitorValue, key: monitorKey, write: writeMonitor, send: sendMonitor };
})();
