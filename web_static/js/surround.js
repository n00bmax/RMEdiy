/* The Surround page: speakers, scope, balance. */

/* The resolved surround levels for this frame, and the only place they are
 * produced. The surround page and the dash each used to map surroundLevels()
 * through resolveLevel() themselves - identical code, but two of it, and
 * resolveLevel advances a ballistic keyed per channel. Two callers in one
 * frame therefore halve the time constant, which is the bug this file
 * already warns about for the three painters. Cached on the frame stamp so
 * any number of callers get one integration step.
 */
/* Cached per face as well as per frame. A dash card can pick a face other
 * than the surround page's, and the faces integrate differently - a VU on
 * its own vu: keys, a Dorrough on avg: and dpk: - so a card asking for one
 * face cannot be handed levels resolved for another. It used to be: this
 * always resolved for surroundState.style and the painter drew that style
 * too, so every face but "Follow the page" was ignored without a word.
 * Each face's ballistics are keyed apart, so resolving two in one frame
 * advances nothing twice. */
const surroundByFace = new Map();
/* One integrator advance per channel per frame. Two cards calling
 * surroundLevels() in the same frame would advance the same ballistic twice
 * and halve its time constant. */
let pageLevelsAt = -1;
let pageLevels = [];
function surroundResolved(now, style = surroundState.style, cfg = null) {
  if (!cfg && style === surroundState.style) {
    if (now !== pageLevelsAt) {
      pageLevels = surroundLevels(now, surroundState, style).map((sp) => resolveLevel(sp, now, style));
      pageLevelsAt = now;
    }
    return pageLevels;
  }
  const sig = `${style}|${cfg ? cfg.sig : "page"}`;
  const hit = surroundByFace.get(sig);
  if (hit && hit.at === now) return hit.levels;
  const levels = surroundLevels(now, cfg || surroundState, style).map((sp) => resolveLevel(sp, now, style));
  // Every edit to a card's speakers is a new signature; keep only what is
  // being drawn, or the map grows for as long as somebody edits cards.
  if (surroundByFace.size > 32) {
    for (const [k, v] of surroundByFace) if (v.at !== now) surroundByFace.delete(k);
  }
  surroundByFace.set(sig, { at: now, levels });
  return levels;
}
/* A surround display built from what RMEdiy actually receives.
 *
 * DigiCheck's panel is driven by audio: its goniometer, phase correlation
 * and spectrum all need samples. TotalMix's OSC feed carries peak levels per
 * channel and nothing else, so phase is only shown where the computer has the audio
 * (phase-scope.js), and is not faked elsewhere. What levels do support is the part that matters most - where
 * the energy sits across the speaker layout - plus the level difference
 * between pairs, which is labelled as such rather than as correlation.
 *
 * Angles are the ITU layout, clockwise from straight ahead. */
const SURROUND_LAYOUTS = {
  stereo: [
    { id: "L", label: "L", angle: -30 },
    { id: "R", label: "R", angle: 30 },
  ],
  quad: [
    { id: "L", label: "L", angle: -45 },
    { id: "R", label: "R", angle: 45 },
    { id: "SL", label: "SL", angle: -135 },
    { id: "SR", label: "SR", angle: 135 },
  ],
  "5.1": [
    { id: "L", label: "L", angle: -30 },
    { id: "R", label: "R", angle: 30 },
    { id: "C", label: "C", angle: 0 },
    { id: "LFE", label: "LFE", angle: 180, lfe: true },
    { id: "SL", label: "SL", angle: -110 },
    { id: "SR", label: "SR", angle: 110 },
  ],
  "7.1": [
    { id: "L", label: "L", angle: -30 },
    { id: "R", label: "R", angle: 30 },
    { id: "C", label: "C", angle: 0 },
    { id: "LFE", label: "LFE", angle: 180, lfe: true },
    { id: "SL", label: "SL", angle: -90 },
    { id: "SR", label: "SR", angle: 90 },
    { id: "RL", label: "RL", angle: -150 },
    { id: "RR", label: "RR", angle: 150 },
  ],
};
/* Which pairs are worth comparing, per layout. */
const SURROUND_PAIRS = {
  stereo: [["L", "R"]],
  quad: [["L", "R"], ["SL", "SR"], ["L", "SL"], ["R", "SR"]],
  "5.1": [["L", "C"], ["C", "R"], ["L", "R"], ["L", "SL"], ["R", "SR"], ["SL", "SR"]],
  "7.1": [["L", "C"], ["C", "R"], ["L", "R"], ["SL", "SR"], ["RL", "RR"], ["L", "SL"], ["R", "SR"]],
};
const surroundState = { layout: "5.1", bus: "out", base: 0, style: "digital" };
/* A surround config is { layout, patch? }. The page's own is surroundState;
 * a dash card builds one from its options (dashSurroundCfg), so two scopes
 * can watch different speakers - the inputs on one, the outputs on another.
 * Anything a card leaves unset falls back to what the page does. */
/* The speaker that is clearly louder than all others, or none: between nearly
 * equal ones a mark would name a side that the sound does not have. It takes
 * 1.5 dB to get the mark and 0.5 dB to keep it, so it does not flicker. */
