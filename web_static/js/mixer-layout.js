/* Strip order, narrow strips, and fitting three rows to the window. */

/* Strips in the user's order. A channel that is not in it, because it was
 * added since, goes after the one it follows in TotalMix. */
function orderStrips(bus, leaders) {
  const saved = meterOpts.stripOrder?.[bus] || [];
  if (!saved.length) return leaders;
  const byKey = new Map(leaders.map((c) => [c.key, c]));
  return inSavedOrder(saved, [...byKey.keys()]).map((key) => byKey.get(key));
}
/* The keys in the order that was saved. One that is new since goes after the
 * one it follows by default. */
function inSavedOrder(saved, keys) {
  if (!saved.length) return keys;
  const out = saved.filter((key) => keys.includes(key));
  const placed = new Set(out);
  keys.forEach((key, i) => {
    if (placed.has(key)) return;
    out.splice(i ? out.indexOf(keys[i - 1]) + 1 : 0, 0, key);
    placed.add(key);
  });
  return out;
}
const rowStrips = (bus) =>
  orderStrips(bus, stripLeaders(state.channels.filter((c) => c.type === bus)));
function saveStripOrder(bus, keys) {
  meterOpts.stripOrder = { ...meterOpts.stripOrder, [bus]: keys };
  saveMeterOpts();
  buildStrips();
}
/* Put one strip beside another of its row. The whole row's order is worked
 * on, so moving one while a search hides others leaves those in place. */
function moveStrip(bus, key, target, after) {
  const fixed = (meterOpts.pinned || []).includes(key);
  placeStrips(dockKeys().includes(key) ? "dock" : fixed ? "pinned" : "row", [key], target, after);
}
/* Where a dragged strip would land. A place that is empty is not on screen, so the button
 * that opens its list takes the drop instead. */
function dropPlace(x, y, bus, own) {
  const at = document.elementFromPoint?.(x, y);
  const button = at?.closest(`#dock-open, [data-fixed-open="${bus}"]`);
  if (button) return { zone: button.id === "dock-open" ? "dock" : "pinned", host: button };
  const host = at?.closest(`#strips-dock, #pinned-${bus}, #strips-${bus}`) || own;
  return { zone: host.id === "strips-dock" ? "dock" : host.id === `pinned-${bus}` ? "pinned" : "row", host };
}
/* One place left or right among the strips on screen. */
function nudgeStrip(ch, by) {
  const seen = isDocked(ch) ? dockedChannels() : orderStrips(ch.type, stripLeaders(visibleChannels(ch.type))).filter((c) => !isDocked(c));
  const target = seen[seen.findIndex((c) => c.key === ch.key) + by];
  if (target) moveStrip(ch.type, ch.key, target.key, by > 0);
}
/* Drag a strip by its name. A short movement is still a click, so choosing a
 * submix and double-clicking to rename work as before. Touch is left to
 * scroll the row; the channel panel has buttons that do the same. */
