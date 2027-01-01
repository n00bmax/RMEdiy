/* ---- the FX rack and the control rail -----------------------------
 *
 * Everything below is built from addresses the desk actually publishes,
 * and a block whose addresses are absent is not rendered - the same rule
 * the channel strip's processing blocks follow. A UFX+ publishes all of
 * it; a smaller interface will show less, and nothing will claim a
 * control the device does not have.
 */

/* Some reverb settings act only on some types (UFX+ manual, 25.6), and are shown
 * only with those. A type this list does not know shows all of them. */
const REVERB_SPACE = [12], REVERB_ENVELOPE = [13, 14];
const REVERB_ROOMS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const fxType = (fx) => Math.round(Number(ctlValue(fx.select.addr)));
function fxKnobs(fx) {
  const type = fxType(fx);
  return fx.knobs.filter((k) => ctlHas(k.addr)
    && (!k.types || !(type >= 0 && type < fx.select.names.length) || k.types.includes(type)));
}
let fxTypesDrawn = "";
/* The reverb and echo rack. */
const FX_RACK = [
  {
    id: "reverb", title: "Reverb", enable: "/reverb/enable",
    select: { addr: "/reverb/type", names: REVERB_TYPES, cap: "type" },
    knobs: [
      { addr: "/reverb/predelay", min: 0, max: 999, step: 1, cap: "pre delay", unit: "ms" },
      { addr: "/reverb/roomscale", min: 0.5, max: 3, step: 0.01, cap: "room scale", types: REVERB_ROOMS },
      { addr: "/reverb/lowcut", min: 20, max: 500, step: 1, cap: "low cut", unit: "Hz" },
      { addr: "/reverb/highcut", min: 5000, max: 20000, step: 100, cap: "high cut", unit: "Hz" },
      { addr: "/reverb/highdamp", min: 5000, max: 20000, step: 100, cap: "damping", unit: "Hz", types: REVERB_SPACE },
      { addr: "/reverb/attack", min: 5, max: 400, step: 1, cap: "attack", unit: "ms", types: REVERB_ENVELOPE },
      { addr: "/reverb/hold", min: 5, max: 400, step: 1, cap: "hold", unit: "ms", types: REVERB_ENVELOPE },
      { addr: "/reverb/release", min: 5, max: 400, step: 1, cap: "release", unit: "ms", types: REVERB_ENVELOPE },
      { addr: "/reverb/time", min: 0.1, max: 4.9, step: 0.1, cap: "time", unit: "s", types: REVERB_SPACE },
      { addr: "/reverb/smooth", min: 0, max: 100, step: 1, cap: "smooth" },
      { addr: "/reverb/width", min: 0, max: 1, step: 0.01, cap: "width" },
      { addr: "/reverb/volume", min: -65, max: 6, step: 0.1, zero: 0, cap: "volume",
        unit: "dB", hue: "--neon-2" },
    ],
  },
  {
    id: "echo", title: "Echo", enable: "/echo/enable",
    select: { addr: "/echo/type", names: ECHO_TYPES, cap: "type" },
    knobs: [
      { addr: "/echo/delay", min: 0, max: 2, step: 0.01, cap: "delay", unit: "s" },
      { addr: "/echo/feedback", min: 0, max: 100, step: 1, cap: "feedback" },
      /* High cut is an enumeration, not a frequency: 0 Off, 1 16k, 2 12k,
       * 3 8k, 4 4k, 5 2k per the remote-protocol spec. Drawn as a knob it
       * would print "3" and mean 8 kHz, so it is a select. */
      { addr: "/echo/width", min: 0, max: 1, step: 0.01, cap: "width" },
      { addr: "/echo/volume", min: -65, max: 6, step: 0.1, zero: 0, cap: "volume",
        unit: "dB", hue: "--neon-2" },
    ],
    selects: [{ addr: "/echo/highcut", cap: "high cut", names: ECHO_HIGHCUT }],
  },
];
/* The FX rack lives in the rail, not in a pane of its own.
 *
 * Two asides side by side put the desk's controls in two columns with
 * a tall empty gutter under both, and nothing said which column held
 * what. TotalMix has one right-hand pane and a hide/show for the FX
 * section inside it, which is the same answer: one column, and the
 * part you are not using folds away. */
