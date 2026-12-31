/* A dashboard is a named list of placed cards. Here are the grid they are packed on, and how boards are
 * saved, loaded and linked. Nothing here draws. */

const DASH_DEFAULT = [
  { t: "scope", x: 0, y: 0, w: 4, h: 9 },
  { t: "main", x: 4, y: 0, w: 8, h: 3 },
  { t: "faces", x: 4, y: 3, w: 8, h: 6 },
  { t: "signal", x: 0, y: 9, w: 12, h: 7 },
];
const DASH_COLS = 12;
const DASH_ROW = 42;   // px per row unit
const DASH_GAP = 10;
function dashItem(type, over = {}) {
  const spec = DASH_ELEMENTS[type] || {};
  return {
    t: type,
    x: over.x ?? 0,
    y: over.y ?? DASH_UNPLACED,   // the packer flows it into the first gap
    w: over.w ?? spec.w ?? 4,
    h: over.h ?? spec.h ?? 5,
    o: over.o ?? { ...spec.o },
  };
}
function dashOverlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
/* Resolve overlaps and pull everything upwards, which is what kills the
 * gaps. The old dash was a flow grid: a short card beside a tall one left
 * the rest of that row empty, and no amount of reordering fixed it because
 * the row is as tall as its tallest member. With explicit rows a card can
 * sit under a short neighbour instead.
 *
 * Reading order is the tie-break, so a freshly added card lands at the
 * bottom and nothing jumps when two cards claim the same cell. */
const DASH_UNPLACED = 9999;
function dashPack(items) {
  const order = items.map((it, i) => ({ it, i }))
    .sort((a, b) => a.it.y - b.it.y || a.it.x - b.it.x || a.i - b.i);
  const placed = [];
  const free = (it, x, y) => !placed.some((p) => dashOverlaps(p, { ...it, x, y }));
  for (const { it } of order) {
    it.w = Math.min(DASH_COLS, it.w);
    if (it.y >= DASH_UNPLACED) {
      /* A card with no position of its own - one just added, or a board
       * saved before the grid had positions - flows left to right and wraps,
       * which is what reading order means on a grid. Keeping its x at 0 and
       * only searching downwards put every such card in one column, so a
       * fresh board was a single tall stack. */
      let done = false;
      for (let y = 0; !done; y++) {
        for (let x = 0; x <= DASH_COLS - it.w; x++) {
          if (free(it, x, y)) { it.x = x; it.y = y; done = true; break; }
        }
      }
    } else {
      it.x = Math.max(0, Math.min(DASH_COLS - it.w, it.x));
      let y = Math.max(0, it.y);
      while (!free(it, it.x, y)) y++;
      while (y > 0 && free(it, it.x, y - 1)) y--;
      it.y = y;
    }
    placed.push(it);
  }
  return items;
}
function normaliseItem(raw) {
  if (typeof raw === "string") return DASH_ELEMENTS[raw] ? dashItem(raw) : null;
  if (!raw || !DASH_ELEMENTS[raw.t]) return null;
  const clamp = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
  };
  const spec = DASH_ELEMENTS[raw.t];
  // A board saved before the grid had positions carries w on the old six
  // column scale and an h that never meant anything, so double the one and
  // take the element's own row count for the other. Without x it is placed
  // by the packer in reading order, which is how it used to be drawn.
  /* A legacy board is one saved on the old six-column scale, and the only
   * honest marker of that is a width that cannot be a twelve-column one.
   * Testing for "no x and no y" also caught every hand-written ?dash= link
   * and every item built by hand, and doubled its width: 6 became 12 and 4
   * became 8, so a card asked for half the grid took all of it. Six columns
   * was the whole grid then, so w <= 6 with no position is the real signal,
   * and anything wider than that was already a twelve-column board. */
  const legacy = raw.x === undefined && raw.y === undefined
    && Number(raw.w) > 0 && Number(raw.w) <= 6 && raw.h === undefined;
  return {
    t: raw.t,
    x: clamp(raw.x, 0, DASH_COLS - 1, 0),
    // The ceiling has to be the sentinel itself. normaliseItem runs twice -
    // once in loadDash and again in dashLayout - and with a ceiling of 999
    // the second pass turned "not placed yet" into row 999, which reads as
    // a real position, so every card packed up column 0 in one tall stack.
    y: clamp(raw.y, 0, DASH_UNPLACED, DASH_UNPLACED),
    w: clamp(legacy ? Number(raw.w) * 2 : raw.w, 1, DASH_COLS, spec.w ?? 4),
    h: clamp(legacy ? spec.h : raw.h, 1, 40, spec.h ?? 5),
    o: raw.o && typeof raw.o === "object" ? { ...raw.o } : {},
  };
}
function newBoard(name, items) {
  return {
    id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: name || "Dashboard",
    items: (items || DASH_DEFAULT).map(normaliseItem).filter(Boolean),
  };
}
function dashBoards() {
  if (!Array.isArray(state.dashBoards) || !state.dashBoards.length) {
    state.dashBoards = [newBoard("Overview")];
    state.dashId = state.dashBoards[0].id;
  }
  return state.dashBoards;
}
/* The Overview has cards of its own below the monitor control. They are one more board,
 * kept with the others but not listed among them. */
