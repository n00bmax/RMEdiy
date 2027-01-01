/* ---- the strips' bars and peak numbers ----
 *
 * One canvas for each row, as wide as its strips and scrolling with them. Both
 * were elements before. Every change to one made the browser paint or sort
 * its strip again, and with 134 strips the mixer ran at 20 frames a second. */
let laneGeometry = null;
let lanesDirty = true;
function dropLanes() { laneGeometry = null; }
measured.push(dropLanes);
coloured.push(dropLanes);
/* A lane's bar and peak mark, in thousandths of the ruler. */
function setLevel(nodes, i, lit, peak) {
  const q = Math.round(lit * 10);
  const p = peak === null ? -1 : Math.round(peak * 10);
  if (nodes.levels[i * 2] === q && nodes.levels[i * 2 + 1] === p) return;
  nodes.levels[i * 2] = q;
  nodes.levels[i * 2 + 1] = p;
  lanesDirty = true;
}
/* What the bars show: the peak, TotalMix's RMS, or both. It is the mixer's own choice.
 * None of the meter-face settings reach these bars. */
const STRIP_METERS = ["peak", "rms", "both"];
const stripMeters = () => (STRIP_METERS.includes(meterOpts.mixerMeters) ? meterOpts.mixerMeters : "peak");
/* A lane with the RMS as its bar: `soft` is the peak above it, faint, or -1. Without a
 * reading it stays a peak meter, and the note beside the choice says so. */
