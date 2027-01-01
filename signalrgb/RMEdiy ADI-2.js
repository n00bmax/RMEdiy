/* RMEdiy ADI-2 - a SignalRGB network device.
 *
 * The ADI-2's front-panel meters can be one of six colours. This makes that
 * colour a light SignalRGB owns, so the DAC joins whatever the rest of the
 * machine is doing: one canvas colour in, the nearest meter colour out.
 *
 * Built on the shape that is known to load on this rig (the earlier
 * RMECustom.js), with the parts that made it noisy or wrong replaced:
 *
 *   - it logged two lines per frame, so the device console scrolled
 *     continuously and told you nothing;
 *   - it hardcoded 127.0.0.1:3333 in the request while the controller
 *     carried an address nobody read;
 *   - it duplicated RMEdiy's six-colour table in JavaScript, so the console
 *     and the lights could disagree about what "amber" is;
 *   - an older copy sent a hardcoded /metercolor/3 on every Render, which is
 *     why the meters went monochrome and stayed there.
 *
 * RMEdiy now does the mapping, over POST /api/adi/metercolor/push, and
 * refuses the write unless its colour source is set to "signalrgb" - so its
 * own screen sampler and this plugin can never fight over the device.
 *
 * Install into the Plugins folder of SignalRGB's user directory. That is NOT
 * necessarily Documents\WhirlwindFX: the path is configurable, and on this
 * machine it is C:\SRGB\WhirlwindFX\Plugins. SignalRGB's log names the one it
 * really used - look for "Custom Plugin File Loaded for Path". Restart
 * SignalRGB afterwards; it scans on start.
 */

/* The canvas footprint.
 *
 * GRID x GRID virtual LEDs are sampled and averaged into the one colour the
 * ADI-2's meter can show. These three were used in Size(), Initialize() and
 * Render() but never declared, so the plugin threw a ReferenceError on load
 * and on every frame: SignalRGB created the subdevice and then nothing was
 * ever pushed. tools/signalrgb-smoke.mjs now runs the plugin against a stub
 * host so a missing identifier fails here instead of silently in the app. */
const GRID = 4;

const vLedNames = [];
const vLedPositions = [];
for (let y = 0; y < GRID; y++) {
	for (let x = 0; x < GRID; x++) {
		vLedNames.push(`LED ${y * GRID + x + 1}`);
		vLedPositions.push([x, y]);
	}
}

export function Name() { return "RMEdiy ADI-2"; }
export function Version() { return "2.2.0"; }
export function Type() { return "network"; }
export function Publisher() { return "n00bmax"; }
export function Size() { return [GRID, GRID]; }
export function DefaultPosition() { return [75, 70]; }
export function DefaultScale() { return 10.0; }
/* The lights are the device's own and not a subdevice's: SignalRGB reports and moves
 * only whole devices, so RMEdiy's layout editor could not reach them there. */
export function LedNames() { return vLedNames; }
export function LedPositions() { return vLedPositions; }

/* global controller:readonly device:readonly service:readonly */
/* global shutdownColor:readonly apiKey:readonly minInterval:readonly */
/* global verbose:readonly boost:readonly identify:readonly */

export function ControllableParameters() {
	return [
		{ property: "shutdownColor", group: "lighting", label: "Shutdown Color", description: "Applied when SignalRGB or the system shuts down", min: "0", max: "360", type: "color", default: "#000000" },
		{ property: "apiKey", group: "settings", label: "RMEdiy API key", description: "Leave blank when RMEdiy's auth mode is open", type: "textfield", default: "" },
		{ property: "minInterval", group: "settings", label: "Min ms between writes", description: "Render runs per frame; this is the floor on how often the DAC is written", type: "number", min: "50", max: "5000", default: "250" },
		{ property: "boost", group: "settings", label: "Boost dim colours", description: "The ADI-2 has hue but no brightness, so a dim colour is lifted to full before its nearest hue is picked. Near-greys are left alone", type: "boolean", default: "true" },
		{ property: "identify", group: "settings", label: "Answer identify pulses", description: "SignalRGB's Pulse Device flashes bright and dark; the ADI-2 cannot go dark, so a flash is answered by alternating two colours instead", type: "boolean", default: "true" },
		{ property: "verbose", group: "settings", label: "Log every frame", description: "Off by default - the old version scrolled the console continuously", type: "boolean", default: "false" },
	];
}

