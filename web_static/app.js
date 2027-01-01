/* RMEdiy console.
 *
 * State arrives over one websocket (/ws) as {type, data, ts} frames; control
 * goes back over the authenticated REST endpoints. A lost socket costs live
 * updates, never control.
 *
 * Two rendering rules keep this fast with a 190-channel interface:
 *   - Frames never paint. They mark state dirty; one requestAnimationFrame
 *     loop paints whichever view is on screen.
 *   - Controls are built once and then written into. A control the user is
 *     dragging, or one with a write in flight, is never overwritten by
 *     incoming feedback.
 *
 * The parts are in js/, one file each, sharing one scope in the order
 * index.html lists them. tools/module-check.mjs keeps them apart. This file
 * comes last: it connects the page's controls and starts it.
 */

function wire() {
  $("#quick-scene").addEventListener("change", (event) => {
    const id = event.target.value;
    event.target.value = "";
    if (id) sceneAction("recall", id);
  });
  $("#device-quick")?.addEventListener("click", (event) => {
    const block = event.target.closest("[data-device]");
    if (block) openDevice(block.dataset.device);
  });
  wireEQImport();
  wireEQCompare();
  wireEQBypass();
  wireRoomCorr();
  wireADIBackup();
  wireADILibrary();
  wireADIDetail();
  wireViewNavigation();

  wireRigViews();
  wireCables();
  wireChecks();
  wireEvents();
  wireIntegrations();
  wireLighting();
  wireGuide();
  wireAPIDocs();
  wireMeterText();
  wireFinder();
  wireHistory();
  wireAsk();
  wireNetworkUnits();
  wireUndo();
  wireShown();
  wireLoopbacks();
  wirePhaseLinks();
  wireShortcuts();
  wireHelp();
  const rigConns = $("#rig-conns");
  if (rigConns) {
    state.rigConns = savedChoice("rmediy.rigConns") !== "0"; // on until turned off
    rigConns.classList.toggle("is-on", state.rigConns);
    rigConns.addEventListener("click", () => {
      state.rigConns = !state.rigConns;
      saveChoice("rmediy.rigConns", state.rigConns ? "1" : "0");
      rigConns.classList.toggle("is-on", state.rigConns);
      renderRig();
    });
  }

  /* One delegated listener for the whole chain, because renderRig
   * rebuilds it on every frame that touches a device - anything bound to
   * a marker would be thrown away with the marker. */
  const chain = $("#rig-chain");
  if (chain) {
    chain.addEventListener("click", (event) => {
      if (event.target.closest("[data-port-close]")) {
        state.rigPort = null;
        for (const el of $$(".rig-port[data-open]")) delete el.dataset.open;
        renderRigDetail();
        return;
      }
      const dot = event.target.closest(".rig-port");
      if (!dot) return;
      if (dot.dataset.has !== "1") return;
      const pick = { slug: dot.dataset.slug, unit: dot.dataset.unit, id: dot.dataset.port };
      // Clicking the open socket again closes it, so the panel is not a
      // thing you can only get rid of by finding its close button.
      state.rigPort = (state.rigPort && state.rigPort.unit === pick.unit
        && state.rigPort.id === pick.id) ? null : pick;
      /* Move the open mark and redraw the rail, rather than rebuilding
       * the whole chain. A rebuild throws away every panel's live screen
       * canvas and repaints four devices just to change which of 71
       * markers is ringed, and that flicker is visible. */
      for (const el of $$(".rig-port[data-open]")) delete el.dataset.open;
      if (state.rigPort) dot.dataset.open = "1";
      renderRigDetail();
    });
  }

  const rigFace = $("#rig-face");
  if (rigFace) {
    rigFace.addEventListener("click", () => {
      // front -> rear -> both. The label names what the next press gives,
      // which is how every other toggle on this page reads.
      const next = { front: "back", back: "both", both: "front" };
      state.rigFace = next[state.rigFace] || "front";
      rigFace.textContent = { front: "Rear panels", back: "Both panels",
        both: "Front panels" }[state.rigFace];
      renderRig();
    });
  }
  const rigRescan = $("#rig-rescan");
  if (rigRescan) {
    rigRescan.addEventListener("click", async () => {
      rigRescan.disabled = true;
      rigRescan.textContent = "Scanning...";
      try {
        // The full sweep, which is what the button is for: it asks every
        // device id rather than broadcasting, so it finds a unit whose
        // MIDI Remote offset has been moved off the default.
        state.madi = await request("/api/midi/madi/scan", { method: "POST" });
        renderRig();
      } catch (error) {
        notify(`Scan failed: ${error.message}`, "error");
      } finally {
        rigRescan.disabled = false;
        rigRescan.textContent = "Rescan MADI";
      }
    });
  }
  window.addEventListener("hashchange", () => {
    const view = viewFromHash();
    if (view && view !== state.view) switchView(view);
  });

  wireDisplay();

  const key = (() => { try { return localStorage.getItem("rmediy.key"); } catch { return null; } })();
  if (key) $("#api-key").value = key;
  $("#api-key").addEventListener("change", (e) => {
    try { localStorage.setItem("rmediy.key", e.target.value.trim()); } catch { /* ignore */ }
    loadIdentity();
  });

  wireSettingsSync(() => { applyPeakHold(state.peakHold); syncOptForm(); });
  wireMixer();
  wireSession();
  wireOSCReceived();

  wireChannelSheet();

  for (const button of $$("#meter-filter button")) {
    button.addEventListener("click", () => {
      state.meterBus = button.dataset.bus;
      for (const b of $$("#meter-filter button")) b.classList.toggle("is-active", b === button);
      state.dirty.bridge = true;
    });
  }
  // The Meters tab and the home page carry the same three settings, so they
  // share one applier and each mirrors the other's control.
  const applyFloor = (value) => {
    if (meterOpts.floorPerFace) {
      meterOpts.floorBy = { ...meterOpts.floorBy, [state.meterStyle]: Number(value) };
    } else {
      state.meterFloor = Number(value);
    }
    meterOpts.floor = Number(value);
    state.dirty.bridge = state.dirty.strips = state.dirty.overview = true;
    // The printed scale is baked into the markup, so the strips are rebuilt.
    buildStrips();
    $("#overview-meters")._keys = "";
    signalCache.signature = "";
    showFloor(value);
    saveMeterOpts();
  };
  const applyPeakHold = (on) => {
    state.peakHold = on;
    state.dirty.bridge = state.dirty.overview = true;
    for (const id of ["#peak-hold", "#overview-peak-hold", "#opt-peak-hold"]) {
      const node = $(id);
      if (node && node.checked !== on) node.checked = on;
    }
  };

  /* The settings sheet.
   *
   * Floor and peak hold appear both in the panel header and here, so each
   * writes through the same applier and mirrors the other - a setting that
   * reads differently in two places is worse than one that is hard to find. */
  const applyMeterOpts = ({ rebuild = true } = {}) => {
    // Geometry and scale both change, so nothing cached survives.
    invalidateWidths();
    dorroughTickCache.lo = null;
    signalCache.signature = "";
    const host = $("#overview-meters");
    if (host) host._keys = "";
    state.dirty.overview = state.dirty.bridge = state.dirty.strips = true;
    if (rebuild) buildStrips();
    saveMeterOpts();
  };

  const syncOptForm = () => {
    sayAverages();
    const hs = $("#opt-hold-source");
    if (hs) hs.value = meterOpts.holdSource === "local" ? "local" : "device";
    const hsNote = $("#opt-hold-source-note");
    if (hsNote) {
      hsNote.textContent = meterOpts.holdSource === "local"
        ? "Peaks are held here, using Hold time below."
        : holdFeedLive()
          ? "Using TotalMix's held peaks now. TotalMix sets how long they hold and how fast they fall. Beside an RMS, peaks are held here."
          : state.status?.totalmix?.hold_feed?.short
          ? "TotalMix's Peak Hold Time is short, so peaks are held here, using Hold time below."
          : "No peak hold feed from TotalMix, so peaks are held here. To use TotalMix's, " +
            "turn on a second OSC remote with Peak Hold ticked and point it at RMEdiy.";
    }
    const set = (id, value) => { const n = $(id); if (n) n.value = String(value); };
    const check = (id, on) => { const n = $(id); if (n) n.checked = !!on; };
    set("#opt-orientation", meterOpts.orientation);
    set("#opt-columns", meterOpts.columns);
    set("#opt-reference", meterOpts.reference);
    set("#opt-vu-dial", meterOpts.vuDial);
    set("#opt-hold-ms", meterOpts.holdMs);
    set("#opt-floor", activeFloor());
    check("#opt-floor-per-face", meterOpts.floorPerFace);
    set("#opt-lfe-trim", meterOpts.lfeTrim);
    set("#opt-face", surroundState.style);
    set("#surround-lfe-trim", meterOpts.lfeTrim);
    check("#opt-stereo", meterOpts.stereo);
    set("#opt-peak-attack", meterOpts.peakAttackMs);
    set("#opt-peak-release", meterOpts.peakReleaseDbS);
    set("#opt-avg-tau", meterOpts.avgTauMs);
    set("#opt-vu-tau", meterOpts.vuTauMs);
    set("#opt-peak-fall", meterOpts.peakFallDbS);
    const preset = $("#opt-ballistics-preset");
    if (preset) {
      const nameNow = ballisticPresetName();
      // "Custom" is a readout, not a choice: it is disabled in the markup and
      // only ever selected by this.
      preset.value = nameNow;
    }
    const hold = $("#opt-active-hold");
    if (hold) hold.value = String(meterOpts.activeHold ?? 8);
    const pf = $("#opt-paint-fps");
    if (pf) pf.value = String(meterOpts.paintFps ?? 60);
    for (const [id, k] of [["#opt-delay-digital", "delayDigital"], ["#opt-delay-analogue", "delayAnalogue"],
                           ["#opt-delay-dorrough", "delayDorrough"]]) {
      const el = $(id);
      if (el) el.value = String(meterOpts[k] ?? 0);
    }
    const hc = $("#opt-hold-colour");
    if (hc) hc.value = String(meterOpts.holdColour ?? "peak");
    const dg = $("#opt-dorrough-gap");
    if (dg) {
      dg.value = String(dorroughGapWidth());
      dg.disabled = dorroughIsLevel();
      const example = $("#dorrough-gap-example");
      example.hidden = dg.disabled;
      if (!example.hidden) drawDorroughGapExample(example);
      const note = $("#dorrough-gap-note");
      if (dg.disabled) {
        note.textContent = "Choose Bar and peak dot or Fine to adjust the gap. Bar alone follows the digital level.";
      } else if (dg.value === "0") {
        note.textContent = "Preview at a steady level. With the gap off, the bar can meet the peak dot.";
      } else {
        note.textContent = "Preview at a steady level. The bar shortens to leave this many dark LEDs below the dot." +
          (state.peakHold ? " The held peak uses the space above the dot." : "") +
          (state.status?.totalmix?.rms_feed?.live ? " A channel marked RMS is not shortened: only one LED under its dot is dark." : "");
      }
    }
    set("#opt-point", meterOpts.meterPoint);
    setText($("#opt-point-note"), (meterOpts.meterPoint === "pre" && preTrouble())
      || "For all meters but the mixer, which has its own choice. Overloads, watches, history and loudness always count after the effects.");
    const dm = $("#opt-dorrough-mode");
    if (dm) dm.value = meterOpts.dorroughMode;
    check("#opt-auto-scale", meterOpts.autoScale);
    check("#opt-peak-hold", state.peakHold);
    check("#opt-readout", meterOpts.readout);
    check("#opt-phase-dots", meterOpts.phaseDots);
    check("#opt-balance-marks", meterOpts.balanceMarks);
    setText($("#phase-dots-note"), audioTrouble());
    check("#opt-scope-dot", meterOpts.scopeDot);
    check("#opt-scope-trail", meterOpts.scopeTrail);
    check("#opt-scope-overall", meterOpts.scopeOverall);
    $("#opt-extra").value = meterOpts.extraFigures;
    check("#opt-scope-fit", meterOpts.scopeFit);
    // Auto scale owns the floor while it is on, so the manual control says so
    // rather than sitting there looking live and doing nothing.
    for (const id of ["#opt-floor", "#overview-scale", "#meter-scale", "#surround-scale"]) {
      const n = $(id);
      if (!n) continue;
      n.disabled = meterOpts.autoScale;
      n.title = "";
      n.dataset.held = "";
    }
  };

  // The markup carries the defaults, so every mirrored control has to be
  // moved onto the loaded value once at startup - otherwise a saved -90 dB
  // floor is in effect while all three selects read -60.
  applyFloor(state.meterFloor);
  applyPeakHold(state.peakHold);
  syncOptForm();

  const signalHost = $("#overview-meters");
  if (signalHost) {
    // Delegated, because the rows are rebuilt whenever the visible set
    // changes and a listener bound to a row would go with it.
    signalHost.addEventListener("click", (event) => {
      const badge = event.target.closest?.(".lvl-st[data-pair]");
      if (badge) togglePair(badge.dataset.pair);
    });
  }

  const sheet = $("#meter-settings");
  const openSheet = $("#meter-settings-open");
  if (sheet && openSheet) {
    const openTheSheet = guard("Meter settings", () => {
      // Proof the click arrived. Without this a dead button is ambiguous:
      // an unbound listener, a covered element and a throw inside the
      // handler all look identical from the server.
      syncOptForm();
      // showModal() throws InvalidStateError if the dialog is already open,
      // which would otherwise leave the button permanently dead.
      if (sheet.open) sheet.close();
      sheet.showModal();
      if (!sheet.open) {
        throw new Error("the dialog did not open - <dialog> unsupported or display suppressed");
      }
    });
    openSheet.addEventListener("click", openTheSheet);
    // Every view that shows meters opens the same sheet. There is one set of
    // display settings - floor, LFE trim, peak hold, ballistics - because a
    // dash card showing the same channels as the home page has to read the
    // same way, and a setting that differs per page is a setting nobody can
    // find twice.
    const dashGear = $("#dash-meter-opts");
    if (dashGear) dashGear.addEventListener("click", openTheSheet);

    const bindSelect = (id, apply) => {
      const node = $(id);
      if (node) node.addEventListener("change", () => { apply(node.value); syncOptForm(); });
    };
    const bindCheck = (id, apply) => {
      const node = $(id);
      if (node) node.addEventListener("change", () => { apply(node.checked); syncOptForm(); });
    };

    bindSelect("#opt-face", (v) => { setMeterStyle(v); });
    bindSelect("#opt-orientation", (v) => {
      meterOpts.orientation = v === "vertical" ? "vertical" : "horizontal";
      applyMeterOpts();
    });
    bindSelect("#opt-columns", (v) => {
      meterOpts.columns = Math.max(0, Number(v) || 0);
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-vu-dial", (v) => {
      meterOpts.vuDial = v;
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-reference", (v) => {
      meterOpts.reference = Number(v) || -18;
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-hold-ms", (v) => {
      meterOpts.holdMs = Math.max(100, Number(v) || PEAK_HOLD_MS_DEFAULT);
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-active-hold", (v) => {
      meterOpts.activeHold = Math.max(0, Number(v) || 0);
      // The cached Active list is keyed on the hold, so it re-filters on
      // the next tick rather than keeping the set the old hold produced.
      signalCache.signature = "";
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-hold-colour", (v) => {
      meterOpts.holdColour = String(v || "peak");
      applyMeterOpts({ rebuild: false });
    });
    for (const [id, k] of [["#opt-delay-digital", "delayDigital"], ["#opt-delay-analogue", "delayAnalogue"],
                           ["#opt-delay-dorrough", "delayDorrough"]]) {
      bindSelect(id, (v) => {
        meterOpts[k] = Math.max(0, Number(v) || 0);
        applyMeterOpts({ rebuild: false });
      });
    }
    bindSelect("#opt-hold-source", (v) => {
      meterOpts.holdSource = v === "local" ? "local" : "device";
      applyMeterOpts({ rebuild: false });
      syncOptForm();
    });
    bindSelect("#opt-point", (v) => {
      meterOpts.meterPoint = v === "pre" ? "pre" : "post";
      forgetPeaks();
      applyMeterOpts({ rebuild: false });
      syncOptForm();
    });
    bindSelect("#opt-dorrough-mode", (v) => {
      meterOpts.dorroughMode = ["level", "fine"].includes(v) ? v : "loudness";
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-dorrough-gap", (v) => {
      meterOpts.dorroughGap = dorroughGapWidth(v);
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-paint-fps", (v) => {
      meterOpts.paintFps = Math.max(1, Number(v) || 60);
      applyMeterOpts({ rebuild: false });
    });
    bindSelect("#opt-floor", (v) => applyFloor(v));
    bindCheck("#opt-floor-per-face", (on) => {
      meterOpts.floorPerFace = on;
      // Turning it on seeds each face from the shared value, so nothing jumps
      // at the moment of the switch; turning it off hands the face that is
      // showing back to the shared floor, which is the value on screen.
      if (on) {
        const shared = Math.abs(state.meterFloor || 60);
        meterOpts.floorBy = { digital: shared, analogue: shared, dorrough: shared };
      } else {
        state.meterFloor = activeFloor();
      }
      showFloor(activeFloor());
      applyMeterOpts();
    });
    bindCheck("#opt-auto-scale", (on) => {
      meterOpts.autoScale = on;
      // Re-choose immediately rather than at the next recheck tick, so the
      // scale moves while the user is looking at the control they just hit.
      autoScaleState.at = -1e9;
      applyMeterOpts();
    });
    bindCheck("#opt-peak-hold", (on) => { applyPeakHold(on); saveMeterOpts(); });
    bindCheck("#opt-balance-marks", (on) => { meterOpts.balanceMarks = on; applyMeterOpts({ rebuild: false }); });
    bindCheck("#opt-phase-dots", (on) => { meterOpts.phaseDots = on; applyMeterOpts({ rebuild: false }); });
    bindCheck("#opt-scope-dot", (on) => { meterOpts.scopeDot = on; applyMeterOpts({ rebuild: false }); });
    bindCheck("#opt-scope-overall", (on) => { meterOpts.scopeOverall = on; applyMeterOpts({ rebuild: false }); });
    bindCheck("#opt-scope-fit", (on) => { meterOpts.scopeFit = on; applyMeterOpts({ rebuild: false }); });
    $("#opt-extra").addEventListener("change", (event) => { meterOpts.extraFigures = event.target.value; applyMeterOpts({ rebuild: false }); });
    bindCheck("#opt-scope-trail", (on) => { meterOpts.scopeTrail = on; applyMeterOpts({ rebuild: false }); });
    bindCheck("#opt-readout", (on) => { meterOpts.readout = on; applyMeterOpts({ rebuild: false }); });
    bindCheck("#opt-stereo", (on) => {
      meterOpts.stereo = on;
      pairCache.signature = "";
      applyMeterOpts({ rebuild: false });
    });
    for (const id of ["#opt-lfe-trim", "#surround-lfe-trim"]) {
      bindSelect(id, (v) => {
        meterOpts.lfeTrim = Math.max(0, Number(v) || 0);
        applyMeterOpts({ rebuild: false });
      });
    }
    const BALLISTIC_FIELDS = {
      "#opt-peak-attack": "peakAttackMs",
      "#opt-peak-release": "peakReleaseDbS",
      "#opt-avg-tau": "avgTauMs",
      "#opt-vu-tau": "vuTauMs",
      "#opt-peak-fall": "peakFallDbS",
    };
    for (const [id, key] of Object.entries(BALLISTIC_FIELDS)) {
      bindSelect(id, (v) => {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) meterOpts[key] = n;
        applyMeterOpts({ rebuild: false });
      });
    }
    bindSelect("#opt-ballistics-preset", (v) => {
      const preset = BALLISTIC_PRESETS[v];
      if (preset) Object.assign(meterOpts, preset);
      applyMeterOpts({ rebuild: false });
    });

    // The surround view carries its own copy of the floor and the gear, so
    // the scale can be changed without leaving the page it applies to.
    bindSelect("#surround-scale", (v) => applyFloor(v));
    const surroundGear = $("#surround-settings-open");
    if (surroundGear) {
      surroundGear.addEventListener("click", openTheSheet);
    }

    const reset = $("#opt-reset");
    if (reset) {
      reset.addEventListener("click", () => {
        Object.assign(meterOpts, {
          orientation: "horizontal", autoScale: false, activeHold: 8, paintFps: 60, delayDigital: 60, delayAnalogue: 100, delayDorrough: 100, dorroughGap: 5, dorroughMode: "level", meterPoint: "post", holdSource: "device", holdColour: "peak", vuDial: "studio", reference: -18,
          holdMs: PEAK_HOLD_MS_DEFAULT, columns: 0, readout: true, scopeDot: true, scopeTrail: true, scopeFit: true, scopeOverall: false, balanceMarks: true, phaseDots: false, phaseLinks: {},
          stereo: true, pairOverrides: {}, lfeTrim: 10, floorPerFace: false, floorBy: {},
          ...BALLISTIC_DEFAULTS,
        });
        pairCache.signature = "";
        applyFloor(60);
        applyPeakHold(true);
        autoScaleState.at = -1e9;
        applyMeterOpts();
        syncOptForm();
      });
    }
  }

  $("#meter-scale").addEventListener("change", (e) => applyFloor(e.target.value));
  $("#overview-scale")?.addEventListener("change", (e) => applyFloor(e.target.value));
  $("#overview-peak-hold")?.addEventListener("change", (e) => { applyPeakHold(e.target.checked); saveMeterOpts(); });
  for (const button of $$("#overview-style button")) {
    button.addEventListener("click", () => setMeterStyle(button.dataset.style));
  }
  $("#peak-hold").addEventListener("change", (e) => { applyPeakHold(e.target.checked); saveMeterOpts(); });
  $("#hide-idle").addEventListener("change", (e) => { state.hideIdle = e.target.checked; state.dirty.bridge = true; });
  $("#reset-peaks").addEventListener("click", () => {
    forgetPeaks();
    state.dirty.bridge = state.dirty.strips = true;
  });

  overviewMonitor.wire();
  wireSpeakers();
  wirePath();
  wireSpeakerEditor();

  $("#logout-button").addEventListener("click", async () => {
    try {
      await post("/auth/logout", {}, "Sign out");
      await loadIdentity();
      notify("Signed out");
    } catch { /* reported */ }
  });

  $("#scan-madi").addEventListener("click", async () => {
    $("#madi-note").textContent = "scanning MIDI ports for MADI devices...";
    try {
      const scan = await post("/api/midi/madi/scan", {}, "MADI scan");
      state.madi = scan;
      $("#madi-note").textContent = `${scan.detail} (${scan.duration}) · scanned: ${(scan.scanned || []).join(", ") || "nothing"}`;
      await loadDevices();
    } catch (err) { $("#madi-note").textContent = err.message; }
  });

  for (const button of $$("#signal-filter button")) {
    button.addEventListener("click", () => {
      state.signalBus = button.dataset.bus;
      for (const b of $$("#signal-filter button")) b.classList.toggle("is-active", b === button);
      signalChanged();
    });
  }
  wireSignalDevices();
  $("#signal-reset").addEventListener("click", () => {
    overCounts.clear();
    forgetPeaks();
    state.dirty.overview = true;
  });

  $("#device-back").addEventListener("click", () => switchView("overview"));
  $("#device-refresh").addEventListener("click", async () => {
    const device = (state.devices || []).find((d) => d.id === state.deviceId);
    if (device?.kind === "madi") {
      $("#device-title").textContent = "re-querying the MIDI bus...";
      try { state.madi = await post("/api/midi/madi/scan", {}, "MADI scan"); } catch { /* reported */ }
    }
    await loadDevices();
    renderDevice();
  });

  $("#refresh-adi").addEventListener("click", loadADI);

  $("#rgb-sync-toggle").addEventListener("click", async () => {
    const next = !$("#rgb-sync-toggle").classList.contains("is-on");
    try {
      const result = await post("/api/adi/metercolor/sync", { enabled: next }, "Meter sync");
      renderMeterSync(result.sync);
      notify(`Meter colour sync ${next ? "on" : "off"}`);
    } catch { /* reported */ }
  });
  $("#rgb-sample").addEventListener("click", async () => {
    try {
      const result = await post("/api/adi/metercolor/sync", { sample: true }, "Sample");
      renderMeterSync(result.sync);
    } catch { /* reported */ }
  });

  $("#osc-filter").addEventListener("input", renderControls);
  $("#osc-unmatched").addEventListener("change", renderControls);
  $("#osc-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const address = $("#osc-address").value.trim();
    const text = $("#osc-value").value.trim();
    const value = text === "" ? null : Number.isNaN(Number(text)) ? text : Number(text);
    try {
      await post("/api/totalmix/control", { address, value }, "OSC");
      logOSC(`-> ${address} ${value}`);
    } catch (err) { logOSC(`!! ${address} ${err.message}`); }
  });

  wireDash();
  wireDashTemplates();

  $("#setup-form").addEventListener("submit", saveConfig);
  wireSetupAdvanced();
  $("#reload-config").addEventListener("click", () => loadConfig(true));
  $("#discover-adi").addEventListener("click", async () => {
    $("#discover-note").textContent = "probing...";
    try {
      const result = await post("/api/adi/discover", {}, "Detect");
      const found = result.discovery;
      if (!found?.found) { $("#discover-note").textContent = found?.detail || "nothing found"; return; }
      $("#discover-note").textContent = `${found.model} via ${found.method}`;
      await loadMIDIPorts();
      notify(`Detected ${found.model}`);
    } catch (err) { $("#discover-note").textContent = err.message; }
  });

  wireEQDrag();
  window.addEventListener("resize", () => { state.dirty.bridge = state.dirty.eq = true; });

  /* The socket rail's anchor depends on where the page is scrolled to,
     so it is recomputed on scroll - coalesced to a frame, because a
     scroll fires far faster than anything needs to move. */
  let railQueued = false;
  const nudgeRail = () => {
    if (railQueued) return;
    railQueued = true;
    requestAnimationFrame(() => { railQueued = false; positionRigRail(); });
  };
  window.addEventListener("scroll", nudgeRail, { passive: true });
  window.addEventListener("resize", nudgeRail);
}
/* Who are we, and may we change anything? The console stays fully readable
 * either way; read-only just takes the controls out of service. */
