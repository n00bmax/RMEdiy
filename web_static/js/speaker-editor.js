/* The window where speaker sets are made. Which output drives which speaker is
 * wiring that nothing reports, so it is asked here. Saving changes no output. */
const SPEAKER_LAYOUTS = [["", "List of outputs"], ["stereo", "Stereo"], ["quad", "Quad"], ["5.1", "5.1"], ["7.1", "7.1"]];
let speakerDraft = null;   // { sets, match, dim_db, at }

/* The outputs there are, for the lists. A stereo pair is one entry. */
function speakerChoices() {
  const outputs = stripLeaders((state.channels || []).filter((c) => c.type === "output"));
  const adi = (state.adiModel?.sections || []).filter((s) => [3, 6, 9].includes(s.address));
  return [
    ["TotalMix", outputs.map((c) => [`ch:${c.key}`, stripKeys(c).length > 1 ? `${c.name} (stereo)` : c.name])],
    ["ADI-2", state.status?.adi?.name ? adi.map((s) => [`adi:${s.address}`, `ADI-2 ${s.name}`]) : []],
  ].filter(([, list]) => list.length);
}
function speakerTargetSelect(i, target, choices) {
  const known = choices.some(([, list]) => list.some(([id]) => id === target));
  return `<select data-spk-target="${i}" aria-label="Output"><option value="">Choose an output</option>`
    + (target && !known ? `<option value="${esc(target)}" selected>Not connected</option>` : "")
    + choices.map(([name, list]) => `<optgroup label="${name}">${list.map(([id, label]) =>
      `<option value="${esc(id)}"${id === target ? " selected" : ""}>${esc(label)}</option>`).join("")}</optgroup>`).join("") + "</select>";
}
/* A stereo output drives a left and a right speaker at once. The row of the other one
 * then says so, or it would look as if something were still to be chosen. */
const speakerPartner = (role) => (/L$/.test(role) ? role.replace(/L$/, "R") : /R$/.test(role) ? role.replace(/R$/, "L") : "");
function speakerTargetIsPair(target) {
  if (target.startsWith("adi:")) return true;
  const ch = state.channelsByKey.get(target.slice(3));
  return Boolean(ch) && stripKeys(ch).length > 1;
}
/* The speaker whose stereo output also drives this one, or null. */
function speakerCoveredBy(set, sp) {
  if (!set.layout || sp.target) return null;
  const other = set.speakers.find((o) => o.target && o.role === speakerPartner(sp.role));
  return other && speakerTargetIsPair(other.target) ? other : null;
}
/* Which side of its stereo output a speaker is on. Swapped is for boxes that are wired
 * the other way round: it changes what is shown and metered, not the sound. */
const speakerIsRight = (sp) => /R$/.test(sp.role) !== Boolean(sp.swap);
/* The channel each speaker of a set is on, for the Surround page. */
function speakerPatch(set) {
  const patch = {};
  for (const sp of set.speakers) {
    const ch = sp.target.startsWith("ch:") && state.channelsByKey.get(sp.target.slice(3));
    if (!ch) continue;
    const keys = stripKeys(ch), partner = speakerPartner(sp.role), right = speakerIsRight(sp);
    patch[sp.role] = keys.length > 1 && partner ? keys[right ? 1 : 0] : keys[0];
    if (keys.length > 1 && partner) patch[partner] = keys[right ? 0 : 1];
  }
  return patch;
}
function chooseSpeakerTarget(set, i, target) {
  const sp = set.speakers[i];
  sp.target = target;
  const other = set.layout && target && speakerTargetIsPair(target) && set.speakers.find((o) => o.role === speakerPartner(sp.role));
  if (other) other.target = "";
}
/* One row per speaker of the layout. What was chosen for a speaker stays; the
 * rest starts with what the Surround page uses for the same layout. */
