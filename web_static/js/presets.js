/* Snapshots, layouts and presets that TotalMix keeps in numbered slots: their names,
 * and loading one. The names need Network Remote; without it there are the numbers.
 * TotalMix takes the command and says nothing back, so what it did is read again. */

const PRESETS = {
  eq: ["EQ", 16, "It replaces the EQ bands and the low cut."],
  dynamics: ["dynamics", 16, "It replaces the dynamics and the auto level."],
  roomeq: ["Room EQ", 16, "It replaces the Room EQ."],
  reverb: ["reverb", 16, "It replaces the reverb's settings."],
  echo: ["echo", 16, "It replaces the echo's settings."],
  layout: ["layout", 6, "A layout decides which channels TotalMix shows. One that it hides may leave this page too."],
};
/* What the user called a slot in TotalMix, or "" when it has no name of its own. */
const slotName = (kind, i) => tmStatus().slot_names?.[kind]?.[i - 1] || "";
/* The commands came with TotalMix FX 2.1, so it has to have answered a refresh. */
function presetButton(kind, address, cls = "ctl-toggle blk-sw") {
  if (!tmStatus().full_refresh) return "";
  const title = `Load a stored ${PRESETS[kind][0]}${kind === "layout" ? "" : " preset"} of TotalMix`;
  return `<button type="button" class="${cls}" data-preset="${kind}" data-at="${esc(address)}" title="${title}"`
    + `${state.canWrite ? "" : " disabled"}>${kind === "layout" ? "Layouts" : "Presets"}</button>`;
}
async function choosePreset(kind, address) {
  const [word, count, note] = PRESETS[kind];
  const names = Array.from({ length: count }, (_, i) => `${i + 1}${slotName(kind, i + 1) && ` \u00b7 ${slotName(kind, i + 1)}`}`);
  const [, bus, n] = address.split("/");
  const into = n && kind !== "layout" ? ` into ${allChannels().find((ch) => ch.type === bus && ch.index === Number(n))?.name || `${bus} ${Number(n) + 1}`}` : "";
  const title = `Load ${kind === "layout" ? "a TotalMix layout" : `a TotalMix ${word} preset${into}`}`;
  const picked = await askOne(title, names, "Load", false, `${note} Undo in RMEdiy does not cover it.`);
  const slot = names.indexOf(picked) + 1;
  if (!slot) return;
  const write = kind === "layout" ? { address: `/layout/load/${slot}`, value: 1 } : { address, value: slot };
  post("/api/totalmix/control", write, "Preset").catch(() => {});
}
