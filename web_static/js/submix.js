/* Choosing a submix, marking what feeds it, copying one into another. */

/* Submix routing.
 *
 * In Global OSC a send is /mix/{bus}/{source}/{destination}/fader, so the
 * matrix already says which sources feed a given output pair. Selecting a
 * destination highlights exactly those strips and prints the send level on
 * each, which is how TotalMix shows a routing without opening a grid. */
/* Is this send actually feeding its destination?
 *
 * The test used to be level > -200, which let through every send sitting at
 * the bottom of TotalMix's fader. On this desk that is 52 of them at exactly
 * -65.0 dB, so most of the mixer lit up as feeding whichever submix you
 * picked and the highlight stopped meaning anything - right for the handful
 * of genuinely open sends, wrong for everything else.
 *
 * -300 is TotalMix's "off" and -65 is the fader's minimum. Both are silence;
 * only a fader somewhere above its own bottom is carrying signal. */
function sendIsOpen(send) {
  return Boolean(send) && send.level > MIN_DB;
}
// The readout follows the gesture immediately. Keep the last accepted value
// in the mirror until REST succeeds. Feedback replaces the object, so a late
// response cannot overwrite a newer reading from the desk. `held` is the send
// or channel, `field` what is being changed on it. For a write that changes more than
// one thing, `held` is a function that takes the server's answer.
/* One level on the desk has one waiting value, whichever control moves it: the knob on the
 * Overview, a channel in Quick mix or the mixer, or a crossing of the matrix. So all of them
 * follow in the next frame, and a refused value goes back in all of them. */
let waitingChanged = 0, refusedKey = null;
function waitFor(key, value) {
  state.pending.set(key, value);
  waitingChanged += 1;
  refusedKey = null;
}
function waitOver(key, refused) {
  state.pending.delete(key);
  waitingChanged += 1;
  if (refused) refusedKey = key;
}
const sendKeyOf = (send) => `mx:${matrixKey(send.bus, send.source, send.destination)}`;
/* Of a channel in the mix it stands in. On Trim its fader means all sends at once. */
function levelKeyOf(ch) {
  const send = trimOn(ch) ? null : submixSendFor(ch);
  return send ? sendKeyOf(send) : ch.key;
}
function panKeyOf(ch) {
  const send = submixSendFor(ch);
  return `${send ? sendKeyOf(send) : ch.key}:pan`;
}
function queueSend(key, held, field, value, path, payload, label, step) {
  waitFor(key, value);
  let rejected = false;
  return latestWrite(key, async () => {
    try {
      const answer = await post(path, payload, label, step);
      if (typeof held === "function") held(answer);
      else if (!held.missing) held[field] = value;
    } catch { rejected = true; } // post already reported the reason
  }, 40).then(() => {
    if (writeQueue.has(key)) return;
    waitOver(key, rejected);
    // During a gesture the existing release handler rebuilds the strips.
    if (rejected && !stripsMustWait()) updateStripValues(key);
  });
}
function queueSendLevel(key, send, db, query = "", step) {
  return queueSend(key, send, "level", db,
    `/api/totalmix/mix/${send.bus}/${send.source}/${send.destination}${query}`, { value: db }, "Send", step);
}
/* The send a strip's fader stands for while a submix is chosen, or null
 * when the fader is the channel's own. Cached per sends frame and choice,
 * because updateStripValues asks once per strip and the matrix on a UFX+
 * is thousands of cells. */
let submixSendCache = { sends: null, maps: new Map() };
function submixSendFor(ch) {
  if (!ch || ch.type === "output") return null;
  const destination = state.submix;
  if (destination === null || destination === undefined) return null;
  if (submixSendCache.sends !== state.sends) submixSendCache = { sends: state.sends, maps: new Map() };
  const { maps } = submixSendCache;
  if (!maps.has(destination)) maps.set(destination, sendLookup(destination));
  return maps.get(destination).get(ch.key)
    ?? { bus: ch.bus, source: ch.index, destination, level: MIN_DB, pan: 0, missing: true };
}
/* Runs something as if this output's mix were the one on screen. Only for as long as the
 * function takes: whatever it starts for later has to come here again. */
function inMix(index, run) {
  const was = state.submix;
  state.submix = index;
  try { return run(); } finally { state.submix = was; }
}
/* The same for a channel that stands outside the mixer and has a mix of its own. */
function atStrip(el, run) {
  const mix = el.closest?.("[data-mix]")?.dataset.mix;
  return mix === undefined ? run() : inMix(mix === "" ? null : Number(mix), run);
}
/* Copy one output's whole mix into another.
 *
 * RME agreed on their forum in 2013 that a "main out clone" was useful
 * and said they wanted to add it; TotalMix still has no way to do it,
 * and the usual answer is to drag 80 faders by hand. Nothing about it
 * is hard from here: a submix is 80 sources times fader and balpan in
 * the mirror, all of them writable, so the copy is 160 writes.
 *
 * Only fader and balpan are copied. solo is a monitoring state rather
 * than part of a mix, and groupflags is membership of a gang that
 * belongs to the channel, not to this submix - copying either would
 * carry something the person did not mean by "the same mix".
 *
 * It is one request, not 160. A round trip each is slow enough to
 * watch, and a half-copied submix nobody knows about is worse than a
 * refused one, so the server stops at the first failure and says how
 * many it had applied. */
