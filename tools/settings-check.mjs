/* Does the meter settings sheet actually do anything?
 *
 * console-smoke loads app.js and paints every view, but its element stub has
 * `addEventListener() {}` - a no-op - and it never calls `wire()`. So every
 * control in the settings sheet was unverified: the ids matched, the handlers
 * were written, the functions existed, and nothing proved a click reached
 * them. A sheet whose controls are inert looks exactly like a sheet that is
 * wired correctly until someone opens it.
 *
 * This harness records listeners, fires them, and asserts the model moved.
 *
 *   node tools/settings-check.mjs
 */

import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

/* The browser stub lives in tools/lib/sandbox.mjs, shared with
 * rig-check. It was 200 lines in this file, and a second harness
 * needing the same stub is how two of them come to disagree about what
 * a browser does. */
const failures = sandboxFailures;
const fail = (msg) => failures.push(msg);
const EXPORTS = ["state", "meterOpts", "wire", "ballisticPresetName", "BALLISTIC_PRESETS",
  "BALLISTIC_DEFAULTS", "loadMeterOpts", "saveMeterOpts", "METER_OPTS_KEY",
  "checkBuild", "assetVersion", "BUILD_KEY",
  "displayValue", "surroundState", "surroundSpeakers", "surroundKeyFor", "surroundIsPatched",
  "surroundLevels", "setSurroundPatch", "clearSurroundPatch",
  "setMeterStyle", "activeFloor", "meterFloor",
  "paintStepRow", "meterPercent", "dashLayout", "dashLink", "loadDash", "saveDash", "DASH_DEFAULT", "DASH_ELEMENTS", "DASH_TEMPLATES", "findMatches", "shortcutFor", "SHORTCUTS", "settingName", "settingValue", "addDashFromTemplate",
  "dashBoards", "dashBoard", "quickChannels", "movedBeside", "moveFader", "formatDB", "soloAddress", "atStrip", "inMix", "submixSendFor", "levelKeyOf", "overviewMonitor", "shownFigures", "newBoard", "dashItem", "normaliseItem", "dashChannels",
  "loopbackRows", "openLoopbacks", "delayFor", "suggestedLoopbacks", "loopbackRemark", "measuredElsewhere",
  "dashPack", "dashOverlaps", "DASH_COLS", "DASH_FACES",
  "reportError", "captureFocus", "restoreFocus", "dashOptField", "resetChanOrder",
  "DASH_TEMPLATES", "dashRoomMarkup", "dashScenesMarkup", "dashSurroundCfg", "surroundCardCfg", "scopeId", "restoreSurroundPage", "noteMeterArrivals", "meterLevel", "meterValues",
  "ballistic", "averageBallistic", "vuBallistic", "madiChannelsFromMeters", "isADI8QSKey", "renderOverviewMeters", "signalSource", "signalMatches", "frame",
  "leanOf", "shareVuMarks", "stripLeaders", "setChannels", "shownNow", "deviceHold", "handleFrame", "drawDorroughLeds", "barBelowPeak", "dorroughFine", "dorroughZone", "printedLevel", "resolveLevel", "dorroughValues", "dorroughGlow", "latestWrite", "delayFor",
  "audioCells", "audioTrouble", "drawSpectrum", "dorroughFigure", "forgetPeaks", "dorroughSides", "frameShown", "phaseCells", "loudCell", "loudFigures", "loudnessMarkup", "loudDifference", "loudnessWanted", "linkedPair", "setLink", "unlink", "linkByName", "measuredTogether", "phaseWanted", "pairCorrelation", "monoPair", "phaseColour", "presetButton", "slotName", "sidesWanted", "paintPhase", "correlationOf", "balanceLevel"];
const { app, sandbox, $, html, store, session, ctlNodes,
        PENDING_TOOLBARS, HARNESS_BUILD, reloads } = makeSandbox(EXPORTS);
for (const [id, field, marked] of PENDING_TOOLBARS) {
  if (app.state[field] !== marked) {
    fail(`#${id} marks "${marked}" active but state.${field} defaults to ` +
         `"${app.state[field]}" - the toolbar and the first paint disagree`);
  }
}
for (const name of EXPORTS) {
  if (app[name] === undefined) fail(`app.js does not export ${name} (renamed or removed?)`);
}
if (failures.length) { failures.forEach((f) => console.error("  FAIL " + f)); process.exit(1); }

// A realistic channel set, so buildStrips() has something to build.
app.state.channels = [
  { key: "out/0", bus: "out", index: 0, name: "Front L", mute: false, fader: -6 },
  { key: "out/1", bus: "out", index: 1, name: "Front R", mute: false, fader: -6 },
  { key: "pb/62", bus: "pb", index: 62, name: "Spotify", mute: false, fader: 0 },
];
app.state.channelsByKey = new Map(app.state.channels.map((c) => [c.key, c]));
app.state.sends = [{ bus: "pb", source: 62, destination: 0, fader: -3 }];

try {
  app.wire();
} catch (error) {
  console.error("  FAIL wire() threw:", error.stack.split("\n").slice(0, 3).join("\n"));
  process.exit(1);
}

const fire = (id, type) => {
  const node = $(id);
  if (!node) { fail(`#${id} is not in index.html`); return false; }
  if (!node._listeners.get(type)?.length) { fail(`#${id} has no "${type}" listener - the control is inert`); return false; }
  node.dispatchEvent({ type, target: node });
  return true;
};

/* 1. The gear opens the sheet. */
for (const opener of ["meter-settings-open", "surround-settings-open"]) {
  const before = $("meter-settings")._modalOpens;
  if (fire(opener, "click") && $("meter-settings")._modalOpens === before) {
    fail(`#${opener} click did not open the sheet`);
  }
}

/* 1b. Clicking the gear twice must still open it: a dialog left `open` makes
 *     showModal() throw InvalidStateError and the button dead forever. */
{
  const sheetEl = $("meter-settings");
  sheetEl.open = true;           // as if a previous open was never closed
  const before = sheetEl._modalOpens;
  fire("meter-settings-open", "click");
  if (sheetEl._modalOpens === before) fail("a second click could not reopen the sheet");
  if (!sheetEl.open) fail("the sheet is not open after clicking the gear");
  sheetEl.close();
}

/* 2. Every control is bound and moves the model. */
const CASES = [
  ["opt-orientation", "change", "vertical", () => app.meterOpts.orientation === "vertical"],
  ["opt-columns", "change", "4", () => app.meterOpts.columns === 4],
  ["opt-reference", "change", "-20", () => app.meterOpts.reference === -20],
  ["opt-hold-ms", "change", "3000", () => app.meterOpts.holdMs === 3000],
  ["opt-floor", "change", "90", () => Math.abs(app.state.meterFloor) === 90],
  ["opt-active-hold", "change", "20", () => app.meterOpts.activeHold === 20],
  ["opt-paint-fps", "change", "30", () => app.meterOpts.paintFps === 30],
  ["opt-delay-digital", "change", "30", () => app.meterOpts.delayDigital === 30],
  ["opt-extra", "change", "off", () => app.meterOpts.extraFigures === "off"],
  ["opt-extra", "change", "auto", () => app.meterOpts.extraFigures === "auto"],
  ["opt-dorrough-mode", "change", "loudness", () => !$("opt-dorrough-gap").disabled && !$("dorrough-gap-example").hidden],
  ["opt-dorrough-gap", "change", "7", () => app.meterOpts.dorroughGap === 7],
  ["opt-dorrough-mode", "change", "level", () => app.meterOpts.dorroughMode === "level" && $("opt-dorrough-gap").disabled && $("dorrough-gap-example").hidden],
  ["opt-dorrough-mode", "change", "fine", () => !$("opt-dorrough-gap").disabled && $("opt-dorrough-gap").value === "7"],
  ["opt-dorrough-mode", "change", "level", () => app.meterOpts.dorroughMode === "level"],
  ["opt-hold-source", "change", "local", () => app.meterOpts.holdSource === "local"],
  ["opt-delay-analogue", "change", "150", () => app.meterOpts.delayAnalogue === 150],
  ["opt-delay-dorrough", "change", "0", () => app.meterOpts.delayDorrough === 0],
  ["opt-hold-colour", "change", "clip", () => app.meterOpts.holdColour === "clip"],
  ["opt-lfe-trim", "change", "6", () => app.meterOpts.lfeTrim === 6],
  ["opt-peak-attack", "change", "5", () => app.meterOpts.peakAttackMs === 5],
  ["opt-peak-release", "change", "90", () => app.meterOpts.peakReleaseDbS === 90],
  ["opt-avg-tau", "change", "60", () => app.meterOpts.avgTauMs === 60],
  ["opt-vu-tau", "change", "150", () => app.meterOpts.vuTauMs === 150],
  ["opt-peak-fall", "change", "40", () => app.meterOpts.peakFallDbS === 40],
];
for (const [id, type, value, ok] of CASES) {
  const node = $(id);
  if (!node) { fail(`#${id} is not in index.html`); continue; }
  node.value = value;
  if (!fire(id, type)) continue;
  if (!ok()) fail(`#${id} set to ${value} but the model did not follow`);
}

const CHECKS = [
  ["opt-auto-scale", true, () => app.meterOpts.autoScale === true],
  ["opt-balance-marks", false, () => app.meterOpts.balanceMarks === false],
  ["opt-phase-dots", true, () => app.meterOpts.phaseDots === true],
  ["opt-scope-dot", false, () => app.meterOpts.scopeDot === false],
  ["opt-scope-overall", true, () => app.meterOpts.scopeOverall === true],
  ["opt-scope-fit", false, () => app.meterOpts.scopeFit === false],
  ["opt-scope-trail", false, () => app.meterOpts.scopeTrail === false],
  ["opt-readout", false, () => app.meterOpts.readout === false],
  ["opt-stereo", false, () => app.meterOpts.stereo === false],
  ["opt-peak-hold", false, () => app.state.peakHold === false],
  ["opt-floor-per-face", true, () => app.meterOpts.floorPerFace === true],
];
for (const [id, value, ok] of CHECKS) {
  const node = $(id);
  if (!node) { fail(`#${id} is not in index.html`); continue; }
  node.checked = value;
  if (!fire(id, "change")) continue;
  if (!ok()) fail(`#${id} toggled to ${value} but the model did not follow`);
}

/* 3. The Response preset: the whole point of a preset is that choosing it
 *    sticks. Selecting "fast" must apply all five numbers AND leave the
 *    select reading "fast" afterwards, because syncOptForm() rewrites it. */
for (const name of ["fast", "slow", "din", "ebu", "standard"]) {
  const node = $("opt-ballistics-preset");
  node.value = name;
  if (!fire("opt-ballistics-preset", "change")) break;
  const preset = app.BALLISTIC_PRESETS[name];
  const wrong = Object.keys(preset).filter((k) => app.meterOpts[k] !== preset[k]);
  if (wrong.length) fail(`preset "${name}" did not apply ${wrong.join(", ")}`);
  if (app.ballisticPresetName() !== name) {
    fail(`preset "${name}" applied but ballisticPresetName() reports "${app.ballisticPresetName()}"`);
  }
  if (node.value !== name) {
    fail(`preset "${name}" chosen but the select snapped back to "${node.value}"`);
  }
}

/* 4. It persists. A setting that resets on reload is not a setting. */
const raw = store.get(app.METER_OPTS_KEY);
if (!raw) {
  fail(`nothing was written to localStorage["${app.METER_OPTS_KEY}"]`);
} else {
  const saved = JSON.parse(raw);
  for (const k of ["peakAttackMs", "vuTauMs", "orientation", "columns", "reference"]) {
    if (saved[k] === undefined) fail(`localStorage copy is missing ${k}`);
  }
}

/* 5. Reset restores the defaults. */
if (fire("opt-reset", "click")) {
  const wrong = Object.keys(app.BALLISTIC_DEFAULTS)
    .filter((k) => app.meterOpts[k] !== app.BALLISTIC_DEFAULTS[k]);
  if (wrong.length) fail(`reset left ${wrong.join(", ")} at a non-default value`);
}

