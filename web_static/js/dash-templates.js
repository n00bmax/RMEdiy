/* The layouts a new dashboard can start from, and the sheet that shows them. */
const DASH_TEMPLATES = [
  { name: "Overview", note: "Scope, main out, speakers and active channels", items: DASH_DEFAULT },
  { name: "Surround", note: "A large scope, each speaker and how far apart they are", items: [
    { t: "scope", x: 0, y: 0, w: 6, h: 14 }, { t: "faces", x: 6, y: 0, w: 6, h: 9 }, { t: "balance", x: 6, y: 9, w: 6, h: 5 }] },
  { name: "Main out", note: "One large meter, to read from across the room", items: [
    { t: "main", x: 0, y: 0, w: 12, h: 10 }] },
  { name: "Outputs", note: "Main out over every hardware output", items: [
    { t: "main", x: 0, y: 0, w: 12, h: 4 }, { t: "signal", x: 0, y: 4, w: 12, h: 11, o: { bus: "out" } }] },
  { name: "Inputs and playback", note: "What comes in beside what the computer plays", items: [
    { t: "signal", x: 0, y: 0, w: 6, h: 14, o: { bus: "in" } }, { t: "signal", x: 6, y: 0, w: 6, h: 14, o: { bus: "pb" } }] },
  { name: "Two scopes", note: "What comes in beside what goes out, each with its meters", items: [
    { t: "scope", x: 0, y: 0, w: 6, h: 10, o: { id: "in", src: "in", title: "Inputs" } }, { t: "scope", x: 6, y: 0, w: 6, h: 10, o: { id: "out", src: "out", title: "Outputs" } },
    { t: "faces", x: 0, y: 10, w: 6, h: 4, o: { link: "in" } }, { t: "faces", x: 6, y: 10, w: 6, h: 4, o: { link: "out" } },
    { t: "balance", x: 0, y: 14, w: 6, h: 5, o: { link: "in" } }, { t: "balance", x: 6, y: 14, w: 6, h: 5, o: { link: "out" } }] },
  { name: "Tablet remote", note: "Two volumes, the control room and scenes, sized for fingers", items: [
    { t: "volume", x: 0, y: 0, w: 6, h: 8 }, { t: "volume", x: 6, y: 0, w: 6, h: 8, o: { target: "adi:3" } },
    { t: "room", x: 0, y: 8, w: 6, h: 4 }, { t: "scenes", x: 6, y: 8, w: 6, h: 4 }] },
  { name: "Recording", note: "Inputs in large, the main out, talkback and scenes", items: [
    { t: "signal", x: 0, y: 0, w: 8, h: 14, o: { bus: "in", title: "Inputs" } }, { t: "volume", x: 8, y: 0, w: 4, h: 6 },
    { t: "room", x: 8, y: 6, w: 4, h: 4 }, { t: "scenes", x: 8, y: 10, w: 4, h: 4 }] },
  { name: "Streaming", note: "What the computer plays, the microphones and one volume", items: [
    { t: "signal", x: 0, y: 0, w: 8, h: 7, o: { bus: "pb", title: "Playback" } }, { t: "signal", x: 0, y: 7, w: 8, h: 7, o: { bus: "in", title: "Inputs" } },
    { t: "volume", x: 8, y: 0, w: 4, h: 7 }, { t: "room", x: 8, y: 7, w: 4, h: 4 }, { t: "main", x: 8, y: 11, w: 4, h: 3 }] },
  { name: "Analyser", note: "One channel in full, its balance, and what every channel did", items: [
    { t: "analyser", x: 0, y: 0, w: 8, h: 8 }, { t: "stereo", x: 8, y: 0, w: 4, h: 8 }, { t: "activity", x: 0, y: 8, w: 12, h: 9 }] },
  { name: "Everything at once", note: "Every channel, what they did, and the highest levels", items: [
    { t: "global", x: 0, y: 0, w: 12, h: 6 }, { t: "activity", x: 0, y: 6, w: 8, h: 11 }, { t: "highest", x: 8, y: 6, w: 4, h: 11 }] },
  { name: "Fault finding", note: "Where a signal stops, what is connected, and what each channel did", items: [
    { t: "path", x: 0, y: 0, w: 6, h: 9 }, { t: "equipment", x: 6, y: 0, w: 6, h: 9 }, { t: "activity", x: 0, y: 9, w: 12, h: 8 }] },
  { name: "Loudness", note: "Compare channels, with the spectrum and phase of one", items: [
    { t: "loudness", x: 0, y: 0, w: 12, h: 7 }, { t: "spectrum", x: 0, y: 7, w: 8, h: 8 }, { t: "phase", x: 8, y: 7, w: 4, h: 8 }, { t: "spectrogram", x: 0, y: 15, w: 12, h: 6, o: { minutes: "1" } }] },
  { name: "Look into a sound", note: "Its tones with cursors and zoom, where they were over time, and its phase", items: [
    { t: "curve", x: 0, y: 0, w: 12, h: 9 }, { t: "spectrogram", x: 0, y: 9, w: 8, h: 8, o: { minutes: "1" } }, { t: "phase", x: 8, y: 9, w: 4, h: 8 }] },
  { name: "Equipment", note: "What is connected, what dropped out, and the ADI-2", items: [
    { t: "equipment", x: 0, y: 0, w: 6, h: 9 }, { t: "adi", x: 6, y: 0, w: 6, h: 5 }, { t: "main", x: 6, y: 5, w: 6, h: 4 }] },
  { name: "Home Assistant", note: "Small enough for a webpage card", items: [
    { t: "volume", x: 0, y: 0, w: 6, h: 6 }, { t: "room", x: 6, y: 0, w: 6, h: 3 }, { t: "main", x: 6, y: 3, w: 6, h: 3 }] },
  { name: "Blank", note: "Add elements one at a time", items: [] },
];
/* The layout as small boxes: the grid's own numbers, scaled. */
function dashThumb(items) {
  const rows = Math.max(14, ...items.map((i) => i.y + i.h));
  return `<svg viewBox="0 0 ${DASH_COLS * 10} 70" aria-hidden="true">${items.map((i) => {
    const k = 70 / rows;
    return `<rect x="${i.x * 10 + 1}" y="${(i.y * k + 1).toFixed(1)}" width="${i.w * 10 - 2}" height="${(i.h * k - 2).toFixed(1)}" rx="2"/>`;
  }).join("")}</svg>`;
}
function dashGalleryMarkup() {
  return DASH_TEMPLATES.map((t, i) => `<button type="button" class="dash-template" data-template="${i}">`
    + `${dashThumb(t.items)}<b>${esc(t.name)}</b><span>${esc(t.note)}</span></button>`).join("");
}
function addDashFromTemplate(template) {
  const taken = new Set(dashBoards().map((b) => b.name));
  let name = template.name === "Blank" ? "Dashboard" : template.name;
  for (let n = 2; taken.has(name); n += 1) name = `${template.name === "Blank" ? "Dashboard" : template.name} ${n}`;
  const board = newBoard(name, []);
  board.items = template.items.map(normaliseItem).filter(Boolean);
  dashBoards().push(board);
  state.dashId = board.id;
  saveDash();
  buildBoardBar();
  buildDash();
  invalidateWidths();
  return board;
}
function wireDashTemplates() {
  const sheet = $("#dash-new-sheet");
  $("#dash-new").addEventListener("click", () => {
    $("#dash-gallery").innerHTML = dashGalleryMarkup();
    if (!sheet.open) sheet.showModal();
  });
  $("#dash-gallery").addEventListener("click", (event) => {
    const button = event.target.closest("[data-template]");
    if (!button) return;
    sheet.close();
    const board = addDashFromTemplate(DASH_TEMPLATES[Number(button.dataset.template)]);
    if (!board.items.length) $("#dash-add").click();
  });
  // The menu closes on a choice and on a click anywhere else.
  const more = $("#dash-more");
  document.addEventListener("click", (event) => {
    if (more.open && !event.target.closest("#dash-more summary")) more.open = false;
  });
}
