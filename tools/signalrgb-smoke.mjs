/* Runs the SignalRGB plugin against a stub host.
 *
 * `node --check` proves the file parses and nothing more. The plugin shipped
 * with GRID, vLedNames and vLedPositions used in three places and declared in
 * none: it parsed perfectly, SignalRGB loaded it and created the subdevice,
 * and then every Render threw a ReferenceError into a log nobody reads. The
 * symptom was "SignalRGB colour sync is not working" with no error anywhere.
 *
 * This stubs device/service/XMLHttpRequest, calls the real lifecycle, and
 * exits non-zero on any thrown exception or missing export.
 */
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SOURCE = "signalrgb/RMEdiy ADI-2.js";
const pushes = [];
const logs = [];
let failed = false;

function fail(msg) { console.error(`FAIL: ${msg}`); failed = true; }

// --- the host SignalRGB provides -------------------------------------------
let canvas = new Map();
const setCanvas = (rgb) => {
  canvas = new Map();
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) canvas.set(`${x},${y}`, rgb);
};

const device = {
  setName() {}, setSize(size) { this.size = size; },
  setControllableLeds(names, places) { this.leds = [names, places]; },
  log: (m) => logs.push(String(m)),
  color: (x, y) => canvas.get(`${x},${y}`) ?? [0, 0, 0],
};

const service = {
  log: (m) => logs.push(String(m)),
  controllers: [],
  addController(c) { this.controllers.push(c); },
  announceController(c) { this.announced = c; },
  getSetting: () => null,
  saveSetting() {},
};

class XMLHttpRequest {
  open(method, url) { this.method = method; this.url = url; this.headers = {}; }
  // Recorded, not discarded: the plugin spent its whole life sending the key
  // as X-API-Key, which RMEdiy does not read. It was invisible because
  // SignalRGB runs on the same box as RMEdiy and loopback is admin through
  // auth.trusted_networks, so the key was never examined. A stub that throws
  // headers away cannot catch that.
  setRequestHeader(name, value) { this.headers[name] = value; }
  send(body) {
    pushes.push({ url: this.url, body: JSON.parse(body), headers: this.headers });
    this.readyState = 4; this.status = 200; this.responseText = "{}";
    if (this.onreadystatechange) this.onreadystatechange();
  }
}

// SignalRGB hands ControllableParameters in as globals, and always as
// strings - a false boolean arrives as "false", which is truthy.
const globals = {
  controller: { id: "RMEdiyADI2", name: "RMEdiy ADI-2", ip: "127.0.0.1", port: 3333 },
  device, service, XMLHttpRequest,
  shutdownColor: "#000000", apiKey: "test-key-123", minInterval: "250",
  verbose: "false", boost: "true", identify: "true",
};
for (const [k, v] of Object.entries(globals)) globalThis[k] = v;

// --- load it as a real module ----------------------------------------------
const dir = mkdtempSync(join(tmpdir(), "srgb-smoke-"));
const copy = join(dir, "plugin.mjs");
writeFileSync(copy, readFileSync(SOURCE, "utf8"));

let mod;
try {
  mod = await import(pathToFileURL(copy).href);
} catch (err) {
  console.error(`FAIL: the plugin threw on load: ${err}`);
  process.exit(1);
}

// --- the exports SignalRGB calls -------------------------------------------
for (const name of ["Name", "Version", "Type", "Publisher", "Size",
                    "DefaultPosition", "DefaultScale", "LedNames", "LedPositions", "ControllableParameters",
                    "Initialize", "Render", "Shutdown",
                    // Validate() is for USB HID endpoints; a network plugin
                    // is created by its DiscoveryService instead.
                    "DiscoveryService"]) {
  if (typeof mod[name] !== "function") fail(`missing export: ${name}`);
}

const run = (label, fn) => {
  try { return fn(); }
  catch (err) { fail(`${label} threw: ${err && err.stack ? err.stack : err}`); }
};

const size = run("Size()", () => mod.Size());
if (!Array.isArray(size) || size.length !== 2 || !size.every(Number.isFinite)) {
  fail(`Size() = ${JSON.stringify(size)}, want two numbers`);
}

const params = run("ControllableParameters()", () => mod.ControllableParameters());
if (!Array.isArray(params) || !params.length) fail("ControllableParameters() is empty");
for (const p of params || []) {
  if (!p.property || !p.type) fail(`parameter missing property/type: ${JSON.stringify(p)}`);
}