/* 6. A page whose build the server has moved past reloads itself - once.
 *    Without this, rebuilding the binary leaves every open page running the
 *    old JavaScript and looking perfectly healthy. */
{
  reloads.n = 0;
  session.clear();
  if (app.assetVersion !== HARNESS_BUILD) {
    fail(`app.js read its build as "${app.assetVersion}", expected "${HARNESS_BUILD}" - ` +
         `the version-sniffing code changed shape`);
  }
  app.checkBuild(app.assetVersion);
  if (reloads.n !== 0) fail("checkBuild reloaded on a matching build");

  app.checkBuild("deadbeefcafe");
  if (reloads.n !== 1) fail(`checkBuild did not reload on a new build (reloads=${reloads.n})`);

  // Second sighting of the same server build: the reload clearly did not take,
  // so it must warn rather than spin.
  app.checkBuild("deadbeefcafe");
  if (reloads.n !== 1) fail(`checkBuild reloaded again for the same build - reload loop (reloads=${reloads.n})`);

  // A different new build is a fresh event and may reload again.
  app.checkBuild("0123456789ab");
  if (reloads.n !== 2) fail("checkBuild ignored a second, different build");

  if (!session.get(app.BUILD_KEY)) fail("checkBuild did not record the build it reloaded for");
}

/* ------------------------------------------------- EQ: pending beats shadow */
/* The ADI-2 does not echo a parameter it was told to change, so the shadow
 * holds the old value until our own write lands. paintEQ rebuilds the curve
 * from displayValue on every frame of a drag, so without this the handle
 * snapped back to the device's last word between frames and fought you. */
{
  const meta = { address: 4, index: 11, scale: 1 };
  app.state.adiStatus = { 4: { 11: 1000 } };
  app.state.pending.clear();

  if (app.displayValue(meta) !== 1000) {
    fail(`with nothing pending, displayValue should read the shadow (got ${app.displayValue(meta)})`);
  }
  app.state.pending.set("4.11", 2500);
  if (app.displayValue(meta) !== 2500) {
    fail(`a pending write must win over the shadow (got ${app.displayValue(meta)})`);
  }
  app.state.pending.delete("4.11");
  if (app.displayValue(meta) !== 1000) {
    fail("once the write clears, displayValue must go back to the shadow");
  }
  // A write with no single numeric value must not mask the shadow.
  app.state.pending.set("4.11", undefined);
  if (app.displayValue(meta) !== 1000) {
    fail("a valueless pending write should not hide the shadow");
  }
  app.state.pending.clear();
}

/* --------------------------------------------- the surround speaker patch */
/* The surround view used to read channel base+n in the layout's own order,
 * with no way to say otherwise. A wrong guess there is not visibly wrong -
 * the scope draws a plausible shape from whatever channels it is handed - so
 * this asserts the mapping is actually consulted rather than just stored. */
// Browsers that saved the balance as off before it was turned on for everybody get it once.
{
  const kept = store.get(app.METER_OPTS_KEY);
  store.set(app.METER_OPTS_KEY, JSON.stringify({ balanceMarks: false }));
  app.loadMeterOpts();
  if (!app.meterOpts.balanceMarks) fail("an old saved setting keeps the stereo balance off");
  store.set(app.METER_OPTS_KEY, JSON.stringify({ balanceMarks: false, balanceSeen: true }));
  app.loadMeterOpts();
  if (app.meterOpts.balanceMarks) fail("the stereo balance cannot be turned off for good");
  app.meterOpts.balanceMarks = true;
  if (kept === undefined || kept === null) store.delete(app.METER_OPTS_KEY); else store.set(app.METER_OPTS_KEY, kept);
}
{
  const key = (speakerID) => {
    const speakers = app.surroundSpeakers();
    const i = speakers.findIndex((sp) => sp.id === speakerID);
    if (i < 0) { fail(`no ${speakerID} in the ${app.surroundState.layout} layout`); return null; }
    return app.surroundKeyFor(speakers[i], i);
  };

  app.surroundState.layout = "5.1";
  app.surroundState.bus = "out";
  app.surroundState.base = 0;
  app.meterOpts.surroundPatch = {};

  // Default: positional, exactly as before.
  if (key("L") !== "out/0") fail(`default L should be out/0, got ${key("L")}`);
  if (key("SL") !== "out/4") fail(`default SL should be out/4, got ${key("SL")}`);
  if (app.surroundIsPatched()) fail("an empty patch should not count as patched");

  // A patched speaker reads where it was told, and only that speaker moves.
  app.setSurroundPatch("SL", "out/8");
  if (key("SL") !== "out/8") fail(`patched SL should read out/8, got ${key("SL")}`);
  if (key("L") !== "out/0") fail(`patching SL moved L to ${key("L")}`);
  if (!app.surroundIsPatched()) fail("a set patch should count as patched");

  // It must reach the levels, not just the resolver.
  app.state.meters = { "out/0": -12, "out/4": -40, "out/8": -3 };
  const sl = app.surroundLevels(0).find((sp) => sp.id === "SL");
  if (!sl || sl.key !== "out/8" || sl.db !== -3) {
    fail(`surroundLevels ignored the patch: key=${sl && sl.key}, db=${sl && sl.db}`);
  }

  // Each layout keeps its own, so switching does not discard the other.
  app.surroundState.layout = "7.1";
  if (key("SL") !== "out/4") fail(`7.1 should not inherit the 5.1 patch, got ${key("SL")}`);
  app.surroundState.layout = "5.1";
  if (key("SL") !== "out/8") fail("switching away and back lost the 5.1 patch");

  // Clearing one speaker returns it to positional without clearing the rest.
  app.setSurroundPatch("L", "out/9");
  app.setSurroundPatch("SL", "");
  if (key("SL") !== "out/4") fail(`clearing SL should restore out/4, got ${key("SL")}`);
  if (key("L") !== "out/9") fail("clearing SL also cleared L");

  // And the whole-layout reset drops back to positional everywhere.
  app.clearSurroundPatch();
  if (key("L") !== "out/0" || app.surroundIsPatched()) fail("reset did not restore the default");

  // It has to persist, or it is lost on the next load like any other setting.
  app.setSurroundPatch("C", "pb/62");
  const saved = JSON.parse(store.get(app.METER_OPTS_KEY) || "{}");
  if (saved.surroundPatch?.["5.1"]?.C !== "pb/62") {
    fail("the patch did not reach localStorage");
  }
  app.clearSurroundPatch();
}

/* Per-face floors have to actually separate. The checkbox moving a flag
 * proves nothing: what matters is that setting the floor on one face leaves
 * the other's alone, and that switching back shows the first one again. */
{
  const floorNode = $("opt-floor");
  const perFace = $("opt-floor-per-face");
  perFace.checked = true; fire("opt-floor-per-face", "change");

  app.setMeterStyle("digital");
  floorNode.value = "90"; fire("opt-floor", "change");
  app.setMeterStyle("analogue");
  floorNode.value = "40"; fire("opt-floor", "change");

  if (app.meterOpts.floorBy.digital !== 90) {
    fail(`per-face floor: digital kept ${app.meterOpts.floorBy.digital}, want 90`);
  }
  if (app.meterOpts.floorBy.analogue !== 40) {
    fail(`per-face floor: analogue kept ${app.meterOpts.floorBy.analogue}, want 40`);
  }
  app.setMeterStyle("digital");
  if (Number(floorNode.value) !== 90) {
    fail(`per-face floor: switching back showed ${floorNode.value}, want 90`);
  }

  // Shared again: one number for every face, and it is the one on screen.
  perFace.checked = false; fire("opt-floor-per-face", "change");
  app.setMeterStyle("analogue");
  const shared = Number(floorNode.value);
  app.setMeterStyle("dorrough");
  if (Number(floorNode.value) !== shared) {
    fail(`shared floor: the faces disagree (${shared} vs ${floorNode.value})`);
  }
}

