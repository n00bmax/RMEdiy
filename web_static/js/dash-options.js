/* The options of one card, and the channel picker it shares with Active signals. */

/* ---- one card's options ------------------------------------------------ */
let optsIndex = -1;
let chanOrder = [];   // the picker's display order, frozen while it is open
function dashOptField(kind, item) {
  const o = item.o;
  if (kind === "target") return dashTargetField(o);
  if (kind === "quick") return quickField(o);
  if (kind === "hardware") return hardwareField(o);
  if (kind === "diagram") return diagramField(o);
  if (kind === "measured") return measuredField(o, audioCells());
  if (kind === "measuredpair") return measuredField(o, phaseCells());
  if (kind === "reference") return referenceField(o);
  if (kind === "curve") return curveFields(o);
  if (kind === "axes") return pickField("Picture", "axes", [["", "Mono upright"], ["xy", "X/Y: left across, right up"]], o.axes || "");
  if (kind === "extra" || kind === "corners") return extraField(o, kind === "corners");
  if (kind === "minutes") return minutesField(o);
  if (kind === "resolution") {
    return `<label class="field"><span>Resolution</span><select data-dopt="res"><option value="">Fine, 48 steps an octave</option>`
      + `<option value="bands"${o.res === "bands" ? " selected" : ""}>31 bands, as in the Spectrum</option></select></label>`
      + `<p class="hint">Fine tells close bass notes apart. It listens to them for longer, so the bass at the right edge comes 0.7 s after the treble.</p>`;
  }
  if (kind === "cell") return cellField(o, false);
  if (kind === "pair") return cellField(o, true);
  if (kind === "range") return rangeField(o);
  if (kind === "what") return activityFields(o);
  if (kind === "path") return pathFields(o);
  if (kind === "link") return scopeLinkField(o);
  if (kind === "surround") return surroundCardField(o);
  if (kind === "face") {
    return `<label class="field"><span>Meter face</span><select data-dopt="face">` +
      DASH_FACES.map(([v, n]) =>
        `<option value="${v}"${(o.face || "") === v ? " selected" : ""}>${esc(n)}</option>`).join("") +
      `</select></label>`;
  }
  if (kind === "bus") {
    return `<label class="field"><span>Which channels</span><select data-dopt="bus">` +
      DASH_BUSES.map(([v, n]) =>
        `<option value="${v}"${(o.bus || "active") === v ? " selected" : ""}>${esc(n)}</option>`).join("") +
      `</select></label>`;
  }
  if (kind === "cols") {
    return `<label class="field"><span>Columns</span><select data-dopt="cols">` +
      ["0", "1", "2", "3", "4", "6", "8"].map((v) =>
        `<option value="${v}"${String(o.cols || 0) === v ? " selected" : ""}>` +
        `${v === "0" ? "Fit the width" : v}</option>`).join("") +
      `</select></label>`;
  }
  if (kind === "text") {
    return `<label class="field"><span>Heading</span>` +
      `<input type="text" data-dopt="title" value="${esc(o.title || "")}"></label>` +
      `<label class="field"><span>Text</span>` +
      `<input type="text" data-dopt="text" value="${esc(o.text || "")}"></label>`;
  }
  if (kind === "chan") {
    const list = allChannels();
    return `<label class="field"><span>Channel</span><select data-dopt="chan">` +
      `<option value="">-</option>` +
      list.map((c) => `<option value="${esc(c.key)}"${o.chan === c.key ? " selected" : ""}>` +
        `${esc(c.name || c.key)}</option>`).join("") +
      `</select></label>`;
  }
  if (kind === "chans") {
    /* The whole point of the editor: pick the meters, individually, in the
     * order they should appear. Chosen ones are listed first with their
     * position, because "all 8 channels of the receiver" is an order as
     * much as a set, and a flat alphabetical list loses that. */
    const chosen = String(o.chans || "").split(",").filter(Boolean);
    const rank = new Map(chosen.map((k, i) => [k, i]));
    /* The order on screen is fixed for as long as the sheet is open.
     * Re-sorting on every tick put the channel just chosen at the top and
     * moved everything else down, so the second of eight clicks landed on
     * whatever had slid under the cursor - picking eight channels in a row
     * was not possible, and the list appeared to jump at random. The chosen
     * ones are hoisted when the sheet opens, and only the numbers move
     * after that. */
    if (!chanOrder.length) {
      chanOrder = [...allChannels()].sort((a, b) => {
        const ra = rank.has(a.key) ? rank.get(a.key) : Infinity;
        const rb = rank.has(b.key) ? rank.get(b.key) : Infinity;
        if (ra !== rb) return ra - rb;
        return (a.name || a.key).localeCompare(b.name || b.key);
      }).map((c) => c.key);
    }
    const byKey = new Map(allChannels().map((c) => [c.key, c]));
    const list = chanOrder.map((k) => byKey.get(k)).filter(Boolean);
    const rows = list.map((c) => {
      const on = rank.has(c.key);
      return `<label class="field field--check dash-chan${on ? " is-on" : ""}">` +
        `<input type="checkbox" aria-label="${esc(c.name || c.key)}" data-dchan="${esc(c.key)}"${on ? " checked" : ""}>` +
        `<span>${on ? `<b>${rank.get(c.key) + 1}.</b> ` : ""}${esc(c.name || c.key)}` +
        ` <span class="hint">${esc(c.key)}</span></span>` +
        (on && chosen.length > 1 ? [[-1, "\u2190", "earlier"], [1, "\u2192", "later"]].map(([by, sign, word]) => `<button type="button" class="dash-chan-move" data-dchan-move="${by}"` +
          ` title="Move ${word}" aria-label="Move ${esc(c.name || c.key)} ${word}"${rank.get(c.key) + by < 0 || rank.get(c.key) + by >= chosen.length ? " disabled" : ""}>${sign}</button>`).join("") : "") + "</label>";
    }).join("");
    return `<div class="field"><span>Channels on this card` +
      `<span class="hint"> · ${chosen.length} chosen, in order</span></span>` +
      `<input type="search" id="dash-chan-filter" placeholder="filter by name or key">` +
      `<div class="dash-chans">${rows || '<p class="empty">No channels yet.</p>'}</div></div>`;
  }
  return "";
}
function filterChanRows(text) {
  const want = text.trim().toLowerCase();
  for (const row of $$("#dash-card-body .dash-chan")) {
    row.hidden = Boolean(want) && !row.textContent.toLowerCase().includes(want);
  }
}
function openCardOptions(i) {
  const sheet = $("#dash-card-settings");
  const items = dashLayout();
  const item = items[i];
  if (!sheet || !item) return;
  if (optsIndex !== i) chanOrder = [];   // a different card, so re-sort once
  optsIndex = i;
  pickTarget = null;
  const spec = DASH_ELEMENTS[item.t];
  $("#dash-card-title").textContent = spec.name;
  drawCardBody((item.t === "note" ? "" : `<label class="field"><span>Name</span><input type="text" data-dopt="title" maxlength="60"`
    + ` value="${esc(item.o.title || "")}" placeholder="${esc(spec.name)}"></label>`) + spec.opts.map((k) => dashOptField(k, item)).join(""));
  // showModal() throws InvalidStateError on an already-open dialog, which
  // would kill the button for the rest of the session.
  if (!sheet.open) sheet.showModal();
}
/* The Signal panel and the dash's meter wall are the same thing: a set of
 * channels drawn with the shared face, floor, peak hold and ballistics. The
 * only thing the panel could not do was choose its channels, so the dash
 * grew a picker of its own and the two drifted. There is one picker, and
 * this opens it for the panel instead of for a card. */
