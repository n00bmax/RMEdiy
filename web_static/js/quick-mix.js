/* Quick mix: a few of the mixer's channels as a card. They are the mixer's own, drawn, wired
 * and metered by the same functions. Only the mix they stand in is the card's: the main
 * output's unless another is chosen. */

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
    + `</select></label><label class="field"><span>Stereo balance</span><select data-dopt="lean"><option value="">Shown for pairs</option><option value="off"${o.lean === "off" ? " selected" : ""}>Off</option></select></label>`
    + '<p class="hint">Choose no channels to show your favourites from the mixer, or else what is playing into this mix.</p>';
}
/* Less than this and the buttons and numbers that are elsewhere too make room for the fader. */
let quickLayouts = 0;   // another theme, font or density moves the meters without resizing the card
measured.push(() => { quickLayouts += 1; });
/* Which channel it is in TotalMix's own count, both numbers of a pair. */
const quickNumber = (ch) => `${{ input: "In", playback: "Play", output: "Out" }[ch.type]} ${stripKeys(ch).map((k) => Number(k.split("/")[1]) + 1).join("/")}`;
const QUICK_SHORT = 360, QUICK_COMPACT = 280, QUICK_TINY = 215, QUICK_ROOMY = 128;
function movedBeside(keys, key, target, after) {
  const list = keys.filter((k) => k !== key), at = list.indexOf(target);
  if (at < 0) return keys;
  list.splice(after ? at + 1 : at, 0, key);
  return list;
}
function mountQuickMix(host, o) {
  let shape = null, picked = null, nodes = new Map(), row = null, size = "", show = "all";
  const rows = document.createElement("div");
  rows.className = "mix-rows quick-mix";
  rows.dataset.feeds = "follow";
  rows.innerHTML = '<div class="strips"></div>';
  const strips = $(".strips", rows), filter = document.createElement("div"), none = document.createElement("p");
  none.className = "empty";
  none.textContent = "Nothing is playing into this mix. Choose channels under Options.";
  host.append(none, rows);
  // Beside the card's name, so the faders have the height.
  ($("h2", host.closest(".dash-card") || host) || host).append(filter);
  filter.className = "quick-filter";
  const here = (run) => atStrip(rows, run), leaning = () => o.lean !== "off";   // its own, not the mixer page's
  wireStrips(rows);
  /* Dragging a name moves the channel. From then on the card has its own list, in this order. */
  wireStripMove(rows, (key, target, after) => {
    const list = movedBeside(picked, key, target, after);
    const item = dashBoard().items[Number(rows.closest(".dash-card")?.dataset.i)];
    o.chans = list.join(",");
    if (item) item.o.chans = o.chans;
    saveDash();
    build();
  });
  rows.addEventListener("click", (event) => {
    const edit = event.target.closest("button[data-edit]"), ch = edit && state.channelsByKey.get(edit.closest(".strip").dataset.key);
    if (ch) openChannelSheet(ch);
  });
  filter.addEventListener("click", (event) => {
    const button = event.target.closest("[data-quick-show]");
    if (button) { show = button.dataset.quickShow; shape = null; }
  });
  function build() {
    if (stripsMustWait() || renamingKey !== null) return;
    const mix = String(quickInto(o) ?? "");
    if (rows.dataset.mix !== mix) rows.dataset.mix = mix;
    // The first list stays while the card does, or a level pulled down would take its channel away.
    if (o.chans || !picked?.length) picked = quickChannels(o).map((c) => c.key);
    const all = picked.map((k) => state.channelsByKey.get(k)).filter(Boolean);
    const next = JSON.stringify([show, rows.dataset.mix, state.canWrite, controlMarkupSignature(all),
      all.map((c) => [c.key, c.name, stripKeys(c), stripColour(c), isFavourite(c), trimOn(c)])]);
    if (next === shape) return;
    shape = next;
    const types = new Set(all.map((c) => c.type));
    const names = { all: "All channels", input: "Inputs", playback: "Playback", output: "Outputs" };
    if (!types.has(show)) show = "all";
    const focused = filter.contains(document.activeElement) ? document.activeElement.dataset.quickShow : null;
    filter.innerHTML = types.size < 2 ? "" : `<div class="segmented" role="group" aria-label="Channels shown">${["all", ...types].map((t) =>
      `<button type="button" data-quick-show="${t}" aria-pressed="${t === show}"${t === show ? ' class="is-active"' : ""}>${names[t]}</button>`).join("")}</div>`;
    if (focused) $(`[data-quick-show="${focused}"]`, filter)?.focus();
    const shown = all.filter((c) => show === "all" || c.type === show);
    if (shown.some((c) => c.type !== "output")) {
      filter.insertAdjacentHTML("afterbegin", `<span class="hint quick-into">Mix to ${esc(here(() => stripDestLabel()))}</span>`);
    }
    setHidden(none, shown.length > 0);
    setHidden(rows, !shown.length);
    rows.style.setProperty("--count", shown.length || 1);
    size = "";
    strips.innerHTML = here(() => shown.map(stripMarkup).join(""));
    nodes = new Map($$(".strip", strips).map((root) => {
      root.dataset.narrow = "0";   // a row that is narrow in the mixer keeps its faders here
      const ch = state.channelsByKey.get(root.dataset.key), parts = { ...stripParts(root, ch), narrow: false };
      parts.fader.disabled = !state.canWrite;
      if (parts.send) { parts.send.disabled = true; here(() => setText(parts.send, `\u2192 ${stripDestLabel()}`)); }
      setText($(".strip-sub", root), quickNumber(ch));
      return [ch.key, parts];
    }));
    row = null;
  }
  let seen = -1;
  const values = () => {
    seen = waitingChanged;
    const refused = stripsMustWait() ? null : refusedKey;
    here(() => nodes.forEach((parts, key) => { const ch = state.channelsByKey.get(key); if (ch) paintStripValues(ch, parts, refused); }));
  };
  const update = (now) => {
    if (!textFrame && seen !== waitingChanged) values();
    if (textFrame) {
      build();
      values();
      const { w, h } = boxSize(rows), balance = leaning() ? "1" : "0", is = `${w}x${h}x${balance}x${quickLayouts}`;
      if (is !== size) {
        size = is;
        row = null;
        rows.dataset.roomy = nodes.size && (w + 3) / nodes.size - 3 >= QUICK_ROOMY ? "1" : "0";
        rows.dataset.balance = balance;
        rows.dataset.short = h < QUICK_SHORT ? "1" : "0";
        rows.dataset.compact = h < QUICK_COMPACT ? "1" : "0";
        rows.dataset.tiny = h < QUICK_TINY ? "1" : "0";
      }
    }
    if (rows.hidden) return;
    const scrolled = strips.scrollLeft;
    levelsAt(meterOpts.mixerPoint, () => { for (const [key, parts] of nodes) readStripMeter(key, parts, now, stripMeters(), leaning()); }, stripMeters() !== "rms");
    row ??= measureLaneRow(strips, [...nodes.values()]);
    if (row && !drawLaneRow(row, scrolled, leaning())) row = null;
  };
  watchSize(rows);
  update.everyFrame = true;
  return update;
}