function fxRackMarkup() {
  fxTypesDrawn = FX_RACK.map(fxType).join();
  const cards = FX_RACK.filter((fx) => ctlHas(fx.enable)).map((fx) => {
    const knobs = fxKnobs(fx)
      .map((k) => knobMarkup({ ...k, size: "sm" }, ctlValue(k.addr))).join("");
    const selects = [fx.select, ...(fx.selects || [])]
      .filter((sel) => sel && ctlHas(sel.addr))
      .map((sel) => `<label class="fx-sel"><span>${esc(sel.cap)}</span>`
        + ctlSelect(sel.addr, "", sel.names) + `</label>`).join("");
    return `<section class="fx-card" data-on="${ctlOn(fx.enable) ? 1 : 0}">
      <header><button class="fx-power" data-ctl="${esc(fx.enable)}" data-ctl-kind="toggle"
        aria-pressed="${ctlOn(fx.enable)}"${state.canWrite ? "" : " disabled"}
        title="${esc(fx.title)} on or off">${ctlOn(fx.enable) ? "ON" : "OFF"}</button>
        <h4>${esc(fx.title)}</h4>${presetButton(fx.id, `/${fx.id}/loadpreset`)}</header>
      ${selects}<div class="fx-knobs">${knobs}</div></section>`;
  }).join("");
  return cards ? railBlock("FX", cards, "fx") : "";
}
/* The control rail: device, global switches, snapshots, groups and the
 * control room. All of it is addresses we already mirror and none of it
 * had a home. */
function renderMixRail() {
  const host = $("#mix-rail");
  if (!host) return;
  /* The generated blocks have their own container. The rail also holds
     the mixer's toolbar, which is written in index.html and must not be
     destroyed by an innerHTML write here - and the rail itself is never
     hidden now, because the toolbar is always wanted even on a desk that
     publishes no FX, snapshots or groups. */
  const slot = $("#mix-rail-blocks") || host;
  // What is reached for while mixing comes first, what is only read comes last.
  const blocks = [railGlobals(), railControlRoom(), railSnapshots(), railScenes(), railGroups(), railOwnGroups(),
    fxRackMarkup(), railDesk()].filter(Boolean).join("");
  slot.innerHTML = blocks;
  orderRailBlocks(slot);
  slot.hidden = !blocks;
  // The strips too: a group pressed here lights the M of its members.
  wireControlHost(host, () => { renderMixRail(); updateStripValues(); });
  if (host.dataset.gWired !== "1") {
    host.dataset.gWired = "1";
    wireRailOrder(host);
    wireChannelGroups(host);
    /* On input, not change: a colour picker streams while you drag
       through it, and watching the strips follow is the whole point. */
    host.addEventListener("input", (event) => {
      const el = event.target.closest("[data-gcolour]");
      if (!el) return;
      const i = Number(el.dataset.gcolour) - 1;
      const next = [...(meterOpts.groupColours || ["", "", "", ""])];
      next[i] = el.value;
      meterOpts.groupColours = next;
      applyGroupColours();
      saveMeterOpts();
    });
    host.addEventListener("change", async (event) => {
      const file = event.target.closest(".scene-open input")?.files?.[0];
      if (!file) return;
      try {
        const saved = await loadSceneFile(file);
        if (saved) notify(`Added ${saved.name}: ${saved.values} values`);
      } catch (err) { notify(`Scene: ${err.message}`, "error"); }
      loadScenes();
    });
    host.addEventListener("click", (event) => {
      if (event.target.closest("[data-history]")) { openHistory(); return; }
      const scene = event.target.closest("[data-scene-act]");
      if (scene) { sceneAction(scene.dataset.sceneAct, scene.dataset.scene); return; }
      const fold = event.target.closest("[data-railfold]");
      if (fold) { toggleRailBlock(fold.dataset.railfold); return; }
      if (!event.target.closest("[data-gcolour-reset]")) return;
      meterOpts.groupColours = ["", "", "", ""];
      applyGroupColours();
      saveMeterOpts();
      renderMixRail();
    });
  }
  /* The rail's blocks land after buildStrips has sized the strips, so
     the fit has to run again against the finished page. Without this
     the last measurement is of a layout the rail had not been added to,
     and the page kept a few pixels of scroll that nothing corrected. */
  for (const more of $$("[data-railmore]", slot)) {
    more.addEventListener("toggle", () => {
      const rest = meterOpts.railOpen.filter((id) => id !== more.dataset.railmore);
      meterOpts.railOpen = more.open ? [...rest, more.dataset.railmore] : rest;
      saveMeterOpts();
    });
  }
  fitMixerHeight();
}
/* Push the chosen group colours onto :root, so every mark that uses a
 * group hue - the M and S rings, the fader spine, the rail slots -
 * follows from one place. The CSS keeps the theme token as the
 * fallback, so an unset group needs no variable at all. */