let pickTarget = null;   // null = a dash card, "signal" = the Signal panel
function openSignalPicker() {
  const sheet = $("#dash-card-settings");
  if (!sheet) return;
  pickTarget = "signal";
  chanOrder = [];
  $("#dash-card-title").textContent = "Signal channels";
  drawSignalPicker();
  if (!sheet.open) sheet.showModal();
}
function drawSignalPicker() {
  const item = { t: "meters", o: { chans: meterOpts.signalChans || "" } };
  drawCardBody(`<p class="hint">Chosen channels are shown in this order. Choose none to ` +
    `go back to the bus filter.</p>` + dashOptField("chans", item));
}
/* Each tick redraws the list, which must not lose the search or the place. */
function drawCardBody(html) {
  const open = $("#dash-card-settings").open;
  const search = open ? $("#dash-chan-filter")?.value || "" : "";
  const scrolled = open ? $("#dash-card-body .dash-chans")?.scrollTop || 0 : 0;
  $("#dash-card-body").innerHTML = html;
  if (search && $("#dash-chan-filter")) {
    $("#dash-chan-filter").value = search;
    filterChanRows(search);
  }
  if (scrolled && $("#dash-card-body .dash-chans")) $("#dash-card-body .dash-chans").scrollTop = scrolled;
}
function readSignalPicker() {
  const picked = $$("#dash-card-body [data-dchan]");
  if (!picked.length) return;
  const keys = picked.filter((el) => el.checked).map((el) => el.dataset.dchan);
  meterOpts.signalChans = keys.join(",");
  saveMeterOpts();
  // The filter means nothing while a set is chosen, and a control that still
  // looks live but changes nothing is worse than one that is plainly off.
  const filter = $("#signal-filter");
  if (filter) filter.dataset.off = keys.length ? "1" : "";
  const clear = $("#signal-pick");
  if (clear) clear.dataset.on = keys.length ? "1" : "";
  state.dirty.overview = true;
  invalidateWidths();
}
function readCardOptions() {
  if (pickTarget === "signal") { readSignalPicker(); return; }
  const board = dashBoard();
  const item = board.items[optsIndex];
  if (!item) return;
  for (const el of $$("#dash-card-body [data-dopt]")) {
    const key = el.dataset.dopt;
    const value = el.value;
    if (key === "cols") item.o.cols = Number(value) || 0;
    else if (value === "") delete item.o[key];
    else item.o[key] = value;
  }
  const speakers = $$("#dash-card-body [data-dspk]");
  if (speakers.length) {
    const spk = speakers.filter((el) => el.value).map((el) => `${el.dataset.dspk}:${el.value}`);
    if (spk.length) item.o.spk = spk.join(",");
    else delete item.o.spk;
  }
  const picked = $$("#dash-card-body [data-dchan]");
  if (picked.length) {
    /* The order is the order of the boxes on screen, and the chosen ones are
     * rendered first - so ticking a new channel appends it, and the list the
     * user sees top to bottom is the list the wall draws left to right. */
    const keys = picked.filter((el) => el.checked).map((el) => el.dataset.dchan);
    if (keys.length) item.o.chans = keys.join(",");
    else delete item.o.chans;
  }
  saveDash();
  buildDash();
}
// The harness needs to open the picker twice to prove the order holds.
function resetChanOrder() { chanOrder = []; }
/* One place earlier or later among the chosen ones, for the keyboard and for touch. */
function moveChosen(key, by) {
  const keys = $$("#dash-card-body [data-dchan]").filter((el) => el.checked).map((el) => el.dataset.dchan), other = keys[keys.indexOf(key) + by];
  if (!other) return;
  const row = (k) => $(`#dash-card-body [data-dchan="${k}"]`).closest(".dash-chan");
  chanOrder = chanOrder.filter((k) => k !== key);
  chanOrder.splice(chanOrder.indexOf(other) + (by > 0 ? 1 : 0), 0, key);
  if (by > 0) row(other).after(row(key)); else row(other).before(row(key));
  readCardOptions();
  if (pickTarget === "signal") drawSignalPicker(); else openCardOptions(optsIndex);
  const again = $$("[data-dchan-move]", row(key));
  (again.find((b) => Number(b.dataset.dchanMove) === by && !b.disabled) || again.find((b) => !b.disabled))?.focus();
}
function wireCardOptions() {
  const sheet = $("#dash-card-settings");
  sheet.addEventListener("click", (event) => {
    const button = event.target.closest("[data-dchan-move]");
    if (!button) return;
    event.preventDefault();
    moveChosen($("[data-dchan]", button.closest(".dash-chan")).dataset.dchan, Number(button.dataset.dchanMove));
  });
  sheet.addEventListener("change", (event) => {
    readCardOptions();
    // Re-rendering the body would lose the caret, so only a channel tick
    // rewrites it - and that is wanted, because the numbering has moved.
    if (event.target.dataset.dchan !== undefined) {
      if (pickTarget === "signal") drawSignalPicker();
      else openCardOptions(optsIndex);
    }
    // A new layout has different speakers, so their rows have to be redrawn.
    // Another bus numbers its channels anew.
    if (["lay", "src", "from", "link", "unit"].includes(event.target.dataset.dopt)) openCardOptions(optsIndex);
  });
  sheet.addEventListener("input", (event) => {
    if (event.target.id === "dash-chan-filter") filterChanRows(event.target.value);
  });
  sheet.addEventListener("close", () => { optsIndex = -1; chanOrder = []; });
}
