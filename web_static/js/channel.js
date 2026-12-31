/* One channel's processing, opened beside its strip. */

/* ---- the channel editor ------------------------------------------------
 *
 * TotalMix publishes a channel's whole processing chain as OSC addresses -
 * three EQ bands, a low cut, a compressor/expander, auto level, and on an
 * output a nine-band room EQ - and until now the console showed a fader and
 * a mute of it. The editor is where the rest lives, because a strip 62px
 * wide is not where anyone wants to set a Q.
 *
 * It reads and writes through the same control mirror the device page uses,
 * so there is one writer and one optimistic update, not two.
 */

/* EQ band types, in list box order. The same index means a different filter
 * on a low band and a high one. */
const TMIX_LOW_TYPES = ["Peak", "Low Shelf", "High Pass", "Low Pass"];
const TMIX_HIGH_TYPES = ["Peak", "High Shelf", "Low Pass", "High Pass"];
const TMIX_LOW_SHAPE = ["peaking", "lowshelf", "highpass", "lowpass"];
const TMIX_HIGH_SHAPE = ["peaking", "highshelf", "lowpass", "highpass"];
/* Band 1 is the low end. The other bands that carry a type - 3 on a channel,
 * 8 and 9 in the Room EQ - are all at the high end. */
function bandTypeTable(n) {
  return n === 1 ? { names: TMIX_LOW_TYPES, shapes: TMIX_LOW_SHAPE }
    : { names: TMIX_HIGH_TYPES, shapes: TMIX_HIGH_SHAPE };
}
const TMIX_SLOPES = ["6 dB/oct", "12 dB/oct", "18 dB/oct", "24 dB/oct"];
const TMIX_CROSSFEED = ["Off", "1", "2", "3", "4", "5"];
const tmStatus = () => state.status?.totalmix || {};
const isUFXPlus = () => /UFX\+/.test(tmStatus().device || ctlValue("/status/device") || "");
/* Reference levels, in the order of TotalMix's own list box, which is what
 * the index counts. The list differs per socket and per device, so only the
 * UFX+ is named, from its manual; anywhere else the bare index is shown. */
function refLevelNames(ch) {
  if (!isUFXPlus()) return null;
  if (ch.type === "input") return ["+4 dBu", "Lo Gain"];
  if (ch.index >= 8) return ["Low", "High"];
  const line = ["-10 dBV", "+4 dBu", "Hi Gain"];
  return ch.index < 2 ? [...line, "+24 dBu"] : line;
}
/* The UFX+'s line inputs trim 0 to 12 dB, its mic inputs reach 75. */
function inputGainRange(ch) {
  if (!isUFXPlus() || ch.type !== "input") return {};
  return { min: 0, max: ch.index < 8 ? 12 : 75 };
}
let editorChannel = null;   // the key of the channel being edited
/* Which page the editor is showing: settings, eq or dyn. The strip's chips
 * each open their own, the way TotalMix's gear, EQ and D do, so a click
 * lands on the thing it names rather than on a scroll of every block. */
let editorPage = "settings";
function showChannelPage(page) { editorPage = page; buildStrips(); }
function closeChannelEditor() { editorChannel = null; buildStrips(); }
function chanPrefix(ch) {
  if (ch.type === "output") return `/output/${ch.index}`;
  if (ch.type === "playback") return `/playback/${ch.index}`;
  return `/input/${ch.index}`;
}
/* A band is three or four addresses that have to be read together, and a
 * band whose freq never arrived is not a band - drawing it at 0 Hz would
 * put a handle hard against the left edge of the curve. */
