// Console-only diagnostics. No request leaves the sandbox.
// Run with node tools/application-audit.mjs.
import { makeSandbox } from "./lib/sandbox.mjs";
import assert from "node:assert/strict";
const { app, sandbox } = makeSandbox([
  "state", "adi8qsMeterKeys", "forRigUnit", "enterRoom", "leaveRoom", "roomCorrNow", "roomPlayback",
]);
await new Promise(resolve => setTimeout(resolve, 100));
const { state } = app;
state.devices = [4, 5].map(id => ({ id: "madi-65-" + id, model: "ADI-8 QS", name: "ADI-8 QS", kind: "madi" }));
state.madi = { devices: [4, 5].map(id => ({model_id: 65, device_id: id})) };
for (let i = 0; i < 2; i++) {
  for (const device of state.devices) {
    const keys = app.forRigUnit(device.id, () => app.adi8qsMeterKeys("out-1"));
    assert.equal(keys[0], "madi/65/" + device.id.split("-").at(-1) + "/da/0");
    console.log("Device order", state.devices.map(d => d.id), "selected", device.id, "out-1 socket reads", keys);
  }
  state.devices.reverse();
}

state.channels = [10,11].map(index => ({ index, key: "pb/" + index, name: "AN 11/12", type: "playback" }));
// The server now determines which pairs are idle. The page consumes that list.
for (const quiet of [[], [8], [10]]) {
  const index = app.roomPlayback(["Analog (11+12) (RME UFX+)"], quiet)?.index;
  assert.equal(index, quiet.includes(10) ? 10 : undefined);
  console.log("REW server-confirmed quiet list", quiet, "selected", index ?? "none");
}

const actions = [];
sandbox.fetch = async (path, options = {}) => {
  const method = options.method || "GET";
  if (method !== "GET") actions.push([method, String(path)]);
  const body = String(path).endsWith("/api/rew")
    ? { available: false, prepared: true, prepared_for: "/output/1" }
    : { ok: true };
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
};
app.enterRoom();
await new Promise(resolve => setTimeout(resolve, 60));
const rc = app.roomCorrNow();
assert.equal(rc.prepared, false);
assert.equal(rc.rew.prepared, true);
app.leaveRoom();
await new Promise(resolve => setTimeout(resolve, 60));
console.log("Actions from leaving a room prepared elsewhere", actions);
assert.equal(actions.length, 0);
