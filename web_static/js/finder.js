/* Ctrl+K: go to a page, a channel, a dashboard or a device by typing part of
 * its name. It only goes to things and never changes the desk. */
let finderShown = [];
let finderAt = 0;
function finderItems() {
  const items = $$(".tab").filter((t) => t.dataset.view !== "device")
    .map((t) => ({ kind: "Page", name: t.textContent.trim(), go: () => switchView(t.dataset.view) }));
  for (const b of dashBoards()) {
    items.push({ kind: "Dashboard", name: b.name, go: () => {
      state.dashId = b.id;
      saveDash();
      buildBoardBar();
      switchView("dash");
    } });
  }
  for (const d of state.devices || []) {
    if (d.status !== "absent") items.push({ kind: "Device", name: d.name, go: () => openDevice(d.id) });
  }
  items.push({ kind: "Help", name: "Keyboard shortcuts", go: openShortcuts });
  const kinds = { input: "Input", playback: "Playback", output: "Output" };
  for (const ch of allChannels()) {
    if (kinds[ch.type]) items.push({ kind: kinds[ch.type], name: ch.name, go: () => goToStrip(ch) });
  }
  return items;
}
/* Every word has to be there. A name that begins with the text comes first,
 * then the shorter one; the given order breaks a tie. */
function findMatches(items, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return items.filter((i) => i.kind === "Page" || i.kind === "Dashboard");
  return items.map((item, order) => ({ item, order, name: item.name.toLowerCase() }))
    .filter(({ item, name }) => words.every((w) => name.includes(w) || item.kind.toLowerCase().startsWith(w)))
    .sort((a, b) => Number(b.name.startsWith(words[0])) - Number(a.name.startsWith(words[0]))
      || a.name.length - b.name.length || a.order - b.order)
    .slice(0, 12).map((m) => m.item);
}
function goToStrip(ch) {
  switchView("mixer");
  const strip = $(`#mixer .strip[data-key="${ch.key}"]`);
  if (!strip) { notify(`${ch.name} is hidden by the mixer's filters`); return; }
  strip.scrollIntoView({ block: "nearest", inline: "center" });
  focusStrip(strip);
  strip.dataset.found = "1";
  setTimeout(() => { delete strip.dataset.found; }, 1600);
}
function renderFinder() {
  finderShown = findMatches(finderItems(), $("#finder-text").value);
  finderAt = 0;
  $("#finder-list").innerHTML = finderShown.map((item, i) =>
    `<li role="option" id="finder-${i}" data-i="${i}" aria-selected="${i === 0}"><b>${esc(item.name)}</b><span>${esc(item.kind)}</span></li>`).join("")
    || `<li class="empty">Nothing by that name</li>`;
  $("#finder-text").setAttribute("aria-activedescendant", finderShown.length ? "finder-0" : "");
}
function moveFinder(by) {
  if (!finderShown.length) return;
  finderAt = (finderAt + by + finderShown.length) % finderShown.length;
  $$("#finder-list [data-i]").forEach((li, i) => {
    li.setAttribute("aria-selected", String(i === finderAt));
    if (i === finderAt) li.scrollIntoView({ block: "nearest" });
  });
  $("#finder-text").setAttribute("aria-activedescendant", `finder-${finderAt}`);
}
function wireFinder() {
  const sheet = $("#finder"), text = $("#finder-text");
  const open = () => {
    if (sheet.open || $("dialog[open]")) return;
    text.value = "";
    renderFinder();
    sheet.showModal();
    // On a touch screen the keyboard would cover the list of pages.
    if (!matchMedia("(pointer: coarse)").matches) text.focus();
  };
  const choose = (i) => {
    const item = finderShown[i];
    if (!item) return;
    sheet.close();
    item.go();
  };
  $("#finder-open").addEventListener("click", open);
  $("#tabs-more").addEventListener("click", open);
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
      event.preventDefault();
      open();
    }
  });
  text.addEventListener("input", renderFinder);
  text.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") moveFinder(1);
    else if (event.key === "ArrowUp") moveFinder(-1);
    else if (event.key === "Enter") choose(finderAt);
    else return;
    event.preventDefault();
  });
  sheet.addEventListener("click", (event) => {
    const li = event.target.closest("[data-i]");
    if (li) choose(Number(li.dataset.i));
    else if (event.target === sheet) sheet.close(); // the backdrop
  });
}