function setSoft(nodes, i, lit) {
  const q = lit === null ? -1 : Math.round(lit * 10);
  nodes.soft ??= [];
  if ((nodes.soft[i] ?? -1) === q) return;
  nodes.soft[i] = q;
  lanesDirty = true;
}
const LEAN_ROOM = 9;
/* The balance of a pair, in quarters of a dB: by the RMS where there is one. */
function setLean(nodes, lean) {
  const q = lean === undefined || lean === null ? lean : Math.round(lean * 4) / 4;
  if (nodes.lean === q) return;
  nodes.lean = q;
  lanesDirty = true;
}
function showStripMeters() {
  $("#mix-balance").checked = meterOpts.mixerBalance;
  $("#mixer .mix-rows").dataset.balance = meterOpts.mixerBalance ? "1" : "0";
  const chosen = stripMeters();
  for (const b of $$("#mix-meters button")) {
    b.classList.toggle("is-active", b.dataset.meters === chosen);
    setPressed(b, b.dataset.meters === chosen);
  }
  for (const b of $$("#mix-point button")) {
    const on = (b.dataset.point === "pre") === (meterOpts.mixerPoint === "pre");
    b.classList.toggle("is-active", on);
    setPressed(b, on);
  }
  noteStripMeters();
}
/* A choice that cannot be followed now says so. */
function noteStripMeters() {
  const why = (meterOpts.mixerPoint === "pre" && preTrouble(stripMeters() !== "rms"))
    || (stripMeters() !== "peak" && !tmStatus().rms_feed?.live && "TotalMix sends no RMS now, so this is the peak. It needs the Network Remote port in Setup.") || "";
  $("#mix-meters-note").textContent = why;
  $("#mix-meters-note").hidden = !why;
  showTrim();
}
function wireStripMeters() {
  $("#mix-balance").addEventListener("change", (event) => {
    meterOpts.mixerBalance = event.target.checked;
    saveMeterOpts();
    showStripMeters();
    dropLanes();
    fitMixerHeight();
  });
  $("#mix-meters").addEventListener("click", (event) => {
    const button = event.target.closest("[data-meters]");
    if (!button) return;
    meterOpts.mixerMeters = button.dataset.meters;
    saveMeterOpts();
    showStripMeters();
  });
  $("#mix-point").addEventListener("click", (event) => {
    const button = event.target.closest("[data-point]");
    if (!button) return;
    meterOpts.mixerPoint = button.dataset.point;
    saveMeterOpts();
    forgetPeaks();
    showStripMeters();
  });
  showStripMeters();
}
/* Read before the frame writes anything, so it costs no layout. */
function laneScroll() {
  return STRIP_HOSTS.map((row) => $(row.host)?.scrollLeft || 0);
}
function measureLanes() {
  return STRIP_HOSTS.map((row) => measureLaneRow($(row.host), [...stripNodes.values()]
    .filter((n) => (row.dock ? n.dock : !n.dock && n.bus === row.bus && Boolean(n.pinned) === row.pinned))));
}
/* The canvas over the channels of one scrolling row, and where each has its meter. */
function measureLaneRow(host, strips) {
  if (!host || !host.clientWidth || !strips.length) return null;
  /* The canvas is as wide as the strips were, and a row that got shorter would
     stay scrolled past the last of them, with nothing in view to measure. */
  let canvas = host.querySelector("canvas.lanes");
  if (canvas) canvas.style.width = "0";
  const view = host.getBoundingClientRect();
  const columns = {};
  const cells = strips.map((nodes) => {
    const x = nodes.root.offsetLeft;
    const kind = nodes.narrow ? "narrow" : "wide";
    if (!columns[kind]) {
      // Strips outside the view are not laid out inside, so measure one that is.
      const at = nodes.root.getBoundingClientRect();
      const box = nodes.meter.getBoundingClientRect();
      if (at.right > view.left && at.left < view.right && box.height) {
        const num = nodes.peakBox.getBoundingClientRect();
        columns[kind] = {
          dx: box.left - at.left, w: box.width, top: box.top - view.top, h: box.height,
          num: num.height ? { dx: num.left - at.left + 5, w: num.width - 10, h: num.height, up: box.top - num.top } : null,
        };
      }
    }
    return { nodes, x, w: nodes.root.offsetWidth, kind };
  });
  const some = columns.wide || columns.narrow;
  if (!some) return null;
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.className = "lanes";
    canvas.setAttribute("aria-hidden", "true");
    host.append(canvas);
  }
  const width = Math.max(...cells.map((c) => c.x + c.w));
  const dpr = Math.min(screenScale(), 16000 / width);
  // The numbers are above the bars, so y is 0 at the top of the bars.
  const up = columns.wide?.num?.up || 0;
  const tall = some.h + up;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(tall * dpr);
  canvas.style.cssText = `width:${width}px;height:${tall}px;top:${some.top - up}px`;
  const ctx = canvas.getContext("2d");
  const sy = canvas.height / tall;
  ctx.setTransform(canvas.width / width, 0, 0, sy, 0, up * sy);
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const ramp = laneRamp(ctx, some.h);
  return { ctx, cells, columns, ramp, width, h: some.h, up, view: host.clientWidth };
}
/* Half the fader cap: the bar and the fader share one ruler. */
const LANE_INSET = 7;
/* One bar with its faint peak and its held mark. Levels are parts of the ruler, 0 to 1. */
function drawLaneBar(ctx, { at, wide, h, ramp, solid, lit, soft, held, mark = cssVar("--meter-peak", "#b388ff") }) {
  const travel = h - LANE_INSET * 2, foot = h - LANE_INSET;
  const stop = held === null ? null : held * travel;
  const bar = barBelowPeak(lit * travel, stop, travel);
  ctx.fillStyle = ramp;
  if (soft > 0) {
    const top = barBelowPeak(soft * travel, stop, travel);
    ctx.globalAlpha = 0.32;
    if (top > bar) ctx.fillRect(at, foot - top, wide, top - bar);
  }
  if (bar > 0) {
    // Slightly see-through, so the digits show as strongly as in TotalMix.
    ctx.globalAlpha = solid ? 1 : 0.78;
    ctx.fillRect(at, foot - bar, wide, bar);
  }
  ctx.globalAlpha = 1;
  if (stop === null) return;
  ctx.fillStyle = mark;
  ctx.fillRect(at, foot - stop - 1, wide, 2);
}
/* The ramp changes colour where the ruler has -20, -10, -3 and 0 dB. */
function laneRamp(ctx, h) {
  const ramp = ctx.createLinearGradient(0, h - LANE_INSET, 0, LANE_INSET);
  [["--meter-low", -20], ["--meter-mid", -10], ["--meter-high", -3], ["--meter-clip", 0]]
    .forEach(([name, db]) => ramp.addColorStop(rulerPercent(db) / 100, cssVar(name, "#0ff")));
  return ramp;
}
/* The held peak of one side of a channel. */
function heldMark(channel, key, i, sides, db, now) {
  return preHeld(key) ?? deviceHold(sides > 1 ? `${channel}${i ? "R" : "L"}` : channel, db)
    ?? peakFor(`${channel}:${i}`, heldFrom(key, db, now), now);
}
function drawLanes(scrolled) {
  if (!laneGeometry) { laneGeometry = measureLanes(); lanesDirty = true; }
  const from = scrolled.join();
  if (!lanesDirty && drawLanes.from === from) return;
  lanesDirty = false;
  drawLanes.from = from;
  laneGeometry.forEach((row, r) => { if (row && !drawLaneRow(row, scrolled[r])) dropLanes(); });
}
/* Answers false when a channel came into view that was not measured yet. */
function drawLaneRow(row, scrolled, balance = meterOpts.mixerBalance) {
  const room = balance ? LEAN_ROOM : 0;
  let whole = true;
  const mark = cssVar("--meter-peak", "#b388ff");
  const loop = cssVar("--warn", "#ffb020");
  const ink = cssVar("--text-dim", "#9fb0c0");
  const clip = cssVar("--meter-clip", "#ff3b30");
  const { ctx, h } = row;
  const left = scrolled - row.view / 2;
  const right = scrolled + row.view * 1.5;
  ctx.clearRect(0, -row.up, row.width, h + row.up);
  for (const { nodes, x, w, kind } of row.cells) {
    if (x + w < left || x > right) continue;
    const column = row.columns[kind];
    if (!column) { whole = false; continue; }
    const loops = nodes.loops * 4;
    const n = nodes.lanes;
    if (column.num) {
      const each = column.num.w / n;
      const y = (column.num.h - room) / 2 - column.num.up;
      ctx.globalAlpha = 1;
      if (n === 2 && balance) {
        const wide = Math.min(56, column.num.w);
        drawBalanceMark(ctx, x + column.num.dx + (column.num.w - wide) / 2, y + 12, wide, nodes.lean, LEAN_RANGE);
      }
      nodes.texts.forEach((text, i) => {
        if (!text) return;
        const mid = x + column.num.dx + each * (i + 0.5);
        const over = nodes.overs?.[i];
        if (over) {
          ctx.fillStyle = clip;
          ctx.fillRect(mid - each / 2 + 1, y - 6.5, each - 2, 13);
        }
        ctx.fillStyle = over ? "#fff" : ink;
        ctx.fillText(text, mid, y + 0.5);
      });
    }
    const lane = Math.min(Math.max(12, Math.round(column.w * 0.38)), Math.floor((column.w - 2 - loops - (n - 1) * 2) / n));
    const x0 = Math.round(x + column.dx + (column.w - loops - n * lane - (n - 1) * 2) / 2);
    for (let i = 0; i < n + nodes.loops; i += 1) {
      const isLoop = i >= n;
      const at = isLoop ? x + column.dx + column.w - loops + (i - n) * 4 : x0 + i * (lane + 2);
      const wide = isLoop ? 3 : lane;
      const peak = nodes.levels[i * 2 + 1], soft = nodes.soft?.[i] ?? -1;
      drawLaneBar(ctx, { at, wide, h, ramp: isLoop ? loop : row.ramp, solid: isLoop, lit: (nodes.levels[i * 2] || 0) / 1000,
        soft: Math.max(0, soft) / 1000, held: peak >= 0 ? peak / 1000 : null, mark });
    }
  }
  return whole;
}
/* Takes one channel's levels into its nodes, and gives the peak of each side. */
function readStripMeter(key, nodes, now, show, balance = meterOpts.mixerBalance) {
  /* One value per lane, read from the group's own member keys. Reading
   * the leader's key alone and letting the painter copy it across is
   * what made a stereo pair draw two identical bars, which is exactly
   * the reading a pair exists to disprove. */
  /* The face is named rather than defaulted. meterValues already falls
   * back to "digital", so this changes nothing today - it is here so
   * that giving the mixer its own jitter delay later is one argument
   * and not a hunt for which call sites were relying on the default. */
  const values = (nodes.keys || [key]).map((k) => {
    const v = meterValues(k, "digital");
    return v.length ? Math.max(...v) : undefined;
  });
  const averages = (nodes.keys || [key]).map((k) => (show === "peak" && !balance ? undefined : rmsReading([k], now, "digital")?.avg));
  if (nodes.lanes === 2 && balance) {
    const sides = averages.every((v) => v !== undefined) ? averages : values.map((v, i) => (v === undefined ? NO_LEVEL : ballistic(`strip:${key}:${i}`, v, now)));
    const [a, b] = sides.map((v) => Math.max(MIN_DB, v));
    setLean(nodes, Math.max(a, b) <= MIN_DB ? null : a - b);
  }
  let clipped = false;
  for (let i = 0; i < nodes.lanes; i += 1) {
    const raw = values[i], average = averages[i];
    if (raw === undefined) { setLevel(nodes, i, 0, null); setSoft(nodes, i, null); continue; }
    const db = ballistic(`strip:${key}:${i}`, raw, now);
    // The lamp is about the same place in the channel as the bar and its mark.
    if ((preHeld((nodes.keys || [key])[i] ?? key) ?? Math.max(raw, db)) >= FULL_SCALE_DB) clipped = true;
    let peak = null;
    if (state.peakHold) {
      const held = heldMark(key, (nodes.keys || [key])[i] ?? key, i, values.length, db, now);
      if (held > METER_END) peak = rulerPercent(held);
    }
    setLevel(nodes, i, rulerPercent((show === "peak" ? undefined : average) ?? db), peak);
    setSoft(nodes, i, show === "both" && average !== undefined ? rulerPercent(db) : null);
  }
  /* The loopback mirror, once for the strip and outside the per-lane
   * loop - a loopback-fed input usually has nothing of its own, that
   * being the point of loopback, so a lane with no reading returns
   * early and the mirror would never be drawn at all. Keyed on the
   * output so it never shares a ballistic with whatever the socket
   * itself is carrying. */
  if (nodes.loops) {
    /* Each mirror lane reads the output that matches its own strip
     * lane: in/14 mirrors out/14 and in/15 mirrors out/15, because a
     * stereo pair's loopback is two channels. Keyed on the output so
     * it never shares a ballistic with whatever the socket itself is
     * carrying - which may be live at the same time. */
    (nodes.keys || [key]).forEach((memberKey, i) => {
      if (i >= nodes.loops) return;
      const chan = state.channelsByKey?.get(memberKey);
      const outKey = chan ? `out/${chan.index}` : null;
      const lv = outKey ? meterValues(outKey, "digital") : [];
      const lraw = lv.length ? Math.max(...lv) : undefined;
      const lavg = show === "peak" || !outKey ? undefined : rmsReading([outKey], now, "digital")?.avg;
      setLevel(nodes, nodes.lanes + i, lraw === undefined ? 0 : rulerPercent(lavg ?? ballistic(`loop:${outKey}`, lraw, now)), null);
    });
  }
  nodes.meter.classList.toggle("is-clipped", clipped);
  // One peak number per lane, as TotalMix prints them. A stereo strip
  // shows its two sides separately: the whole point of a pair on one
  // strip is being able to see the two halves differ.
  for (let i = 0; i < nodes.lanes; i += 1) {
    const db = values[i];
    const over = db !== undefined && db >= -0.2;
    if (!textFrame && !over) continue;
    // An overload is one of the peak, and shows whatever the number is.
    const figure = show === "rms" && !over ? averages[i] ?? db : db;
    const text = figure === undefined || figure <= -99 ? "" : figure.toFixed(1);
    nodes.overs ??= [];
    if (nodes.texts[i] === text && nodes.overs[i] === over) continue;
    nodes.texts[i] = text;
    nodes.overs[i] = over;
    lanesDirty = true;
  }
  return values;
}
function paintStripMeters(now) {
  // Pure: none of the meter-face settings reach the mixer.
  const show = stripMeters();
  if (movingStrip) laneGeometry = null;
  const scrolled = laneScroll();
  const rows = {};
  for (const [key, nodes] of stripNodes) {
    const values = readStripMeter(key, nodes, now, show);
    if (textFrame) {
      const row = rows[nodes.bus] ??= { live: 0, best: NO_LEVEL, key: null };
      const top = Math.max(...values.map((v) => v ?? NO_LEVEL));
      if (nodes.levels.slice(0, nodes.lanes * 2).some((q, i) => i % 2 === 0 && q > 0)) row.live += 1;
      if (top > row.best) { row.best = top; row.key = key; }
    }
  }
  drawLanes(scrolled);
  if (textFrame) paintRowInfo(rows);
}
/* How many strips in a row show a level, and which is the loudest now. */
function paintRowInfo(rows) {
  for (const { bus } of MIX_ROWS) {
    const row = rows[bus];
    const name = row?.key ? state.channelsByKey.get(row.key)?.name : "";
    setLine($(`#mix-info-${bus}`), !row ? "" : `${row.live} with signal`
      + (name && row.live ? ` · loudest ${name} ${row.best.toFixed(1)} dBFS` : ""));
  }
}
