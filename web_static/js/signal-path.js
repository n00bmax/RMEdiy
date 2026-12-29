/* One source to one output, step by step, and the first thing that stops it.
 *
 * It only reads. Each step says where it is known from: the devices report most
 * of it, a cable or what feeds an ADI-2 is what the user noted. Nothing after the
 * last output is known, and the text says so. */
const pathChoice = { source: "", output: null };
let pathTimer = 0;
const PATH_QUIET = -80; // below this a meter shows nothing but noise
const pathLoudest = (ch) => Math.max(-Infinity, ...stripKeys(ch).map((k) => state.meters[k] ?? -Infinity));
const pathOutputs = () => stripLeaders((state.channels || []).filter((c) => c.type === "output"));
const pathSources = () => stripLeaders((state.channels || []).filter((c) => c.type !== "output"));
/* The sources with an open send into an output, the loudest first. */
function pathFeeding(out) {
  const sends = sendLookup(out.index);
  return pathSources().filter((ch) => sendIsOpen(sends.get(ch.key))).sort((a, b) => pathLoudest(b) - pathLoudest(a));
}
function pathFedBy(src) {
  const bus = src.type === "input" ? "in" : "pb";
  const open = new Set((state.sends || []).filter((s) => s.bus === bus && s.source === src.index && sendIsOpen(s)).map((s) => s.destination));
  return pathOutputs().filter((o) => open.has(o.index));
}
function pathSignal(ch, name) {
  const keys = stripKeys(ch).filter((k) => state.meters[k] !== undefined);
  if (!keys.length) return { name, state: "unknown", says: "no level reported" };
  const level = Math.max(...keys.map((k) => state.meters[k]));
  const db = level > PATH_QUIET;
  return { name, state: db ? "ok" : "warn", says: db ? `${formatDB(level)} dBFS now` : "silent now", cause: db ? "" : `Nothing is playing on ${ch.name} right now` };
}
function pathMute(ch, name, groups) {
  const held = groups?.mute.find((n) => ctlOn(`/mutegroup/${n}`));
  const go = () => goToStrip(ch);
  if (ch.mute) return { name, state: "bad", says: "muted", cause: `${ch.name} is muted`, go };
  if (held) return { name, state: "bad", says: `muted by mute group ${held}`, cause: `Mute group ${held} mutes ${ch.name}`, go };
  return { name, state: "ok", says: "not muted" };
}
function pathLevel(name, level, cause, go) {
  if (level === undefined || level === null) return { name, state: "unknown", says: "not reported" };
  if (level <= MIN_DB) return { name, state: "bad", says: "all the way down", cause: `${cause} is all the way down`, go };
  return level < -50 ? { name, state: "warn", says: `${formatDB(level)} dB, very low`, cause: `${cause} is very low`, go }
    : { name, state: "ok", says: `${formatDB(level)} dB` };
}
/* What the control room does to the Main and Main B outputs. */
function pathRoom(out) {
  const isMain = ctlValue("/controlroom/mainout") === out.index;
  const isB = ctlValue("/controlroom/mainoutb") === out.index;
  if (!isMain && !isB) return [];
  const go = () => { switchView("mixer"); markFound($('#mix-rail-blocks [data-railfold="control-room"]')?.closest(".rail-block")); };
  const b = ctlOn("/controlroom/speakerb");
  const steps = [];
  if (isMain && b) steps.push({ state: "bad", says: "Speaker B is on", cause: "Speaker B is on, so the sound goes to Main B", go });
  if (isB && !b) steps.push({ state: "bad", says: "Speaker B is off", cause: "Speaker B is off, so the sound goes to Main", go });
  if (ctlOn("/controlroom/externalin")) steps.push({ state: "bad", says: "External in is on", cause: "External in is on and replaces the mix", go });
  if (ctlOn("/controlroom/dim")) steps.push({ state: "warn", says: `Dim is on, ${ctlValue("/controlroom/dimreduction") ?? ""} dB`, cause: "Dim is on", go });
  return (steps.length ? steps : [{ state: "ok", says: "nothing changes the main output" }]).map((s) => ({ name: "Control room", ...s }));
}
/* The ADI-2 outputs this output was said to feed, on the Overview. */
function pathADI(out) {
  const model = overviewMonitor.model;
  const main = overviewMonitor.targets().find((t) => t.main && t.device?.primary);
  const steps = [];
  for (const [id, feed] of Object.entries(model.feeds)) {
    if (!id.startsWith("adi:") || !(feed === `ch:${out.key}` || (feed === main?.id && main.output?.index === out.index))) continue;
    const now = speakerReading(id);
    const go = () => switchView("adi");
    const add = (step) => steps.push({ ...step, name: now.name, noted: "fed by this output, noted by you" });
    if (now.level === undefined && now.mute === undefined) add({ state: "bad", says: "not answering", cause: `${now.name} does not answer`, go });
    else if (now.mute) add({ state: "bad", says: "muted", cause: `${now.name} is muted`, go });
    // A headphone or line volume of -50 dB is ordinary on an ADI-2.
    else add(now.level <= now.min ? { state: "bad", says: "all the way down", cause: `${now.name} is all the way down`, go }
      : { state: "ok", says: `${formatDB(now.level)} dB` });
  }
  return steps;
}
function pathCables(out) {
  const keys = new Set(stripKeys(out));
  const steps = [];
  for (const { slug } of cableUnits()) {
    for (const port of RIG_PORTS[slug]) {
      if (!rigSocketChannels(slug, port.id).some((c) => keys.has(c.key))) continue;
      const to = cablesAt(slug, port.id).filter((text) => text.startsWith("to "));
      if (to.length) steps.push({ name: port.label, state: "noted", says: to.join(", "), noted: "noted by you" });
    }
  }
  return steps;
}
function pathSteps(src, out) {
  const tm = state.status?.totalmix;
  if (!tm?.online) return [{ name: "TotalMix", state: "bad", says: "not answering", cause: "TotalMix does not answer, so nothing here is up to date", go: () => switchView("setup") }];
  const bus = src.type === "input" ? "in" : "pb";
  const at = `/mix/${bus}/${src.index}/${out.index}`;
  const flags = groupMask(`${at}/groupflags`);
  const show = () => { if (state.submix !== out.index) selectSubmix(out.index); goToStrip(src); };
  const send = sendLookup(out.index).get(src.key);
  const soloOn = (ch) => ctlOn(`/mix/${ch.type === "input" ? "in" : "pb"}/${ch.index}/${out.index}/solo`);
  const solo = soloOn(src) || flags?.solo.some((n) => ctlOn(`/sologroup/${n}`)) ? null : pathSources().find((ch) => ch.key !== src.key && soloOn(ch));
  const steps = [
    pathSignal(src, src.name),
    pathMute(src, `${src.name} mute`, flags),
    pathLevel(`Send into ${out.name}`, send ? send.level : MIN_DB, `The send from ${src.name} into ${out.name}`, show),
    solo ? { name: "Solo", state: "bad", says: `${solo.name} is soloed`, cause: `${solo.name} is soloed in this submix`, go: show }
      : { name: "Solo", state: "ok", says: "no other source is soloed" },
    pathMute(out, `${out.name} mute`, channelGroups_mask(out)),
    pathLevel(`${out.name} level`, out.level, `The level of ${out.name}`, () => goToStrip(out)),
    ...pathRoom(out),
  ];
  const plays = pathSignal(out, `${out.name} signal`);
  // Other sources can play here too, so a level does not prove this one arrives.
  const others = pathFeeding(out).some((ch) => ch.key !== src.key && pathLoudest(ch) > PATH_QUIET);
  if (plays.state === "ok" && others) plays.says += ", with other sources";
  if (plays.cause) plays.cause = `${out.name} is silent, and nothing reported here explains it`;
  steps.push(plays);
  const extra = [ctlOn(`/output/${out.index}/roomeq/enable`) && "Room EQ on",
    ctlValue(`/output/${out.index}/delay`) > 0 && `delay ${Number(ctlValue(`/output/${out.index}/delay`))} ms`].filter(Boolean);
  if (extra.length) steps.push({ name: "On the way out", state: "ok", says: extra.join(", ") });
  return [...steps, ...pathCables(out), ...pathADI(out)];
}
/* The first thing that stops the sound, or else the first that makes it faint. */
const pathCause = (steps) => steps.find((s) => s.state === "bad") || steps.find((s) => s.state === "warn") || null;

