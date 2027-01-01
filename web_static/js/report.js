/* A report of the studio as it stands now, to print or to save as PDF: the units and what
 * they reported, the chosen speakers, the outputs, the inputs in use, and the highest levels
 * since this page was opened. Nothing in it is worked out here: what a unit did not report
 * is not in it. */
const reportTable = (title, heads, rows) => (rows.length ? `<section><h3>${esc(title)}</h3><table><thead><tr>${
  heads.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${
  rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></section>` : "");
const PLUMBING = /^(device|model|MIDI ports|OSC|parameter sets|last |controls mirrored|parse errors|channels)/;
function reportUnits() {
  return (state.devices || []).filter((d) => d.status !== "absent").map((d) => {
    const facts = d.online ? rigFacts(d, madiUnitByID(d.id)).filter(([name, value]) => value && !PLUMBING.test(name)) : [];
    return [d.name, d.online ? "connected" : "offline", facts.slice(0, 8).map(([name, value]) => `${name} ${value}`).join(" \u00b7 ")];
  });
}
function reportSpeakers(set) {
  return set.speakers.map((sp) => {
    const o = speakerReading(sp.target);
    return [sp.role || "--", o.name, o.level === undefined ? "--" : `${formatDB(o.level)} dB`, signedText(sp.trim), o.mute === undefined ? "--" : o.mute ? "muted" : "on"];
  });
}
/* Outputs and inputs that had a signal, and every input with 48 V on. */
const reportHeard = (bus) => new Set(sessionRows(bus).map((r) => r.key));
function reportOutputs() {
  const heard = reportHeard("output");
  return stripLeaders(state.channels.filter((c) => c.type === "output")).filter((c) => heard.has(c.key)).map((c) => {
    const [, delay, eq] = speakerOutput(c.key);
    return [ownLabel(c.key) || c.name, `${formatDB(c.level)} dB`, c.mute ? "muted" : "on", delay, eq];
  });
}
function reportInputs() {
  const heard = reportHeard("input");
  return stripLeaders(state.channels.filter((c) => c.type === "input")).filter((c) => heard.has(c.key) || ctlOn(`/input/${c.index}/48v`)).map((c) => {
    const gain = ctlValue(`/input/${c.index}/gain`), power = `/input/${c.index}/48v`;
    return [ownLabel(c.key) || c.name, gain === null ? "--" : `${formatDB(gain)} dB`, ctlHas(power) ? (ctlOn(power) ? "on" : "off") : "--"];
  });
}
function reportMarkup(now = new Date()) {
  const set = speakerSet(), tm = state.status?.totalmix;
  const levels = sessionRows("all").slice(0, 40).map((r) => [r.name, FINDER_BUS[state.channelsByKey.get(r.key)?.type] || "", `${formatLevel(r.max)} dBFS`, r.full || "", clockTime(r.at)]);
  return `<header><h2>Studio report</h2><p>${esc(now.toLocaleString([], { dateStyle: "long", timeStyle: "short" }))}</p></header>${
    tm?.online ? "" : "<p><b>TotalMix is not answering. Its figures are the last ones it sent.</b></p>"}${
    reportTable("Units", ["Unit", "State", "Reported"], reportUnits())}${
    set ? reportTable(`Speakers: ${set.name}`, ["Speaker", "Output", "Level", "Trim, dB", "State"], reportSpeakers(set)) : ""}${
    reportTable("Outputs with a signal", ["Output", "Level", "State", "Delay", "Room EQ"], reportOutputs())}${
    reportTable("Inputs with a signal or 48 V", ["Input", "Gain", "48 V"], reportInputs())}${
    reportTable(`Highest levels since ${clockTime(session.since)}`, ["Channel", "Row", "Highest", "Full scale", "At"], levels)}`;
}
function openReport() {
  $("#report-body").innerHTML = reportMarkup();
  const sheet = $("#report");
  if (sheet.open) sheet.close();
  sheet.showModal();
}
function wireReport() {
  $("#report-open").addEventListener("click", openReport);
  $("#report-print").addEventListener("click", () => {
    // A window on top of the page prints one sheet only, so a copy in the page is printed.
    const copy = document.createElement("div");
    copy.className = "report-copy";
    copy.innerHTML = $("#report-body").innerHTML;
    document.body.append(copy);
    window.addEventListener("afterprint", () => copy.remove(), { once: true });
    window.print();
  });
}