function submixCopyWrites(from, into) {
  const writes = [];
  for (const bus of ["in", "pb"]) {
    for (let src = 0; src < 256; src += 1) {
      const head = `/mix/${bus}/${src}/`;
      for (const what of ["fader", "balpan"]) {
        const source = `${head}${from}/${what}`;
        if (!ctlHas(source)) continue;
        const target = `${head}${into}/${what}`;
        if (!ctlHas(target)) continue;
        writes.push({ address: target, value: ctlValue(source) });
      }
    }
  }
  return writes;
}
/* The pickable sources: every other output the matrix names as a
 * destination. An output that is not a destination has no mix to copy,
 * so offering it would be a click that does nothing - the same rule the
 * submix selection itself follows. */
function fillSubmixCopy(into) {
  const field = $("#submix-copy-field");
  const button = $("#submix-copy");
  const select = $("#submix-copy-src");
  const show = into !== null && into !== undefined && state.canWrite;
  if (field) field.hidden = !show;
  if (!show || !select) return;
  const want = [...new Set((state.sends || []).map((x) => x.destination))]
    .filter((d) => d !== into).sort((a, b) => a - b);
  const signature = `${into}|${want.join(",")}`;
  if (select.dataset.signature === signature) return;
  select.dataset.signature = signature;
  const keep = select.value;
  // Nothing is preselected: the copy replaces a whole submix, so its source
  // has to be a choice and not whatever happened to be first.
  select.innerHTML = `<option value="">choose an output</option>` + want.map((d) => {
    const ch = state.channels.find((c) => c.type === "output" && c.index === d);
    return `<option value="${d}">${esc(ch ? ch.name : `Output ${d + 1}`)}</option>`;
  }).join("");
  select.value = keep !== "" && want.includes(Number(keep)) ? keep : "";
  if (button) button.disabled = select.value === "";
}
/* Copy, paste and clear for a whole mix, from a channel's menu as in TotalMix: an
 * output's submix, or what an input or playback sends to every output. */
let copiedMix = null;
const mixKind = (ch) => (ch.type === "output" ? "submix" : "sends");
const mixAddress = (ch, other, what) => (ch.type === "output"
  ? `/mix/${other}/${ch.index}/${what}` : `/mix/${ch.key}/${other}/${what}`);
/* The other end of every send of a channel: "in/3" for an output, 12 for a source. */
const mixEnds = (ch) => (state.sends || []).filter((s) => (ch.type === "output"
  ? s.destination === ch.index : `${s.bus}/${s.source}` === ch.key))
  .map((s) => (ch.type === "output" ? `${s.bus}/${s.source}` : s.destination));
function mixPasteWrites(from, into) {
  const writes = [];
  for (const end of mixEnds(into)) {
    for (const what of ["fader", "balpan"]) {
      const source = mixAddress(from, end, what), target = mixAddress(into, end, what);
      if (ctlHas(source) && ctlHas(target)) writes.push({ address: target, value: ctlValue(source) });
    }
  }
  return writes;
}
const mixClearWrites = (ch) => mixEnds(ch).map((end) => mixAddress(ch, end, "fader"))
  .filter((address) => ctlValue(address) > MIN_DB).map((address) => ({ address, value: MIN_DB }));