const onOverview = () => state.view === "overview";
const dashHost = () => $(onOverview() ? "#over-cards" : "#dash-grid");
function dashBoard() {
  if (onOverview()) return state.overBoard ??= { id: "overview", name: "Overview", items: [] };
  const list = dashBoards();
  return list.find((b) => b.id === state.dashId) || list[0];
}
/* The layout of the board on screen. null items are dropped rather than
 * rendered as a hole: an element removed from a later build would otherwise
 * take the whole page down on the first paint. */
function dashLayout() {
  return dashPack((dashBoard().items || []).map(normaliseItem).filter(Boolean));
}
function saveDash() {
  // An embedded page shows the board of its link and has none of its own.
  if (isEmbedded()) return;
  try {
    localStorage.setItem("rmediy.dashboards",
      JSON.stringify({ active: state.dashId, list: dashBoards(), overview: state.overBoard?.items }));
  } catch { /* private mode */ }
  /* A layout arriving in the URL is a starting point, not a permanent one.
   * Leaving ?panels= in the address bar meant the next reload read it again
   * and silently threw away whatever had been chosen since. */
  try {
    const url = new URL(location.href);
    if (url.searchParams.has("panels") || url.searchParams.has("dash")) {
      url.searchParams.delete("panels");
      url.searchParams.delete("dash");
      history.replaceState(null, "", url.toString());
    }
  } catch { /* no URL support */ }
}
/* The board of a link, beside the ones this browser has. Alone in the list, the
 * first change to it would have saved over all of them. */
function openLinkedBoard(made) {
  readSavedBoards();
  const own = state.dashBoards || [], same = (b) => b.name === made.name && JSON.stringify(b.items) === JSON.stringify(made.items);
  const known = own.find(same);
  state.dashBoards = known ? own : [...own, made];
  state.dashId = (known || made).id;
}
const isEmbedded = () => document.body.dataset.embed === "1";
function loadDash() {
  /* ?dash= carries a whole board, ?panels= the old comma list. A link has
   * to win over local storage or a shared dashboard would open as whatever
   * the person who clicked it happens to have saved. */
  try {
    const q = new URLSearchParams(location.search);
    const packed = q.get("dash");
    if (packed) {
      const board = JSON.parse(decodeURIComponent(packed));
      const items = (board.items || []).map(normaliseItem).filter(Boolean);
      if (items.length || board.name) {
        const made = newBoard(board.name || "Shared", []);
        made.items = items;
        openLinkedBoard(made);
        return;
      }
    }
    const panels = q.get("panels");
    if (panels !== null) {
      openLinkedBoard(newBoard("Shared", panels.split(",").filter(Boolean)));
      return;
    }
  } catch { /* a malformed link falls through to storage */ }
  readSavedBoards();
}
function readSavedBoards() {
  try {
    const saved = JSON.parse(localStorage.getItem("rmediy.dashboards") || "null");
    state.overBoard = { id: "overview", name: "Overview", items: (saved?.overview || []).map(normaliseItem).filter(Boolean) };
    if (saved && Array.isArray(saved.list) && saved.list.length) {
      state.dashBoards = saved.list.map((b) => ({
        id: b.id || newBoard().id,
        name: b.name || "Dashboard",
        items: (b.items || []).map(normaliseItem).filter(Boolean),
      }));
      state.dashId = saved.active || state.dashBoards[0].id;
      return;
    }
    // The single-board form this replaced, so an existing dash is kept.
    const old = JSON.parse(localStorage.getItem("rmediy.dash") || "null");
    if (Array.isArray(old)) {
      const made = newBoard("Overview", old);
      state.dashBoards = [made];
      state.dashId = made.id;
      return;
    }
  } catch { /* unreadable storage */ }
  state.dashBoards = null;   // null = never chosen, so the default applies
  state.dashId = null;
}
/* The link carries the board, not a reference to it: a dashboard id means
 * nothing in somebody else's browser, and a shared page that silently
 * opened as the reader's own layout would be worse than no link at all. */
function dashLink(embed = false) {
  const board = dashBoard();
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set("dash", encodeURIComponent(JSON.stringify({
    name: board.name, items: dashLayout(),
  })));
  if (embed) url.searchParams.set("embed", "1");
  url.hash = "#dash";
  return url.toString();
}