function drawPath() {
  const sheet = $("#path-sheet");
  const outputs = pathOutputs();
  const sources = pathSources();
  if (!outputs.length || !sources.length) { $("#path-cause").textContent = "TotalMix has not reported its channels yet."; $("#path-steps").innerHTML = ""; return; }
  const out = outputs.find((c) => c.index === pathChoice.output) || outputs[0];
  const src = sources.find((c) => c.key === pathChoice.source) || sources[0];
  const pick = (el, rows, value) => {
    const html = rows.map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join("");
    if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; }
    if (el.value !== String(value)) el.value = String(value);
  };
  pick($("#path-source"), sources.map((c) => [c.key, `${c.name} (${FINDER_BUS[c.type].toLowerCase()})`]), src.key);
  pick($("#path-output"), outputs.map((c) => [c.index, c.name]), out.index);
  const steps = pathSteps(src, out);
  const cause = pathCause(steps);
  sheet.pathSteps = steps;
  $("#path-cause").dataset.state = cause ? cause.state : "ok";
  setText($("#path-cause"), cause ? `Likely cause: ${cause.cause}.`
    : `Nothing reported stops the sound at ${out.name}. After that come the cable, the amplifier and the speakers, which report nothing.`);
  // Rebuilt only when a step changes its state, so a button keeps the focus.
  const shape = JSON.stringify(steps.map((s) => [s.name, s.state, s.noted, Boolean(s.go), s === cause]));
  const list = $("#path-steps");
  if (list.dataset.shape !== shape) {
    list.dataset.shape = shape;
    list.innerHTML = steps.map((s, i) => `<li data-state="${s.state}"${s === cause ? ' aria-current="step"' : ""}><b>${esc(s.name)}</b><span></span>`
      + `${s.go ? `<button type="button" class="chip" data-path-go="${i}">Show</button>` : ""}${s.noted ? `<p>${esc(s.noted)}</p>` : ""}</li>`).join("");
  }
  $$("#path-steps li > span").forEach((el, i) => setText(el, steps[i].says));
  const also = pathFedBy(src).filter((c) => c.index !== out.index);
  const chips = also.map((c) => `<button type="button" class="chip" data-path-out="${c.index}">${esc(c.name)}</button>`).join("");
  const box = $("#path-also");
  box.hidden = !also.length;
  setText($("summary", box), `It also feeds ${also.length} other output${also.length === 1 ? "" : "s"}`);
  if (box.dataset.html !== chips) { box.dataset.html = chips; $("div", box).innerHTML = chips; }
}
/* Opened from a source, an output, or neither. What is not given is the output
 * in view, and the loudest source that feeds it. */
