/* The ADI-2 EQ page, and the filter maths every EQ curve uses. */

/* Biquad magnitude response, RBJ cookbook. The ADI-2 runs its EQ at the
 * device sample rate; 48 kHz is close enough for a display curve and keeps
 * the shape honest where it matters. */
function biquad(type, freq, gainDB, q) {
  const A = Math.pow(10, gainDB / 40);
  const w0 = (2 * Math.PI * freq) / SAMPLE_RATE;
  const cosw = Math.cos(w0);
  const sinw = Math.sin(w0);
  const alpha = sinw / (2 * Math.max(q, 0.05));
  let b0, b1, b2, a0, a1, a2;

  switch (type) {
    case "lowshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * cosw + s);
      b1 = 2 * A * ((A - 1) - (A + 1) * cosw);
      b2 = A * ((A + 1) - (A - 1) * cosw - s);
      a0 = (A + 1) + (A - 1) * cosw + s;
      a1 = -2 * ((A - 1) + (A + 1) * cosw);
      a2 = (A + 1) + (A - 1) * cosw - s;
      break;
    }
    case "highshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cosw + s);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosw);
      b2 = A * ((A + 1) + (A - 1) * cosw - s);
      a0 = (A + 1) - (A - 1) * cosw + s;
      a1 = 2 * ((A - 1) - (A + 1) * cosw);
      a2 = (A + 1) - (A - 1) * cosw - s;
      break;
    }
    case "highpass":
      b0 = (1 + cosw) / 2; b1 = -(1 + cosw); b2 = (1 + cosw) / 2;
      a0 = 1 + alpha; a1 = -2 * cosw; a2 = 1 - alpha;
      break;
    case "lowpass":
      b0 = (1 - cosw) / 2; b1 = 1 - cosw; b2 = (1 - cosw) / 2;
      a0 = 1 + alpha; a1 = -2 * cosw; a2 = 1 - alpha;
      break;
    default: // peaking
      b0 = 1 + alpha * A; b1 = -2 * cosw; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cosw; a2 = 1 - alpha / A;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
function magnitudeDB(c, freq) {
  const w = (2 * Math.PI * freq) / SAMPLE_RATE;
  const cos1 = Math.cos(w), sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w), sin2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * cos1 + c.b2 * cos2;
  const ni = -(c.b1 * sin1 + c.b2 * sin2);
  const dr = 1 + c.a1 * cos1 + c.a2 * cos2;
  const di = -(c.a1 * sin1 + c.a2 * sin2);
  const num = Math.sqrt(nr * nr + ni * ni);
  const den = Math.sqrt(dr * dr + di * di) || 1e-12;
  return 20 * Math.log10(num / den);
}
/* TotalMix's low cut: one first-order stage for each 6 dB of slope, together
 * 3 dB down at the frequency. The manual gives the 3 dB, and the stages were
 * fitted to TotalMix's own curve at 12 dB/oct (a Butterworth does not fit). */
function lowCutDB(freq, order, hz) {
  const stage = freq * Math.sqrt(2 ** (1 / order) - 1);
  return -order * 10 * Math.log10(1 + (stage / hz) ** 2);
}
function lowCutOf(prefix) {
  if (!ctlOn(`${prefix}/lowcut/enable`)) return null;
  const freq = Number(ctlValue(`${prefix}/lowcut/freq`));
  if (!(freq > 0)) return null;
  return { freq, order: clamp(Number(ctlValue(`${prefix}/lowcut/slope`) ?? 0), 0, 3) + 1 };
}
const BAND_TYPES = ["peaking", "lowshelf", "highpass", "lowpass"];
const BAND5_TYPES = ["peaking", "highshelf", "lowpass"];
/* eqBands assembles the five bands plus the bass and treble shelves for one
 * EQ address, in display units, from the model and the live status. */
/* The settings that shape one side. The EQ switch and Bass/Treble work on both
 * sides and the unit keeps them with the left one, so a right side borrows them. */