/* ---- the dash layout -----------------------------------------------------
 *
 * Four behaviours that all looked fine on screen and were not:
 *  - unticking every panel must mean empty, not a silent fall back to the
 *    defaults while the picker shows nothing ticked;
 *  - a layout edited on a ?panels= link must survive a reload, which means
 *    the parameter has to go when the user chooses;
 *  - a copied link must carry the panels and not this page's own query;
 *  - a reporter called from the frame loop must not be able to flood.
 */
{
  const { dashLayout, dashLink, loadDash, saveDash, dashBoards, dashBoard,
    newBoard, normaliseItem, dashChannels, dashPack, dashOverlaps,
    DASH_DEFAULT, DASH_ELEMENTS, state } = app;

  state.view = "dash";
  state.dashBoards = null;
  state.dashId = null;
  if (dashLayout().map((i) => i.t).join() !== DASH_DEFAULT.map((i) => i.t).join()) {
    fail(`dash: never chosen should give the defaults, got ${JSON.stringify(dashLayout())}`);
  }

  /* A card must follow the page's meter settings unless it was told not to.
   *
   * Face and columns are the only two a card can override, and both have to
   * default to "follow", or placing an element silently pins it to whatever
   * happened to be first in the list - and then changing the face in the
   * settings sheet moves the overview and leaves the dash behind, which is
   * exactly the "settings are not consistent" complaint. Everything else -
   * floor, peak hold, ballistics, LFE trim - has no per-card control at all
   * and reaches the dash through paintMeterCells, so the guard here is that
   * nobody adds one. */
  if (app.DASH_FACES[0][0] !== "") {
    fail("dash: the first meter-face option must be the empty follow-the-page value");
  }
  for (const [name, el] of Object.entries(DASH_ELEMENTS)) {
    const o = normaliseItem({ t: name })?.o || {};
    if (o.face) fail(`dash: ${name} defaults to face "${o.face}" instead of following the page`);
    if (o.cols) fail(`dash: ${name} defaults to ${o.cols} columns instead of fitting the width`);
  }
  for (const kind of ["floor", "peakHold", "lfeTrim", "ballistics", "vuRef"]) {
    if (app.dashOptField(kind, { o: {} }) !== "") {
      fail(`dash: ${kind} has a per-card control; it belongs in the settings sheet only`);
    }
  }

  // An element the build no longer has must be dropped, not rendered as a
  // hole: paintDash indexes the layout, so a null would take the frame down.
  if (normaliseItem({ t: "nonsense" }) !== null) fail("dash: an unknown element must be dropped");
  if (normaliseItem("scope")?.t !== "scope") fail("dash: the old string form must still load");

  // Width and position are clamped at both ends. Dragging clamps too, but a
  // hand-edited link does not go through it.
  if (normaliseItem({ t: "scope", x: 0, y: 0, w: 99 }).w !== 12) fail("dash: width must clamp to 12");
  if (normaliseItem({ t: "scope", x: 0, y: 0, w: 0 }).w !== 1) fail("dash: width must clamp to 1");
  if (normaliseItem({ t: "scope", x: 99, y: 0 }).x !== 11) fail("dash: x must clamp to the last column");
  if (normaliseItem({ t: "scope", x: 0, y: 0, w: "x" }).w !== DASH_ELEMENTS.scope.w) {
    fail("dash: an unparseable width must fall back to the element's own");
  }

  // A board saved before the grid had positions: w was on a six column
  // scale, so it doubles, and the item is left for the packer to place.
  const old = normaliseItem({ t: "scope", w: 3 });
  if (old.w !== 6) fail(`dash: a legacy width of 3 should become 6, got ${old.w}`);
  if (old.y < 999) fail("dash: a legacy item must be left unplaced for the packer");

  // The packer is what closed the gaps: cards flow across and wrap rather
  // than stacking in one column, and nothing may overlap afterwards.
  const packed = dashPack([
    { t: "scope", x: 0, y: 9999, w: 4, h: 9 },
    { t: "main", x: 0, y: 9999, w: 4, h: 6 },
    { t: "adi", x: 0, y: 9999, w: 4, h: 5 },
    { t: "note", x: 0, y: 9999, w: 4, h: 3 },
  ]);
  if (packed.filter((i) => i.y === 0).length !== 3) {
    fail(`dash: three 4-wide cards must share the top row, got ${JSON.stringify(packed)}`);
  }
  for (const a of packed) {
    for (const b of packed) {
      if (a !== b && dashOverlaps(a, b)) fail(`dash: ${a.t} and ${b.t} overlap after packing`);
    }
  }
  // normaliseItem runs twice on the real path - loadDash, then dashLayout -
  // and the second pass must leave "not placed yet" alone. With the ceiling
  // one below the sentinel it became row 999 instead, which reads as a real
  // position, so the packer kept every card in column 0 however wide the
  // page was. Testing a renormalised *packed* layout does not catch this:
  // its rows are small, so the ceiling never bites. The input has to be an
  // item that is still unplaced.
  const twice = [{ t: "main", w: 2 }, { t: "adi", w: 2 }].map(normaliseItem).map(normaliseItem);
  dashPack(twice);
  if (twice.some((it) => it.y !== 0)) {
    fail(`dash: a second normalise must leave an unplaced item unplaced, got ${JSON.stringify(twice.map((i) => [i.x, i.y]))}`);
  }

  // And a layout that is already placed must survive a round trip unmoved.
  const again = packed.map(normaliseItem);
  if (again.some((it, i) => it.x !== packed[i].x || it.y !== packed[i].y)) {
    fail(`dash: a second pass moved a placed layout: ${JSON.stringify(again.map((i) => [i.x, i.y]))}`);
  }

  // Several named boards, which is the whole point: one page per job.
  state.dashBoards = [newBoard("Overview", ["main"]), newBoard("Surround", ["scope"])];
  state.dashId = state.dashBoards[1].id;
  if (dashBoard().name !== "Surround") fail(`dash: the active board is ${dashBoard().name}`);
  if (dashLayout().map((i) => i.t).join() !== "scope") {
    fail(`dash: the active board's items are ${JSON.stringify(dashLayout())}`);
  }
  state.dashId = "gone";
  if (dashBoard().name !== "Overview") {
    fail("dash: an id that names no board must fall back to the first, not crash");
  }
  state.dashId = state.dashBoards[1].id;

  // A meter card names its channels by key, in the order chosen - the order
  // is the point, so it must not come back sorted by the device's own.
  state.channels = [{ key: "out/2", name: "C" }, { key: "out/0", name: "L" },
    { key: "out/1", name: "R" }];
  const picked = dashChannels("out/0,out/1,out/2");
  if (picked.map((c) => c.name).join() !== "L,R,C") {
    fail(`dash: a channel list must keep its order, got ${picked.map((c) => c.name)}`);
  }
  if (dashChannels("out/0,missing").length !== 1) {
    fail("dash: a channel that is gone must be skipped, not left as a hole");
  }

  // The stray query has to be there, or building the link from location.href
  // gives the same answer and the assertion cannot fail.
  sandbox.location.search = "?embed=1&shot=console-dash.png";
  const link = dashLink();
  const embedLink = dashLink(true);
  sandbox.location.search = "";
  if (!link.includes("dash=") || !link.endsWith("#dash")) fail(`dash: link is ${link}`);
  if (link.includes("embed=1") || link.includes("shot=")) {
    fail(`dash: a copied link carries this page's own query: ${link}`);
  }
  if (!embedLink.includes("embed=1")) fail("dash: the embed link must set embed=1");
  // The link carries the board itself, because an id means nothing in
  // somebody else's browser.
  const carried = JSON.parse(decodeURIComponent(new URL(link).searchParams.get("dash")));
  if (carried.name !== "Surround" || carried.items[0].t !== "scope") {
    fail(`dash: the link does not carry the board: ${JSON.stringify(carried)}`);
  }

  // A shared board joins the ones this browser has and never replaces them.
  sandbox.localStorage.setItem("rmediy.dashboards", JSON.stringify({ active: "a", list: [{ id: "a", name: "Mine", items: ["scope"] }] }));
  sandbox.location.search = `?dash=${encodeURIComponent(encodeURIComponent(JSON.stringify({ name: "Theirs", items: [{ t: "main", x: 0, y: 0, w: 4, h: 4 }] })))}`;
  for (let i = 0; i < 2; i += 1) {   // the second time it is known already
    const query = sandbox.location.search;
    loadDash();
    if (dashBoard().name !== "Theirs") fail(`dash: a link opens on ${dashBoard().name}`);
    saveDash();
    sandbox.location.search = query;
  }
  const kept = JSON.parse(sandbox.localStorage.getItem("rmediy.dashboards")).list.map((b) => b.name).join();
  if (kept !== "Mine,Theirs") fail(`dash: after opening a shared board twice the browser has ${kept}`);
  sandbox.localStorage.removeItem("rmediy.dashboards");

  // The URL wins at boot, and then stops winning once a choice is saved.
  sandbox.location.search = "?panels=faces,scope";
  loadDash();
  if (dashLayout().map((i) => i.t).join() !== "faces,scope") {
    fail(`dash: ?panels= should win at boot, got ${JSON.stringify(dashLayout())}`);
  }
  sandbox.location.search = `?dash=${encodeURIComponent(JSON.stringify(
    { name: "Shared", items: [{ t: "meters", w: 4, o: { chans: "out/0,out/1" } }] }))}`;
  loadDash();
  if (dashBoard().name !== "Shared" || dashLayout()[0].o.chans !== "out/0,out/1") {
    fail(`dash: ?dash= should restore a whole board, got ${JSON.stringify(dashBoard())}`);
  }
  dashBoard().items = [normaliseItem("main")];
  saveDash();
  if (sandbox.location.search.includes("panels=") || sandbox.location.search.includes("dash=")) {
    fail("dash: saving a layout must drop the link's query or the edit is lost on reload");
  }
  loadDash();
  if (dashLayout().map((i) => i.t).join() !== "main") {
    fail(`dash: the saved layout should survive a reload, got ${JSON.stringify(dashLayout())}`);
  }
  // The single-board form this replaced has to keep loading.
  for (const [address, v, setting, value] of [
    ["/output/90/roomeq/band4gain", -3.5, "Room EQ band 4 gain", "-3.5 dB"], ["/output/90/volume", -12, "level", "-12.0 dB"],
    ["/output/90/mute", 1, "mute", "on"], ["/controlroom/mainoutb", -1, "main out B", "none"], ["/mix/pb/90/91/balpan", -0.4, "pan", "L40"]]) {
    const got = [app.settingName(address).setting, app.settingValue(address, v)].join();
    if (got !== [setting, value].join()) fail(`scene: ${address} reads ${got}`);
  }
  if (app.settingName("/mix/pb/90/91/fader").channel !== "Playback 91 to Output 92") fail("scene: a send must name both ends");
  const places = [["Page", "Mixer"], ["Output", "Subwoofer Main"], ["Output", "Main"], ["Input", "MA 1/2"]].map(([kind, name]) => ({ kind, name }));
  const found = (text) => app.findMatches(places, text).map((i) => i.name).join();
  if (found("ma") !== "Main,MA 1/2,Subwoofer Main") fail(`search: "ma" gave ${found("ma")}`);
  if (found("main out") !== "Main,Subwoofer Main") fail(`search: "main out" gave ${found("main out")}`);
  if (found("subwofer") !== "Subwoofer Main") fail(`search: a typing mistake gave ${found("subwofer")}`);
  const desk = [{ kind: "Input", name: "Mic 9", now: "48V on", view: "mixer" }, { kind: "Output", name: "Phones 1", now: "muted" },
    { kind: "Output", name: "Phones 1 EQ", part: "eq" }, { kind: "ADI-2 Line Out", name: "Volume" }, { kind: "Setup Volume limit", name: "Limit volumes" }];
  const says = (text, more) => app.findMatches(desk, text, more).map((i) => i.name).join();
  for (const [text, want] of [["phantom", "Mic 9"], ["what is muted", "Phones 1"], ["headphones", "Phones 1"], ["headphones eq", "Phones 1 EQ"],
    ["volume limit", "Limit volumes"], ["zzzz", ""]]) {
    if (says(text) !== want) fail(`search: "${text}" gave "${says(text)}", not "${want}"`);
  }
  if (says("", { recent: ["Input|Mic 9"] }) !== "Mic 9") fail("search: what was opened last should come back first");
  if (found("") !== "Mixer") fail(`search: nothing typed should list the pages, got ${found("")}`);
  const press = (key, tagName, more) => app.shortcutFor({ key, target: { tagName, type: "text" }, ...more });
  for (const [got, want, what] of [
    [press("m", "BUTTON"), "m", "M on a strip"], [press("M", "BUTTON", { shiftKey: true }), "m", "a capital M"],
    [press("m", "INPUT"), null, "M typed into a field"], [press("m", "SELECT"), null, "M in a list"],
    [press("m", "INPUT", { target: { tagName: "INPUT", type: "range" } }), "m", "M on a fader"],
    [press("m", "BUTTON", { repeat: true }), null, "M held down"], [press("m", "BUTTON", { ctrlKey: true }), null, "Ctrl+M"],
    [press("3", "BODY"), "page", "3"], [press("x", "BODY"), "x", "X"], [press("q", "BODY"), null, "Q"]]) {
    if (got !== want) fail(`shortcuts: ${what} gave ${got}, not ${want}`);
  }
  const letters = app.SHORTCUTS.map((s) => s.key).filter(Boolean);
  if (new Set(letters).size !== letters.length) fail("shortcuts: one key does two things");
  // Every layout on offer fits the grid as written, so the picture of it is true.
  for (const t of app.DASH_TEMPLATES) {
    const board = app.addDashFromTemplate(t);
    const want = JSON.stringify(t.items.map((i) => [i.t, i.x, i.y, i.w, i.h]));
    const got = JSON.stringify(dashLayout().map((i) => [i.t, i.x, i.y, i.w, i.h]));
    if (got !== want) fail(`dash: the ${t.name} layout is drawn as ${got}, not ${want}`);
    if (dashBoards().filter((b) => b.name === board.name).length !== 1) fail(`dash: two dashboards are called ${board.name}`);
  }
  sandbox.localStorage.removeItem("rmediy.dashboards");
  sandbox.localStorage.setItem("rmediy.dash", JSON.stringify(["scope", "faces"]));
  loadDash();
  if (dashLayout().map((i) => i.t).join() !== "scope,faces") {
    fail(`dash: an existing single-board layout must be kept, got ${JSON.stringify(dashLayout())}`);
  }
  sandbox.localStorage.removeItem("rmediy.dash");
  sandbox.location.search = "";

  /* The picker's order is frozen while the sheet is open. It used to re-sort
   * on every tick, hoisting the channel just chosen to the top - so the
   * second of eight clicks landed on whatever had slid under the cursor, and
   * picking eight channels in a row was not actually possible. */
  const { dashOptField } = app;
  if (dashOptField) {
    app.resetChanOrder();
    state.channels = [{ key: "out/9", name: "Zulu" }, { key: "out/0", name: "Alpha" },
      { key: "out/1", name: "Bravo" }];
    const item = { t: "meters", w: 3, h: 2, o: { chans: "" } };
    const first = dashOptField("chans", item);
    const order = (html) => [...html.matchAll(/data-dchan="([^"]+)"/g)].map((m) => m[1]).join();
    const before = order(first);
    item.o.chans = "out/1";                       // as if Bravo was just ticked
    const after = order(dashOptField("chans", item));
    if (after !== before) {
      fail(`dash: the channel list re-sorted under the cursor: ${before} -> ${after}`);
    }
    // A fresh open does hoist the chosen ones, which is what makes a saved
    // selection readable.
    app.resetChanOrder();
    const reopened = order(dashOptField("chans", item));
    if (!reopened.startsWith("out/1")) {
      fail(`dash: reopening should list the chosen first, got ${reopened}`);
    }
    app.resetChanOrder();
  }
}

{
  // A frame-loop reporter repeating the same fault must send once, not 60
  // times a second, while a different fault is never suppressed.
  let sent = 0;
  const realFetch = sandbox.fetch;
  sandbox.fetch = (...a) => { if (String(a[0]).includes("console/error")) sent += 1;
    return Promise.resolve({ ok: true, json: async () => ({}) }); };
  for (let i = 0; i < 120; i += 1) app.reportError("dash-paint", "scope: boom");
  if (sent !== 1) fail(`reportError: sent ${sent} copies of one message, want 1`);
  app.reportError("dash-paint", "faces: different boom");
  if (sent !== 2) fail(`reportError: a different message was suppressed (sent ${sent})`);
  sandbox.fetch = realFetch;
}