let lastKey = "";
let lastSentAt = 0;

/* SignalRGB hands ControllableParameters back as strings - a boolean set to
 * false arrives as "false", which is truthy. Every setting is read through
 * these, or it looks wired up and does nothing. */
function asBool(v) { return v === true || v === "true" || v === "1"; }
function asInt(v, fallback) {
	const n = parseInt(v, 10);
	return Number.isFinite(n) ? n : fallback;
}

export function Initialize() {
	lastKey = "";
	lastSentAt = 0;
	device.setName(controller.name);
	device.setSize([GRID, GRID]);
	device.setControllableLeds(vLedNames, vLedPositions);
	device.log(`[RMEdiy] ready, talking to ${endpoint()}`);
}

export function Render() {
	const rgb = averageCanvas();
	if (!rgb) return;

	if (asBool(identify) && identifying(rgb)) return;
	push(asBool(boost) ? boosted(rgb) : rgb, false);
}

/* Making SignalRGB's "Pulse Device" visible on a DAC that cannot go dark.
 *
 * Pulse Device identifies which device you are editing by flashing it. There
 * is no plugin hook for it - the engine does it by driving the canvas - so
 * what arrives here is the colour going bright, dark, bright, dark.
 *
 * The ADI-2's meters are always one of six colours. There is no "off", and
 * both ends of a white flash map to monochrome, so the DAC sits there
 * looking broken while every other device on the desk blinks. The only
 * channel it has is hue, so a flash is answered by alternating two colours
 * that cannot be mistaken for each other.
 *
 * Returns true when it has handled the frame itself. */
const FLASH_DARK = 40;
const FLASH_BRIGHT = 180;
const FLASH_WINDOW_MS = 2500;
const IDENTIFY_COLOURS = [[0, 255, 255], [255, 0, 0]]; // cyan, red

let flashEdges = [];
let wasBright = false;
let identifyStep = 0;

function identifying(rgb) {
	const brightness = (rgb[0] + rgb[1] + rgb[2]) / 3;
	const now = Date.now();
	const bright = brightness >= FLASH_BRIGHT;
	const dark = brightness <= FLASH_DARK;

	let rising = false;
	if (bright && !wasBright) {
		wasBright = true;
		rising = true;
		flashEdges.push(now);
	} else if (dark && wasBright) {
		wasBright = false;
	}
	flashEdges = flashEdges.filter((t) => now - t < FLASH_WINDOW_MS);

	// Two full bright/dark cycles in the window is a flash, not content.
	if (flashEdges.length < 2) return false;

	if (rising) {
		identifyStep++;
		const colour = IDENTIFY_COLOURS[identifyStep % IDENTIFY_COLOURS.length];
		device.log(`[RMEdiy] identify pulse -> ${colour.join(",")}`);
		push(colour, true);
	}
	return true;
}

/* What each light sees, as RRGGBB one after the other, for the layout in RMEdiy. */
let seen = "";