const scopeLoudest = new WeakMap();
function loudestSpeaker(canvas, spokes, floor) {
  const [first, second] = spokes.filter((sp) => sp.present && sp.db > -floor).sort((a, b) => b.db - a.db);
  const lead = first ? first.db - (second ? second.db : -floor) : 0;
  const best = lead >= (first?.id === scopeLoudest.get(canvas) ? 0.5 : 1.5) ? first : null;
  scopeLoudest.set(canvas, best?.id);
  return best;
}
/* Where the levels lean, from the centre (0, 0) to a speaker (length 1), x to
 * the right and y to the front. Each speaker pulls with its power. The rear
 * ones count more, because a layout has more speakers in front and equal
 * levels have to give the centre. Without rear speakers only left and right
 * can be told. It is worked out from levels: it knows nothing of phase. */
function levelLean(spokes, floor) {
  const at = spokes.map((sp) => {
    const rad = (sp.angle * Math.PI) / 180;
    return { x: Math.sin(rad), y: Math.cos(rad), p: sp.present && balanceLevel(sp) > -floor ? 10 ** (balanceLevel(sp) / 10) : 0 };
  });
  const total = (list, f) => list.reduce((sum, s) => sum + f(s), 0);
  const front = total(at, (s) => Math.max(0, s.y)), rear = total(at, (s) => Math.max(0, -s.y));
  const side = Math.max(...at.map((s) => Math.abs(s.x)));
  const flat = rear < 1e-6;
  for (const s of at) if (s.y < -1e-6 && !flat) s.p *= front / rear;
  const all = total(at, (s) => s.p);
  if (!all) return null;
  return { x: total(at, (s) => s.x * s.p) / all / (flat ? side : 1), y: flat ? 0 : total(at, (s) => s.y * s.p) / all };
}
/* The dot follows within a third of a second, so it does not shake. */
const scopeLean = new WeakMap();
function leanNow(canvas, spokes, floor, now) {
  const to = levelLean(spokes, floor);
  const was = scopeLean.get(canvas);
  if (!to) { scopeLean.delete(canvas); return null; }
  const k = was ? 1 - Math.exp(-Math.max(0, now - was.now) / 300) : 1;
  const lean = { now, x: was ? was.x + (to.x - was.x) * k : to.x, y: was ? was.y + (to.y - was.y) * k : to.y };
  scopeLean.set(canvas, lean);
  return lean;
}
/* The level at the rim. At ordinary listening levels a rim at 0 dBFS leaves the
 * picture in the middle third, so it follows the highest held peak in steps of
 * 10 dB: outwards at once, inwards after five quiet seconds. The rings carry their
 * levels, so it can always be read. */
const SCOPE_FIT_MS = 5000;
const scopeRims = new WeakMap();
function scopeRim(canvas, highest, floor, now) {
  if (!meterOpts.scopeFit) return 0;
  const lowest = Math.min(0, 30 - floor);
  const want = clamp(Math.ceil((highest + 1) / 10) * 10, lowest, 0);
  let rim = scopeRims.get(canvas);
  if (!rim) scopeRims.set(canvas, rim = { to: want, shown: want, since: now, now });
  if (want >= rim.to) { rim.to = want; rim.since = now; }
  else if (now - rim.since > SCOPE_FIT_MS) { rim.to = want; rim.since = now; }
  rim.to = Math.max(rim.to, lowest);
  rim.shown += (rim.to - rim.shown) * (1 - Math.exp(-Math.max(0, now - rim.now) / 150));
  if (Math.abs(rim.to - rim.shown) < 0.05) rim.shown = rim.to;
  rim.now = now;
  return rim.shown;
}
/* Where the dot was in the last seconds, four times a second. */
const SCOPE_TRAIL = 24;
const scopeTrails = new WeakMap();
function scopeTrail(canvas, layout, x, y, now) {
  let trail = scopeTrails.get(canvas);
  if (trail?.layout !== layout) scopeTrails.set(canvas, trail = { layout, at: -Infinity, points: [] });
  if (now - trail.at >= 250) {
    trail.at = now;
    trail.points.unshift([x, y]);
    trail.points.length = Math.min(trail.points.length, SCOPE_TRAIL);
  }
  return trail.points;
}
/* How groups of speakers compare: the mean power of the one against that of the
 * other, so that more speakers in front do not count as more level in front. */
function surroundFigures(spokes, floor) {
  const mean = (list) => (list.length ? dbOf(list.reduce((sum, sp) => sum + powerOf(balanceLevel(sp)), 0) / list.length) : MIN_DB);
  const compare = (name, first, second, a, b) => {
    const one = mean(first), other = mean(second);
    return first.length && second.length && Math.max(one, other) > -floor ? [name, differenceText(a, b, clamp(other - one, -40, 40))] : null;
  };
  const here = spokes.filter((sp) => sp.present), at = (id) => here.filter((sp) => sp.id === id);
  return [
    compare("Left and right", here.filter((sp) => sp.angle < 0), here.filter((sp) => sp.angle > 0), "Left", "Right"),
    compare("Front and rear", here.filter((sp) => Math.abs(sp.angle) < 90), here.filter((sp) => Math.abs(sp.angle) >= 90), "Front", "Rear"),
    compare("Centre and sides", at("C"), [...at("L"), ...at("R")], "Centre", "L and R"),
  ];
}
/* The figures stand in the corners, which a round field leaves empty. */
const scopeFigures = new WeakMap();
/* All speakers together: their powers added, or null when none plays. The sub is left
 * out, as in loudness measurement, because it carries a band and not a mix. */
