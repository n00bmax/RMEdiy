/* Does the connection check name the link that failed, and only that one?
 *
 *   node tools/diagnostics-check.mjs
 */
import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const same = (got, want, what) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    sandboxFailures.push(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
};
const { app } = makeSandbox(["levelRate", "connectionChecks", "checkGroups", "checksText", "linkEventText", "state", "collectEvents", "findEvents", "guideSteps", "guideTotalMix", "guideAccess", "connectionHelp", "findRoutes", "apiCommand"]);
const good = {
  tm: { enabled: true, online: true, device: "Fireface UFX+", mode: "global", observed_mode: "global", mode_mismatch: false, meters: true,
    hold_feed: { port: 9002, live: true, channels: 46 } },
  stats: { hub: { clients: 2, frames_sent: 1000, frames_dropped: 0 }, stale_pages: 0, cached_pages: 0 },
  adi: { name: "ADI-2 PRO", online: true }, madi: [{ name: "ADI-6432", online: true }], rate: 700,
};
const bad = (change) => app.connectionChecks({ ...good, ...change }).filter((c) => c.state === "bad").map((c) => c.name);
same(bad({}), [], "a working system has no problems");
same(bad({ tm: { ...good.tm, online: false } }), ["TotalMix"], "TotalMix asleep is one problem, not five");
same(bad({ tm: { ...good.tm, mode_mismatch: true, observed_mode: "classic" } }), ["OSC mode"], "the wrong OSC mode");
same(bad({ rate: 0 }), ["Levels"], "no levels");
same(bad({ rate: undefined }), [], "no rate yet is not a problem");
same(bad({ tm: { ...good.tm, rms_feed: { port: 7009, live: false } } }), ["RMS levels"], "a silent Network Remote");
same(bad({ tm: { ...good.tm, rms_feed: { port: 0, live: false } } }), [], "the RMS feed is optional");
same(bad({ tm: { ...good.tm, hold_feed: { port: 9002, live: false } } }), ["Held peaks"], "a silent second remote");
same(bad({ tm: { enabled: false } }), [], "TotalMix switched off is a choice");
same(bad({ adi: null }), [], "no ADI-2 is not a fault");
same(bad({ adi: { name: "ADI-2 PRO", online: false } }), ["ADI-2"], "an ADI-2 that stopped answering");
same(bad({ madi: [{ name: "ADI-6432", online: false }] }), ["ADI-6432"], "a converter that stopped answering");
same(bad({ stats: { ...good.stats, stale_pages: 1 } }), ["Page version"], "an old page");
const screen = { card: "AMD Radeon RX 5700 XT", software: false, painter: true, last: { fps: 60, frame_p95_ms: 17 }, target: 60, scale: 1.5 };
const audio = { built: true, enabled: true, problem: "", running: false, system: "Windows", asio: true, inputs: true, channels: ["pb/0", "pb/1", "in/0"] };
same(bad({ screen, audio }), [], "a fast screen and a quiet measurement are fine");
same(bad({ screen: { ...screen, card: "Google SwiftShader", software: true } }), ["Graphics card"], "drawing without the graphics card");
same(bad({ screen: { ...screen, last: { fps: 20, frame_p95_ms: 60 } } }), ["Speed"], "a slow page");
same(bad({ screen: { ...screen, last: { fps: 20, frame_p95_ms: 50 }, target: 20 } }), [], "twenty pictures a second can be a choice");
same(bad({ audio: { ...audio, problem: "no device" } }), ["Spectrum, phase, LUFS"], "a measurement that does not start");
same(bad({ audio: { built: true, enabled: false } }), [], "no measurement is a choice");
same([...app.checkGroups(app.connectionChecks({ ...good, screen, audio })).matchAll(/<h3>([^<]+)<small>([^<]+)/g)].map((m) => m.slice(1, 3).join(": ")),
  ["TotalMix: fine", "Devices: fine", "Audio measurement: fine", "This screen: fine", "RMEdiy: fine"], "the headings");
const failed = app.connectionChecks({ ...good, rate: 0 });
same(failed.filter((c) => c.fix).map((c) => c.name), ["Levels"], "only a problem carries advice");
same(app.checksText(failed, "abc").includes("PROBLEM  Levels: 0 messages a second"), true, "the copied text marks the problem");

same([{ up: true }, { up: false, seconds: 7200 }, { up: true, seconds: 40 }, { up: true, slept: true, seconds: 3600 }].map(app.linkEventText),
  ["answered for the first time", "stopped answering after 2h 0m", "back after 40s", "slept for 60m"], "a connection's history in words");