async function loadIdentity() {
  try {
    const me = await request("/api/auth/me");
    state.identity = me.identity;
    state.canWrite = Boolean(me.can_write);

    const box = $("#identity");
    box.hidden = false;
    box.dataset.role = me.identity?.role || "anonymous";
    // "Required for writes" is wrong for someone who can already write
    // without one. Kept where a key is stored, so it can still be changed.
    const keyField = $(".field--key");
    if (keyField) keyField.hidden = me.identity?.role === "admin" && !$("#api-key").value;
    $("#identity-role").textContent = me.identity?.role || "anon";
    // Prefer a human name over the account id. An OIDC "sub" is an opaque
    // UUID, and a chip reading 7611c454-5892-4cf1-9094-a2a2167a75dd tells
    // nobody who they are signed in as. Fall back through name -> user ->
    // email so something readable always wins if the provider sent one.
    const who = me.identity?.name || me.identity?.user || me.identity?.email;
    const userEl = $("#identity-user");
    userEl.textContent = who || (me.mode === "apikey" ? "api key" : "not signed in");
    // Keep the full identity reachable without putting it on screen.
    userEl.title = [me.identity?.user, me.identity?.email,
      (me.identity?.groups || []).length ? `groups: ${me.identity.groups.join(", ")}` : ""]
      .filter(Boolean).join("\n") || "";

    // A signed-in user with no groups is the signature of a provider that
    // did not send the groups claim, not of someone who has been denied
    // anything - and it reads identically on screen. Say which it is.
    const noGroups = me.identity?.authenticated && me.identity?.via === "oidc" &&
      !(me.identity?.groups || []).length;
    if (noGroups) {
      userEl.title = (userEl.title ? userEl.title + "\n\n" : "") +
        "The provider sent no groups claim, so no admin group could match. " +
        "Check the client's claims policy includes groups.";
    }
    box.dataset.nogroups = noGroups ? "1" : "0";
    setLoginLink(me, me.login_url && !me.identity?.authenticated);
    $("#logout-button").hidden = !(me.identity?.authenticated && ["oidc", "key-cookie"].includes(me.identity?.via));

    document.body.dataset.readonly = me.can_write ? "0" : "1";
  } catch {
    // An older server without the endpoint: assume the API key path.
    state.canWrite = true;
    document.body.dataset.readonly = "0";
  }
}
async function loadDevices() {
  try {
    const payload = await request("/api/devices");
    state.devices = payload.devices || [];
    state.devicesLoaded = true;
    renderStatus();
    if (await loadPanelMaps(state.devices.map((d) => rigPhoto(d)?.slug))) renderStatus();
  } catch { /* the rail falls back to empty */ }
}
async function loadMADI() {
  try {
    state.madi = await request("/api/midi/madi");
  } catch { /* optional */ }
}
/* The MIDI port list, for the UFX+'s HOST lamp.
 *
 * HOST means a host is attached over USB. Lighting it from "TotalMix is
 * answering" is never a false positive - nothing else can produce that
 * feed - but it is a false negative the moment TotalMix is closed: the
 * cable is still in, the panel's lamp is still lit, and ours goes dark.
 *
 * The driver enumerating the unit's four MIDI ports is the direct read.
 * Windows only lists them while the interface is attached and the driver
 * has claimed it, which is exactly what the lamp is about, and it stays
 * true with TotalMix shut. */