function speakersForLayout(set, layout) {
  if (!layout) return set.speakers.filter((sp) => sp.target).map((sp) => ({ ...sp, role: speakerIsSub(sp) ? "LFE" : "" }));
  const used = new Set();
  const free = set.speakers.filter((sp) => !sp.role && sp.target);
  const patched = meterOpts.surroundPatch?.[layout] || surroundState.layout === layout;
  return SURROUND_LAYOUTS[layout].map((sp, i) => {
    const had = set.speakers.find((o) => o.role === sp.id) || (sp.lfe ? null : free.shift());
    let target = had?.target || "";
    const key = !target && patched ? surroundKeyFor(sp, i, { layout }) : "";
    if (key.startsWith("out/") && speakerChoices().some(([, list]) => list.some(([id]) => id === `ch:${key}`))) target = `ch:${key}`;
    if (used.has(target)) target = "";
    if (target) used.add(target);
    return { role: sp.id, target, trim: had?.trim || 0, swap: had?.swap };
  });
}
function speakerEditorMarkup(draft) {
  const set = draft.sets[draft.at];
  const tabs = draft.sets.map((s, i) => `<button type="button" class="chip" data-spk-tab="${i}" aria-pressed="${i === draft.at}">${esc(s.name || "New set")}</button>`).join("")
    + (draft.sets.length < 8 ? '<button type="button" class="chip" data-spk-do="add">Add a set</button>' : "");
  if (!set) return `<div class="spk-tabs">${tabs}</div><p class="hint">A set is the outputs that play together, such as your main speakers or a surround system. Choosing one mutes the outputs of the others.</p>`;
  const choices = speakerChoices();
  const label = (target) => choices.flatMap(([, list]) => list).find(([id]) => id === target)?.[1].replace(/ \(stereo\)$/, "") || "that output";
  const covered = (sp, by) => `<tr class="spk-covered"><th>${esc(sp.role)}</th><td>${esc(label(by.target))}, ${speakerIsRight(by) ? "left" : "right"} side</td>`
    + `<td><button type="button" class="chip" data-spk-swap="${set.speakers.indexOf(by)}" aria-pressed="${Boolean(by.swap)}" title="For speakers wired the other way round. It changes what is shown, not the sound.">Swap L/R</button></td></tr>`;
  const rows = set.speakers.map((sp, i) => (speakerCoveredBy(set, sp) ? covered(sp, speakerCoveredBy(set, sp)) : `<tr><th>${set.layout ? esc(sp.role) : i + 1}</th><td>${speakerTargetSelect(i, sp.target, choices)}</td>`
    + `<td><input type="number" data-spk-trim="${i}" min="-40" max="12" step="0.1" value="${sp.trim}" aria-label="Trim in dB"></td>`
    + (set.layout ? "" : `<td><label class="spk-lfe"><input type="checkbox" data-spk-lfe="${i}"${speakerIsSub(sp) ? " checked" : ""}> Subwoofer</label></td>`
      + `<td><button type="button" class="chip" data-spk-drop="${i}" aria-label="Remove this output">×</button></td>`) + "</tr>")).join("");
  return `<div class="spk-tabs">${tabs}</div>
    <div class="spk-form">
      <label class="field"><span>Name</span><input type="text" data-spk-name maxlength="40" value="${esc(set.name)}" placeholder="Such as Studio"></label>
      <label class="field"><span>Speakers</span><select data-spk-layout>${SPEAKER_LAYOUTS.map(([id, name]) => `<option value="${id}"${id === (set.layout || "") ? " selected" : ""}>${name}</option>`).join("")}</select></label>
      <label class="field"><span>Reference level, dB</span><input type="number" data-spk-ref min="-65" max="6" step="0.5" value="${set.ref ?? ""}" placeholder="None"></label>
    </div>
    <table class="spk-rows"><thead><tr><th></th><th>Output</th><th>Trim, dB</th>${set.layout ? "" : "<th></th><th></th>"}</tr></thead><tbody>${rows}</tbody></table>
    <div class="spk-acts">${set.layout ? "" : '<button type="button" class="chip" data-spk-do="row">Add an output</button>'}
      ${set.layout ? '<button type="button" class="chip" data-spk-do="surround" title="The Surround page then meters each speaker on the output chosen here">Use on the Surround page</button>' : ""}
      <button type="button" class="chip" data-spk-do="delete">Delete this set</button></div>
    <p class="hint">A trim evens out how loud the outputs are. Play the same sound on each and adjust until they match.${
  set.layout ? " A stereo output drives the left and the right speaker together, so it is chosen once." : ""}</p>`;
}
function drawSpeakerEditor() {
  $("#speaker-edit").innerHTML = speakerEditorMarkup(speakerDraft);
  $("#speaker-match").checked = speakerDraft.match;
  $("#speaker-dim").value = speakerDraft.dim_db;
}
function openSpeakerEditor() {
  const { sets, match, dim_db } = speakerView;
  speakerDraft = { sets: structuredClone(sets), match, dim_db, at: Math.max(0, sets.findIndex((s) => s.id === speakerView.selected)) };
  if (!sets.length) addSpeakerSet();
  // A layout shows all its speakers again, also those without an output.
  for (const set of speakerDraft.sets) if (SURROUND_LAYOUTS[set.layout]) set.speakers = keptRows(set);
  drawSpeakerEditor();
  $("#speaker-save").disabled = !state.canWrite;
  $("#speaker-sheet").showModal();
}
const keptRows = (set) => SURROUND_LAYOUTS[set.layout].map((sp) =>
  set.speakers.find((o) => o.role === sp.id) || { role: sp.id, target: "", trim: 0 });
