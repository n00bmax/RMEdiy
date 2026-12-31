/* The vector map of each pictured panel: where its lamps, sockets and screens
 * are. One SVG a panel face, /img/<unit>-front.svg and -back.svg, drawn in the
 * pixels of the photograph, which is its bottom layer: opened in a browser or a
 * drawing program the file shows the map on the picture. Positions and shapes
 * are only there. The rest of the console knows a lamp or a socket by its id. */
const RIG_PORTS = {};
const RIG_PANELS = {};
/* Circles, rectangles and polygons with an id, under the groups "lamps",
 * "sockets" and "screens". Read as text, because the checks have no DOM. */
function readPanelMap(svg) {
  const [, , width, height] = /viewBox="([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg).slice(1).map(Number);
  const plain = (s = "") => s.replace(/&(quot|apos|lt|gt|amp);/g, (_, c) => ({ quot: '"', apos: "'", lt: "<", gt: ">", amp: "&" }[c]));
  const group = (name) => {
    const found = new RegExp(`<g\\b[^>]*\\bid="${name}"[^>]*>([\\s\\S]*?)</g>`).exec(svg);
    return [...(found?.[1] || "").matchAll(/<(circle|rect|polygon)\b([^>]*?)(?:\/>|>\s*(?:<title[^>]*>([^<]*)<\/title>)?)/g)].map(([, tag, text, label]) => {
      const at = Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, plain(v)]));
      return { tag, at, label: plain(label), box: panelBox(tag, at) };
    });
  };
  const placed = ({ at, label, box }) => ({ id: at.id, label, x: box.x / width, y: box.y / height });
  return {
    width, height,
    lamps: group("lamps").map((m) => ({ ...placed(m), tone: m.at["data-tone"], box: { ...m.box, round: m.tag === "circle" } })),
    ports: group("sockets").map((m) => {
      const port = placed(m);
      if (m.tag === "circle") return { ...port, r: m.box.w / width };
      Object.assign(port, { w: m.box.w / width, h: m.box.h / height });
      if (m.box.points) {
        port.clip = `polygon(${m.box.points.map(([x, y]) =>
          `${((x - m.box.x) / m.box.w * 100 + 50).toFixed(1)}% ${((y - m.box.y) / m.box.h * 100 + 50).toFixed(1)}%`).join(", ")})`;
      }
      return port;
    }),
    screens: group("screens").map(({ at, box }) => ({
      ...(at["data-spec"] ? JSON.parse(at["data-spec"]) : {}), draw: at["data-draw"],
      x: (box.x - box.w / 2) / width, y: (box.y - box.h / 2) / height, w: box.w / width, h: box.h / height,
    })),
  };
}
/* The middle and the size of a shape, in the picture's pixels. */
function panelBox(tag, at) {
  if (tag === "circle") return { x: +at.cx, y: +at.cy, w: at.r * 2, h: at.r * 2 };
  if (tag === "rect") return { x: +at.x + at.width / 2, y: +at.y + at.height / 2, w: +at.width, h: +at.height };
  const points = at.points.trim().split(/\s+/).map((p) => p.split(",").map(Number));
  const [xs, ys] = [0, 1].map((i) => points.map((p) => p[i]));
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, points };
}
function usePanelMap(slug, front, back) {
  const [f, b] = [readPanelMap(front), readPanelMap(back)];
  RIG_PANELS[slug] = { width: f.width, height: f.height, lamps: f.lamps, screens: f.screens };
  RIG_PORTS[slug] = [...f.ports.map((p) => ({ ...p, face: "front" })), ...b.ports.map((p) => ({ ...p, face: "back" }))];
}
/* Fetched for the units that are here. True when one was new. */
async function loadPanelMaps(slugs) {
  const wanted = [...new Set(slugs)].filter((slug) => slug && !RIG_PANELS[slug]);
  await Promise.all(wanted.map(async (slug) => {
    const [front, back] = await Promise.all(["front", "back"].map(async (face) => {
      const res = await fetch(`/img/${slug}-${face}.svg`);
      if (!res.ok) throw new Error(`no map of the ${slug} ${face} panel`);
      return res.text();
    }));
    usePanelMap(slug, front, back);
  }));
  return wanted.length > 0;
}
/* The lamps, drawn over the picture in its own pixels, so they stay on their
 * place and in proportion at any size. A lamp that is off draws nothing: the
 * pictures have every lamp unlit (tools/portfind/lamps-off.mjs). */
let lampLayers = 0;
function panelLampsMarkup(slug, lamps, unit) {
  const glow = `glow-${++lampLayers}`;
  const { width, height } = RIG_PANELS[slug];
  const shape = ({ box: b, tone }) => (b.round
    ? `<circle class="rig-glow" cx="${b.x}" cy="${b.y}" r="${b.w}" fill="url(#${glow}-${tone})"/><circle cx="${b.x}" cy="${b.y}" r="${b.w / 2}"/>`
    : `<rect x="${b.x - b.w / 2}" y="${b.y - b.h / 2}" width="${b.w}" height="${b.h}"/>`);
  const glows = ["green", "amber", "red", "blue"].map((tone) => `<radialGradient id="${glow}-${tone}">`
    + [[0.45, 0.5], [0.7, 0.16], [1, 0]].map(([at, much]) => `<stop offset="${at}" stop-opacity="${much}" style="stop-color:var(--lamp-${tone})"/>`).join("")
    + "</radialGradient>").join("");
  return `<svg class="rig-lamp-layer" viewBox="0 0 ${width} ${height}"><defs>${glows}</defs>${lamps.map((l) =>
    `<g class="rig-led" data-slug="${slug}" data-unit="${esc(unit || "")}" data-lamp="${l.id}" data-tone="${l.tone}" data-lit="${l.lit ? 1 : 0}"${l.flash ? ' data-flash="1"' : ""}><title>${esc(l.why)}</title>${shape(l)}</g>`).join("")}</svg>`;
}
