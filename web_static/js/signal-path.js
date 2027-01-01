/* One source to one output, step by step, and the first thing that stops it. The order
 * is that of RME's own TotalMix diagrams, as in hardware-diagrams.js.
 *
 * It only reads. Each step says where it is known from: the devices report most
 * of it, a cable or what feeds an ADI-2 is what the user noted. Nothing after the
 * last output is known, and the text says so. */
const pathChoice = { source: "", output: null };
let pathTimer = 0;
let pathDraw = null;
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
  if (!keys.length) return { name, state: "unknown", says: "no level reported", level: null };
  const level = Math.max(...keys.map((k) => state.meters[k]));
  const db = level > PATH_QUIET, average = db ? rmsReading(keys, performance.now())?.avg : undefined;
  return { name, level, sides: diagramSides(keys), state: db ? "ok" : "warn", says: db ? `${formatDB(level)} dBFS now${average > PATH_QUIET ? `, average ${formatDB(average)}` : ""}` : "silent now", cause: db ? "" : `Nothing is playing on ${ch.name} right now` };
}
function pathMute(ch, name, groups) {
  const held = groups?.mute.find((n) => ctlOn(`/mutegroup/${n}`));
  const go = () => goToStrip(ch);
  if (ch.mute && mutesIdle()) return { name, state: "ok", says: "set, but TotalMix's Global Mute is off" };
  if (ch.mute) return { name, state: "bad", says: "muted", cause: `${ch.name} is muted`, go };
  if (held) return { name, state: "bad", says: `muted by mute group ${held}`, cause: `Mute group ${held} mutes ${ch.name}`, go };
  return { name, state: "ok", says: "not muted" };
}
/* The loudest left and the loudest right channel of a box. The keys are in order and begin
 * with a left one. A single channel has no sides. */
function diagramSides(keys) {
  if (keys.length < 2) return undefined;
  const number = (key) => Number(key.slice(key.lastIndexOf("/") + 1)), first = Math.min(...keys.map(number));
  return [0, 1].map((side) => {
    const got = keys.filter((k) => Math.abs(number(k) - first) % 2 === side).map((k) => state.meters[k]).filter((v) => Number.isFinite(v));
    return got.length ? Math.max(...got) : null;
  });
}
function pathLevel(name, level, cause, go) {
  if (level === undefined || level === null) return { name, state: "unknown", says: "not reported" };
  if (level <= MIN_DB) return { name, state: "bad", says: "all the way down", cause: `${cause} is all the way down`, go };
  return level < -50 ? { name, state: "warn", says: `${formatDB(level)} dB, very low`, cause: `${cause} is very low`, go }
    : { name, state: "ok", says: `${formatDB(level)} dB` };
}
/* The effects of a channel: low cut, EQ, dynamics, auto level. A playback has none. */
function pathEffects(ch, name) {
  const base = `/${ch.type}/${ch.index}`;
  if ((ctlValue(`${base}/eq/enable`) ?? null) === null) return [];
  const delay = Number(ctlValue(`${base}/delay`) || 0);
  const on = [["lowcut", "low cut"], ["eq", "EQ"], ["dynamics", "dynamics"], ["autolevel", "auto level"], ["roomeq", "Room EQ"]]
    .filter(([part]) => ctlOn(`${base}/${part}/enable`)).map(([, text]) => text).concat(delay > 0 ? [`delay ${delay} ms`] : []);
  return [{ name, label: "Effects", state: on.length ? "ok" : "off", says: on.join(", ") || "none on", go: () => goToChannelPage(ch, "eq") }];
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
    const add = (step) => steps.push({ ...step, name: now.name, at: "end", noted: "fed by this output, noted by you" });
    if (now.level === undefined && now.mute === undefined) add({ state: "bad", says: "not answering", cause: `${now.name} does not answer`, go });
    else if (now.mute) add({ state: "bad", says: "muted", cause: `${now.name} is muted`, go });
    // A headphone or line volume of -50 dB is ordinary on an ADI-2.
    else add(now.level <= now.min ? { state: "bad", says: "all the way down", cause: `${now.name} is all the way down`, go }
      : { state: "ok", says: `${formatDB(now.level)} dB`, go });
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
      if (to.length) steps.push({ name: port.label, at: "cable", state: "noted", says: to.join(", "), noted: "noted by you" });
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
    { ...pathSignal(src, src.name), kind: src.type, go: () => goToStrip(src) },
    ...pathEffects(src, `${src.name} effects`),
    { ...pathMute(src, `${src.name} mute`, flags), label: "Mute" },
    { ...pathLevel(`Send into ${out.name}`, send ? send.level : MIN_DB, `The send from ${src.name} into ${out.name}`, show), label: "Send", go: show },
    { name: "Solo", label: `${out.name} submix`, at: "submix", go: show, ...(solo ? { state: "bad", says: `${solo.name} is soloed`, cause: `${solo.name} is soloed in this submix` }
      : { state: "ok", says: "no other source is soloed", short: "no solo" }) },
    ...pathEffects(out, `${out.name} effects`),
    { ...pathMute(out, `${out.name} mute`, channelGroups_mask(out)), label: "Mute" },
    { ...pathLevel(`${out.name} level`, out.level, `The level of ${out.name}`, () => goToStrip(out)), label: "Level", go: () => goToStrip(out) },
    ...pathRoom(out),
  ];
  const plays = pathSignal(out, `${out.name} signal`);
  // Other sources can play here too, so a level does not prove this one arrives.
  const others = pathFeeding(out).some((ch) => ch.key !== src.key && pathLoudest(ch) > PATH_QUIET);
  if (plays.state === "ok" && others) plays.says += ", with other sources";
  if (plays.cause) plays.cause = `${out.name} is silent, and nothing reported here explains it`;
  steps.push({ ...plays, label: out.name, at: "output", go: () => goToStrip(out) });
  return [...steps, ...pathCables(out), ...pathADI(out)];
}
/* The first thing that stops the sound, or else the first that makes it faint. */
const pathCause = (steps) => steps.find((s) => s.state === "bad") || steps.find((s) => s.state === "warn") || null;

