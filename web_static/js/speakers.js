/* Speaker sets: one of several pairs, or of whole surround systems, plays.
 *
 * The sets and the switching are the server's (speakers.go). What a set is doing
 * is read here from its outputs, so a mute pressed in TotalMix shows at once. The
 * Overview and the dashboard card are the same panel. */
let speakerView = { sets: [], match: false, dim_db: 20, selected: "", dim: null };
function setSpeakers(view) {
  speakerView = { ...speakerView, ...(view || {}), sets: view?.sets || [] };
  overviewMonitor.update();
}
const speakerSet = (id = speakerView.selected) => speakerView.sets.find((s) => s.id === id);
const speakerIsSub = (sp) => sp.role === "LFE";
/* One output of either device: its name, level in dB and mute, or undefined where
 * it does not report. */
function speakerReading(target) {
  if (target.startsWith("adi:")) {
    const address = Number(target.slice(4));
    const params = state.adiModel?.params?.[address] || [];
    const online = state.status?.adi?.status_loaded && (state.devices || []).some((d) => d.kind === "adi2" && d.online);
    const read = (name) => { const p = params.find((o) => o.name === name); return online && p ? displayValue(p) : undefined; };
    const section = state.adiModel?.sections?.find((s) => s.address === address);
    return { name: `ADI-2 ${section?.name || ""}`.trim(), level: read("Volume"), mute: read("Mute"), min: -114.5 };
  }
  const ch = state.channelsByKey.get(target.slice(3));
  const online = ch && state.status?.totalmix?.online;
  return { name: ch?.name || "Not connected", level: online ? ch.level : undefined, mute: online ? ch.mute : undefined, min: MIN_DB };
}
/* What a set's outputs add up to. */
function speakerState(set) {
  const main = set.speakers.filter((sp) => !speakerIsSub(sp));
  const heard = (main.length ? main : set.speakers).map((sp) => ({ sp, ...speakerReading(sp.target) }));
  const lead = heard[0];
  const known = heard.every((o) => o.mute !== undefined);
  const open = heard.filter((o) => !o.mute).length;
  const subs = set.speakers.filter(speakerIsSub).map((sp) => speakerReading(sp.target));
  const own = new Set(set.speakers.map((sp) => sp.target));
  const also = speakerView.sets.filter((o) => o.id !== set.id && o.speakers.some((sp) =>
    !own.has(sp.target) && speakerReading(sp.target).mute === false && !speakerIsSub(sp)));
  const after = speakerView.dim?.set === set.id ? speakerView.dim.after : null;
  return {
    level: lead.level === undefined ? undefined : lead.level - lead.sp.trim,
    says: !known ? "not reporting" : !open ? "muted" : open < heard.length ? "partly muted" : also.length ? `${also[0].name} is open too` : "playing",
    playing: known && open === heard.length && !also.length, muted: known && !open,
    sub: subs.length ? subs.some((o) => o.mute === false) : null,
    dimmed: Boolean(after) && heard.every((o) => Math.abs(o.level - after[o.sp.target]) <= 0.3),
  };
}
function speakerNames(set) {
  const names = set.speakers.map((sp) => speakerReading(sp.target).name);
  return names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(", ");
}

/* Where a set's outputs stand apart from its trims. The next change of the listening level
 * would move them by different amounts, which a fader group that is on does not let happen. */
