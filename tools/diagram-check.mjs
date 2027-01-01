/* Are the block diagrams drawn right, for every unit that has one?
 *
 * Most of the units are not here to look at, so this draws each one and measures it: a
 * line that ends nowhere, a line through a box, two boxes in one place, or a socket
 * that is not on the unit's own picture.
 *
 *   node tools/diagram-check.mjs
 */
import { readFileSync } from "node:fs";
import { makeSandbox, sandboxFailures as failures } from "./lib/sandbox.mjs";

const { app } = makeSandbox(["state", "usePanelMap", "RIG_PHOTOS", "RIG_PORTS", "UNIT_DIAGRAMS", "unitDiagram", "diagramPlan", "lightDiagram",
  "diagramSides", "diagramSource", "diagramGrid", "diagramBox", "diagramLine", "diagramChain", "pathDiagram", "diagramTotalMix"]);
const fail = (text) => failures.push(text);
const mapOf = (slug, face) => readFileSync(new URL(`../web_static/img/${slug}-${face}.svg`, import.meta.url), "utf8");
for (const { slug } of app.RIG_PHOTOS) app.usePanelMap(slug, mapOf(slug, "front"), mapOf(slug, "back"));

/* Every box and line of one drawing. */
function measure(name, def, room) {
  const grid = app.diagramGrid(def.cols, room, def), byID = new Map(def.nodes.map((n) => [n.id, n]));
  const boxes = def.nodes.map((n) => ({ id: n.id, ...app.diagramBox(grid, n) }));
  if (byID.size !== def.nodes.length) fail(`${name}: two boxes have the same id`);
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) {
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) fail(`${name}: ${a.id} lies on ${b.id}`);
    }
  }
  for (const w of def.wires) {
    if (!byID.has(w.a) || !byID.has(w.b)) { fail(`${name}: the line ${w.a} to ${w.b} ends nowhere`); continue; }
    const points = app.diagramLine(grid, byID.get(w.a), byID.get(w.b), w);
    points.slice(1).forEach(([x2, y2], i) => {
      const [x1, y1] = points[i];
      for (const box of boxes) {
        if (box.id === w.a || box.id === w.b) continue;
        if (Math.max(x1, x2) > box.x && Math.min(x1, x2) < box.x + box.w && Math.max(y1, y2) > box.y && Math.min(y1, y2) < box.y + box.h) {
          fail(`${name} at ${room}px: the line ${w.a} to ${w.b} runs through ${box.id}`);
        }
      }
    });
  }
}

const device = (slug) => {
  const of = app.RIG_PHOTOS.find((p) => p.slug === slug)?.of || { adi24: "ADI-2/4 Pro SE", ucx2: "Fireface UCX II" }[slug];
  return { id: `test-${slug}`, name: of, model: of, online: true, kind: slug.startsWith("adi2") ? "adi2" : /^(uf|uc|ff)/.test(slug) ? "totalmix" : "madi" };
};
let drawn = 0;
for (const [slug, kind] of Object.entries(app.UNIT_DIAGRAMS)) {
  const unit = device(slug);
  app.state.devices = [unit];
  for (const mode of kind.modes || [""]) {
    const p = app.diagramPlan(unit), name = `${slug} ${mode}`.trim();
    kind.draw(p, mode);
    app.lightDiagram(p);
    const def = { cols: Math.max(...p.nodes.map((n) => n.c)) + 1, nodes: p.nodes, wires: p.wires };
    for (const room of [360, 900, 1500, 2400]) measure(name, def, room);
    const known = new Set((app.RIG_PORTS[slug] || []).map((port) => port.id));
    if (app.unitDiagram(unit) !== kind) fail(`${name}: the unit is not recognised by its name`);
    const source = app.diagramSource(kind, mode || "");
    if (!/href="https:\/\/rme-audio\.de\/downloads\/\w+\.pdf#page=\d+"/.test(source)) fail(`${name}: no link to the manual: ${source}`);
    for (const n of p.nodes) {
      if (!n.says && n.state === "unknown") fail(`${name}: ${n.id} neither says something nor that it is not reported`);
      if (n.ports && !n.ports.length && known.size) fail(`${name}: ${n.id} has no socket`);
      for (const id of n.ports || []) if (!known.has(id)) fail(`${name}: ${id} is not on the unit's picture`);
    }
    // Every socket of the unit is somewhere in the drawing, except those that carry no sound.
    if (mode !== "TotalMix") {
      const has = new Set(p.nodes.flatMap((n) => n.ports || []));
      for (const id of known) if (!has.has(id) && !/^(power|com|remote|word-term|midi-|dsub-|adat-sync-in)/.test(id)) fail(`${name}: the socket ${id} is missing`);
    }
    if (p.wires.some((w) => w.live) && !p.nodes.some((n) => n.kind === "socket" && n.state === "live")) fail(`${name}: a line is lit and no socket carries anything`);
    drawn += 1;
  }
}
const other = { id: "x", name: "MADIface XT", model: "MADIface XT", kind: "totalmix", online: true };
if (app.unitDiagram(other)?.draw !== app.diagramTotalMix) fail("an interface without a drawing of its own does not get TotalMix's");
if (app.unitDiagram({ id: "n", name: "12Mic", kind: "network" })) fail("a unit without a drawing got one");

// Lit only from a source that carries something to one that does.
const light = (from, to) => {
  const p = { quiet: new Set(), nodes: [{ id: "a", kind: "socket", state: from }, { id: "m", state: "live" }, { id: "b", kind: "socket", state: to }], wires: [{ a: "a", b: "m" }, { a: "m", b: "b" }] };
  app.lightDiagram(p);
  return p.wires.map((w) => (w.live ? 1 : 0)).join("");
};
if (light("live", "live") !== "11" || light("ok", "live") !== "00" || light("live", "unknown") !== "00") fail("a line is lit without a signal through it");

// The signal path folds at every width and nothing crosses, with and without other sources.
const steps = (n, sub) => Array.from({ length: n }, (_, i) => ({ name: `Step ${i}`, says: "fine", state: "ok", at: i === sub ? "submix" : i >= n - 2 ? "end" : "" }));
for (const n of [7, 9, 13]) {
  for (const sub of [3, 4]) {
    for (const others of [0, 1, 3, 9]) {
      for (const room of [300, 560, 830, 1400, 2400]) {
        const list = Array.from({ length: others }, (_, i) => ({ label: `Other ${i}`, says: "", state: "live" }));
        measure(`path of ${n}, submix ${sub}, ${others} others`, app.pathDiagram(steps(n, sub), null, list, room), room);
      }
    }
  }
}
// The outline of a socket: the loudest left channel over the top, the loudest right one below.
{
  const had = app.state.meters;
  app.state.meters = { "out/2": -30, "out/3": -12, "out/4": -20, "out/5": -40, "madi/a/ad/33": -5 };
  const sides = (...keys) => JSON.stringify(app.diagramSides(keys));
  if (sides("out/2", "out/3", "out/4", "out/5") !== "[-20,-12]") fail(`left and right of four outputs are ${sides("out/2", "out/3", "out/4", "out/5")}`);
  if (sides("madi/a/ad/33", "madi/a/ad/34") !== "[-5,null]") fail("a converter's first channel is not the left one");
  if (app.diagramSides(["out/2"]) !== undefined) fail("a single channel has sides");
  app.state.meters = had;
}

if (failures.length) { console.error(`diagram check FAILED:\n  ${[...new Set(failures)].join("\n  ")}`); process.exit(1); }
console.log(`diagram check passed: ${drawn} drawings of units, and the signal path at every width`);