/* The steps as a diagram. What else feeds the submix stands below it, where the first
 * line of the chain is long enough to reach the submix. */
function pathDiagram(steps, cause, others, room, leave) {
  const made = steps.map((s, i) => ({
    id: `s${i}`, label: s.label || s.name, says: s.short || s.says.replace(" now", "").replace(/, with other sources$/, ""),
    title: [s.label ? `${s.name}, ${s.says}` : s.says, s.noted].filter(Boolean).join(", "), at: s.at, level: s.level, sides: s.sides, go: s.go && (() => { leave?.(); s.go(); }), cause: s === cause,
    kind: s.at === "submix" ? "hub" : i === 0 || ["output", "cable", "end"].includes(s.at) ? "socket" : "block",
    state: s.state === "ok" ? "live" : s.state,
    tone: { Effects: "effects", Mute: "level", Send: "level", Level: "level" }[s.label] || (s.at === "submix" ? "routing" : s.at === "cable" ? "digital" : s.at === "end" ? "analog" : i === 0 && s.kind === "playback" ? "computer" : s.at ? "analog" : i ? "routing" : "analog"),
  }));
  // Several ADI-2 outputs hang on the same cable: under each other, not one after the other.
  const end = made.findIndex((n) => n.at === "end"), ends = end < 0 ? [] : made.splice(end + 1);
  const sub = made.findIndex((n) => n.at === "submix");
  const shown = others.length > 3 ? others.slice(0, 2) : others;
  let def = diagramChain(made, room, { beside: end });
  // The place below the submix has to be free, so it cannot be where the chain turns.
  if (sub > 0 && shown.length && def.nodes[sub].r === 0 && def.nodes[sub].c < def.cols - 1) {
    const rest = others.slice(shown.length);
    def = diagramChain(made, room, { beside: end, after: shown.length + (rest.length ? 1 : 0) });
    const add = (n, r) => { def.nodes.push({ kind: "socket", state: "live", ...n, c: 0, r }); def.wires.push({ a: n.id, b: made[sub].id, into: "bottom", live: n.state !== "off" }); };
    shown.forEach((o, i) => add({ id: `o${i}`, ...o }, i + 1));
    if (rest.length) add({ id: "more", label: `${rest.length} more`, says: rest.map((o) => o.label).join(", "), state: "off" }, shown.length + 1);
  }
  ends.forEach((n, i) => {
    def.nodes.push({ ...n, c: def.nodes[end].c, r: def.nodes[end].r + i + 1 });
    def.wires.push({ a: made[end - 1].id, b: n.id });
  });
  // A lit line has sound in it: none without a signal, and none after what stops it.
  const stop = made.findIndex((n) => n.state === "bad" && n.at !== "end");
  def.wires.forEach((w) => { if (!w.into) w.live = made[0].state === "live" && (stop < 0 || Number(w.b.slice(1)) <= stop); });
  return def;
}
/* What else is heard in this submix: other sources, and the reverb and echo. */
function pathOthers(src, out, pick) {
  const sends = sendLookup(out.index);
  const list = pathFeeding(out).filter((ch) => ch.key !== src.key).map((ch) => {
    const level = pathLoudest(ch);
    return { label: ch.name, tone: ch.type === "playback" ? "computer" : "analog", level: Number.isFinite(level) ? level : null, sides: diagramSides(stripKeys(ch)), state: level > PATH_QUIET ? "live" : "off",
      says: `send ${formatDB(sends.get(ch.key).level)} dB`, go: pick && (() => pick(ch)) };
  });
  const back = ctlValue(`/output/${out.index}/fxreturn`);
  const fx = ["reverb", "echo"].filter((n) => ctlOn(`/${n}/enable`));
  if (fx.length && back > MIN_DB) list.unshift({ label: "Reverb and echo", tone: "effects", state: "live", says: `${fx.join(", ")}, return ${formatDB(back)} dB` });
  return list;
}
function drawPath() {
  const sheet = $("#path-sheet");
  const outputs = pathOutputs();
  const sources = pathSources();
  if (!outputs.length || !sources.length) { $("#path-cause").textContent = "TotalMix has not reported its channels yet."; return; }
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
  $("#path-cause").dataset.state = cause ? cause.state : "ok";
  setText($("#path-cause"), cause ? `Likely cause: ${cause.cause}.`
    : `Nothing reported stops the sound at ${out.name}. After that come the cable, the amplifier and the speakers, which report nothing.`);
  const host = $("#path-steps");
  pathDraw = pathDraw || mountDiagram(host, "Signal path");
  pathDraw(pathDiagram(steps, cause, pathOthers(src, out, (ch) => { pathChoice.source = ch.key; drawPath(); }), host.clientWidth, () => sheet.close()));
  const also = pathFedBy(src).filter((c) => c.index !== out.index);
  const chips = also.map((c) => `<button type="button" class="chip" data-path-out="${c.index}">${esc(c.name)}</button>`).join("");
  const box = $("#path-also");
  box.hidden = !also.length;
  setText($("summary", box), `It also feeds ${also.length} other output${also.length === 1 ? "" : "s"}`);
  if (box.dataset.html !== chips) { box.dataset.html = chips; $("div", box).innerHTML = chips; }
}
/* The same as a dashboard card. What is not chosen is the main output, and the source
 * that was loudest there when the card was opened. */
