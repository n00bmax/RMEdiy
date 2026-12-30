/* The setup form writes dotted paths into the config document. Two things
 * broke it in the field: `totalmix` is a list, so `totalmix.port` has to
 * reach totalmix[0].port, and a <select> hands back a string where the
 * config holds a number - which Go refuses with "cannot unmarshal string
 * into ... of type int", surfacing as "Save failed: invalid JSON config". */
import { source as src } from "./lib/console-source.mjs";
import vm from "node:vm";

const start = src.indexOf("function resolveConfigPath");
const end = src.indexOf("async function loadConfig");
const ctx = vm.createContext({});
vm.runInContext(src.slice(start, end) + "\nglobalThis.x={getConfigValue,setConfigValue,mergeConfigFields};", ctx);
const { getConfigValue, setConfigValue, mergeConfigFields } = ctx.x;

/* A config document in the shape the API serves: totalmix as a list, ports
 * as numbers. Kept inline so the test needs no running server. */
const cfg = {
  device: { id: 114, midi_port_in: 5, midi_port_out: 6, server: { ip: "0.0.0.0", port: "3333" } },
  totalmix: [{ id: "totalmix-1", enabled: true, port: 7001, listen_port: 9001 }],
  sync: { interval: 10, rgb: { enabled: false, refreshRate: 500, display: 0 } },
};
let fails = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails++; console.log(`  FAIL ${label}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
  else console.log(`  ok   ${label}`);
};

check("reads into the totalmix list", getConfigValue(cfg, "totalmix.port"), cfg.totalmix[0].port);
check("knows the field is a number", typeof getConfigValue(cfg, "device.midi_port_in"), "number");

setConfigValue(cfg, "totalmix.port", 7005);
check("writes into the list, not onto it", JSON.parse(JSON.stringify(cfg)).totalmix[0].port, 7005);

setConfigValue(cfg, "device.midi_port_in", Number("5"));
check("port stays a number after save", typeof JSON.parse(JSON.stringify(cfg)).device.midi_port_in, "number");

const edited = structuredClone(cfg);
edited.totalmix[0].port = 7010;
edited.totalmix.push({ id: "booth", port: 7003 });
const merged = mergeConfigFields(edited, cfg, [
  { name: "device.id", tagName: "SELECT", value: "113" },
  { name: "totalmix.enabled", tagName: "SELECT", value: "false" },
  { name: "device.server.port", value: "4444" },
  { name: "totalmix.name", value: "true" },
]);
check("JSON-only port survives the form", merged.totalmix[0].port, 7010);
check("another host survives", merged.totalmix[1].port, 7003);
check("selects keep their types", [merged.device.id, merged.totalmix[0].enabled], [113, false]);
check("text fields stay strings", [merged.device.server.port, merged.totalmix[0].name], ["4444", "true"]);
let refused = false;
try { mergeConfigFields(edited, cfg, [{ name: "totalmix.port", value: "7011" }]); }
catch (err) { refused = err.message.includes("totalmix.port"); }
check("conflicting changes name the field", refused, true);
const empty = {totalmix: []};
getConfigValue(empty, "totalmix.name");
check("reading a missing host does not create one", empty.totalmix, []);

if (fails) { console.log(`config path test FAILED (${fails})`); process.exit(1); }
console.log("config path test passed");