function applyGroupColours() {
  const root = document.documentElement;
  (meterOpts.groupColours || []).forEach((hex, i) => {
    const name = `--group-${i + 1}`;
    if (hex) root.style.setProperty(name, hex);
    else root.style.removeProperty(name);
  });
}
/* The four pickers, under the groups grid. A native colour input is the
 * right control here: it is one click to a full picker, it is keyboard
 * and screen-reader accessible for free, and a hand-rolled swatch grid
 * would be a second colour UI to keep in step with the theme. */
function railGroupColours() {
  const row = [1, 2, 3, 4].map((n) => {
    const hex = (meterOpts.groupColours || [])[n - 1] || groupFallbackHex(n);
    return `<label class="gcolour" title="Colour for group ${n}">`
      + `<input type="color" data-gcolour="${n}" value="${esc(hex)}">`
      + `<span>${n}</span></label>`;
  }).join("");
  return `<div class="gcolours">${row}`
    + `<button class="rail-slot gcolour-reset" data-gcolour-reset="1"`
    + ` title="Back to the theme's colours">reset</button></div>`;
}
/* What a group's colour is before anyone picks one. Read from the live
 * theme rather than hard-coded, so the light theme's groups are the
 * light theme's colours. */
function groupFallbackHex(n) {
  /* The same token the stylesheet falls back to, so the picker's
     swatch and the mark on the strip cannot disagree. These were the
     meter ramp's own colours and are now the group hues. */
  const v = cssVar(`--group-def-${n}`, "#8888ff");
  return /^#[0-9a-f]{6}$/i.test(v) ? v : "#8888ff";
}
/* Write the rack's, rail's and open channel panel's values into the nodes
 * that are already there. Rebuilding them on a controls frame would be correct and
 * unusable: innerHTML replaces the knob under the pointer, which ends
 * the drag - the same fault the strips were fixed for. A control the
 * user is holding is skipped for the same reason. */
