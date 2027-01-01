/* Builds and paints the cards of the board on screen. */

/* What is built in each place that holds cards: canvases to paint, and the cards that
 * keep their own nodes, both by their place on the board. */
const dashBuilt = new Map();
function buildDash(items = dashLayout()) {
  const host = dashHost();
  if (!host) return;
  // The whole layout is the signature, not just the type list: a width, a
  // height or a channel list changing has to rebuild, or the card keeps the
  // shape it was first given.
  const signature = `${dashBoard().id}|${JSON.stringify(items)}`;
  if (host.dataset.signature === signature) return;
  host.dataset.signature = signature;
  const built = { canvases: new Map(), mounts: new Map(), bodies: new Map() };
  dashBuilt.set(host, built);

  const note = onOverview() ? null : $("#dash-note");
  if (!items.length) {
    host.innerHTML = `<p class="empty">${onOverview() ? "No cards here yet." : "Nothing on this dashboard yet."} Use Add element.</p>`;
    // Before the note was set here too it kept the last count, so a dash the
    // user had just emptied still read "3 panels" over an empty page.
    if (note) note.textContent = dashBoard().name;
    return;
  }

  host.innerHTML = items.map((item, i) => {
    const spec = DASH_ELEMENTS[item.t];
    const title = item.o.title || spec.name;
    const body = spec.mount ? `<div class="dash-body" data-dash-mount="${i}"></div>` : spec.html
      ? `<div class="dash-body">${spec.html(item.o)}</div>`
      : `<div class="dash-canvas"><canvas data-dash="${i}"></canvas></div>`;
    return `<section class="panel dash-card" draggable="false" data-i="${i}" data-t="${esc(item.t)}"` +
      `${spec.square ? ' data-square="1"' : ""}` +
      ` style="--x:${item.x + 1};--y:${item.y + 1};--w:${item.w};--h:${item.h}">` +
      `<h2 data-dash-grab="1">${esc(title)} <span class="hint" data-dash-sub="${i}">` +
        `${esc(dashSubText(item))}</span></h2>` +
      `<div class="dash-tools">` +
        `<button class="chip" data-dash-act="opts">Options</button>` +
        `<button class="chip danger" data-dash-act="remove" title="Remove">&times;</button>` +
      `</div>${body}` +
      `<span class="dash-grip" data-dash-resize="1" title="Drag to resize"></span>` +
      `</section>`;
  }).join("");

  for (const body of $$("[data-dash-mount]", host)) {
    const i = Number(body.dataset.dashMount);
    built.bodies.set(i, body);
    built.mounts.set(i, DASH_ELEMENTS[items[i].t].mount(body, items[i].o));
  }
  for (const canvas of $$("canvas[data-dash]", host)) {
    built.canvases.set(Number(canvas.dataset.dash), canvas);
    // The box the painter measures is the canvas's parent, so that is what
    // has to be watched - not the card, which includes the header.
    watchSize(canvas.parentElement);
  }
  if (note) {
    note.textContent = `${dashBoard().name} · ${items.length} element${items.length === 1 ? "" : "s"}`;
  }
}
/* What a card is actually showing, in its heading. Two meter walls with the
 * same name and different channels are otherwise indistinguishable. */
/* The heading is built once, but what it counts is not fixed then: a
 * converter's channels come from its meter stream, which arrives after
 * the dash is built, so a wall of sixteen ADI-8 QS meters read "0
 * channels" for good. paintDash refreshes the text twice a second. */
function dashSubText(item) {
  const bits = [];
  if (item.o.chans) {
    const n = dashChannels(item.o.chans).length;
    bits.push(`${n} channel${n === 1 ? "" : "s"}`);
  }
  if (item.o.chan) {
    const ch = allChannels().find((c) => c.key === item.o.chan);
    const pair = item.t === "phase" && phaseCells().find((cell) => cell.key === item.o.chan);
    if (pair || ch) bits.push(pair ? pair.label : ch.name || ch.key);
  } else if (["spectrum", "spectrogram", "phase"].includes(item.t)) bits.push(measuredName(item.t));
  else if (["analyser", "stereo"].includes(item.t)) bits.push(pastCell(item.o)?.label);
  if (["spectrum", "spectrogram", "phase"].includes(item.t)) {
    const cell = measuredCell(item.o, item.t === "phase" ? phaseCells() : audioCells(), item.t), at = cell && measuredElsewhere(cell.keys);
    if (at) bits.push(`measured on ${at}`);
  }
  if (DASH_ELEMENTS[item.t].opts.includes("minutes")) bits.push(`${pastSeconds(item.o) / 60} min`);
  const scope = linkedScope(item.o);
  if (scope) bits.push(`with ${scopeName(scope)}`);
  if (item.o.bus && item.o.bus !== "active") bits.push(item.o.bus);
  if (item.o.face) bits.push(item.o.face);
  return bits.filter(Boolean).join(" · ");
}
let dashSubAt = 0;
function refreshDashSubs(items, now) {
  if (now - dashSubAt < 500) return;
  dashSubAt = now;
  items.forEach((item, i) => {
    const node = $(`[data-dash-sub="${i}"]`, dashHost());
    if (node) setText(node, dashSubText(item));
  });
}
function paintDash(now) {
  const items = dashLayout();
  buildDash(items);
  refreshDashSubs(items, now);
  const { canvases, mounts, bodies } = dashBuilt.get(dashHost());
  for (const [i, update] of mounts) {
    if (DASH_ELEMENTS[items[i]?.t]?.onlyDraws && !inView(bodies.get(i))) continue;
    if (textFrame || update.everyFrame) {
      try { update(now); } catch (err) { reportError("dash-paint", `${items[i]?.t}: ${err.message}`); }
    }
  }
  for (const [i, canvas] of canvases) {
    const item = items[i];
    if (!item) continue;
    const spec = DASH_ELEMENTS[item.t];
    if (!spec || !spec.paint) continue;
    try { spec.paint(now, canvas, item.o); }
    catch (err) { reportError("dash-paint", `${item.t}: ${err.message}`); }
  }
}
