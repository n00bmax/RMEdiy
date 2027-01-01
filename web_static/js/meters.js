/* Walls of meters: the Meters page and the Overview list. */

function bridgeChannels() {
  return state.channels.filter((ch) => {
    if (state.meterBus !== "all" && ch.type !== state.meterBus) return false;
    if (state.hideIdle && !channelIsActive(ch, performance.now())) return false;
    return true;
  });
}
let bridgeHeight = 0;   // measured once per layout, see invalidateWidths
measured.push(() => { bridgeHeight = 0; });
/* The channel drawn at a place on the bridge, as it was last painted. */
let bridgeSlots = { width: 0, keys: [] };
/* Which channels of the bridge are in view, where they do not all fit. */
function showBridgeRange() {
  const wrap = $("#bridge-wrap");
  const { width, keys } = bridgeSlots;
  const fits = !width || 32 + keys.length * width <= wrap.clientWidth;
  setHidden($("#bridge-nav"), fits);
  if (fits) return;
  const first = Math.max(0, Math.ceil((wrap.scrollLeft - 32) / width));
  const last = Math.min(keys.length, Math.max(first + 1, Math.floor((wrap.scrollLeft + wrap.clientWidth - 42) / width)));
  setText($("#bridge-range"), `${first + 1}\u2013${last} of ${keys.length}`);
}
function wireBridgeBanks() {
  const wrap = $("#bridge-wrap");
  wrap.addEventListener("scroll", showBridgeRange, { passive: true });
  $("#bridge-nav").addEventListener("click", (event) => {
    const way = Number(event.target.closest("[data-bank]")?.dataset.bank || 0);
    const whole = Math.max(1, Math.floor((wrap.clientWidth - 42) / bridgeSlots.width));
    if (way) wrap.scrollBy({ left: way * whole * bridgeSlots.width, behavior: "smooth" });
  });
}
const bridgeKeyAt = (x) => bridgeSlots.keys[Math.floor((x - 32) / bridgeSlots.width)];
function paintBridge(now) {
  const canvas = $("#bridge");
  const channels = bridgeChannels();
  const wide = hostWidth(canvas, 800) - 20;
  const slot = Math.max(22, Math.min(96, (wide - 34) / Math.max(1, channels.length)));
  const cssW = Math.max(wide, channels.length * slot + 34);
  if (!bridgeHeight) {
    const above = canvas.getBoundingClientRect().top + (window.scrollY || 0);
    bridgeHeight = clamp(window.innerHeight - above - 36, 320, 900) || 360;
  }
  const cssH = bridgeHeight;
  const real = hidpi(canvas, cssW, cssH);
  const part = seenPart(canvas, now);
  const ctx = real;
  const t = theme();
  const colour = (n) => t[n] || "#888";
  ctx.clearRect(0, 0, cssW, cssH);

  const top = 12;
  const bottom = cssH - 92;   // room for a rotated name
  const height = bottom - top;
  const floor = meterFloor(now);

  ctx.font = `11px ${CANVAS_FONT}`;
  ctx.strokeStyle = colour("--line");
  ctx.fillStyle = colour("--text-faint");
  const marks = floor >= 90 ? [0, -12, -24, -36, -48, -60, -72, -84]
    : floor >= 60 ? [0, -6, -12, -18, -24, -30, -40, -50, -60]
      : [0, -3, -6, -9, -12, -18, -24, -30, -40];
  for (const db of marks) {
    if (-db > floor) continue;
    const y = top + height - (meterPercent(db, floor) / 100) * height;
    ctx.globalAlpha = db === 0 ? 0.8 : 0.35;
    ctx.beginPath(); ctx.moveTo(30, y); ctx.lineTo(cssW, y); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
    ctx.fillText(String(db), 2, y + 4);
  }

  if (!channels.length) {
    ctx.fillStyle = colour("--text-faint");
    ctx.textAlign = "center";
    ctx.fillText("no channels reporting", cssW / 2, cssH / 2);
    return;
  }

  const barWidth = Math.min(56, slot - 7);
  const moved = bridgeSlots.width !== slot || bridgeSlots.keys.length !== channels.length;
  bridgeSlots = { width: slot, keys: channels.map((ch) => ch.key) };
  if (moved) showBridgeRange();
  const gradient = real.createLinearGradient(0, bottom, 0, top);
  gradient.addColorStop(0, colour("--meter-low"));
  gradient.addColorStop(0.55, colour("--meter-low"));
  gradient.addColorStop(0.74, colour("--meter-mid"));
  gradient.addColorStop(0.9, colour("--meter-high"));
  gradient.addColorStop(1, colour("--meter-clip"));
  const groups = channelGroups().byKey;
  const shown = new Set(bridgeSlots.keys);
  const plainName = (c) => ownLabel(c.key) || c.name.replace(/^(Input|Playback|Output) /, (m) => m[0]);
  channels.forEach((ch, i) => {
    const x = 32 + i * slot;
    const unseen = x + slot < part.left || x - slot > part.right;
    const values = meterValues(ch.key);
    if (!unseen) { ctx.fillStyle = colour("--meter-track"); ctx.fillRect(x, top, barWidth, height); }

    const alarm = alarmFor(groups.get(ch.key)?.members[0].key ?? ch.key);
    const alarmY = alarm === null || alarm < -floor ? null : bottom - (meterPercent(alarm, floor) / 100) * height;
    let over = false;
    const halves = values.length === 1 ? [values[0]] : values;
    const half = halves.length > 1 ? (barWidth - 1) / 2 : barWidth;
    halves.forEach((rawDB, side) => {
      const db = ballistic(`bridge:${ch.key}:${side}`, rawDB, now);
      const peak = !state.peakHold ? NO_LEVEL
        : deviceHold(halves.length > 1 ? `${ch.key}${side ? "R" : "L"}` : ch.key, db)
          ?? peakFor(`bridge:${ch.key}:${side}`, heldFrom(halves.length > 1 ? `${ch.key}${side ? "R" : "L"}` : ch.key, db, now), now);
      if (unseen) return;
      const mark = peak > -floor ? (meterPercent(peak, floor) / 100) * height : null;
      const barHeight = Math.max(0, barBelowPeak((meterPercent(db, floor) / 100) * height, mark, height));
      ctx.fillStyle = gradient;
      ctx.fillRect(x + side * (half + 1), bottom - barHeight, half, barHeight);
      if (alarmY !== null && db >= alarm) {   // the part above the alert level
        over = true;
        ctx.fillStyle = colour("--warn");
        ctx.fillRect(x + side * (half + 1), bottom - barHeight, half, Math.max(0, alarmY - bottom + barHeight));
      }

      if (mark !== null) {
        ctx.fillStyle = peak >= -0.2 ? colour("--meter-clip") : colour("--meter-peak");
        ctx.fillRect(x + side * (half + 1), bottom - mark - 1, half, 2);
      }
    });

    if (unseen) return;
    if (alarmY !== null) { ctx.fillStyle = colour("--warn"); ctx.fillRect(x - (slot - barWidth) / 2, alarmY, slot, 1); }

    ctx.save();
    ctx.translate(x + barWidth / 2, bottom + 8);
    ctx.rotate(-Math.PI / 2.5);
    ctx.textAlign = "right";
    ctx.fillStyle = ch.mute ? colour("--bad") : over ? colour("--warn") : colour("--text-faint");
    const pair = groups.get(ch.key);
    // The right half goes without a name only while the left one stands beside it.
    const left = pair && pair.members[0].key !== ch.key ? pair.members[0] : null;
    const label = !left ? plainName(ch) : shown.has(left.key) ? "" : `${plainName(left)} R`;
    ctx.fillText(label.length > 15 ? `${label.slice(0, 14)}…` : label, 0, 0);
    ctx.restore();
  });
}
/* The channels of the main output: the one the control room calls Main, or
 * until TotalMix has said, the first it routes to. */
