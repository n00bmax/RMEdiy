/* Comparing channels by how loud they are: the Loudness card for dashboards.
 *
 * Two sources, and a figure is missing where its source is. TotalMix's own RMS
 * covers every channel. The audio Windows has gives the standard's figures, LUFS
 * and true peak, for the channels it carries. Pauses count for neither. */

const LOUD_GATE = -70;
/* The cells that cards drew lately. Each card has its own, since each was started at
 * its own time, and a cell is known by its channels: "pb/62,pb/63". */
const loudLive = new Set();
const cellID = (cell) => cell.keys.join(",");
function newLoudCell(keys) {
  return { id: keys.join(","), on: measuredElsewhere(keys), keys, at: -1e9, power: 0, n: 0, held: -Infinity, recent: [], blockAt: -1e9, bins: new Map(), truePeak: -Infinity };
}
/* One measured on another channel from now on starts again. */
function loudCell(card, cell) {
  const id = cellID(cell);
  if (card.cells.get(id)?.on !== measuredElsewhere(cell.keys)) card.cells.set(id, newLoudCell(cell.keys));
  return card.cells.get(id);
}
/* One nobody looks at costs nothing. */
function loudShown(now) {
  for (const c of loudLive) if (now - c.at >= SHOWN_MS) loudLive.delete(c);
  return [...loudLive];
}
function loudnessWanted(now) {
  const known = audioKeys();
  return [...new Set(loudShown(now).filter((c) => c.keys.every((key) => known.has(key))).map((c) => c.id))].sort();
}
const powerOf = (db) => 10 ** (db / 10);
const dbOf = (power) => 10 * Math.log10(power);

/* A frame of TotalMix's RMS. A pair is the mean of both sides' power. */
function noteRMSFrame(frame, now) {
  for (const c of loudShown(now)) {
    const sides = c.keys.map((key) => frame[key]);
    if (!sides.every(Boolean)) continue;
    const power = sides.reduce((sum, s) => sum + powerOf(s[0]), 0) / sides.length;
    if (dbOf(power) < LOUD_GATE) continue;
    c.power += power;
    c.n += 1;
    c.held = Math.max(c.held, ...sides.map((s) => s[1]));
  }
}
/* The loudness of finished tenths of a second. The standard judges 0.4 s at a
 * time, each starting a tenth after the one before. */
function noteLoudness(frame, now) {
  for (const c of loudShown(now)) {
    const id = c.id;
    if (!frame?.[id]) continue;
    c.truePeak = Math.max(c.truePeak, frame[id].tp);
    if (now - c.blockAt > 1000) c.recent = [];   // there was a break
    if (frame[id].b.length) c.blockAt = now;
    for (const block of frame[id].b) {
      c.recent.push(powerOf(block));
      if (c.recent.length > 30) c.recent.shift();
      if (c.recent.length < 4) continue;
      const power = c.recent.slice(-4).reduce((a, b) => a + b, 0) / 4;
      if (dbOf(power) <= LOUD_GATE) continue;
      const bin = Math.round(dbOf(power) * 10);
      const had = c.bins.get(bin) || { n: 0, power: 0 };
      had.n += 1;
      had.power += power;
      c.bins.set(bin, had);
    }
  }
}
/* Integrated loudness: the mean of everything that is not more than 10 LU below
 * the mean of everything. */
function integratedLoudness(bins) {
  const mean = (from) => {
    let n = 0, power = 0;
    for (const [bin, b] of bins) if (bin >= from) { n += b.n; power += b.power; }
    return n ? dbOf(power / n) : null;
  };
  const all = mean(-Infinity);
  return all === null ? null : mean((all - 10) * 10);
}
function loudFigures(card, cell, now) {
  const c = loudCell(card, cell);
  c.at = now;
  loudLive.add(c);
  const average = c.n ? dbOf(c.power / c.n) : null;
  const fresh = now - c.blockAt < 1000 && c.recent.length === 30;
  const short = fresh ? dbOf(c.recent.reduce((a, b) => a + b, 0) / 30) : null;
  return {
    average, dynamics: average === null ? null : c.held - average,
    lufs: integratedLoudness(c.bins), short: short !== null && short > LOUD_GATE ? short : null,
    truePeak: c.truePeak > -100 ? c.truePeak : null,
  };
}

/* What the difference is taken from: LUFS where every row has it, or else the
 * average. Never one row's against another's. */