function speakersApart(set) {
  const all = set.speakers.map((sp) => ({ sp, ...speakerReading(sp.target) })).filter((o) => o.level !== undefined);
  const lead = all.find((o) => !speakerIsSub(o.sp)) || all[0];
  if (!lead || all.length < set.speakers.length) return null;
  const base = lead.level - lead.sp.trim;
  const moves = all.map((o) => ({ ...o, by: Math.max(base + o.sp.trim, o.min) - o.level })).filter((o) => Math.abs(o.by) > 0.3);
  if (!moves.length) return null;
  const groups = new Map();
  for (const o of all) {
    const ch = o.sp.target.startsWith("ch:") && state.channelsByKey.get(o.sp.target.slice(3));
    for (const n of ch ? faderGroupsOf(ch) : []) if (n === 0 || faderGroupArmed(n)) groups.set(n, [...(groups.get(n) || []), moves.find((m) => m.sp === o.sp)?.by || 0]);
  }
  const tied = [...groups].filter(([, by]) => Math.max(...by) - Math.min(...by) > 0.3).map(([n]) => n).sort();
  return { base, all, moves, tied };
}
const speakerMoves = (moves) => moves.map((o) => `${o.name} ${signedText(o.by)} dB`).join(", ");
function speakersApartText({ moves, tied }) {
  const why = "Its levels do not match its trims";
  if (tied.includes(0)) return `${why}, and a free fader group in TotalMix ties them. Release that group there.`;
  if (tied.length) return `${why}, and fader group ${tied.join(" and ")} ties them, so the level cannot be changed.`;
  return `${why}. Changing the level moves ${moves[0].name} by ${signedText(moves[0].by)} dB${moves.length > 1 ? `, and ${moves.length - 1} more` : ""}.`;
}
/* What can be done about it. */
async function settleSpeakers(what) {
  const set = speakerSet(), apart = set && speakersApart(set);
  if (!apart || !state.canWrite) return;
  if (what === "keep") {
    const trims = new Map(apart.all.map((o) => [o.sp.target, clamp(Math.round((o.level - apart.base) * 10) / 10, -40, 12)]));
    const sets = speakerView.sets.map((s) => (s === set ? { ...s, speakers: s.speakers.map((sp) => ({ ...sp, trim: trims.get(sp.target) })) } : s));
    try {
      setSpeakers(await request("/api/speakers", { method: "PUT", body: JSON.stringify({ sets, match: speakerView.match, dim_db: speakerView.dim_db }) }));
      notify(`The present balance is now the trims of ${set.name}. No level was changed.`);
    } catch (err) { notify(`Not saved: ${err.message}`, "error"); }
  } else if (what === "trims") {
    if (await askYes(`Apply the trims of ${set.name}?`, "Apply", { note: `This changes: ${speakerMoves(apart.moves)}.`, danger: apart.moves.some((o) => o.by > LARGE_RISE_DB) })) {
      post(SPEAKER_ACT, { set: set.id, level: apart.base, confirm: true }, set.name, newStep(`${set.name} trims`)).catch(() => {});
    }
  } else if (what === "group") {
    const groups = apart.tied.filter(Boolean);
    if (!await askYes(`Turn fader group ${groups.join(" and ")} off?`, "Turn off", { danger: true,
      note: `No level changes now. Its faders then move on their own, until you turn it on again in the mixer. Applying the trims would change: ${speakerMoves(apart.moves)}.` })) return;
    const step = newStep(`Fader group ${groups.join(" and ")} off`);
    for (const n of groups) sendControl(`/fadergroup/${n}`, 0, undefined, step);
  }
}