function mainOutKeys() {
  const main = ctlValue("/controlroom/mainout");
  const at = main !== null && main >= 0 ? main : state.mainDestination;
  if (at === undefined || at === null) return [];
  return channelGroups().byKey.get(`out/${at}`)?.members.map((ch) => ch.key) || [];
}
/* The Signal list as a wall of VU dials.
 *
 * "Analogue" means a needle, not a softer bar - the same drawVU the surround
 * panel uses, laid out in a grid over whichever channels the filter shows. */
/* The cell grid for a wall of faces.
 *
 * An upright meter wants a narrow tall cell and a horizontal one wants a
 * wide short cell, so the natural cell size is a function of both the face
 * and the orientation - which is why this is one calculator rather than a
 * pair of magic numbers at each call site. */
function meterGrid(width, count, style, pairs = false) {
  const gap = 8;
  const vertical = isVertical();
  /* The ADI-8 QS's ladder has a fixed eight segments and a legend under
   * them, so its natural size is its own - and it has no vertical form,
   * because its legend is eight thresholds wide and would be unreadable
   * turned on its side. It ignores the orientation for that reason. */
  /* An upright face is the horizontal one turned on its side: the cell
   * is the horizontal cell transposed, so a bar is as thick and as long
   * whichever way up it is drawn. The Dorrough's 260x62 strip stands as
   * 62x260. The digital ladder's 240x34 stands as 46x240 rather than 34,
   * because its upright bar takes four pads out of the width and needs 46
   * to reach the 14px the horizontal bar is. */
  const perCell = style === "adi8qs" ? 260
    : style === "dorrough"
    ? (vertical ? (pairs ? 100 : 62) : 260)
    : style === "analogue" ? 176
    : (vertical ? 46 : 240);
  const fit = Math.max(1, Math.floor((width + gap) / (perCell + gap)));
  const cols = Math.max(1, Math.min(count || 1, meterOpts.columns || fit));
  /* An upright meter does not widen at all. Stretching it to the room
   * available made a wall with fewer cells than room - one Main Out
   * across a dash, or fewer columns than fit - into slabs: a stereo
   * Dorrough 2,500px wide, and after a cap of twice its width, still a
   * bar several times thicker than the same meter lying down. The space
   * is left beside the meters instead. A horizontal strip has no such
   * limit; it is meant to run the width. */
  const maxW = uprightFace(style, vertical) ? perCell : style === "analogue" ? PLATE_MOST : Infinity;
  const cellW = Math.min(maxW, (width - gap * (cols - 1)) / cols);
  return { cols, cellW, cellH: cellHeightFor(style, cellW, vertical, pairs), gap, maxW };
}
/* The shortest an upright cell is squeezed to when a box is too short
 * for its natural height. layout-check tests every upright face at it. */
