/* Ctrl+K: the search window. What can be found is in finder-items.js and how a
 * word is matched in finder-match.js. */
let finderShown = [];
let finderAt = 0;
let finderAll = [];
const FINDER_RECENT = "rmediy.recent";
const recentlyFound = () => savedChoice(FINDER_RECENT).split("\n").filter(Boolean);
function renderFinder() {
  const text = $("#finder-text").value;
  finderShown = feedItems(text) || findMatches(finderAll, text, { view: state.view, recent: recentlyFound() });
  finderAt = 0;
  $("#finder-list").innerHTML = finderShown.map((item, i) =>
    `<li role="option" id="finder-${i}" data-i="${i}" aria-selected="${i === 0}"><b>${esc(item.name)}</b><span>${item.now ? `<em>${esc(item.now)}</em>` : ""}${esc(item.kind)}</span></li>`).join("")
    || `<li class="empty">Nothing found</li>`;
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
    finderAll = finderItems();
    renderFinder();
    sheet.showModal();
    // On a touch screen the keyboard would cover the list of pages.
    if (!matchMedia("(pointer: coarse)").matches) text.focus();
  };
  const choose = (i) => {
    const item = finderShown[i];
    if (!item) return;
    sheet.close();
    const id = `${item.kind}|${item.name}`;
    saveChoice(FINDER_RECENT, [id, ...recentlyFound().filter((r) => r !== id)].slice(0, 8).join("\n"));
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