async function loadMIDIPortList() {
  try {
    const ports = await request("/api/midi/ports");
    state.midiPorts = []
      .concat(ports.inputs || [], ports.outputs || [])
      .map((p) => String(p.name || ""));
  } catch { /* optional: the lamp falls back to the TotalMix feed */ }
}
/* Whether the driver is enumerating this model's own MIDI ports. */
function midiPortsPresent(match) {
  return (state.midiPorts || []).some((n) => match.test(n));
}
async function loadADI() {
  try {
    const [model, status] = await Promise.all([
      request("/api/adi/model"),
      request("/api/adi/status"),
    ]);
    state.adiModel = model;
    showConnectionHelp();
    state.adiStatus = status || {};
    buildADISections();
    buildADIGroups();
    buildEQSelectors();
    buildEQControls();
    overviewMonitor.update();
    buildMeterColours();
    markMeterColour();
    renderDeviceQuick();
  } catch (err) { notify(`ADI-2: ${err.message}`, "error"); }
}
async function boot() {
  // Before wire(), so the controls it binds start on the saved values.
  loadMeterOpts();
  state.hideSilent = $("#hide-silent").checked = Boolean(meterOpts.mixerHideSilent);
  $("#hide-silent-loops").hidden = !state.hideSilent;
  const loops = $("#hide-silent-loops input");
  if (loops) loops.checked = Boolean(meterOpts.mixerSilentLoops);
  $("#mixer-feeds").value = meterOpts.mixerFeeds;
  $("#only-favourites").checked = meterOpts.mixerFavourites;
  restoreSurroundPage();
  loadDash();
  buildBoardBar();
  // ?embed=1 is the form a Home Assistant webpage card points at: the page
  // without its header or tabs, so the card shows meters rather than
  // chrome.
  if (new URLSearchParams(location.search).get("embed") === "1") {
    document.body.dataset.embed = "1";
  }
  state.meterFloor = meterOpts.floor;
  state.peakHold = meterOpts.peakHold;
  wire();
  // A scrollbar appearing narrows the page without a window resize.
  watchSize($("main"));
  switchView(viewFromHash() || "overview");
  connect();
  requestAnimationFrame(frame);
  // The screen picker is about screen capture, not the ADI-2. It used to be
  // set up inside loadADI, so it never appeared when that request failed and
  // it re-registered every listener each time the model reloaded.
  initRegionPicker();
  loadDisplays();
  initSurround();
  try {
    const [status, channels] = await Promise.all([
      request("/api/status"),
      request("/api/totalmix/channels").catch(() => []),
    ]);
    state.status = status;
    setChannels(channels || []);
    setMainDestination(tmStatus().main_destination);
    renderStatus();
  } catch (err) { notify(`Cannot reach RMEdiator: ${err.message}`, "error"); }
  await loadIdentity();
  await loadADI();
  await Promise.allSettled([loadMADI(), loadMIDIPortList()]);
  await loadDevices();
  try { state.controls = await request("/api/totalmix/controls"); } catch { /* optional */ }
  try {
    const sends = await request("/api/totalmix/sends");
    state.sends = sends.sends || [];
    buildSubmixOptions();
  } catch { /* optional */ }
  renderStatus();
}
boot();