let movingStrip = false;
/* `reorder` is for a card with channels of its own: they stay in it, and it keeps the order. */
function wireStripMove(host, reorder) {
  host.addEventListener("pointerdown", (event) => {
    const head = event.target.closest(".strip-head");
    if (!head || event.button !== 0 || event.pointerType === "touch") return;
    if (event.target.closest("input, button")) return;
    const root = head.closest(".strip");
    const own = root.closest(".strips");
    const { key, bus } = root.dataset;
    const startX = event.clientX;
    let mark = null, after = false, place = null;
    const clear = () => {
      if (mark) delete mark.dataset.drop;
      if (place) delete place.host.dataset.dropPlace;
      mark = place = null;
    };
    const move = (e) => {
      if (!movingStrip) {
        if (Math.abs(e.clientX - startX) < 6) return;
        movingStrip = true;
        root.dataset.moving = "1";
      }
      e.preventDefault();
      clear();
      place = reorder ? { zone: "card", host: own } : dropPlace(e.clientX, e.clientY, bus, own);
      const scroller = place.host;
      if (scroller !== own) scroller.dataset.dropPlace = "1";
      const box = scroller.getBoundingClientRect();
      if (e.clientX < box.left + 40) scroller.scrollLeft -= 24;
      if (e.clientX > box.right - 40) scroller.scrollLeft += 24;
      const over = [...scroller.querySelectorAll(".strip")].find((el) => {
        const r = el.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right;
      });
      if (!over || over === root) return;
      const r = over.getBoundingClientRect();
      after = e.clientX > r.left + r.width / 2;
      mark = over;
      mark.dataset.drop = after ? "after" : "before";
    };
    const end = (e) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", escape);
      if (!movingStrip) return;
      const target = mark?.dataset.key, landed = e.type === "pointerup" ? place : null;
      clear();
      movingStrip = false;
      delete root.dataset.moving;
      if (e.type === "pointerup") {
        // The click that ends a drag must not also choose a submix.
        const swallow = (c) => { c.stopPropagation(); c.preventDefault(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      }
      if (reorder) { if (landed && target && target !== key) reorder(key, target, after); return; }
      // Selected channels move together. Only the block takes channels of every row.
      const moved = channelsMeant(state.channelsByKey.get(key)).filter((ch) => landed?.zone === "dock" || ch.type === bus).map((ch) => ch.key);
      if (landed && !moved.includes(target) && (target || landed.host !== own)) placeStrips(landed.zone, moved, target, after);
      else buildStrips();
    };
    const escape = (e) => { if (e.key === "Escape") end(e); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", escape);
  });
}
/* Faders and pan knobs move on a drag, never on a click.
 *
 * A range input jumps to wherever you press. On a 30px knob that means a
 * stray click anywhere on it throws the pan hard one way, and on a fader
 * it slams the level to wherever the pointer happened to land - both of
 * them a write to the desk from a gesture nobody meant as one. It is the
 * kind of accident that is only noticed later, by ear.
 *
 * TotalMix does not work that way: a fader and a knob move when you grab
 * and drag them, and a click on either does nothing. This is that, done by
 * swallowing the pointerdown - which is what performs the jump - and
 * driving the value from the movement instead, relative to where the drag
 * started. Everything downstream is unchanged: the same input event goes
 * out, so the same handler writes it.
 *
 * The wheel is deliberately not wired as an alternative. The rows scroll,
 * and a control that eats the wheel inside a scroller is a page that stops
 * scrolling wherever the pointer happens to rest.
 *
 * The keyboard still works, because the input is still an input: tab to it
 * and the arrow keys step it, which is also the only way to set an exact
 * value now and is why the control was never replaced with a bare div. */
/* Narrow is an attribute on the strip, not a second strip renderer.
 *
 * The temptation is to build a stripped-down markup for it, which is how
 * two strip implementations come to disagree about what a mute button
 * does. There is one stripMarkup; narrow hides what does not fit and
 * rotates the name, and every handler, every meter key and every node
 * cache carries over untouched.
 *
 * It is a choice per strip, as in TotalMix: the - and + at the foot of a
 * strip. The button in a row's header sets the whole row and drops that
 * row's exceptions, so pressing it always does what it says. */
function stripIsNarrow(ch) {
  const own = meterOpts.stripWidths[ch.key];
  if (own === "wide") return false;
  if (own === "narrow") return true;
  return narrowByDefault(ch);
}
/* The control room block has a width of its own. */
const narrowByDefault = (ch) => (isDocked(ch) ? meterOpts.dockNarrow : (meterOpts.narrowRows || []).includes(ch.type));
function setRowNarrow(bus, narrow) {
  const rows = new Set(meterOpts.narrowRows || []);
  if (narrow) rows.add(bus); else rows.delete(bus);
  meterOpts.narrowRows = [...rows];
  meterOpts.stripWidths = Object.fromEntries(Object.entries(meterOpts.stripWidths)
    .filter(([key]) => state.channelsByKey.get(key)?.type !== bus || dockKeys().includes(key)));
  saveMeterOpts();
  applyRowWidths();
}
function toggleStripWidth(key) {
  const ch = state.channelsByKey.get(key);
  if (!ch) return;
  setStripNarrow(ch, !stripIsNarrow(ch));
  saveMeterOpts();
  applyRowWidths();
}
function setStripNarrow(ch, narrow) {
  const key = ch.key;
  const widths = { ...meterOpts.stripWidths };
  if (narrow === narrowByDefault(ch)) delete widths[key];
  else widths[key] = narrow ? "narrow" : "wide";
  meterOpts.stripWidths = widths;
}
function stripWidthLabel(ch, narrow) {
  return `${narrow ? "Widen" : "Narrow"} ${ch.name}`;
}
/* The strips fill the page rather than being a fixed height.
 *
 * --strip-body-h was a constant, so the mixer was whatever tall it
 * happened to be: on a short window the three rows ran off the bottom
 * and the page scrolled, and on a tall one most of the screen was
 * empty below them. Both are wrong for the same reason - the fader
 * travel and the meter height are the two things worth spending
 * vertical space on, and how much there is to spend is a property of
 * the window, not of the stylesheet.
 *
 * So the body is measured: take what is left under the rows' own
 * chrome, divide it between the rows that are open, and subtract the
 * fixed parts of a strip. A folded row builds no strips and takes only
 * its header, so folding one gives its height to the others.
 *
 * Clamped at both ends. Below about 110px a fader cannot be placed by
 * hand and the printed scale collides with itself; above 420 the strip
 * is mostly empty slot, and the meter stops being readable as a shape
 * because the eye has to travel too far to compare two of them. */
const STRIP_W = 94;
const STRIP_BODY_MIN = 80;
const STRIP_BODY_MAX = 420;
/* A row with pinned strips or the control room has less room for the others, so it has a
 * strip width of its own: the fixed ones and as many whole others as fit beside them. */
function fitPinnedRow(line) {
  line.style.removeProperty("--strip-w");
  const parts = [...line.querySelectorAll(":is(.strips--pinned, .strips--dock):not([hidden])")];
  const wide = parts.flatMap((part) => [...part.querySelectorAll(".strip:not([data-narrow='1'])")]), own = wide.length;
  if (!parts.length || parts.some((part) => part.scrollWidth > part.clientWidth + 1)) return;
  const strip = own ? wide[0].getBoundingClientRect().width : 0;
  // What the pinned part takes besides its full-width strips, margin included.
  const fixed = parts.reduce((sum, part) => {
    const css = getComputedStyle(part);
    return sum + part.getBoundingClientRect().width + (parseFloat(css.marginRight) || 0) + (parseFloat(css.marginLeft) || 0);
  }, 0) - own * strip;
  const room = line.clientWidth - fixed + 3;
  const others = Math.floor((room - own * STRIP_W) / (STRIP_W + 3));
  if (others > 0) line.style.setProperty("--strip-w", `${((room - 3 * others) / (own + others)).toFixed(3)}px`);
}
/* As many whole strips as a row holds, so the last one is not cut. The full line is
 * measured: a row with fixed channels gets a width of its own. */
function fitStripWidths(host) {
  const wide = host.querySelector(".strips-line")?.clientWidth || 0;
  const count = Math.floor((wide + 3) / (STRIP_W + 3));
  if (count > 0) {
    document.documentElement.style.setProperty("--strip-w", `${((wide + 3) / count - 3).toFixed(3)}px`);
  }
  host.querySelectorAll(".strips-line").forEach(fitPinnedRow);
}
function fitMixerHeight() {
  const host = $("#mix-rows");
  if (!host || state.view !== "mixer") return;
  if (window.innerWidth <= 760) {
    // The rail is under the rows here and the page scrolls anyway.
    document.documentElement.style.setProperty("--strip-body-h", "190px");
    host.dataset.short = "0";
    host.dataset.compact = "0";
    invalidateWidths();
    return;
  }
  const open = MIX_ROWS
    .map((row) => document.querySelector(`.mix-row[data-bus="${row.bus}"]`))
    .filter((el) => el && !el.hidden);
  const live = open.filter((el) => el.dataset.folded !== "1").length;
  if (!live) return;
  /* Nothing to measure against until the strips are actually in the
     rows. Three empty rows are about a hundred pixels of headers, which
     is tall enough to pass a bare height check and short enough to
     conclude that every strip can have the maximum. */
  if (!host.querySelector(".strip")) return;
  fitStripWidths(host);
  if (host.getBoundingClientRect().height < 20) return;

  /* Converge on the height rather than compute it.
   *
   * Two earlier versions tried to work out what is *not* strip body -
   * row padding and borders, headers, the horizontal scrollbars, the
   * gaps - and add it up. The first came out 21px short across three
   * rows; the second subtracted it from a block that had not finished
   * laying out and slammed into the clamp. Both are the same mistake:
   * modelling a layout the browser has already measured.
   *
   * So: set a height, ask where the bottom landed, and correct by the
   * miss divided between the live rows. Three passes is more than
   * enough - the relationship is linear, so pass two is usually exact
   * and pass three only confirms it. Each pass forces a synchronous
   * reflow, which is why this runs on resize, rebuild and view switch
   * and never from the paint loop. */
  /* The one thing measured is where the rows end against where the window
     does, less the page's own padding under them. Page overflow was used
     before and is not the same question: the rail adds to it too, and every
     call then settled on a different height. */
  const rail = $("#mix-rail");
  if (rail) rail.style.maxHeight = "0px";
  const below = parseFloat(getComputedStyle(host.closest("main") || host).paddingBottom) || 0;
  host.dataset.compact = "0";
  for (let pass = 0; pass < 8; pass += 1) {
    const now = parseFloat(getComputedStyle(document.documentElement)
      .getPropertyValue("--strip-body-h")) || 248;
    const bottom = host.getBoundingClientRect().bottom + (window.scrollY || 0);
    const spare = Math.floor((window.innerHeight - below - 1 - bottom) / live);
    const next = Math.max(STRIP_BODY_MIN, Math.min(STRIP_BODY_MAX, Math.round(now) + spare));
    if (next === now) {
      // At the shortest fader and still too tall: give up the peak numbers.
      if (spare < 0 && host.dataset.compact !== "1") { host.dataset.compact = "1"; continue; }
      break;
    }
    document.documentElement.style.setProperty("--strip-body-h", `${next}px`);
  }

  /* The rail is capped at the rows' height and scrolls inside itself.
     It holds the toolbar, the FX rack, the snapshots, the groups and
     the control room, which together are taller than the window on any
     desk that publishes all of them - so without this the rail, not
     the strips, is what makes the page scroll, and shrinking the
     strips to fit would never have helped. */
  const travel = parseFloat(getComputedStyle(document.documentElement)
    .getPropertyValue("--strip-body-h"));
  host.dataset.short = travel < 150 ? "1" : "0";
  if (rail) rail.style.maxHeight = `${Math.round(host.getBoundingClientRect().height)}px`;

  invalidateWidths();
}
function applyRowWidths() {
  const rows = new Set(meterOpts.narrowRows || []);
  MIX_ROWS.forEach((row) => {
    const section = document.querySelector(`.mix-row[data-bus="${row.bus}"]`);
    if (!section) return;
    const narrow = rows.has(row.bus);
    section.dataset.narrow = narrow ? "1" : "0";
    const button = section.querySelector("[data-narrow-row]");
    if (button) {
      button.dataset.on = narrow ? "1" : "0";
      button.title = narrow ? "Widen every channel in this row" : "Narrow every channel in this row";
      setPressed(button, narrow);
    }
  });
  const dock = $("#dock-narrow");
  if (dock) {
    dock.dataset.on = meterOpts.dockNarrow ? "1" : "0";
    dock.title = `${meterOpts.dockNarrow ? "Widen" : "Narrow"} the control room only`;
    setPressed(dock, meterOpts.dockNarrow);
  }
  dropLanes();
  for (const [key, nodes] of stripNodes) {
    const ch = state.channelsByKey.get(key);
    if (!ch) continue;
    const narrow = stripIsNarrow(ch);
    nodes.root.dataset.narrow = narrow ? "1" : "0";
    nodes.narrow = narrow;
    if (nodes.width) {
      setText(nodes.width, narrow ? "+" : "\u2212");
      nodes.width.title = stripWidthLabel(ch, narrow);
      nodes.width.setAttribute("aria-label", nodes.width.title);
    }
  }
  if (stripNodes.size && state.view === "mixer" && window.innerWidth > 760) fitStripWidths($("#mix-rows"));
}