/* ---- focus survives a control write --------------------------------------
 *
 * Both control hosts redraw by replacing innerHTML, which destroys the node
 * the write came from. Without this, setting an EQ frequency and pressing
 * Enter put the caret back at the top of the document, and the next Tab
 * started from the beginning of the page.
 */
{
  const { captureFocus, restoreFocus } = app;
  const address = "/output/0/eq/band1freq";

  const before = { dataset: { ctl: address }, selectionStart: 2, selectionEnd: 2,
    focus() { this.focused = true; }, setSelectionRange(a, b) { this.range = [a, b]; } };
  sandbox.document.activeElement = before;
  const at = captureFocus();
  if (!at || at.address !== address || at.start !== 2) {
    fail(`captureFocus = ${JSON.stringify(at)}, want the address and caret`);
  }

  // The rebuild: a new node at the same address, which is the only identity
  // that survives innerHTML being replaced.
  let focused = false, range = null;
  ctlNodes.set(address, { dataset: { ctl: address },
    focus() { focused = true; }, setSelectionRange(a, b) { range = [a, b]; } });
  restoreFocus(at);
  if (!focused) fail("restoreFocus: the rebuilt control was never focused");
  if (!range || range[0] !== 2) fail(`restoreFocus: caret = ${JSON.stringify(range)}, want [2,2]`);

  // A control that did not come back must not throw.
  ctlNodes.delete(address);
  restoreFocus(at);
  // Nothing focused is fine; a toggle has no caret and must also be safe.
  sandbox.document.activeElement = { dataset: {}, tagName: "BODY" };
  if (captureFocus() !== null) fail("captureFocus: a node with no data-ctl should give null");
  sandbox.document.activeElement = null;
  if (captureFocus() !== null) fail("captureFocus: no active element should give null");
}

/* Surround cards carry their own speakers, so one scope can watch inputs and
 * another outputs. Anything a card leaves unset must do what the page does,
 * and the page's own layout must survive a reload - it used to reset to 5.1. */
{
  const { surroundState, surroundSpeakers, surroundKeyFor, dashSurroundCfg,
          meterOpts, restoreSurroundPage } = app;
  const page = { ...surroundState };
  if (dashSurroundCfg({}) !== null) fail("surround card: a card with no options should follow the page (null cfg)");

  surroundState.layout = "5.1"; surroundState.bus = "out"; surroundState.base = 0;
  const cfg = dashSurroundCfg({ lay: "7.1", spk: "L:in/4,R:in/5" });
  if (!cfg || cfg.layout !== "7.1") fail(`surround card: lay=7.1 gave layout ${cfg && cfg.layout}`);
  const sp = surroundSpeakers(cfg);
  if (sp.length !== 8) fail(`surround card: 7.1 should have 8 speakers, got ${sp.length}`);
  const keys = sp.map((s, i) => surroundKeyFor(s, i, cfg));
  if (keys[0] !== "in/4" || keys[1] !== "in/5") fail(`surround card: chosen speakers not used, got ${keys.slice(0, 2)}`);
  if (keys[2] !== surroundKeyFor(sp[2], 2)) fail(`surround card: an unset speaker should fall back to the page, got ${keys[2]}`);
  if (surroundKeyFor(sp[0], 0) !== "out/0") fail("surround card: a card's choice leaked into the page");

  // One card on the inputs, one on the outputs, whatever the page is patched to.
  meterOpts.surroundPatch = { "5.1": { L: "pb/62" } };
  const at = (o) => { const c = dashSurroundCfg(o); return surroundSpeakers(c).map((s, i) => surroundKeyFor(s, i, c)).join(); };
  if (at({ src: "in", from: "8" }) !== "in/8,in/9,in/10,in/11,in/12,in/13") fail(`surround card: inputs from 9 gave ${at({ src: "in", from: "8" })}`);
  if (at({ src: "out", spk: "C:pb/2" }) !== "out/0,out/1,pb/2,out/3,out/4,out/5") fail(`surround card: outputs gave ${at({ src: "out", spk: "C:pb/2" })}`);
  meterOpts.surroundPatch = {};

  meterOpts.surroundLayout = "7.1"; meterOpts.surroundBus = "in"; meterOpts.surroundBase = 8;
  surroundState.layout = "5.1"; surroundState.bus = "out"; surroundState.base = 0;
  restoreSurroundPage();
  if (surroundState.layout !== "7.1" || surroundState.bus !== "in" || surroundState.base !== 8) {
    fail(`surround page: saved 7.1/in/8 restored as ${surroundState.layout}/${surroundState.bus}/${surroundState.base}`);
  }
  Object.assign(surroundState, page);
  meterOpts.surroundLayout = page.layout; meterOpts.surroundBus = page.bus; meterOpts.surroundBase = page.base;

  for (const t of ["scope", "balance"]) {
    if (!app.DASH_ELEMENTS[t]?.opts?.includes("surround")) fail(`dash element ${t} has no surround options`);
  }
  const form = app.dashOptField("surround", { t: "scope", o: { lay: "quad" } });
  const rows = (form.match(/data-dspk=/g) || []).length;
  if (rows !== 4) fail(`surround options: quad should offer 4 speaker rows, got ${rows}`);
}

