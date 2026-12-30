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
/* Everything sent to an output, as one text. "" for nothing. */
function mixesOfOutputs() {
  const mixes = new Map();
  for (const s of state.sends || []) {
    if (!sendIsOpen(s)) continue;
    if (!mixes.has(s.destination)) mixes.set(s.destination, []);
    mixes.get(s.destination).push(`${s.bus}${s.source}:${s.level.toFixed(1)}:${(s.pan || 0).toFixed(2)}`);
  }
  return new Map([...mixes].map(([to, list]) => [to, list.sort().join()]));
}
/* An output, and the channels that can stand in for it: a pair for a pair. */
function loopbackRows() {
  // The server lists what Windows records, also while the inputs are switched off.
  const mixes = mixesOfOutputs(), known = new Set(state.status?.audio?.sources), by = assignedLoopbacks();
  const { groups } = channelGroups();
  const places = [];
  for (const g of groups) {
    const first = g.members[0], looped = first.bus === "out" && loopedOutput(first.index);
    // An input that carries an output is listed as that output.
    if (!looped && (first.bus !== "in" || !known.has(first.key))) continue;
    if (g.members.some((m) => by[m.key])) continue;
    const quiet = looped && (first.level ?? 0) <= MIN_DB;
    const keys = g.members.map((m) => m.key);
    places.push({ keys, heard: keys.every((key) => known.has(key)), name: `${g.name}${looped ? "" : " (input)"}`, mix: looped && !quiet ? mixes.get(first.index) : "", index: first.index });
  }
  const rows = groups.filter((g) => g.members[0].bus === "out" && !loopedOutput(g.members[0].index)).map((g) => {
    const keys = g.members.map((m) => m.key), index = g.members[0].index, mix = mixes.get(index);
    const of = keys.length === 2 ? places.filter((p) => p.keys.length === 2)
      : places.flatMap((p) => (p.keys.length === 1 ? [p] : p.keys.map((key, i) => ({ ...p, keys: [key], name: `${p.name} ${i ? "right" : "left"}`, mix: "" }))));
    const offers = of.map((p) => ({ ...p, same: Boolean(mix) && p.mix === mix }));
    return { keys, index, name: g.name, now: by[keys[0]] ? keys.map((key) => by[key]).join() : "", offers };
  });
  return rows.sort((a, b) => rowUse(b) - rowUse(a) || a.index - b.index);
}
const rowUse = (row) => (row.now || row.offers.some((p) => p.same) ? 1 : 0);
/* What to fill in, out of what Windows records: of several with the same mix, the one
 * from the block that serves the most outputs, so that a set of speakers is measured
 * on one line. */
function suggestedLoopbacks(rows) {
  const serves = new Map();
  const each = (row, fn) => row.offers.filter((p) => p.same && p.heard).forEach((p) => fn(p.index - row.index, p));
  for (const row of rows) each(row, (shift) => serves.set(shift, (serves.get(shift) || 0) + 1));
  const out = {};
  for (const row of rows) {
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
function renderLoopbacks() {
  const rows = loopbackRows(), locked = state.canWrite ? "" : " disabled";
  $("#loopback-rows").innerHTML = rows.map((row) => {
    const option = (p) => `<option value="${p.keys.join()}"${p.keys.join() === row.now ? " selected" : ""}>${esc(p.name)}${p.heard ? "" : ", not recorded by Windows"}</option>`;
    const same = row.offers.filter((p) => p.same), others = row.offers.filter((p) => !p.same);
    const lost = row.now && !row.offers.some((p) => p.keys.join() === row.now);
    return `<label class="patch-row"><span class="patch-label">${esc(row.name)}</span><select data-loop-for="${row.keys.join()}"${locked}><option value="">Not measured</option>`
      + (lost ? `<option value="${esc(row.now)}" selected>${esc(row.now.split(",").map(channelInWords).join(" and "))}, Loopback is off</option>` : "")
      + (same.length ? `<optgroup label="Carries the same mix now">${same.map(option).join("")}</optgroup>` : "")
      + (others.length ? `<optgroup label="Other channels">${others.map(option).join("")}</optgroup>` : "") + `</select></label>`;
  }).join("");
  const suggested = suggestedLoopbacks(rows), by = assignedLoopbacks(), audio = state.status?.audio;
  const more = Object.keys(suggested).filter((key) => !by[key]);
  const fill = $("#loopback-fill");
  fill.disabled = !more.length || !state.canWrite;
  setText($("#loopback-note"), !rows.some((r) => r.offers.length) ? "No output has Loopback on in TotalMix, so there is nothing to assign."
    : audioTrouble() || (!audio.inputs && Object.keys(by).length ? "Nothing is measured yet: under Audio measurement, set Inputs, and outputs with Loopback on, to Yes and save."
      : more.length ? `${more.length} output${more.length === 1 ? " has" : "s have"} the same mix as one with Loopback.`
        : rows.some((r) => r.offers.some((p) => p.same && !p.heard)) ? "Channels that Windows does not record have no recording device. RME's driver settings can add them, under WDM Devices." : ""));
}
function wireLoopbacks() {
  const sheet = $("#loopback-sheet");
  $("#loopbacks-open").addEventListener("click", guard("Loopbacks", () => { renderLoopbacks(); if (!sheet.open) sheet.showModal(); }));
  sheet.addEventListener("change", (event) => {
    const select = event.target.closest("[data-loop-for]");
    if (!select) return;
    const next = { ...assignedLoopbacks() }, to = select.value ? select.value.split(",") : [];
    select.dataset.loopFor.split(",").forEach((key, i) => { if (to[i]) next[key] = to[i]; else delete next[key]; });
    saveLoopbacks(next);
  });
  $("#loopback-fill").addEventListener("click", () => saveLoopbacks({ ...suggestedLoopbacks(loopbackRows()), ...assignedLoopbacks() }));
}