function updateRackAndRail() {
  if (state.view !== "mixer") { updateChannelSheet(); return; }   // done on going there
  const desk = $(".rail-desk");
  const facts = railDeskFacts();
  if (desk && desk.innerHTML !== facts) desk.innerHTML = facts;
  updateOwnGroups();
  // The group switches show which groups have members.
  if (!draggingControl && groupMembers() !== groupMembersDrawn) renderMixRail();
  // Another reverb type, chosen in TotalMix, has other controls.
  if (!draggingControl && $("#mix-rail .fx-card") && FX_RACK.map(fxType).join() !== fxTypesDrawn) renderMixRail();
  const panel = $(".chan-panel");
  for (const host of [$("#mix-rail"), panel]) {
    if (host && !host.hidden) updateControlNodes(host);
  }
  paintChannelCurves(panel);
  updateChannelSheet();
}
function updateControlNodes(host) {
  host.querySelectorAll("[data-mute-all]").forEach((el) => {
    const on = allMuted();
    el.dataset.on = on ? "1" : "0";
    setPressed(el, on);
  });
  host.querySelectorAll("[data-ctl][data-ctl-kind='toggle']").forEach((el) => {
    const on = ctlOn(el.dataset.ctl) ? "1" : "0";
    if (el.dataset.on !== on) el.dataset.on = on;
    /* in step with the class, or a screen reader reads the state the
       page had when it was built rather than the one on screen */
    setPressed(el, on === "1");
    const word = on === "1" ? "ON" : "OFF";
    const power = el.classList.contains("fx-power");
    if ((power || el.classList.contains("ctl-toggle")) && el.textContent !== word) el.textContent = word;
    if (power) el.closest(".fx-card").dataset.on = on;
  });
  host.querySelectorAll('input[data-ctl-kind="number"], input[data-ctl-kind="text"]').forEach((el) => {
    if (document.activeElement === el) return;
    const v = ctlValue(el.dataset.ctl);
    if (v !== null && v !== undefined && el.value !== String(v)) el.value = String(v);
  });
  host.querySelectorAll("[data-snap]").forEach((el) => {
    const mark = snapshotMark(el.dataset.ctl);
    if (el.dataset.snap !== mark) el.dataset.snap = mark;
  });
  host.querySelectorAll("[data-knob]").forEach((knob) => {
    const input = knob.querySelector("input");
    if (!input || document.activeElement === input) return;
    const v = ctlValue(knob.dataset.knob);
    if (v === null || v === undefined) return;
    if (Number(input.value) === Number(v)) return;
    input.value = String(v);
    knobSet(knob, Number(v), { step: Number(input.step) || 0.1, unit: knobUnitOf(knob) });
  });
  host.querySelectorAll("select[data-ctl]").forEach((sel) => {
    if (document.activeElement === sel) return;
    const v = ctlValue(sel.dataset.ctl);
    if (v === null || v === undefined) return;
    if (String(sel.value) !== String(Math.round(Number(v)))) {
      sel.value = String(Math.round(Number(v)));
    }
  });
}
/* A rail block folds, and each has its own header colour.
 *
 * TotalMix gives snapshots, groups, mixer layout and the recorder a
 * coloured header apiece and a caret that folds them, which is not
 * decoration: the rail is taller than the window on a small screen,
 * and the block you are not using is the one you want out of the way.
 * The fold state is per block in meterOpts, so a desk where nobody
 * touches the control room keeps it shut across reloads. */
