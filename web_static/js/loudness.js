/* Comparing channels by how loud they are: the Loudness card for dashboards.
 *
 * Two sources, and a figure is missing where its source is. TotalMix's own RMS
 * covers every channel. The audio the computer has gives the standard's figures, LUFS
 * and true peak, for the channels it carries. Pauses count for neither. */

const LOUD_GATE = -70;
// A range needs some music to mean anything: 20 seconds, in tenths.
const LOUD_RANGE_MIN = 200;
/* The cells that cards drew lately. Each card has its own, since each was started at
 * its own time, and a cell is known by its channels: "pb/62,pb/63". */
const loudLive = new Set();
const cellID = (cell) => cell.keys.join(",");
function newLoudCell(keys) {
  return { id: keys.join(","), on: measuredElsewhere(keys), keys, at: -1e9, power: 0, n: 0, held: -Infinity, sides: [], recent: [], blockAt: -1e9, run: null, seen: 0, missed: 0, shorts: new Map(), bins: new Map(), truePeak: -Infinity };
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
  return [...new Set(loudShown(now).filter((c) => measuredTogether(c.keys)).map((c) => c.id))].sort();
}
whatShows("loud", loudnessWanted);
const powerOf = (db) => 10 ** (db / 10);
const dbOf = (power) => 10 * Math.log10(power);

/* TotalMix holds the peak beside its RMS, so the first ones can be from before the card
 * was started. One that rose is new. One that never does is a steady tone, and counts
 * once every hold is over. */
const HELD_OVER_MS = 10000;
function ownPeak(side, peak, now) {
  side.own ||= peak > side.last + 0.05 || now - side.since > (levelsAreRemote() ? 300 : HELD_OVER_MS);
  side.last = peak;
  return side.own ? peak : -Infinity;
}
/* A frame of TotalMix's RMS. A pair is the mean of both sides' power. */
function noteRMSFrame(frame, now) {
  for (const c of loudShown(now)) {
    const sides = c.keys.map((key) => frame[key]);
    if (!sides.every(Boolean)) continue;
    const peaks = sides.map((s, i) => ownPeak(c.sides[i] ??= { since: now, last: s[1], own: false }, s[1], now));
    const power = sides.reduce((sum, s) => sum + powerOf(s[0]), 0) / sides.length;
    if (dbOf(power) < LOUD_GATE) continue;
    c.power += power;
    c.n += 1;
    c.held = Math.max(c.held, ...peaks);
  }
}
/* The tenths of a second a reading adds to what a cell had. Each comes in several
 * frames, so one lost frame loses nothing. What was there when the cell began is not
 * counted. After a break nothing may be joined across it: `recent` starts again. */
function newTenths(c, r) {
  const begun = c.run !== null;
  if (c.run !== r.run) {
    if (begun && r.lost) c.missed += 1;
    if (begun) c.truePeak = Math.max(c.truePeak, ...(r.tail || []));
    c.run = r.run;
    c.recent = [];
    c.seen = begun ? 0 : r.n;
  }
  const fresh = r.n - c.seen;
  c.seen = r.n;
  if (fresh > r.b.length) {
    c.missed += 1;
    c.recent = [];
  }
  return Math.min(fresh, r.b.length);
}
/* A bin is a tenth of a dB. Its blocks are kept one by one until there are many, and
 * from then on in steps of a thousandth: a day is not a million numbers. */
const LOUD_BIN_LIST = 200;
function addToBin(bin, power) {
  if (!bin.fine) {
    bin.all.push(power);
    if (bin.all.length <= LOUD_BIN_LIST) return;
    const list = bin.all;
    bin.all = [];
    bin.fine = new Map();
    for (const p of list) addToBin(bin, p);
    return;
  }
  const at = Math.floor(dbOf(power) * 1000);
  const step = bin.fine.get(at) || { n: 0, power: 0 };
  step.n += 1;
  step.power += power;
  bin.fine.set(at, step);
}
/* The loudness of finished tenths of a second. The standard judges 0.4 s at a
 * time, each starting a tenth after the one before. */
function noteLoudness(frame, now) {
  for (const c of loudShown(now)) {
    const r = frame?.[c.id], fresh = r ? newTenths(c, r) : 0;
    if (!fresh) continue;
    c.blockAt = now;
    c.truePeak = Math.max(c.truePeak, ...r.p.slice(-fresh));
    for (const block of r.b.slice(-fresh)) {
      c.recent.push(powerOf(block));
      if (c.recent.length > 30) c.recent.shift();
      if (c.recent.length === 30) noteRange(c.shorts, c.recent.reduce((a, b) => a + b, 0) / 30);
      if (c.recent.length < 4) continue;
      const power = c.recent.slice(-4).reduce((a, b) => a + b, 0) / 4;
      if (dbOf(power) <= LOUD_GATE) continue;
      const key = Math.floor(dbOf(power) * 10);
      const bin = c.bins.get(key) || { power: 0, n: 0, low: Infinity, high: 0, all: [], fine: null };
      bin.power += power;
      bin.n += 1;
      bin.low = Math.min(bin.low, power);
      bin.high = Math.max(bin.high, power);
      addToBin(bin, power);
      c.bins.set(key, bin);
    }
  }
}
/* Integrated loudness: the mean of everything that is less than 10 LU below the mean
 * of everything. The bins only save time. The one the gate falls into is looked at
 * one by one, so rounding never decides what counts. */
