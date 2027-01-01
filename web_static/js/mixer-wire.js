/* The mixer's controls: what a click, a drag or a key on a strip does. */

/* A strip's fader writes the send into the chosen submix, or the channel's own
 * level when there is none. On Trim it moves all of the channel's sends. */
function setStripLevel(ch, db, step) {
  const nodes = state.view === "mixer" ? stripNodes.get(ch.key) : null;
  const send = submixSendFor(ch);
  // A channel of the group may be filtered out of the page.
  if (nodes) {
    nodes.fader.setAttribute("aria-valuetext", `${formatDB(db)} dB`);
    setText(nodes.readout, formatDB(db));
  }
  if (trimOn(ch)) {
    queueTrim(ch, db);
  } else if (send) {
    queueSendLevel(levelKeyOf(ch), send, db, "", step);
  } else {
    queueSend(ch.key, ch, "level", db, `/api/totalmix/channel/${ch.id}/level`, { value: db }, "Level", step);
  }
}
function typeStripLevel(readout) {
  const root = readout.closest(".strip");
  const ch = state.channelsByKey.get(root.dataset.key);
  if (!ch) return;
  const into = atStrip(root, () => state.submix), send = atStrip(root, () => submixSendFor(ch)), trim = trimOn(ch);
  if (trim && !openSendsOf(ch.key).length) return;
  typeLevel(readout, {
    now: () => {
      if (trim) return tmStatus().online === false || !trimOn(ch) ? null : trimTop(ch.key);
      const at = state.channelsByKey.get(ch.key), to = inMix(into, () => submixSendFor(at));
      if (!at || tmStatus().online === false || to?.destination !== send?.destination) return null;
      return to ? to.level : at.level;
    },
    min: MIN_DB, max: MAX_DB, label: `${ch.name} level`,
    key: `${ch.key}>${trim ? "trim" : send ? send.destination : ""}`,
    apply: (db) => { endTrimDrag(); setFader($(".fader", root), db); moveFader(root, db); },
  });
}
/* One position is 0.03 dB, so the arrow keys step half a dB instead. */
function wireFaderKeys(host) {
  host.addEventListener("keydown", (event) => {
    const up = { ArrowUp: 0.5, ArrowRight: 0.5, ArrowDown: -0.5, ArrowLeft: -0.5 }[event.key];
    const input = event.target.closest(".fader");
    if (!up || !input) return;
    event.preventDefault();
    input.value = faderPos(clamp(faderDb(Number(input.value)) + up, MIN_DB, MAX_DB));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/* What the parts of a channel do, for the mixer's rows and for a card with channels. */
function wireStrips(strips) {
  wireStripMore(strips);
  wireDragOnly(strips);
  wireFxSend(strips);
  wireFaderKeys(strips);
  /* The loopback chip writes a device address, and the strips host is
   * not a wireControlHost host - the FX rack, the rail, the device
   * detail and the channel editor are. So every click on it went
   * nowhere, which is indistinguishable from a switch TotalMix
   * refused. Scoped to the chip rather than wiring the whole strips
   * container, because the channel editor sits inside a row and is
   * already wired: a second handler over the same subtree would toggle
   * twice and land back where it started. */
  strips.addEventListener("click", (event) => {
    const el = event.target.closest("button.chip-loop[data-ctl], button.strip-sw[data-ctl]");
    if (!el || el.disabled) return;
    /* Optimistic, like every other switch here: TotalMix does not echo
     * a write back to the client that made it, and waiting for
     * confirmation that never comes is how a button springs back. */
    const next = ctlOn(el.dataset.ctl) ? 0 : 1;
    el.dataset.on = next ? "1" : "0";
    sendStripSwitch(el.dataset.ctl, next, buildStrips);
  });
  strips.addEventListener("input", (event) => {
    const root = event.target.closest(".strip");
    if (!root) return;
    const id = Number(root.dataset.id);
    const key = root.dataset.key;
    const ch = state.channelsByKey.get(key);
    const send = atStrip(root, () => submixSendFor(ch));
    if (event.target.classList.contains("fader")) {
      moveFader(root, faderDb(Number(event.target.value)));
    } else if (event.target.closest(".strip-pan")) {
      const pan = Number(event.target.value);
      const waits = atStrip(root, () => panKeyOf(ch));
      $(".strip-pan span", root).textContent = panLabel(pan);
      if (send) {
        queueSend(waits, send, "pan", pan, "/api/totalmix/control",
          { address: `/mix/${send.bus}/${send.source}/${send.destination}/balpan`, value: pan }, "Pan");
      } else {
        queueSend(waits, ch, "pan", pan, `/api/totalmix/channel/${id}/pan`, { value: pan }, "Pan");
      }
    }
  });
  strips.addEventListener("click", (event) => {
    // The ST badge: nothing on the wire says whether a named mono beside an
    // unused channel is a pair, so the user's own answer wins and is kept.
    const pair = event.target.closest("button[data-pair]");
    if (pair) {
      event.stopPropagation();
      const ch = state.channelsByKey.get(pair.closest(".strip").dataset.key);
      if (ch) { togglePair(pairKey(ch)); buildStrips(); }
      return;
    }
    const trim = event.target.closest("button[data-trim]");
    if (trim) {
      const ch = state.channelsByKey.get(trim.closest(".strip").dataset.key);
      if (ch) toggleTrim(ch);
      return;
    }
    const readout = event.target.closest(".strip-readout");
    if (readout) { typeStripLevel(readout); return; }
    const button = event.target.closest("button[data-control]");
    if (!button) return;
    const root = button.closest(".strip");
    const control = button.dataset.control;
    /* Cue is exclusive: one output at a time, held in a single
     * control-room address rather than a switch per channel. Clicking
     * the cued output clears it. */
    if (control === "cue") {
      const here = Number(button.dataset.cue);
      const next = ctlValue("/controlroom/cuechan") === here ? -1 : here;
      sendControl("/controlroom/cuechan", next, buildStrips);
      return;
    }
    /* The state is read from the channel, not from the button's class.
     * The class was toggled here and the channel left alone, so the next
     * frame wrote the old value back onto the button and the click after
     * that sent the same value again - a mute that only ever went one way.
     * The channel takes the write optimistically, as the server's does,
     * and the pending mark stops a frame built before it from undoing it. */
    const ch = state.channelsByKey.get(root.dataset.key);
    /* Solo on a source strip is a property of the *send*, not of the
     * channel.
     *
     * There is no /input/N/solo or /playback/N/solo anywhere in a live
     * mirror - the only solo addresses are the 4205
     * /mix/{in,pb}/{src}/{dst}/solo, one per matrix cell. So soloing a
     * source means soloing it into the submix you are looking at,
     * which is the same rule the fader already follows: with a submix
     * chosen the fader writes that send, and without one it writes the
     * main destination's. Routing the channel endpoint instead wrote
     * an address the desk does not have.
     *
     * An output keeps the channel path - it has no send to solo, and
     * its second button is CUE anyway. */
    const send = control === "solo" && ch ? atStrip(root, () => soloAddress(ch)) : null;
    if (send) {
      sendControl(send, ctlOn(send) ? 0 : 1, updateStripValues);
      return;
    }
    if (ch) switchChannel(ch, control, () => {
      const lit = setStripSwitch(button, ch, control);
      if (control === "mute") root.classList.toggle("is-muted", lit);
    });
  });

  /* Double-click a strip name to rename it, the way TotalMix and oscmix both
   * do. The input replaces the name rather than sitting beside it, because a
   * 62px strip has no room for both.
   *
   * The trap is the rebuild: buildStrips() replaces every strip's markup
   * whenever the channel set or filter changes, and a level message can
   * create a channel at any moment - so an edit in progress was destroyed
   * mid-keystroke, which reads as the field refusing to accept typing.
   * renamingKey holds the rebuild off, the same way a fader being dragged
   * holds off a value write.
   */
  strips.addEventListener("dblclick", (event) => {
    const name = event.target.closest(".strip-name");
    if (!name || !state.canWrite) return;
    const strip = name.closest(".strip");
    const ch = state.channelsByKey.get(strip.dataset.key);
    if (!ch) return;
    startRename(name, ch);
  });
}
function wireMixer() {
  for (const button of $$("#bus-filter button")) {
    button.addEventListener("click", () => {
      state.bus = button.dataset.bus;
      for (const b of $$("#bus-filter button")) b.classList.toggle("is-active", b === button);
      buildStrips();
    });
  }
  $("#channel-search").addEventListener("input", (e) => { state.search = e.target.value; buildStrips(); });
  for (const fold of $$(".mix-fold")) {
    fold.addEventListener("click", (event) => {
      event.stopPropagation();
      const bus = fold.dataset.row;
      const at = meterOpts.foldedRows.indexOf(bus);
      if (at === -1) meterOpts.foldedRows.push(bus);
      else meterOpts.foldedRows.splice(at, 1);
      saveMeterOpts();
      buildStrips();
    });
  }

  $("#mix-to").addEventListener("change", (e) => selectSubmix(Number(e.target.value)));
  $("#submix-copy-src")?.addEventListener("change", (e) => {
    const button = $("#submix-copy");
    if (button) button.disabled = e.target.value === "";
  });
  const submixCopy = $("#submix-copy");
  if (submixCopy) submixCopy.addEventListener("click", () => { runSubmixCopy(); });
  const refilterStrips = () => {
    saveMeterOpts();
    resetSilent();
    buildStrips();
  };
  $("#hide-silent").addEventListener("change", (e) => {
    state.hideSilent = meterOpts.mixerHideSilent = e.target.checked;
    $("#hide-silent-loops").hidden = !e.target.checked;
    refilterStrips();
  });
  $("#hide-silent-loops").addEventListener("change", (e) => {
    meterOpts.mixerSilentLoops = e.target.checked;
    refilterStrips();
  });
  $("#only-favourites").addEventListener("change", (e) => {
    meterOpts.mixerFavourites = e.target.checked;
    refilterStrips();
  });
  wireStripMeters();
  wireTrim();
  $("#mutes-idle").addEventListener("click", () => sendControl("/globalmute", 1, updateStripValues, newStep("Global Mute on")));
  $("#mixer-feeds").addEventListener("change", (e) => {
    meterOpts.mixerFeeds = e.target.value;
    refilterStrips();
  });

  /* One delegated listener for all three rows. The rows are rebuilt on every
   * filter change, so a listener on a row host would survive but one on a
   * strip would not. */
  const strips = $("#mix-rows");
  wirePicked(strips);
  wireDock();
  wireStripMenu(strips);
  wireRouteMenu(strips);
  wireMatrix();
  wireStrips(strips);
  wireGestures();
  document.querySelectorAll("[data-narrow-row]").forEach((button) => {
    button.addEventListener("click", () => {
      const bus = button.dataset.narrowRow;
      setRowNarrow(bus, !(meterOpts.narrowRows || []).includes(bus));
    });
  });
  document.querySelectorAll("[data-order-reset]").forEach((button) => {
    button.addEventListener("click", () => saveStripOrder(button.dataset.orderReset, []));
  });
  wireStripMove(strips);
  applyRowWidths();
  applyGroupColours();
  strips.addEventListener("click", (event) => {
    // Before the submix pick, or clicking the chip would also reroute the
    // desk on the way to opening a dialog.
    const edit = event.target.closest("button[data-edit]");
    if (edit) {
      event.stopPropagation();
      openChannelEditor(edit.closest(".strip").dataset.key, edit.dataset.edit);
      return;
    }
    const tab = event.target.closest("button[data-chanpage]");
    if (tab) {
      event.stopPropagation();
      showChannelPage(tab.dataset.chanpage);
      return;
    }
    if (event.target.closest("button[data-chansheet]")) {
      const ch = state.channelsByKey.get(editorChannel);
      if (ch) openChannelSheet(ch);
      return;
    }
    const nudge = event.target.closest("button[data-chanmove]");
    if (nudge) {
      event.stopPropagation();
      const by = nudge.dataset.chanmove;
      const ch = state.channelsByKey.get(editorChannel);
      if (ch) nudgeStrip(ch, Number(by));
      // The panel was rebuilt under the button; keep the focus for the next press.
      $(`button[data-chanmove="${by}"]`)?.focus();
      return;
    }
    if (event.target.closest("button[data-chanclose]")) {
      event.stopPropagation();
      closeChannelEditor();
      return;
    }
    const width = event.target.closest("button[data-strip-width]");
    if (width) {
      if (event.ctrlKey || event.metaKey) widthToTheRight(width.closest(".strip"));
      else toggleStripWidth(width.closest(".strip").dataset.key);
      return;
    }
    if (event.target.closest("button")) return;
    // Letting go of a fader or a knob is not a click on the strip.
    if (event.target.closest(".fader, .strip-pan input, .strip-fxsend, .knob input")) return;
    // Anywhere else on an output strip picks it as the submix.
    const strip = event.target.closest(".strip");
    if (strip && strip.dataset.bus === "output" && strip.dataset.submixable !== "0") {
      const index = state.channelsByKey.get(strip.dataset.key)?.index;
      if (index !== undefined) selectSubmix(index);
    }
  });
}
/* Mute or solo of a channel, from its button or from the matrix. */
function switchChannel(ch, control, paint, step, next = !ch[control]) {
  const current = Boolean(ch[control]);
  ch[control] = next;
  paint();
  if (control === "mute" && next && mutesIdle()) {
    notify("Set, but TotalMix's Global Mute is off, so no mute has an effect. The button above the meters turns it on.");
  }
  const mark = `${ch.key}:${control}`;
  waitFor(mark, undefined);
  post(`/api/totalmix/channel/${ch.id}/${control}`, { value: next }, control, step)
    .catch(() => { ch[control] = current; })
    .finally(() => { waitOver(mark); updateStripValues(); });
}
/* Phase is stored per side, and one press means both. */
function sendStripSwitch(address, next, redraw) {
  const half = address.match(/^\/(\w+)\/(\d+)\/phase$/);
  const step = half ? newStep() : undefined;
  sendControl(address, next, redraw, step);
  if (half && ctlOn(`/${half[1]}/${half[2]}/stereo`)) sendControl(`/${half[1]}/${Number(half[2]) + 1}/phase`, next, redraw, step);
}
