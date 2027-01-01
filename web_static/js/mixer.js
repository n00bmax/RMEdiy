/* The mixer: which strips there are, what is in one, and keeping it up to date. */

/* What a strip's markup is built from. A channels frame arrives whenever
 * any fader, pan or mute on the desk moves - including the one being
 * dragged here, because the server publishes its own optimistic update -
 * and setChannels used to rebuild every strip on every one of them. So the
 * fader under the pointer was destroyed mid-drag, which ended the drag,
 * and every strip on the page blinked each time anything changed. A value
 * is written into the strip that already exists; only a change to what the
 * markup prints rebuilds it. */
/* The mirrored addresses that decide *markup* rather than a value.
 *
 * A controls frame arrives whenever anything on the desk moves, and
 * rebuilding on each one tore down 220 strips several times a second -
 * the meters are canvases inside them, so they read as flashing. The
 * guard was therefore the address *count*, which only catches the
 * opening snapshot. Everything that is markup rather than a number was
 * frozen from then on: loopback chips and lanes, the
 * stereo pairing, the rack and rail switches, until the page was reloaded.
 *
 * These addresses are switches and masks. They do not stream - nobody
 * toggles loopback twenty times a second - so hashing them is cheap and
 * a change in one really is a change to what should be on screen. The
 * continuous values stay out, and keep taking the no-rebuild path. */
let builtControlSig = null;
let builtControlCount = -1;
/* Two reasons to rebuild the strips: the address space grew (the opening
 * snapshot), or something that decides markup moved. Everything else is a
 * value, and is written into the strips that exist. */
function stripMarkupMoved() {
  const sig = controlMarkupSignature(state.channels);
  if (state.controls.length === builtControlCount && sig === builtControlSig) return false;
  builtControlCount = state.controls.length;
  builtControlSig = sig;
  return true;
}
function controlMarkupSignature(channels) {
  let out = "";
  /* Groups are not in it: their marks are painted in place. A group's flags hold the
   * mute as well, so with them every press of M rebuilt all channels, which flashed. */
  for (const c of channels) {
    out += `|${ctlValue(`/${c.type}/${c.index}/stereo`) ?? ""}`;
    if (c.type === "input" || c.type === "output") {
      out += `,${ctlValue(`/output/${c.index}/loopback`) ?? ""}`;
    }
  }
  for (const c of channels) {
    out += `${ctlOn(`/${c.type}/${c.index}/phase`) ? "1" : "0"}`;
  }
  return `${out}|${trimPossible()}|${dockKeys()}` + JSON.stringify(tmStatus().slot_names?.snapshot || "");
}
let builtChannelSig = null;
function channelSignature(channels) {
  /* The pairing is part of the signature, because it changes how many
   * strips there are and how many lanes each has. Leaving it out meant an
   * ST override redrew nothing: the strip kept its old lane count and the
   * second half stayed on screen as a strip of its own. */
  const { byKey } = channelGroups();
  let sig = channels.map((c) =>
    `${c.key}|${c.id}|${c.type}|${c.index}|${c.name}|${c.color ?? ""}` +
    `|${byKey.get(c.key)?.key ?? ""}|${byKey.get(c.key)?.stereo ? "s" : "m"}`)
    .join("\n");
  // Which panel is open is part of the signature: it is markup inside the
  // row, so opening, switching page or closing one is a change to what the
  // row contains and nothing else would redraw it.
  sig += `\n${editorChannel ?? ""}|${editorPage}`;
  /* Which inputs are fed by loopback. The lane is markup, so switching
     loopback on has to rebuild the strip or the mirror never appears. */
  sig += `\n${channels.filter((c) => c.type === "input"
    && Number(ctlValue(`/output/${c.index}/loopback`) ?? 0) > 0.5)
    .map((c) => c.key).join(",")}`;
  return sig;
}
function setChannels(channels) {
  state.channels = channels;
  state.channelsByKey = new Map(channels.map((c) => [c.key, c]));
  const sig = channelSignature(channels);
  if (sig !== builtChannelSig) {
    builtChannelSig = sig;
    buildStrips();
  } else {
    updateStripValues();
  }
  state.dirty.bridge = true;
  state.dirty.overview = true;
}
const stripNodes = new Map();
function visibleChannels(bus) {
  const needle = state.search.trim().toLowerCase();
  const feeds = feedsOnly() ? sendLookup(state.submix) : null;
  const docked = new Set(dockKeys());
  return state.channels.filter((ch) => {
    if (bus !== "all" && ch.type !== bus) return false;
    if (isPinned(ch) || docked.has(ch.key)) return true;
    if (feeds && ch.type !== "output" && ch.key !== editorChannel && !sendIsOpen(feeds.get(ch.key))) return false;
    if (needle && !`${ch.name} ${ch.key}`.toLowerCase().includes(needle)) return false;
    if (state.hideSilent && !isAudible(ch)) return false;
    if (meterOpts.mixerFavourites && !isFavourite(ch) && ch.key !== editorChannel
        && !(ch.type === "output" && ch.index === state.submix)) return false;
    return true;
  });
}
/* Hide silent keeps a strip while its meter shows something and for ten
 * seconds after, so the rows do not jump at every gap in the music. The
 * chosen submix and the channel being edited stay whatever they do. */
