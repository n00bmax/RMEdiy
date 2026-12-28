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
const { app } = makeSandbox(["connectionChecks", "checksText", "linkEventText"]);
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
same(bad({ tm: { ...good.tm, hold_feed: { port: 9002, live: false } } }), ["Held peaks"], "a silent second remote");
same(bad({ tm: { enabled: false } }), [], "TotalMix switched off is a choice");
same(bad({ adi: null }), [], "no ADI-2 is not a fault");
same(bad({ adi: { name: "ADI-2 PRO", online: false } }), ["ADI-2"], "an ADI-2 that stopped answering");
same(bad({ madi: [{ name: "ADI-6432", online: false }] }), ["ADI-6432"], "a converter that stopped answering");
same(bad({ stats: { ...good.stats, stale_pages: 1 } }), ["Page version"], "an old page");
const failed = app.connectionChecks({ ...good, rate: 0 });
same(failed.filter((c) => c.fix).map((c) => c.name), ["Levels"], "only a problem carries advice");
same(app.checksText(failed, "abc").includes("PROBLEM  Levels: 0 messages a second"), true, "the copied text marks the problem");

same([{ up: true }, { up: false, seconds: 7200 }, { up: true, seconds: 40 }, { up: true, slept: true, seconds: 3600 }].map(app.linkEventText),
  ["answered for the first time", "stopped answering after 2h 0m", "back after 40s", "slept for 60m"], "a connection's history in words");

if (sandboxFailures.length) {
  sandboxFailures.forEach((x) => console.error("  FAIL " + x));
  process.exit(1);
}
console.log("diagnostics check passed: each fault names its own link");