function mixMenuMarkup(ch) {
  if (!state.canWrite || !mixEnds(ch).length) return "";
  const kind = mixKind(ch), from = copiedMix && state.channelsByKey.get(copiedMix);
  const can = from && from.key !== ch.key && mixKind(from) === kind;
  const what = kind === "submix" ? "submix" : "sends";
  return `<div class="strip-mix"><button class="chip" data-mix="copy">Copy ${what}</button>`
    + `<button class="chip" data-mix="paste"${can ? "" : " disabled"}>${can ? `Paste ${esc(shortName(from))}` : "Paste"}</button>`
    + `<button class="chip" data-mix="clear">Clear ${what}</button></div>`;
}
async function mixMenuAction(ch, act) {
  if (act === "copy") {
    copiedMix = ch.key;
    notify(`Copied. Right-click another ${ch.type === "output" ? "output" : "channel"} to paste it there.`);
    return;
  }
  const from = act === "paste" ? state.channelsByKey.get(copiedMix) : null;
  if (act === "paste" && !from) return;
  const what = mixKind(ch) === "submix" ? "submix" : "sends";
  await changeMix(from ? mixPasteWrites(from, ch) : mixClearWrites(ch), from ? "Paste" : "Clear",
    from ? `Paste ${what} of ${from.name} into ${ch.name}` : `Clear ${what} of ${ch.name}`);
}
const sameMixValue = (a, b) => a === b || Math.abs(a - b) < 0.005 || (a <= MIN_DB && b <= MIN_DB);
/* Shows what would change, asks, writes it in one step, and tells how to undo it. */
async function changeMix(writes, action, title, same = sameMixValue) {
  const changes = writes.map((w) => ({ address: w.address, now: ctlValue(w.address), scene: w.value }))
    .filter((c) => !same(c.now, c.scene));
  if (!changes.length) { notify("Nothing would change"); return; }
  if (!await askChanges({ title, changes, column: "After", action,
    note: `${changes.length} ${changes.length === 1 ? "value changes" : "values change"}. Undo puts them back.` })) return;
  try {
    await request("/api/totalmix/controls", { method: "POST", body: JSON.stringify({ writes }), step: newStep(title) });
    notify(`${title}: done. Ctrl+Z takes it back.`);
  } catch (err) {
    notify(`${title} failed: ${err.message}`, "error");
  }
}
async function runSubmixCopy() {
  const into = state.submix;
  const select = $("#submix-copy-src");
  if (into === null || into === undefined || !select || select.value === "") return;
  const from = Number(select.value);
  const writes = submixCopyWrites(from, into);
  const nameOf = (d) => state.channels.find((c) => c.type === "output" && c.index === d)?.name
    || `output ${d + 1}`;
  if (!writes.length) {
    notify(`${nameOf(from)} has no sends to copy`, "error");
    return;
  }
  // Below the fader's end every level is off, whatever number it has.
  const changes = writes.map((w) => ({ address: w.address, now: ctlValue(w.address), scene: w.value })).filter((c) => !sameMixValue(c.now, c.scene));
  if (!changes.length) { notify(`${nameOf(into)} already has the same mix as ${nameOf(from)}`); return; }
  if (!await askChanges({
    title: `Copy ${nameOf(from)} into ${nameOf(into)}`, changes, column: "After", action: "Copy",
    note: `${changes.length} ${changes.length === 1 ? "send changes" : "sends change"}. Undo puts them back.`,
  }) || state.submix !== into) return;
  const step = newStep(`Copy ${nameOf(from)} into ${nameOf(into)}`);
  const button = $("#submix-copy");
  if (button) { button.disabled = true; button.textContent = "Copying..."; }
  try {
    const reply = await request("/api/totalmix/controls", {
      method: "POST", body: JSON.stringify({ writes }), step,
    });
    notify(`Copied ${reply.applied ?? writes.length} values from ${nameOf(from)}`);
  } catch (err) {
    notify(`Copy failed: ${err.message}`, "error");
  } finally {
    if (button) { button.disabled = false; button.textContent = "Copy into this submix"; }
  }
  // Also after a failure: a copy that stopped part way most needs putting back.
  offerUndo("#submix-undo", step);
}
function sendLookup(destination) {
  const map = new Map();
  for (const send of state.sends || []) {
    if (send.destination !== destination) continue;
    map.set(`${send.bus}/${send.source}`, send);
  }
  return map;
}
/* Which outputs the device actually reports as submix destinations.
 *
 * Previously this filled a dropdown. The dropdown is gone - you pick a
 * submix by clicking an output - so this marks the outputs that *can* be
 * picked, and leaves the rest looking inert, which is more honest than
 * offering a click that does nothing. */
/* The submix a strip stands for while none is chosen. TotalMix may start long
 * after the page did, so this follows every status frame. */
function setMainDestination(index) {
  if (index === undefined || index === state.mainDestination) return;
  state.mainDestination = index;
  buildSubmixOptions();
  state.dirty.strips = true;
}
/* One output is always selected, as in TotalMix: the one chosen here, else the one from
 * last time, else TotalMix's main output. An output that has gone away is taken again
 * when it comes back. */
