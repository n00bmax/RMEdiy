/* ---- importing EQ filters ----------------------------------------------
 *
 * Reads the text REW exports as "filter settings", which Equalizer APO and
 * AutoEq write too, and fits it to a Room EQ or an ADI-2 EQ:
 *
 *   Preamp: -6.0 dB
 *   Filter  1: ON  PK       Fc    63.0 Hz   Gain  -5.0 dB  Q  4.00
 *
 * The hardware has fewer bands than those programs and only its outermost
 * ones can be shelves or cuts, so a file does not always fit. Whatever is
 * left out or limited is listed before anything is written. */
const EQ_FILTER_SHAPES = {
  PK: "peaking", PEQ: "peaking", LS: "lowshelf", LSC: "lowshelf", LSQ: "lowshelf",
  HS: "highshelf", HSC: "highshelf", HSQ: "highshelf",
  LP: "lowpass", LPQ: "lowpass", HP: "highpass", HPQ: "highpass",
};
/* REW writes numbers in the system's locale, so a comma is a decimal point
 * unless it groups thousands, which only a frequency can reach. */
function eqNumber(text, grouped) {
  let s = String(text).replace(/\s/g, "");
  if (s.includes(",") && s.includes(".")) {
    s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (grouped && /^\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, "");
  else s = s.replace(",", ".");
  return Number(s);
}
function parseEQFilters(text) {
  const out = { preamp: null, filters: [], skipped: [] };
  for (const line of String(text).split(/\r?\n/)) {
    const pre = line.match(/^\s*Preamp\s*:\s*([-+]?[\d.,]+)\s*dB/i);
    if (pre) { out.preamp = eqNumber(pre[1]); continue; }
    const m = line.match(/^\s*Filter\s*\d*\s*:\s*(ON|OFF)\s+([A-Za-z]+)(.*)$/i);
    if (!m || m[1].toUpperCase() === "OFF" || /^none$/i.test(m[2])) continue;
    const shape = EQ_FILTER_SHAPES[m[2].toUpperCase()];
    const fc = m[3].match(/Fc\s+([\d.,\s]+?)\s*(k?)Hz/i);
    const freq = fc ? eqNumber(fc[1], true) * (fc[2] ? 1000 : 1) : NaN;
    const gain = m[3].match(/Gain\s+([-+]?[\d.,]+)\s*dB/i);
    const q = m[3].match(/\bQ\s+([\d.,]+)/i);
    const bw = m[3].match(/BW\s+Oct\s+([\d.,]+)/i);
    if (!shape || !(freq > 0)) { out.skipped.push(line.trim()); continue; }
    let width = 0.7;
    if (q) width = eqNumber(q[1]);
    else if (bw) { const k = 2 ** eqNumber(bw[1]); width = Math.sqrt(k) / (k - 1); }
    out.filters.push({ shape, freq, gain: gain ? eqNumber(gain[1]) : 0, q: width });
  }
  return out;
}
const EQ_SHAPE_NAMES = {
  peaking: "peak", lowshelf: "low shelf", highshelf: "high shelf", lowpass: "low pass", highpass: "high pass",
};
const eqHz = (hz) => (hz >= 1000 ? `${+(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`);
/* Give each filter a band that can take it. Shelves and cuts go first since
 * few bands accept them; then peaks in frequency order, on fixed bands where
 * possible. With more filters than bands the smallest gains are left out. */
function fitEQFilters(filters, bands) {
  const isCut = (f) => f.shape === "lowpass" || f.shape === "highpass";
  const weight = (f) => (isCut(f) ? 1000 : Math.abs(f.gain));
  const ranked = [...filters].sort((a, b) => weight(b) - weight(a));
  const left = ranked.slice(bands.length).map((f) => ({ f, why: "no band left" }));
  const keep = ranked.slice(0, bands.length);
  const free = new Set(bands);
  const placed = new Map();
  const place = (f, order) => {
    const band = order.find((b) => free.has(b)
      && (b.shapes ? b.shapes.includes(f.shape) : f.shape === "peaking") && f.freq >= b.freq[0]);
    if (!band) { left.push({ f, why: `no free band takes a ${EQ_SHAPE_NAMES[f.shape]} at ${eqHz(f.freq)}` }); return; }
    free.delete(band);
    placed.set(band, f);
  };
  for (const f of keep.filter((x) => x.shape !== "peaking")) {
    place(f, f.shape === "lowshelf" || f.shape === "highpass" ? bands : [...bands].reverse());
  }
  const peaks = [...bands.filter((b) => !b.shapes), ...bands.filter((b) => b.shapes)];
  for (const f of keep.filter((x) => x.shape === "peaking").sort((a, b) => a.freq - b.freq)) place(f, peaks);

  const limited = [];
  const values = bands.map((band) => {
    const f = placed.get(band);
    // An unused band is made flat, or the old curve would stay under the new.
    if (!f) return { band, gain: 0, type: band.shapes ? 0 : null };
    const fit = (name, [lo, hi, step]) => {
      const v = clamp(f[name], lo, hi);
      if (v !== f[name]) limited.push(`${eqHz(f.freq)}: ${name === "q" ? "Q" : name} ${+f[name].toFixed(2)} limited to ${v}`);
      return +(Math.round(v / step) * step).toFixed(2);
    };
    return {
      band, filter: f, type: band.shapes ? band.shapes.indexOf(f.shape) : null,
      freq: fit("freq", band.freq), gain: fit("gain", band.gain), q: fit("q", band.q),
    };
  });
  return { values, left, limited };
}
/* The bands there are, what each can be and what it holds now. */
const eqShapeNow = (target, b) => (b.shapes ? b.shapes[Math.round(target.read(b.at.type) ?? 0)] : "peaking");
function eqBandsNow(target) {
  return target.bands.map((b) => ({
    label: b.label, type: eqShapeNow(target, b), freq: Number(target.read(b.at.freq)),
    gain: Number(target.read(b.at.gain) ?? 0), q: Number(target.read(b.at.q) ?? 1),
  })).filter((b) => b.freq > 0);
}
function eqBandsTable(target) {
  const [lo, hi] = target.bands[0].gain;
  const now = new Map(eqBandsNow(target).map((b) => [b.label, b]));
  const rows = target.bands.map((b) => {
    const is = now.get(b.label);
    return `<tr><th>${b.label}</th><td>${(b.shapes || ["peaking"]).map((s) => EQ_SHAPE_NAMES[s]).join(", ")}</td>`
      + `<td>${is ? `${eqHz(is.freq)}, ${is.gain.toFixed(1)} dB, Q ${is.q.toFixed(1)}` : "not reported"}</td></tr>`;
  }).join("");
  return `<p class="hint">${target.bands.length} bands, ${lo} to +${hi} dB each</p>`
    + `<table><tr><th></th><th>Can be</th><th>Now</th></tr>${rows}</table>`;
}
/* The curve now and the one an import would leave. */
function drawEQImport(target, plan) {
  const after = plan?.values.filter((v) => v.filter)
    .map((v) => ({ label: v.band.label, type: v.filter.shape, freq: v.freq, gain: v.gain, q: v.q }));
  $("#eq-import-graph").hidden = !plan;
  if (!plan) return;
  drawEQCurve($("#eq-import-graph canvas"), after, {
    height: 190, before: eqBandsNow(target), range: target.bands[0].gain[1] > 12 ? 20 : undefined,
  });
}
/* What an import writes to. `at` names the four controls of a band. */
function roomEQTarget(prefix) {
  const ch = state.channels.find((c) => c.type === "output" && `/output/${c.index}` === prefix);
  const bands = tmixBands(prefix, 9, "roomeq").map((b) => ({
    label: b.label, at: b.addresses, shapes: ctlHas(b.addresses.type) ? bandTypeTable(Number(b.label.slice(1))).shapes : null,
    freq: [20, 20000, 1], gain: [-20, 20, 0.1], q: [0.4, 9.9, 0.1],
  }));
  return {
    name: `Room EQ of ${ch ? ch.name : prefix}`, bands,
    preamp: ctlHas(`${prefix}/gain`) ? { at: `${prefix}/gain`, range: [-24, 3] } : null,
    read: (at) => ctlValue(at),
    write: (writes) => request("/api/totalmix/controls", {
      method: "POST", body: JSON.stringify({ writes: writes.map((w) => ({ address: w.at, value: w.value })) }),
    }),
  };
}
const ADI_BAND_SHAPES = {
  1: ["peaking", "lowshelf", "highpass", "lowpass"],
  5: ["peaking", "highshelf", "lowpass"],
};
function adiEQTarget(address) {
  const params = state.adiModel?.params[String(address)] || [];
  const section = state.adiModel?.sections.find((s) => s.address === address);
  const bands = [1, 2, 3, 4, 5].map((n) => {
    const at = {};
    const range = {};
    for (const m of params.filter((p) => p.band === n)) {
      at[m.role] = m;
      range[m.role] = [m.min, m.max, m.step];
    }
    return { label: `B${n}`, at, shapes: at.type ? ADI_BAND_SHAPES[n] : null, ...range };
  }).filter((b) => b.at.gain);
  return {
    name: `ADI-2 ${section ? section.name : "EQ"}`, bands, preamp: null,
    read: (meta) => displayValue(meta),
    write: async (writes) => {
      for (const { at, value } of writes) {
        await request("/api/adi/value", {
          method: "POST", body: JSON.stringify({ address: at.address, index: at.index, value }),
        });
      }
    },
  };
}
function eqImportWrites(target, plan, preamp) {
  const writes = [];
  for (const v of plan.values) {
    if (v.type !== null) writes.push({ at: v.band.at.type, value: v.type });
    if (v.filter) {
      writes.push({ at: v.band.at.freq, value: v.freq }, { at: v.band.at.q, value: v.q });
    }
    writes.push({ at: v.band.at.gain, value: v.gain });
  }
  if (preamp !== null && target.preamp) {
    writes.push({ at: target.preamp.at, value: clamp(preamp, ...target.preamp.range) });
  }
  return writes;
}
let eqImport = null; // { target, writes, undo }
function openEQImport(target) {
  const sheet = $("#eq-import");
  if (!sheet || !target.bands.length) return;
  eqImport = { target, writes: null, undo: null };
  $("#eq-import-title").textContent = `Import into ${target.name}`;
  $("#eq-import-undo").hidden = true;
  if (sheet.open) sheet.close();
  sheet.showModal();
  previewEQImport(); // after opening, so the graph has a width
}
function previewEQImport() {
  const { target } = eqImport;
  const parsed = parseEQFilters($("#eq-import-text").value);
  const out = $("#eq-import-preview");
  const apply = $("#eq-import-apply");
  eqImport.writes = null;
  apply.disabled = true;
  if (!parsed.filters.length) {
    out.innerHTML = ($("#eq-import-text").value.trim()
      ? `<p class="hint">No filters found. Each should be a line such as: Filter 1: ON PK Fc 63 Hz Gain -5.0 dB Q 4.0</p>` : "")
      + eqBandsTable(target);
    drawEQImport(target, null);
    return;
  }
  const plan = fitEQFilters(parsed.filters, target.bands);
  eqImport.writes = eqImportWrites(target, plan, parsed.preamp);
  apply.disabled = !state.canWrite;
  drawEQImport(target, plan);
  const rows = plan.values.map((v) => (v.filter
    ? `<tr><th>${v.band.label}</th><td>${EQ_SHAPE_NAMES[v.filter.shape]}</td><td>${eqHz(v.freq)}</td>`
      + `<td>${v.gain.toFixed(1)} dB</td><td>Q ${v.q.toFixed(1)}</td></tr>`
    : `<tr class="is-flat"><th>${v.band.label}</th><td colspan="4">flat</td></tr>`)).join("");
  const notes = [
    ...plan.left.map(({ f, why }) => `Left out ${EQ_SHAPE_NAMES[f.shape]}, ${eqHz(f.freq)}, ${f.gain} dB: ${why}`),
    ...plan.limited,
    ...parsed.skipped.map((l) => `Not supported: ${l}`),
  ];
  if (parsed.preamp !== null) {
    notes.push(target.preamp ? `Preamp ${parsed.preamp} dB goes to Volume cal.`
      : `Preamp ${parsed.preamp} dB is not applied: this EQ has no gain of its own, so lower the volume to match`);
  }
  out.innerHTML = `<table>${rows}</table>`
    + (notes.length ? `<ul>${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : "");
}
async function writeEQImport(writes, done) {
  const apply = $("#eq-import-apply");
  apply.disabled = true;
  try {
    await eqImport.target.write(writes);
    notify(done);
    return true;
  } catch (err) {
    notify(`Import failed: ${err.message}`, "error");
    return false;
  } finally {
    apply.disabled = false;
  }
}
function wireEQImport() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-eqimport]");
    if (!button) return;
    const at = button.dataset.eqimport;
    if (at !== "adi") openEQImport(roomEQTarget(at));
    else if (eqAddress() !== null) openEQImport(adiEQTarget(eqAddress()));
  });
  $("#eq-import-text")?.addEventListener("input", previewEQImport);
  $("#eq-import-file")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    $("#eq-import-text").value = await file.text();
    event.target.value = "";
    previewEQImport();
  });
  $("#eq-import-apply")?.addEventListener("click", async () => {
    if (!eqImport?.writes) return;
    const { target, writes } = eqImport;
    // Taken before writing and kept on failure: a half-written EQ is the one
    // that most needs putting back.
    eqImport.undo ||= writes.map(({ at }) => ({ at, value: target.read(at) }))
      .filter((w) => w.value !== null && w.value !== undefined);
    $("#eq-import-undo").hidden = false;
    await writeEQImport(writes, `Filters written to ${target.name}`);
  });
  $("#eq-import-undo")?.addEventListener("click", async () => {
    if (!eqImport?.undo) return;
    if (await writeEQImport(eqImport.undo, `Put back ${eqImport.target.name}`)) {
      eqImport.undo = null;
      $("#eq-import-undo").hidden = true;
    }
  });
}
