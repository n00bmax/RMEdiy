/* ---- ADI-2 backup and restore -------------------------------------------
 *
 * The unit keeps its settings in itself and offers no way to get them out.
 * A backup is every parameter it reports, in display units, with names so
 * the file can be read. Restoring writes only what differs. */
const ADI_BACKUP_FORMAT = "rmediy-adi2-settings";
const ADI_LEVEL_NAMES = ["Volume", "Mute", "Dim"];
function adiParams() {
  return Object.values(state.adiModel?.params || {}).flat();
}
function adiSectionName(address) {
  return state.adiModel?.sections.find((s) => s.address === address)?.name || `Address ${address}`;
}
function adiValueText(meta, value) {
  if (value === undefined) return "not reported";
  if (meta.options?.length) return meta.options[value] ?? String(value);
  if (meta.kind === "toggle") return value ? "on" : "off";
  return `${+Number(value).toFixed(2)}${meta.unit ? ` ${meta.unit}` : ""}`;
}
function adiBackupData() {
  const settings = [];
  for (const meta of adiParams()) {
    const value = displayValue(meta);
    if (value === undefined) continue;
    settings.push({
      section: adiSectionName(meta.address), name: meta.name, value, reads: adiValueText(meta, value),
      address: meta.address, index: meta.index,
    });
  }
  return { format: ADI_BACKUP_FORMAT, version: 1, device: state.adiModel?.device, saved: new Date().toISOString(), settings };
}
/* What restoring would change. Throws, in words for the user, on a file that
 * cannot be used: the lists behind the numbers differ between models, so a
 * backup only goes back to the model it came from. */
