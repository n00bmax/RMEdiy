/* One list of what happened, on the Setup page: changes to the desk, devices
 * that stopped and came back, and levels that passed an alert. The first two
 * are the server's lists; the levels are what this page has seen. */
const EVENT_KINDS = { desk: "Desk", link: "Connection", level: "Level" };
const EVENTS_SHOWN = 300;
let eventRows = [];
function deskEvent(c) {
  const by = c.by === "RMEdiy" ? "RMEdiy" : "TotalMix";
  if (c.count) return { name: `${c.count} settings at once`, what: `a snapshot or a scene, in ${by}` };
  const s = settingName(c.address);
  const from = settingValue(c.address, c.from), to = settingValue(c.address, c.to);
  // Changes close together are one entry, so it can end where it began.
  const how = from === to ? `changed and went back to ${to}` : `${from} to ${to}`;
  return { name: s.channel, what: `${s.setting ? `${s.setting}: ` : ""}${how}, in ${by}` };
}
function collectEvents({ changes = [], links = [], levels = [], watches = [] }) {
  return [
    ...changes.map((c) => ({ at: Date.parse(c.at), kind: "desk", ...deskEvent(c) })),
    ...links.map((e) => ({ at: Date.parse(e.at), kind: "link", name: e.name, what: linkEventText(e), bad: !e.up })),
    ...watches.map((e) => ({ at: Date.parse(e.at), kind: "level", bad: e.on, name: e.name, what: e.text })),
    ...levels.map((e) => ({
      at: e.at, kind: "level", bad: Boolean(e.clip),
      name: ownLabel(e.key) || state.channelsByKey.get(e.key)?.name || e.key,
      what: e.clip ? "reached full scale" : `passed ${e.limit} dBFS at ${formatDB(e.db)}`,
    })),
  ].sort((a, b) => b.at - a.at);
}
/* Every word has to be somewhere in the row. */
function findEvents(rows, kind, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((e) => {
    if (kind && e.kind !== kind) return false;
    const all = `${EVENT_KINDS[e.kind]} ${e.name} ${e.what}`.toLowerCase();
    return words.every((w) => all.includes(w));
  });
}
function paintEvents() {
  const kind = $("#event-kind").value;
  const text = $("#event-find").value;
  const found = findEvents(eventRows, kind, text);
  const lost = eventRows.filter((e) => e.kind === "link" && e.bad).length;
  setText($("#event-count"), kind || text ? `${found.length} of ${eventRows.length}`
    : lost ? `${eventRows.length}, ${lost} lost connections` : String(eventRows.length));
  const html = found.slice(0, EVENTS_SHOWN).map((e) => `<li${e.bad ? ' data-bad="1"' : ""}><time>${esc(linkEventTime(e.at))}</time>`
    + `<small>${EVENT_KINDS[e.kind]}</small><b>${esc(e.name)}</b><span>${esc(e.what)}</span></li>`).join("")
    || `<li class="hint">${eventRows.length ? "Nothing matches." : "Nothing has happened since RMEdiy started."}</li>`;
  const list = $("#event-list");
  if (list._html !== html) list.innerHTML = list._html = html;
}
/* A desk without TotalMix has no history, and still has connections. */
async function refreshEvents(links) {
  let changes = [], watches = [];
  try { changes = (await request("/api/history")).changes || []; } catch { /* no mixer */ }
  try { watches = (await request("/api/watches")).events || []; } catch { /* the rest is still worth showing */ }
  eventRows = collectEvents({ changes, links, watches, levels: session.events });
  paintEvents();
}
function wireEvents() {
  $("#event-find").addEventListener("input", paintEvents);
  $("#event-kind").addEventListener("change", paintEvents);
}
