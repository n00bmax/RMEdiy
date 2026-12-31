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

const SPEAKER_ACT = "/api/speakers/act";
let speakerAsked = null;
async function chooseSpeakers(id, now = performance.now()) {
  const set = speakerSet(id);
  if (!set || !state.canWrite) return;
  const confirm = speakerAsked?.id === id && now - speakerAsked.at < 4000;
  speakerAsked = null;
  try {
    const done = await request(SPEAKER_ACT, { method: "POST", step: newStep(`Speakers ${set.name}`),
      body: JSON.stringify({ select: true, set: id, confirm }) });
    if (done?.ok === false) {
      speakerAsked = { id, at: performance.now() };
      notify(`${set.name} would be ${Math.round(done.rise)} dB louder than it was. Press again to confirm.`);
    } else if (done?.note) notify(done.note);
  } catch (err) { notify(`${set.name}: ${err.message}`, "error"); }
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
    const button = event.target.closest("[data-spk], [data-spk-key]");
    if (button?.dataset.spk) chooseSpeakers(button.dataset.spk);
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
      const chosen = set.id === speakerView.selected;
      button.dataset.playing = now.playing && chosen ? "1" : "0";
      setText($("span", button), chosen ? now.says : speakerNames(set));
      button.title = speakerNames(set);
    }
    const set = speakerSet();
    if (!set) return;
    const now = speakerState(set);
    const level = state.pending.get("speakers:level") ?? now.level;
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
