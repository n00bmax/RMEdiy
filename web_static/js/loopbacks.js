/* Which channel stands in for an output that has no Loopback of its own. The user
 * says so; what carries the same mix is only offered. */
const assignedLoopbacks = () => state.status?.audio?.assigned || {};

/* A channel in words, also half of a pair, whose right side has no name of its own. */
function channelInWords(key) {
  const group = channelGroups().byKey.get(key);
  if (!group) return key;
  return group.stereo ? `${group.name} ${group.members[0].key === key ? "left" : "right"}` : group.name;
}
/* Where the channels of a cell are measured, or "" when that is themselves. */
function measuredElsewhere(keys) {
  const by = assignedLoopbacks(), at = keys.map((key) => by[key]);
  if (!at.some(Boolean)) return "";
  const group = channelGroups().byKey.get(at[0]);
  if (group && group.members.length === keys.length && group.members.every((m, i) => m.key === at[i])) return group.name;
  return at.map((key, i) => channelInWords(key || keys[i])).join(" and ");
}

const loopedOutput = (index) => {
  const pair = channelGroups().byKey.get(`out/${index}`);
  return Number(ctlValue(`/output/${pair ? pair.members[0].index : index}/loopback`) ?? 0) > 0.5;
};
/* Channels that TotalMix hides keep their routing, and OSC does not show them. The
 * window asks for those once, when it opens: null until the answer is there. */
let hiddenRoutes = [], hiddenKnown = null, hiddenAsked = 0;
const panText = (pan) => ((pan || 0) + 0).toFixed(2).replace("-0.00", "0.00");
/* Everything sent to an output, as one text. "" for nothing. */
function mixesOfOutputs() {
  const mixes = new Map();
  const add = (to, what) => { if (!mixes.has(to)) mixes.set(to, []); mixes.get(to).push(what); };
  for (const s of state.sends || []) if (sendIsOpen(s)) add(s.destination, `${s.bus}${s.source}:${s.level.toFixed(1)}:${panText(s.pan)}${s.solo ? ":solo" : ""}`);
  for (const h of hiddenRoutes) add(h.destination, `${h.bus}${h.source}:${h.db.toFixed(1)}:${panText(h.pan)}`);
  return new Map([...mixes].map(([to, list]) => [to, list.sort().join()]));
}
/* The outputs with Loopback, and the inputs that the computer records. */
function loopbackPlaces(mixes) {
  // The server lists what the computer records, also while the inputs are switched off.
  const known = new Set(state.status?.audio?.sources), by = assignedLoopbacks(), places = [];
  for (const g of channelGroups().groups) {
    const first = g.members[0], looped = first.bus === "out" && loopedOutput(first.index);
    // An input that carries an output is listed as that output.
    if (!looped && (first.bus !== "in" || !known.has(first.key))) continue;
    if (g.members.some((m) => by[m.key])) continue;
    const keys = g.members.map((m) => m.key), quiet = looped && (first.level ?? 0) <= MIN_DB;
    places.push({ keys, looped, quiet, heard: keys.every((key) => known.has(key)), name: `${g.name}${looped ? "" : " (input)"}`, mix: looped ? mixes.get(first.index) || "" : "", index: first.index });
  }
  return places;
}
/* Every output with the channels that can stand in for it, a pair for a pair. One with
 * Loopback that the computer records is measured itself (`own`), and can be put elsewhere
 * too. With Loopback and no recording device (`unheard`) it needs a stand-in. */
function loopbackRows() {
  const mixes = mixesOfOutputs(), by = assignedLoopbacks(), places = loopbackPlaces(mixes), known = new Set(state.status?.audio?.sources);
  const outs = channelGroups().groups.filter((g) => g.members[0].bus === "out");
  return outs.map((g) => {
    const keys = g.members.map((m) => m.key), index = g.members[0].index, mix = mixes.get(index) || "";
    const of = keys.length === 2 ? places.filter((p) => p.keys.length === 2)
      : places.flatMap((p) => (p.keys.length === 1 ? [p] : p.keys.map((key, i) => ({ ...p, keys: [key], name: `${p.name} ${i ? "right" : "left"}`, mix: "" }))));
    const looped = loopedOutput(index), own = looped && keys.every((key) => known.has(key));
    // What others are measured on stays measured itself: no chains.
    const serves = outs.filter((o) => o.members.some((m) => keys.includes(by[m.key]))).map((o) => o.name);
    return { keys, index, own, serves, unheard: looped && !own, name: g.name, now: by[keys[0]] ? keys.map((key) => by[key]).join() : "",
      offers: of.filter((p) => !p.keys.some((key) => keys.includes(key))).map((p) => ({ ...p, same: Boolean(mix) && p.mix === mix && !p.quiet })) };
  }).sort((a, b) => a.index - b.index);
}
/* What to fill in, out of what the computer records: of several with the same mix, the one
 * from the block that serves the most outputs, so that a set of speakers is measured
 * on one line. */