function tmixBands(prefix, count, group = "eq") {
  const at = (n, role) => `${prefix}/${group}/band${n}${role}`;
  const bands = [];
  for (let n = 1; n <= count; n += 1) {
    // ctlValue reports a missing address as null, not undefined. Testing
    // the wrong one made every band exist: a playback strip, which has no
    // EQ at all, came back with three bands at 0 Hz and a curve drawn for
    // them, which is indistinguishable from an EQ that is simply flat.
    const freq = ctlValue(at(n, "freq"));
    if (freq === null) continue;
    const typeIndex = ctlValue(at(n, "type"));
    const table = bandTypeTable(n);
    bands.push({
      label: `B${n}`,
      freq,
      gain: ctlValue(at(n, "gain")) ?? 0,
      q: ctlValue(at(n, "q")) ?? 1,
      type: typeIndex === null ? "peaking"
        : table.shapes[Math.round(typeIndex)] || "peaking",
      names: table.names,
      addresses: {
        freq: at(n, "freq"), gain: at(n, "gain"),
        q: at(n, "q"), type: at(n, "type"),
      },
    });
  }
  return bands;
}
/* A block whose controls are all absent is a heading over nothing, which on
 * a desk with 196 channels is most of them - an ADAT return has no 48 V and
 * no instrument switch. Empty blocks are dropped rather than disabled, so
 * what the editor shows is what the channel actually has. */
/* A block, tagged with the editor page it belongs on. The page is in the
 * markup rather than in a parallel list because the list would be the
 * second place that has to agree about what a block is, and the one that
 * goes stale is always the one nobody is looking at. */
/* A row of knobs for a block whose values are continuous.
 *
 * The dynamics and auto-level pages were number fields, which is a
 * reasonable way to type an exact threshold and a bad way to find one
 * by ear: you cannot sweep a spinner, and four of them stacked say
 * nothing about which way is more. The knob is the same component the
 * EQ, the FX rack and the control room use, so there is one dial in
 * this console rather than one per panel. */
function ctlKnobRow(specs) {
  const knobs = specs.filter((k) => ctlHas(k.addr))
    .map((k) => knobMarkup({ ...k, size: "sm" }, ctlValue(k.addr))).join("");
  return knobs ? `<div class="chan-knobs">${knobs}</div>` : "";
}
/* A processing block's enable belongs in its heading, not in a row of
 * its own. Every one of these blocks is a thing that is on or off, so
 * "EQ" followed by a full row reading "Enabled   OFF" spent two lines
 * and about 50px saying the title twice - and the panel sits beside the
 * strip, where vertical space is the whole budget. In the heading the
 * switch is also where the eye already is when it reads the title. */
function chanBlock(title, rows, extra = "", page = "settings", enable = null, preset = "") {
  const body = rows.filter(Boolean).join("");
  if (!body && !extra) return "";
  const sw = enable && ctlHas(enable)
    ? `<button class="ctl-toggle blk-sw" data-ctl="${esc(enable)}" data-ctl-kind="toggle"`
      + ` aria-pressed="${ctlOn(enable)}"`
      + ` title="${esc(`${title} on or off`)}"${state.canWrite ? "" : " disabled"}`
      + `>${ctlOn(enable) ? "ON" : "OFF"}</button>`
    : "";
  return `<section class="dev-block" data-page="${page}"><h4>${esc(title)}${preset}${sw}</h4>
    ${body ? `<div class="dev-grid">${body}</div>` : ""}${extra}</section>`;
}
/* Flowed down the shared column grid, a band's four fields land in four
 * different columns - "B1 freq" above "B1 gain" but "B1 Q" one column over -
 * so reading one band means tracking across the panel. A band is a row. */
