/* SignalRGB's layout and the installation cards: a drag stays on the canvas, only what
 * stands somewhere is drawn, and a command names an address the other computer can use. */
import { makeSandbox, sandboxFailures } from "./lib/sandbox.mjs";

const { app } = makeSandbox(["canvasDrag", "canvasBoxes", "signalRGBCard", "homeAssistantCard", "lookMarkup", "lookChange", "srgbGroup", "srgbSeen"]);
let failures = 0;
const check = (ok, says) => { if (!ok) { failures++; console.error(`  FAIL  ${says}`); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const box = { x: 20, y: 30, w: 50, h: 40 }, canvas = [320, 200];
check(same(app.canvasDrag(box, 500, 500, false, canvas), { x: 270, y: 160, w: 50, h: 40 }), "a box moved past the corner leaves the canvas");
check(same(app.canvasDrag(box, -500, -500, false, canvas), { x: 0, y: 0, w: 50, h: 40 }), "a box moved past the top left leaves the canvas");
check(same(app.canvasDrag(box, 500, -500, true, canvas), { x: 20, y: 30, w: 300, h: 8 }), "a box resized too far leaves the canvas or vanishes");

const shown = app.canvasBoxes({ devices: [
  { id: "a", ours: true, placed: true, enabled: true, box }, { id: "b", placed: false, enabled: true, box },
  { id: "c", placed: true, enabled: false, box }, { id: "d", placed: true, enabled: true, box: { ...box, w: 9 } }, { id: "e", placed: true, enabled: true, box },
] }).map((d) => d.id).join("");
check(shown === "eda", `drawn are ${shown}, not e, d and ours on top`);

const kinds = Object.entries({ Fan: "fan", AIO: "fan", Strip: "strip", Cable: "strip", RAM: "inside", "Lighting Controller": "inside", Keyboard: "desk", Dongle: "desk", LCD: "desk", Other: "desk" });
for (const [type, group] of kinds) check(app.srgbGroup(type) === group, `a ${type} counts as ${app.srgbGroup(type)}`);
check(same(app.srgbSeen("00c8dcff0000"), ["#00c8dc", "#ff0000"]) && same(app.srgbSeen(undefined), []), "the colours of our lights are read wrongly");

const field = (more) => ({ dataset: { look: "x" }, ...more });
check(same(app.lookChange(field({ type: "number", value: "20", min: "1", max: "8" })), { look: { x: 8 } }), "a number outside its range is sent");
check(same(app.lookChange(field({ type: "checkbox", checked: false, value: "on" })), { look: { x: false } }), "a switch is not sent as on or off");
check(app.lookMarkup({ property: "look", label: "Look", type: "combobox", values: ["A", "B"] }).includes("<option>B</option>"), "a choice is missing");

const about = { address: "192.0.2.9", port: "3333", homeassistant_version: "1.0", key_needed: false };
const at = (more, hostname, host) => app.homeAssistantCard({ about: { ...about, ...more } }, { hostname, host });
check(at({}, "127.0.0.1", "127.0.0.1:3333").includes("http://192.0.2.9:3333/api/integrations/homeassistant"), "the command has an address that only this computer knows");
check(at({}, "desk.lan", "desk.lan:3333").includes("http://desk.lan:3333/api"), "the command does not use the address the page was opened with");
check(!at({}, "desk.lan", "desk.lan:3333").includes("X-RMEdiy-Key") && at({ key_needed: true }, "desk.lan", "desk.lan:3333").includes("X-RMEdiy-Key"), "the key is asked for at the wrong time");
check(at({ only_this_computer: true }, "localhost", "localhost:3333").includes("Bind IP"), "a RMEdiy nobody else can reach offers a command");

const plugin = { supported: true, installed: true, up_to_date: true, effect_up_to_date: true, candidates: ["x"] };
const card = (p, lighting = { running: true, effect: { name: "Aurora" } }) => app.signalRGBCard({ plugin: p }, lighting);
check(!card(plugin).includes("data-intg") && card(plugin).includes("Aurora"), "what is installed is offered again");
check(card({ ...plugin, up_to_date: false }).includes(">Update<"), "an old plugin offers no update");
check(card({ ...plugin, installed: false }).includes(">Install<"), "a missing plugin offers no installation");
check(!card({ ...plugin, installed: false }, { running: false }).includes("data-intg"), "it offers to install beside a SignalRGB that is not there");

if (failures || sandboxFailures.length) { sandboxFailures.forEach((f) => console.error(f)); process.exit(1); }
console.log("integrations check passed");