/* Every template uses elements that exist, without two cards on one place, and
 * the control room card offers only what TotalMix has reported. */
{
  const { DASH_TEMPLATES, DASH_ELEMENTS, dashRoomMarkup, dashScenesMarkup, state } = app;
  for (const { name, items } of DASH_TEMPLATES) {
    for (const [i, a] of items.entries()) {
      if (!DASH_ELEMENTS[a.t]) fail(`template ${name}: no element ${a.t}`);
      if (a.x + a.w > 12) fail(`template ${name}: ${a.t} is wider than the page`);
      if (items.slice(i + 1).some((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)) fail(`template ${name}: ${a.t} overlaps another card`);
    }
  }
  const kept = state.controls;
  state.controls = [];
  if (dashRoomMarkup().includes("<button")) fail("control room card: offers switches TotalMix has not reported");
  state.controls = [{ address: "/controlroom/dim", value: 1 }, { address: "/snapshot/load/2", value: 2 }];
  if ((dashRoomMarkup().match(/<button/g) || []).length !== 1) fail("control room card: should offer dim and nothing else");
  if (!dashScenesMarkup().includes("/snapshot/load/2")) fail("scenes card: the reported snapshot is missing");
  state.controls = kept;
}

/* A linked card shows its scope's speakers, follows a change there, and goes
 * back to its own settings when the scope is gone. */
{
  const { state, normaliseItem, surroundCardCfg, scopeId, dashOptField } = app;
  const kept = [state.dashBoards, state.dashId];
  state.view = "dash";
  const items = [["scope", { src: "in" }], ["scope", { src: "out" }], ["faces", {}], ["balance", { src: "pb" }]]
    .map(([t, o]) => normaliseItem({ t, x: 0, y: 0, w: 4, h: 4, o }));
  state.dashBoards = [{ id: "link", name: "Link", items }];
  state.dashId = "link";
  const [ins, outs, faces, rows] = items;
  if (scopeId(ins) === scopeId(outs) || scopeId(ins) !== ins.o.id) fail("link: every scope needs its own lasting id");
  faces.o.link = ins.o.id;
  rows.o.link = outs.o.id;
  if (surroundCardCfg(faces.o).src !== "in" || surroundCardCfg(rows.o).src !== "out") fail("link: a card did not take its scope's channels");
  ins.o.from = "8";
  if (surroundCardCfg(faces.o).from !== 8) fail("link: a card did not follow a change in its scope");
  if (dashOptField("surround", faces).includes("data-dspk")) fail("link: a linked card still offers its own speakers");
  if ((dashOptField("link", faces).match(/<option/g) || []).length !== 3) fail("link: both scopes should be offered");
  items.splice(1, 1);
  if (surroundCardCfg(rows.o).src !== "pb") fail("link: without its scope a card should use its own settings");
  [state.dashBoards, state.dashId] = kept;
}

/* The Overview's cards are one more board: saved with the dashboards, never one of them. */
{
  const { state, dashBoard, dashBoards, normaliseItem, saveDash, loadDash } = app;
  state.view = "dash";
  const before = dashBoards().length, active = dashBoard().id;
  state.view = "overview";
  state.overBoard = null;
  if (dashBoard().items.length) fail("overview: a new page must start without cards");
  dashBoard().items = [normaliseItem({ t: "quickmix", x: 0, y: 0, w: 12, h: 7, o: { into: "2" } }), normaliseItem("hardware")];
  saveDash();
  state.overBoard = null;
  loadDash();
  if (dashBoard().items.map((i) => i.t).join() !== "quickmix,hardware" || dashBoard().items[0].o.into !== "2") fail("overview: its cards were not kept");
  state.view = "dash";
  if (dashBoards().length !== before || dashBoard().id !== active) fail("overview: its cards changed the list of dashboards");
  state.view = "overview";
}

/* Quick mix works on the mix it was told, whatever the mixer shows. */
{
  const { state, soloAddress, quickChannels } = app;
  const kept = [state.channels, state.channelsByKey, state.sends, state.submix];
  const ch = (key, type, index) => ({ key, type, index, id: index + 1, name: `${type} ${index + 1}`, level: 0 });
  state.channels = [ch("in/0", "input", 0), ch("in/2", "input", 2), ch("out/2", "output", 2), ch("out/4", "output", 4)];
  state.channelsByKey = new Map(state.channels.map((c) => [c.key, c]));
  state.sends = [{ bus: "in", source: 0, destination: 2, level: -6 }, { bus: "in", source: 2, destination: 4, level: -6 }];
  state.submix = 4;
  const names = quickChannels({ into: "2" }).map((c) => c.key).join();
  if (names !== "in/0") fail(`quick mix: shows ${names || "nothing"} for a mix that only in/0 feeds`);
  // A card's channels work in the card's mix, and the mixer's stays as it is.
  const shown = state.submix, card = { closest: () => ({ dataset: { mix: "2" } }) };
  if (app.atStrip(card, () => app.submixSendFor(state.channels[0]).destination) !== 2 || state.submix !== shown) fail("quick mix: a fader works in the mixer's mix");
  try { app.inMix(2, () => { throw new Error("x"); }); } catch { /* wanted */ }
  if (state.submix !== shown) fail("quick mix: an error left the mixer on another mix");
  if (app.inMix(2, () => soloAddress(state.channels[0])) !== "/mix/in/0/2/solo") fail("quick mix: solo goes to another mix");
  if (quickChannels({ into: "2", chans: "out/4,in/2" }).map((c) => c.key).join() !== "out/4,in/2") fail("quick mix: chosen channels must keep their order");
  for (const [args, want] of [[["a", "c", true], "b,c,a"], [["c", "a", false], "c,a,b"], [["a", "gone", true], "a,b,c"]]) {
    if (app.movedBeside(["a", "b", "c"], ...args).join() !== want) fail(`quick mix: moving ${args} did not give ${want}`);
  }
  /* A level that is on its way is the same in every control of it, and in no other mix. */
  state.sends.push({ bus: "in", source: 0, destination: 4, level: -30 });
  state.sends = [...state.sends];
  for (const c of state.channels) c.bus = c.key.split("/")[0];
  const root = { dataset: { key: "in/0" }, closest: () => ({ dataset: { mix: "2" } }) };
  app.moveFader(root, -12.5, 70000);
  const waits = (mix) => app.inMix(mix, () => state.pending.get(app.levelKeyOf(state.channels[0])));
  if (waits(2) !== -12.5) fail(`quick mix: a dragged level waits as ${waits(2)}`);
  if (waits(4) !== undefined) fail("quick mix: a level on its way to one output shows in the mix of another");
  const { value, key } = app.overviewMonitor, device = { id: "ufx", primary: true };
  const knob = (into) => ({ id: "ch:in/0", online: true, device, channel: "in/0", output: state.channels[0], into });
  if (value(knob(2), "volume") !== -12.5) fail(`the Overview's knob is at ${value(knob(2), "volume")} while Quick mix moves the same send to -12.5`);
  if (value(knob(4), "volume") !== -30) fail("the Overview's knob of another send moved along");
  if (key({ id: "x", online: true, device, output: state.channels[2] }, "volume") !== app.levelKeyOf(state.channels[2])) fail("an output's knob and its fader wait under different names");
  state.pending.clear();
  [state.channels, state.channelsByKey, state.sends, state.submix] = kept;
}

/* The jitter buffer: a missed beat must become a straight line between the
 * two real readings, never a value outside them, and Off must draw the
 * latest reading untouched. */
{
  const { noteMeterArrivals, meterLevel, meterOpts, state } = app;
  let clock = 0;
  const realNow = sandbox.performance.now;
  sandbox.performance.now = () => clock;
  const saved = [meterOpts.delayDigital, meterOpts.delayAnalogue, meterOpts.delayDorrough];
  meterOpts.delayDigital = 100; meterOpts.delayAnalogue = 30; meterOpts.delayDorrough = 100;
  const feed = (t, v) => { clock = t; state.meters = { "out/9": v }; noteMeterArrivals(state.meters, t); };
  feed(1000, -40); feed(1042, -30); feed(1084, -20); feed(1210, -50);  // 126 ms gap: a missed beat
  const at = (t) => { clock = t; return meterLevel("out/9"); };
  const mid = at(1247);   // drawn at 1147, halfway along 1084 -> 1210
  if (Math.abs(mid - (-35)) > 0.01) fail(`jitter buffer: halfway through a missed beat drew ${mid}, want -35`);
  const exact = at(1184);
  if (Math.abs(exact - (-20)) > 0.01) fail(`jitter buffer: a real reading drew as ${exact}, want -20 exactly`);
  for (let t = 1100; t < 1400; t += 7) {
    const v = at(t);
    if (v > -20 + 1e-9 || v < -50 - 1e-9) fail(`jitter buffer: drew ${v} at ${t}, outside every reading`);
  }
  if (at(1400) !== -50) fail("jitter buffer: after the last reading it should hold it");
  // Each face has its own delay: at 1247 the VU's 30 ms puts it past the
  // last reading, where the digital face's 100 ms is still mid-line.
  clock = 1247;
  if (meterLevel("out/9", "analogue") !== -50) fail("jitter buffer: the analogue face did not use its own delay");
  meterOpts.delayDigital = 0;
  feed(1500, -12);
  if (meterLevel("out/9") !== -12) fail("jitter buffer: with smoothing off the latest reading must be drawn");
  [meterOpts.delayDigital, meterOpts.delayAnalogue, meterOpts.delayDorrough] = saved;
  sandbox.performance.now = realNow;
  state.meters = {};
}

/* An integrator steps a key once per frame however many cards draw it. Its
 * step is the time since the last frame, so a second call used to apply the
 * whole step again and the meter moved at a speed set by how many cards
 * showed the channel. */
{
  const { ballistic, averageBallistic, vuBallistic } = app;
  for (const [name, fn] of [["ballistic", ballistic], ["averageBallistic", averageBallistic],
                            ["vuBallistic", vuBallistic]]) {
    const key = `twice:${name}`;
    // The step comes from the module's frame clock, which only frame()
    // advances; without it every step is zero and this proves nothing.
    app.frame(1000);
    fn(key, -60, 1000);
    app.frame(1016.7);
    const first = fn(key, -10, 1033.4);
    const again = fn(key, -10, 1033.4);
    if (first === -60) fail(`${name}: the step was zero, so this check is not testing anything`);
    if (first !== again) fail(`${name}: a second call in one frame moved the meter again (${first} then ${again})`);
  }
}

/* After a slow frame a meter has fallen for all of the time, not for a part of it. */
{
  const { ballistic, meterOpts } = app, kept = meterOpts.peakReleaseDbS;
  meterOpts.peakReleaseDbS = 48;
  ballistic("stall", 0, 200000);
  const after = ballistic("stall", -60, 200400);
  if (Math.abs(after + 19.2) > 0.1) fail(`a meter fell to ${after} in a frame of 400 ms, and 48 dB a second is -19.2`);
  if (ballistic("stall", -33, 202400) !== -33) fail("a meter away for two seconds does not begin at the level there is");
  meterOpts.peakReleaseDbS = kept;
}
/* The figures beside a face are the face's own reading. */
{
  const { state, meterOpts, resolveLevel, dorroughValues, shownFigures } = app, kept = [meterOpts.dorroughMode, state.peakHold];
  meterOpts.dorroughMode = "average"; state.peakHold = true;
  for (const lfe of [false, true]) {
    const level = resolveLevel({ key: "out/77", db: -20, lfe, present: true }, 210000, "dorrough");
    const v = dorroughValues(level, 210000), got = shownFigures(level, 210000, "dorrough");
    if (Math.abs(got.peak - app.printedLevel(v.peak, level)) > 0.01 || Math.abs(got.peak + 20) > 0.01) fail(`the figure says ${got.peak}, the face ${v.peak}, the device -20`);
    if (Math.abs(got.hold + 20) > 0.01) fail(`the held figure says ${got.hold} for -20`);
    if (got.rms !== null) fail("an average of peaks is printed as an RMS");
  }
  [meterOpts.dorroughMode, state.peakHold] = kept;
}

/* A converter's limiter gain reduction is published beside its levels, as
 * madi/<model>/<dev>/gr/<n>. It is not a channel. */
{
  const saved = app.state.meters;
  app.state.meters = { "madi/65/4/ad/0": -30, "madi/65/4/da/0": -20, "madi/65/4/gr/0": -3 };
  const keys = app.madiChannelsFromMeters().map((c) => c.key);
  if (keys.includes("madi/65/4/gr/0")) fail("madiChannelsFromMeters: a gain-reduction key became a channel");
  if (!keys.includes("madi/65/4/ad/0") || !keys.includes("madi/65/4/da/0")) {
    fail(`madiChannelsFromMeters: lost a real channel, got ${keys}`);
  }
  const units = app.state.madi, channels = app.state.channels;
  app.state.madi = { devices: [{ model: "ADI-8 QS", model_id: 65, device_id: 4, key: "65/4" }] };
  if (!app.isADI8QSKey("madi/65/4/da/0")) fail("isADI8QSKey: the unit's own channel is not drawn with its own ladder");
  for (const face of ["analogue", "dorrough"]) {
    app.state.meterStyle = face;
    app.state.channels = [];
    app.state.meters = { "madi/65/4/ad/0": -30, "madi/65/4/da/0": -20 };
    app.renderOverviewMeters();
    if ($("overview-vu").hidden) fail(`with the ${face} face a converter's channel is not in the wall`);
  }
  // In the digital list a level of -12 to -6 dBFS is lit to -6, the end of its band.
  app.state.meters = { "madi/65/4/da/0": -12 };
  const cell = () => ({ dataset: {}, style: {}, textContent: "" }), row = { key: "madi/65/4/da/0", bars: [cell()], db: cell(), over: cell(), name: cell() };
  app.paintStepRow(row, 60);
  if (row.bars[0].style.clipPath !== `inset(0 ${(100 - app.meterPercent(-6, 60)).toFixed(2)}% 0 0)`) fail(`a band in the digital list is lit to ${row.bars[0].style.clipPath}`);
  app.state.meters = { "madi/65/4/ad/0": -30, "madi/65/4/da/0": -20 };
  app.state.meterStyle = "digital";
  app.state.channels = [{ key: "in/0", bus: "in", type: "input", index: 0, name: "Mic" }];
  app.state.meters["in/0"] = -20;
  const listed = (bus) => app.signalSource().filter((c) => app.signalMatches(c, bus, 1e6)).map((c) => c.key).join();
  if (listed("active") !== "in/0,madi/65/4/ad/0,madi/65/4/da/0") fail(`active signals: got ${listed("active")}`);
  if (listed("out") !== "madi/65/4/da/0") fail(`active signals, outputs: got ${listed("out")}`);
  app.meterOpts.signalHide = ["madi-65-4"];
  if (listed("all") !== "in/0") fail(`a device that is switched off is still listed: ${listed("all")}`);
  app.meterOpts.signalHide = ["totalmix"];
  if (listed("all").includes("in/0")) fail("the Fireface is still listed though it is switched off");
  app.meterOpts.signalHide = [];
  Object.assign(app.state, { madi: units, channels });
  if (app.isADI8QSKey("madi/65/4/gr/0")) fail("isADI8QSKey: a gain-reduction key was taken for a channel");
  app.state.meters = saved;
}

/* TotalMix's own held peaks, from a second remote with Peak Hold on, are
 * used while that feed is talking and dropped the moment it is not - the
 * fallback is the local hold, which must take over without anyone touching
 * a setting. */
{
  const { deviceHold, handleFrame, meterOpts } = app;
  let clock = 50000;
  const realNow = sandbox.performance.now;
  sandbox.performance.now = () => clock;
  const savedSource = meterOpts.holdSource, savedTrim = meterOpts.lfeTrim;
  meterOpts.holdSource = "device"; meterOpts.lfeTrim = 10;
  handleFrame({ type: "holds", data: { "out/0": -6.6, "out/3": -40 } });
  if (deviceHold("out/0", -20) !== -6.6) fail(`deviceHold: live feed gave ${deviceHold("out/0", -20)}, want -6.6`);
  if (deviceHold("out/0", -3) !== -3) fail("deviceHold: a hold below the bar must be drawn at the bar");
  if (deviceHold("out/3", -60, true) !== -30) fail(`deviceHold: the LFE hold was not trimmed like its bar (${deviceHold("out/3", -60, true)})`);
  if (deviceHold("out/9", -20) !== undefined) fail("deviceHold: a key the feed never sent must fall back");
  clock += 3500;
  if (deviceHold("out/0", -20) !== undefined) fail("deviceHold: a feed silent for 3.5 s must fall back to the local hold");
  handleFrame({ type: "holds", data: { "out/0": -6.6 } });
  meterOpts.holdSource = "local";
  if (deviceHold("out/0", -20) !== undefined) fail("deviceHold: holdSource local must ignore the feed");
  handleFrame({ type: "holds", data: {} });
  meterOpts.holdSource = "device";
  if (deviceHold("out/0", -20) !== undefined) fail("deviceHold: an empty holds frame (slot off) must fall back");
  meterOpts.holdSource = savedSource; meterOpts.lfeTrim = savedTrim;
  sandbox.performance.now = realNow;
}

/* In level mode the Dorrough face draws the digital meter's own reading. */
{
  const { meterOpts, resolveLevel, dorroughValues, delayFor } = app;
  const kept = meterOpts.dorroughMode;
  const read = (key, style) => resolveLevel({ key, db: -12, label: key }, 5000, style);
  meterOpts.dorroughMode = "level";
  read("dm/a", "digital"); read("dm/b", "dorrough");
  const digital = read("dm/a", "digital"), level = read("dm/b", "dorrough");
  if (level.db !== digital.db || level.peak !== undefined) fail(`level mode reads ${level.db}, the digital meter ${digital.db}`);
  if (delayFor("dorrough") !== delayFor("digital")) fail("level mode kept the Dorrough's own smoothing delay");
  const drawn = dorroughValues(level, 5000);
  if (drawn.avg !== digital.db || drawn.peak > drawn.lo) fail("level mode still draws a floating peak dot");
  meterOpts.dorroughMode = "loudness";
  if (read("dm/c", "dorrough").peak === undefined) fail("the average and peak mode lost its peak");
  meterOpts.dorroughMode = kept;
}

/* TotalMix's RMS replaces the smoothed bar, with its own peak, where and while
 * there is any. */
{
  const { state, meterOpts, resolveLevel, dorroughValues, handleFrame, audioTrouble, audioCells } = app;
  const mode = meterOpts.dorroughMode, status = state.status, realNow = sandbox.performance.now;
  let clock = 50000;
  sandbox.performance.now = () => clock;
  meterOpts.dorroughMode = "loudness";
  const audio = { built: true, enabled: true, inputs: false, running: true, problem: "", bands: [100, 1000], channels: ["pb/62"] };
  state.status = { ...status, audio, totalmix: { ...status?.totalmix, rms_feed: { port: 7009, live: true } } };
  const read = (key, now, style = "dorrough", keys) => resolveLevel({ key, keys, db: -10, label: key }, now, style);
  if (read("pb/62", 60000).rms) fail("a level counted as RMS before any arrived");
  handleFrame({ type: "rms", data: { "pb/62": [-24, -15], "pb/63": [-20, -17] } });
  const got = read("pb/62", 60016);
  if (!got.rms || Math.abs(got.db + 24) > 0.01) fail(`an RMS of -24 reads ${got.db}`);
  const drawn = dorroughValues(got, 60016);
  if (Math.abs(drawn.avg + 24) > 0.01 || drawn.peak !== -10 || drawn.hold === null) fail("an RMS bar lost its live dot or its held mark: " + JSON.stringify(drawn));
  const fallen = resolveLevel({ key: "pb/62", db: -22, label: "" }, 60600, "dorrough");
  if (!(dorroughValues(fallen, 60600).peak < -11)) fail("the dot over an RMS bar stands still when the level falls");
  const pair = read("tm:desk:x", 60016, "dorrough", ["pb/62", "pb/63"]);
  if (Math.abs(pair.db + 20) > 0.01 || pair.peak !== -10 || pair.sides.map((s) => Math.round(s.db)).join() !== "-24,-20") fail("a pair reads " + JSON.stringify(pair));
  if (read("out/0", 60016).rms) fail("a channel without a reading counted as RMS");
  if (read("tm:desk:y", 60016, "dorrough", ["pb/62", "out/0"]).rms) fail("half a pair counted as RMS");
  if (read("pb/62", 60016, "digital").rms) fail("the digital face took the RMS for its peak");
  if (!read("pb/62", 60016, "analogue").rms) fail("the VU did not take the RMS");
  meterOpts.dorroughMode = "level";
  if (read("pb/62", 60032).rms) fail("level mode shows the peak and took the RMS");
  meterOpts.dorroughMode = "loudness";
  // Drawn as late as the peak beside it: halfway between two readings at half the time.
  clock += 50;
  handleFrame({ type: "rms", data: { "pb/62": [-14, -9] } });
  clock += app.delayFor("dorrough") - 25;
  const mid = read("pb/62", 60032).db;
  if (Math.abs(mid + 19) > 0.01) fail(`the RMS is not drawn at the moment of its peak: ${mid}`);
  const late = meterOpts.delayDorrough;
  meterOpts.delayDorrough = 0;
  read("pb/62", 60040);
  handleFrame({ type: "rms", data: { "pb/62": [-30, -9] } });
  const glide = read("pb/62", 60056).db;
  if (!(glide > -30 && glide < -14) || read("pb/62", 60056).db !== glide) fail(`the RMS jumped, or moved twice in a frame: ${glide}`);
  meterOpts.delayDorrough = late;
  clock += 1100;
  if (read("pb/62", 60200).rms) fail("an RMS that stopped arriving is still shown");
  handleFrame({ type: "rms", data: { "pb/62": [-14, -9] } });
  state.status.totalmix.rms_feed.port = 0;
  if (read("pb/62", 60300).rms) fail("the feed is off and still shown");
  handleFrame({ type: "rms", data: {} });
  const channels = state.channels;
  state.channels = [{ key: "pb/62", bus: "pb", index: 62, name: "Spotify" }, { key: "out/0", bus: "out", index: 0, name: "Front L" }];
  if (audioCells().map((c) => c.key).join() !== "pb/62") fail(`the spectrum offers "${audioCells().map((c) => c.key).join()}", not just the measured channel; the desk has ${state.channels.map((c) => c.key).join()}`);
  state.channels = channels;
  for (const [change, want] of [[{ built: false }, "without"], [{ enabled: false }, "Setup"], [{ problem: "x", channels: [] }, "Cannot"]]) {
    state.status = { ...status, audio: { ...audio, ...change } };
    if (!audioTrouble().includes(want)) fail(`the reason for no audio reads "${audioTrouble()}"`);
  }
  state.status = status;
  meterOpts.dorroughMode = mode;
  sandbox.performance.now = realNow;
}

/* The number under a quiet channel does not blink, and beside a real RMS the
 * maximum is not TotalMix's. */
{
  const { dorroughFigure, dorroughValues, state, meterOpts } = app;
  if (dorroughFigure(-72.4, -60, { rms: true }) !== "-72.4") fail("an RMS under the scale is not printed");
  if (dorroughFigure(-60, -60, {}) !== "--") fail("a level cut off at the scale is printed as one");
  const was = [state.holds, state.holdsAt, state.peakHold, meterOpts.dorroughMode];
  Object.assign(state, { holds: { "out/90": -3 }, holdsAt: sandbox.performance.now(), peakHold: true });
  meterOpts.dorroughMode = "loudness";
  const below = dorroughValues({ key: "out/91", db: -18, peak: -35, rms: true }, 4000);
  if (below.peak !== -35 || (below.hold !== null && below.hold !== -35)) fail(`a peak below the RMS is printed as ${JSON.stringify(below)}`);
  const at = (rms) => dorroughValues({ key: "out/90", db: -30, peak: -20, rms }, 5000).hold;
  if (at(true) !== -20 || at(false) !== -3) fail(`held marks: ${at(true)} beside an RMS, ${at(false)} without`);
  [state.holds, state.holdsAt, state.peakHold, meterOpts.dorroughMode] = was;
}

/* The two sides of a pair hold their own peaks, on either face and whichever is louder,
 * and a held mark does not depend on how often the screen is drawn. */
{
  const { state, meterOpts, resolveLevel, dorroughValues, dorroughSides, handleFrame, forgetPeaks, frameShown, phaseCells } = app;
  const was = [meterOpts.dorroughMode, meterOpts.holdSource, state.peakHold, state.status, state.meters, state.channels], realNow = sandbox.performance.now;
  let clock = 200000;
  sandbox.performance.now = () => clock;
  Object.assign(state, { peakHold: true, status: null });
  Object.assign(meterOpts, { dorroughMode: "loudness", holdSource: "local" });
  for (const levels of [{ "out/70": -54, "out/71": -6 }, { "out/70": -6, "out/71": -54 }]) {
    forgetPeaks();
    clock += 2000;
    handleFrame({ type: "meters", data: levels });
    clock += 200;
    const pair = resolveLevel({ key: "out/70", keys: ["out/70", "out/71"], db: -6, label: "" }, clock, "dorrough");
    const own = dorroughValues(pair, clock), holds = dorroughSides(pair, clock, own).map((v) => Math.round(v.hold));
    if (own.hold !== -6 || holds.join() !== Object.values(levels).join()) fail(`held marks of ${Object.values(levels)}: ${holds}, together ${own.hold}`);
  }
  // Left peaks first, right a little later and lower: the pair's figure never falls under a mark.
  forgetPeaks();
  for (let t = 0; t < 3000; t += 16) {
    clock += 16;
    const l = t < 100 ? -10 : -60, r = t > 600 && t < 700 ? -11 : -60;
    const side = (key, peak) => ({ key, db: -60, peak });
    const pair = { key: "out/74", keys: ["out/74", "out/75"], db: -60, peak: Math.max(l, r), sides: [side("out/74", l), side("out/75", r)] };
    const own = dorroughValues(pair, clock), marks = dorroughSides(pair, clock, own).map((v) => v.hold);
    if (own.hold !== Math.max(...marks)) { fail(`the pair says ${own.hold}, its marks ${marks}`); break; }
  }
  // The same channel as the sub of one card, lifted 10 dB, and as itself on another.
  const sub = { key: "out/72", db: -30, peak: -20 }, alone = { ...sub, peak: -30 };
  dorroughValues({ ...sub, lfe: true }, clock);
  if (dorroughValues(alone, clock).hold !== -30) fail("a sub's display trim lifts the held mark of the same channel elsewhere");

  for (const face of ["dorrough", "digital"]) for (const fps of [15, 20, 30, 60, 144]) for (const offset of [0, 13, 31]) {
    forgetPeaks();
    clock += 5000;
    const start = clock, key = "out/73";
    let held = -Infinity, sent = 0;
    for (let i = 0; i * 1000 / fps < 1500; i++) {
      const t = start + i * 1000 / fps + offset;
      for (; start + sent * 50 <= t; sent++) { clock = start + sent * 50; handleFrame({ type: "meters", data: { [key]: sent === 12 ? -12 : -32 - (sent % 2) / 10 } }); }
      clock = t;
      const level = resolveLevel({ key, db: app.meterLevel(key, face), label: "" }, t, face);
      held = Math.max(held, face === "dorrough" ? dorroughValues(level, t).hold : Math.max(level.db, level.top));
      frameShown(t);
    }
    if (held !== -12) fail(`a reading of -12 is held at ${held.toFixed(2)} on the ${face} face, ${fps} frames a second`);
  }

  state.channels = [{ key: "pb/62", bus: "pb", index: 62, name: "Spotify", stereo: true }, { key: "pb/63", bus: "pb", index: 63, name: "Playback 64" }];
  state.status = { audio: { built: true, enabled: true, channels: ["pb/62", "pb/63"], devices: [["pb/62", "pb/63"]], bands: [], problem: "" } };
  if (phaseCells().length !== 1) fail(`the phase offers ${phaseCells().length} pairs, want the one`);
  state.status = { audio: { ...state.status.audio, devices: [["pb/62"], ["pb/63"]] } };
  if (phaseCells().length) fail("the phase offers a stereo pair that no device has whole");
  [meterOpts.dorroughMode, meterOpts.holdSource, state.peakHold, state.status, state.meters, state.channels] = was;
  sandbox.performance.now = realNow;
}

/* An output measured on another one: only the same mix is suggested, only where Windows
 * records it, and a set of speakers on one line. */
{
  const { state } = app, was = [state.channels, state.controls, state.sends, state.status];
  const out = (index, name, level = 0) => ({ key: `out/${index}`, bus: "out", type: "output", index, name, level });
  state.channels = [out(0, "Front L"), out(1, "Front R"), out(2, "Center"), out(14, "ADAT 1"), out(15, "ADAT 2"), out(16, "ADAT 3"), out(30, "MADI 1"), out(31, "MADI 2")];
  state.controls = state.channels.flatMap((c) => [{ address: `/output/${c.index}/stereo`, value: 0 }, { address: `/output/${c.index}/loopback`, value: c.index >= 14 ? 1 : 0 }]);
  const mix = { 0: 1, 1: 2, 2: 3, 14: 1, 15: 2, 16: 9, 30: 1, 31: 2 };
  state.sends = Object.entries(mix).map(([to, source]) => ({ bus: "pb", source, destination: Number(to), level: 0, pan: 0 }));
  const audio = (sources, assigned = {}) => { state.status = { ...state.status, audio: { built: true, enabled: true, inputs: true, channels: [], sources, assigned, problem: "" } }; };
  const suggested = () => JSON.stringify(app.suggestedLoopbacks(app.loopbackRows()));
  audio(["out/14", "out/15", "out/16"]);
  if (suggested() !== '{"out/0":"out/14","out/1":"out/15","out/30":"out/14","out/31":"out/15"}') fail(`suggested loopbacks: ${suggested()}`);
  audio(["out/14", "out/30", "out/31"]);
  if (suggested() !== '{"out/0":"out/30","out/1":"out/31","out/15":"out/31"}') fail(`one line is not preferred: ${suggested()}`);
  audio([]);
  if (suggested() !== "{}") fail("a channel that Windows does not record is suggested");
  audio(["out/14"], { "out/0": "out/14", "out/1": "out/15" });
  if (app.measuredElsewhere(["out/0", "out/1"]) !== "ADAT 1 and ADAT 2" || app.measuredElsewhere(["out/2"])) fail("the place of a measurement is wrong");
  const says = (index) => app.loopbackRemark(app.loopbackRows().find((r) => r.index === index), null)[0];
  if (says(0) !== "Same mix") fail(`a matching assignment says: ${says(0)}`);
  if (!says(1).startsWith("The computer has no")) fail(`one that is not recorded says: ${says(1)}`);
  state.sends = state.sends.map((s) => (s.destination === 14 ? { ...s, level: -6 } : s));
  if (says(0) !== "The mixes differ now") fail(`after a change of the mix: ${says(0)}`);
  // Every output has a row. One that others are measured on stays itself, and one with Loopback but no recording device needs another.
  const row = (index) => app.loopbackRows().find((r) => r.index === index);
  if (app.loopbackRows().length !== state.channels.length) fail("an output is missing in the list of loopbacks");
  if (!row(14).own || row(14).serves.join() !== "Front L" || row(14).offers.some((p) => p.keys.includes("out/14"))) fail("an output that is recorded is not shown as measured itself");
  if (!row(30).unheard || !says(30).startsWith("Its Loopback is on, but")) fail(`Loopback without a recording device says: ${says(30)}`);
  // Two outputs on one channel are that channel twice. A device without channels is no device.
  state.channelsByKey = new Map(state.channels.map((c) => [c.key, c]));
  state.status.audio.channels = ["out/0", "out/14", "out/15"];
  state.status.audio.devices = [null, [], ["out/14", "out/15"]];
  if (app.measuredTogether(["out/0", "out/14"]) || !app.measuredTogether(["out/0", "out/15"])) fail("an output is compared with its own loopback, or not with the other side");
  // Until the hidden channels are compared nothing can be filled in, and without them nothing is offered.
  audio(["out/14", "out/15"]);
  state.sends = Object.entries(mix).map(([to, source]) => ({ bus: "pb", source, destination: Number(to), level: 0, pan: 0 }));
  const fetchWas = sandbox.fetch, html = () => sandbox.document.querySelector("#loopback-rows").innerHTML, writer = state.canWrite;
  state.canWrite = true;
  let answer;
  sandbox.fetch = (path) => (!String(path).includes("/totalmix/hidden") ? new Promise(() => {}) : new Promise((done, fail2) => { answer = { done: (sends) => done({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ sends }), text: async () => JSON.stringify({ sends }) }), fail: () => fail2(new Error("no answer")) }; }));
  const here = state.channels, sent = state.sends, controls = state.controls, status = state.status;
  await new Promise((r) => setTimeout(r, 30)); // answers to earlier checks
  Object.assign(state, { channels: here, sends: sent, controls, status });
  let open = app.openLoopbacks();
  if (!/data-loop-use="out\/14"[^>]*disabled/.test(html())) fail("a suggestion can be used before the hidden channels are compared");
  answer.done([]); await open;
  if (!/data-loop-use="out\/14"/.test(html()) || /data-loop-use="out\/14"[^>]*disabled/.test(html())) fail("a compared suggestion cannot be used");
  open = app.openLoopbacks(); answer.fail(); await open;
  if (/data-loop-use/.test(html()) || !html().includes("as far as OSC shows")) fail("a mix is suggested although the hidden channels were not compared");
  if (!sandbox.document.querySelector("#loopback-fill").disabled) fail("all suggestions can be filled in without a comparison");
  sandbox.fetch = fetchWas;
  state.canWrite = writer;
  [state.channels, state.controls, state.sends, state.status] = was;
}

