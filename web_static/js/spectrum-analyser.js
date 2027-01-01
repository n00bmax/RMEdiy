/* The Spectrum analyser: the fine spectrum as a curve to look into. It can stand still, it
 * has two cursors, a part of it can be made larger, and the strongest tones have names. */
const CURVE_WIDTHS = { 3: "1/3 octave", 6: "1/6 octave", 12: "1/12 octave", 24: "1/24 octave", 48: "1/48 octave" };
const CURVE_SHOWS = { louder: "The louder side", sides: "Left and right", difference: "Left and right, and their difference" };
const curveCards = new Map();    // canvas -> what the card keeps
const curveWide = (o) => FINE.per / (CURVE_WIDTHS[o.width] ? Number(o.width) : 12);

function curveFields(o) {
  return pickField("Show", "show", Object.entries(CURVE_SHOWS), o.show || "louder")
    + pickField("Resolution", "width", Object.entries(CURVE_WIDTHS), CURVE_WIDTHS[o.width] ? o.width : "12") + speedField(o, "medium")
    + pickField("Name the strongest tones", "peaks", [["0", "None"], ["3", "3"], ["5", "5"], ["8", "8"]], o.peaks || "3")
    + `<p class="hint">A tone reads its level down to 1/12 octave. Noise and music read lower the finer it is, because less of them falls into one step.</p>`;
}

/* Every slice counts, however often the card is drawn. */
const FINE_POWER = Float64Array.from({ length: 256 }, (_, v) => (v ? 10 ** ((v / 2 - 127) / 10) : 0));
function noteCurves(audio, now) {
  for (const [canvas, c] of curveCards) {
    if (!canvas.isConnected) { curveCards.delete(canvas); continue; }
    if (c.frozen || now - c.at > SHOWN_MS) continue;
    const sides = c.keys.map((key) => audio.fine?.[key]);
    if (!sides.every(Boolean)) continue;
    const part = c.noted && now - c.noted < 1000 ? 1 - Math.exp(-(now - c.noted) / 1000 / c.tau) : 1;
    c.noted = now;
    c.power = sides.map((side, s) => {
      const bytes = fineBytes(side.v), had = c.power[s] || new Float64Array(FINE.steps);
      return had.map((p, i) => p + (FINE_POWER[bytes[i]] - p) * part);
    });
    c.shown = c.power.map((p) => widen(p, c.wide));
    if (c.holding) c.top = c.shown.map((p, s) => p.map((v, i) => Math.max(v, c.top?.[s]?.[i] || 0)));
  }
}
const louderOf = (list) => (list.length < 2 ? list[0] : list[0].map((p, i) => Math.max(p, list[1][i])));