function railBlockCR(body) { return railBlock("Control room", body, "cr"); }
function railBlock(title, body, hue) {
  if (!body) return "";
  const id = title.toLowerCase().replace(/[^a-z]+/g, "-");
  const shut = (meterOpts.railShut || []).includes(id);
  return `<section class="rail-block"${hue ? ` data-hue="${hue}"` : ""}`
    + ` data-shut="${shut ? 1 : 0}">`
    + `<h4><button class="rail-fold" data-railfold="${id}"`
    + ` aria-expanded="${shut ? "false" : "true"}"`
    + ` title="${esc(`${shut ? "Show" : "Hide"} ${title}. Drag to move, or Alt and an arrow key`)}">`
    + `<i aria-hidden="true">\u25be</i>${esc(title)}</button></h4>`
    + `<div class="rail-body">${body}</div></section>`;
}
function toggleRailBlock(id) {
  const shut = new Set(meterOpts.railShut || []);
  if (shut.has(id)) shut.delete(id); else shut.add(id);
  meterOpts.railShut = [...shut];
  saveMeterOpts();
  renderMixRail();
}
/* The desk's own state. RME's table gives no unit for the DSP figure. */
function railDeskFacts() {
  const parts = [];
  for (let i = 1; i <= 8; i += 1) {
    const mark = snapshotMark(`/snapshot/load/${i}`);
    if (mark) parts.push(["Snapshot", `${i}${snapshotName(i) && ` ${snapshotName(i)}`}${mark === "changed" ? ", changed since" : ""}`]);
  }
  if (ctlHas("/status/dsp")) parts.push(["DSP load", ctlValue("/status/dsp")]);
  const limit = state.status?.limits;
  if (limit?.enabled) parts.push(["Volume limit", `${limit.outputs_db} dB`]);
  return parts.map(([k, v]) => `<span>${esc(k)}</span><b>${esc(String(v))}</b>`).join("");
}
function railDesk() {
  const facts = railDeskFacts();
  return railBlock("Status", facts && `<div class="rail-desk">${facts}</div>`);
}
function railGlobals() {
  const rows = [
    ctlHas("/output/0/mute") && muteAllButton(),
    ctlHas("/globalmute") && railSwitch("/globalmute", "TM mute", GLOBAL_MUTE_IS),
    ctlHas("/globalsolo") && railSwitch("/globalsolo", "Solo", "Switch every solo that is set off, and on again"),
    ctlHas("/controlroom/dim") && railSwitch("/controlroom/dim", "Dim", "Dim the main out"),
  ].filter(Boolean).join("");
  /* These three came with TotalMix FX 2.1, so they wait until this one has
     answered a refresh. */
  const desk = tmStatus().full_refresh ? [
    railAction("/undo", "TM undo", "Undo the last change in TotalMix"),
    railAction("/redo", "TM redo", "Redo in TotalMix"),
    railAction("/sendall", "Refresh", "Read every setting from TotalMix again"),
    presetButton("layout", "/layout/load", "rail-sw"),
  ].join("") : "";
  return rows || desk ? railBlock("Whole desk", (rows ? `<div class="rail-switches">${rows}</div>` : "")
    + `<div class="rail-switches">${desk}<button class="rail-sw rail-history" data-history="1">Last changes</button></div>`) : "";
}
/* TotalMix's Global Mute is a master for the mutes that are set, so on a desk with none
 * it does nothing. Mute all is RMEdiy's own. */
const GLOBAL_MUTE_IS = "TotalMix's Global Mute: switches the mutes that are set off, and on again. It mutes nothing by itself";
const anyMuteSet = () => state.channels.some((ch) => ch.mute);
const allMuted = () => (tmStatus().muted_all || []).some((key) => state.channelsByKey.get(key)?.mute);
function muteAllButton() {
  const on = allMuted();
  return `<button class="rail-sw" data-mute-all="1" data-on="${on ? 1 : 0}" aria-pressed="${on}" title="Mute every output. Press again to bring back the ones it muted"${state.canWrite ? "" : " disabled"}>Mute all</button>`;
}
function pressMuteAll() {
  const on = !allMuted();
  return post("/api/totalmix/mute-all", { on }, "Mute all", newStep(on ? "Mute all" : "Mute all off")).catch(() => {});
}
function railAction(address, label, title, confirmText = "") {
  return `<button class="rail-sw" data-ctl="${esc(address)}" data-ctl-kind="action"`
    + (confirmText ? ` data-confirm="${esc(confirmText)}"` : "")
    + ` title="${esc(title)}"${state.canWrite ? "" : " disabled"}>${esc(label)}</button>`;
}
function railSwitch(address, label, title) {
  return `<button class="rail-sw" data-ctl="${esc(address)}" data-ctl-kind="toggle"`
    + ` data-on="${ctlOn(address) ? 1 : 0}" aria-pressed="${ctlOn(address)}"`
    + ` title="${esc(title)}"${state.canWrite ? "" : " disabled"}>${esc(label)}</button>`;
}
/* Scenes are kept by RMEdiy, not by TotalMix. Its snapshots leave out Room
 * EQ and cannot be stored over OSC. */