function overallLevel(spokes, floor) {
  const heard = spokes.filter((sp) => !sp.lfe && sp.present && balanceLevel(sp) > -floor);
  return heard.length ? 10 * Math.log10(heard.reduce((sum, sp) => sum + 10 ** (balanceLevel(sp) / 10), 0)) : null;
}
function drawScopeCorners(ctx, canvas, spokes, floor, w, h, t, overall) {
  let list = scopeFigures.get(canvas);
  if (!list || textFrame) scopeFigures.set(canvas, list = [...surroundFigures(spokes, floor),
    overall === null ? null : ["Overall", `${formatLevel(overall)} dB`]]);
  const extra = meterOpts.extraFigures !== "off";
  if (extra || list[3]) drawCorners(ctx, [extra && list[0], extra && list[1], list[3], extra && list[2]], w, h, t);
}
/* Up to four figures with their names: top left, top right, bottom left, bottom right. */
function drawCorners(ctx, list, w, h, t) {
  [[0, 0], [1, 0], [0, 1], [1, 1]].forEach(([right, low], i) => {
    if (!list[i]) return;
    const x = right ? w - 2 : 2, y = low ? h - 24 : 12;
    ctx.textAlign = right ? "right" : "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = t["--text-dim"];
    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.fillText(list[i][0], x, y);
    ctx.fillStyle = t["--text"];
    ctx.font = `600 13px ${CANVAS_FONT}`;
    ctx.fillText(list[i][1], x, y + 17);
  });
}
function surroundSpeakers(cfg = surroundState) {
  return SURROUND_LAYOUTS[cfg.layout] || SURROUND_LAYOUTS["5.1"];
}
/* Speaker n reads meter key `{bus}/{base + n}`. The order is the channel
 * order of the layout, which is how interfaces lay surround out. */
/* The speakers and their raw levels.
 *
 * Raw, deliberately. This used to run everything through ballistic() here,
 * and then each face integrated again on top - drawVU with a 300 ms VU
 * constant, so two low-passes in series and an effective settling time of
 * about a second. That is what made the surround view feel unresponsive
 * while the same data on the home page felt fine: not the paint, which takes
 * 0.6 ms, but a meter being smoothed twice.
 *
 * It also quietly broke the Dorrough: its floating segment is supposed to be
 * the true peak, and it was reading an already peak-smoothed value, so the
 * gap to the average - the whole point of the display - was too small.
 *
 * So the levels leave here untouched and every consumer applies exactly one
 * ballistic, the one its face calls for. */

/* Build the patch dialog's rows: one select per speaker in the current
 * layout, listing every channel RMEdiy knows about. The option value is the
 * meter key, so a speaker can sit on any bus rather than being stuck on the
 * one the toolbar has selected - a monitor controller fed from playback
 * while the rest of the layout is on outputs is an ordinary thing to have. */
function buildSurroundPatch() {
  const host = $("#surround-patch-rows");
  if (!host) return;
  const patch = meterOpts.surroundPatch?.[surroundState.layout] || {};
  const channels = (state.channels || []).slice().sort((a, b) =>
    a.type === b.type ? a.index - b.index : a.type.localeCompare(b.type));

  host.textContent = "";
  for (const [i, speaker] of surroundSpeakers().entries()) {
    const fallback = `${surroundState.bus}/${surroundState.base + i}`;
    const row = document.createElement("label");
    row.className = "patch-row";

    const name = document.createElement("span");
    name.className = "patch-label";
    name.textContent = speaker.label + (speaker.lfe ? " (LFE)" : "");
    row.appendChild(name);

    const select = document.createElement("select");
    select.dataset.speaker = speaker.id;

    const auto = document.createElement("option");
    auto.value = "";
    const fallbackName = state.channelsByKey.get(fallback)?.name;
    auto.textContent = `Default — ${fallback}${fallbackName ? ` (${fallbackName})` : ""}`;
    select.appendChild(auto);

    for (const ch of channels) {
      const opt = document.createElement("option");
      opt.value = ch.key;
      opt.textContent = `${ch.key} — ${ch.name}`;
      select.appendChild(opt);
    }
    select.value = patch[speaker.id] || "";
    row.appendChild(select);
    host.appendChild(row);
  }

  const note = $("#surround-patch-note");
  if (note) {
    note.textContent = surroundIsPatched()
      ? "Patched. First channel no longer applies to the speakers set here."
      : "Following First channel in the layout's own order.";
  }
}
function setSurroundPatch(speakerID, key) {
  if (!meterOpts.surroundPatch) meterOpts.surroundPatch = {};
  const layout = surroundState.layout;
  const patch = { ...(meterOpts.surroundPatch[layout] || {}) };
  if (key) patch[speakerID] = key;
  else delete patch[speakerID];
  // Drop an empty layout rather than keeping {} around, so surroundIsPatched
  // and the saved options both stay honest about whether anything is set.
  if (Object.keys(patch).length) meterOpts.surroundPatch[layout] = patch;
  else delete meterOpts.surroundPatch[layout];
  saveMeterOpts();
}
/* All speakers of a layout at once, from a speaker set. */
function useSurroundPatch(layout, patch) {
  meterOpts.surroundPatch = { ...meterOpts.surroundPatch, [layout]: patch };
  saveMeterOpts();
}
function clearSurroundPatch() {
  if (meterOpts.surroundPatch) delete meterOpts.surroundPatch[surroundState.layout];
  saveMeterOpts();
}
/* Which channel a speaker reads.
 *
 * The default is positional - speaker n is channel base+n, in the layout's
 * own order - because that is how interfaces usually lay surround out. It is
 * only usually, though, and a wrong guess here is not obviously wrong on
 * screen: the scope draws a plausible shape out of whatever channels it was
 * handed. On this rig the 5.1 default puts SL on output 4, which is a Back
 * Center speaker, and nothing about the picture says so.
 *
 * So the patch wins where it is set, per layout, and anything unset falls
 * back to the old behaviour. Keeping it per layout means switching between
 * 5.1 and 7.1 does not throw away the mapping for the one you left. */