const CURVE_WHOLE = [0, FINE.steps];
function mountCurve(host, o) {
  host.innerHTML = `<div class="card-plot"><canvas data-fill="1" tabindex="0" role="img" aria-label="Spectrum analyser" title="Click for a cursor, and again for a second one. Drag to look closer, double click for all of it. With the keyboard: left and right move the cursor, Esc takes it away."></canvas></div>`
    + `<div class="card-foot"><button type="button" class="chip" data-act="freeze" aria-pressed="false">Freeze</button><button type="button" class="chip" data-act="hold" aria-pressed="false">Keep highest</button>`
    + `<button type="button" class="chip" data-act="keep" aria-pressed="false">Keep curve</button><button type="button" class="chip" data-act="all" hidden>Show all</button><span class="hint"></span></div>`;
  const canvas = $("canvas", host), note = $(".hint", host), foot = $(".card-foot", host);
  const button = (act) => $(`[data-act="${act}"]`, host);
  watchSize(canvas.parentElement);
  const c = { at: -Infinity, keys: [], id: "", tau: spectrumSpeed(o, "medium"), wide: curveWide(o), power: [], shown: [], view: CURVE_WHOLE, cursors: [], tones: [], tonesAt: -Infinity, drag: null };
  const clear = () => Object.assign(c, { power: [], shown: [], top: null, noted: 0, tones: [], kept: null, frozen: false });
  const acts = {
    freeze: () => { c.frozen = !c.frozen; c.noted = 0; },
    hold: () => { c.holding = !c.holding; c.top = null; },
    keep: () => { c.kept = c.kept || !c.shown.length ? null : louderOf(c.shown); },
    all: () => { c.view = CURVE_WHOLE; },
  };
  foot.addEventListener("click", (event) => acts[event.target.closest("[data-act]")?.dataset.act]?.());
  wireCurve(canvas, c);
  const update = (now) => {
    const why = audioTrouble(), cell = why ? null : measuredCell(o, audioCells(), "curve");
    foot.hidden = !cell;
    if (!cell) {
      dashPlaceholder(canvas, why || (o.chan ? "This channel cannot be measured now." : "Nothing plays right now."));
      return;
    }
    const id = measuredKey(cell);
    if (c.id !== id) { clear(); c.id = id; c.keys = cell.keys; }
    c.at = performance.now();
    // Frozen it needs no measurement, so the server may stop.
    if (!c.frozen) for (const key of cell.keys) fineShownAt.set(key, c.at);
    curveCards.set(canvas, c);
    const there = c.frozen || (audioIsFresh() && cell.keys.every((key) => state.audio.fine?.[key]));
    dashPlaceholder(canvas, !there && audioLeftOut(cell.keys) ? AUDIO_FULL : null);
    // An old curve must not pass for a live one. The kept one is a reference and stays.
    if (!there) Object.assign(c, { power: [], shown: [], noted: 0, tones: [], tone: null, was: null, steady: 0 });
    drawCurves(canvas, c, o, now);
    if (!textFrame) return;
    for (const [act, on] of [["freeze", c.frozen], ["hold", c.holding], ["keep", c.kept]]) {
      button(act).classList.toggle("is-on", Boolean(on));
      button(act).setAttribute("aria-pressed", String(Boolean(on)));
    }
    button("keep").disabled = !c.kept && !c.shown.length;
    button("all").hidden = c.view === CURVE_WHOLE;
    setText(note, `${cell.label}. ${!there ? "No measurement arrives." : `${c.frozen ? "Frozen. " : ""}${curveSays(c)}`}`);
  };
  update.everyFrame = true;
  return update;
}
/* What the cursors read, or else how clean a test tone is. */
function curveSays(c) {
  if (!c.shown.length) return "";
  const whole = louderOf(c.shown), read = (at) => fineDB(whole[Math.min(FINE.steps - 1, Math.floor(at))]);
  const say = (at) => `${hzText(stepHz(at))} ${noteText(stepHz(at))} ${formatLevel(read(at))} dB`;
  const [a, b] = c.cursors;
  if (b !== undefined) {
    const by = read(b) - read(a), wide = (b - a) / FINE.per;
    return `${say(a)} \u00b7 ${say(b)} \u00b7 ${Number.isFinite(by) ? `${signedText(by)} dB, ` : ""}${Math.abs(wide).toFixed(2)} octaves`;
  }
  if (a !== undefined) return say(a);
  const tone = c.tone;
  const part = (v) => `${(100 * v).toPrecision(2)} % (${(20 * Math.log10(v)).toFixed(0)} dB)`;
  return tone ? `Test tone ${hzText(tone.hz)}, ${formatLevel(tone.db)} dBFS${tone.overtones ? `, overtones ${part(tone.overtones)}` : ""}${tone.rest ? `, all but the tone ${part(tone.rest)}` : ""}` : "";
}