function suggestedLoopbacks(rows) {
  const serves = new Map();
  const each = (row, fn) => row.offers.filter((p) => p.same && p.heard).forEach((p) => fn(p.index - row.index, p));
  for (const row of rows) each(row, (shift) => serves.set(shift, (serves.get(shift) || 0) + 1));
  const out = {};
  for (const row of rows) {
    if (row.own) continue;
    let best = null;
    each(row, (shift, p) => { if (!best || serves.get(shift) > best.n) best = { n: serves.get(shift), p }; });
    if (best) row.keys.forEach((key, i) => { out[key] = best.p.keys[i]; });
  }
  return out;
}

async function saveLoopbacks(next) {
  try {
    const saved = await request("/api/audio/loopbacks", { method: "PUT",
      body: JSON.stringify({ loopbacks: Object.entries(next).map(([output, source]) => ({ output, source })) }) });
    // The next status frame says the same.
    if (state.status?.audio) state.status.audio.assigned = Object.fromEntries(saved.loopbacks.map((l) => [l.output, l.source]));
  } catch (err) {
    notify(err.message, "error");
  }
  renderLoopbacks();
}
const notRecorded = (p) => (p.heard ? "" : ", not recorded by the computer");
/* What else tells two outputs apart: a mix is measured with the volume and the
 * processing of the output it is measured on. */
