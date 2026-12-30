/* Which two mono channels are a left and a right for the phase: by their names, or as
 * the user says. A choice in this browser that changes nothing in TotalMix. */

/* Two whose names belong together, such as AN 1 and AN 2 or Front L and Front R. Null
 * for any other channel. */
function monoPair(key) {
  const [bus, n] = key.split("/"), first = n - (n % 2);
  const pair = [`${bus}/${first}`, `${bus}/${first + 1}`], names = pair.map((k) => state.channelsByKey.get(k)?.name);
  if (!names[0] || !names[1] || pair.some(inStereo)) return null;
  const [l, r] = names.map((name) => name.trim().match(/^(.*?)(\d+|L|R|Left|Right)$/i));
  if (!l || !r || l[1] !== r[1]) return null;
  const ends = `${l[2]} ${r[2]}`.toLowerCase();
  return ends === "l r" || ends === "left right" || (l[2] % 2 === 1 && Number(r[2]) === Number(l[2]) + 1) ? pair : null;
}
const inStereo = (key) => Boolean(channelGroups().byKey.get(key)?.stereo);
/* meterOpts.phaseLinks: channel -> its other side, or "" for none. */
const ownLink = (key) => meterOpts.phaseLinks?.[key];
const inOrder = (a, b) => {
  const at = (key) => { const [bus, n] = key.split("/"); return ["in", "pb", "out"].indexOf(bus) * 1000 + Number(n); };
  return at(a) < at(b) ? [a, b] : [b, a];
};
/* The pair a mono channel is in, or null. What the user said goes before the names. */
function linkedPair(key) {
  const own = ownLink(key);
  if (own) return inStereo(key) || inStereo(own) ? null : inOrder(key, own);
  const pair = own === "" ? null : monoPair(key);
  return pair && pair.every((k) => ownLink(k) === undefined) ? pair : null;
}
function setLink(a, b) {
  const links = { ...meterOpts.phaseLinks };
  // Whoever they were linked with is alone now, or with whom its name says.
  for (const key of [a, b]) if (links[key]) delete links[links[key]];
  links[a] = b;
  links[b] = a;
  saveLinks(links);
}
/* What the names would link again has to be kept as alone. */
function unlink(a, b) {
  const links = { ...meterOpts.phaseLinks };
  for (const key of [a, b]) {
    if (monoPair(key)) links[key] = "";
    else delete links[key];
  }
  saveLinks(links);
}
function linkByName(a, b) {
  const links = { ...meterOpts.phaseLinks };
  delete links[a];
  delete links[b];
  saveLinks(links);
}
function saveLinks(links) {
  meterOpts.phaseLinks = links;
  saveMeterOpts();
  renderPhaseLinks();
}

/* Two channels can be compared where one Windows device has both: two devices do not
 * start at the same moment. Both measured on one channel would be that channel compared
 * with itself. */
function measuredTogether(keys) {
  const known = audioKeys(), devices = state.status?.audio?.devices, by = assignedLoopbacks();
  const at = keys.map((key) => by[key] || key);
  if (!keys.every((key) => known.has(key)) || new Set(at).size < at.length) return false;
  return !devices || devices.some((d) => Array.isArray(d) && at.every((key) => d.includes(key)));
}
const linkName = (key) => ownLabel(key) || channelInWords(key);

/* On a wall of meters: a clasp across the gap between two linked neighbours, and what
 * the pointer finds on it and on the dots. */
function clasps(levels, place) {
  const at = new Map(levels.map((level, i) => [level.key, i])), out = [];
  levels.forEach((level, i) => {
    const pair = shownLink(level), j = pair ? at.get(pair[pair[0] === level.key ? 1 : 0]) : undefined;
    if (j === undefined || j < i) return;
    const a = place(i), b = place(j), beside = a.y === b.y && Math.abs(b.x - a.x - a.w) < 12, under = a.x === b.x && Math.abs(b.y - a.y - a.h) < 12;
    if (!beside && !under) return;
    out.push({ i, j, pair, r: beside ? { x: a.x + a.w - 2, y: a.y + 8.5, w: b.x - a.x - a.w + 4, h: 3 } : { x: a.x + 14, y: a.y + a.h - 2, w: 3, h: b.y - a.y - a.h + 4 } });
  });
  return out;
}
/* Before the faces are drawn, so that they leave out the name of the other one. */
function markClasped(levels, place) {
  for (const { i, j } of clasps(levels, place)) levels[i].clasped = levels[j].clasped = true;
}
function drawPhaseLinks(ctx, levels, place) {
  for (const { r, pair } of clasps(levels, place)) {
    ctx.fillStyle = theme()["--neon"];
    ctx.fillRect(r.x, r.y, r.w, r.h);
    notePhaseSpot(ctx, r, pair);
  }
}
/* The link of a meter that shows a phase dot for it. */
function shownLink(level) {
  if (!meterOpts.phaseDots || level.sides?.length === 2 || audioTrouble()) return null;
  const pair = linkedPair(level.key);
  return pair && measuredTogether(pair) ? pair : null;
}
/* Where it is not drawn beside the other one, its name says which that is. */
const linkText = (level) => {
  const pair = level.clasped ? null : shownLink(level);
  return pair ? `with ${linkName(pair[pair[0] === level.key ? 1 : 0])}` : "";
};
const phaseSpots = new WeakMap();
const clearPhaseSpots = (canvas) => phaseSpots.set(canvas, []);
function notePhaseSpot(ctx, r, pair) {
  if (pair && ctx.canvas) phaseSpots.get(ctx.canvas)?.push({ ...r, pair });
}
function phaseSpotAt(event) {
  const near = 6, { offsetX: x, offsetY: y } = event;
  return phaseSpots.get(event.target)?.find((s) => x >= s.x - near && x <= s.x + s.w + near && y >= s.y - near && y <= s.y + s.h + near);
}

