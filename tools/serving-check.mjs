/* Is the running server serving the code in the working tree?
 *
 * Twice now, hours went into a problem that was simply a build nobody had
 * restarted, or a page nobody had reloaded. Both are invisible: the server
 * answers every endpoint correctly, the meters move, and the feature you just
 * wrote is absent with no error anywhere.
 *
 * So this compares three things that must agree:
 *   - web_static/app.js on disk          (what you just edited)
 *   - the app.js the server serves        (what was built into the binary)
 *   - the app.js open pages are running   (what you are actually looking at)
 *
 *   node tools/serving-check.mjs [base-url]
 */

import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "web_static");
const base = process.argv[2] || "http://127.0.0.1:3333";

// Same hash internal/console/web.go uses: sha256 of the file, first 12 hex characters.
const hash12 = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 12);

// Walk, because the device pictures are in web_static/img and internal/console/web.go walks
// too. Listing one level deep made readFileSync throw EISDIR on the folder,
// and a check that cannot run proves nothing about what is being served.
// Keys are forward-slash paths relative to web_static, as in Go.
const onDisk = {};
const walk = (dir, prefix) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const key = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(full, key);
    else onDisk[key] = hash12(readFileSync(full));
  }
};
walk(root, "");

const problems = [];
let stats;
try {
  const res = await fetch(`${base}/api/console/stats`, { signal: AbortSignal.timeout(8000) });
  stats = await res.json();
} catch (error) {
  console.error(`  cannot reach ${base}: ${error.message}`);
  console.error("  (is the server running? start it before this check)");
  process.exit(2);
}

// Must match internal/console/web.go: sha256 over "name:hash\n" for every asset, sorted.
const combined = createHash("sha256");
for (const name of Object.keys(onDisk).sort()) {
  combined.update(`${name}:${onDisk[name]}\n`);
}
const disk = combined.digest("hex").slice(0, 12);
const served = stats.asset_version;

console.log(`  console on disk : ${disk}`);
console.log(`  console served  : ${served}`);

if (served !== disk) {
  problems.push(
    `the running binary serves app.js ${served} but the working tree has ${disk} - ` +
    `it was built before your last edit. Rebuild and restart.`);
}

// Does the served byte stream really match, not just the advertised hash?
try {
  const res = await fetch(`${base}/app.js?v=${served}`, { signal: AbortSignal.timeout(8000) });
  const actual = hash12(Buffer.from(await res.arrayBuffer()));
  if (actual !== onDisk["app.js"]) {
    problems.push(`the served app.js (${actual}) differs from web_static/app.js on disk (${onDisk["app.js"]})`);
  }
} catch (error) {
  problems.push(`could not fetch app.js: ${error.message}`);
}

const pages = stats.pages || [];
const cached = stats.cached_pages || 0;
const hub = stats.hub || {};
console.log(`  reporting pages : ${pages.length}` +
  (pages.length ? ` (${pages.map((p) => p.asset_version).join(", ")})` : ""));
console.log(`  browser sockets : ${hub.browser_clients ?? "?"}`);

if (cached > 0) {
  problems.push(
    `${cached} browser socket(s) report nothing at all - a page cached from ` +
    `before the reporting code existed. Hard-reload it (ctrl-shift-R).`);
}
for (const page of pages) {
  if (page.asset_version !== served) {
    problems.push(`an open page is running ${page.asset_version}, server has ${served}`);
  }
}

if (problems.length) {
  console.error(`\nserving check FAILED (${problems.length}):`);
  problems.forEach((p) => console.error("  - " + p));
  process.exit(1);
}
console.log("\nserving check passed: disk, binary and open pages all agree");