function eqRows(bands, gainStep) {
  /* Knobs, not number fields. A row of three spinners is a form; three
   * dials with the number inside is a reading you can take at a glance,
   * which is what the hardware and every good mixer UI do. The knob is
   * the shared one - same component as the pan, the dynamics and the FX
   * rack - so there is one thing to fix when a knob is wrong.
   * Ranges and steps are the UFX+ manual's. */
  const body = bands.map((band, i) => {
    const a = band.addresses;
    let knobs = [
      ctlHas(a.freq) && knobMarkup(
        { addr: a.freq, min: 20, max: 20000, step: 1, cap: "freq", unit: "Hz", size: "sm",
          hue: "--neon" }, ctlValue(a.freq)),
      ctlHas(a.gain) && knobMarkup(
        { addr: a.gain, min: -20, max: 20, step: gainStep, zero: 0, cap: "gain", unit: "dB",
          size: "sm", hue: "--neon-2" }, ctlValue(a.gain)),
      ctlHas(a.q) && knobMarkup(
        { addr: a.q, min: 0.4, max: 9.9, step: 0.1, cap: "Q", size: "sm" }, ctlValue(a.q)),
    ].filter(Boolean);
    /* A band with no knob for a slot still needs that column filled. */
    while (knobs.length < 3) knobs.push("<span></span>");
    knobs = knobs.join("");
    /* Five cells a band, one per grid column: tag, freq, gain, Q, type.
     *
     * The knobs used to go in a flex wrapper, so a band contributed
     * three items to a five column grid - and grid items fill in order,
     * so band 2 started in column 4 of band 1's row and band 3 wrapped
     * onto a line of its own with its knobs under the gap. It read as a
     * layout that had given up, and it is why nothing lined up down the
     * panel. A missing cell is an empty span rather than nothing, for
     * the same reason: the count per band has to be constant. */
    const type = ctlHas(a.type)
      ? ctlSelect(a.type, "", band.names)
      : `<span class="eq-notype" title="${esc(
          `Band ${i + 1} is a peaking band - RME gives a type only to the `
          + `outermost bands, which can also be shelves`)}">peak</span>`;
    return bandTag(i, `B${i + 1}`)
      + knobs + type;
  }).join("");
  return `<div class="eq-rows">${body}</div>`;
}
/* Nine bands stand side by side, as in TotalMix's Room EQ window: a column for
 * each band, a row for each setting. */
function eqColumns(bands, gainStep) {
  const knob = (addr, spec) => (ctlHas(addr)
    ? knobMarkup({ addr, size: "sm", ...spec }, ctlValue(addr)) : "<span></span>");
  const row = (label, cell) => `<span class="eq-col-label">${label}</span>${bands.map(cell).join("")}`;
  return `<div class="eq-cols" style="--bands:${bands.length}">`
    + row("Band", (b, i) => bandTag(i, i + 1))
    + row("Gain dB", (b, i) => knob(b.addresses.gain, { min: -20, max: 20, step: gainStep, zero: 0, cap: `band ${i + 1} gain`, unit: "dB", hue: "--neon-2" }))
    + row("Freq Hz", (b, i) => knob(b.addresses.freq, { min: 20, max: 20000, step: 1, cap: `band ${i + 1} freq`, unit: "Hz", hue: "--neon" }))
    + row("Q", (b, i) => knob(b.addresses.q, { min: 0.4, max: 9.9, step: 0.1, cap: `band ${i + 1} Q` }))
    + row("Type", (b) => (ctlHas(b.addresses.type) ? ctlSelect(b.addresses.type, "", b.names) : "<span></span>"))
    + "</div>";
}
function chanEQBlock(ch, prefix) {
  const bands = tmixBands(prefix, 3);
  if (!bands.length) return "";
  return chanBlock("EQ", [],
    eqSplit("eq", prefix, bands, 0.5), "eq", `${prefix}/eq/enable`,
    presetButton("eq", `${prefix}/eq/loadpreset`));
}
function chanRoomEQBlocks(ch, prefix) {
  if (ch.type !== "output" || !ctlHas(`${prefix}/roomeq/enable`)) return [];
  const sides = ctlOn(`${prefix}/stereo`)
    ? [[prefix, " L"], [`/output/${ch.index + 1}`, " R"]] : [[prefix, ""]];
  return sides.map(([p, side], i) => {
    const bands = tmixBands(p, 9, "roomeq");
    if (!bands.length) return "";
    return chanBlock(`Room EQ${side}`, [], eqCanvas("roomeq", p, prefix) + eqColumns(bands, 0.1)
      + `<div class="eq-foot">`
      + ctlKnobRow([
        { addr: `${p}/delay`, min: 0, max: 42, step: 0.01, cap: "delay", unit: "ms" },
        { addr: `${p}/gain`, min: -24, max: 3, step: 0.1, zero: 0, cap: "volume cal.", unit: "dB" },
      ])
      + `<button class="chip" type="button" data-eqimport="${esc(p)}"${state.canWrite ? "" : " disabled"}`
      + ` title="Load filters exported by REW, Equalizer APO or AutoEq">Import filters</button>`
      + `<button class="chip" type="button" data-roomcorr="${esc(p)}" data-enable="${esc(prefix)}/roomeq/enable"`
      + ` title="Measure this speaker with REW and correct it">Measure with REW</button></div>`, "eq",
      i ? null : `${prefix}/roomeq/enable`, i ? "" : presetButton("roomeq", `${prefix}/roomeq/loadpreset`));
  });
}
/* The curve beside its bands, so both stay visible on a short row. */
function eqSplit(kind, prefix, bands, gainStep) {
  return `<div class="eq-split">${eqCanvas(kind, prefix)}${eqRows(bands, gainStep)}</div>`;
}
/* A pair has one switch, on its left half. */
function eqCanvas(kind, prefix, switchAt = prefix) {
  return `<div class="eq-graph"><canvas class="chan-curve" data-eq="${kind}"`
    + ` data-prefix="${esc(prefix)}" data-enable="${esc(`${switchAt}/${kind}/enable`)}"></canvas></div>`;
}
/* The editor's three pages, as TotalMix divides them: the gear, EQ and D
 * chips on the strip each open their own. One scroll holding every block
 * answers "show me everything about this channel", which is not a question
 * anybody asks while mixing - what they want is the EQ, now, beside the
 * strip they are listening to. */
