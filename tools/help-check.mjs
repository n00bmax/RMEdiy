/* Does the hover help know every setting, and does it point at pages that exist?
 *
 *   node tools/help-check.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const fail = (what) => sandboxFailures.push(what);
const { app } = makeSandbox(["state", "HELP_PARTS", "HELP_ADDRESSES", "HELP_ADI", "HELP_MANUALS", "HELP_PLACES",
  "helpForSetting", "helpForAddress", "helpCardHTML", "adiHelpName"]);

// Every setting any ADI-2 can have, from the server's own list.
const names = [...readFileSync("internal/adi/adi_params.go", "utf8")
  .matchAll(/^\s*(?:\w+ = append\(\w+, )?(?:enum|toggle|num|number|half|scaled|step)\(\s*\d+,\s*"([^"]+)",\s*"[^"]+"/gm)].map((m) => m[1]);
if (names.length < 60) fail(`only ${names.length} ADI-2 settings found in adi_params.go`);
const unexplained = [...new Set(names)].filter((n) => n !== "Bal. Impedance" && !app.helpForSetting(n));
if (unexplained.length) fail(`no text for the ADI-2's ${unexplained.join(", ")}`);
for (const [band, want] of [["Band 3 Gain", "Band Gain"], ["Trim Gain Left", "Trim Gain"], ["Mute Line vs. PH 1/2", "Mute Line"], ["IR Key 5", "Key"], ["EQ Enable", "EQ Enable"]]) {
  if (app.adiHelpName(band) !== want) fail(`${band} is looked up as ${app.adiHelpName(band)}`);
}

// The manual follows the unit that is connected.
app.state.status = { adi: { id: 0x71 } };
if (!app.helpCardHTML(app.helpForSetting("Crossfeed")).includes("adi2dacr_e.pdf#page=23")) fail("a DAC is explained from another manual");
if (app.helpCardHTML(app.helpForSetting("Dual Phones")).includes("<a ")) fail("a page is given that the DAC's manual does not have");
app.state.status = { adi: { id: 0x72 } };
if (!app.helpCardHTML(app.helpForSetting("Crossfeed")).includes("adi2profsr_e.pdf#page=25")) fail("a Pro is explained from another manual");

// What the live desk sends and the page has controls for. The first match counts, so
// a wide pattern placed too early would answer for others.
const about = { "/globalmute": "master", "/mutegroup/2": "group", "/controlroom/dim": "Dim", "/controlroom/dimreduction": "Dim amount",
  "/controlroom/recall": "Recall", "/controlroom/recallvolume": "Recall level", "/controlroom/phones2": "Assignment", "/controlroom/mainout": "Assignment",
  "/controlroom/cuechan": "Cue", "/reverb/width": "Reverb width", "/echo/volume": "Echo width", "/echo/delay": "Echo time", "/output/6/delay": "Delay",
  "/input/8/48v": "phantom", "/input/8/gain": "Input gain", "/output/6/gain": "calibration", "/output/6/roomeq/band9gain": "Room EQ band",
  "/output/6/roomeq/enable": "Room EQ", "/input/0/eq/band1gain": "Gain", "/input/0/eq/enable": "EQ", "/input/0/lowcut/freq": "Low cut", "/reverb/lowcut": "Low cut",
  "/input/0/dynamics/gain": "Make-up", "/input/0/dynamics/expratio": "Ratio", "/input/0/autolevel/risetime": "Rise time", "/playback/3/width": "Width",
  "/input/0/fxsend": "FX send", "/output/6/fxreturn": "FX return", "/output/6/crossfeed": "Crossfeed", "/output/6/loopback": "Loopback", "/snapshot/load/3": "Snapshot" };
for (const [address, want] of Object.entries(about)) {
  const got = app.helpForAddress(address)?.title || "nothing";
  if (!got.includes(want)) fail(`${address} is explained as "${got}"`);
}

// Every entry leads to a paragraph: a page in the chapters that explain such things, the
// section's name, and the words a browser looks for. tools/help-places.mjs finds them.
const placeFine = (place, from, to) => place && place[0] >= from && place[0] <= to && /^\d+(\.\d+)* /.test(place[1]) && place[2].length >= 9;
for (const [is, title, text, start] of [...app.HELP_PARTS, ...app.HELP_ADDRESSES]) {
  if (!title || !text || text.length > 260) fail(`the entry for ${is} is not right`);
  if (start && !placeFine(app.HELP_PLACES.ufx[start], 44, 95)) fail(`no paragraph for "${start}": run tools/help-places.mjs`);
}
for (const [name, [text, ...pages]] of Object.entries(app.HELP_ADI)) {
  if (!text || text.length > 260 || pages.length !== 3 || pages.some((p) => p !== 0 && (p < 20 || p > 33))) fail(`the entry for ${name} is not right`);
  ["pro", "dac", "se"].forEach((model, i) => {
    if (pages[i] && !placeFine(app.HELP_PLACES[model][name], 20, 33)) fail(`no paragraph for ${name} (${model}): run tools/help-places.mjs`);
  });
}

// A selector for something no longer on the page explains nothing, in silence.
const page = readFileSync("web_static/index.html", "utf8")
  + readdirSync("web_static/js").filter((f) => !["help-texts.js", "help-places.js"].includes(f)).map((f) => readFileSync(`web_static/js/${f}`, "utf8")).join("\n");
for (const [selector] of app.HELP_PARTS) {
  for (const [, mark, name] of selector.matchAll(/([#.])([\w-]+)/g)) {
    if (!(mark === "#" ? page.includes(`id="${name}"`) : page.includes(name))) fail(`${selector}: ${mark}${name} is not on the page`);
  }
  for (const [, data] of selector.matchAll(/\[data-([\w-]+)/g)) if (!page.includes(`data-${data}`)) fail(`${selector}: data-${data} is not on the page`);
}

// A mark that the channel itself carries too would explain the whole channel.
const onChannel = new Set([...page.matchAll(/root\.dataset\.(\w+)/g)].map((m) => m[1]));
for (const [selector] of app.HELP_PARTS) {
  for (const one of selector.split(",")) {
    const bare = one.trim().match(/^\[data-([\w]+)[^\]]*\]$/);
    if (bare && onChannel.has(bare[1])) fail(`${one.trim()} also matches a whole channel`);
  }
}

if (sandboxFailures.length) {
  console.error(`help check FAILED\n  ${sandboxFailures.join("\n  ")}`);
  process.exit(1);
}
console.log(`help check passed: ${new Set(names).size} ADI-2 settings, ${app.HELP_ADDRESSES.length} for TotalMix and ${app.HELP_PARTS.length} parts of the page`);