/* The Loudness and Phase cards. The figures are checked against ones worked out by
 * hand, and a card nobody shows asks for nothing. */
{
  const { state, handleFrame, loudCell, loudFigures, loudDifference, loudnessMarkup, loudnessWanted, phaseWanted, correlationOf, balanceLevel, surroundLevels, meterOpts } = app;
  const near = (a, b, what) => { if (a === null || Math.abs(a - b) > 0.06) fail(`${what}: ${a}, want ${b}`); };
  const status = state.status, realNow = sandbox.performance.now;
  let clock = 90000;
  sandbox.performance.now = () => clock;
  state.status = { ...status, totalmix: { ...status?.totalmix, rms_feed: { port: 7009, live: true } },
    audio: { built: true, enabled: true, channels: ["pb/62", "pb/63"], bands: [], problem: "" } };
  const cell = { keys: ["pb/62", "pb/63"] }, id = "pb/62,pb/63";
  const card = { cells: new Map() }, second = { cells: new Map() };
  loudFigures(card, cell, clock);
  if (loudnessWanted(clock).join() !== id) fail(`the card asks for "${loudnessWanted(clock)}"`);
  // TotalMix still holds a peak of -1 from before the card.
  handleFrame({ type: "rms", data: { "pb/62": [-20, -1], "pb/63": [-20, -40] } });
  if (loudFigures(card, cell, clock).dynamics !== null) fail("a peak from before the card counts in its dynamics");
  state.status.totalmix.rms_feed.levels = true;
  const brief = { cells: new Map() };
  loudFigures(brief, cell, clock);
  for (const wait of [0, 350]) {
    clock += wait;
    loudFigures(brief, cell, clock);
    handleFrame({ type: "rms", data: { "pb/62": [-20, -1], "pb/63": [-20, -1] } });
    if ((loudFigures(brief, cell, clock).dynamics === null) !== !wait) fail("with the short hold a peak counts " + wait + " ms after the start wrongly");
  }
  delete state.status.totalmix.rms_feed.levels;
  for (const c of card.cells.values()) c.sides = [], c.power = c.n = 0, c.held = -Infinity;
  handleFrame({ type: "rms", data: { "pb/62": [-200, -30], "pb/63": [-200, -40] } });
  handleFrame({ type: "rms", data: { "pb/62": [-200, -9], "pb/63": [-200, -40] } });
  handleFrame({ type: "rms", data: { "pb/62": [-20, -8], "pb/63": [-20, -10] } });
  handleFrame({ type: "rms", data: { "pb/62": [-200, -8], "pb/63": [-200, -10] } });   // a pause
  // EBU Tech 3341, case 3: quiet passages at -36 LUFS do not pull -23 down.
  let run = 1, n = 0, had = [];
  const say = () => handleFrame({ type: "audio", data: { s: 0.05, bands: {}, loud: { [id]: { run, n, b: had.map((x) => x[0]), p: had.map((x) => x[1]) } }, phase: {} } });
  const send = ([db], tp = -9, arrives = true) => { clock += 100; n += 1; had = [...had, [db, tp]].slice(-5); loudFigures(card, cell, clock); if (arrives) { say(); say(); } };
  say();   // what was there before the card
  for (let i = 0; i < 100; i++) send([-36]);
  for (let i = 0; i < 600; i++) send([-23]);
  for (let i = 0; i < 100; i++) send([-36], -1.5);
  const fresh = loudFigures(second, cell, clock);
  if (fresh.average !== null || fresh.truePeak !== null) fail("a new Loudness card starts with another card's figures");
  const f = loudFigures(card, cell, clock);
  near(f.average, -20, "the average");
  near(f.dynamics, 12, "the dynamics");
  near(f.lufs, -23, "integrated loudness");
  near(f.short, -36, "the last three seconds");
  near(f.moment, -36, "the last 0.4 seconds");
  if (Math.abs(f.range - 13) > 0.5) fail(`the loudness range is ${f.range}, not 13 LU`);
  if (fresh.range !== null) fail("a card that has just begun shows a loudness range");
  near(f.truePeak, -1.5, "the true peak");
  // Frames that were missed are made up for by the next one, up to half a second.
  for (let i = 0; i < 4; i++) send([-20], -9, false);
  send([-20]);
  if (loudFigures(card, cell, clock).missed || loudFigures(card, cell, clock).short === null) fail("four lost frames left a gap");
  for (let i = 0; i < 9; i++) send([-20], -9, false);
  send([-20]);
  if (loudFigures(card, cell, clock).missed !== 1 || loudFigures(card, cell, clock).short !== null) fail("a second without frames is joined as if nothing were missing");
  run = 2; n = 0; had = [];
  send([-20]);
  if (loudFigures(card, cell, clock).missed !== 1) fail("a pause counts as a loss");
  // The last tenth before a break was never finished, but its peak is known.
  handleFrame({ type: "audio", data: { s: 0.05, bands: {}, phase: {}, loud: { [id]: { run: 2.5, n: 0, b: [], p: [], tail: [-0.5] } } } });
  near(loudFigures(card, cell, clock).truePeak, -0.5, "the true peak just before a break");
  // Two devices that have one side each cannot measure the pair.
  state.status.audio.devices = [["pb/62"], ["pb/63"]];
  if (loudnessWanted(clock).length) fail("LUFS are asked for a pair that no device has whole");
  delete state.status.audio.devices;
  // Ten quiet blocks beside one at -10: up to -30 they are 10 below the mean, and out.
  const mixed = (quiet) => {
    const c = { cells: new Map() };
    loudFigures(c, cell, clock);
    say();
    for (let i = 0; i < 11; i++) {
      run += 1; n = 4; clock += 100;
      had = Array(4).fill([i ? quiet : -10, -9]);
      loudFigures(c, cell, clock);
      say();
    }
    return loudFigures(c, cell, clock).lufs;
  };
  near(mixed(-30.001), -10, "integrated loudness with quiet blocks just under the gate");
  near(mixed(-29.99), -20, "integrated loudness with quiet blocks just over the gate");
  clock += 1500;
  if (loudFigures(card, cell, clock).short !== null) fail("a channel that stopped still shows its last three seconds");
  const rows = [{ id: "a", name: "A", average: -20, lufs: -23, measured: true }, { id: "b", name: "B", average: -26, lufs: null, measured: false }];
  if (loudDifference(rows[1], rows, "average", null, "a") !== -6) fail("the difference to the first channel is wrong");
  if (loudDifference(rows[0], rows, "lufs", { basis: "average", levels: new Map([["a", -20]]) }) !== null) fail("LUFS was compared with a remembered average");
  if (!loudnessMarkup(rows.map((r) => ({ ...r, dynamics: 1, short: null, truePeak: null })), { before: null, chosen: null }).includes("\u22126.0")) fail("the card does not print the difference");
  // One measured on another channel has that one's volume in its LUFS: the averages are compared.
  const lent = [{ id: "a", name: "A", measured: true, on: "", average: -20, lufs: -20 }, { id: "b", name: "B", measured: true, on: "ADAT 3", average: -47.7, lufs: -30.9 }]
    .map((r) => ({ ...r, dynamics: 1, short: null, truePeak: null }));
  const lentShown = loudnessMarkup(lent, { before: null, chosen: null });
  if (!lentShown.includes("\u221227.7") || lentShown.includes("\u221210.9") || !lentShown.includes("by average")) fail("the difference is taken from the volume of the channel it was measured on");
  if (loudnessWanted(clock + 5000).length) fail("a card that is gone still asks for loudness");
  near(correlationOf({ ll: 0.1, rr: 0.1, lr: -0.1 }), -1, "a reversed side");
  near(correlationOf({ ll: 0.2, rr: 0.05, lr: 0.1 }), 1, "a quieter side");
  if (correlationOf({ ll: 0.1, rr: 0, lr: 0 }) !== 0) fail("one side alone does not stand in the middle");
  if (correlationOf({ ll: 0, rr: 0, lr: 0 }) !== null) fail("silence has a correlation");
  const inks = { "--bad": "bad", "--neon": "neon" };
  if (app.phaseColour(inks, 0.4) !== "neon" || app.phaseColour(inks, -0.5) !== "bad") fail("the phase dot does not turn red with reversed sides");
  const before = state.status;
  state.status = { totalmix: { slot_names: { eq: ["", "Vox"] } } };
  if (app.presetButton("eq", "/output/0/eq/loadpreset")) fail("presets are offered before TotalMix 2.1 answered");
  state.status = { totalmix: { full_refresh: true, slot_names: { eq: ["", "Vox"] } } };
  if (!app.presetButton("eq", "/output/0/eq/loadpreset").includes('data-preset="eq"')) fail("no button for the EQ presets");
  if (app.slotName("eq", 2) !== "Vox" || app.slotName("eq", 1) || app.slotName("layout", 1)) fail("a slot has the wrong name");
  state.status = before;
  if (phaseWanted(clock).length) fail("phase is asked for with no card");
  /* The phase dots ask for a pair only while they are switched on, and only where it is measured. */
  const pair = ["pb/62", "pb/63"], dots = meterOpts.phaseDots;
  meterOpts.phaseDots = false;
  if (app.pairCorrelation(pair) !== undefined || app.sidesWanted(clock).length) fail("switched off, the phase dots ask for audio");
  meterOpts.phaseDots = true;
  if (app.pairCorrelation(["out/0", "out/1"]) !== undefined) fail("a pair that cannot be measured has a phase dot");
  if (app.pairCorrelation(pair) !== null || app.sidesWanted(clock).join() !== id) fail("a phase dot does not ask for its pair");
  const sides = (lr) => { clock += 50; handleFrame({ type: "audio", data: { sides: { [id]: { ll: 0.1, rr: 0.1, lr } } } }); };
  sides(-0.1);
  near(app.pairCorrelation(pair), -1, "the dot of a reversed side");
  for (let i = 0; i < 100; i++) { sides(0.1); app.pairCorrelation(pair); }
  near(app.pairCorrelation(pair), 1, "the dot once both sides agree");
  clock += 1000;
  if (app.pairCorrelation(pair) !== null) fail("a phase dot stays after the measurement stopped");
  if (app.sidesWanted(clock + 5000).length) fail("a phase dot that is gone still asks for audio");
  meterOpts.phaseDots = dots;
  const byKey = state.channelsByKey, called = (l, r) => { state.channelsByKey = new Map([["pb/90", { name: l }], ["pb/91", { name: r }]]); return Boolean(app.monoPair("pb/91")); };
  for (const [l, r, want] of [["AN 1", "AN 2", true], ["Front(TV) L", "Front(TV) R", true], ["Center", "Subwoofer", false], ["AN 2", "AN 3", false], ["Mic 9", "Line 10", false], ["Main L", "Main 2", false]]) {
    if (called(l, r) !== want) fail(`${l} and ${r} ${want ? "are not" : "are"} taken for a pair`);
  }
  /* Links: by name, taken apart, made by hand, and back. */
  const were = [state.status, meterOpts.phaseLinks];
  state.channelsByKey = new Map([["pb/90", "AN 1"], ["pb/91", "AN 2"], ["pb/92", "AN 3"], ["pb/93", "AN 4"], ["pb/94", "Talk"]].map(([key, name]) => [key, { key, name }]));
  state.status = { audio: { built: true, enabled: true, channels: ["pb/90", "pb/91", "pb/92", "pb/93", "pb/94"], devices: [["pb/90", "pb/91", "pb/92", "pb/93"], ["pb/94"]] } };
  meterOpts.phaseLinks = {};
  /* Two linked channels show their balance on either meter, one alone shows none. */
  {
    const had = state.meters;
    state.meters = { "pb/90": -20, "pb/91": -23, "pb/94": -20 };
    const lean = (key) => app.leanOf({ key }, clock += 5000, "analogue");
    for (const key of ["pb/90", "pb/91"]) near(lean(key), 3, `the balance on the meter of ${key}`);
    if (lean("pb/94") !== undefined) fail("a channel without a partner shows a balance");
    /* With a dial each, one has the balance and the other the phase. Alone, a dial keeps both. */
    const dials = (...keys) => { const all = keys.map((key) => ({ key })); app.shareVuMarks(all, new Set(keys), clock += 5000); return all; };
    const [left, right] = dials("pb/90", "pb/91");
    if (!left.linked || left.lean === undefined || "phase" in left) fail("the left of two linked dials does not show the balance alone");
    if (!right.linked || "lean" in right) fail("the right of two linked dials does not show the phase alone");
    if (dials("pb/90")[0].linked) fail("a linked dial whose partner is not shown gave a mark away");
    meterOpts.balanceMarks = !meterOpts.balanceMarks;
    if (lean("pb/90") !== undefined && !meterOpts.balanceMarks) fail("switched off, the balance is still shown");
    meterOpts.balanceMarks = !meterOpts.balanceMarks;
    state.meters = had;
  }
  /* The pairing is kept, but never the levels that came with it. */
  {
    const had = state.channels, keys = state.channelsByKey;
    const at = (level) => { state.channels = [{ key: "out/0", id: 1, type: "output", bus: "output", index: 0, name: "Main", level }]; state.channelsByKey = new Map(state.channels.map((c) => [c.key, c])); return app.stripLeaders(state.channels)[0].level; };
    if (at(-18.7) !== -18.7 || at(-23.7) !== -23.7) fail("a strip is given the level from when the pairs were last worked out");
    state.channels = had; state.channelsByKey = keys;
  }
  /* Everything the server measures only on request is in the one message. */
  if (Object.keys(app.shownNow(clock)).sort().join() !== "bands,fine,loud,phase,pre,rms,sides") fail(`the page asks for ${Object.keys(app.shownNow(clock))}`);
  const all4 = () => ["pb/90", "pb/91", "pb/92", "pb/93"].map((key) => (app.linkedPair(key) || ["pb/-"]).map((k) => k.slice(3)).join("+")).join(" ");
  const step = (what, want) => { if (all4() !== want) fail(`links ${what}: ${all4()}, want ${want}`); };
  step("by name", "90+91 90+91 92+93 92+93");
  app.unlink("pb/90", "pb/91");
  step("after unlinking", "- - 92+93 92+93");
  app.setLink("pb/92", "pb/91");
  step("made by hand", "- 91+92 91+92 -");
  app.setLink("pb/92", "pb/93");
  step("made again", "- - 92+93 92+93");
  app.linkByName("pb/90", "pb/91");
  step("back by name", "90+91 90+91 92+93 92+93");
  if (app.measuredTogether(["pb/90", "pb/94"]) || !app.measuredTogether(["pb/90", "pb/92"])) fail("channels of two Windows devices can be linked");
  [state.status, meterOpts.phaseLinks] = were;
  state.channelsByKey = byKey;
  /* The surround balance compares averages for all speakers, or peaks for all. */
  const layout = app.surroundState;
  const keys = surroundLevels(200000).map((s) => s.key);
  const meters = Object.fromEntries(keys.map((k) => [k, -10]));
  handleFrame({ type: "meters", data: meters });
  handleFrame({ type: "rms", data: Object.fromEntries(keys.map((k, i) => [k, [-20 - i, -5]])) });
  const all = surroundLevels(200100).filter((s) => !s.lfe && s.present);
  if (!all.length || all.some((s) => s.mean === undefined) || balanceLevel(all[1]) === balanceLevel(all[0])) fail("the balance does not follow the RMS: " + JSON.stringify(all));
  handleFrame({ type: "rms", data: { [all[0].key]: [-20, -5] } });
  if (surroundLevels(200200).some((s) => s.mean !== undefined)) fail("some speakers are compared by RMS and others by peak");
  handleFrame({ type: "rms", data: {} });
  state.status = status;
  sandbox.performance.now = realNow;
}