function chanPages(ch) {
  const all = chanBlocks(ch);
  return {
    settings: all.filter((b) => /data-page="settings"/.test(b)),
    eq: all.filter((b) => /data-page="eq"/.test(b)),
    dyn: all.filter((b) => /data-page="dyn"/.test(b)),
  };
}
const CHAN_PAGE_TITLES = { settings: "settings", eq: "EQ", dyn: "dynamics" };
/* Phase, gain, delay and the Room EQ are separate for the two halves of a
 * stereo channel; the right one is addressed as the next channel. */
function perSide(ch, name, build) {
  const at = (i) => `/${ch.type}/${i}/${name}`;
  if (!ctlOn(`${chanPrefix(ch)}/stereo`)) return build(at(ch.index), "");
  return build(at(ch.index), " L") + build(at(ch.index + 1), " R");
}
function chanBlocks(ch) {
  const p = chanPrefix(ch);
  const out = ch.type === "output";
  return [
    chanBlock("Channel", [
      ctlText(`${p}/name`, "Name"),
      ctlToggle(`${p}/mute`, "Mute"),
      perSide(ch, "phase", (addr, side) => ctlToggle(addr, `Phase invert${side}`)),
      ctlToggle(`${p}/stereo`, "Stereo"),
      ctlToggle(`${p}/48v`, "48 V"),
      ctlToggle(`${p}/pad`, "Pad"),
      ctlToggle(`${p}/instrument`, "Instrument"),
      ctlToggle(`${p}/autoset`, "Auto set"),
      ctlToggle(`${p}/pfl`, "PFL"),
      out ? ctlToggle(`${p}/loopback`, "Loopback") : "",
      out ? ctlToggle(`${p}/talkbacksel`, "Talkback") : "",
      out ? "" : perSide(ch, "gain", (addr, side) =>
        ctlNumber(addr, `Gain${side}`, "dB", 0.5, inputGainRange(ch))),
      refLevelNames(ch) ? ctlSelect(`${p}/reflevel`, "Reference level", refLevelNames(ch))
        : ctlNumber(`${p}/reflevel`, "Reference level index", "", 1),
      out ? ctlKnobField(`${p}/volume`, "Volume", MIN_DB, MAX_DB, 0.5, "dB") : "",
      out ? ctlKnobField(`${p}/balpan`, "Balance", -1, 1, 0.01, "", 0)
          : ctlKnobField(`${p}/width`, "Width", -1, 1, 0.01, "", 0),
      ctlToggle(`${p}/msproc`, "M/S processing"),
      out ? ctlSelect(`${p}/crossfeed`, "Crossfeed", TMIX_CROSSFEED) : "",
      out ? ctlKnobField(`${p}/fxreturn`, "FX return", MIN_DB, MAX_DB, 0.5, "dB")
          : ctlKnobField(`${p}/fxsend`, "FX send", MIN_DB, MAX_DB, 0.5, "dB"),
      ctlToggle(`${p}/record`, "DURec record"),
      ctlNumber(`${p}/playchan`, "DURec play channel", "", 1),
    ]),
    chanEQBlock(ch, p),
    chanBlock("Low cut", [
      ctlNumber(`${p}/lowcut/freq`, "Frequency", "Hz", 1, { min: 20, max: 500 }),
      ctlSelect(`${p}/lowcut/slope`, "Slope", TMIX_SLOPES),
    ], "", "eq", `${p}/lowcut/enable`),
    chanBlock("Dynamics", [],
      ctlKnobRow([
        { addr: `${p}/dynamics/gain`, min: -30, max: 30, step: 0.1, zero: 0,
          cap: "gain", unit: "dB", hue: "--neon-2" },
        { addr: `${p}/dynamics/compthres`, min: -60, max: 0, step: 0.1,
          cap: "comp thr", unit: "dB" },
        { addr: `${p}/dynamics/compratio`, min: 1, max: 10, step: 0.1,
          cap: "comp", unit: ":1" },
        { addr: `${p}/dynamics/expthres`, min: -99, max: -20, step: 0.1,
          cap: "exp thr", unit: "dB" },
        { addr: `${p}/dynamics/expratio`, min: 1, max: 10, step: 0.1,
          cap: "exp", unit: ":1" },
        { addr: `${p}/dynamics/attack`, min: 0, max: 200, step: 1,
          cap: "attack", unit: "ms" },
        { addr: `${p}/dynamics/release`, min: 100, max: 999, step: 1,
          cap: "release", unit: "ms" },
      ]), "dyn", `${p}/dynamics/enable`, presetButton("dynamics", `${p}/dynamics/loadpreset`)),
    chanBlock("Auto level", [],
      ctlKnobRow([
        { addr: `${p}/autolevel/maxgain`, min: 0, max: 18, step: 0.1,
          cap: "max gain", unit: "dB", hue: "--neon-2" },
        { addr: `${p}/autolevel/headroom`, min: 3, max: 12, step: 0.1,
          cap: "headroom", unit: "dB" },
        { addr: `${p}/autolevel/risetime`, min: 0.1, max: 9.9, step: 0.1,
          cap: "rise", unit: "s" },
      ]), "dyn", `${p}/autolevel/enable`),
    ...chanRoomEQBlocks(ch, p),
  ].filter(Boolean);
}
/* The panel's own markup, placed in the row beside the strip it belongs
 * to rather than over the page.
 *
 * TotalMix opens the settings, EQ and dynamics pages inline: the strips
 * to the right slide along and everything else stays visible and keeps
 * metering. A modal is the opposite of that - it covers the desk to show
 * one channel, so the fader you are about to compare against is behind
 * it, and the panel has to be dismissed before anything else can be read.
 * For a mixer that is the wrong shape, however convenient the dialog
 * element is.
 *
 * It spans whole strip columns because the row is a column grid, which
 * also means the panel cannot drift out of step with the strip heights. */
