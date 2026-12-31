// Read-only audit of this rig's eight outputs and ADAT reference channels.
// Node 22+. Uses RMEdiy's existing feeds. No device connection or PCM capture.
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
const host = "127.0.0.1:3333";
const read = async path => {
  const response = await fetch("http://" + host + "/api/" + path, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(path + " HTTP " + response.status);
  return response.json();
};
const sources = new Set();
function recordSource(feed) {
  if (!feed) return;
  sources.add(JSON.stringify({ live: feed.live, postFX: feed.post_fx, meters: feed.levels ? "Remote" : "OSC" }));
}
async function settings() {
  const [status, controls, visible, hidden] = await Promise.all(
    ["status", "totalmix/controls", "totalmix/sends", "totalmix/hidden"].map(read));
  if (!status.totalmix?.rms_feed?.live) throw new Error("Remote RMS unavailable");
  recordSource(status.totalmix.rms_feed);
  const c = Object.fromEntries(controls.map(v => [v.address, v.value]));
  const value = (i, field) => c["/output/" + i + "/" + field];
  function strip(i) {
    const n = i % 2 && value(i - 1, "stereo") ? i - 1 : i;
    const sends = [...visible.sends.filter(s => s.level > -65), ...hidden.sends]
      .filter(s => s.destination === n)
      .map(s => [s.bus, s.source, s.level ?? s.db, s.pan ?? 0, !!s.solo].join(":")).sort();
    const processors = ["lowcut", "eq", "roomeq", "dynamics", "autolevel"]
      .filter(name => value(n, name + "/enable"));
    const prefix = "/output/" + n + "/";
    const fields = Object.keys(c).filter(k => k.startsWith(prefix)).sort().map(k => [k, c[k]]);
    return { n, volume: value(n, "volume"), sends, processors, fields };
  }
  return Array.from({ length: 8 }, (_, i) => [strip(i), strip(i + 14)]);
}
const before = await settings();
const pairs = before.map(() => ({ rms: [], held: [], osc: [], windows: new Map() }));
const ws = new WebSocket("ws://" + host + "/ws?delta=1");
const keys = [0, 1, 2, 3, 4, 5, 6, 7, 14, 17].map(i => "out/" + i);
const rmsFrames = [], meterFrames = new Map();
let started, ended = false, rmsCount = 0, oscCount = 0;
ws.addEventListener("close", () => { ended = true; });
ws.addEventListener("message", e => {
  const { type, data, ts } = JSON.parse(e.data);
  if (type === "status") recordSource(data?.totalmix?.rms_feed);
  if (!started || !data || !["rms", "meters"].includes(type)) return;
  const window = Math.floor((performance.now() - started) / 250);
  if (window >= 100) return;
  const remote = type === "rms";
  if (ts != null) {
    const values = keys.map(key => data[key]);
    if (remote) rmsFrames.push([ts, values]);
    else meterFrames.set(ts, values);
  }
  if (remote) rmsCount++; else oscCount++;
  pairs.forEach((p, i) => {
    const dest = data["out/" + i], twin = data["out/" + (i + 14)];
    if (remote) {
      if (dest?.[0] > -90 && twin?.[0] > -90) p.rms.push(twin[0] - dest[0]);
      if (dest?.[1] > -90 && twin?.[1] > -90) p.held.push(twin[1] - dest[1]);
    } else if (dest > -90 && twin > -90) {
      p.osc.push(twin - dest);
      const [a, b] = p.windows.get(window) || [-Infinity, -Infinity];
      p.windows.set(window, [Math.max(dest, a), Math.max(twin, b)]);
    }
  });
});
try {
  await once(ws, "open", { signal: AbortSignal.timeout(5000) });
  ws.send(JSON.stringify({ shown: { rms: true } }));
  await sleep(1000);
  started = performance.now();
  await sleep(25000);
  if (ended || !rmsCount || !oscCount) throw new Error("Incomplete 25 s run");
} finally {
  ws.close();
}
const after = await settings();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const range = values => values.length ? [Math.min(...values), Math.max(...values)].map(x => x.toFixed(2)).join("..") : "no signal";
const residual = (values, delta) => {
  if (!values.length) return "no signal";
  const errors = values.map(v => Math.abs(v - delta)).sort((a, b) => a - b);
  return [.50, .95].map(p => errors[Math.floor(p * (errors.length - 1))].toFixed(2)).join("/");
};
console.log("ADAT minus output, dB. Frames", { rmsCount, meterCount: oscCount }, [...sources]);
if (sources.size !== 1) throw new Error("Meter source changed during comparison");
let matchedFrames = 0, active = 0, samePeak = 0, belowRMS = 0;
for (const [ts, frame] of rmsFrames) {
  const levels = meterFrames.get(ts);
  if (!levels) continue;
  matchedFrames++;
  for (const [i, pair] of frame.entries()) {
    if (!(pair?.[0] > -90)) continue;
    active++;
    if (pair[1] === levels[i]) samePeak++;
    if (levels[i] < pair[0]) belowRMS++;
  }
}
console.log("Matched server timestamps", { matchedFrames, active, samePeak, belowRMS });
for (const [i, p] of pairs.entries()) {
  const [dest, twin] = before[i];
  const delta = twin.volume - dest.volume;
  const stable = same(before[i], after[i]);
  const matched = dest.sends.length > 0 && same(dest.sends, twin.sends);
  const windows = [...p.windows.values()].map(([a, b]) => b - a);
  console.log("out/" + i, "vs", "out/" + (i + 14), "routes", matched, "stable", stable,
    "FX", dest.processors.join("+") || "-", "/", twin.processors.join("+") || "-",
    "vol", delta.toFixed(3), "RMS", range(p.rms), "n", p.rms.length, "held", range(p.held),
    "meters", range(p.osc), "250ms maxima", range(windows), "windows", windows.length,
    "absolute error p50/p95 for RMS, held, windowed meters", residual(p.rms, delta), residual(p.held, delta), residual(windows, delta));
}
