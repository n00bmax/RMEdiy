/* Figures under a card's picture, in the height the picture leaves empty.
 *
 * A card that draws on a canvas says how much height it did not need (`spareOf`), and
 * here that is filled with a table, or where that is too tall with one line. Nothing
 * is pushed aside for it. The card's own option can hide them or keep the line always;
 * without one the setting of this browser counts. Only what a device or a measurement
 * reports stands here. */
const EXTRA_LINE = 32, EXTRA_ROW = 24, EXTRA_ROW_MIN = 19, EXTRA_KEEP_MS = 2000;
const spareOf = new WeakMap();    // canvas -> the height its picture left free
const extraParts = new WeakMap(); // canvas -> { host, form, tall, at }
const extraWanted = (o) => o?.extra || meterOpts.extraFigures;
/* Which form fits. What is shown already has taken its height from the picture. */
function extraForm(spare, rows, line, always) {
  if (rows && spare >= (rows + 1) * EXTRA_ROW_MIN + 8) return "table";
  return line && (always || spare >= EXTRA_LINE) ? "line" : "";
}
/* `make` gives { line: [[name, value], ...], head: [...], rows: [[...], ...] }. */
function paintExtra(canvas, o, now, make) {
  if (!textFrame) return;
  const box = canvas.closest?.(".dash-card") && canvas.parentElement;
  if (!box) return;
  let part = extraParts.get(canvas);
  const want = extraWanted(o), data = want === "off" || canvas.hidden ? null : make();
  if (!part) {
    if (!data) return;
    part = { host: document.createElement("div"), form: "", tall: 0, at: -Infinity };
    part.host.className = "card-extra";
    box.after(part.host);
    extraParts.set(canvas, part);
  }
  const rows = data?.rows?.length || 0, line = data?.line?.length || 0;
  const room = (spareOf.get(canvas) || 0) + part.tall, row = clamp(Math.floor((room - 8) / (rows + 1)), EXTRA_ROW_MIN, EXTRA_ROW);
  const form = data ? extraForm(room, rows, line, want === "on") : "";
  // A wall whose channels come and go must not make the figures blink.
  if (form !== part.form && (!data || !part.form || now - part.at > EXTRA_KEEP_MS || (part.form === "table" && !rows))) {
    Object.assign(part, { form, at: now });
    invalidateWidths();
  }
  part.tall = part.form === "table" ? (rows + 1) * row + 8 : part.form === "line" ? EXTRA_LINE : 0;
  setHidden(part.host, !part.form);
  if (!part.form) return;
  const html = part.form === "table" ? extraTable(data) : `<dl>${data.line.map(([name, value, tone]) =>
    `<div${tone ? ` data-tone="${tone}"` : ""}><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>`;
  if (part.html !== html) part.host.innerHTML = part.html = html;
  part.host.style.height = `${part.tall}px`;
  part.host.style.setProperty("--row", `${row}px`);
}
const extraTable = ({ head, rows }) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${
  rows.map((r) => `<tr${r.tone ? ` data-tone="${r.tone}"` : ""}>${r.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
/* A column nobody has a value for is left out. */
function extraColumns(head, rows) {
  const keep = head.map((_, i) => i === 0 || rows.some((r) => r[i] !== "" && r[i] !== "--"));
  const pick = (r) => Object.assign(r.filter((_, i) => keep[i]), { tone: r.tone });
  return { head: pick(head), rows: rows.map(pick) };
}
/* What one or more channels have done since the page was opened. */
function extraSince(keys) {
  const seen = keys.map((k) => session.byKey.get(k)).filter(Boolean);
  const top = seen.reduce((a, b) => (b.max > (a?.max ?? -Infinity) ? b : a), null);
  return { max: top?.max ?? NO_LEVEL, at: top?.at, full: seen.reduce((n, s) => n + s.full, 0) };
}
/* The channels of a meter wall. A converter's channels keep no such figures. */
function wallExtra(cells, now) {
  const list = cells.map((cell) => ({ cell, since: extraSince(cell.keys) })).filter((c) => c.since.max > NO_LEVEL);
  if (!list.length) return null;
  const top = list.reduce((a, b) => (b.since.max > a.since.max ? b : a)), full = list.reduce((n, c) => n + c.since.full, 0);
  const rows = list.map(({ cell, since }) => {
    const ch = state.channelsByKey.get(cell.keys[0]), rms = rmsReading(cell.keys, now)?.avg, out = speakerOutput(cell.keys[0]);
    return Object.assign([cellName(cell), out ? (ch?.mute ? "muted" : out[0]) : "", rms > NO_LEVEL ? formatLevel(rms) : "--",
      formatLevel(since.max), clockTime(since.at), since.full ? String(since.full) : "", out ? out[1] : "", out ? out[2] : ""], { tone: since.full ? "bad" : "" });
  });
  const out = list.length <= 2 && speakerOutput(list[0].cell.keys[0]);
  return {
    line: [...(out ? [["Volume", state.channelsByKey.get(list[0].cell.keys[0])?.mute ? "muted" : out[0]]] : []),
      ["Highest", `${list.length > 2 ? `${cellName(top.cell)} ` : ""}${formatLevel(top.since.max)} dBFS at ${clockTime(top.since.at)}`],
      ["Full scale", full ? `${full} times` : "not reached", full ? "bad" : ""]],
    ...extraColumns(["Channel", "Volume", "RMS", "Highest", "At", "0 dB", "Delay", "Room EQ"], rows),
  };
}
const cellName = (cell) => ownLabel(cell.keys[0]) || (["L", "R"].includes(cell.label) ? `${cell.label}, ${state.channelsByKey.get(cell.keys[0])?.name || cell.keys[0]}` : cell.label);
function surroundExtra(levels) {
  const cells = levels.filter((sp) => sp.key && sp.present).map((sp) => ({ key: sp.key, keys: [sp.key], label: sp.label || sp.id }));
  const wall = wallExtra(cells, performance.now());
  return { line: surroundFigures(levels, meterFloor()).filter(Boolean), head: wall?.head, rows: wall?.rows };
}
const BAND_SAYS = { peaking: "Peak", lowshelf: "Low shelf", highshelf: "High shelf", lowpass: "High cut", highpass: "Low cut" };
function eqExtra(prefix, bands) {
  const cut = lowCutOf(prefix), on = ctlOn(`${prefix}/eq/enable`), gain = (db) => `${db > 0 ? "+" : ""}${Number(db).toFixed(1)} dB`;
  const highest = bands.reduce((a, b) => (Math.abs(b.gain) > Math.abs(a.gain) ? b : a));
  return {
    line: [["EQ", on ? "on" : "off"], ["Largest step", highest.gain ? `${gain(highest.gain)} at ${eqHz(highest.freq)}` : "flat"],
      ["Low cut", cut ? `${eqHz(cut.freq)}, ${TMIX_SLOPES[cut.order - 1]}` : "off"]],
    head: [`EQ ${on ? "on" : "off"}`, "Type", "Frequency", "Gain", "Q"],
    rows: [...bands.map((b) => [b.label, BAND_SAYS[b.type] || b.type, eqHz(b.freq), gain(b.gain), Number(b.q).toFixed(1)]),
      ["Low cut", cut ? TMIX_SLOPES[cut.order - 1] : "off", cut ? eqHz(cut.freq) : "", "", ""]],
  };
}
/* The choice on a card. In the corners of a round picture there is always room. */
function extraField(o, corners) {
  const all = { auto: corners ? "shown" : "where there is room", on: corners ? "shown" : "always", off: "hidden" }[meterOpts.extraFigures];
  return pickField("Extra figures", "extra", [["", `As in Meter settings (${all})`], ...(corners ? [["on", "Show"]] : [["auto", "Where there is room"], ["on", "Always"]]), ["off", "Hide"]], o.extra || "");
}