function eqParams(address) {
  const model = state.adiModel;
  const own = model?.params[String(address)] || [];
  const left = model?.sections?.find((s) => s.eq_right === address)?.eq_left;
  if (left === undefined) return own;
  const has = new Set(own.map((m) => m.index));
  return [...own, ...(model.params[String(left)] || []).filter((m) => !has.has(m.index))];
}
function adiEQEnabled(address) {
  const meta = eqParams(address)
    .find((p) => p.name === "EQ Enable");
  return meta ? displayValue(meta) !== 0 : true;
}
function eqBands(address, read = displayValue) {
  const params = eqParams(address);
  const byBand = new Map();
  for (const meta of params) {
    if (!meta.band) continue;
    if (!byBand.has(meta.band)) byBand.set(meta.band, {});
    byBand.get(meta.band)[meta.role] = meta;
  }

  const bands = [];
  for (const [band, roles] of [...byBand].sort((a, b) => a[0] - b[0])) {
    const gain = roles.gain ? read(roles.gain) : 0;
    const freq = roles.freq ? read(roles.freq) : undefined;
    const q = roles.q ? read(roles.q) : 1;
    if (freq === undefined) continue;

    let type = "peaking";
    if (band === 6) type = "lowshelf";
    else if (band === 7) type = "highshelf";
    else if (roles.type) {
      const index = Math.round(read(roles.type) ?? 0);
      const table = band === 5 ? BAND5_TYPES : BAND_TYPES;
      type = table[index] ?? "peaking";
    }
    bands.push({
      band,
      label: band === 6 ? "Bass" : band === 7 ? "Treble" : `B${band}`,
      type,
      gain: gain ?? 0,
      freq,
      q: q ?? 1,
      roles,
    });
  }
  return bands;
}
const EQ_MIN_HZ = 20;
const EQ_MAX_HZ = 20000;
const EQ_RANGE_DB = 16;
const hzToX = (hz, w) =>
  ((Math.log10(clamp(hz, EQ_MIN_HZ, EQ_MAX_HZ)) - Math.log10(EQ_MIN_HZ)) /
    (Math.log10(EQ_MAX_HZ) - Math.log10(EQ_MIN_HZ))) * w;
const xToHz = (x, w) =>
  Math.pow(10, Math.log10(EQ_MIN_HZ) + (clamp(x, 0, w) / w) * (Math.log10(EQ_MAX_HZ) - Math.log10(EQ_MIN_HZ)));
const dbToY = (db, h, range = EQ_RANGE_DB) => h / 2 - (clamp(db, -range, range) / range) * (h / 2 - 10);
const yToDB = (y, h, range = EQ_RANGE_DB) => clamp(((h / 2 - y) / (h / 2 - 10)) * range, -range, range);
function eqAddress() {
  const section = state.adiModel?.sections.find((s) => s.address === state.eqChannel);
  if (!section) return null;
  return state.eqSide === "right" ? section.eq_right : section.eq_left;
}
function paintEQ() {
  const address = eqAddress();
  const before = address === null ? null : eqBefore(address);
  drawEQCurve($("#eq-curve"), eqBands(address), {
    height: clamp(window.innerHeight - 500, 240, 1000), enabled: adiEQEnabled(address), before: before?.bands,
  });
  setText($("#eq-before"), before ? before.name : "");
  $("#eq-before").hidden = !before;
  paintEQBypass(address);
}
/* Draw an EQ response onto any canvas.
 *
 * Factored out of paintEQ so a section can carry its own curve. The ADI-2's
 * EQ used to live on a page of its own, which meant the only way to see what
 * the Line Out EQ was doing was to leave the page showing the Line Out. The
 * curve is the one part of an EQ you read at a glance, so it belongs beside
 * the controls it describes.
 *
 * compact drops the grid labels and the per-band traces: at 90px there is no
 * room for them, and the shape is the whole point at that size. */
/* The curve is the same picture whatever produced the bands - the ADI-2's
 * parameter model or a TotalMix channel's per-band freq addresses - so it
 * takes the band list rather than looking one up. opts.enabled dims it when
 * the EQ is bypassed; opts.maxGain widens the dB axis for a room EQ. */