function openPath(ch) {
  const outputs = pathOutputs();
  const byIndex = (index) => outputs.find((o) => o.index === index);
  const shown = byIndex(state.submix ?? state.mainDestination) || outputs[0];
  let out = ch?.type === "output" ? ch : shown;
  let src = ch && ch.type !== "output" ? ch : null;
  if (src) {
    const fed = pathFedBy(src);
    if (fed.length && !fed.some((o) => o.index === out?.index)) out = fed[0];
  } else if (out) src = pathFeeding(out)[0];
  Object.assign(pathChoice, { source: src?.key || "", output: out?.index ?? null });
  drawPath();
  const sheet = $("#path-sheet");
  if (!sheet.open) sheet.showModal();
  clearInterval(pathTimer);
  pathTimer = setInterval(() => { if (!document.hidden) drawPath(); }, 500);
}
function wirePath() {
  const sheet = $("#path-sheet");
  sheet.addEventListener("close", () => clearInterval(pathTimer));
  $("#path-source").addEventListener("change", (event) => { pathChoice.source = event.target.value; drawPath(); });
  $("#path-output").addEventListener("change", (event) => { pathChoice.output = Number(event.target.value); drawPath(); });
  sheet.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button?.dataset.pathOut) { pathChoice.output = Number(button.dataset.pathOut); drawPath(); }
    const go = sheet.pathSteps?.[button?.dataset.pathGo]?.go;
    if (go) { sheet.close(); go(); }
  });
  $("#path-open").addEventListener("click", () => openPath());
}