const CURVE_LEFT = 30, CURVE_RIGHT = 8;
function wireCurve(canvas, c) {
  const stepAt = (x) => c.view[0] + clamp((x - CURVE_LEFT) / Math.max(1, hostWidth(canvas, 400) - CURVE_LEFT - CURVE_RIGHT), 0, 1) * (c.view[1] - c.view[0]);
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    c.drag = { from: e.offsetX, to: e.offsetX };
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    c.mouse = [e.offsetX, e.offsetY];
    if (c.drag) c.drag.to = e.offsetX;
  });
  canvas.addEventListener("pointerleave", () => { c.mouse = null; });
  canvas.addEventListener("pointercancel", () => { c.drag = null; });
  canvas.addEventListener("pointerup", () => {
    const d = c.drag;
    c.drag = null;
    if (!d) return;
    const [from, to] = [stepAt(d.from), stepAt(d.to)].sort((a, b) => a - b);
    if (Math.abs(d.to - d.from) < 6) c.cursors = c.cursors.length === 2 ? [from] : [...c.cursors, from];
    else if (to - from >= FINE.per / 6) c.view = [from, to];
  });
  canvas.addEventListener("dblclick", () => { c.view = CURVE_WHOLE; c.cursors = []; });
  canvas.addEventListener("keydown", (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key], n = c.cursors.length;
    if (by && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (n) c.cursors[n - 1] = clamp(c.cursors[n - 1] + by * (e.shiftKey ? 12 : 1), 0, FINE.steps - 0.01);
      else c.cursors = [(c.view[0] + c.view[1]) / 2];
    } else if (e.key === "Escape" && n) c.cursors = c.cursors.slice(0, -1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
}

const CURVE_MARKS = [20, 30, 40, 50, 60, 80, 100, 150, 200, 300, 400, 500, 600, 800, 1000, 1500, 2000, 3000, 4000, 5000, 6000, 8000, 10000, 15000, 20000];
const CURVE_APART = 12;    // dB, each way, in the difference
function drawCurves(canvas, c, o, now) {
  const width = hostWidth(canvas, 400), height = hostHeight(canvas, 240), ctx = hidpi(canvas, width, height), t = theme();
  const floor = -meterFloor(now), right = width - CURVE_RIGHT, top = 8, last = height - 18;
  const pair = c.shown.length === 2, apart = pair && o.show === "difference" && height > 170;
  const bottom = apart ? Math.round(top + (last - top) * 0.7) : last, [from, to] = c.view;
  const x = (step) => CURVE_LEFT + ((step - from) / (to - from)) * (right - CURVE_LEFT);
  const y = (db) => bottom - ((clamp(db, floor, 0) - floor) / -floor) * (bottom - top);
  ctx.clearRect(0, 0, width, height);
  ctx.font = `10px ${CANVAS_FONT}`;
  ctx.textBaseline = "middle";
  ctx.lineWidth = 1;
  const rule = (x0, y0, x1, y1) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };
  ctx.strokeStyle = t["--line"];
  ctx.fillStyle = t["--text-dim"];
  ctx.textAlign = "right";
  for (let db = 0; db >= floor; db -= bottom - top < 110 ? 20 : 10) {
    const at = Math.round(y(db)) + 0.5;
    rule(CURVE_LEFT, at, right, at);
    ctx.fillText(String(db), CURVE_LEFT - 6, at);
  }
  ctx.textAlign = "center";
  let free = -Infinity;
  for (const hz of CURVE_MARKS) {
    const at = x(hzStep(hz)), name = spectrumLabel(hz), half = textWidth(ctx, name) / 2;
    if (at < CURVE_LEFT - 0.5 || at > right + 0.5) continue;
    rule(Math.round(at) + 0.5, top, Math.round(at) + 0.5, last);
    const mid = Math.min(at, width - half - 1);
    if (mid - half < free) continue;
    free = mid + half + 8;
    ctx.fillText(name, mid, height - 7);
  }
  const trace = (power, colour, fat, fill) => {
    ctx.beginPath();
    const first = Math.max(0, Math.floor(from) - 1), end = Math.min(FINE.steps - 1, Math.ceil(to) + 1);
    for (let i = first; i <= end; i++) ctx[i === first ? "moveTo" : "lineTo"](x(i + 0.5), y(fineDB(power[i])));
    ctx.strokeStyle = colour;
    ctx.lineWidth = fat;
    ctx.stroke();
    if (!fill) return;
    ctx.lineTo(x(end + 0.5), bottom);
    ctx.lineTo(x(first + 0.5), bottom);
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = colour;
    ctx.fill();
    ctx.globalAlpha = 1;
  };
  ctx.save();
  ctx.beginPath();
  ctx.rect(CURVE_LEFT, 0, right - CURVE_LEFT, last);
  ctx.clip();
  if (c.kept) trace(c.kept, t["--text-dim"], 1.5);
  const both = pair && (o.show === "sides" || apart || o.show === "difference");
  if (c.shown.length) {
    const lines = both ? c.shown : [louderOf(c.shown)], tops = c.top && (both ? c.top : [louderOf(c.top)]);
    lines.forEach((power, s) => {
      const colour = t[s ? "--neon-2" : "--neon"];
      if (tops) { ctx.globalAlpha = 0.55; trace(tops[s], colour, 1); ctx.globalAlpha = 1; }
      trace(power, colour, 1.5, !both);
    });
  }
  if (apart) drawApart(ctx, c.shown, { x, from, to, top: bottom + 8, bottom: last, right, floor, t });
  ctx.restore();
  if (apart) {
    ctx.fillStyle = t["--text-dim"];
    ctx.textAlign = "right";
    ctx.fillText("L", CURVE_LEFT - 6, bottom + 14);
    ctx.fillText("R", CURVE_LEFT - 6, last - 6);
  }
  if (both) {
    ctx.textAlign = "right";
    ctx.fillStyle = t["--neon"];
    ctx.fillText("L", right - 16, top + 8);
    ctx.fillStyle = t["--neon-2"];
    ctx.fillText("R", right - 4, top + 8);
  }
  drawTones(ctx, c, o, now, { x, y, from, to, right, top, t, floor });
  drawCursors(ctx, c, { x, from, to, right, top, last, t });
}
/* How much louder one side is at each frequency: up for left, down for right. */
function drawApart(ctx, [l, r], { x, from, to, top, bottom, right, floor, t }) {
  const middle = (top + bottom) / 2, least = 10 ** (floor / 10);
  ctx.strokeStyle = t["--line"];
  ctx.lineWidth = 1;
  ctx.strokeRect(CURVE_LEFT + 0.5, top + 0.5, right - CURVE_LEFT - 1, bottom - top - 1);
  ctx.beginPath();
  ctx.moveTo(CURVE_LEFT, Math.round(middle) + 0.5);
  ctx.lineTo(right, Math.round(middle) + 0.5);
  ctx.stroke();
  for (let i = Math.max(0, Math.floor(from)); i < Math.min(FINE.steps, to); i++) {
    if (Math.max(l[i], r[i]) < least) continue;     // nothing plays there
    const by = clamp(fineDB(Math.max(l[i], least)) - fineDB(Math.max(r[i], least)), -CURVE_APART, CURVE_APART);
    const tall = (by / CURVE_APART) * (bottom - top) / 2;
    ctx.fillStyle = t[by > 0 ? "--neon" : "--neon-2"];
    ctx.fillRect(x(i), Math.min(middle, middle - tall), x(i + 1) - x(i) + 0.3, Math.abs(tall));
  }
}
/* Names beside the strongest tones. They are looked for four times a second, or nobody
 * could read them. */