function outputsDiffer(a, b) {
  const volume = (n) => Number(ctlValue(`/output/${n}/volume`) ?? 0), gap = volume(b) - volume(a);
  const own = (n) => ["lowcut", "eq", "dynamics", "roomeq"].filter((block) => ctlOn(`/output/${n}/${block}/enable`)).join();
  // At the end of its fader a volume is off, and a distance in dB says nothing.
  if (volume(a) <= MIN_DB) return "this output's volume is off";
  return [Math.abs(gap) >= 0.1 && `${Math.abs(gap).toFixed(1)} dB ${gap > 0 ? "louder" : "quieter"}`, own(a) !== own(b) && "other EQ or dynamics"].filter(Boolean).join(", ");
}
/* What is known about a row, and how it reads: good, bad or neither. */
function loopbackRemark(row, use) {
  const same = row.offers.filter((p) => p.same), now = row.offers.find((p) => p.keys.join() === row.now);
  if (row.serves.length) return [`${row.own ? "Measured itself. " : ""}${row.serves.join(", ")} ${row.serves.length === 1 ? "is" : "are"} measured on it.`, row.own ? "good" : "bad"];
  if (row.own && !row.now) return [["Measured itself", same.length && `same mix as ${same.map((p) => p.name).join(", ")}`].filter(Boolean).join(" \u00b7 "), "good"];
  if (row.now && !now) return ["Its Loopback is off now, so nothing is measured.", "bad"];
  if (now) {
    if (!now.heard) return ["The computer has no recording device for it, so nothing is measured.", "bad"];
    if (now.same) return [[hiddenKnown === false ? "Same mix, as far as OSC shows" : "Same mix", outputsDiffer(row.index, now.index)].filter(Boolean).join(", "), "good"];
    return now.looped ? ["The mixes differ now", "bad"] : ["An input. Its mix is not known here.", ""];
  }
  const deaf = row.unheard ? "Its Loopback is on, but the computer has no recording device for it. " : "";
  if (!same.length) return [deaf, ""];
  const others = same.filter((p) => p !== use).map((p) => p.name + notRecorded(p)), apart = use && outputsDiffer(row.index, use.index);
  return [deaf + [apart, `${use ? "" : "Same mix: "}${use && others.length ? "or " : ""}${others.join("; ")}`].filter(Boolean).join("; "), ""];
}
function loopbackRowMarkup(row, best, locked) {
  const wait = locked || (hiddenKnown ? "" : " disabled");
  const option = (p) => `<option value="${p.keys.join()}"${p.keys.join() === row.now ? " selected" : ""}>${esc(p.name)}${notRecorded(p)}</option>`;
  const same = row.offers.filter((p) => p.same), others = row.offers.filter((p) => !p.same);
  const lost = row.now && !row.offers.some((p) => p.keys.join() === row.now);
  const use = row.now || row.own ? null : best, [says, tone] = loopbackRemark(row, use);
  return `<div class="patch-row"><span class="patch-label">${esc(row.name)}</span><select data-loop-for="${row.keys.join()}" aria-label="${esc(row.name)} is measured on"${row.serves.length ? " disabled" : locked}><option value="">${row.own ? "Itself" : "Not measured"}</option>`
    + (lost ? `<option value="${esc(row.now)}" selected>${esc(row.now.split(",").map(channelInWords).join(" and "))}</option>` : "")
    + (same.length ? `<optgroup label="${hiddenKnown === false ? "Same mix, as far as OSC shows" : "Carries the same mix now"}">${same.map(option).join("")}</optgroup>` : "")
    + (others.length ? `<optgroup label="Other channels">${others.map(option).join("")}</optgroup>` : "") + `</select>`
    + (use || says ? `<span class="patch-says" data-tone="${tone}">${use ? `<button type="button" class="chip" data-loop-use="${use.keys.join()}" data-loop-to="${row.keys.join()}"${wait}>Same mix: use ${esc(use.name)}</button>` : ""}${says ? `<span>${esc(says)}</span>` : ""}</span>` : "") + `</div>`;
}
function renderLoopbacks() {
  const rows = loopbackRows(), locked = state.canWrite ? "" : " disabled";
  const suggested = suggestedLoopbacks(rows), by = assignedLoopbacks(), audio = state.status?.audio;
  // Without the hidden routes two mixes only look the same, so none is offered.
  const bestFor = (row) => hiddenKnown !== false && row.offers.find((p) => p.keys.join() === row.keys.map((key) => suggested[key]).join());
  const matters = (row) => row.now || row.unheard || row.offers.some((p) => p.same);
  const markup = (list) => list.map((row) => loopbackRowMarkup(row, bestFor(row), locked)).join("");
  const own = rows.filter((row) => row.own), rest = rows.filter((row) => !row.own), others = rest.filter((row) => !matters(row));
  $("#loopback-rows").innerHTML = markup(rest.filter(matters));
  $("#loopback-others").innerHTML = markup(others);
  $("#loopback-looped").innerHTML = markup(own);
  setText($("#loopback-others-title"), `Outputs without a match (${others.length})`);
  setText($("#loopback-looped-title"), `Outputs measured themselves (${own.length})`);
  const more = rest.filter((row) => !row.now && bestFor(row)).length;
  $("#loopback-fill").disabled = !more || !state.canWrite || !hiddenKnown;
  setText($("#loopback-note"), !rows.some((row) => row.own || row.unheard) ? "No output has Loopback on in TotalMix."
    : audioTrouble() || (!audio.inputs && Object.keys(by).length ? "Nothing is measured yet: under Audio measurement, set Inputs, and outputs with Loopback on, to Yes and save."
      : hiddenKnown === null ? "Comparing the mixes\u2026"
        : [more && `${more} suggestion${more === 1 ? "" : "s"}`, !hiddenKnown && "Channels hidden in TotalMix could not be compared, so nothing is suggested. You can still choose."].filter(Boolean).join(". ")));
  $("#loopback-wdm").hidden = !rest.some((row) => row.unheard || row.offers.some((p) => p.same && !p.heard));
}
async function openLoopbacks() {
  const sheet = $("#loopback-sheet");
  const asked = ++hiddenAsked;
  hiddenRoutes = [];
  hiddenKnown = null;
  renderLoopbacks();
  if (!sheet.open) sheet.showModal();
  // Without Network Remote there is no such list, and OSC's routing has to do.
  const got = await request("/api/totalmix/hidden").catch(() => null);
  if (asked !== hiddenAsked) return;
  hiddenRoutes = got?.sends || [];
  hiddenKnown = Boolean(got);
  renderLoopbacks();
}
function wireLoopbacks() {
  const sheet = $("#loopback-sheet");
  $('[name="audio.asio"]').addEventListener("change", renderAudioWay);
  $("#loopbacks-open").addEventListener("click", guard("Loopbacks", openLoopbacks));
  sheet.addEventListener("change", (event) => {
    const select = event.target.closest("[data-loop-for]");
    if (!select) return;
    const next = { ...assignedLoopbacks() }, to = select.value ? select.value.split(",") : [];
    select.dataset.loopFor.split(",").forEach((key, i) => { if (to[i]) next[key] = to[i]; else delete next[key]; });
    saveLoopbacks(next);
  });
  sheet.addEventListener("click", (event) => {
    const use = event.target.closest("[data-loop-use]");
    if (!use) return;
    const next = { ...assignedLoopbacks() }, to = use.dataset.loopUse.split(",");
    use.dataset.loopTo.split(",").forEach((key, i) => { next[key] = to[i]; });
    saveLoopbacks(next);
  });
  $("#loopback-fill").addEventListener("click", () => saveLoopbacks({ ...suggestedLoopbacks(loopbackRows()), ...assignedLoopbacks() }));
}