function chanPanelMarkup(ch) {
  const pages = chanPages(ch);
  // Only what the channel has: a playback has neither EQ nor dynamics.
  const has = ["settings", "eq", "dyn"].filter((page) => pages[page]?.length);
  const open = has.includes(editorPage) ? editorPage : "settings";
  const blocks = pages[open] || [];
  const title = CHAN_PAGE_TITLES[open];
  const tabs = has.map((page) =>
    `<button data-chanpage="${page}"${page === open ? ' data-on="1"' : ""}
     >${esc(CHAN_PAGE_TITLES[page])}</button>`).join("");
  return `<aside class="chan-panel" data-page="${open}" data-key="${esc(ch.key)}">
    <header>
      <span class="chan-panel-title">${esc(ch.name)} &middot; ${esc(title)}</span>
      <button class="chan-panel-close" data-chansheet="1" title="All settings on one sheet" aria-label="All settings on one sheet">&#10530;</button>
      <button class="chan-panel-close" data-chanmove="-1" title="Move left" aria-label="Move this channel left">&#9666;</button>
      <button class="chan-panel-close" data-chanmove="1" title="Move right" aria-label="Move this channel right">&#9656;</button>
      <button class="chan-panel-close" data-chanclose="1" aria-label="Close">&times;</button>
    </header>
    ${has.length > 1 ? `<nav class="chan-panel-tabs">${tabs}</nav>` : ""}
    <div class="chan-panel-body">${blocks.length ? blocks.join("")
      : `<p class="muted">TotalMix publishes no ${esc(title)} for this channel.
         It appears as soon as the desk mentions it.</p>`}</div>
  </aside>`;
}
function renderChannelEditor() {
  const host = $(".chan-panel");
  if (!host || !editorChannel) return;
  /* The panel's own controls have to be wired here, because the panel
     is not a child of anything that is.
     It became a grid item in the mixer row rather than a dialog, and
     the wiring stayed on #channel-editor, the dialog it replaced - so
     every switch, select and knob in it was rendered, correctly
     addressed, and connected to nothing. A click set no value and
     raised no error; the control simply sprang back on the next frame,
     which is indistinguishable from a write TotalMix refused.
     buildStrips makes a fresh element each time, and wireControlHost
     marks what it has wired, so this wires each new panel once. */
  wireControlHost(host, renderChannelEditor);
  wireCurveDrag(host);
  // The curve is painted after the markup exists, because it sizes itself
  // from the parent that the markup just created.
  paintChannelCurves(host, true);
}
/* Draw the panel's EQ curves, skipping any whose bands have not moved. It
 * runs on every knob step and every controls frame, so an unchanged curve
 * has to cost a comparison and not a repaint. */