let scenes = null;   // null until the first answer
async function loadScenes() {
  try { scenes = (await request("/api/scenes")).scenes || []; } catch { scenes = scenes || []; }
  renderMixRail();
  const quick = $("#quick-scene");
  quick.hidden = !scenes.length;
  quick.innerHTML = `<option value="">Recall a scene</option>`
    + scenes.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
}
function railScenes() {
  if (scenes === null || !ctlHas("/output/0/volume")) return "";
  const lock = state.canWrite ? "" : " disabled";
  const rows = scenes.map((s) => {
    const mix = s.parts.includes("mix");
    const saved = new Date(s.saved).toLocaleString();
    return `<div class="scene-row"${s.id === "undo" ? ` data-undo="1"` : ""}>`
      + `<button class="rail-slot" data-scene-act="recall" data-scene="${esc(s.id)}"${lock}`
      + ` title="${esc(`${mix ? "Outputs and mix" : "Outputs"}, saved ${saved}`)}">`
      + `${esc(s.name)}${mix ? " <i>+mix</i>" : ""}</button>`
      + `<button class="rail-slot scene-del" data-scene-act="delete" data-scene="${esc(s.id)}"${lock}`
      + ` aria-label="${esc(`Delete ${s.name}`)}" title="Delete">\u00d7</button></div>`;
  }).join("");
  return railBlock("RMEdiy scenes", '<p class="hint">Kept by RMEdiy, with Room EQ. You see what changes first.</p>' + rows
    + `<div class="rail-grid"><button class="rail-slot" data-scene-act="save"${lock}`
    + ` title="Every output's level, mute, EQ, Room EQ, dynamics and delay">Save outputs</button>`
    + `<button class="rail-slot" data-scene-act="save-mix"${lock}`
    + ` title="The outputs and every send in the mix">Save + mix</button></div>`
    + `<label class="rail-slot scene-open" title="Add a scene that was saved as a file">From a file`
    + `<input type="file" accept=".json,application/json"${lock}></label>`, "scene");
}
async function sceneAction(act, id) {
  const scene = (scenes || []).find((s) => s.id === id);
  try {
    if (act === "save" || act === "save-mix") {
      const name = await askName("Name this scene");
      if (!name) return;
      const parts = act === "save-mix" ? ["outputs", "mix"] : ["outputs"];
      const saved = await request("/api/scenes", {
        method: "POST", body: JSON.stringify({ name, parts, submix: state.submix ?? undefined }),
      });
      notify(`Saved ${saved.name}: ${saved.values} values`);
    } else if (act === "recall" && scene) {
      await recallScene(scene);
    } else if (act === "delete" && scene) {
      if (!await askYes(`Delete the scene ${scene.name}?`, "Delete", { danger: true })) return;
      await request(`/api/scenes/${encodeURIComponent(id)}`, { method: "DELETE" });
    }
  } catch (err) { notify(`Scene: ${err.message}`, "error"); }
  await loadScenes();
}
function railSnapshots() {
  const slots = snapshotSlots("rail-slot", "Mix ");
  if (!slots) return "";
  const store = tmStatus().full_refresh
    ? railAction("/snapshot/save", "Store", "Store the desk in the active snapshot",
      "Overwrite the active TotalMix snapshot with the desk as it is now?") : "";
  return railBlock("TotalMix snapshots", `<p class="hint">Kept in TotalMix, without Room EQ. Loads at once.</p><div class="rail-grid">${slots}</div>`
    + (store ? `<div class="rail-switches">${store}</div>` : ""), "snap");
}
/* The four mute, solo and fader groups.
 *
 * /mutegroup/N, /sologroup/N and /fadergroup/N are the group's own switch.
 * TotalMix sends it when the button is pressed on the desk and takes it back
 * the same way, so the slot is a plain toggle on that address. Membership is
 * separate, in groupflags, and can only be edited in TotalMix. */