/* Mean canvas colour across the patch. */
function averageCanvas() {
	let r = 0, g = 0, b = 0, n = 0;
	seen = "";
	for (const [x, y] of vLedPositions) {
		const c = device.color(x, y);
		seen += [0, 1, 2].map((i) => (c?.[i] ?? 0).toString(16).padStart(2, "0")).join("");
		if (!c || c.length < 3) continue;
		r += c[0]; g += c[1]; b += c[2]; n++;
	}
	if (!n) return null;
	return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

/* Lift a dim but coloured sample to full brightness.
 *
 * The ADI-2 has six colours and no brightness, so for it the only usable
 * information in a colour is its hue. A dim blue and a bright blue should
 * both read as the nearest hue, but a dim one falls under the
 * near-black test and comes out monochrome instead.
 *
 * Only colours with real chroma are lifted. Scaling a near-grey would be
 * amplifying noise into an arbitrary hue, which is worse than saying grey. */
function boosted(rgb) {
	const max = Math.max(rgb[0], rgb[1], rgb[2]);
	const min = Math.min(rgb[0], rgb[1], rgb[2]);
	if (max === 0 || max >= 128 || max - min < 10) return rgb;
	const scale = 255 / max;
	return rgb.map((v) => Math.min(255, Math.round(v * scale)));
}

export function Shutdown() {
	// The last chance to set the colour, so force it past the rate limiter.
	push(hexToRgb(shutdownColor), true);
}

export function ImageUrl() { return ""; }

function endpoint() {
	const ip = (controller && controller.ip) || "127.0.0.1";
	const port = (controller && controller.port) || 3333;
	return `${ip}:${port}`;
}

/* Send a colour to RMEdiy, but only when it is worth sending.
 *
 * Render runs at the canvas frame rate. Writing every frame would put an HTTP
 * request and a SysEx message on the wire sixty times a second for a device
 * with six possible states. A change, plus a slow heartbeat so a restarted
 * RMEdiy catches up, is enough. */
function push(rgb, force) {
	const key = rgb.join(",");
	const now = Date.now();
	const interval = Math.max(50, asInt(minInterval, 250));

	if (!force) {
		if (key === lastKey && now - lastSentAt < 5000) return;
		if (key !== lastKey && now - lastSentAt < interval) return;
	}
	lastKey = key;
	lastSentAt = now;

	if (asBool(verbose)) device.log(`[RMEdiy] canvas ${key}`);

	const xhr = new XMLHttpRequest();
	xhr.open("POST", `http://${endpoint()}/api/adi/metercolor/push`, true);
	xhr.setRequestHeader("Content-Type", "application/json");
	// RMEdiy reads X-RMEdiy-Key (or Authorization: Bearer), not X-API-Key.
	// The wrong name was harmless for as long as SignalRGB ran on the same
	// machine as RMEdiy, because loopback is admin via auth.trusted_networks
	// and the key was never examined. Point the plugin at another host, or
	// take loopback out of trusted_networks, and every push 401s.
	if (apiKey) xhr.setRequestHeader("X-RMEdiy-Key", apiKey);
	xhr.onreadystatechange = () => {
		if (xhr.readyState !== 4) return;
		if (xhr.status === 409) {
			device.log("[RMEdiy] colour source is not \"signalrgb\"; set it in RMEdiy's Setup page");
		} else if (xhr.status < 200 || xhr.status >= 300) {
			device.log(`[RMEdiy] push failed (${xhr.status}): ${xhr.responseText}`);
			lastKey = ""; // let the next frame retry rather than sitting on it
		} else if (asBool(verbose)) {
			device.log(`[RMEdiy] ${xhr.responseText}`);
		}
	};
	xhr.send(JSON.stringify({ r: rgb[0], g: rgb[1], b: rgb[2], by: "signalrgb", lights: seen }));
}

function hexToRgb(hex) {
	const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex || ""));
	if (!m) return [0, 0, 0];
	return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

// ----------------------------------------------------------- Discovery

/* A network plugin has no VID/PID for SignalRGB to match against, so the
 * discovery service is what brings the device into existence. RMEdiy
 * publishes no mDNS record, so there is nothing to search for: announce one
 * controller for the saved address, and let "add device by IP" change it. */
export class DiscoveryService {
	constructor() {
		this.IconUrl = "";
		this.announced = false;
	}

	Initialize() {
		service.log("[RMEdiy] discovery starting");
	}

	Update() {
		if (this.announced) return;
		this.announced = true;
		this.Discovered();
	}

	Discovered() {
		const saved = this.savedAddress();
		this.announce(saved.ip, saved.port);
	}

	savedAddress() {
		const ip = service.getSetting("rmediy", "ip");
		const port = service.getSetting("rmediy", "port");
		return { ip: ip || "127.0.0.1", port: Number(port) || 3333 };
	}

	/* SignalRGB's "add device by IP" box. Accepts "10.0.0.5" or
	 * "10.0.0.5:3344"; the port is RMEdiy's HTTP port, not an OSC one. */
	ForceDiscover(address) {
		if (!address) return;
		const [ip, port] = String(address).trim().split(":");
		if (!ip) return;
		service.saveSetting("rmediy", "ip", ip);
		service.saveSetting("rmediy", "port", String(Number(port) || 3333));
		this.announce(ip, Number(port) || 3333);
	}

	announce(ip, port) {
		const id = "RMEdiyADI2";
		const existing = service.getController ? service.getController(id) : undefined;
		if (existing) {
			existing.ip = ip;
			existing.port = port;
			if (service.updateController) service.updateController(existing);
			return;
		}
		const cont = { id, name: "RMEdiy ADI-2", ip, port };
		if (service.addController) service.addController(cont);
		if (service.announceController) service.announceController(cont);
		service.log(`[RMEdiy] announced at ${ip}:${port}`);
	}
}