const SPEAKER_ACT = "/api/speakers/act";
let speakerAsked = null;
/* The set that was pressed last, until it plays: "busy", "ask" or "failed". */
let speakerSwitch = null;
const SWITCH_SAYS = { busy: "switching…", ask: "press again to confirm", failed: "not switched, try again" };
function speakerSwitching(id, now = performance.now()) {
  if (speakerSwitch?.step === "ask" && now - speakerSwitch.at >= 4000) speakerSwitch = null;
  return speakerSwitch?.id === id ? speakerSwitch.step : "";
}
async function chooseSpeakers(id, now = performance.now()) {
  const set = speakerSet(id);
  if (!set || !state.canWrite || speakerSwitch?.step === "busy") return;
  const confirm = speakerAsked?.id === id && now - speakerAsked.at < 4000;
  speakerAsked = null;
  speakerSwitch = { id, step: "busy", at: now };
  let step = null;
  try {
    const done = await request(SPEAKER_ACT, { method: "POST", step: newStep(`Speakers ${set.name}`),
      body: JSON.stringify({ select: true, set: id, confirm }) });
    if (done?.ok === false) {
      speakerAsked = { id, at: performance.now() };
      step = "ask";
      notify(`${set.name} would be ${Math.round(done.rise)} dB louder than it was. Press again to confirm.`);
    } else if (done?.note) notify(done.note);
  } catch (err) { step = "failed"; notify(`${set.name}: ${err.message}`, "error"); }
  speakerSwitch = step && { id, step, at: performance.now() };
}
/* A drag is many writes to several outputs, so it carries its own undo step. */
let speakerDrag = { step: null, at: -Infinity };
function sendSpeakerLevel(level, now = performance.now()) {
  if (!state.canWrite || !speakerSet()) return;
  if (now - speakerDrag.at > 1000) speakerDrag.step = newStep(`${speakerSet().name} level`);
  speakerDrag.at = now;
  // `value` is what the page shows until the outputs report it.
  queueWrite("speakers:level", SPEAKER_ACT, { set: speakerView.selected, level, value: level }, "Speakers", 40, speakerDrag.step);
}
function pressSpeakers(what) {
  const set = speakerSet();
  if (!set) return;
  const now = speakerState(set);
  if (what === "ref") {
    if (riseAllowed(`speakers:${set.id}`, now.level, set.ref)) sendSpeakerLevel(set.ref);
    return;
  }
  const on = { mute: now.muted, dim: now.dimmed, sub: now.sub }[what];
  const label = { mute: "mute", dim: "dim", sub: "subwoofer" }[what];
  post(SPEAKER_ACT, { set: set.id, [what]: !on }, set.name, newStep(`${set.name} ${label}`)).catch(() => {});
}