const SILENT_AFTER_MS = 10000;
const heardAt = new Map();
let audibleSig = "";
/* Start listening again: which strips count as silent has changed. */
function resetSilent() {
  heardAt.clear();
  noteAudible();
  audibleSig = "";
}
function isAudible(ch) {
  if (ch.key === editorChannel) return true;
  if (ch.type === "output" && ch.index === state.submix) return true;
  return performance.now() - (heardAt.get(ch.key) ?? -Infinity) < SILENT_AFTER_MS;
}
function noteAudible() {
  const now = performance.now();
  const sounds = (key) => meterValues(key).some((db) => db > -60);
  for (const ch of state.channels) {
    if (sounds(ch.key) || (meterOpts.mixerSilentLoops && ch.type === "input"
        && Number(ctlValue(`/output/${ch.index}/loopback`) ?? 0) > 0.5 && sounds(`out/${ch.index}`))) {
      heardAt.set(ch.key, now);
    }
  }
}
/* Only the strips that feed the chosen output, when that is asked for. */
function feedsOnly() {
  return meterOpts.mixerFeeds === "only" && state.submix !== null && state.submix !== undefined;
}
/* The strips are rebuilt when the set changes, but never under a drag. */
function refreshSilent() {
  if (!state.hideSilent && !feedsOnly()) return;
  if (state.hideSilent) noteAudible();
  if (draggingControl) return;
  const sig = visibleChannels("all").map((c) => c.key).join(",");
  if (sig === audibleSig) return;
  audibleSig = sig;
  buildStrips();
}
/* The mixer is TotalMix's three rows: hardware in on top, software playback
 * under it, hardware out along the bottom. The bus filter hides rows rather
 * than filtering one flat list, because the rows are the layout. */
const MIX_ROWS = [
  { bus: "input", host: "#strips-input", count: "#mix-count-input" },
  { bus: "playback", host: "#strips-playback", count: "#mix-count-playback" },
  { bus: "output", host: "#strips-output", count: "#mix-count-output" },
];
/* Pinned strips have a container of their own beside the row, so they and their
 * meters stay where they are while the row scrolls. */
const STRIP_HOSTS = MIX_ROWS.flatMap(({ bus, host }) => [{ bus, host: `#pinned-${bus}`, pinned: true }, { bus, host, pinned: false }])
  .concat({ host: "#strips-dock", dock: true });
