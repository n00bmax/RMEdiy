/* Help on hover: while it is on, resting on a part of the page says what it is, with
 * the page of RME's manual. The controls keep working. The texts are in help-texts.js.
 *
 * On a touch screen a tap explains instead of pressing, since there is no resting. */
const HELP_WAIT = 250;
let helpOn = false;
let helpFor = null;    // the element that is explained now
let helpTimer = 0;
let helpTitles = [];   // elements whose own tooltip is put away meanwhile

const adiHelpName = (name) => name.replace(/^Band \d /, "Band ").replace(/^(Trim Gain) (Left|Right)$/, "$1")
  .replace(/^Mute Line vs\..*/, "Mute Line").replace(/^.*\bKey\b.*$/, "Key");
const adiHelpModel = () => ({ 0x71: "dac", 0x73: "se" }[state.status?.adi?.id] || "pro");
function helpForSetting(name) {
  const [text, pro, dac, se] = HELP_ADI[adiHelpName(name)] || [];
  if (!text) return null;
  const model = adiHelpModel();
  return { title: name, text, manual: model, place: { pro, dac, se }[model] ? HELP_PLACES[model][adiHelpName(name)] : null };
}
function helpForAddress(address) {
  const found = HELP_ADDRESSES.find(([is]) => is.test(address));
  return found ? { title: found[1], text: found[2], manual: "ufx", place: HELP_PLACES.ufx[found[3]] } : null;
}
function helpForPart(el) {
  const { ctl, knob, setting } = el.dataset || {};
  const known = setting ? helpForSetting(setting) : ctl || knob ? helpForAddress(ctl || knob) : null;
  if (known) return known;
  const part = HELP_PARTS.find(([is]) => el.matches(is));
  return part ? { title: part[1], text: part[2], manual: "ufx", place: HELP_PLACES.ufx[part[3]] } : null;
}
/* The innermost part around an element that there is a text for. The name beside a
 * control counts as the control. */
function helpAt(target) {
  for (let el = target?.closest ? target : null; el && el !== document.body; el = el.parentElement) {
    const found = helpForPart(el);
    if (found) return { el, ...found };
    if (el.matches("label, .dev-field")) {
      const inside = el.querySelector("[data-ctl], [data-knob], input[id], select[id]");
      const its = inside && helpForPart(inside);
      if (its) return { el, ...its };
    }
  }
  return null;
}

/* Chrome and Edge go to the words after :~:text= and mark them, and Firefox does it with a
 * search. Others open the page. */
function helpLink(file, [page, , words]) {
  const exact = encodeURIComponent(words).replace(/-/g, "%2D");
  const mark = /Firefox\//.test(navigator.userAgent || "") ? `&search=${exact}&phrase=true` : `:~:text=${exact}`;
  return `https://rme-audio.de/downloads/${file}.pdf#page=${page}${mark}`;
}
function helpCardHTML({ title, text, manual, place }) {
  const [name, file] = HELP_MANUALS[manual];
  return `<h3>${esc(title)}</h3><p>${esc(text)}</p>`
    + (place ? `<a href="${esc(helpLink(file, place))}" target="_blank" rel="noopener noreferrer">${esc(name)}, page ${place[0]}<small>${esc(place[1])}</small></a>` : "");
}
/* Beside the part, on the side with room, so that the part stays in view. */
function placeHelp(card, el) {
  const at = el.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, gap = 8;
  let left = at.right + gap, top = at.top;
  if (left + w > window.innerWidth - gap) left = at.left - w - gap;
  if (left < gap) {
    left = clamp(at.left, gap, Math.max(gap, window.innerWidth - w - gap));
    top = at.bottom + gap + h > window.innerHeight ? at.top - h - gap : at.bottom + gap;
  }
  card.style.left = `${left}px`;
  card.style.top = `${clamp(top, gap, Math.max(gap, window.innerHeight - h - gap))}px`;
}
/* The browser's own tooltip would lie over the card. */
function putTitlesAway(target) {
  for (let el = target; el && el !== document.body; el = el.parentElement) {
    if (!el.getAttribute?.("title")) continue;
    helpTitles.push([el, el.getAttribute("title")]);
    el.removeAttribute("title");
  }
}
function hideHelp() {
  clearTimeout(helpTimer);
  helpFor?.classList.remove("is-helped");
  helpFor = null;
  for (const [el, title] of helpTitles) if (!el.getAttribute("title")) el.setAttribute("title", title);
  helpTitles = [];
  const card = $("#help-card");
  if (card.matches(":popover-open")) card.hidePopover();
}
function showHelp(found, target) {
  if (found.el === helpFor) return;
  hideHelp();
  if (!found.el.isConnected) return;
  const card = $("#help-card");
  // Outside an open window the card could be seen but not reached.
  const home = found.el.closest("dialog[open]") || document.body;
  if (card.parentElement !== home) home.append(card);
  card.innerHTML = helpCardHTML(found);
  card.showPopover();
  placeHelp(card, found.el);
  helpFor = found.el;
  helpFor.classList.add("is-helped");
  putTitlesAway(target);
}
function setHelp(on) {
  helpOn = on;
  const button = $("#help-toggle");
  setPressed(button, on);
  button.classList.toggle("is-on", on);
  button.title = on ? "Help is on. Press to switch it off (H)" : "Help: explains what you point at (H)";
  document.documentElement.dataset.help = on ? "1" : "0";
  if (!on) { hideHelp(); return; }
  notify("Help is on. Rest on any part of the page to see what it does. Press H to switch it off.");
}

function wireHelp() {
  const card = $("#help-card");
  $("#help-toggle").addEventListener("click", () => setHelp(!helpOn));
  document.addEventListener("pointerover", (event) => {
    if (!helpOn || event.pointerType === "touch") return;
    clearTimeout(helpTimer);
    // On the way to the card, and on it, the card stays.
    if (card.contains(event.target)) return;
    const found = helpAt(event.target);
    helpTimer = setTimeout(() => (found ? showHelp(found, event.target) : hideHelp()), HELP_WAIT);
  });
  document.addEventListener("focusin", (event) => {
    if (!helpOn || card.contains(event.target) || !event.target.matches(":focus-visible")) return;
    const found = helpAt(event.target);
    if (found) showHelp(found, event.target);
  });
  document.addEventListener("click", (event) => {
    if (!helpOn || event.pointerType !== "touch" || card.contains(event.target)) return;
    const found = helpAt(event.target);
    if (!found) { hideHelp(); return; }
    event.preventDefault();
    event.stopPropagation();
    showHelp(found, event.target);
  }, true);
  // Once something is moved, its place and its reading are what count.
  document.addEventListener("scroll", (event) => { if (helpFor && !card.contains(event.target)) hideHelp(); }, true);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && helpFor) hideHelp(); });
}