function surroundKeyFor(speaker, index, cfg = surroundState) {
  // A card's own choice for this speaker, then the page's patch for the
  // layout, then the page's bus and first channel in layout order.
  const own = cfg.patch?.[speaker.id];
  if (own) return own;
  // A card with a source of its own owes nothing to the page.
  if (cfg.src) return `${cfg.src}/${cfg.from + index}`;
  const mapped = meterOpts.surroundPatch?.[cfg.layout || surroundState.layout]?.[speaker.id];
  if (mapped) return mapped;
  return `${surroundState.bus}/${surroundState.base + index}`;
}
function surroundIsPatched() {
  const patch = meterOpts.surroundPatch?.[surroundState.layout];
  return Boolean(patch && Object.keys(patch).length);
}
function surroundLevels(now, cfg = surroundState, face = "digital") {
  const speakers = surroundSpeakers(cfg);
  return addAverages(speakers.map((speaker, i) => {
    const key = surroundKeyFor(speaker, i, cfg);
    const raw = meterLevel(key, face);
    return { ...speaker, key, db: raw ?? NO_LEVEL, present: raw !== undefined };
  }), now);
}
/* The level differences and the dot compare averages where TotalMix's RMS is there
 * for every speaker, because a balance is heard by average and not by peak. One
 * without it, and all are compared by peak: never one kind with the other. */
const BALANCE_TAU = 0.15; // TotalMix has averaged over 0.2 s already
function addAverages(speakers, now) {
  const compared = speakers.filter((sp) => sp.present && !sp.lfe);
  const averages = compared.map((sp) => rmsReading([sp.key], now)?.avg);
  if (averages.every((db) => db !== undefined)) {
    compared.forEach((sp, i) => { sp.mean = powerAverage(`balance:${sp.key}`, averages[i], BALANCE_TAU, now); });
  }
  return speakers;
}
/* What lies under the scale is not compared: the noise of two silent channels differs too. */
const balanceBottom = () => -Math.max(-MIN_DB, meterFloor());
const balanceLevel = (sp) => Math.max(balanceBottom(), sp.mean ?? sp.db);
/* The polar scope: a spoke per speaker, its length the level, and the
 * enclosing polygon filled so the shape of the mix is readable at a glance. */
/* The surround scope, modelled on DigiCheck's.
 *
 * Three things separate a readable scope from a scribble, and this had none
 * of them.
 *
 * The points must be walked in *angular* order. They were being connected in
 * channel order, which for 7.1 is L(-30) R(30) C(0) SL(-90) SR(90) RL(-150)
 * RR(150) - a path that crosses itself four times, so the display was a star
 * of intersecting lines rather than an outline of where the energy is.
 *
 * The outline is a closed spline, not a polygon. Straight chords between
 * seven samples read as a spiky star; DigiCheck's bulges smoothly between
 * speakers, which is what makes a shape rather than a graph.
 *
 * And there are two traces: a filled instantaneous shape and a peak-hold
 * outline standing off it. The gap between the two is the information -
 * one trace alone cannot show you that a channel just transient-ed. */

/* The outline, built in polar form so it cannot cross itself.
 *
 * A closed Catmull-Rom through the points in Cartesian space is the obvious
 * way to smooth seven samples, and it is wrong here: with neighbouring
 * speakers at very different levels the curve overshoots, loops past the
 * centre and crosses itself. A meter whose outline knots is lying about the
 * field. Interpolating the *radius* as a function of angle instead gives a
 * curve that is star-shaped about the centre by construction - every ray
 * from the middle meets it exactly once - so it is always simple, however
 * lopsided the mix. The smoothing is a Catmull-Rom on r over the angle gaps,
 * clamped to the samples so the curve never reads higher than the data. */