function outputNameAt(index) {
  const ch = state.channels.find((c) => c.type === "output" && c.index === index);
  return ch?.name || ctlValue(`/output/${index}/name`) || "";
}
/* "3 of 39" while a filter is on, so hidden strips are not a mystery. */
function stripCount(bus, shown) {
  const all = stripLeaders(state.channels.filter((c) => c.type === bus)).length;
  if (shown === all) return all ? `${all}` : "none";
  return `${shown} of ${all}`;
}
/* The parts of one channel on the page, wherever it stands. */
function stripParts(root, ch) {
  const meter = $(".strip-meter", root);
  return {
    root,
    fader: $(".fader", root),
    readout: $(".strip-readout", root),
    meter,
    peakBox: $(".strip-peaks", root),
    texts: [],
    lanes: stripIsStereo(ch) ? 2 : 1,
    loops: meter?.dataset.loopin ? (stripIsStereo(ch) ? 2 : 1) : 0,
    narrow: stripIsNarrow(ch),
    bus: ch.type,
    levels: [],
    mute: $('button[data-control="mute"]', root),
    solo: $('button[data-control="solo"]', root),
    cue: $('button[data-control="cue"]', root),
    trim: $("button[data-trim]", root),
    trimMarks: $(".trim-marks", root),
    fx: $(".strip-fxsend", root),
    pan: $(".strip-pan input", root),
    panKnob: $(".strip-pan", root),
    panLabel: $(".strip-pan span", root),
    chips: $$(".strip-chips button", root),
    send: $(".strip-send", root),
    width: $(".strip-width", root),
    rail: $(".fader-rail", root),
    keys: stripKeys(ch),
  };
}
function buildStrips() {
  if (stripsMustWait()) return;
  renderMixRail();
  // A rename in progress owns the markup; rebuilding would delete the input
  // the user is typing into, which reads as the field refusing keystrokes.
  if (renamingKey !== null || movingStrip) return;
  if (meterOpts.mixerMatrix) { drawMatrix(); applySubmixHighlight(); return; }
  const channels = [], docked = new Set(dockedChannels().map((ch) => ch.key));
  let dockPanel = "";
  for (const row of MIX_ROWS) {
    const host = $(row.host);
    const section = $(`.mix-row[data-bus="${row.bus}"]`);
    if (!host) continue;
    const shown = state.bus === "all" || state.bus === row.bus;
    if (section) {
      section.hidden = !shown;
      // Folded is not hidden: the header stays so the row can be unfolded,
      // and the strips are not built at all, which is also why folding a row
      // you are not using makes the page cheaper and not just shorter.
      section.dataset.folded = meterOpts.foldedRows.includes(row.bus) ? "1" : "0";
    }
    const folded = meterOpts.foldedRows.includes(row.bus);
    const all = shown && !folded ? orderStrips(row.bus, stripLeaders(visibleChannels(row.bus))) : [];
    const rows = all.filter((ch) => !docked.has(ch.key));
    if (row.bus === "output") {
      const dock = $("#strips-dock"), here = shown && !folded ? dockedChannels() : [];
      dock.hidden = !here.length;
      dock.innerHTML = here.map(stripMarkup).join("");
      channels.push(...here);
      const open = here.find((ch) => ch.key === editorChannel);
      dockPanel = open ? chanPanelMarkup(open) : "";
    }
    const fixed = rows.filter(isPinned);
    const edited = fixed.find((ch) => ch.key === editorChannel);
    const pins = $(`#pinned-${row.bus}`);
    pins.hidden = !fixed.length;
    pins.innerHTML = fixed.map(stripMarkup).join("");
    host.innerHTML = (edited ? chanPanelMarkup(edited) : "") + rows.filter((ch) => !isPinned(ch)).map((ch) =>
      stripMarkup(ch) + (ch.key === editorChannel ? chanPanelMarkup(ch) : "")).join("") + (row.bus === "output" ? dockPanel : "");
    const reset = $(`[data-order-reset="${row.bus}"]`);
    if (reset) reset.hidden = !meterOpts.stripOrder?.[row.bus]?.length;
    const count = $(row.count);
    if (count) {
      count.textContent = folded
        ? `${visibleChannels(row.bus).length} folded`
        : stripCount(row.bus, all.length);
    }
    channels.push(...rows);
  }
  $("#mixer-empty").hidden = state.status === null || channels.length > 0;

  renderChannelEditor();
  dropLanes();
  const before = new Map(stripNodes);
  stripNodes.clear();
  for (const ch of channels) {
    const root = $(`#mix-rows .strip[data-key="${CSS.escape(ch.key)}"]`);
    if (!root) continue;
    stripNodes.set(ch.key, { ...stripParts(root, ch), dock: docked.has(ch.key), pinned: isPinned(ch) && !docked.has(ch.key) });
  }
  /* Size the strips to the window now that they exist. Doing it before
     this point measures three empty rows - about a hundred pixels of
     headers - decides there is room for the maximum, and never looks
     again, which is how the first version came out pinned at 420px
     with the rows running 841px off the bottom of the screen. */
  fitMixerHeight();
  // New channels carry no marks yet: which output is selected and what feeds it.
  applySubmixHighlight();
  // The new channels go on with the bars the old ones had, not with an empty frame.
  for (const [key, nodes] of stripNodes) {
    const old = before.get(key);
    if (old?.lanes !== nodes.lanes || old.loops !== nodes.loops) continue;
    for (const what of ["levels", "soft", "texts", "overs", "lean"]) nodes[what] = old[what];
  }
  drawLanes(laneScroll());
}
const STRIP_SCALE = [6, 0, -6, -10, -20, -40, -60, -80];
/* A fader ends at -65 dB, and a level goes on. As in TotalMix the meter has some room below
 * the fader's end: this share of its height, in percent, for the way down to METER_END.
 * --meter-foot in the stylesheet is the same number. */