function addSpeakerSet() {
  speakerDraft.sets.push({ id: "", name: "", layout: "", speakers: [{ target: "", role: "", trim: 0 }] });
  speakerDraft.at = speakerDraft.sets.length - 1;
}
/* What is saved: only the rows that have an output. Throws what is missing. */
function speakerDraftResult(draft) {
  const sets = draft.sets.map((set) => {
    const speakers = set.speakers.filter((sp) => sp.target).map(({ target, role, trim, swap }) => ({ target, role, trim, ...(swap && { swap }) }));
    const name = set.name.trim();
    if (!name) throw new Error("Every set needs a name");
    if (!speakers.length) throw new Error(`${name} has no output yet`);
    if (new Set(speakers.map((sp) => sp.target)).size < speakers.length) throw new Error(`${name} has the same output twice`);
    return { ...set, name, speakers };
  });
  return { sets, match: draft.match, dim_db: draft.dim_db };
}
async function saveSpeakerSets() {
  try {
    const body = JSON.stringify(speakerDraftResult(speakerDraft));
    setSpeakers(await request("/api/speakers", { method: "PUT", body }));
    $("#speaker-sheet").close();
  } catch (err) { notify(`Not saved: ${err.message}`, "error"); }
}
function wireSpeakerEditor() {
  const host = $("#speaker-edit");
  const set = () => speakerDraft.sets[speakerDraft.at];
  const numberOf = (el, or) => (el.value.trim() === "" || !Number.isFinite(Number(el.value)) ? or : clamp(Number(el.value), Number(el.min), Number(el.max)));
  host.addEventListener("input", (event) => {
    const { spkName, spkTrim, spkRef } = event.target.dataset;
    if (spkName !== undefined) {
      set().name = event.target.value;
      setText($(`[data-spk-tab="${speakerDraft.at}"]`, host), event.target.value || "New set");
    } else if (spkTrim !== undefined) set().speakers[spkTrim].trim = numberOf(event.target, 0);
    else if (spkRef !== undefined) set().ref = numberOf(event.target, undefined);
  });
  host.addEventListener("change", (event) => {
    const { spkTarget, spkLayout, spkLfe } = event.target.dataset;
    if (spkTarget !== undefined) {
      chooseSpeakerTarget(set(), Number(spkTarget), event.target.value);
      drawSpeakerEditor();
      $(`[data-spk-target="${spkTarget}"]`, host)?.focus();
    }
    else if (spkLfe !== undefined) set().speakers[spkLfe].role = event.target.checked ? "LFE" : "";
    else if (spkLayout !== undefined) {
      set().speakers = speakersForLayout(set(), event.target.value);
      if (!set().speakers.length) set().speakers.push({ target: "", role: "", trim: 0 });
      set().layout = event.target.value;
      drawSpeakerEditor();
    }
  });
  host.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { spkTab, spkDrop, spkDo, spkSwap } = button.dataset;
    if (spkTab !== undefined) speakerDraft.at = Number(spkTab);
    else if (spkDrop !== undefined) set().speakers.splice(Number(spkDrop), 1);
    else if (spkSwap !== undefined) set().speakers[spkSwap].swap = !set().speakers[spkSwap].swap;
    else if (spkDo === "surround") {
      useSurroundPatch(set().layout, speakerPatch(set()));
      notify(`The Surround page now uses these outputs for ${set().layout}.`);
    }
    else if (spkDo === "add") addSpeakerSet();
    else if (spkDo === "row") set().speakers.push({ target: "", role: "", trim: 0 });
    else if (spkDo === "delete") {
      speakerDraft.sets.splice(speakerDraft.at, 1);
      speakerDraft.at = Math.max(0, speakerDraft.at - 1);
    }
    drawSpeakerEditor();
    if (spkSwap !== undefined) $(`[data-spk-swap="${spkSwap}"]`, host)?.focus();
    if (spkDo === "add") $("[data-spk-name]", host)?.focus();
  });
  $("#speaker-match").addEventListener("change", (event) => { speakerDraft.match = event.target.checked; });
  $("#speaker-dim").addEventListener("input", (event) => { speakerDraft.dim_db = numberOf(event.target, 20); });
  $("#speaker-save").addEventListener("click", saveSpeakerSets);
}
