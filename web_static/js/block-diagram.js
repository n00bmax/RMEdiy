/* A block diagram: boxes at places in a grid, and lines between them.
 *
 * It knows nothing about audio. What it draws is a list: nodes {id, c, r, span, label}
 * with c and r as column and row, and wires {a, b} between two of them. What a box says
 * comes with it (says, title, state, level, sides, go, and tone, which is its colour), and the boxes are only built again when
 * the drawing itself has changed. */
const BD_BOX = 46;
const BD_ROW = 62;
const BD_GAP = 32;
const BD_MIN = 108;
const BD_MAX = 360;
/* A box's level is its outline, from the middle of the left end to the middle of the right
 * one: over the top for left, along the bottom for right. */
function diagramOutline(w, h, r) {
  const e = 2.5, m = h / 2, k = Math.min(r, m) - e, half = (y, turn) => `M${e} ${m}V${y > m ? h - e - k : e + k}A${k} ${k} 0 0 ${turn} ${e + k} ${y}H${w - e - k}A${k} ${k} 0 0 ${turn} ${w - e} ${y > m ? h - e - k : e + k}V${m}`;
  return `<svg class="bd-meter" width="${w}" height="${h}" aria-hidden="true">${[half(e, 1), half(h - e, 0)].map((d, i) => `<path d="${d}"/><path class="bd-lit" data-side="${i}" pathLength="100" d="${d}"/>`).join("")}</svg>`;
}
/* Where the boxes are for a given width: {w, gap, x(c), y(r), width}. */
function diagramGrid(cols, room, { min = BD_MIN, max = BD_MAX } = {}) {
  // A wide page gives some of its room to the lines and the rest to the texts.
  const want = Math.max(BD_GAP, Math.min(100, room / cols / 5));
  const w = Math.max(min, Math.min(max, Math.floor((room - want * (cols - 1)) / cols)));
  const gap = cols > 1 ? Math.max(BD_GAP, Math.min(240, Math.floor((room - w * cols) / (cols - 1)))) : BD_GAP;
  return { w, gap, x: (c) => c * (w + gap), y: (r) => r * BD_ROW, width: cols * w + (cols - 1) * gap };
}
const diagramBox = (grid, n) => ({ x: grid.x(n.c), y: grid.y(n.r), w: grid.w, h: ((n.span || 1) - 1) * BD_ROW + BD_BOX });
/* The corners of one line. `at` is where in the gap it turns, from 0 to 1, and `gapOf` the
 * column that gap is in front of. A tall box is met level with the other end. `into`
 * goes up into the bottom of a box, and `under` comes back below everything. */
function diagramLine(grid, from, to, { at = 0.5, gapOf = to.c, into, under } = {}) {
  const a = diagramBox(grid, from), b = diagramBox(grid, to);
  const mid = (box) => box.y + box.h / 2;
  const level = (box, other) => (box.h > BD_BOX ? Math.max(box.y + 14, Math.min(box.y + box.h - 14, mid(other))) : mid(box));
  if (under !== undefined) {
    const y = grid.y(under) + BD_BOX / 2;
    return [[a.x + a.w / 2, a.y + a.h], [a.x + a.w / 2, y], [b.x + b.w / 2, y], [b.x + b.w / 2, b.y + b.h]];
  }
  if (into === "bottom") return [[a.x + a.w, mid(a)], [b.x + b.w * at, mid(a)], [b.x + b.w * at, b.y + b.h]];
  if (from.c === to.c) {
    const x = a.x + a.w / 2;
    return a.y < b.y ? [[x, a.y + a.h], [x, b.y]] : [[x, a.y], [x, b.y + b.h]];
  }
  const left = to.c < from.c;
  const y1 = level(a, b), y2 = level(b, a), x1 = left ? a.x : a.x + a.w, x2 = left ? b.x + b.w : b.x;
  if (Math.abs(y1 - y2) < 1) return [[x1, y1], [x2, y2]];
  const bend = left ? x2 + grid.gap * (1 - at) : grid.x(gapOf) - grid.gap * (1 - at);
  return [[x1, y1], [bend, y1], [bend, y2], [x2, y2]];
}
function diagramArrow(points) {
  const [x, y] = points[points.length - 1], [px, py] = points[points.length - 2];
  const dx = Math.sign(x - px), dy = Math.sign(y - py);
  return `M${x} ${y}l${-7 * dx - 4 * dy} ${-7 * dy - 4 * dx}l${8 * dy} ${8 * dx}z`;
}
/* Puts a diagram into a host and gives back what brings it up to date:
 * draw({ cols, nodes, wires }). */