const METER_FOOT = 10, METER_END = -100;
/* TotalMix's fader curve, from the "Fader curve" sheet of RME's Global OSC
 * table: position 0 to 1023, straight above -6 dB and parabolic below. The
 * fader input holds the position, so a cap sits where the desk's does. */
const FADER_TOP = 1023;
function faderPos(db) {
  if (!(db > MIN_DB)) return 0;
  const pos = db >= -6 ? (db + 26.8235294118) / 0.0320855615
    : 826 - Math.sqrt(Math.max(0, -34869 - 11033 * db));
  return clamp(Math.round(pos), 0, FADER_TOP);
}
function faderDb(pos) {
  const db = pos >= 649 ? pos * 0.0320855615 - 26.8235294118
    : pos * pos * (-1 / 11033) + pos * 0.1497326203 - 65;
  return db < -64.9 ? MIN_DB : Math.round(clamp(db, MIN_DB, MAX_DB) * 10) / 10;
}
/* Where a level sits on the strip. The cap is 14px tall and its middle marks
 * the value, so the scale is inset by half a cap at each end. */
const faderPlace = (db) => `calc(7px + (100% - 14px) * ${(rulerPercent(db) / 100).toFixed(4)})`;
/* The same place as a share of a meter lane, whose ends the stylesheet insets
 * by that half cap. */
const rulerPercent = (db) => (db < MIN_DB ? clamp((db - METER_END) / (MIN_DB - METER_END), 0, 1) * METER_FOOT
  : METER_FOOT + (faderPos(db) / FADER_TOP) * (100 - METER_FOOT));
function setFader(input, db) {
  const at = faderPos(db), says = `${formatDB(db)} dB`;
  if (Number(input.value) !== at) input.value = at;
  // Writing an attribute costs the same when the value is the one it had.
  if (input.getAttribute("aria-valuetext") !== says) input.setAttribute("aria-valuetext", says);
}
function stripScaleMarkup() {
  return STRIP_SCALE.map((db) => `<span style="bottom:${faderPlace(db)}"${
    db === 0 ? ' data-major="1"' : Math.abs(db) === 6 || db === -80 ? ' data-minor="1"' : ""}>${
    db > 0 ? `+${db}` : Math.abs(db)}</span>`).join("");
}
/* A line beside the fader's slot for each number, and none without one. */
function stripTicksMarkup() {
  return STRIP_SCALE.filter((db) => db > MIN_DB).map((db) => `<i style="bottom:${faderPlace(db)}"${
    db === 0 ? ' data-major="1"' : Math.abs(db) === 6 ? ' data-minor="1"' : ""}></i>`).join("");
}
/* TotalMix's strip colours by index, sampled from its own window. 0 is a
 * channel hidden there, 1 its default grey, and 2 has not been seen; all
 * three stay untinted. TotalMix only sends this value, it cannot be set. */
