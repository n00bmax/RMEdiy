/* Undo and redo for what was changed in this browser.
 *
 * The server keeps the steps, so they survive a reload. A write says which page
 * it came from, and, when several belong together, which step they are. Writes
 * without a step are told apart by the server: a drag is one, two presses of a
 * switch are two. Changes made in TotalMix, on a unit or by another client are
 * not in the list. */
const UNDO_PAGE_KEY = "rmediy.undoPage";
const UNDO_PATHS = /^\/api\/(undo$|adi\/value$|scenes\/[^/]+\/recall$|groups\/[^/]+\/act$|speakers\/act$|totalmix\/(mute-all|trim|control|controls|channel|hardware|master|mix)\b)/;
const undoSteps = { undo: [], redo: [] };   // the next one first
const undoHere = new Map();                 // a button beside a control -> the step it takes back
let undoPageId = null, undoChain = Promise.resolve(), undoTimer = 0;

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
function undoPage() {
  if (undoPageId) return undoPageId;
  try { undoPageId = localStorage.getItem(UNDO_PAGE_KEY); } catch { /* private mode */ }
  if (!undoPageId) {
    undoPageId = randomId();
    try { localStorage.setItem(UNDO_PAGE_KEY, undoPageId); } catch { /* lasts until a reload */ }
  }
  return undoPageId;
}
/* Several writes that are taken back together, under one name. */
const newStep = (label = "") => ({ id: randomId(), label });

function undoHeaders(path, step) {
  if (!UNDO_PATHS.test(path.split("?")[0])) return {};
  return { "X-RMEdiy-Page": undoPage(),
    ...(step ? { "X-RMEdiy-Step": step.id, "X-RMEdiy-Label": encodeURIComponent(step.label) } : {}) };
}
/* A request that may have added a step. */
function undoMayHaveChanged(path) {
  if (!UNDO_PATHS.test(path.split("?")[0]) || path === "/api/undo") return;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => refreshUndo().catch(() => {}), 250);
}
async function refreshUndo() {
  const got = await request("/api/undo");
  undoSteps.undo = Array.isArray(got?.undo) ? got.undo : [];
  undoSteps.redo = Array.isArray(got?.redo) ? got.redo : [];
  paintUndo();
}

const adiUndoMeta = (address) => {
  const [a, i] = address.split(".").map(Number);
  return state.adiModel?.params[String(a)]?.find((m) => m.index === i);
};
/* One setting and its value, in words. An ADI-2 one has no device. */
function undoSetting(c, value) {
  if (c.device) {
    const s = settingName(c.address);
    return { name: `${s.channel} ${s.setting}`.trim(), value: settingValue(c.address, value) };
  }
  const meta = adiUndoMeta(c.address);
  return meta ? { name: `${adiSectionName(meta.address)} ${meta.name}`, value: adiValueText(meta, value) }
    : { name: `ADI-2 setting ${c.address}`, value: String(value) };
}
function undoText(step, redo) {
  const [first] = step.changes;
  const s = undoSetting(first, redo ? first.to : first.from);
  if (step.count === 1) return `${s.name} ${redo ? "to" : "back to"} ${s.value}`;
  return `${step.label || s.name}, ${step.count} settings`;
}
function paintUndo() {
  for (const [id, list, redo] of [["#undo", undoSteps.undo, false], ["#redo", undoSteps.redo, true]]) {
    const button = $(id), word = redo ? "Redo" : "Undo";
    if (!button) continue;
    button.disabled = !list.length || !state.canWrite;
    button.title = list.length ? `${word}: ${undoText(list[0], redo)} (Ctrl+${redo ? "Shift+" : ""}Z)`
      : `Nothing to ${word.toLowerCase()}. Covers what is changed in this browser`;
    button.setAttribute("aria-label", list.length ? `${word}: ${undoText(list[0], redo)}` : word);
  }
  $("#undo-more").disabled = !undoSteps.undo.length && !undoSteps.redo.length;
  for (const [button, step] of undoHere) button.hidden = !state.canWrite || undoSteps.undo[0]?.id !== step.id;
}
/* A button beside a control that takes back this step, while it is the last. */
function offerUndo(selector, step) {
  const button = $(selector);
  if (!button) return;
  undoHere.set(button, step);
  paintUndo();
}