function integratedLoudness(bins) {
  const mean = (gate) => {
    let n = 0, power = 0;
    for (const b of bins.values()) {
      if (b.high <= gate) continue;
      if (b.low > gate) { n += b.n; power += b.power; continue; }
      const parts = b.fine ? [...b.fine.values()] : b.all.map((p) => ({ n: 1, power: p }));
      for (const p of parts) if (p.power / p.n > gate) { n += p.n; power += p.power; }
    }
    return n ? power / n : 0;
  };
  const all = mean(0);
  return all ? dbOf(mean(all / 10)) : null;
}
/* How far apart the quiet and the loud parts are, after EBU Tech 3342: from the 10th to
 * the 95th part in a hundred of all three second values, without silence and without
 * what is more than 20 LU below the mean. */
const RANGE_STEP = 0.05;
function noteRange(shorts, power) {
  const db = dbOf(power);
  if (db <= LOUD_GATE) return;
  const at = Math.round(db / RANGE_STEP), had = shorts.get(at) || { n: 0, power: 0 };
  had.n += 1;
  had.power += power;
  shorts.set(at, had);
}
function loudnessRange(shorts) {
  const all = [...shorts.entries()].sort((a, b) => a[0] - b[0]);
  const count = all.reduce((sum, [, s]) => sum + s.n, 0);
  if (count < LOUD_RANGE_MIN) return null;
  const gate = dbOf(all.reduce((sum, [, s]) => sum + s.power, 0) / count) - 20;
  const kept = all.filter(([at]) => at * RANGE_STEP >= gate), n = kept.reduce((sum, [, s]) => sum + s.n, 0);
  const part = (share) => {
    let left = Math.round((n - 1) * share);
    for (const [at, s] of kept) { if (left < s.n) return at * RANGE_STEP; left -= s.n; }
    return kept.at(-1)[0] * RANGE_STEP;
  };
  return part(0.95) - part(0.1);
}
function loudFigures(card, cell, now) {
  const c = loudCell(card, cell);
  c.at = now;
  loudLive.add(c);
  const average = c.n ? dbOf(c.power / c.n) : null;
  const live = now - c.blockAt < 1000, fresh = live && c.recent.length === 30;
  const moment = live && c.recent.length >= 4 ? dbOf(c.recent.slice(-4).reduce((a, b) => a + b, 0) / 4) : null;
  const short = fresh ? dbOf(c.recent.reduce((a, b) => a + b, 0) / 30) : null;
  return {
    average, dynamics: average === null || c.held === -Infinity ? null : c.held - average,
    lufs: integratedLoudness(c.bins), range: loudnessRange(c.shorts),
    moment: moment !== null && moment > LOUD_GATE ? moment : null, short: short !== null && short > LOUD_GATE ? short : null,
    truePeak: c.truePeak > -100 ? c.truePeak : null, missed: c.missed,
  };
}

/* What the difference is taken from: LUFS where every row has its own, or else the
 * average. Never one row's against another's. LUFS measured on another channel has
 * that channel's volume in it, and says nothing about this one's. */
function loudBasis(rows) {
  return rows.length && rows.every((r) => r.lufs !== null && !r.on) ? "lufs" : "average";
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
    ["Dynamics", "The highest peak above that average, in dB. Small means strongly compressed. TotalMix's RMS of a full scale sine is 0 dBFS, so a sine reads 0 here and not 3."],
    ...(measured ? [["LUFS", "Loudness since the start, after ITU-R BS.1770, before TotalMix's faders for playback"], ["0.4 s", "Loudness of the last 0.4 seconds, in LUFS"], ["3 s", "Loudness of the last three seconds, in LUFS"],
      ["Range", "Loudness range in LU, after EBU Tech 3342: how far apart the quiet and the loud parts are. It appears after 20 seconds of music."],
      ["True peak", "The highest level between the samples too, in dBTP"]] : []),
    [card.before ? "Change" : "Difference", card.before ? `From the remembered figures, by ${basis === "lufs" ? "LUFS" : "average"}` : `From ${first.name}, by ${basis === "lufs" ? "LUFS" : "average"}. Press a channel to compare with that one.`]];
  const body = rows.map((r) => {
    const diff = loudDifference(r, rows, basis, card.before, first.id);
    return `<tr${!card.before && r === first ? ' data-chosen="1"' : ""}><td><button type="button" data-loud-from="${esc(r.id)}">${esc(r.name)}</button></td>`
      + `<td>${loudText(r.average)}</td><td>${loudText(r.dynamics)}</td>`
      + (measured ? `<td${r.on ? ` title="Measured on ${esc(r.on)}"` : ""}>${loudText(r.lufs)}${r.on ? "*" : ""}</td><td>${loudText(r.moment ?? null)}</td><td>${loudText(r.short)}</td><td>${loudText(r.range ?? null)}</td><td>${loudText(r.truePeak)}</td>` : "")
      + `<td><b>${signedText(diff)}</b></td></tr>`;
  }).join("");
  const on = rows.filter((r) => r.measured && r.on).map((r) => `${r.name} on ${r.on}`);
  return `<div class="session-list loud-list"><table><thead><tr>${head.map(([name, title]) => `<th title="${esc(title)}">${name}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>${on.length ? `<p class="hint">* LUFS and true peak measured on another channel and with that channel's volume: ${esc(on.join(", "))}.</p>` : ""}</div>`;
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
    const now = performance.now();
    if (state.status?.totalmix?.rms_feed?.port) askForRMS();
    return cells().map((cell) => ({ id: cellID(cell), name: cell.label, measured: measuredTogether(cell.keys), on: measuredElsewhere(cell.keys), ...loudFigures(card, cell, now) }));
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
    const missed = Math.max(0, ...rows.map((r) => r.missed)), left = rows.some((r) => r.measured && audioLeftOut([r.id]));
    setText(note, `since ${clockTime(card.since)}${missed ? `. LUFS: ${missed} gap${missed === 1 ? "" : "s"} in the measurement` : ""}${left ? `. ${AUDIO_FULL}` : ""}`);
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
