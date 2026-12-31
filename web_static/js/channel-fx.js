/* A channel's effects in the mixer: the small FX send fader of an input or playback, and
 * copying EQ, low cut, dynamics and auto level from one channel to another. */
const fxSendAt = (ch) => (ch.type === "output" ? "" : `${chanPrefix(ch)}/fxsend`);
function fxSendMarkup(ch) {
  const at = fxSendAt(ch);
  if (!at || !ctlHas(at)) return "";
  return `<label class="strip-fxsend" title="FX send: drag, or double-click to type"><span>FX</span>`
    + `<input type="range" min="0" max="${FADER_TOP}" step="1" value="${faderPos(ctlValue(at))}" aria-label="${esc(ch.name)} FX send"></label>`;
}
function showFxSend(node, db) {
  const input = $("input", node), text = formatDB(db);
  if (node.dataset.db === text) return;
  node.dataset.db = text;
  node.dataset.on = db > MIN_DB ? "1" : "0";
  node.style.setProperty("--fx", (faderPos(db) / FADER_TOP).toFixed(3));
  node.title = `FX send ${text} dB: drag, or double-click to type`;
  input.value = faderPos(db);
  input.setAttribute("aria-valuetext", `${text} dB`);
}
function paintFxSend(ch, node) {
  if (!node || (draggingControl && document.activeElement === $("input", node))) return;
  const db = ctlValue(fxSendAt(ch));
  if (db !== null) showFxSend(node, db);
}
function setFxSend(ch, node, db) {
  showFxSend(node, db);
  sendControl(fxSendAt(ch), db, updateStripValues);
}
function wireFxSend(rows) {
  const at = (event) => {
    const node = event.target.closest(".strip-fxsend");
    return node && [node, state.channelsByKey.get(node.closest(".strip").dataset.key)];
  };
  rows.addEventListener("input", (event) => {
    const [node, ch] = at(event) || [];
    if (ch) setFxSend(ch, node, faderDb(Number(event.target.value)));
  });
  rows.addEventListener("dblclick", (event) => {
    const [node, ch] = at(event) || [];
    if (!ch || !meterOpts.doubleClick) return;
    typeLevel($("span", node), {
      now: () => ctlValue(fxSendAt(ch)), min: MIN_DB, max: MAX_DB, key: `fx:${ch.key}`,
      label: `${ch.name} FX send`, apply: (db) => setFxSend(ch, node, db),
    });
  });
}

const FX_SETTINGS = ["eq/enable", ...[1, 2, 3].flatMap((n) => ["type", "freq", "gain", "q"].map((what) => `eq/band${n}${what}`)),
  ...["enable", "freq", "slope"].map((what) => `lowcut/${what}`),
  ...["enable", "gain", "compthres", "compratio", "expthres", "expratio", "attack", "release"].map((what) => `dynamics/${what}`),
  ...["enable", "maxgain", "headroom", "risetime"].map((what) => `autolevel/${what}`)];
let copiedFX = null;
const hasFX = (ch) => ctlHas(`${chanPrefix(ch)}/eq/enable`);
function fxPasteWrites(from, into) {
  return FX_SETTINGS.map((what) => [`${chanPrefix(from)}/${what}`, `${chanPrefix(into)}/${what}`])
    .filter(([source, target]) => ctlHas(source) && ctlHas(target))
    .map(([source, target]) => ({ address: target, value: ctlValue(source) }));
}
function fxMenuMarkup(ch) {
  if (!state.canWrite || !hasFX(ch)) return "";
  const from = copiedFX && state.channelsByKey.get(copiedFX), can = from && from.key !== ch.key;
  return `<div class="strip-mix"><button class="chip" data-fx="copy" title="EQ, low cut, dynamics and auto level">Copy effects</button>`
    + `<button class="chip" data-fx="paste"${can ? "" : " disabled"}>${can ? `Paste effects of ${esc(shortName(from))}` : "Paste effects"}</button></div>`;
}
async function fxMenuAction(ch, act) {
  if (act === "copy") {
    copiedFX = ch.key;
    notify("Effects copied. Right-click another input or output to paste them there.");
    return;
  }
  const from = state.channelsByKey.get(copiedFX);
  // A threshold goes far below a fader's end, so these are compared as plain numbers.
  if (from) await changeMix(fxPasteWrites(from, ch), "Paste", `Paste effects of ${from.name} into ${ch.name}`, (a, b) => Math.abs(a - b) < 0.005);
}