function mountPath(host, o) {
  host.innerHTML = '<p class="path-cause"></p><div class="path-flow"></div>';
  const says = $("p", host), flow = $(".path-flow", host), draw = mountDiagram(flow, "Signal path");
  let found = null, at = -Infinity;
  return () => {
    if (performance.now() - at < 250) return;
    at = performance.now();
    const outputs = pathOutputs(), sources = pathSources();
    const out = outputs.find((c) => (o.output ? c.key === o.output : c.key === mainOutKeys()[0]));
    const src = sources.find((c) => c.key === (o.source || found)) || (o.source || !out ? null : pathFeeding(out)[0]);
    found = src?.key;
    const steps = src && out ? pathSteps(src, out) : [];
    const cause = pathCause(steps);
    says.dataset.state = cause?.state || "ok";
    setText(says, !out || !src ? "Choose a source and an output in Options." : `${src.name} to ${out.name}: ${cause ? cause.cause : "nothing reported stops the sound"}.`);
    setHidden(flow, !steps.length);
    if (steps.length) draw(pathDiagram(steps, cause, pathOthers(src, out, o.source ? null : (ch) => { found = ch.key; at = -Infinity; }), flow.clientWidth));
  };
}
function pathFields(o) {
  const pick = (name, label, none, rows) => `<label class="field"><span>${label}</span><select data-dopt="${name}"><option value="">${none}</option>`
    + rows.map((c) => `<option value="${esc(c.key)}"${o[name] === c.key ? " selected" : ""}>${esc(c.name)} (${CELL_BUS[c.bus]})</option>`).join("") + "</select></label>";
  return pick("source", "Source", "The loudest one there", pathSources()) + pick("output", "Output", "The main output", pathOutputs());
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
  });
  $("#path-open").addEventListener("click", () => openPath());
}