function loudBasis(rows) {
  return rows.length && rows.every((r) => r.lufs !== null) ? "lufs" : "average";
}
function loudDifference(row, rows, basis, before, chosen) {
  const from = before ? before.basis === basis ? before.levels.get(row.id) : undefined
    : (rows.find((r) => r.id === chosen) || rows[0])[basis];
  return row[basis] === null || from === null || from === undefined ? null : row[basis] - from;
}
const loudText = (v) => (v === null ? "--" : v.toFixed(1));
const signedText = (v) => (v === null ? "--" : Math.abs(v) < 0.05 ? "0.0" : `${v > 0 ? "+" : "\u2212"}${Math.abs(v).toFixed(1)}`);
function loudnessMarkup(rows, card) {
  const basis = loudBasis(rows), measured = rows.some((r) => r.measured);
  const first = rows.find((r) => r.id === card.chosen) || rows[0];
  const head = [["Channel", ""], ["Average", `TotalMix's RMS since the start, pauses left out, in dBFS${state.status?.totalmix?.rms_feed?.post_fx === false ? ", before the channel's own low cut and EQ" : ""}. A pair is the mean of both sides.`],
    ["Dynamics", "The highest peak above that average, in dB. Small means strongly compressed."],
    ...(measured ? [["LUFS", "Loudness since the start, after ITU-R BS.1770, before TotalMix's faders for playback"], ["3 s", "Loudness of the last three seconds, in LUFS"],
      ["True peak", "The highest level between the samples too, in dBTP"]] : []),
    [card.before ? "Change" : "Difference", card.before ? `From the remembered figures, by ${basis === "lufs" ? "LUFS" : "average"}` : `From ${first.name}, by ${basis === "lufs" ? "LUFS" : "average"}. Press a channel to compare with that one.`]];
  const body = rows.map((r) => {
    const diff = loudDifference(r, rows, basis, card.before, first.id);
    return `<tr${!card.before && r === first ? ' data-chosen="1"' : ""}><td><button type="button" data-loud-from="${esc(r.id)}">${esc(r.name)}</button></td>`
      + `<td>${loudText(r.average)}</td><td>${loudText(r.dynamics)}</td>`
      + (measured ? `<td${r.on ? ` title="Measured on ${esc(r.on)}"` : ""}>${loudText(r.lufs)}${r.on ? "*" : ""}</td><td>${loudText(r.short)}</td><td>${loudText(r.truePeak)}</td>` : "")
      + `<td><b>${signedText(diff)}</b></td></tr>`;
  }).join("");
  const on = rows.filter((r) => r.measured && r.on).map((r) => `${r.name} on ${r.on}`);
  return `<div class="session-list loud-list"><table><thead><tr>${head.map(([name, title]) => `<th title="${esc(title)}">${name}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>${on.length ? `<p class="hint">* LUFS and true peak measured on another channel, with its volume: ${esc(on.join(", "))}.</p>` : ""}</div>`;
}
/* Why there are no figures, or "". */
function loudTrouble() {
  if (state.status?.totalmix?.rms_feed?.live || !audioTrouble()) return "";
  return "Needs TotalMix's RMS (Network Remote port in Setup) or the audio measurement (also in Setup).";
}
const loudEmpty = (o) => (o.chans ? "None of the chosen channels is there now." : "Nothing plays right now. Channels can be chosen in Options.");
function mountLoudness(host, o) {
  const card = { cells: new Map(), before: null, chosen: null, since: Date.now() };
  host.innerHTML = `<div class="loud-body"></div><div class="dash-keys dash-keys--small loud-keys"><button type="button" class="chip" data-loud="again">Start again</button>`
    + `<button type="button" class="chip" data-loud="remember" title="Keep these figures and start again, to compare the same music before and after a change">Remember and compare</button><span class="hint"></span></div>`;
  const body = $(".loud-body", host), note = $(".hint", host), button = $('[data-loud="remember"]', host);
  /* With none chosen it takes what plays when there is something to compare, and
   * keeps to that: a list that changed with every pause could not be read. */
  let found = [];
  const LOUD_FIRST = 8;
  const cells = () => {
    if (o.chans) return signalCells(dashChannels(o.chans).filter((ch) => !isADI8QSKey(ch.key)));
    if (!found.length) found = signalCells(signalChannels(performance.now(), "active").filter((ch) => !isADI8QSKey(ch.key))).slice(0, LOUD_FIRST);
    return found;
  };
  const rowsNow = () => {
    const now = performance.now(), known = audioKeys();
    if (state.status?.totalmix?.rms_feed?.port) askForRMS();
    return cells().map((cell) => ({ id: cellID(cell), name: cell.label, measured: cell.keys.every((key) => known.has(key)), on: measuredElsewhere(cell.keys), ...loudFigures(card, cell, now) }));
  };
  const again = () => {
    for (const c of card.cells.values()) loudLive.delete(c);
    card.cells.clear();
    card.since = Date.now();
  };
  const paint = () => {
    const why = loudTrouble(), rows = why ? [] : rowsNow();
    const html = why || !rows.length ? `<p class="empty">${esc(why || loudEmpty(o))}</p>` : loudnessMarkup(rows, card);
    if (body._html !== html) body.innerHTML = body._html = html;
    setText(note, `since ${clockTime(card.since)}`);
    setText(button, card.before ? "Forget the remembered" : "Remember and compare");
  };
  // The list is rewritten as figures change, so a press is taken on its way down.
  host.addEventListener("pointerdown", (event) => {
    const row = event.target.closest("[data-loud-from]");
    if (row) { card.chosen = row.dataset.loudFrom; paint(); }
  });
  host.addEventListener("click", (event) => {
    const row = event.target.closest("[data-loud-from]");
    if (row) card.chosen = row.dataset.loudFrom;
    const act = event.target.closest("[data-loud]")?.dataset.loud;
    if (act === "remember") {
      const rows = rowsNow(), basis = rows.length ? loudBasis(rows) : "average";
      card.before = card.before ? null : { basis, levels: new Map(rows.map((r) => [r.id, r[basis]])) };
      if (card.before) again();
    } else if (act === "again") again();
    paint();
  });
  return paint;
}