function drawEQCurve(canvas, bands, opts = {}) {
  if (!canvas) return;
  // TotalMix's bands reach 20 dB, the ADI-2's 12.
  const range = opts.range ? opts.range + 2 : EQ_RANGE_DB;
  const lines = opts.range ? { top: opts.range, step: 5, label: 10 } : { top: 12, step: 3, label: 3 };
  const compact = Boolean(opts.compact);
  const cssW = Math.max(80, (opts.width ?? canvas.parentElement.clientWidth) - (compact ? 2 : 16));
  const cssH = opts.height ?? 320;
  // This was a third hand-rolled copy of the hi-DPI dance, and like the
  // bridge's copy it set style.width without style.height - the one thing
  // hidpi() exists to stop, because CSS then stretches the bitmap and the
  // curve is drawn at one height and displayed at another.
  const ctx = hidpi(canvas, cssW, cssH);
  const t = theme();
  const colour = (n) => t[n] || "#888";
  ctx.clearRect(0, 0, cssW, cssH);

  // What the EQ works on, faint and behind everything.
  if (opts.behind) {
    const { hz, levels, floor, note } = opts.behind, foot = cssH - 12;
    ctx.beginPath();
    ctx.moveTo(hzToX(hz[0], cssW), foot);
    levels.forEach((db, i) => ctx.lineTo(hzToX(hz[i], cssW), foot - clamp(1 + db / floor, 0, 1) * (foot - 8)));
    ctx.lineTo(hzToX(hz.at(-1), cssW), foot);
    ctx.closePath();
    ctx.fillStyle = colour("--meter-mid");
    ctx.globalAlpha = 0.28;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.font = `9px ${CANVAS_FONT}`;
    ctx.fillStyle = colour("--text-dim");
    ctx.textAlign = "right";
    ctx.fillText(note, cssW - 4, 10);
  }

  // Grid: decade lines on a log axis, dB lines every 3 dB.
  ctx.font = `9px ${CANVAS_FONT}`;
  ctx.strokeStyle = colour("--line");
  ctx.fillStyle = colour("--text-faint");
  ctx.lineWidth = 1;
  for (const hz of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    const x = hzToX(hz, cssW);
    ctx.globalAlpha = hz === 100 || hz === 1000 || hz === 10000 ? 0.75 : 0.35;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, cssH - 12); ctx.stroke();
    ctx.globalAlpha = 1;
    if (!compact) {
      // A centred label at the first or last decade hangs half off the
      // canvas and is clipped, so 20 reads "0" and 20k reads "2". Anchor
      // the edges inward instead of centring them.
      const label = formatHz(hz);
      const half = ctx.measureText(label).width / 2;
      ctx.textAlign = "center";
      ctx.fillText(label, Math.min(Math.max(x, half + 1), cssW - half - 1), cssH - 2);
    }
  }
  for (let db = -lines.top; db <= lines.top; db += lines.step) {
    const y = dbToY(db, cssH, range);
    ctx.globalAlpha = db === 0 ? 0.8 : 0.3;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cssW, y); ctx.stroke();
    ctx.globalAlpha = 1;
    if (db !== 0 && !compact && db % lines.label === 0) {
      ctx.textAlign = "left";
      ctx.fillText(db > 0 ? `+${db}` : String(db), 3, y - 2);
    }
  }

  bands = bands || [];
  const enabled = opts.enabled !== false;

  if (!bands.length) {
    ctx.fillStyle = colour("--text-faint");
    ctx.textAlign = "center";
    ctx.fillText("no EQ data yet", cssW / 2, cssH / 2);
    return;
  }

  // What it is compared with, thin and in the second colour.
  if (opts.before) {
    const coeffs = opts.before.map((b) => biquad(b.type, b.freq, b.gain, b.q));
    ctx.beginPath();
    for (let x = 0; x <= cssW; x += 2) {
      const hz = xToHz(x, cssW);
      const y = dbToY(coeffs.reduce((db, c) => db + magnitudeDB(c, hz), 0), cssH, range);
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = colour("--neon-2");
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }

  // Per-band contributions, faint.
  const points = 420;
  const sum = new Float64Array(points);
  bands.forEach((band, i) => {
    const coeffs = biquad(band.type, band.freq, band.gain, band.q);
    ctx.beginPath();
    for (let p = 0; p < points; p += 1) {
      const hz = xToHz((p / (points - 1)) * cssW, cssW);
      const db = magnitudeDB(coeffs, hz);
      sum[p] += db;
      const x = (p / (points - 1)) * cssW;
      const y = dbToY(db, cssH, range);
      p === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    if (compact) return;
    ctx.strokeStyle = bandColour(i, colour);
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  });

  // Summed response.
  ctx.beginPath();
  for (let p = 0; p < points; p += 1) {
    const x = (p / (points - 1)) * cssW;
    const y = dbToY(sum[p], cssH, range);
    p === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  const cut = opts.lowCut;
  const live = enabled && !cut;
  ctx.strokeStyle = live ? colour("--neon") : colour("--text-faint");
  ctx.lineWidth = live ? 2 : 1;
  ctx.shadowBlur = live ? 8 : 0;
  ctx.shadowColor = colour("--neon");
  ctx.stroke();

  /* The low cut has its own switch, so it is in the result with the EQ off
     too. It runs off the bottom instead of flattening at the last line. */
  if (cut) {
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, cssW, cssH - 12); ctx.clip();
    ctx.beginPath();
    for (let p = 0; p < points; p += 1) {
      const x = (p / (points - 1)) * cssW;
      const db = (enabled ? sum[p] : 0) + lowCutDB(cut.freq, cut.order, xToHz(x, cssW));
      const y = cssH / 2 - (db / range) * (cssH / 2 - 10);
      p === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = colour("--neon");
    ctx.lineWidth = 2;
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.restore();
  }
  ctx.shadowBlur = 0;

  // Draggable handles. A compact curve is a readout, not a control.
  const labelled = [];
  if (!compact) bands.forEach((band, i) => {
    const x = hzToX(band.freq, cssW);
    const y = dbToY(band.gain, cssH, range);
    ctx.fillStyle = bandColour(i, colour);
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = colour("--text");
    ctx.textAlign = "center";
    // Two bands close in frequency would print over each other, so the
    // second one goes under its handle.
    const half = ctx.measureText(band.label).width / 2 + 2;
    const hits = (ly) => labelled.some((l) => Math.abs(l.x - x) < l.half + half && Math.abs(l.y - ly) < 11);
    const ly = hits(y - 9) && !hits(y + 17) ? y + 17 : y - 9;
    labelled.push({ x, y: ly, half });
    ctx.fillText(band.label, x, ly);
  });

  canvas._bands = bands;
  canvas._size = { w: cssW, h: cssH, range };
}
/* One colour a band, nine for the Room EQ. None is one that means good or bad. */
function bandColour(i, colour) {
  return colour(`--band-${(i % 9) + 1}`);
}
/* A band's tag, in the colour its dot has on the curve. */
function bandTag(i, text) {
  return `<span class="eq-band" style="--band:${bandColour(i, (name) => `var(${name})`)}">${text}</span>`;
}
function buildEQControls() {
  const address = eqAddress();
  const host = $("#eq-bands");
  const enableHost = $("#eq-enable");
  host.innerHTML = "";
  enableHost.innerHTML = "";
  if (address === null || !state.adiModel) return;

  const params = eqParams(address);
  for (const meta of params) {
    if (meta.name === "EQ Enable" || meta.name === "Bass/Treble Enable") {
      const control = buildControl(meta);
      adiControls.add(control);
      enableHost.append(control.row);
    }
  }

  const byBand = new Map();
  for (const meta of params) {
    if (!meta.band) continue;
    if (!byBand.has(meta.band)) byBand.set(meta.band, []);
    byBand.get(meta.band).push(meta);
  }

  let index = 0;
  for (const [band, metas] of [...byBand].sort((a, b) => a[0] - b[0])) {
    const card = document.createElement("div");
    card.className = "band-card";
    card.style.setProperty("--band", bandColour(index, (name) => `var(${name})`));
    const title = document.createElement("h3");
    title.textContent = band === 6 ? "Bass" : band === 7 ? "Treble" : `Band ${band}`;
    card.append(title);
    // The type goes last: only the outer bands have one, and first it pushed
    // their sliders out of line with the rest.
    for (const meta of [...metas].sort((x, y) => (x.role === "type") - (y.role === "type"))) {
      const control = buildControl(meta, { label: meta.role });
      adiControls.add(control);
      card.append(control.row);
    }
    host.append(card);
    index += 1;
  }

  const section = state.adiModel.sections.find((s) => s.address === address);
  $("#eq-hint").textContent = section ? `${section.name}` : "";
  updateADIValues();
  paintEQCompare();
  state.dirty.eq = true;
}
function buildEQSelectors() {
  const model = state.adiModel;
  if (!model) return;
  const channels = model.sections.filter((s) => s.kind === "channel" && s.eq_left);
  $("#eq-channel").innerHTML = channels
    .map((s) => `<button data-address="${s.address}"${s.address === state.eqChannel ? ' class="is-active"' : ""}>${esc(s.name)}</button>`)
    .join("");
  for (const button of $$("#eq-channel button")) {
    button.addEventListener("click", () => {
      state.eqChannel = Number(button.dataset.address);
      buildEQSelectors();
      buildEQControls();
    });
  }
  for (const button of $$("#eq-side button")) {
    button.classList.toggle("is-active", button.dataset.side === state.eqSide);
    button.onclick = () => {
      state.eqSide = button.dataset.side;
      buildEQSelectors();
      buildEQControls();
    };
  }
}
/* The band whose handle is under the pointer. */
function bandUnder(canvas, event) {
  const size = canvas._size;
  if (!size) return null;
  const rect = canvas.getBoundingClientRect();
  let best = null, nearest = 18;
  for (const band of canvas._bands || []) {
    const distance = Math.hypot(hzToX(band.freq, size.w) - (event.clientX - rect.left), dbToY(band.gain, size.h, size.range) - (event.clientY - rect.top));
    if (distance < nearest) { best = band; nearest = distance; }
  }
  return best && { band: best, size };
}
/* Dragging a handle sets that band's frequency and gain at once, the way a
 * real EQ behaves. */
function wireEQDrag() {
  const canvas = $("#eq-curve");
  let active = null;

  const pick = (event) => bandUnder(canvas, event);

  canvas.addEventListener("pointerdown", (event) => {
    active = pick(event);
    if (!active) return;
    active.step = newStep(`${adiSectionName(active.band.roles.gain?.address ?? active.band.roles.freq?.address)} EQ band`);
    canvas.setPointerCapture(event.pointerId);
  });

  canvas.addEventListener("pointermove", (event) => {
    canvas.style.cursor = pick(event) ? "grab" : "default";
    if (!active) return;
    const rect = canvas.getBoundingClientRect();
    const hz = Math.round(xToHz(event.clientX - rect.left, active.size.w));
    const db = clamp(Math.round(yToDB(event.clientY - rect.top, active.size.h) * 2) / 2, -12, 12);
    const { roles } = active.band;
    // Only move what there is a parameter for, and only as far as that
    // parameter goes. Setting band.freq/gain unconditionally moved the handle
    // for a band that has no such control, and moved it past limits the
    // device would clamp - either way the curve showed something that was
    // never going to be true.
    if (roles.freq) {
      const value = clamp(hz, roles.freq.min, roles.freq.max);
      active.band.freq = value;
      showADIValue(roles.freq, value);
      queueWrite(`${roles.freq.address}.${roles.freq.index}`, "/api/adi/value",
        { address: roles.freq.address, index: roles.freq.index, value }, "Freq", 60, active.step);
    }
    if (roles.gain) {
      const value = clamp(db, roles.gain.min, roles.gain.max);
      active.band.gain = value;
      showADIValue(roles.gain, value);
      queueWrite(`${roles.gain.address}.${roles.gain.index}`, "/api/adi/value",
        { address: roles.gain.address, index: roles.gain.index, value }, "Gain", 60, active.step);
    }
    state.dirty.eq = true;
  });

  const release = (event) => {
    if (active) canvas.releasePointerCapture?.(event.pointerId);
    active = null;
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
}