run("Initialize()", () => mod.Initialize());
// SignalRGB can only move a device that has lights of its own.
if (device.leds?.[0].length !== 16 || device.leds[1].length !== 16) fail("the device has no lights of its own, so it cannot be moved from RMEdiy");

// A plain colour must reach the server.
setCanvas([0, 200, 220]);
run("Render()", () => mod.Render());
if (!pushes.length) fail("Render() pushed nothing for a lit canvas");
else {
  const { url, body } = pushes[pushes.length - 1];
  if (!url.includes("/api/adi/metercolor/push")) fail(`pushed to ${url}`);
  if (body.lights !== "00c8dc".repeat(16)) fail(`push body.lights = ${body.lights}`);
  if (body.by !== "signalrgb") fail(`push body.by = ${body.by}`);
  for (const ch of ["r", "g", "b"]) {
    if (!Number.isInteger(body[ch]) || body[ch] < 0 || body[ch] > 255) {
      fail(`push body.${ch} = ${body[ch]}, want 0-255`);
    }
  }
}

// Many frames of the same colour must not become many requests.
const before = pushes.length;
for (let i = 0; i < 200; i++) run("Render() repeat", () => mod.Render());
if (pushes.length > before) fail(`an unchanged canvas sent ${pushes.length - before} extra pushes`);

// A dark but coloured canvas must come out as a real hue, not black.
setCanvas([9, 15, 27]);
const beforeDark = pushes.length;
await new Promise((r) => setTimeout(r, 300));
run("Render() dark", () => mod.Render());
if (pushes.length === beforeDark) fail("a changed canvas pushed nothing");
else {
  const b = pushes[pushes.length - 1];
  if (Math.max(b.body.r, b.body.g, b.body.b) < 128) {
    fail(`dark canvas was not boosted: ${b.body.r},${b.body.g},${b.body.b}`);
  }
}

// Identify (SignalRGB's "Pulse Device") drives the canvas bright/dark.
const beforeIdentify = pushes.length;
for (const rgb of [[255, 255, 255], [0, 0, 0], [255, 255, 255], [0, 0, 0]]) {
  setCanvas(rgb);
  await new Promise((r) => setTimeout(r, 120));
  run("Render() identify", () => mod.Render());
}
if (pushes.length === beforeIdentify) fail("a pulse produced no pushes at all");

run("Shutdown()", () => mod.Shutdown(false));

// Discovery is what creates a network device; without it nothing appears.
const disco = run("new DiscoveryService()", () => new mod.DiscoveryService());
if (disco) {
  run("DiscoveryService.Initialize()", () => disco.Initialize());
  run("DiscoveryService.Update()", () => disco.Update());
  if (!service.controllers.length) fail("discovery announced no controller");
  else {
    const c = service.controllers[0];
    for (const field of ["id", "name", "ip", "port"]) {
      if (c[field] === undefined) fail(`announced controller has no ${field}`);
    }
  }
}

if (failed) {
  console.error(`\n${logs.length} plugin log lines:`);
  for (const l of logs.slice(-10)) console.error(`  ${l}`);
  process.exit(1);
}
console.log(`signalrgb plugin smoke passed: ${pushes.length} pushes, ` +
            `${service.controllers.length} controller announced`);

/* The API key has to go out under a header RMEdiy actually reads. */
{
  const withKey = pushes.filter((p) => p.headers && Object.keys(p.headers).length);
  if (!withKey.length) {
    console.error("signalrgb smoke FAILED: no push recorded any header");
    process.exit(1);
  }
  const accepted = ["X-RMEdiy-Key", "Authorization"];
  for (const p of withKey) {
    const sent = Object.keys(p.headers);
    if (!accepted.some((h) => sent.includes(h))) {
      console.error(
        `signalrgb smoke FAILED: the API key is sent as ${sent.join(", ")}; ` +
        `RMEdiy only reads ${accepted.join(" or ")}, so every push 401s ` +
        "wherever loopback is not already trusted");
      process.exit(1);
    }
    if (p.headers["X-RMEdiy-Key"] !== "test-key-123" &&
        p.headers.Authorization !== "Bearer test-key-123") {
      console.error("signalrgb smoke FAILED: the key value did not reach the header");
      process.exit(1);
    }
  }
  console.log(`  api key sent correctly on ${withKey.length} push(es)`);
}
