/* What the levels have done since this page was opened: the highest level of
 * each channel, how often it reached full scale, and when a chosen level was
 * passed. Taken from every meter frame, whichever page is on screen. */
const FULL_SCALE_DB = -0.05;
const SESSION_EVENTS = 200;
const session = { since: Date.now(), byKey: new Map(), events: [], above: new Set() };
/* A passing counts once: the level must fall 3 dB before the next one does. */
const REARM_DB = 3;
function noteSession(meters, at = Date.now()) {
  const alarm = Number(meterOpts.alarmDb);
  const watching = meterOpts.alarmDb !== "";
  const groups = watching ? channelGroups().byKey : null;
  const loudest = new Map();   // by strip, so a pair passes once
  for (const key in meters) {
    const db = meters[key];
    if (typeof db !== "number" || key.startsWith("madi/")) continue;
    let s = session.byKey.get(key);
    if (!s) session.byKey.set(key, s = { max: -Infinity, at: 0, full: 0, high: false });
    if (db > s.max) { s.max = db; s.at = at; }
    const high = db >= FULL_SCALE_DB;
    if (high && !s.high) s.full += 1;
    s.high = high;
    if (!watching) continue;
    const strip = groups.get(key)?.members[0].key ?? key;
    if (db > (loudest.get(strip) ?? -Infinity)) loudest.set(strip, db);
  }
  for (const [key, db] of loudest) {
    if (db < alarm - REARM_DB) session.above.delete(key);
    if (db < alarm || session.above.has(key)) continue;
    session.above.add(key);
    session.events.unshift({ key, db, at });
    if (session.events.length > SESSION_EVENTS) session.events.pop();
  }
}
function resetSession() {
  session.since = Date.now();
  session.byKey.clear();
  session.events = [];
  session.above.clear();
  paintSession();
}
const clockTime = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
/* One row for each strip that had a signal, loudest first. A pair counts as one. */
function sessionRows() {
  const bus = state.meterBus || "all";
  return stripLeaders(state.channels.filter((c) => bus === "all" || c.type === bus)).map((ch) => {
    const sides = stripKeys(ch).map((k) => session.byKey.get(k)).filter(Boolean);
    const top = sides.reduce((a, b) => (b.max > (a?.max ?? -Infinity) ? b : a), null);
    return { name: ch.name, max: top?.max ?? -Infinity, at: top?.at, full: sides.reduce((n, s) => n + s.full, 0) };
  }).filter((r) => r.max > -90).sort((a, b) => b.max - a.max);
}
function sessionMarkup() {
  const rows = sessionRows().map((r) => `<tr${r.full ? ' data-full="1"' : ""}><td>${esc(r.name)}</td><td>${formatDB(r.max)}</td>`
    + `<td>${r.full || ""}</td><td>${clockTime(r.at)}</td></tr>`).join("");
  return `<table><thead><tr><th>Highest level</th><th>dBFS</th><th title="Times it reached full scale">0 dB</th><th>At</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function eventsMarkup() {
  if (meterOpts.alarmDb === "") return '<p class="hint">Choose a level to list every time a channel passes it.</p>';
  if (!session.events.length) return '<p class="hint">Nothing has passed it yet.</p>';
  return `<table><tbody>${session.events.slice(0, 60).map((e) =>
    `<tr><td>${esc(state.channelsByKey.get(e.key)?.name || e.key)}</td><td>${formatDB(e.db)}</td><td>${clockTime(e.at)}</td></tr>`).join("")}</tbody></table>`;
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
    return `<tr${s?.full ? ' data-full="1"' : ""}><td>${esc(sp.label)}</td><td>${s ? formatDB(s.max) : "--"}</td><td>${s?.full || ""}</td>`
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
  $("#session-max").innerHTML = sessionMarkup();
  $("#session-events").innerHTML = eventsMarkup();
}
function wireSession() {
  const level = $("#session-alarm");
  level.value = meterOpts.alarmDb;
  level.addEventListener("change", () => {
    meterOpts.alarmDb = level.value;
    session.events = [];
    session.above.clear();
    saveMeterOpts();
    paintSession();
  });
  for (const id of ["#session-reset", "#speakers-reset"]) $(id).addEventListener("click", resetSession);
  wireFullScreen($("#meters-full"), $("#meters"));
  setInterval(() => { if (["meters", "surround"].includes(state.view) && !document.hidden) paintSession(); }, 1000);
}