let groupMembersDrawn = "";
const groupMembers = () => ["mute", "solo", "fader"].flatMap((kind) => [1, 2, 3, 4].map((n) => groupMemberCount(kind, n))).join();
function railGroups() {
  groupMembersDrawn = groupMembers();
  const kinds = [["mutegroup", "mute", "mute"], ["sologroup", "solo", "solo"],
    ["fadergroup", "fader", "fader"]];
  if (!kinds.some(([k]) => ctlHas(`/${k}/1`))) return "";
  const head = `<div class="rail-grow rail-grow--head">`
    + kinds.map(([, , label]) => `<span>${label}</span>`).join("") + `</div>`;
  let body = "";
  for (let n = 1; n <= 4; n += 1) {
    body += `<div class="rail-grow">` + kinds.map(([kind, key, label]) => {
      const addr = `/${kind}/${n}`;
      if (!ctlHas(addr)) return `<span></span>`;
      /* Membership and engagement are two different things, and the
       * panel has to show both: a group can hold six channels and be
       * switched off. TotalMix draws it as an underline for "has
       * members" and a fill for "engaged"; so does this. */
      const members = groupMemberCount(key, n);
      const armed = ctlOn(addr);
      const title = `${label} group ${n} - `
        + (members ? `${members} channel${members === 1 ? "" : "s"}` : "no members")
        + (armed ? ", on" : ", off");
      return `<button class="rail-slot" data-ctl="${esc(addr)}" data-ctl-kind="toggle"`
        + ` data-on="${armed ? 1 : 0}" aria-pressed="${armed}" data-g="${n}"`
        + ` data-members="${members ? 1 : 0}" title="${esc(title)}">`
        + `${label === "fader" ? n : label[0].toUpperCase() + n}`
        + (members ? `<i>${members}</i>` : "") + `</button>`;
    }).join("") + `</div>`;
  }
  return railBlock("Groups", head + body + railGroupColours(), "group");
}
const ROOM_LEVELS = [
  { addr: "/controlroom/dimreduction", min: -60, max: 0, step: 0.5, zero: 0, cap: "dim", name: "Dim amount", unit: "dB" },
  { addr: "/controlroom/recallvolume", min: -60, max: 6, step: 0.5, zero: 0, cap: "recall", name: "Recall volume", unit: "dB" },
  { addr: "/controlroom/extingain", min: -60, max: 6, step: 0.5, zero: 0, cap: "ext in", name: "External in gain", unit: "dB" },
];
/* The control room: its switches, trims and assignments. */
function railControlRoom() {
  const sw = [
    ["/controlroom/mainmono", "Mono"], ["/controlroom/speakerb", "Spk B"],
    ["/controlroom/linkab", "Link A/B"], ["/controlroom/mutefx", "Mute FX"],
    ["/controlroom/talkback", "Talk"], ["/controlroom/externalin", "Ext in"],
  ].filter(([a]) => ctlHas(a)).map(([a, l]) => railSwitch(a, l, l)).join("")
    + (ctlHas("/controlroom/recallvolume") && tmStatus().full_refresh
      ? railAction("/controlroom/recall", "Recall", "Set the main out to the recall volume") : "");
  const knobs = ROOM_LEVELS.filter((k) => ctlHas(k.addr))
    .map((k) => knobMarkup({ ...k, size: "sm" }, ctlValue(k.addr))).join("");
  const rows = ROOM_ASSIGN.map(ctlChannel).join("");
  const body = (sw ? `<div class="rail-switches">${sw}</div>` : "")
    + (knobs ? `<div class="rail-knobs">${knobs}</div>` : "")
    + (rows ? `<details class="rail-more" data-railmore="assign"${meterOpts.railOpen.includes("assign") ? " open" : ""}>`
      + `<summary>Assignments</summary>${rows}</details>` : "");
  return railBlockCR(body);
}