function adiRestorePlan(text, withLevels) {
  let file;
  try { file = JSON.parse(text); } catch { throw new Error("This is not a backup file."); }
  if (file?.format !== ADI_BACKUP_FORMAT || !Array.isArray(file.settings)) throw new Error("This is not an ADI-2 backup.");
  if (file.version !== 1) throw new Error("This backup was made by a newer RMEdiy.");
  if (file.device !== state.adiModel?.device) {
    throw new Error(`This backup is from ${file.device || "another model"}, and ${state.adiModel?.device || "no ADI-2"} is connected.`);
  }
  const known = new Map(adiParams().map((m) => [`${m.address}.${m.index}`, m]));
  const changes = [];
  const skipped = [];
  for (const s of file.settings) {
    const meta = known.get(`${s.address}.${s.index}`);
    const value = Number(s.value);
    const now = meta && displayValue(meta);
    if (!meta || typeof s.value !== "number" || !(value >= meta.min && value <= meta.max)) {
      skipped.push(`${s.section} ${s.name}: not a setting this unit accepts`);
      continue;
    }
    // The bands are restored one by one. Selecting a preset would load it
    // over them.
    if (meta.name === "EQ Preset Select") continue;
    if (now === undefined) { skipped.push(`${s.section} ${s.name}: not reported by the unit now`); continue; }
    if (Math.abs(now - value) < 1e-6) continue;
    if (!withLevels && ADI_LEVEL_NAMES.includes(meta.name)) {
      skipped.push(`${s.section} ${s.name}: left at ${adiValueText(meta, now)}`);
      continue;
    }
    changes.push({ meta, from: now, value });
  }
  // The device's own settings first: Basic Mode decides what the rest mean.
  // Volume last, so it lands after the reference level it is relative to.
  const rank = ({ meta }) => (meta.address === 12 ? 0 : ADI_LEVEL_NAMES.includes(meta.name) ? 2 : 1);
  changes.sort((a, b) => rank(a) - rank(b));
  return { changes, skipped, saved: file.saved };
}
async function writeADISettings(changes) {
  for (const { meta, value } of changes) {
    await request("/api/adi/value", {
      method: "POST", body: JSON.stringify({ address: meta.address, index: meta.index, value }),
    });
  }
}
let adiRestore = { text: null, plan: null, undo: null };
function previewADIRestore() {
  const out = $("#adi-restore-preview");
  const apply = $("#adi-restore-apply");
  adiRestore.plan = null;
  apply.disabled = true;
  if (adiRestore.text === null) {
    out.innerHTML = `<p class="hint">Compare a backup to see what it would change. Nothing is written until you press Restore.</p>`;
    return;
  }
  let plan;
  try { plan = adiRestorePlan(adiRestore.text, $("#adi-restore-levels").checked); } catch (err) {
    out.innerHTML = `<p class="hint">${esc(err.message)}</p>`;
    return;
  }
  adiRestore.plan = plan;
  apply.disabled = !plan.changes.length || !state.canWrite;
  const rows = plan.changes.map(({ meta, from, value }) => `<tr><td>${esc(adiSectionName(meta.address))}</td>`
    + `<td>${esc(meta.name)}</td><td>${esc(adiValueText(meta, from))}</td><td>${esc(adiValueText(meta, value))}</td></tr>`).join("");
  out.innerHTML = (rows ? `<table><tr><th>Section</th><th>Setting</th><th>Now</th><th>Backup</th></tr>${rows}</table>`
    : `<p class="hint">The ADI-2 already matches this backup.</p>`)
    + (plan.skipped.length ? `<ul>${plan.skipped.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "");
}
async function runADIRestore(changes, done) {
  const apply = $("#adi-restore-apply");
  apply.disabled = true;
  try {
    await writeADISettings(changes);
    notify(done);
    /* The unit does not confirm a write, and the server shows a written value
     * until the next poll. So read it all back after one and compare. */
    setTimeout(() => {
      const missed = changes.filter(({ meta, value }) => Math.abs((displayValue(meta) ?? NaN) - value) > 1e-6);
      if (missed.length) {
        notify(`The ADI-2 did not take ${missed.length}: ${missed.slice(0, 3).map((c) => c.meta.name).join(", ")}`, "error");
      }
      if ($("#adi-restore-sheet").open) previewADIRestore();
    }, 12000);
    return true;
  } catch (err) {
    notify(`Restore stopped: ${err.message}`, "error");
    return false;
  }
}
/* A backup from the list or a file, compared with the unit. */
function openADIBackup(text, name) {
  adiRestore.text = text;
  setText($("#adi-restore-name"), name);
  previewADIRestore();
}
function wireADIBackup() {
  $("#adi-backup")?.addEventListener("click", () => {
    const data = adiBackupData();
    if (!data.settings.length) { notify("The ADI-2 has not reported its settings yet", "error"); return; }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    link.download = `adi-2-${data.saved.slice(0, 16).replace(/[T:]/g, "-")}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    notify(`Saved ${data.settings.length} settings`);
  });
  $("#adi-restore")?.addEventListener("click", () => {
    adiRestore = { text: null, plan: null, undo: null };
    $("#adi-restore-file").value = "";
    $("#adi-restore-undo").hidden = true;
    setText($("#adi-restore-name"), "");
    previewADIRestore();
    loadADILibrary();
    const sheet = $("#adi-restore-sheet");
    if (sheet.open) sheet.close();
    sheet.showModal();
  });
  $("#adi-restore-file")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    openADIBackup(await file.text(), file.name);
  });
  $("#adi-restore-levels")?.addEventListener("change", previewADIRestore);
  $("#adi-restore-apply")?.addEventListener("click", () => {
    const { plan } = adiRestore;
    if (!plan?.changes.length) return;
    adiRestore.undo = plan.changes.map(({ meta, from, value }) => ({ meta, from: value, value: from }));
    $("#adi-restore-undo").hidden = false;
    runADIRestore(plan.changes, `Wrote ${plan.changes.length} settings`);
  });
  $("#adi-restore-undo")?.addEventListener("click", async () => {
    if (adiRestore.undo && await runADIRestore(adiRestore.undo, "Put the previous settings back")) {
      adiRestore.undo = null;
      $("#adi-restore-undo").hidden = true;
    }
  });
}