function radialOutline(ctx, cx, cy, samples, fan = false, steps = 14) {
  const n = samples.length;
  if (n === 0) return;
  // A fan has two ends: it starts at the origin and does not go round behind.
  const at = (i) => samples[fan ? clamp(i, 0, n - 1) : ((i % n) + n) % n];
  // Angles unwrapped so the step from the last sample back to the first is a
  // forward arc rather than a sweep all the way round backwards.
  const TAU = Math.PI * 2;
  let first = !fan;
  if (fan) ctx.moveTo(cx, cy);
  for (let i = 0; i < (fan ? n - 1 : n); i++) {
    const a = at(i);
    const b = at(i + 1);
    const r0 = at(i - 1).r;
    const r1 = a.r;
    const r2 = b.r;
    const r3 = at(i + 2).r;
    let span = b.rad - a.rad;
    while (span <= 0) span += TAU;
    const lo = Math.min(r1, r2);
    const hi = Math.max(r1, r2);
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      // Catmull-Rom on the radius, then clamped between the two samples it
      // joins: smoothing may round a corner, never invent a louder channel.
      const r = Math.min(hi, Math.max(lo, 0.5 * (
        2 * r1 +
        (r2 - r0) * t +
        (2 * r0 - 5 * r1 + 4 * r2 - r3) * t2 +
        (3 * r1 - r0 - 3 * r2 + r3) * t3)));
      const rad = a.rad + span * t;
      const x = cx + Math.cos(rad) * r;
      const y = cy + Math.sin(rad) * r;
      if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
    }
  }
}
function paintSurroundScope(now, levels, target) {
  const canvas = target || $("#surround-scope");
  if (!canvas || !canvas.parentElement) return;
  /* Fill the box and centre in it, rather than draw a square of one size on
   * a canvas of another.
   *
   * The scope used to clamp itself to 420px and size the bitmap to that,
   * while .dash-canvas canvas carries width: 100% - which beats the inline
   * width hidpi sets, so the browser stretched a 420px bitmap across a wider
   * card and left its height alone. Every coordinate was then computed from
   * the pre-stretch size, so the plot sat up and to the left of the rings a
   * reader measures it against, and the whole picture was subtly oval. It
   * looks like a centring bug and is really a sizing one.
   *
   * The radius still comes from the smaller dimension, so the field stays
   * round in a card of any shape; only the empty margin changes. */
  /* On its own page it is a square as large as its panel, which is as tall as
   * the window: following the width alone made it 1240px across. */
  let boxW = Math.max(200, hostWidth(canvas, 320));
  let boxH = Math.max(160, hostHeight(canvas, boxW));
  if (canvas.dataset.dash === undefined) {
    boxW = Math.max(200, Math.min(boxW, boxH));
    boxH = boxW;
  }
  const ctx = hidpi(canvas, boxW, boxH);
  const spokes = levels.filter((sp) => !sp.lfe);
  /* With every speaker in front, as in stereo, there is nothing to draw behind
   * the listener, and two speakers enclose no area. The field is then a fan with
   * the listener at the bottom. */
  const widest = Math.max(...spokes.map((sp) => Math.abs(sp.angle)));
  const fan = widest < 90;
  const cx = boxW / 2;
  let radius = Math.min(boxW, boxH) / 2 - 40;
  let cy = boxH / 2;
  if (fan) {
    radius = Math.min(boxH - 64, (boxW / 2 - 40) / Math.sin((widest * Math.PI) / 180));
    cy = (boxH + 40 + radius) / 2 - 8;
  }
  const edge = (degrees) => ((degrees - 90) * Math.PI) / 180;

  ctx.clearRect(0, 0, boxW, boxH);
  const t = theme();
  const line = t["--line"];
  const dim = t["--text-dim"];
  const neon = t["--neon"];
  const subColour = t["--meter-mid"];

  const floor = meterFloor(now);
  /* The scope holds its own peaks rather than taking TotalMix's.
   *
   * The device holds come off a second OSC slot that only sends when a hold
   * *moves*, which is right for a ladder. The scope is one closed outline through
   * every speaker at once, so a trace whose vertices update at different moments is
   * not a shape the desk ever had. The local ballistic advances every spoke on the
   * same frame clock, and the fall rate is the one in the settings sheet. */
  /* The line is the peak whatever face the meters have: the level of a Dorrough or
   * a VU is an average. */
  const tops = new Map(spokes.map((sp) => [sp, sp.peak ?? (sp.raw === undefined || String(sp.key).startsWith("madi/")
    ? sp.db : ballistic(`pk:${sp.key}`, sp.raw, now) ?? NO_LEVEL)]));
  const heldPeaks = new Map(spokes.map((sp) => [sp, state.peakHold ? peakFor(`scope:${sp.key ? holdKey(sp) : sp.id}`, Math.max(tops.get(sp), sp.top ?? -Infinity), now) : tops.get(sp)]));
  const overall = meterOpts.scopeOverall ? overallLevel(spokes, floor) : null;
  const rim = scopeRim(canvas, Math.max(-floor, overall ?? -floor, ...heldPeaks.values()), floor, now);
  const reach = (db) => (radius * Math.min(1, meterPercent(db, floor) / meterPercent(rim, floor)));
  // Rings at round levels, wherever the scale puts them.
  const rings = [];
  for (let db = Math.floor(rim / 10) * 10; db > -floor; db -= 10) {
    const r = reach(db);
    if (!rings.length || rings.at(-1).r - r >= 16) rings.push({ db, r });
  }
  ctx.lineWidth = 1;
  ctx.font = `9px ${CANVAS_FONT}`;
  for (const r of [radius, ...rings.map((ring) => ring.r)]) {
    ctx.strokeStyle = line;
    ctx.beginPath();
    ctx.arc(cx, cy, r, fan ? edge(-widest) : 0, fan ? edge(widest) : Math.PI * 2);
    ctx.stroke();
  }

  const points = [];
  const means = [];
  const peaks = [];
  const loudest = loudestSpeaker(canvas, spokes, floor);

  for (const speaker of spokes) {
    const rad = edge(speaker.angle);
    points.push({ rad, r: reach(tops.get(speaker)), angle: speaker.angle });
    if (speaker.mean !== undefined) means.push({ rad, r: reach(speaker.mean), angle: speaker.angle });
    peaks.push({ rad, r: reach(heldPeaks.get(speaker)), angle: speaker.angle });

    ctx.strokeStyle = speaker === loudest ? neon : line;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(rad) * radius, cy + Math.sin(rad) * radius);
    ctx.stroke();
    ctx.strokeStyle = line;

    // Ticks along the spoke at each ring, so a radius can be read off the
    // axis it belongs to instead of counting circles.
    for (const { r: rr } of rings) {
      const nx = -Math.sin(rad);
      const ny = Math.cos(rad);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(rad) * rr - nx * 3, cy + Math.sin(rad) * rr - ny * 3);
      ctx.lineTo(cx + Math.cos(rad) * rr + nx * 3, cy + Math.sin(rad) * rr + ny * 3);
      ctx.stroke();
    }

    // The name, and under it the level, or "muted", "silent" or that none arrives.
    const lx = cx + Math.cos(rad) * (radius + 20);
    const ly = cy + Math.sin(rad) * (radius + 20);
    const heard = speaker.present && speaker.db > -floor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = speaker === loudest ? neon : speaker.present ? t["--text"] : dim;
    ctx.font = `600 11px ${CANVAS_FONT}`;
    ctx.fillText(speaker.label, lx, ly - 6);
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.fillStyle = heard ? t["--text"] : dim;
    const ch = state.channelsByKey.get(speaker.key);
    const muted = Boolean(ch && (ch.mute || groupHolding(ch, "mute")));
    if (muted) ctx.fillStyle = t["--bad"];
    ctx.fillText(muted ? "muted" : heard ? formatLevel(speaker.dbTrue ?? speaker.db) : speaker.present ? "silent" : "no level", lx, ly + 6);
  }

  // Angular order, not channel order. Without this the path self-intersects.
  const byAngle = (a, b) => a.angle - b.angle;
  points.sort(byAngle);
  peaks.sort(byAngle);
  means.sort(byAngle);

  if (points.length >= 2) {
    if (state.peakHold && peaks.length >= 2) {
      // Not --neon-2: that is the dot in the middle of the same
      // picture, and two unrelated things in one colour read as one thing.
      // The peak trace is the meter-peak violet every other face uses for a
      // held peak, and it is told apart from the live edge by weight and
      // opacity rather than by a dash: a hairline at partial alpha against
      // a 2px solid neon. Nothing else in this design dashes a line, and a
      // dashed stroke here read as a selection marquee rather than as a
      // reading.
      ctx.beginPath();
      radialOutline(ctx, cx, cy, peaks, fan);
      ctx.closePath();
      ctx.strokeStyle = holdColour(t) || t["--meter-high"];
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    /* With TotalMix's RMS the area is the average and the line round it the peaks,
     * so the space between them shows how dynamic each side is. */
    const averaged = means.length === points.length;
    ctx.fillStyle = t.scopeFill;
    if (averaged) {
      ctx.beginPath();
      radialOutline(ctx, cx, cy, means, fan);
      ctx.closePath();
      ctx.fill();
      ctx.fill();   // twice: half of the picture is now outside of it
    }
    ctx.beginPath();
    radialOutline(ctx, cx, cy, points, fan);
    ctx.closePath();
    if (!averaged) ctx.fill();
    ctx.strokeStyle = neon;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  if (overall !== null) {
    ctx.beginPath();
    ctx.arc(cx, cy, reach(overall), fan ? edge(-widest) : 0, fan ? edge(widest) : Math.PI * 2);
    ctx.strokeStyle = t["--bad"];
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  const lfe = levels.find((sp) => sp.lfe);
  const lfeR = lfe ? 6 + 0.3 * reach(lfe.db) : 0;
  // The levels of the rings, in the widest gap between two speakers.
  ctx.font = `9px ${CANVAS_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const { db, r } of rings) {
    if (db === 0 || (lfe && (radius - r < 1 || r < lfeR + 6))) continue;   // the sub or its name stands there
    const text = String(db).replace("-", "\u2212"), y = fan ? cy - r : cy + r, half = textWidth(ctx, text) / 2 + 3;
    if (fan && spokes.some((sp) => !sp.angle)) break;
    ctx.fillStyle = t["--panel"];
    ctx.globalAlpha = 0.75;
    ctx.fillRect(cx - half, y - 5, half * 2, 10);
    ctx.globalAlpha = 1;
    ctx.fillStyle = dim;
    ctx.fillText(text, cx, y);
  }

  // The sub has no direction, so it gets no spoke: a filled disc at the
  // centre, in purple so it never reads as a directional channel.
  if (lfe) {
    // The sub carries a band, not a full-range mix, so it sits well below
    // the other channels and on a shared scale reads as nearly silent. The
    // trim is a display offset only - the number in the note is untouched.
    ctx.beginPath();
    ctx.arc(cx, cy, lfeR, 0, Math.PI * 2);
    ctx.fillStyle = t.lfeFill;
    ctx.fill();
    ctx.strokeStyle = subColour;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Named at the rim like the others, where no layout has a speaker. In
    // the disc the letters were under the dot.
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = lfe.present ? subColour : dim;
    ctx.font = `600 11px ${CANVAS_FONT}`;
    ctx.fillText(lfe.label, cx, cy + radius + 14);
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.fillStyle = lfe.present ? t["--text"] : dim;
    ctx.fillText(lfe.present ? formatLevel(lfe.dbTrue ?? lfe.db) : "no level", cx, cy + radius + 26);
  }

  const lean = meterOpts.scopeDot ? leanNow(canvas, spokes, floor, now) : null;
  if (lean) {
    // In a fan the levels lean only to a side, so the dot runs along the outline.
    const aim = edge(lean.x * widest);
    const length = fan ? points[0].r + (points.at(-1).r - points[0].r) * (lean.x + 1) / 2 : 0;
    const dx = cx + (fan ? Math.cos(aim) * length : lean.x * radius);
    const dy = cy + (fan ? Math.sin(aim) * length : -lean.y * radius);
    // Pink is the dot's alone here, so the sub under it is purple.
    ctx.fillStyle = t["--neon-2"];
    if (meterOpts.scopeTrail) {
      scopeTrail(canvas, `${levels.map((sp) => sp.key)}|${boxW}|${boxH}`, dx, dy, now).forEach(([x, y], age) => {
        ctx.globalAlpha = 0.5 * (1 - age / SCOPE_TRAIL);
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.arc(dx, dy, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = t["--panel"];
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  if (boxW >= 340 && boxH >= 260) drawScopeCorners(ctx, canvas, spokes, floor, boxW, boxH, t, overall);
  canvas.title = !meterOpts.scopeDot ? "" : "The dot shows where the levels lean: in the centre when all speakers are equal, towards a speaker when it is louder. It is worked out from the levels, not from phase" + (spokes.some((sp) => sp.mean !== undefined) ? ", and from TotalMix's RMS." : ", and from peaks.");

  const note = [];
  const live = levels.filter((sp) => sp.present).length;
  note.push(`${live}/${levels.length} channels reporting`);
  if (points.length && means.length === points.length) note.push("area: average, line: peaks");
  if (lfe) {
    const trueDb = lfe.dbTrue ?? lfe.db;
    note.push(`LFE ${lfe.present ? formatLevel(trueDb) : "--"} dB${
      meterOpts.lfeTrim ? ` (+${meterOpts.lfeTrim} shown)` : ""}`);
  }
  note.push(surroundIsPatched() ? "speakers patched"
    : `${{ in: "inputs", pb: "playback", out: "outputs" }[surroundState.bus]} from channel ${surroundState.base + 1}`);
  if (meterOpts.scopeDot) note.push("dot: where the levels lean");
  if (meterOpts.scopeOverall) note.push("red circle: all speakers together, without the sub");
  const noteEl = $("#surround-note");
  if (noteEl) noteEl.textContent = note.join(" · ");
}
/* The channel strip beside the scope, in whichever style is selected. */
function paintSurroundMeters(now, levels, target, style = surroundState.style) {
  paintFaceGrid(now, target || $("#surround-meters"), levels, style,
    { minWidth: 220, fallbackWidth: 320, minHeight: 34, evenRows: true });
}
/* Level difference between pairs.
 *
 * Deliberately not called correlation: correlation is a phase measurement
 * and needs samples. This is how much louder one side of a pair is than the
 * other, which the level stream does support and which still catches a dead
 * speaker or a lopsided mix. */
/* Level balance.
 *
 * This used to rebuild its innerHTML on every animation frame - six rows of
 * markup parsed, laid out and painted thirty times a second, for values that
 * only move a pixel. The rows are built once per layout now and the frame
 * only writes the pip offset and the number. */

/* The channel-difference rows: how far apart the two halves of each pair
 * are. Written as a canvas painter taking a target, like every other face,
 * rather than as DOM bound to one element id - which is what kept it on the
 * surround page and off everything else. The surround page and any dashboard
 * now draw the same function.
 */
/* Names the louder one. "L / SL +2.4" was read as L being louder. */
function differenceText(a, b, diff) {
  const by = Math.abs(diff).toFixed(1);
  return by === "0.0" ? "equal" : `${diff > 0 ? b : a} +${by} dB`;
}
function paintBalance(now, levels, target, layout = surroundState.layout) {
  const canvas = target || $("#surround-balance");
  if (!canvas) return;
  const pairs = SURROUND_PAIRS[layout] || [];
  const width = Math.max(200, hostWidth(canvas, 420));
  const rowH = 26;
  const byId = new Map(levels.map((sp) => [sp.id, sp]));
  // A second slider for phase, where the audio of a pair is measured.
  const phases = width < 330 ? [] : pairs.map(([a, b]) => (byId.get(a)?.key && byId.get(b)?.key ? pairCorrelation([byId.get(a).key, byId.get(b).key]) : undefined));
  const phased = phases.some((c) => c !== undefined), head = phased ? 16 : 0;
  const phaseW = phased ? clamp(width * 0.3, 100, 260) : 0, phaseX = width - phaseW + 20;
  const height = Math.max(rowH, head + pairs.length * rowH);
  const drawn = hostHeight(canvas, height);
  spareOf.set(canvas, drawn - height);
  const ctx = hidpi(canvas, width, drawn);
  const t = theme();
  ctx.clearRect(0, 0, width, Math.max(drawn, height));

  if (!pairs.length) {
    ctx.fillStyle = t["--text-faint"];
    ctx.font = `11px ${CANVAS_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("No pairs in this layout.", width / 2, height / 2);
    return;
  }

  const nameW = 30;
  const valW = 78;
  const trackX = nameW;
  const trackW = Math.max(40, width - phaseW - nameW * 2 - valW);

  const textX = width - phaseW;
  ctx.textBaseline = "middle";
  if (phased) {
    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.fillStyle = t["--text-dim"];
    ctx.textAlign = "center";
    ctx.fillText("Level", trackX + trackW / 2, 6);
    ctx.fillText("Phase", phaseX + (phaseW - 60) / 2, 6);
    if (phaseW >= 150) {
      ctx.textAlign = "left";
      ctx.fillText("\u22121", phaseX, 6);
      ctx.textAlign = "right";
      ctx.fillText("+1", phaseX + phaseW - 60, 6);
    }
  }
  pairs.forEach(([a, b], i) => {
    const y = head + i * rowH + rowH / 2;
    if (phases[i] !== undefined) {
      drawPhaseDot(ctx, phaseX, y, phaseW - 60, phases[i]);
      ctx.font = `10px ${CANVAS_FONT}`;
      ctx.textAlign = "right";
      ctx.fillStyle = phases[i] === null ? t["--text-faint"] : phaseAgainst(phases[i]) ? t["--bad"] : t["--text"];
      ctx.fillText(correlationText(phases[i]), width, y);
    }
    const left = byId.get(a);
    const right = byId.get(b);

    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.textAlign = "left";
    ctx.fillStyle = t["--text-dim"];
    // Each name at its own end: the dot moves towards the louder one.
    ctx.fillText(a, 0, y);
    ctx.fillText(b, trackX + trackW + 10, y);

    // The track, with a centre mark: dead centre is the two sides matched.
    ctx.fillStyle = t["--meter-track"];
    ctx.fillRect(trackX, y - 3, trackW, 6);
    ctx.fillStyle = t["--line"];
    ctx.fillRect(trackX + trackW / 2 - 0.5, y - 6, 1, 12);

    if (!left || !right) {
      ctx.textAlign = "right";
      ctx.fillStyle = t["--text-faint"];
      ctx.fillText("--", textX, y);
      return;
    }

    const l = balanceLevel(left), r = balanceLevel(right);
    const quiet = Math.max(l, r) <= balanceBottom();
    // +-24 dB across the track; beyond that one side is effectively silent.
    const diff = quiet ? 0 : clamp(r - l, -24, 24);
    const px = trackX + ((diff + 24) / 48) * trackW;

    ctx.fillStyle = quiet ? t["--text-faint"] : t["--neon"];
    ctx.fillRect(Math.min(px, trackX + trackW / 2), y - 1.5, Math.abs(px - trackX - trackW / 2), 3);
    ctx.beginPath();
    ctx.arc(px, y, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.textAlign = "right";
    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.fillStyle = quiet ? t["--text-faint"] : t["--text"];
    ctx.fillText(quiet ? "silent" : differenceText(a, b, r - l),
      textX, y);
  });
}
/* One frame of the surround view.
 *
 * The levels are integrated once, here, and handed to all three painters.
 * They used to call surroundLevels() separately, and since the ballistics
 * are keyed per channel in a shared map, three calls meant the integrator
 * advanced three times per frame - a time constant three times shorter than
 * asked for, and dependent on how many panels happened to be drawn. Doing it
 * once is both correct and cheaper. */
function paintSurround(now) {
  const levels = surroundResolved(now);
  paintSurroundScope(now, levels);
  paintSurroundMeters(now, levels);
  paintBalance(now, levels);
}
function initSurround() {
  restoreMeterStyle();

  const pick = $("#signal-pick");
  if (pick) {
    pick.addEventListener("click", openSignalPicker);
    // Long-press/right-click is not discoverable, so clearing is a second
    // click on an already-on button only when nothing is chosen - otherwise
    // the picker opens and "tick nothing" is the clear.
    pick.dataset.on = meterOpts.signalChans ? "1" : "";
    const filter = $("#signal-filter");
    if (filter) filter.dataset.off = meterOpts.signalChans ? "1" : "";
  }
  for (const button of $$("#meter-style button")) {
    button.addEventListener("click", () => setMeterStyle(button.dataset.style));
  }
  const layout = $("#surround-layout");
  if (layout) layout.addEventListener("change", () => {
    surroundState.layout = layout.value;
    meterOpts.surroundLayout = layout.value;
    saveMeterOpts();
    // A different layout has different speakers, and its own patch.
    buildSurroundPatch();
  });
  const bus = $("#surround-bus");
  if (bus) bus.addEventListener("change", () => {
    surroundState.bus = bus.value;
    meterOpts.surroundBus = bus.value;
    saveMeterOpts();
  });
  const base = $("#surround-base");
  if (base) base.addEventListener("change", () => {
    surroundState.base = Math.max(0, (Number(base.value) || 1) - 1);
    base.value = String(surroundState.base + 1);
    meterOpts.surroundBase = surroundState.base;
    saveMeterOpts();
  });
  const reset = $("#surround-reset");
  if (reset) reset.addEventListener("click", () => { forgetPeaks(); vuLevels.clear(); });

  wireFullScreen($("#surround-full"), $("#surround"));

  const patchSheet = $("#surround-patch");
  const patchOpen = $("#surround-patch-open");
  if (patchSheet && patchOpen) {
    patchOpen.addEventListener("click", () => {
      buildSurroundPatch();
      // showModal() throws InvalidStateError on an already-open dialog,
      // which would leave the button permanently dead.
      if (patchSheet.open) patchSheet.close();
      patchSheet.showModal();
    });
    // Delegated, because the rows are rebuilt every time the sheet opens and
    // per-select listeners would be re-registered on each build.
    patchSheet.addEventListener("change", (event) => {
      const select = event.target.closest("select[data-speaker]");
      if (!select) return;
      setSurroundPatch(select.dataset.speaker, select.value);
      buildSurroundPatch();
    });
    const patchReset = $("#surround-patch-reset");
    if (patchReset) patchReset.addEventListener("click", () => {
      clearSurroundPatch();
      buildSurroundPatch();
    });
  }
}