/* The dot is one LED with an afterglow that fades by the clock. */
{
  const { dorroughGlow, dorroughValues } = app;
  const mode = app.meterOpts.dorroughMode;
  app.meterOpts.dorroughMode = "loudness";
  const v = dorroughValues({ key: "raw", db: -20, peak: -18 }, 1000);
  app.meterOpts.dorroughMode = mode;
  if (v.avg !== -20 || v.peak !== -18) fail(`the Dorrough shows ${v.avg} and ${v.peak} for -20 and -18`);
  dorroughGlow("glow", -10, 1000);
  let g = dorroughGlow("glow", -13, 1017);
  if (g(-13) !== 1 || !(g(-12) > 0.5) || !(g(-14) > 0 && g(-14) < 0.5) || g(-17) !== 0) fail("the dot's afterglow is wrong");
  const once = g(-12);
  g = dorroughGlow("glow", -13, 1017);
  if (g(-12) !== once) fail("drawing a channel twice in a frame fades its afterglow twice");
  g = dorroughGlow("glow", -13, 2000);
  if (g(-10) !== 0) fail("the afterglow does not fade");
}

/* A bar stops short of its held peak, and is left alone otherwise. */
for (const [run, mark, length, want] of [[100, 100, 200, 96], [98, 100, 200, 96], [50, 100, 200, 50], [100, null, 200, 100], [900, 900, 2000, 889]]) {
  const got = app.barBelowPeak(run, mark, length);
  if (got !== want) fail(`a bar of ${run} under a peak at ${mark} ends at ${got}, want ${want}`);
}
/* Inspect the final LED brightness. Checking just the mask would miss
 * afterglow and reference lights painting back over an otherwise valid gap. */
{
  const { drawDorroughLeds, dorroughFine, meterOpts } = app;
  const saved = meterOpts.dorroughGap;
  const mode = meterOpts.dorroughMode;
  const render = (key, avg, peak, hold, now, upright = false) => {
    const alpha = {};
    const ctx = { fillRect(x, y) { alpha[upright ? -y / 4 : x / 4 - 40] = this.globalAlpha; } };
    drawDorroughLeds(ctx, {}, { key, lo: -40, avg, peak, hold }, upright, upright ? 164 : 0, upright ? -4 : 4, 0, 12, now);
    return alpha;
  };
  for (const face of ["loudness", "fine"]) for (const vertical of [false, true]) {
    meterOpts.dorroughMode = face;
    for (let width = 0; width <= 12; width++) {
      meterOpts.dorroughGap = width;
      const key = [face, vertical, width].join("-");
      for (const top of [-30, -17, -15]) {
        // A recent jump puts a bright trace inside even a one-LED gap.
        render(key, -18, -16, -12, 1000, vertical);
        const leds = render(key, top, -15, -12, 1000, vertical);
        if (!(leds[-15] > 0.8 && leds[-12] > 0.8)) fail(key + " lost a peak marker");
        for (let n = 1; n <= width; n++) {
          if (!(leds[-15 - n] <= 0.1)) fail(key + " lit a dark LED at " + (-15 - n));
        }
        if (top === -15 && !(leds[-16 - width] > 0.8)) fail(key + " shortened the bar too far");
        if (width === 0 && top === -30 && !(leds[-16] > 0.5)) fail(key + " lost the unmasked afterglow");
      }
      render(key, -20, -13, -12, 1001, vertical);
      const fall = render(key, -20, -15, -12, 1010, vertical);
      if (width && !(fall[-13] <= 0.1)) fail(key + " relit the held peak gap");
      if (width > 1 && !(fall[-14] <= 0.1 && fall[-15] > 0.8)) fail(key + " merged the markers");
    }
  }
  meterOpts.dorroughGap = 5;
  const nearFloor = render("low", -39, -39, -39, 1000);
  if (!(nearFloor[-40] <= 0.1 && nearFloor[-39] > 0.8)) fail("gap lost the shared peak near the floor");
  meterOpts.dorroughMode = "level";
  const level = render("level", -20, -40, -19, 1000);
  if (!(level[-19] > 0.8 && level[-20] <= 0.1 && level[-21] > 0.8)) fail("the bar alone does not leave one dark LED under the held mark");
  meterOpts.dorroughMode = mode;
  // The fine scale: LEDs at 0.1, 0.2, 0.4 ... 2.0 dB from the reference.
  const ref = meterOpts.reference;
  meterOpts.reference = -20;
  const reference = -20;
  const bands = [-32, -31, -22, -21, -20, -19, -18, -9, -8, 0].map(app.dorroughZone).join(" ");
  if (bands !== "low upper upper ref ref ref range range top top") fail(`the bands do not match a 380-D set to -20: ${bands}`);
  for (const [off, led] of [[0, 0], [0.05, 0], [0.1, 1], [0.3, 2], [2, 11], [9, 11], [-0.1, -1], [-0.3, -3], [-2, -11], [-5, -12]]) {
    const got = dorroughFine(reference + off, -60) - reference;
    if (Math.abs(got - led) > 1e-9) fail(`the fine scale puts ${off} dB on LED ${got}, want ${led}`);
  }
  meterOpts.reference = ref;
  if (app.printedLevel(-4, { lfe: true }) !== -4 - meterOpts.lfeTrim) fail("the LFE figure includes the display trim");
  meterOpts.dorroughGap = saved;
}

/* Writes to one control go out one at a time and end on the newest value. */
{
  const sent = [];
  let busy = 0;
  let overlap = false;
  const write = (v) => async () => {
    if (busy) overlap = true;
    busy += 1;
    await new Promise((ok) => setTimeout(ok, 5));
    busy -= 1;
    sent.push(v);
  };
  let done;
  for (const v of [1, 2, 3, 4]) done = app.latestWrite("w", write(v));
  await done;
  if (overlap || sent.join() !== "1,4") fail(`writes went out as ${sent.join()}${overlap ? ", overlapping" : ""}, want 1,4`);
}

if (failures.length) {
  console.error(`settings check FAILED (${failures.length}):`);
  failures.forEach((f) => console.error("  - " + f));
  process.exit(1);
}
console.log(`settings check passed: sheet opens, ${CASES.length + CHECKS.length} controls bound, presets stick, settings persist, stale page self-heals`);