const UPRIGHT_MIN_H = 110;
const DIAL_MIN_H = 84;
/* Whether a face is drawn upright, which is what caps its cell width. */
function uprightFace(style, vertical = isVertical()) {
  return vertical && (style === "dorrough" || style === "digital");
}
/* A face's natural height for a cell width. One function, because
 * paintFaceGrid recomputes the width when a card pins its columns, and a
 * second copy of these numbers there is how the two would drift. */
function cellHeightFor(style, cellW, vertical = isVertical(), pairs = false) {
  if (style === "adi8qs") return 48;
  if (style === "analogue") return Math.max(DIAL_MIN_H, cellW * PLATE_RATIO);
  // Upright: the horizontal cell's width, as the cell is that one
  // transposed - not a multiple of its own width, which grew with it.
  // A pair needs room for the fine scale between its bars.
  if (style === "dorrough") return vertical ? 260 : pairs ? 74 : 62;
  return vertical ? 240 : 34;
}
/* Collapse the visible channel list into cells, pairing stereo halves exactly
 * the way the mixer strips do. Without this the canvas faces walked the raw
 * channel list and drew "Spotify" and "Playback 64" as two separate meters,
 * while the mixer showed the one strip they really are. */
function signalCells(channels) {
  const { byKey } = channelGroups();
  const seen = new Set();
  const cells = [];
  for (const ch of channels) {
    const group = byKey.get(ch.key);
    if (!group) {
      cells.push({ key: ch.key, keys: [ch.key], label: shortName(ch) });
      continue;
    }
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    cells.push({
      key: group.key,
      keys: group.members.map((m) => m.key),
      label: ownLabel(group.key) || group.name || shortName(group.members[0]),
    });
  }
  return cells;
}
/* forceCols lets a dash card pin its own column count. meterGrid's own
 * answer is the right default for a wall that fills the page, but a card
 * showing one receiver's eight returns usually wants them in one row. */
/* The meter wall, and the only code that draws one.
 *
 * A cell is {key, keys, label} and nothing else, so anything that can produce
 * a list of those gets a wall for free - which is the point. Main Out used to
 * be a second copy of this function with its own grid arithmetic, its own
 * resolveLevel loop and its own drawFace loop, differing only in where the
 * channels came from and what the cells were called. Two copies of a layout
 * calculation drift: this one already had the 8px gutter and the meterGrid
 * cell sizes while Main Out still carried a flat 90px floor.
 *
 * Returns the loudest displayed level, or null, because a caller that wants
 * to print a number should read the one the faces drew rather than start a
 * second integrator for it.
 */
/* The grid itself: sizes the canvas, lays the cells out and draws a face in
 * each. It takes levels that are already resolved, because the two walls get
 * theirs from different places - the Signal and dash walls resolve a list of
 * meter keys, the surround wall is handed the levels paintSurround already
 * resolved once for the scope and the balance rows. Everything after that
 * point was identical and was written twice, so the gutter, the meterGrid
 * cell sizes and the minimum height all had to be kept in step by hand.
 */
/* Whether a meter key is one of an ADI-8 QS's channels. The converter
 * reports a band, not a level, so its channels are drawn with its own
 * ladder whatever face the meters around them use. */