const STRIP_COLOURS = ["", "", "", "#ff7a1f", "#ff4040", "#4a94ff", "#1fd64a", "#f1c300", "#b86bff"];
/* While a rename is open the strip list must not be rebuilt under it. */
let renamingKey = null;
function startRename(label, ch) {
  const input = document.createElement("input");
  input.className = "strip-rename";
  input.type = "text";
  input.value = ch.name || "";
  input.setAttribute("aria-label", `Rename ${ch.name || ch.key}`);
  renamingKey = ch.key;

  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const wanted = input.value.trim();
    renamingKey = null;
    input.replaceWith(label);
    if (!commit || !wanted || wanted === ch.name) return;
    try {
      await post("/api/totalmix/control",
        { address: `${chanPrefix(ch)}/name`, value: wanted }, "Rename");
      /* TotalMix does not echo a write back to the client that made it, so
       * the name is applied here or the strip shows the old one until
       * something else happens to refresh it. */
      ch.name = wanted;
      const mirrored = state.controls.find((c) => c.address === `${chanPrefix(ch)}/name`);
      if (mirrored) { mirrored.value = wanted; dropControlIndex(); }
      buildStrips();
    } catch { /* post() has already notified */ }
  };

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); finish(true); }
    if (event.key === "Escape") { event.preventDefault(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
  label.replaceWith(input);
  input.focus();
  input.select();
}
function stripColour(ch) {
  return ownColour(ch) || STRIP_COLOURS[ch.color || 0] || "";
}
/* A generated name is "Output 12", so printing a 12 chip beside it spends a
 * fifth of a 62px strip saying the same number twice - and the name is what
 * gets ellipsised for it, which is how every strip came to read "Outpu...".
 * The chip earns its place only next to a real name, where the index is not
 * otherwise on screen. Both are in the title either way. */
function nameCarriesIndex(ch) {
  return new RegExp(`\\b${ch.index + 1}$`).test(ch.name || "");
}
/* The strip, laid out the way TotalMix lays one out.
 *
 * The order is theirs, because it is the order the desk teaches: the name
 * band, the pan knob, mute and solo, the two peak numbers, then the body -
 * meters hard left, the printed scale, the fader, and the chips that open
 * the processing - and the fader's own value underneath. Before this it
 * was name, one peak, meter and fader, then a stack of rows at the bottom
 * holding the buttons, a horizontal pan slider and the switches, which
 * spent most of a strip's height on controls that are not what anybody is
 * looking at and left the meter a sliver.
 *
 * The scale is printed on every strip again. One sticky ruler per row was
 * the right call when the strips carried no numbers of their own, and it
 * is the wrong one here: TotalMix prints 0 6 10 20 40 60 on every strip,
 * the scale is what makes the fader cap and the meter readable against
 * each other, and a ruler thirty columns away is not a reference.
 *
 * The switches are gone from the strip and live in the editor's settings
 * page, which is where TotalMix keeps them. They were a wrapping row of
 * four buttons on every strip, read as the busiest thing on it, and are
 * the controls you touch least.
 */
/* Is this strip a stereo pair?
 *
 * TotalMix shows a pair as one strip with two lanes and two peak numbers,
 * addressed at its even index - which is also why the fader write needs no
 * special case here: the right half has no address in the matrix, so the
 * leader's is the pair's.
 *
 * The grouping is channelGroups(), the same resolver the meter walls use,
 * including the user's own ST overrides. Two deciders would drift, and the
 * one that drifts is always the one nobody is looking at. */
function stripIsStereo(ch) {
  return channelGroups().byKey.get(ch.key)?.stereo === true;
}
/* The meter keys a strip draws: both halves of a pair, or its own. */
function stripKeys(ch) {
  const group = channelGroups().byKey.get(ch.key);
  return group ? group.members.map((m) => m.key) : [ch.key];
}
/* One strip per group, not per channel.
 *
 * Before this the right half of a stereo pair got a strip of its own, and
 * because it has no address in the matrix its fader wrote nothing and its
 * meter was the left half's level copied across - a strip that looked
 * exactly like a working one and was neither. It also meant a mono channel
 * drew two identical bars, since the painter fills both lanes from one
 * value when it only has one. */
function stripLeaders(channels) {
  const { byKey } = channelGroups();
  const seen = new Set();
  const out = [];
  for (const ch of channels) {
    const group = byKey.get(ch.key);
    if (!group) { out.push(ch); continue; }
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    // The pairing is kept for long and its channels with it, so their levels are old.
    out.push(state.channelsByKey.get(group.key) || group.members[0]);
  }
  return out;
}
/* Loopback stands left of the level, and under the + of a narrow channel. It has two ends.
 * On an output it is a switch: the hardware input of the same number then carries this
 * output and not its own socket. On that input it only tells, because a button there would
 * write to another channel. A narrow channel only shows it: a switch that small would be
 * hit by accident. Only the output has the address; the ends share their index. */
function loopMarkup(ch, loopIn) {
  const at = `/${ch.type}/${ch.index}/loopback`;
  const own = ch.type === "output" && ctlHas(at), lit = own && ctlOn(at);
  const sign = (title, kind) => `<span class="strip-loop" data-kind="${kind}" role="img" aria-label="${esc(title)}" title="${esc(title)}">${stripIcon("loop")}</span>`;
  if (loopIn) {
    return sign(`Fed by loopback from ${outputNameAt(ch.index) || "the matching output"} - this channel is not carrying its own input socket`, "in");
  }
  if (!own) return "";
  const title = "Loopback to the matching hardware input";
  return `<button data-ctl="${esc(at)}" data-ctl-kind="toggle" class="chip-loop" aria-pressed="${lit}"`
    + ` aria-label="${title}" title="${title}"${lit ? ' data-on="1"' : ""}>${stripIcon("loop")}</button>`
    + (lit ? sign("Loopback is on: the computer can record this output", "out") : "");
}
function stripMarkup(ch) {
  /* Is this input fed by its matching output's loopback? The address
     is published on the output, so an input looks across at its own
     index. */
  const loopIn = ch.type === "input"
    && Number(ctlValue(`/output/${ch.index}/loopback`) ?? 0) > 0.5;
  const colour = stripColour(ch);
  const stereo = stripIsStereo(ch);
  return `
    <article class="strip" data-key="${esc(ch.key)}" data-id="${ch.id}" data-bus="${esc(ch.type)}"
             data-narrow="${stripIsNarrow(ch) ? "1" : "0"}"
             ${colour ? `style="--strip-colour:${colour}"` : ""} ${colour ? `data-coloured="1"` : ""}>
      <div class="strip-head">
        <span class="strip-name" title="${esc(ch.name)} - ${esc(ch.type)} ${ch.index + 1}. Drag to move, double-click to rename">${esc(shortName(ch))}</span>
        <button class="strip-more" data-fav="${isFavourite(ch) ? "1" : "0"}" title="Favourite, colour, name" aria-label="${esc(ch.name)}: favourite, colour, name">${isFavourite(ch) ? "★" : "⋯"}</button>
      </div>
      <div class="strip-top">
        <span class="strip-sub">${nameCarriesIndex(ch) ? "" : ch.index + 1}</span>
        ${stripPanMarkup(ch, stereo)}
        <button class="strip-pair" data-pair="1" data-stereo="${stereo ? "1" : "0"}"
                aria-label="Stereo pair" aria-pressed="${stereo}"
                title="${stereo ? "Stereo pair" : "Mono"} - click to override">ST</button>
      </div>
      ${stripSwitchesMarkup(ch)}
      <div class="strip-peaks" aria-hidden="true"></div>
      <div class="strip-body">
        <div class="strip-meter"${loopIn ? ` data-loopin="1"` : ""} aria-hidden="true">
        </div>
        <div class="strip-scale" aria-hidden="true">${stripScaleMarkup()}</div>
        <div class="fader-rail">
          <div class="fader-ticks" aria-hidden="true">${stripTicksMarkup()}</div>
          ${ch.type === "output" ? "" : '<div class="trim-marks" aria-hidden="true"></div>'}
          <input class="fader" type="range" min="0" max="${FADER_TOP}" step="1"
                 value="${faderPos(ch.level)}" aria-label="${esc(ch.name)} level">
        </div>
        ${stripChipsMarkup(ch)}
      </div>
      <div class="strip-foot">
        ${loopMarkup(ch, loopIn)}
        <button class="strip-readout" title="Type a level" aria-label="${esc(ch.name)} level, dB">${formatDB(ch.level)}</button>
        <button class="strip-width" data-strip-width="1" title="${esc(stripWidthLabel(ch, stripIsNarrow(ch)))}"
                aria-label="${esc(stripWidthLabel(ch, stripIsNarrow(ch)))}">${stripIsNarrow(ch) ? "+" : "\u2212"}</button>
        ${stripDestMarkup(ch)}
      </div>
    </article>`;
}
/* The pan knob, or the word MONO where there is nothing to pan.
 *
 * TotalMix's rule, read off a live desk rather than inferred: a mono
 * OUTPUT prints a greyed "MONO" where the knob would be, and a mono input
 * or playback keeps its knob. That is the physical distinction - an output
 * is one socket and has no second side to sit between, while a mono source
 * is panned into whichever stereo submix it feeds, which is exactly what
 * its send's balpan is for. Checked against the hardware outputs row,
 * where Front(TV) L, Center, Subwoofer and ADAT 1-4 all read MONO while
 * Back Center and ADAT 5/6 carry a knob, and against the inputs row, where
 * the mono Mic 11 and Mic 12 carry one.
 *
 * Drawing a knob there anyway is not a cosmetic slip: balance on a single
 * speaker feed is a control that cannot do anything, which is the one
 * thing this console is not supposed to put on screen. */
function stripPanMarkup(ch, stereo) {
  if (ch.type === "output" && !stereo) {
    return `<div class="strip-mono" title="${esc(ch.name)} is a single output - there is nothing to pan">MONO</div>`;
  }
  return `
      <label class="strip-pan" title="${esc(ch.name)} pan">
        <input type="range" min="-1" max="1" step="0.02" value="${ch.pan}" aria-label="${esc(ch.name)} pan">
        <span>${panLabel(ch.pan)}</span>
      </label>`;
}
/* The chips down the right of the body: settings, EQ, dynamics.
 *
 * A chip is offered only where the channel has the block behind it, the
 * same rule the editor's own panels follow - a playback strip has no EQ at
 * all, and a chip that opens an empty panel is worse than no chip. The
 * dot beside EQ or D is TotalMix's: it says the block is switched on, not
 * that it exists. */
/* Drawn, not typed. The gear, loop and phase characters came from whatever
 * font had them, so each was a different size and weight. */
const STRIP_ICONS = {
  loop: '<path d="M3 7a4 4 0 0 1 4-3h5M10 2l2.4 2L10 6M13 9a4 4 0 0 1-4 3H4M6 14l-2.4-2L6 10"/>',
  phase: '<circle cx="8" cy="8" r="4.2"/><path d="M12.6 3.4 3.4 12.6"/>',
  gear: '<path d="M2 5h6M12 5h2M2 11h2M8 11h6"/><circle cx="10" cy="5" r="1.9"/><circle cx="6" cy="11" r="1.9"/>',
};
const stripIcon = (name) =>
  `<svg class="ico" viewBox="0 0 16 16" aria-hidden="true">${STRIP_ICONS[name]}</svg>`;
function stripChipsMarkup(ch) {
  const has = (addr) => ctlValue(`/${ch.type}/${ch.index}${addr}`) !== null;
  const chips = [
    ["phase", stripIcon("phase"), "Phase invert", ctlHas(`${chanPrefix(ch)}/phase`),
      ctlOn(`${chanPrefix(ch)}/phase`)],
    ["settings", stripIcon("gear"), "Settings", true, false],
    ["eq", "EQ", "EQ and low cut", has("/eq/band1gain"), chipBlockOn(ch, "eq")],
    ["dyn", "DYN", "Dynamics and auto level", has("/dynamics/gain"), chipBlockOn(ch, "dyn")],
  ];
  return `<div class="strip-chips">` + stripInputSwitches(ch) + fxSendMarkup(ch) + trimButtonMarkup(ch) + chips
    .filter(([, , , present]) => present)
    .map(([page, label, title, , lit]) => {
      if (page === "phase") {
        // A device switch, not a panel: it writes rather than opening.
        return `<button data-ctl="${esc(`${chanPrefix(ch)}/phase`)}"`
          + ` data-ctl-kind="toggle" class="strip-sw chip-sw"`
          + ` aria-pressed="${!!lit}" aria-label="${esc(title)}"`
          + ` title="${esc(title)}"${lit ? ' data-on="1"' : ""}>${label}</button>`;
      }
      const open = editorChannel === ch.key && editorPage === page;
      return `<button data-edit="${page}" aria-label="${esc(title)}" aria-expanded="${open}" title="${esc(title)}"${lit ? ' data-on="1"' : ""}>${label}</button>`;
    })
    .join("") + `</div>`;
}
/* A mono source going into a mono output has no second side to pan to.
 * TotalMix prints MONO there, and gives the same strip its knob back when
 * the submix in view is a stereo one. */
function panIsMoot(ch) {
  if (stripIsStereo(ch)) return false;
  const dest = state.submix ?? state.mainDestination;
  if (dest === null || dest === undefined) return false;
  const out = state.channels.find((c) => c.type === "output" && c.index === dest);
  return !!out && !stripIsStereo(out);
}
/* Is the block behind a chip switched on? The EQ chip opens EQ and low
 * cut, and the D chip dynamics and auto level, so either half lights it.
 * The switch is /eq/enable: there is no bare /eq address, and reading one
 * left both chips dark on every channel. */
function chipBlockOn(ch, page) {
  const p = `/${ch.type}/${ch.index}`;
  return page === "eq"
    ? ctlOn(`${p}/eq/enable`) || ctlOn(`${p}/lowcut/enable`)
    : ctlOn(`${p}/dynamics/enable`) || ctlOn(`${p}/autolevel/enable`);
}
/* The knob's arc, as a turn fraction on the element.
 *
 * TotalMix's pan knob sweeps 270 degrees with centre at the top. The
 * gradient starts at the bottom of the dial and runs clockwise, so hard
 * left is an eighth of a turn, centre is a half and hard right is seven
 * eighths. */
function setPanAngle(knob, pan) {
  if (!knob) return;
  const turn = (0.5 + Math.max(-1, Math.min(1, Number(pan) || 0)) * 0.375).toFixed(4);
  if (knob.style.getPropertyValue("--pan-turn") !== turn) {
    knob.style.setProperty("--pan-turn", turn);
    knob.dataset.side = panSide(Number(pan) || 0);
  }
}
const panLabel = (pan) =>
  panSide(pan) + (panSide(pan) === "C" ? "" : Math.round(Math.abs(pan) * 100));
/* One channel's values, in the mix that is on screen or that inMix has set. */
function paintStripValues(ch, nodes, rejectedKey) {
  const key = ch.key;
  // The chips' dots are read back from the mirror rather than left on
  // whatever the last click set, so a block switched on in TotalMix
  // itself lights here too.
  for (const chip of nodes.chips || []) {
    const page = chip.dataset.edit;
    if (page !== "eq" && page !== "dyn") continue;
    const on = chipBlockOn(ch, page) ? "1" : "";
    if ((chip.dataset.on || "") !== on) chip.dataset.on = on;
    setPressed(chip, on === "1");
  }
  const levelKey = levelKeyOf(ch), busy = state.pending.has(levelKey);
  // With a submix chosen an input or playback fader is that send, as it
  // is in TotalMix; with none it is the main destination's.
  const send = submixSendFor(ch);
  const level = trimOn(ch) ? trimTop(ch.key) : send ? send.level : ch.level;
  paintTrim(ch, nodes);
  paintFxSend(ch, nodes.fx);
  paintFaderGroup(ch, nodes.rail);
  const panKey = panKeyOf(ch);
  const pan = state.pending.get(panKey) ?? (send ? send.pan : ch.pan);
  const going = state.pending.get(levelKey);   // where a drag is, before the desk reports it
  // The one under the hand has its place from there. Every other one of this level follows.
  if ((!busy || Number.isFinite(going)) && (document.activeElement !== nodes.fader || levelKey === rejectedKey)) setFader(nodes.fader, busy ? going : level);
  if (!busy || Number.isFinite(going)) setText(nodes.readout, formatDB(busy ? going : level));
  // A click is in flight: the frame that carries it back may not have
  // been built yet, and an older one must not undo it.
  if (!state.pending.has(`${key}:mute`)) {
    nodes.root.classList.toggle("is-muted", setStripSwitch(nodes.mute, ch, "mute"));
  }
  /* An output has no solo button - it has CUE, which is exclusive and
   * lives in one control-room address rather than per channel. The
   * node is therefore null on every output strip, and the
   * unguarded read threw "Cannot read properties of null (reading
   * 'classList')" out of updateStripValues - which runs from the
   * group-mute path, so the symptom was the rail's mute buttons
   * having stopped working. */
  if (nodes.solo && !state.pending.has(`${key}:solo`)) {
    setStripSwitch(nodes.solo, ch, "solo");
  }
  if (nodes.cue) {
    const cued = ctlValue("/controlroom/cuechan") === ch.index;
    nodes.cue.classList.toggle("is-on", cued);
    setPressed(nodes.cue, cued);
  }
  // A mono output has no knob at all, so every read of it is guarded.
  const noPan = !!nodes.pan && ch.type !== "output" && panIsMoot(ch);
  if (nodes.pan) {
    const flag = noPan ? "1" : "0";
    if (nodes.panKnob.dataset.nopan !== flag) {
      nodes.panKnob.dataset.nopan = flag;
      nodes.pan.disabled = noPan;
    }
  }
  if (noPan) setText(nodes.panLabel, "MONO");
  else if (nodes.pan && (document.activeElement !== nodes.pan || panKey === rejectedKey)) {
    nodes.pan.value = pan;
    setText(nodes.panLabel, panLabel(pan));
  }
  // The knob's arc is CSS, driven from the value: a conic gradient needs
  // a turn fraction, and the pointer angle is the same number.
  setPanAngle(nodes.panKnob, pan);
}
function updateStripValues(rejectedKey) {
  if (meterOpts.mixerMatrix) { refreshMatrix(); return; }
  for (const [key, nodes] of stripNodes) {
    const ch = state.channelsByKey.get(key);
    if (ch) paintStripValues(ch, nodes, rejectedKey);
  }
  paintTrimmedOutputs();
  paintGang();
  paintPicked();
  showIdleMutes();
}
