/* The themes are one file each with nothing but colours. This holds them to it:
 *
 *   - every theme sets the same variables, and js/themes.js and the page know it
 *   - text can be read on what it stands on
 *   - no other stylesheet asks which theme is on, or has a colour of its own.
 *     hardware.css may: its lamps are those of real units.
 *
 * node tools/theme-check.mjs */
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../web_static/", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const problems = [], sheets = readdirSync(new URL("css/", root)).filter((f) => f.endsWith(".css"));
const listed = [...read("js/themes.js").match(/THEMES = (\[\[.*?\]\]);/)[1].matchAll(/\["(\w+)"/g)].map((m) => m[1]);
const page = readFileSync(new URL("index.html", root), "utf8");
const themes = new Map(sheets.filter((f) => f.startsWith("theme-")).map((f) => [f.slice(6, -4),
  new Map([...read(`css/${f}`).matchAll(/([\w-]+)\s*:\s*([^;{}]+);/g)].map((m) => [m[1], m[2].trim()]))]));

for (const name of new Set([...listed, ...themes.keys()])) {
  if (!themes.has(name)) problems.push(`${name} has no css/theme-${name}.css`);
  if (!listed.includes(name)) problems.push(`${name} is not in js/themes.js`);
  if (!page.includes(`/css/theme-${name}.css`)) problems.push(`theme-${name}.css is not on the page`);
}
const all = new Set([...themes.values()].flatMap((t) => [...t.keys()]));
for (const [name, t] of themes) for (const key of all) if (!t.has(key)) problems.push(`${name} does not set ${key}`);

const light = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
for (const [name, t] of themes) {
  const want = (ink, on, least) => {
    const c = contrast(t.get(ink), t.get(on));
    if (!(c >= least)) problems.push(`${name}: ${ink} on ${on} has a contrast of ${c.toFixed(1)}, want ${least}`);
  };
  for (const on of ["--bg", "--panel", "--panel-2", "--sunken"]) {
    for (const ink of ["--text", "--text-dim", "--text-faint", "--neon", "--neon-2", "--ok", "--warn", "--bad"]) want(ink, on, 4.5);
  }
  want("--neon-ink", "--neon", 4.5);
  if (t.get("--logo").startsWith("#")) want("--logo", "--void", 3);
  for (const ink of ["--meter-low", "--meter-mid", "--meter-high", "--meter-clip", "--meter-peak"]) want(ink, "--meter-track", 3);
}
for (const f of sheets.filter((f) => !f.startsWith("theme-"))) {
  read(`css/${f}`).split("\n").forEach((line) => {
    if (line.includes("data-theme")) problems.push(`${f} asks for a theme: ${line.trim()}`);
    // Black and white with an alpha are shadows and glints, not colours.
    if (f !== "hardware.css" && /#(?!(?:000|fff)[0-9a-f]?\b|(?:000000|ffffff)(?:[0-9a-f]{2})?\b)[0-9a-f]{3,8}\b/i.test(line)) problems.push(`${f} has a colour of its own: ${line.trim()}`);
  });
}
if (problems.length) {
  console.log(`theme check FAILED (${problems.length}):`);
  for (const p of problems) console.log(`  - ${p}`);
  process.exit(1);
}
console.log(`theme check passed: ${themes.size} themes with ${all.size} settings each`);