function mountDiagram(host, name = "Block diagram") {
  let shape = "", nodes = [], boxes = [], lines = [];
  host.classList.add("bd");
  host.addEventListener("click", (event) => {
    const box = event.target.closest(".bd-box");
    if (box && host.contains(box) && !isEmbedded()) nodes[boxes.indexOf(box)]?.go?.();
  });
  return (def) => {
    // clientWidth is rounded up, and half a pixel too much is a scrollbar.
    const grid = diagramGrid(def.cols, Math.max(0, host.clientWidth - 4), def);
    const next = JSON.stringify([grid.w, grid.gap, def.nodes.map((n) => [n.id, n.c, n.r, n.span, n.label, n.kind, n.tone, Boolean(n.go), Boolean(n.cause), n.level !== undefined]), def.wires.map(({ live, ...w }) => w)]);
    nodes = def.nodes;
    if (next !== shape) {
      shape = next;
      const byID = new Map(nodes.map((n) => [n.id, n]));
      const low = Math.max(...nodes.map((n) => grid.y(n.r + (n.span || 1) - 1) + BD_BOX), ...def.wires.map((w) => (w.under === undefined ? 0 : grid.y(w.under) + BD_BOX / 2 + 2)));
      const paths = def.wires.map((w) => {
        const points = diagramLine(grid, byID.get(w.a), byID.get(w.b), w);
        const from = byID.get(w.a), tone = from.kind === "hub" ? byID.get(w.b).tone : from.tone;
        return `<g data-kind="${w.kind || "audio"}" data-tone="${tone || ""}"><path d="M${points.map((p) => p.join(" ")).join("L")}"/><path class="bd-arrow" d="${diagramArrow(points)}"/></g>`;
      }).join("");
      // The cause keeps the focus through a change, since the boxes are made anew.
      const kept = boxes.indexOf(document.activeElement);
      host.innerHTML = `<div class="bd-sheet" role="group" aria-label="${esc(name)}" style="width:${grid.width}px;height:${low}px">`
        + `<svg width="${grid.width}" height="${low}" aria-hidden="true">${paths}</svg>`
        + nodes.map((n) => {
          const b = diagramBox(grid, n), tag = n.go ? "button" : "div";
          return `<${tag}${n.go ? ' type="button"' : ""} class="bd-box" data-kind="${n.kind || "block"}" data-tone="${n.tone || ""}"${n.cause ? ' aria-current="step"' : ""}${n.level === undefined ? "" : ' data-metered="1"'} style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px">`
            + `<b>${esc(n.label)}</b><span></span>${n.level === undefined ? "" : diagramOutline(b.w, b.h, n.kind === "socket" ? BD_BOX / 2 : 4)}</${tag}>`;
        }).join("") + "</div>";
      boxes = $$(".bd-box", host);
      lines = $$("svg g", host);
      if (kept >= 0) boxes[kept]?.focus?.();
    }
    nodes.forEach((n, i) => {
      const box = boxes[i];
      if (!box) return;
      if (box.dataset.state !== n.state) box.dataset.state = n.state || "ok";
      setText($("span", box), n.says || "");
      const title = `${n.label}: ${n.title || n.says || ""}${n.level !== undefined && n.sides ? ". Top: left channels, bottom: right channels" : ""}`;
      if (box.title !== title) box.title = title;
      if (n.level !== undefined) ["--left", "--right"].forEach((name, side) => {
        const level = n.sides ? n.sides[side] : n.level;
        box.style.setProperty(name, level === null ? "0" : meterPercent(level, 60).toFixed(1));
      });
    });
    def.wires.forEach((w, i) => {
      const line = lines[i], live = w.live ? "1" : "0";
      if (!line || line.dataset.live === live) return;
      line.dataset.live = live;
      if (w.live) line.parentNode.append(line);   // on top of the others where they share a way
    });
  };
}
/* A chain too long for its width goes on below, and then from right to left, so that
 * each line goes straight down to the next. Gives every step its column and row. With
 * `beside` set, that step has the one before it at its side and not above it. */
function diagramChain(steps, room, { min = BD_MIN, after = 0, beside = -1 } = {}) {
  const cols = Math.max(2, Math.min(steps.length, Math.floor((room + BD_GAP) / (min + BD_GAP))));
  const skip = beside > 0 && beside % cols === 0 ? 1 : 0;
  const nodes = steps.map((s, i) => {
    const band = Math.floor((i + skip) / cols), at = (i + skip) % cols;
    return { ...s, c: band % 2 ? cols - 1 - at : at, r: band + (band ? after : 0) };
  });
  return { cols, nodes, wires: nodes.slice(1).map((n, i) => ({ a: nodes[i].id, b: n.id })) };
}