/* The window. */
function phaseLinkRows() {
  const rows = [], seen = new Set(), known = audioKeys();
  for (const ch of allChannels()) {
    const pair = linkedPair(ch.key), byName = pair ? null : monoPair(ch.key), keys = pair || byName;
    if (!keys || seen.has(keys.join())) continue;
    // One that the user linked elsewhere is in that row.
    if (byName && byName.some((key) => linkedPair(key))) continue;
    seen.add(keys.join());
    if (!ownLink(keys[0]) && ownLink(keys[0]) !== "" && !keys.every((key) => known.has(key))) continue;
    rows.push({ keys, linked: Boolean(pair), own: Boolean(pair && ownLink(ch.key)), measured: measuredTogether(keys) });
  }
  return rows;
}
function phaseLinkMarkup(row) {
  const says = [row.linked ? (row.own ? "Linked by you" : "Linked by name") : "Not linked", !row.measured && "cannot be measured together now"].filter(Boolean).join(", ");
  return `<div class="link-row" data-linked="${row.linked ? 1 : 0}"><span>${row.keys.map((key) => esc(linkName(key))).join('<i role="img" aria-label="and"></i>')}</span><span class="hint">${says}</span>`
    + `<button type="button" class="chip" data-${row.linked ? "unlink" : "relink"}="${row.keys.join()}">${row.linked ? "Unlink" : "Link"}</button></div>`;
}
const LINK_ROWS = [["in", "Inputs"], ["pb", "Playback"], ["out", "Outputs"]];
function linkOptions(keys, chosen) {
  return LINK_ROWS.map(([bus, name]) => {
    const here = keys.filter((key) => key.startsWith(`${bus}/`));
    return here.length ? `<optgroup label="${name}">${here.map((key) => `<option value="${key}"${key === chosen ? " selected" : ""}>${esc(linkName(key))}</option>`).join("")}</optgroup>` : "";
  }).join("");
}
function renderPhaseLinks() {
  const rows = phaseLinkRows(), why = audioTrouble();
  $("#phase-links-rows").innerHTML = rows.map(phaseLinkMarkup).join("");
  setText($("#phase-links-note"), why || (rows.length ? "" : "No two mono channels that are measured belong together by name."));
  const mono = [...audioKeys()].filter((key) => state.channelsByKey.has(key) && !inStereo(key));
  const first = $("#phase-link-a"), second = $("#phase-link-b");
  // Offered first are two that have no other side yet.
  const free = (keys) => keys.find((key) => !linkedPair(key)) || keys[0];
  const a = mono.includes(first.value) && document.activeElement === first ? first.value : free(mono);
  first.innerHTML = linkOptions(mono, a);
  const others = mono.filter((key) => key !== a && measuredTogether([a, key]));
  second.innerHTML = linkOptions(others, free(others));
  $("#phase-link-add").disabled = !others.length;
  $("#phase-links-reset").disabled = !Object.keys(meterOpts.phaseLinks || {}).length;
}
function openPhaseLinks() {
  renderPhaseLinks();
  const sheet = $("#phase-links-sheet");
  if (!sheet.open) sheet.showModal();
}
function wirePhaseLinks() {
  const sheet = $("#phase-links-sheet");
  $("#phase-links-open").addEventListener("click", guard("Phase links", openPhaseLinks));
  $("#phase-link-a").addEventListener("change", renderPhaseLinks);
  $("#phase-link-add").addEventListener("click", () => setLink($("#phase-link-a").value, $("#phase-link-b").value));
  $("#phase-links-reset").addEventListener("click", () => saveLinks({}));
  sheet.addEventListener("click", (event) => {
    const button = event.target.closest("[data-unlink], [data-relink]");
    if (!button) return;
    const { unlink: off, relink } = button.dataset;
    if (off) unlink(...off.split(","));
    else linkByName(...relink.split(","));
  });
  // The dots and clasps on every wall. While a dashboard is edited, a press moves its cards.
  document.addEventListener("pointermove", (event) => {
    if (!phaseSpots.has(event.target)) return;
    const spot = phaseSpotAt(event), canvas = event.target;
    const title = spot ? `Phase of ${spot.pair.map(linkName).join(" and ")}, ${ownLink(spot.pair[0]) ? "linked by you" : "linked by name"}. Press to change it.` : "";
    if (canvas.title !== title) canvas.title = title;
    canvas.style.cursor = spot ? "pointer" : "";
  });
  document.addEventListener("click", (event) => {
    if (document.body.dataset.dashEdit !== "1" && phaseSpots.has(event.target) && phaseSpotAt(event)) openPhaseLinks();
  });
}