function paintChannelCurves(host, force) {
  for (const canvas of host?.querySelectorAll(".chan-curve") || []) {
    const group = canvas.dataset.eq;
    const prefix = canvas.dataset.prefix;
    const bands = tmixBands(prefix, group === "roomeq" ? 9 : 3, group);
    const enabled = ctlOn(canvas.dataset.enable);
    const lowCut = group === "eq" ? lowCutOf(prefix) : null;
    const ch = curveChannel(prefix), behind = group === "eq" && ch ? spectrumBehind(ch, performance.now()) : null;
    const sig = JSON.stringify([bands, enabled, lowCut]) + (behind ? state.audioAt : "");
    if (!force && canvas.dataset.sig === sig) continue;
    canvas.dataset.sig = sig;
    drawEQCurve(canvas, bands, {
      height: group === "roomeq" ? 170 : 130,
      range: 20,
      width: canvas.parentElement.clientWidth || 330,
      enabled,
      lowCut,
      behind,
    });
  }
}
/* A band's handle on the curve moves its frequency and gain together. The knobs beside it
 * say how far each one goes, and follow. */
function wireCurveDrag(host) {
  if (host.dataset.curveWired) return;
  host.dataset.curveWired = "1";
  host.addEventListener("pointermove", (event) => {
    const canvas = event.target.closest?.(".chan-curve");
    if (canvas) canvas.style.cursor = bandUnder(canvas, event) ? "grab" : "default";
  });
  host.addEventListener("pointerdown", (event) => {
    const canvas = event.target.closest(".chan-curve");
    const held = canvas && event.button === 0 && state.canWrite && bandUnder(canvas, event);
    if (!held) return;
    event.preventDefault();
    const { band, size } = held, step = newStep(`${curveChannel(canvas.dataset.prefix)?.name || "Channel"} EQ band`);
    const set = (address, value) => {
      const input = $(`.knob[data-knob="${address}"] input`, host);
      if (!input || input.disabled) return;
      const grain = Number(input.step) || 0.1;
      const next = clamp(Number((Math.round(value / grain) * grain).toFixed(4)), Number(input.min), Number(input.max));
      if (ctlValue(address) === next) return;
      const knob = input.closest(".knob");
      knobSet(knob, next, { step: grain, unit: knobUnitOf(knob) });
      sendControl(address, next, () => paintChannelCurves(host), step);
    };
    holdStrips(true);
    const move = (e) => {
      const rect = canvas.getBoundingClientRect();
      set(band.addresses.freq, xToHz(clamp(e.clientX - rect.left, 0, size.w), size.w));
      set(band.addresses.gain, yToDB(e.clientY - rect.top, size.h, size.range));
    };
    const up = () => {
      holdStrips(false);
      releaseStrips();
      for (const [kind, run] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) window.removeEventListener(kind, run);
    };
    for (const [kind, run] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) window.addEventListener(kind, run);
  });
}
/* "/output/6" is the channel "out/6". */
function curveChannel(prefix) {
  const [, type, index] = prefix.split("/");
  return (state.channels || []).find((c) => c.type === type && c.index === Number(index));
}
/* An open EQ page moves with the spectrum behind it. */
function followSpectrum() {
  if (document.hidden || state.view !== "mixer" || audioTrouble()) return;
  if (editorChannel !== null) paintChannelCurves($(".chan-panel"));
  if ($("#channel-editor").open) paintChannelCurves($("#channel-editor-body"));
}
function openChannelEditor(key, page) {
  // Clicking the chip that is already open closes the panel, as the same
  // chip does in TotalMix. Without it the only way out is the cross, and
  // the gesture that opened it does nothing the second time.
  if (editorChannel === key && (!page || page === editorPage)) {
    editorChannel = null;
  } else {
    editorChannel = key;
    if (page) editorPage = page;
  }
  buildStrips();
  // Opened near the right edge, most of the panel would be out of sight.
  const panel = editorChannel === null ? null : $(".chan-panel");
  if (panel) panel.scrollIntoView({ block: "nearest", inline: "nearest" });
}
/* Everything about one channel on one sheet: the pages of the panel side by
 * side, for work that needs more room than a strip is tall. */
function openChannelSheet(ch) {
  const pages = chanPages(ch);
  const sheet = $("#channel-editor"), body = $("#channel-editor-body");
  $("#channel-editor-title").textContent = ch.name;
  body.innerHTML = ["settings", "eq", "dyn"].filter((page) => pages[page].length)
    .map((page) => `<section class="chan-column" data-page="${page}">${pages[page].join("")}</section>`).join("")
    || '<p class="empty">TotalMix has not reported any settings for this channel.</p>';
  if (!sheet.open) sheet.showModal();
  updateChannelSheet(true);
}
function updateChannelSheet(force = false) {
  if (!$("#channel-editor").open) return;
  const body = $("#channel-editor-body");
  updateControlNodes(body);
  paintChannelCurves(body, force);
}
function wireChannelSheet() {
  setInterval(followSpectrum, 80);
  const body = $("#channel-editor-body");
  wireControlHost(body, () => updateChannelSheet());
  wireCurveDrag(body);
  // The sheet is a form, and a switch pressed in it must not submit it.
  body.addEventListener("click", (event) => {
    if (event.target.closest("button")) event.preventDefault();
    if (event.target.closest("[data-roomcorr]")) $("#channel-editor").close(); // that button opens another page
  });
}