const UNDO_WHY = {
  changed: (c) => `${undoSetting(c, c.from).name} has changed since. It is ${undoSetting(c, c.from).value} now and would go to ${undoSetting(c, c.to).value}.`,
  phantom: (c) => `This turns 48 V on: ${undoSetting(c, c.to).name}.`,
  rise: (c) => `${undoSetting(c, c.to).name} goes up from ${undoSetting(c, c.from).value} to ${undoSetting(c, c.to).value}.`,
  snapshot: () => "A TotalMix snapshot was loaded, so RMEdiy cannot tell what the settings are now.",
};
function undoConfirmed(step, reply, word) {
  const [first] = reply.confirm;
  if (reply.count === 1 && first.why === "rise") {
    return riseAllowed(`${word}:${step.id}`, first.from, first.to, first.device ? MIN_DB : adiUndoMeta(first.address)?.min);
  }
  const more = reply.count - reply.confirm.length;
  return askYes(`${word} anyway?`, word, {
    note: `${reply.confirm.map((c) => UNDO_WHY[c.why](c)).join("\n")}${more > 0 ? `\nAnd ${more} more.` : ""}`,
  });
}
async function undoOnce(redo) {
  const word = redo ? "Redo" : "Undo";
  try {
    // A write still on its way belongs to the step to take back.
    await Promise.all([...writeQueue.values()].map((w) => w.done));
    await refreshUndo();
    const [step] = redo ? undoSteps.redo : undoSteps.undo;
    if (!step) { notify(`Nothing to ${word.toLowerCase()}`); return; }
    const send = (confirmed) => request("/api/undo", {
      method: "POST", body: JSON.stringify({ step: step.id, redo, confirm: confirmed }),
    });
    let reply = await send(false);
    if (reply.confirm) {
      if (!await undoConfirmed(step, reply, word)) return;
      reply = await send(true);
    }
    notify(`${word}: ${undoText(step, redo)}`);
    checkADIUndo(step, redo);
  } catch (err) {
    notify(`${word}: ${err.message}`, "error");
  }
  await refreshUndo().catch(() => {});
}
/* The ADI-2 does not confirm a write and the server shows the written value
 * until the next poll, so it is read back after one. */
function checkADIUndo(step, redo) {
  const written = step.changes.filter((c) => !c.device).map((c) => ({ meta: adiUndoMeta(c.address), value: redo ? c.to : c.from }));
  if (!written.length) return;
  setTimeout(() => {
    // A newer step means the settings may have been changed again on purpose.
    if ((redo ? undoSteps.undo : undoSteps.redo)[0]?.id !== step.id) return;
    const missed = written.filter(({ meta, value }) => meta && Math.abs((displayValue(meta) ?? NaN) - value) > 1e-6);
    if (missed.length) notify(`The ADI-2 did not take ${missed.map((m) => m.meta.name).join(", ")}`, "error");
  }, 12000);
}
/* Presses follow each other, so three quick ones take back three steps. */
function runUndo(redo = false) {
  if (!state.canWrite) return undoChain;
  undoChain = undoChain.then(() => undoOnce(redo));
  return undoChain;
}
function undoListMarkup() {
  const rows = (list, redo) => list.slice(0, 12).map((s) => `<li><time>${esc(new Date(s.at).toLocaleTimeString())}</time>${esc(undoText(s, redo))}</li>`).join("");
  return (undoSteps.undo.length ? `<h3>Undo, next first</h3><ol>${rows(undoSteps.undo, false)}</ol>` : "")
    + (undoSteps.redo.length ? `<h3>Redo, next first</h3><ol>${rows(undoSteps.redo, true)}</ol>` : "")
    + `<p class="hint">What was changed in this browser. TotalMix snapshots and changes made elsewhere are not in it.</p>`;
}
/* Ctrl+Z, and Ctrl+Shift+Z or Ctrl+Y. A field that takes text keeps its own. */
function undoKey(event) {
  if (event.defaultPrevented || event.repeat || event.altKey || !(event.ctrlKey || event.metaKey)) return null;
  const at = event.target;
  if (/^(TEXTAREA|SELECT)$/.test(at?.tagName) || at?.isContentEditable) return null;
  if (at?.tagName === "INPUT" && !/^(range|checkbox|radio)$/.test(at.type)) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  return key === "y" && !event.shiftKey ? "redo" : null;
}
function wireUndo() {
  $("#undo").addEventListener("click", () => runUndo(false));
  $("#redo").addEventListener("click", () => runUndo(true));
  $("#undo-more").addEventListener("click", (event) => {
    const menu = $("#undo-list");
    menu.innerHTML = undoListMarkup();
    openMenuAt(menu, event.currentTarget);
  });
  for (const button of $$("[data-undo-here]")) button.addEventListener("click", () => runUndo(false));
  document.addEventListener("keydown", (event) => {
    const key = undoKey(event);
    if (!key || $("dialog[open]")) return;
    event.preventDefault();
    runUndo(key === "redo");
  });
  // Another tab of this browser shares the list.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshUndo().catch(() => {}); });
  paintUndo();
  refreshUndo().catch(() => {});
}