function drawTones(ctx, c, o, now, { x, y, from, to, right, top, t, floor }) {
  const most = Number(o.peaks ?? 3);
  if (!c.power.length) return;
  if (now - c.tonesAt > 250 || now < c.tonesAt) {
    const power = louderOf(c.power);
    c.tonesAt = now;
    c.tones = finePeaks(power, FINE.steps, floor);
    // A bass note can be as pure for a moment. A test tone stays as it is.
    const tone = toneQuality(power), same = tone && c.was && Math.abs(hzStep(tone.hz) - hzStep(c.was.hz)) < 0.5 && Math.abs(tone.db - c.was.db) < 0.5;
    c.steady = same ? (c.steady || 0) + 1 : 0;
    c.was = tone;
    c.tone = c.steady >= 8 ? tone : null;
  }
  const taken = [];
  for (const tone of c.tones.filter((p) => p.step >= from && p.step <= to).slice(0, most)) {
    const text = `${hzText(tone.hz)} ${noteText(tone.hz)}  ${formatLevel(tone.db)}`, wide = textWidth(ctx, text) + 8;
    const at = x(tone.step), left = clamp(at - wide / 2, CURVE_LEFT, right - wide);
    let up = Math.max(top, y(tone.db) - 22);
    while (up > top && taken.some((b) => left < b.right && left + wide > b.left && up < b.low && up + 15 > b.up)) up = Math.max(top, up - 4);
    taken.push({ left, right: left + wide, up, low: y(tone.db) + 3 });
    ctx.fillStyle = t["--panel"];
    ctx.globalAlpha = 0.85;
    ctx.fillRect(left, up, wide, 15);
    ctx.globalAlpha = 1;
    ctx.fillStyle = t["--text"];
    ctx.textAlign = "left";
    ctx.fillText(text, left + 4, up + 8);
    ctx.beginPath();
    ctx.arc(at, y(tone.db), 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
}
function drawCursors(ctx, c, { x, from, to, right, top, last, t }) {
  ctx.fillStyle = t["--text"];
  c.cursors.forEach((step, i) => {
    if (step < from || step > to) return;
    ctx.globalAlpha = 0.8;
    ctx.fillRect(Math.round(x(step)), top, 1, last - top);
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
    if (c.cursors.length === 2) ctx.fillText(String(i + 1), x(step) + 4, last - 8);
  });
  const d = c.drag;
  if (d && Math.abs(d.to - d.from) >= 6) {
    const [a, b] = [d.from, d.to].map((v) => clamp(v, CURVE_LEFT, right)).sort((p, q) => p - q);
    ctx.fillStyle = t["--neon"];
    ctx.globalAlpha = 0.18;
    ctx.fillRect(a, top, b - a, last - top);
    ctx.globalAlpha = 1;
  } else if (c.mouse && c.mouse[0] >= CURVE_LEFT && c.mouse[0] <= right) {
    const step = from + ((c.mouse[0] - CURVE_LEFT) / (right - CURVE_LEFT)) * (to - from), hz = stepHz(step);
    const text = `${hzText(hz)} ${noteText(hz)}`, wide = textWidth(ctx, text);
    ctx.globalAlpha = 0.35;
    ctx.fillRect(Math.round(c.mouse[0]), top, 1, last - top);
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
    ctx.fillText(text, Math.min(c.mouse[0] + 6, right - wide), top + 24);
  }
}
