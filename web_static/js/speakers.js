/* Speaker sets: one of several pairs, or of whole surround systems, plays.
 *
 * The sets and the switching are the server's (speakers.go). What a set is doing
 * is read here from its outputs, so a mute pressed in TotalMix shows at once. The
 * Overview and the dashboard card are the same panel. */
let speakerView = { sets: [], match: false, dim_db: 20, selected: "", dim: null };
function setSpeakers(view) {
  const was = speakerView.selected;
  speakerView = { ...speakerView, ...(view || {}), sets: view?.sets || [] };
  if (was !== speakerView.selected) followDue = true;
  settleFollow();
  overviewMonitor.update();
}
/* The mixer shows the mix of the chosen speakers, when it is set to follow them. */
let followDue = false;
/* Once for each choice of a set, as soon as the routing is known too. What is picked in
 * the mixer afterwards stays. */
function settleFollow() {
  if (!followDue || !speakerSet() || !state.sends?.length) return;
  followDue = false;
  followSpeakers();
}
function followSpeakers() {
  const list = speakerSet()?.speakers || [];
  const main = (list.find((sp) => !speakerIsSub(sp)) || list[0])?.target.match(/^ch:out\/(\d+)$/);
  if (meterOpts.mixerFollows && main && state.sends?.some((s) => s.destination === Number(main[1]))) selectSubmix(Number(main[1]));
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
/* The output the listening level is read from: the first that is on. One at its lowest
 * level is off. The server reads it the same way (leadAt in speaker_balance.go). */
const speakerFloor = (set) => Math.min(MIN_DB, ...set.speakers.map((sp) => speakerReading(sp.target).min ?? MIN_DB));
const speakerIsOff = (o) => o.level !== undefined && o.level <= o.min + 0.01;
const speakerLead = (set, all) => {
  const on = all.filter((o) => o.level !== undefined && !speakerIsOff(o));
  return on.find((o) => !speakerIsSub(o.sp)) || on[0] || all.find((o) => !speakerIsSub(o.sp)) || all[0];
};
/* What a set's outputs add up to. */
function speakerState(set) {
  const main = set.speakers.filter((sp) => !speakerIsSub(sp));
  const heard = (main.length ? main : set.speakers).map((sp) => ({ sp, ...speakerReading(sp.target) }));
  const lead = speakerLead(set, set.speakers.map((sp) => ({ sp, ...speakerReading(sp.target) })));
  const known = heard.every((o) => o.mute !== undefined);
  const open = heard.filter((o) => !o.mute).length;
  const subs = set.speakers.filter(speakerIsSub).map((sp) => speakerReading(sp.target));
  const own = new Set(set.speakers.map((sp) => sp.target));
  const also = speakerView.sets.filter((o) => o.id !== set.id && o.speakers.some((sp) =>
    !own.has(sp.target) && speakerReading(sp.target).mute === false && !speakerIsSub(sp)));
  const after = speakerView.dim?.set === set.id ? speakerView.dim.after : null;
  return {
    off: speakerIsOff(lead), min: speakerFloor(set),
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

/* The fader groups that are on and hold outputs of a set, with those outputs. */
function speakerGroups(set) {
  const groups = new Map();
  for (const { target } of set.speakers) {
    const ch = target.startsWith("ch:") && state.channelsByKey.get(target.slice(3));
    for (const n of ch ? faderGroupsOf(ch) : []) if (n === 0 || faderGroupArmed(n)) groups.set(n, [...(groups.get(n) || []), target]);
  }
  return groups;
}
/* Every output of a set as it is and as the saved trims would have it at this level.
 * `apart` are those that differ. The level itself moves all alike and needs no trims.
 * `plan` is the server's own answer, which also knows the outputs' limits.
 * `tied` are the groups that would not let the trims be put back. */
function speakerTrims(set, plan = null) {
  const all = set.speakers.map((sp) => ({ sp, ...speakerReading(sp.target) }));
  if (all.some((o) => o.level === undefined)) return null;
  const lead = speakerLead(set, all), base = lead.level - lead.sp.trim;
  const top = Math.min(base, ...all.map((o) => MAX_DB - o.sp.trim));   // all stay below it together
  const rows = all.map((o) => { const to = plan?.get(o.sp.target) ?? Math.max(top + o.sp.trim, o.min), by = to - o.level; return { ...o, to, by: Math.abs(by) > 0.3 ? by : 0 }; });
  const apart = rows.filter((o) => o.by);
  const by = new Map(rows.map((o) => [o.sp.target, o.by]));
  const tied = [...speakerGroups(set)].filter(([, list]) => {
    const moves = list.map((t) => by.get(t));
    return Math.max(...moves) - Math.min(...moves) > 0.3;
  }).map(([n]) => n).sort();
  return { base, rows, apart, tied };
}
const groupsText = (list) => list.map((n) => (n ? `Group ${n}` : "Free group")).join(", ");

/* The window that compares the outputs with the saved trims. */
function trimsMarkup(set, plan = null) {
  const now = speakerTrims(set, plan);
  if (!now) return '<p class="hint">Not every output is reporting now.</p>';
  const lock = state.canWrite ? "" : " disabled";
  const { rows, apart, tied } = now;
  const own = tied.filter(Boolean);
  return `<p class="hint">Volume moves all speakers together and keeps this balance. The saved trims are used when you restore them${speakerView.match ? ", and when you switch sets, because Same listening level on every set is on" : ""}.</p>`
    + `<div class="trim-scroll"><table class="trim-rows"><thead><tr><th scope="col">Output</th><th scope="col">Now</th><th scope="col">With trims</th><th scope="col">Change</th></tr></thead><tbody>`
    + rows.map((o) => `<tr data-apart="${o.by ? 1 : 0}"><th scope="row">${esc(o.name)}</th><td>${formatDB(o.level)}</td><td>${formatDB(o.to)}</td><td>${o.by ? signedText(o.by) : "same"}</td></tr>`).join("")
    + "</tbody></table></div>"
    + (tied.length && apart.length ? `<p class="trim-tied">${groupsText(tied)} moves these outputs together, so the trims cannot be restored while it is on.${own.length < tied.length ? " Release the free group in TotalMix." : ""}</p>` : "")
    + (apart.length ? `<div class="trim-acts"><button type="button" class="chip" data-trims="keep" title="Make this balance the saved trims. No level changes."${lock}>Save this balance</button>`
      + (own.length ? `<button type="button" class="chip" data-trims="group"${lock}>Turn ${groupsText(own).toLowerCase()} off…</button>` : "")
      + `<button type="button" class="chip" data-trims="restore"${lock || (tied.length ? " disabled" : "")}>Restore saved trims…</button></div>`
      : '<p class="trim-same">The outputs stand where the trims put them.</p>');
}
/* Where the server would put each output. Asked again when a level has moved. */
let trimPlan = { set: "", levels: "", to: null, busy: false };
const trimLevels = (set) => set.speakers.map((sp) => `${sp.target} ${speakerReading(sp.target).level} ${sp.trim}`).join();
async function askTrimPlan(set) {
  const levels = trimLevels(set);
  const answer = await request("/api/speakers/trims");
  if (answer.set !== set.id) throw new Error("another set was chosen");
  return { set: set.id, levels, to: new Map(answer.outputs.map((o) => [o.target, o.to])), busy: false };
}
function planFor(set) {
  if (trimPlan.set === set.id && trimPlan.levels === trimLevels(set)) return trimPlan.to;
  if (!trimPlan.busy) {
    const levels = trimLevels(set);
    trimPlan.busy = true;
    askTrimPlan(set).then((plan) => { trimPlan = plan; }, () => { trimPlan = { set: set.id, levels, to: null, busy: false }; });
  }
  return null;
}
let trimsShown = "";
function paintTrims() {
  const sheet = $("#trims-sheet"), set = speakerSet();
  if (!sheet.open) return;
  if (!set) { sheet.close(); return; }
  const next = trimsMarkup(set, planFor(set));
  if (next === trimsShown) return;
  // The table follows the levels. A button that has the focus gets it back.
  const had = document.activeElement?.dataset?.trims;
  trimsShown = next;
  $("#trims-title").textContent = `${set.name}: trims`;
  $("#trims-body").innerHTML = next;
  if (had) $(`[data-trims="${had}"]`, sheet)?.focus();
}
function openTrims() {
  trimsShown = "";
  $("#trims-sheet").showModal();
  paintTrims();
}
/* The present balance as trims, and the outputs it cannot be saved for. */
const TRIM_LOW = -40, TRIM_HIGH = 12;     // what the server takes
function balanceTrims(now) {
  const trims = new Map(), left = [];
  for (const o of now.rows) {
    const trim = Math.round((o.level - now.base) * 10) / 10;
    if (speakerIsOff(o)) left.push(`${o.name} (off)`);
    else if (trim < TRIM_LOW || trim > TRIM_HIGH) left.push(`${o.name} (${signedText(trim)} dB, a trim goes from ${TRIM_LOW} to +${TRIM_HIGH})`);
    else trims.set(o.sp.target, trim);
  }
  return { trims, left };
}
async function settleSpeakers(what) {
  const set = speakerSet();
  if (!set || !state.canWrite) return;
  let plan = null;
  if (what !== "keep") {
    try { plan = (await askTrimPlan(set)).to; } catch (err) { notify(`${set.name}: ${err.message}`, "error"); return; }
  }
  const now = speakerTrims(set, plan);
  if (!now?.apart.length) return;
  const changes = now.apart.map((o) => `${o.name} ${signedText(o.by)} dB`).join(", ");
  if (what === "keep") {
    const { trims, left } = balanceTrims(now);
    const note = left.length ? `Not saved for ${left.join(", ")}: the old trim stays there. The others are replaced. No level changes.` : "It replaces the saved trims. No level changes.";
    if (!trims.size) { notify(`Nothing to save: ${left.join(", ")}.`, "error"); return; }
    if (!await askYes(`Save this balance for ${set.name}?`, left.length ? "Save the others" : "Save", { note, danger: left.length > 0 })) return;
    const sets = speakerView.sets.map((s) => (s.id === set.id ? { ...s, speakers: s.speakers.map((sp) => ({ ...sp, trim: trims.get(sp.target) ?? sp.trim })) } : s));
    try {
      setSpeakers(await request("/api/speakers", { method: "PUT", body: JSON.stringify({ sets, match: speakerView.match, dim_db: speakerView.dim_db }) }));
      notify(`The present balance is now the trims of ${set.name}. No level was changed.`);
    } catch (err) { notify(`Not saved: ${err.message}`, "error"); }
  } else if (what === "restore") {
    if (await askYes(`Restore the trims of ${set.name}?`, "Restore", { note: `This changes: ${changes}.`, danger: now.apart.some((o) => o.by > LARGE_RISE_DB) })) {
      post(SPEAKER_ACT, { set: set.id, trims: true, confirm: true, plan: Object.fromEntries(plan) }, set.name, newStep(`${set.name} trims`)).catch(() => {});
    }
  } else if (what === "group") {
    const groups = now.tied.filter(Boolean), names = groupsText(groups).toLowerCase();
    if (!await askYes(`Turn ${names} off?`, "Turn off", { danger: true,
      note: `No level changes now. Its faders then move on their own, until you turn it on again in the mixer. Restoring the trims would change: ${changes}.` })) return;
    const step = newStep(`Fader ${names} off`);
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

/* A set's own colour, a display choice kept in this browser. */
const speakerColour = (id) => meterOpts.speakerColours[id] || "";
const spkStyle = (id) => (speakerColour(id) ? ` style="--dial:${esc(speakerColour(id))}"` : "");
function setSpeakerColour(id, colour) {
  const all = { ...meterOpts.speakerColours };
  if (colour) all[id] = colour; else delete all[id];
  meterOpts.speakerColours = all;
  saveMeterOpts();
}
const spkColourMarkup = (set) => `<details class="spk-colour"><summary class="chip" title="The colour of ${esc(set.name)}"><em></em>Colour</summary>`
  + `<div>${swatchesMarkup(speakerColour(set.id), "Colour of this speaker set")}<button type="button" class="chip" data-spk-plain${speakerColour(set.id) ? "" : " disabled"}>Use the theme's colour</button></div></details>`;
/* What each speaker of the chosen set gets now, in the room a wide bar has left. */
function speakerLevels(set) {
  return set.speakers.flatMap((sp) => {
    const ch = state.channelsByKey.get(sp.target.slice(3)), now = speakerReading(sp.target);
    const keys = ch ? stripKeys(ch) : [null], role = sp.role || now.name;
    // A stereo output plays two speakers, and its role is that of the left one.
    return keys.map((key, i) => {
      const level = (key && levelNow(key)) ?? NO_LEVEL;
      return { role: i ? role.replace(/L$/, "R") : role, level, says: now.mute ? "muted" : level > NO_LEVEL ? formatLevel(level) : "--" };
    });
  });
}
function paintSpeakerLevels(host, set) {
  const box = $(".spk-levels", host), sets = speakerView.sets.length;
  // Only what the sets, the knob and the keys leave, so that these stay on one line.
  const left = hostWidth({ parentElement: host }, 0) - Math.min(sets, 3) * 340 - 850;
  const room = meterOpts.extraFigures !== "off" && left >= 260;
  setHidden(box, !room);
  host.style.setProperty("--sets", sets);
  host.style.setProperty("--spk-room", `${Math.min(560, left)}px`);
  if (!room) return;
  const list = speakerLevels(set), shape = list.map((sp) => sp.role).join();
  if (box.dataset.shape !== shape) {
    box.dataset.shape = shape;
    box.innerHTML = list.map((sp) => `<div><b>${esc(sp.role)}</b><i></i><span></span></div>`).join("");
  }
  [...box.children].forEach((row, i) => {
    row.style.setProperty("--level", `${meterPercent(list[i].level, 60).toFixed(1)}%`);
    setText(row.lastElementChild, list[i].says);
  });
}
function speakerPanelMarkup() {
  const set = speakerSet();
  const lock = state.canWrite ? "" : " disabled";
  const key = (what, label, title) => `<button class="chip" data-spk-key="${what}" aria-pressed="false" title="${esc(title)}"${lock}>${label}</button>`;
  return `<div class="spk-sets" role="group" aria-label="Speaker set">${speakerView.sets.map((s) =>
    `<button class="spk-set" data-spk="${esc(s.id)}" aria-pressed="${s === set}"${spkStyle(s.id)}${lock}><b>${esc(s.name)}</b><span></span></button>`).join("")}</div>${set ? '<div class="spk-levels" hidden></div>' : ""}`
    + (set ? `<div class="spk-level"><div class="monitor-dial">${knobMarkup({ addr: "speakers", cap: `${set.name} listening level`, min: speakerFloor(set), max: MAX_DB, step: 0.5 }, speakerFloor(set))}</div>`
      + `<div class="big-readout"><span>--</span><small>dB</small></div></div>`
      + `<div class="spk-note"><span class="spk-link" hidden></span><button type="button" class="spk-review" data-spk-trims hidden></button></div>`
      + `<div class="monitor-buttons spk-keys">${key("mute", "Mute", "Mute this set")}`
      + key("dim", "Dim", `Lower this set by ${speakerView.dim_db} dB`)
      + (set.speakers.some(speakerIsSub) ? key("sub", "Sub", "The subwoofer of this set") : "")
      + (set.ref != null ? `<button class="chip" data-spk-key="ref" title="Go to the reference level"${lock}>Ref ${formatDB(set.ref)}</button>` : "")
      + `${spkColourMarkup(set)}</div>` : `<p class="hint">Choose the speakers that are playing. The outputs of the other sets are muted.</p>`);
}
/* Puts the panel into a host and gives back what brings it up to date. */
function mountSpeakers(host, empty = "") {
  let shape = null;
  host.addEventListener("change", (event) => {
    if (event.target.matches('.spk-colour input[type="color"]')) setSpeakerColour(speakerView.selected, event.target.value);
  });
  host.addEventListener("focusout", (event) => {
    const open = event.target.closest(".spk-colour[open]");
    if (open && event.relatedTarget && !open.contains(event.relatedTarget)) open.open = false;
  });
  host.addEventListener("click", (event) => {
    const colour = event.target.closest(".spk-colour [data-colour], .spk-colour [data-spk-plain]");
    if (colour) { setSpeakerColour(speakerView.selected, colour.dataset.colour || ""); return; }
    const button = event.target.closest("[data-spk], [data-spk-key], [data-spk-trims]");
    if (button?.dataset.spk) chooseSpeakers(button.dataset.spk);
    else if (button && "spkTrims" in button.dataset) openTrims();
    else if (button) pressSpeakers(button.dataset.spkKey);
    else if (event.target.closest(".big-readout > span")) {
      const id = speakerView.selected;
      typeLevel($(".big-readout > span", host), { label: "Listening level", key: `speakers:${id}`, min: speakerFloor(speakerSet()), max: MAX_DB,
        now: () => (id === speakerView.selected ? speakerState(speakerSet()).level ?? null : null), apply: sendSpeakerLevel });
    }
  });
  host.addEventListener("input", (event) => {
    if (event.target.matches(".monitor-dial input")) sendSpeakerLevel(Number(event.target.value));
  });
  return () => {
    const next = speakerView.sets.length ? JSON.stringify([speakerView.sets, speakerView.selected, speakerView.dim_db, state.canWrite, meterOpts.speakerColours]) : "";
    if (next !== shape && !(shape && typingOpen())) {
      shape = next;
      host.innerHTML = next ? speakerPanelMarkup() : empty;
      const own = speakerColour(speakerView.selected);
      if (own) host.style.setProperty("--dial", own); else host.style.removeProperty("--dial");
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
    paintSpeakerLevels(host, set);
    const level = state.pending.get("speakers:level") ?? now.level;
    const groups = [...speakerGroups(set).keys()].sort();
    const link = $(".spk-link", host), review = $(".spk-review", host);
    setHidden(link, !groups.length);
    setText(link, `${groupsText(groups)} linked`);
    link.title = `${groupsText(groups)} is on in TotalMix and moves its outputs together, also those in no set`;
    // While a drag is under way the outputs are not where they are going.
    if (!state.pending.has("speakers:level") && performance.now() - speakerDrag.at > 1500) {
      const apart = speakerTrims(set)?.apart || [];
      setHidden(review, !apart.length);
      setText(review, `${apart.length} trim difference${apart.length === 1 ? "" : "s"}`);
      review.title = `${apart.map((o) => o.name).join(", ")}: not where the saved trims put ${apart.length === 1 ? "it" : "them"}. Press to compare.`;
      paintTrims();
    }
    const input = $(".monitor-dial input", host);
    input.disabled = !state.canWrite || level === undefined;
    setText($(".big-readout > span", host), level === undefined ? "--" : now.off ? "−∞" : level.toFixed(1));
    knobSet($(".knob", host), level ?? now.min);
    if (!draggingControl && level !== undefined && Number(input.value) !== level) input.value = level;
    for (const [what, on] of [["mute", now.muted], ["dim", now.dimmed], ["sub", now.sub]]) setPressed($(`[data-spk-key="${what}"]`, host), Boolean(on));
  };
}

/* The Overview's panel. It is there once a set exists. */
let paintSpeakerBar = () => {};
function wireSpeakers() {
  const followBox = $("#mix-follow");
  followBox.checked = Boolean(meterOpts.mixerFollows);
  followBox.addEventListener("change", () => {
    meterOpts.mixerFollows = followBox.checked;
    saveMeterOpts();
    followSpeakers();
  });
  $("#trims-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-trims]");
    if (button) settleSpeakers(button.dataset.trims);
  });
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