function speakerPanelMarkup() {
  const set = speakerSet();
  const lock = state.canWrite ? "" : " disabled";
  const key = (what, label, title) => `<button class="chip" data-spk-key="${what}" aria-pressed="false" title="${esc(title)}"${lock}>${label}</button>`;
  return `<div class="spk-sets" role="group" aria-label="Speaker set">${speakerView.sets.map((s) =>
    `<button class="spk-set" data-spk="${esc(s.id)}" aria-pressed="${s === set}"${lock}><b>${esc(s.name)}</b><span></span></button>`).join("")}</div>`
    + (set ? `<div class="spk-level"><div class="monitor-dial">${knobMarkup({ addr: "speakers", cap: `${set.name} listening level`, min: MIN_DB, max: MAX_DB, step: 0.5 }, MIN_DB)}</div>`
      + `<div class="big-readout"><span>--</span><small>dB</small></div></div>`
      + `<div class="spk-apart" role="status" hidden><p></p><button type="button" class="chip" data-spk-settle="keep" title="Save the present differences as this set's trims. No level changes."${lock}>Keep this balance</button>`
      + `<button type="button" class="chip" data-spk-settle="trims" title="Move the outputs to where the trims put them"${lock}>Apply the trims…</button>`
      + `<button type="button" class="chip" data-spk-settle="group"${lock}></button></div>`
      + `<div class="monitor-buttons spk-keys">${key("mute", "Mute", "Mute this set")}`
      + key("dim", "Dim", `Lower this set by ${speakerView.dim_db} dB`)
      + (set.speakers.some(speakerIsSub) ? key("sub", "Sub", "The subwoofer of this set") : "")
      + (set.ref != null ? `<button class="chip" data-spk-key="ref" title="Go to the reference level"${lock}>Ref ${formatDB(set.ref)}</button>` : "")
      + "</div>" : `<p class="hint">Choose the speakers that are playing. The outputs of the other sets are muted.</p>`);
}
/* Puts the panel into a host and gives back what brings it up to date. */
function mountSpeakers(host, empty = "") {
  let shape = null;
  host.addEventListener("click", (event) => {
    const button = event.target.closest("[data-spk], [data-spk-key], [data-spk-settle]");
    if (button?.dataset.spk) chooseSpeakers(button.dataset.spk);
    else if (button?.dataset.spkSettle) settleSpeakers(button.dataset.spkSettle);
    else if (button) pressSpeakers(button.dataset.spkKey);
    else if (event.target.closest(".big-readout > span")) {
      const id = speakerView.selected;
      typeLevel($(".big-readout > span", host), { label: "Listening level", key: `speakers:${id}`, min: MIN_DB, max: MAX_DB,
        now: () => (id === speakerView.selected ? speakerState(speakerSet()).level ?? null : null), apply: sendSpeakerLevel });
    }
  });
  host.addEventListener("input", (event) => {
    if (event.target.matches(".monitor-dial input")) sendSpeakerLevel(Number(event.target.value));
  });
  return () => {
    const next = speakerView.sets.length ? JSON.stringify([speakerView.sets, speakerView.selected, speakerView.dim_db, state.canWrite]) : "";
    if (next !== shape && !(shape && typingOpen())) {
      shape = next;
      host.innerHTML = next ? speakerPanelMarkup() : empty;
      if (next) wireDragOnly(host);
    }
    if (!next) return;
    for (const button of $$("[data-spk]", host)) {
      const set = speakerSet(button.dataset.spk);
      const now = speakerState(set);
      const chosen = set.id === speakerView.selected, step = speakerSwitching(set.id);
      button.dataset.step = step;
      button.setAttribute("aria-busy", String(step === "busy"));
      button.dataset.playing = now.playing && chosen ? "1" : "0";
      setText($("span", button), SWITCH_SAYS[step] || (chosen ? now.says : speakerNames(set)));
      button.title = speakerNames(set);
    }
    const set = speakerSet();
    if (!set) return;
    const now = speakerState(set);
    const level = state.pending.get("speakers:level") ?? now.level;
    // While a drag is under way the outputs are not where they are going.
    const apart = state.pending.has("speakers:level") || performance.now() - speakerDrag.at < 1500 ? null : speakersApart(set);
    const box = $(".spk-apart", host);
    setHidden(box, !apart);
    if (apart) {
      const off = apart.tied.filter(Boolean);
      setText($("p", box), speakersApartText(apart));
      setHidden($('[data-spk-settle="trims"]', box), apart.tied.length > 0);
      setHidden($('[data-spk-settle="group"]', box), !off.length);
      setText($('[data-spk-settle="group"]', box), `Turn group ${off.join(" and ")} off…`);
    }
    const input = $(".monitor-dial input", host);
    input.disabled = !state.canWrite || level === undefined;
    setText($(".big-readout > span", host), level === undefined ? "--" : level < MIN_DB ? "−∞" : level.toFixed(1));
    knobSet($(".knob", host), level ?? MIN_DB);
    if (!draggingControl && level !== undefined && Number(input.value) !== level) input.value = level;
    for (const [what, on] of [["mute", now.muted], ["dim", now.dimmed], ["sub", now.sub]]) setPressed($(`[data-spk-key="${what}"]`, host), Boolean(on));
  };
}

/* The Overview's panel. It is there once a set exists. */
let paintSpeakerBar = () => {};
function wireSpeakers() {
  const bar = $("#speaker-bar");
  const update = mountSpeakers($("#speaker-panel"));
  const follow = $("#speaker-follow");
  paintSpeakerBar = () => {
    setHidden(bar, !speakerView.sets.length);
    setHidden($("#speaker-start"), Boolean(speakerView.sets.length));
    setPressed(follow, overviewMonitor.following());
    if (!bar.hidden) update();
  };
  follow.addEventListener("click", () => overviewMonitor.follow(!overviewMonitor.following()));
  for (const button of $$("[data-speaker-edit]")) button.addEventListener("click", openSpeakerEditor);
}