// One list of everything, newest first, found by any words in a row.
app.state.channelsByKey = new Map([["out/6", { name: "Main" }]]);
const rows = app.collectEvents({
  changes: [{ at: "2026-01-01T10:00:00Z", address: "/output/6/mute", from: 0, to: 1, by: "RMEdiy" }],
  links: [{ at: "2026-01-01T12:00:00Z", name: "ADI-2 PRO", up: false, seconds: 60 }],
  levels: [{ at: Date.parse("2026-01-01T11:00:00Z"), key: "out/6", db: -2, limit: -6 }],
});
same(rows.map((e) => e.kind), ["link", "level", "desk"], "events in order of time");
same(app.findEvents(rows, "", "main passed").map((e) => e.kind), ["level"], "words in any part of the row");
same(app.findEvents(rows, "link", "").length, 1, "one kind only");

// The guide marks what works, what does not and what is a choice.
const steps = (change) => app.guideSteps({ ...good, config: { device: { server: { ip: "0.0.0.0", api_key: "configured" } } }, ...change }).map((s) => s.done);
same(steps({}), [true, true, true, true, true, null], "a finished setup");
same(steps({ tm: { ...good.tm, online: false }, rate: 0, adi: null, madi: [], config: { device: { server: { ip: "0.0.0.0" } } } }),
  [false, false, null, null, false, null], "a new one, open to the network");
same(steps({ config: { device: { server: { ip: "127.0.0.1" } } } })[4], null, "without a key on this computer only");
same(steps({ tm: { ...good.tm, meters: false }, rate: 0 })[1], null, "disabled levels are optional");
same(steps({ rate: undefined })[1], null, "wait for a rate sample");
const access = (auth, api_key) => app.guideAccess({ auth, device: { server: { ip: "0.0.0.0", api_key } } });
same(access({ mode: "open" }, "configured").done, false, "open mode takes precedence over a stored key");
same(access({ mode: "apikey" }).says, "no write access", "no implicit LAN write access");
same(access({ trusted_networks: ["127.0.0.1"] }).says, "trusted networks only", "trusted networks without a key");
same(access({ mode: "oidc" }).says, "OpenID Connect", "sign-in without a key");
same(app.connectionHelp("overview", true, [good.adi]), null, "one working device is enough");
same(app.connectionHelp("overview", true, [])[0], "No devices online", "a socket is not hardware");
same(app.connectionHelp("eq", true, [], { available: false })[0], "No ADI-2 detected", "EQ needs the ADI-2");
same(app.connectionHelp("mixer", false, [good.adi])[0], "Live updates paused", "lost feedback takes priority");
same(app.connectionHelp("mixer", false, [], null, null, "signin")[0], "Live updates need a sign-in", "waiting does not help there");
same(app.connectionHelp("mixer", false, [], null, null, "blocked")[0], "Live updates do not come through", "RMEdiy itself answers");
same(app.connectionHelp("room", true, []), null, "no setup interruption while measuring");
same(app.connectionHelp("mixer", true, [good.adi], null, { enabled: true, online: false })[0], "TotalMix is offline", "a working ADI-2 cannot vouch for the mixer");

// The guide names the Remote Controller whose ports are in use.
same(/Remote Controller 1 and set/.test(app.guideTotalMix({ port: 7001, listen_port: 9001 })), true, "ports of the first remote");
same(/Remote Controller 2 and set/.test(app.guideTotalMix({ port: 7002, listen_port: 9002 })), true, "ports of the second remote");
same(/a Remote Controller and set/.test(app.guideTotalMix({ port: 7001, listen_port: 9100 })), true, "ports of no remote's own");
// A change needs a key and a body in quotes a shell can read.
const set = { method: "POST", path: "/api/x", does: "Sets x", body: '{"a":1}', changes: true };
same(app.findRoutes([set], "post SETS").length, 1, "search in method and text");
same(/-X POST .*X-RMEdiy-Key.*\{\\"a\\":1\}/.test(app.apiCommand(set)), true, "command: " + app.apiCommand(set));

// Opening the page can run two checks within milliseconds.
same([[1000, 5000], [1000, 5010], [1700, 6000], [1700, 6005], [1700, 8000], [5, 9000]].map(([count, at]) => app.levelRate(count, at) ?? null),
  [null, null, 700, 700, 0, null], "the rate of level messages");

if (sandboxFailures.length) {
  sandboxFailures.forEach((x) => console.error("  FAIL " + x));
  process.exit(1);
}
console.log("diagnostics check passed: each fault names its own link");