let chosenSubmix = null;
function submixToShow(destinations) {
  return [chosenSubmix, meterOpts.submix, state.mainDestination].find((d) => destinations.has(d))
    ?? Math.min(...destinations);
}
function buildSubmixOptions() {
  const destinations = new Set((state.sends || []).map((s) => s.destination));
  if (destinations.size) {
    const now = submixToShow(destinations);
    if (now !== state.submix && meterOpts.mixerFeeds === "only") state.dirty.strips = true;
    state.submix = now;
  }
  applySubmixHighlight();
}
/* On a phone the outputs are far below, so the mix on screen is chosen at the top as well. */
function fillMixTo(destinations) {
  const select = $("#mix-to");
  const outs = stripLeaders(state.channels.filter((c) => c.type === "output" && destinations.has(c.index)));
  const list = outs.map((c) => `<option value="${c.index}">${esc(c.name)}</option>`).join("");
  if (select.dataset.list !== list) { select.innerHTML = list; select.dataset.list = list; }
  if (document.activeElement !== select) select.value = String(state.submix ?? "");
}
/* A filter that is on has to show while the filters are put away. */
function showMixFilters() {
  const on = [state.bus !== "all", $("#hide-silent").checked, $("#only-favourites").checked, meterOpts.mixerFeeds === "only", $("#mix-trim").checked].filter(Boolean).length;
  setText($("#mix-more"), on ? `Filters \u00b7 ${on} on` : "Filters");
}
/* Selecting a submix means clicking an output.
 *
 * This used to be a dropdown in the toolbar with the highlight applied to
 * every strip at once, including the outputs - which is not how TotalMix
 * works and does not read as anything. In TotalMix you click an output and
 * the two rows above it show what they are sending into it; the output you
 * picked is the one that looks selected, and the others are simply other
 * outputs, not unrouted sources. */
function submixFeeders(sends) {
  const names = [];
  for (const bus of ["input", "playback"]) {
    for (const ch of stripLeaders(state.channels.filter((c) => c.type === bus))) {
      if (sendIsOpen(sends.get(ch.key))) names.push(ch.name);
    }
  }
  if (!names.length) return "nothing";
  return names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
}
function applySubmixHighlight() {
  const rows = $("#mix-rows");
  const chosen = state.submix;
  const active = chosen !== null && chosen !== undefined;
  if (rows) {
    rows.dataset.submix = active && meterOpts.mixerFeeds !== "off" ? "1" : "0";
    rows.dataset.feeds = meterOpts.mixerFeeds;
  }

  fillSubmixCopy(active ? chosen : null);

  const sends = active ? sendLookup(chosen) : new Map();
  const chosenKey = active
    ? (state.channels.find((c) => c.type === "output" && c.index === chosen)?.key ?? null)
    : null;

  const hint = $("#submix-hint");
  if (hint) {
    const name = chosenKey ? state.channelsByKey.get(chosenKey)?.name : null;
    $("#submix-bar").dataset.on = active ? "1" : "0";
    for (const el of $$(".mix-into")) {
      el.innerHTML = `Mix into <b>${esc(stripDestLabel())}</b><span class="mix-note"> · mute acts on every mix</span>`;
      el.title = el.textContent;
    }
    hint.innerHTML = active
      ? `Submix <b>${esc(name || `output ${chosen + 1}`)}</b> · fed by <b>${esc(submixFeeders(sends))}</b>`
      : "Click an output to show and set what feeds it";
    hint.title = hint.textContent;
  }

  const destinations = new Set((state.sends || []).map((s) => s.destination));
  fillMixTo(destinations);
  showMixFilters();
  for (const [key, nodes] of stripNodes) {
    const isOutput = nodes.root.dataset.bus === "output";
    if (isOutput) {
      // An output is never "routed into the submix" - it *is* the submix, or
      // it is one of the others.
      nodes.root.dataset.routed = "0";
      nodes.root.dataset.selected = key === chosenKey ? "1" : "0";
      nodes.root.dataset.submixable = destinations.has(state.channelsByKey.get(key)?.index) ? "1" : "0";
      nodes.root.dataset.dest = Number(key.split("/")[1]) === stripDestination() ? "1" : "0";
      /* An output is the destination, so it says so rather than
         printing a dash that reads as "nothing here". */
      if (nodes.send) nodes.send.textContent = key === chosenKey ? "submix" : "out";
      continue;
    }
    nodes.root.dataset.selected = "0";
    const send = active ? sends.get(key) : undefined;
    // A send at the floor is routed but closed; treat it as not feeding.
    const routed = sendIsOpen(send);
    nodes.root.dataset.routed = routed ? "1" : "0";
    if (nodes.send) {
      const name = stripDestLabel();
      setText(nodes.send, name);
      nodes.send.title = !active ? "Show what this channel feeds"
        : routed ? `Sending ${send.level.toFixed(1)} dB into ${name}. Click for every output it feeds`
          : `Not feeding ${name}. Click for every output it feeds`;
    }
  }
  updateStripValues();
}
/* Clicking an output selects it. It stays selected until another one is. */
function selectSubmix(index) {
  if (state.submix === index) return;
  state.submix = chosenSubmix = meterOpts.submix = index;
  saveMeterOpts();
  if (meterOpts.mixerFeeds === "only") buildStrips();
  applySubmixHighlight();
}
