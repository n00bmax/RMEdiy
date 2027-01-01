/* What the levels have done since this page was opened: the highest level of
 * each channel, how often it reached full scale, and when a chosen level was
 * passed. Taken from every meter frame, whichever page is on screen. */
const FULL_SCALE_DB = -0.05;
const SESSION_EVENTS = 200;
const session = { since: Date.now(), byKey: new Map(), events: [], above: new Set(), clipped: new Set(), full: new Set() };
/* A passing counts once: the level must fall 3 dB before the next one does. */
const REARM_DB = 3;
function passes(armed, key, db, limit) {
  if (db < limit - REARM_DB) armed.delete(key);
  if (db < limit || armed.has(key)) return false;
  armed.add(key);
  return true;
}
function noteSession(meters, at = Date.now()) {
  const groups = channelGroups().byKey;
  const loudest = new Map();   // by strip, so a pair passes once
  for (const key in meters) {
    const db = meters[key];
    if (typeof db !== "number" || key.startsWith("madi/")) continue;
    let s = session.byKey.get(key);
    if (!s) session.byKey.set(key, s = { max: -Infinity, at: 0, full: 0 });
    if (db > s.max) { s.max = db; s.at = at; }
    if (passes(session.full, key, db, FULL_SCALE_DB)) s.full += 1;
    const strip = groups.get(key)?.members[0].key ?? key;
    if (db > (loudest.get(strip) ?? -Infinity)) loudest.set(strip, db);
  }
  const passed = [];
  for (const [key, db] of loudest) {
    noteHistory(key, db, at);
    const limit = alarmFor(key);
    const over = limit !== null && passes(session.above, key, db, limit);
    // Full scale is listed whatever level is watched, and once.
    if (passes(session.clipped, key, db, FULL_SCALE_DB)) passed.push({ key, db, at, clip: true });
    else if (over) passed.push({ key, db, at, limit });
  }
  if (!passed.length) return;
  session.events.unshift(...passed);
  session.events.length = Math.min(session.events.length, SESSION_EVENTS);
  tellPassed(passed, at);
}
function resetSession() {
  session.since = Date.now();
  session.byKey.clear();
  session.events = [];
  session.above.clear();
  session.clipped.clear();
  session.full.clear();
  peakHistory.clear();
  paintSession();
}
const clockTime = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
/* One row for each strip that had a signal, loudest first. A pair counts as one. */
function sessionRows(bus = state.meterBus || "all") {
  return stripLeaders(state.channels.filter((c) => bus === "all" || c.type === bus)).map((ch) => {
    const sides = stripKeys(ch).map((k) => session.byKey.get(k)).filter(Boolean);
    const top = sides.reduce((a, b) => (b.max > (a?.max ?? -Infinity) ? b : a), null);
    return { key: ch.key, name: ownLabel(ch.key) || ch.name, max: top?.max ?? -Infinity, at: top?.at, full: sides.reduce((n, s) => n + s.full, 0) };
  }).filter((r) => r.max > -90).sort((a, b) => b.max - a.max);
}
function sessionMarkup(bus) {
  const rows = sessionRows(bus).map((r) => `<tr data-key="${esc(r.key)}"${r.full ? ' data-full="1"' : ""}${r.key === meterChannel ? ' data-chosen="1"' : ""}>`
    + `<td><button type="button" title="Alert, label and history">${esc(r.name)}</button></td><td>${formatLevel(r.max)}</td>`
    + `<td>${r.full || ""}</td><td>${clockTime(r.at)}</td></tr>`).join("");
  return `<table><thead><tr><th>Highest level</th><th>dBFS</th><th title="Times it reached full scale">0 dB</th><th>At</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function eventsMarkup() {
  if (!session.events.length) {
    return `<p class="hint">${meterOpts.alarmDb === "" ? "Full scale is always listed. Choose a level to list that too."
      : "Nothing has passed it yet."}</p>`;
  }
  return `<table><tbody>${session.events.slice(0, 60).map((e) =>
    `<tr${e.clip ? ' data-full="1"' : ""}><td>${esc(ownLabel(e.key) || state.channelsByKey.get(e.key)?.name || e.key)}</td><td>${formatLevel(e.db)}</td><td>${clockTime(e.at)}</td></tr>`).join("")}</tbody></table>`;
}
/* An output's volume, delay and Room EQ. The two sides of a pair share the
 * volume and the switch, and each has its own delay. */
function speakerOutput(key) {
  const [bus, n] = key.split("/");
  if (bus !== "out") return null;
  const pair = `/output/${channelGroups().byKey.get(key)?.members[0].index ?? n}`;
  const volume = ctlValue(`${pair}/volume`);
  const delay = ctlValue(`/output/${n}/delay`);
  return [volume === null ? "--" : `${formatDB(volume)} dB`, delay === null ? "--" : `${Number(delay).toFixed(2)} ms`,
    ctlHas(`${pair}/roomeq/enable`) ? (ctlOn(`${pair}/roomeq/enable`) ? "on" : "off") : "--"];
}
/* The Surround page's list: what each speaker plays, how its output is set,
 * and what it has done. */
function speakersMarkup() {
  const speakers = surroundSpeakers().map((sp, i) => ({ sp, key: surroundKeyFor(sp, i) }))
    .map((s) => ({ ...s, out: speakerOutput(s.key) }));
  const outputs = speakers.some((s) => s.out);
  const rows = speakers.map(({ sp, key, out }) => {
    const s = session.byKey.get(key);
    return `<tr${s?.full ? ' data-full="1"' : ""}><td>${esc(sp.label)}</td><td>${s ? formatLevel(s.max) : "--"}</td><td>${s?.full || ""}</td>`
      + (outputs ? (out || ["--", "--", "--"]).map((v) => `<td>${v}</td>`).join("") : "")
      + `<td>${esc(state.channelsByKey.get(key)?.name || "not reported")}</td></tr>`;
  }).join("");
  return `<table><thead><tr><th>Speaker</th><th>Highest</th><th title="Times it reached full scale">0 dB</th>${
    outputs ? "<th>Volume</th><th>Delay</th><th>Room EQ</th>" : ""}<th>TotalMix channel</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function paintSession() {
  const since = `since ${clockTime(session.since)}`;
  if (state.view === "surround") {
    setText($("#speakers-since"), since);
    $("#speakers-list").innerHTML = speakersMarkup();
    return;
  }
  setText($("#session-since"), since);
  // Rewritten only when it changed, or a row would be replaced under a click.
  for (const [id, html] of [["#session-max", sessionMarkup()], ["#session-events", eventsMarkup()]]) {
    const list = $(id);
    if (list._html !== html) list.innerHTML = list._html = html;
  }
  if (meterChannel) paintHistory();
}
function wireSession() {
  const level = $("#session-alarm");
  level.value = meterOpts.alarmDb;
  level.addEventListener("change", () => {
    meterOpts.alarmDb = level.value;
    session.events = [];
    session.above.clear();
    saveMeterOpts();
    if (meterChannel) chooseMeterChannel(meterChannel);
    paintSession();
  });
  for (const id of ["#session-reset", "#speakers-reset"]) $(id).addEventListener("click", resetSession);
  wireReport();
  wireMeterChannel();
  wireWatches();
  wireFullScreen($("#meters-full"), $("#meters"));
  setInterval(() => { if (["meters", "surround"].includes(state.view) && !document.hidden) paintSession(); }, 1000);
}