function isADI8QSKey(key) {
  const parts = String(key || "").split("/");
  if (parts.length !== 5 || parts[0] !== "madi" || (parts[3] !== "ad" && parts[3] !== "da")) return false;
  const unit = madiUnitFor(`${parts[1]}/${parts[2]}`);
  return !!unit && /adi-?8\s*qs/i.test(unit.model || "");
}
function paintFaceGrid(now, canvas, levels, chosenStyle, opts = {}) {
  if (!canvas || !canvas.parentElement) return;
  // A wall of nothing but converter channels takes the ladder's own cell
  // size; a mixed one keeps the chosen face's and fits the ladder in it.
  // Among digital rows the ladder is a row too, and among needles a dial.
  const ladder = chosenStyle === "analogue" ? "adi8qs-dial" : chosenStyle === "digital" && !isVertical() ? "adi8qs-bar" : "adi8qs";
  if (chosenStyle === "analogue") levels = levels.flatMap(vuHalves);
  let own = levels.map((l) => isADI8QSKey(l.key));
  const style = ladder === "adi8qs" && levels.length && own.every(Boolean) ? "adi8qs" : chosenStyle;
  const width = Math.max(opts.minWidth || 240, hostWidth(canvas, opts.fallbackWidth || 640));
  const pairs = levels.some(dorroughIsPair);
  const grid = meterGrid(width, levels.length, style, pairs);
  const { gap } = grid;
  let cellH = grid.cellH;
  let cols = grid.cols;
  // Six speakers as three and three, not five and one.
  if (opts.evenRows && !meterOpts.columns) while (levels.length % cols) cols -= 1;
  if (opts.forceCols > 0) cols = Math.min(opts.forceCols, Math.max(1, levels.length));
  // A horizontal Dorrough is a wide strip, so a narrow wall stacks it
  // rather than sitting two side by side. An upright one is a narrow bar,
  // and stacking it gave the one bar the whole width of the card.
  // In a dash card too low for that they stay side by side, or the second is cut off.
  const box = canvas.dataset.dash === undefined ? 0 : hostHeight(canvas, 0);
  const tall = levels.length * (cellHeightFor(style, width, isVertical(), pairs) + gap) - gap;
  const stack = opts.stackDorrough && style === "dorrough" && !uprightFace(style) && !(box > 0 && box < tall);
  if (stack) cols = 1;
  cols = Math.max(1, Math.min(cols, Math.max(1, levels.length)));
  let cellW = grid.cellW;
  if (cols !== grid.cols || opts.forceCols || stack) {
    cellW = Math.min(grid.maxW, (width - (cols - 1) * gap) / cols);
    cellH = cellHeightFor(style, cellW, isVertical(), pairs);
  }
  if (opts.scale && style === "digital" && !isVertical()) cellH = 50;   // room for a scale
  /* Dials in a low dash card: more of them side by side, down to the smallest
   * that still reads, before any is left out. */
  const least = uprightFace(style) ? UPRIGHT_MIN_H : style === "analogue" ? DIAL_MIN_H : cellH;
  if (box > 0 && style === "analogue" && !meterOpts.columns && !opts.forceCols) {
    while (cols < levels.length && Math.ceil(levels.length / cols) * (least + gap) - gap > box
      && (width - cols * gap) / (cols + 1) >= 100) cols += 1;
    cellW = Math.min(grid.maxW, (width - (cols - 1) * gap) / cols);
    cellH = cellHeightFor(style, cellW, isVertical(), pairs);
  }
  // The two dials of a pair stay in one row; what that leaves free at its end stays free.
  if (levels.some((l) => l.half === 0)) {
    cols = Math.max(2, cols);
    if (cols !== grid.cols) cellW = Math.min(cellW, (width - (cols - 1) * gap) / cols);
    cellH = Math.min(cellH, cellHeightFor(style, cellW, isVertical(), pairs));
    levels = levels.reduce((all, l) => (all.push(...(l.half === 0 && all.length % cols === cols - 1 ? [null, l] : [l])), all), []);
    own = levels.map((l) => !!l && isADI8QSKey(l.key));
  }
  const rows = Math.ceil(levels.length / cols) || 1;
  /* fillHeight: take the box's height rather than the cell's natural one.
   *
   * meterGrid returns the height a face reads well at, which is right for
   * a wall of 196 channels and wrong for one channel in a panel with a
   * screen's worth of space beside it - a 34px ladder at the foot of an
   * empty column. The stretch is bounded, because a horizontal strip
   * three times its own height is a box with a thin line in it; past
   * that the space is better left empty. */
  /* The ADI-8 QS's ladder is excepted. It has a fixed eight segments and
   * a legend under them, so there is nothing in it that grows: every
   * pixel the stretch adds is blank panel between one channel and the
   * next, which is the same "a control that only pads" fault the dash's
   * height buttons were removed for. */
  /* Nor does a bar lying down: its thickness is fixed, so the extra height
   * was a black box under every meter in a socket's panel. */
  // A dial has its proportions and is not stretched either.
  if (opts.fillHeight > 0 && uprightFace(style)) {
    const want = (opts.fillHeight - (rows - 1) * gap) / rows;
    cellH = Math.max(cellH, Math.min(want, cellH * (opts.fillMax || 2.6)));
  }
  /* Fit a short box. A dash card has a fixed height, and upright cells
   * are now as tall as a horizontal strip is long, so a card shorter than
   * that cut the bottom of every meter off - the scale, the readout and
   * the quiet end of the bar. An upright face shrinks to the room, down
   * to the shortest it still reads at; a dial does too. A
   * horizontal face keeps its height, because it is text with no slack. */
  if (box > 0 && (uprightFace(style) || style === "analogue")) {
    const fit = (box - (rows - 1) * gap) / rows;
    // One low row is drawn smaller still, rather than with its foot cut off.
    if (fit < cellH) cellH = rows === 1 ? Math.max(60, fit) : Math.max(least, fit);
  }
  /* Only whole rows. What does not fit is counted, not cut through. */
  const fits = box > 0 ? Math.max(1, Math.floor((box + gap + 1) / (cellH + gap))) : rows;
  let shown = fits < rows && fits * cols > 1 ? fits * cols - 1 : levels.length;
  if (levels[shown]?.half === 1) shown -= 1;
  const horizontal = style === "dorrough" && !isVertical();
  if (horizontal && opts.stackDorrough && canvas.className === "main-vu" && levels.length === 2) {
    drawMonitorPair(canvas, width, levels, now);
    return;
  }
  // Two dials for one output: the balance is on the left one, the phase on the right one.
  if (style === "analogue" && canvas.className === "main-vu" && levels.length === 2) {
    Object.assign(levels[0], { half: 0, lean: pairLean(levels) });
    levels[1].half = 1;
    levels[1].phase = pairCorrelation(levels.map((level) => level.keys[0]));
  }
  if (style === "analogue") shareVuMarks(levels, opts.beside || new Set(levels.map((l) => l?.keys?.[0] || l?.key)), now);
  const height = rows * cellH + (rows - 1) * gap;
  // The whole canvas: a dash card is taller than its rows, and rows that are gone stayed on it.
  const drawn = hostHeight(canvas, Math.max(opts.minHeight || 0, height));
  spareOf.set(canvas, drawn - height);
  const ctx = hidpi(canvas, width, drawn);
  // Of a wall taller than the window only the rows in view are painted.
  const part = height > window.innerHeight / 2 ? seenPart(canvas, now) : null;
  const inPart = (y) => !part || (y + cellH > part.top && y < part.bottom);
  const limited = part && !(inPart(0) && inPart((rows - 1) * (cellH + gap)));
  ctx.save();
  if (limited) {
    const seen = Array.from({ length: rows }, (_, r) => r * (cellH + gap)).filter(inPart);
    ctx.beginPath();
    if (seen.length) ctx.rect(0, seen[0] - gap / 2, width, seen.at(-1) - seen[0] + cellH + gap);
    ctx.clip();
  }
  ctx.clearRect(0, 0, width, Math.max(drawn, height));
  if (shown < levels.length) {
    ctx.fillStyle = cssVar("--text-dim", "#9bb0c4");
    ctx.font = `11px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`+${levels.slice(shown).filter((l) => l && l.half !== 1).length} more`, (shown % cols) * (cellW + gap) + cellW / 2,
      Math.floor(shown / cols) * (cellH + gap) + cellH / 2);
  }
  const place = (i) => ({ x: (i % cols) * (cellW + gap), y: Math.floor(i / cols) * (cellH + gap), w: cellW, h: cellH });
  const inView = levels.slice(0, shown), links = style === "dorrough";
  clearPhaseSpots(canvas);
  const faceOf = (i) => (own[i] ? ladder : style);
  const draw = (pen) => (level, i) => {
    const { x, y } = place(i), near = level?.half === undefined ? 0 : gap / 2;   // the two of a pair touch
    if (level && inPart(y)) drawFace(pen, level.half === 1 ? x - near : x, y, cellW + near, cellH, level, now, faceOf(i));
  };
  if (links) for (const level of inView) level.clasped = false;
  if (links) markClasped(inView, place);
  if (limited) inView.forEach((level, i) => { if (level && !own[i] && !inPart(place(i).y)) measureFace(level, now, style); });
  /* The graphics card takes the whole wall as one order. Should it ever refuse, this frame and
   * all others are drawn on the canvas as it is. */
  const top = limited ? clamp(Math.floor(part.top), 0, height) : 0, deep = (limited ? clamp(Math.ceil(part.bottom), top, height) : height) - top;
  const card = deep * screenScale() < 8000 ? gpuPaint() : null;
  if (card) {
    try { inView.forEach(draw(card.begin(ctx, top, width, deep))); card.end(); } catch (error) { gpuGiveUp(error); inView.forEach(draw(ctx)); }
  } else inView.forEach(draw(ctx));
  if (links) drawPhaseLinks(ctx, inView, place);
  ctx.restore();
}
/* A wall over meter keys: resolve each cell, then hand the grid the levels. */
function paintMeterCells(now, canvas, cells, style = state.meterStyle, opts = {}) {
  if (!canvas || !canvas.parentElement) return null;
  let loudest = null;
  const levels = cells.map((cell) => {
    const values = cell.keys.flatMap((k) => meterValues(k, style));
    const raw = values.length ? Math.max(...values) : undefined;
    const level = resolveLevel({
      key: cell.key,
      keys: cell.keys,
      db: raw === undefined ? NO_LEVEL : raw,
      label: cell.label,
      present: raw !== undefined,
    }, now, style);
    if (raw !== undefined) {
      loudest = loudest === null ? level.db : Math.max(loudest, level.db);
    }
    return level;
  });
  paintFaceGrid(now, canvas, levels, style, opts);
  opts.drew?.(levels);
  return loudest;
}
// Kept because the harnesses and several call sites name it: a wall over a
// list of channels, paired into cells the way the channel list says.
function paintSignalVU(now, canvas, channels, style = state.meterStyle, forceCols = 0) {
  return paintMeterCells(now, canvas, signalCells(channels), style, { forceCols });
}
/* The Signal panel, modelled on DigiCheck's Level Meter: a labelled row per
 * channel with a shared dB ruler, peak hold and a latching OVER flag.
 *
 * The previous version was a grid of identical tiles showing -100 dB on every
 * idle channel - 48 cells of nothing. This shows the bus groups, defaults to
 * channels actually passing signal, and reads by shape rather than by number. */

const SIGNAL_TICKS = [-60, -50, -40, -30, -20, -12, -6, 0];
const overCounts = new Map();
const oversNow = new Set();
/* Counts once for each time a level reaches full scale, not once a frame. By the level
 * that came, not the bar: a bar on its way up may not get there. */
function countOver(key, level) {
  if (passes(oversNow, key, level, FULL_SCALE_DB)) overCounts.set(key, (overCounts.get(key) || 0) + 1);
  return overCounts.get(key) || 0;
}
/* Which channels the Signal panel shows.
 *
 * The values change constantly but the *set* barely does, so this is cached
 * and only recomputed when the filter or the channel list changes, or twice a
 * second. Recomputing it per frame was most of the overview's cost. */
let signalCache = { list: [], at: 0, signature: "" };
const SIGNAL_RECHECK_MS = 500;
/* busOver lets a dash card ask for a bus of its own without disturbing the
 * Signal page's filter, which is a control the user sets by hand. */
function signalChannels(now, busOver = "") {
  const bus = busOver || state.signalBus || "active";
  const signature = `${bus}|${signalFloor(now)}|${state.channels.length}|${meterOpts.activeHold}|${meterOpts.signalHide}`;
  if (busOver) {
    // A card's own filter must not read or write the shared cache, or two
    // cards with different buses would hand each other the wrong list.
    return signalSource().filter((ch) => dashBusMatch(ch, bus, now));
  }
  if (signature === signalCache.signature && now - signalCache.at < SIGNAL_RECHECK_MS) {
    return signalCache.list;
  }
  const list = signalSource().filter((ch) => signalMatches(ch, bus, now));
  signalCache = { list, at: now, signature };
  return list;
}
/* After a change of what the list shows. */
function signalChanged() {
  $("#overview-meters")._keys = "";
  signalCache.signature = "";
  state.dirty.overview = true;
}
function renderOverviewMeters(now = performance.now()) {
  const host = $("#overview-meters");
  // A chosen set wins over the bus filter: it is the whole point of choosing.
  const chosen = meterOpts.signalChans
    ? dashChannels(meterOpts.signalChans) : null;
  let channels = chosen && chosen.length ? chosen : signalChannels(now);
  const floor = meterFloor(now);

  // A pair is one meter, so it counts once.
  setText($("#signal-count"), channels.length
    ? `${signalCells(channels).length} shown${chosen && chosen.length ? " · chosen" : ""}`
    : (meterOpts.signalChans
      ? "none of the chosen channels exist"
      : "nothing above the floor"));

  /* Analogue is a wall of needles, not a softer bar.
   *
   * The toggle used to reach only the Main Out meter and the surround view,
   * so the list that is actually on screen never changed at all. */
  const style = state.meterStyle;
  // The Signal list *is* the horizontal digital face, built in DOM so its
  // rows can carry the ruler and the OVER flags. Every other combination is
  // drawn on the canvas wall.
  const drawn = style !== "digital" || isVertical();
  const vu = $("#overview-vu");
  if (vu) {
    setHidden(vu, !drawn || !channels.length);
    setHidden(host, drawn && channels.length > 0);
    if (drawn && channels.length) {
      if (inView(vu.parentElement)) paintSignalVU(now, vu, channels, style);
      return;
    }
  }

  if (!channels.length) {
    if (host.dataset.empty !== "1") {
      host.innerHTML = `<p class="hint" style="grid-column:1/-1">no channel above −${floor} dB</p>`;
      host.dataset.empty = "1";
      host._keys = "";
    }
    return;
  }

  // Rebuild only when the visible set changes; values are written in place.
  // The signature is kept in JS rather than a data attribute so this is not a
  // DOM read plus a 190-key string build on every paint.
  /* A stereo pair is one strip with two bars, not two strips.
   *
   * Grouping happens after the filter, but a group is kept whole once any of
   * its members is visible: a pair whose right side has momentarily dropped
   * below the floor is still a stereo pair, and splitting the strip in half
   * every time the mix goes quiet on one side would be unreadable. */
  const { byKey } = channelGroups();
  const seen = new Set();
  const strips = [];
  for (const ch of channels) {
    const group = byKey.get(ch.key) || { key: ch.key, name: ch.name, stereo: false, members: [ch] };
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    strips.push(group);
  }

  // The ruler is in the markup, so the floor counts too.
  const wanted = `${floor}:${strips.map((g) => g.members.map((m) => m.key).join("+") + g.name).join()}`;
  if (host._keys !== wanted || host._labels !== meterOpts.meterLabels) {
    host._labels = meterOpts.meterLabels;
    host._keys = wanted;
    host.dataset.empty = "0";

    const ruler = SIGNAL_TICKS.map((db) => {
      const left = meterPercent(db, floor);
      return `<span style="left:${left}%">${db}</span><i style="left:${left}%"></i>`;
    }).join("");

    let html = `<div class="lvl-ruler">${ruler}</div><div class="lvl-head-cell">dBFS</div>`
      + `<div class="lvl-head-cell" title="How often a level reached 0 dBFS">Over</div>`;
    let bus = null;
    for (const group of strips) {
      const lead = group.members[0];
      if (signalHeading(lead) !== bus) {
        bus = signalHeading(lead);
        html += `<div class="lvl-bus">${esc(bus)}</div>`;
      }
      // The steps of a converter that reports bands, where they are on this scale.
      const steps = isADI8QSKey(group.key);
      const marks = steps ? ADI8QS_EDGES.filter((db) => db !== null && db > -floor && db < 0).map((db) => `<i style="left:${meterPercent(db, floor)}%"></i>`).join("") : "";
      const sides = group.members.map(() =>
        `<div class="lvl-side"><div class="lvl-bar"></div><div class="lvl-peak"></div>${marks}</div>`).join("");
      const label = ownLabel(group.key) || (group.stereo ? group.name : signalRowName(lead));
      const title = group.stereo
        ? `${group.name} - stereo (${group.members.map((m) => m.name).join(", ")})`
        : lead.name;
      html += `
        <div class="lvl-name" title="${esc(title)}">${esc(label)}<i class="lvl-st${
          group.stereo ? " is-on" : ""}" data-pair="${esc(pairKey(lead))}"${
          adjacentTo(lead) ? "" : " hidden"} title="${
          group.stereo ? "Stereo pair - click for two mono channels" : "Mono - click to pair as stereo"
        }">ST</i></div>
        <div class="lvl-track${group.stereo ? " lvl-track--stereo" : ""}${steps ? " lvl-track--steps" : ""}" data-key="${esc(group.key)}">
          ${sides}
        </div>
        <div class="lvl-db">--</div>
        <div class="lvl-over"></div>`;
    }
    host.innerHTML = html;

    // Cache the nodes so the paint loop does no querying.
    signalTops = null;
    host._rows = strips.map((group) => {
      const track = $(`.lvl-track[data-key="${CSS.escape(group.key)}"]`, host);
      const sides = $$(".lvl-side", track);
      return {
        key: group.key,
        keys: group.members.map((m) => m.key),
        track,
        bars: sides.map((side) => $(".lvl-bar", side)),
        peaks: sides.map((side) => $(".lvl-peak", side)),
        name: track.previousElementSibling,
        db: track.nextElementSibling,
        over: track.nextElementSibling.nextElementSibling,
      };
    });
  }

  const hidden = rowsOutOfSight(host, now);
  (host._rows || []).forEach((row, n) => {
    const away = hidden(n);
    if (isADI8QSKey(row.key)) { if (away) countOver(row.key, levelNow(row.key)); else paintStepRow(row, floor); return; }
    // One bar per member, so a stereo strip shows both sides moving
    // independently - which is the entire reason to pair them.
    let loudest = null, top = NO_LEVEL;
    row.keys.forEach((key, i) => {
      const values = meterValues(key);
      const raw = values.length ? Math.max(...values) : null;
      const bar = row.bars[i];
      const pip = row.peaks[i];
      if (raw === null) { styleOnce(bar, "clipPath", "inset(0 100% 0 0)"); styleOnce(pip, "opacity", "0"); return; }
      // Only the digital face reaches here - the other two paint a canvas and
      // return above - so this is always peak ballistics.
      const peak = ballistic(`signal:${key}`, raw, now);
      top = Math.max(top, raw);
      loudest = loudest === null ? peak : Math.max(loudest, peak);
      // Clipped, not resized: a width is a layout per bar per frame, and it
      // squeezed the whole colour ramp into however long the bar was.
      let short = `${(100 - meterPercent(peak, floor)).toFixed(2)}%`;
      if (pip) {
        if (state.peakHold) {
          const held = deviceHold(key, peak) ?? peakFor(`signal:${key}`, heldFrom(key, peak, now), now);
          if (away) return;
          styleOnce(pip, "opacity", held > -200 ? "0.9" : "0");
          styleOnce(pip, "transform", `translateX(calc(${meterPercent(held, floor).toFixed(2)}% - 2px))`);
          // As barBelowPeak, in terms the browser can work out: no layout read.
          if (held > -floor) short = `max(${short}, calc(${(100 - meterPercent(held, floor)).toFixed(2)}% + 2px + clamp(3px, 1%, 10px)))`;
        } else styleOnce(pip, "opacity", "0");
      }
      if (!away) styleOnce(bar, "clipPath", `inset(0 ${short} 0 0)`);
    });
    if (loudest === null) return;
    const peak = loudest, over = countOver(row.key, top);
    if (away) return;
    if (textFrame) setText(row.db, peak <= -99 ? "-∞" : peak.toFixed(1));
    setRowFlags(row, over, peak <= -99);
  });
}
/* A row of a converter that reports bands: lit to the end of the band the level is in,
 * at once, and the band as its figure. A smoothed bar would pass through levels the
 * unit never sent. */
function paintStepRow(row, floor) {
  const values = meterValues(row.key), raw = values.length ? Math.max(...values) : null, step = adi8qsStep(raw);
  const lit = step <= 0 ? 0 : step >= 7 ? 100 : meterPercent(ADI8QS_EDGES[step + 1], floor);
  const clip = `inset(0 ${(100 - lit).toFixed(2)}% 0 0)`;
  if (row.bars[0].style.clipPath !== clip) row.bars[0].style.clipPath = clip;
  if (textFrame) {
    const limit = adi8qsLimiter({ key: row.key });
    setText(row.db, raw === null ? "--" : adi8qsBandShort(step));
    const says = `The unit reports ${adi8qsBand(step)}${limit > 0 ? `, limiter -${limit.toFixed(0)} dB` : ""}`;
    if (row.db.title !== says) row.db.title = says;
  }
  setRowFlags(row, raw === null ? 0 : countOver(row.key, raw), step <= 0);
}
/* Written on change only: setting an attribute restyles the row even when the value is
 * the one it already had. OVER latches until reset, the way a meter bridge behaves. */
function setRowFlags(row, over, silent) {
  const flag = over ? "1" : "0", quiet = silent ? "1" : "0";
  if (row.db.dataset.over !== flag) { row.db.dataset.over = flag; row.over.dataset.over = flag; }
  setText(row.over, over ? String(Math.min(over, 99)) : "");
  if (row.db.dataset.silent !== quiet) { row.db.dataset.silent = quiet; row.name.dataset.silent = quiet; }
}
/* Where each row of the list is, from its top. Only what can be seen is written: a list of
 * every channel is several windows tall. What is measured goes on in all rows. */
let signalTops = null;
measured.push(() => { signalTops = null; });
function rowsOutOfSight(host, now) {
  const rows = host._rows || [];
  if (rows.length < 20) return () => false;
  if (!signalTops) {
    const top = host.getBoundingClientRect().top;
    signalTops = rows.map((row) => row.track.getBoundingClientRect().top - top);
  }
  const part = seenPart(host, now), tops = signalTops;
  return (i) => tops[i] + 20 < part.top || tops[i] > part.bottom;
}
/* The stylesheet is only touched when something is different. */
function styleOnce(el, name, value) {
  if (!el || (el._drawn ??= {})[name] === value) return;
  el._drawn[name] = value;
  el.style[name] = value;
}
let explicitMeterStyle = false;
/* The face chosen last time, if one was. */
function restoreMeterStyle() {
  let style = null;
  try { style = localStorage.getItem("rmediy.meterStyle"); } catch { /* private mode */ }
  if (METER_STYLES.includes(style)) {
    explicitMeterStyle = true;
    surroundState.style = style;
    state.meterStyle = style;
  }
  markMeterStyle();
}
/* The meter face is one setting, shown on two pages.
 *
 * The home page and the surround view each have a Digital/Analogue control;
 * both call this, so flipping either one moves the other and the choice is
 * remembered. */
const METER_STYLES = ["digital", "analogue", "dorrough"];
function setMeterStyle(style) {
  explicitMeterStyle = true;
  if (!METER_STYLES.includes(style)) style = "digital";
  state.meterStyle = style;
  surroundState.style = style;
  state.dirty.overview = true;
  // Switching the face swaps a DOM ladder for a canvas, so the cached
  // parent widths describe a layout that no longer exists - a canvas sized
  // from the width its parent had while it was display:none paints at
  // nothing, which looks identical to a frozen meter.
  invalidateWidths();
  // With the floors kept apart, the face that just appeared has its own, so
  // every floor control has to move onto it or they read the previous face's
  // number while the meter draws this one's.
  if (meterOpts.floorPerFace) showFloor(activeFloor());
  try { localStorage.setItem("rmediy.meterStyle", style); } catch { /* private mode */ }
  markMeterStyle();
}
function markMeterStyle() {
  // The sheet's select is a third copy of the same setting, so it moves with
  // the button groups. A control that disagrees with the thing it sets is
  // worse than no control.
  const sel = $("#opt-face");
  if (sel && sel.value !== surroundState.style) sel.value = surroundState.style;
  for (const group of ["#meter-style", "#overview-style"]) {
    for (const button of $$(`${group} button`)) {
      button.classList.toggle("is-active", button.dataset.style === surroundState.style);
    }
  }
}
