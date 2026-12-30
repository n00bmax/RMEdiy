/* Named backups of the ADI-2, kept by RMEdiy so every browser has them.
 * adi-backup.js makes, compares and restores them; this is the list. */
let adiLibrary = [];
function adiLibraryRow(b) {
  const when = new Date(b.saved).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  const other = b.device !== state.adiModel?.device ? ` · ${esc(b.device || "another model")}` : "";
  return `<li><span><b>${esc(b.name)}</b><small>${esc(when)}${other}</small></span>`
    + `<button type="button" class="chip" data-adi-open="${esc(b.id)}">Compare</button>`
    + `<button type="button" class="chip" data-adi-delete="${esc(b.id)}" aria-label="Delete ${esc(b.name)}">Delete</button></li>`;
}
async function loadADILibrary() {
  const host = $("#adi-library");
  try {
    adiLibrary = (await request("/api/adi/backups")).backups || [];
    host.innerHTML = adiLibrary.map(adiLibraryRow).join("") || `<li class="hint">No backups yet.</li>`;
  } catch (err) {
    host.innerHTML = `<li class="hint">The backups could not be read: ${esc(err.message)}</li>`;
  }
}
async function keepADIBackup() {
  const field = $("#adi-backup-name");
  const data = adiBackupData();
  if (!data.settings.length) { notify("The ADI-2 has not reported its settings yet", "error"); return; }
  const name = field.value.trim() || `Backup ${new Date().toLocaleDateString()}`;
  try {
    await request("/api/adi/backups", { method: "POST", body: JSON.stringify({ name, data }) });
    field.value = "";
    notify(`Kept ${data.settings.length} settings as ${name}`);
  } catch (err) { notify(`Not saved: ${err.message}`, "error"); }
  loadADILibrary();
}
async function onADILibrary(event) {
  const { adiOpen, adiDelete } = event.target.closest?.("button")?.dataset || {};
  const b = adiLibrary.find((x) => x.id === (adiOpen || adiDelete));
  if (!b) return;
  try {
    if (adiOpen) {
      const full = await request(`/api/adi/backups/${encodeURIComponent(b.id)}`);
      openADIBackup(JSON.stringify(full.data), b.name);
    } else if (await askYes(`Delete the backup "${b.name}"?`, "Delete", { danger: true })) {
      await request(`/api/adi/backups/${encodeURIComponent(b.id)}`, { method: "DELETE" });
      loadADILibrary();
    }
  } catch (err) { notify(err.message, "error"); }
}
function wireADILibrary() {
  $("#adi-library").addEventListener("click", onADILibrary);
  $("#adi-keep").addEventListener("click", keepADIBackup);
  $("#adi-backup-name").addEventListener("keydown", (event) => {
    // Enter would otherwise press the sheet's close button.
    if (event.key === "Enter") { event.preventDefault(); keepADIBackup(); }
  });
}
