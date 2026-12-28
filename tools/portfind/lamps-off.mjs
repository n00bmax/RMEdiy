/* Paint every lamp on the front panel pictures unlit.
 *
 *   node tools/portfind/lamps-off.mjs [--from folder] [unit ...]
 *
 * The press pictures were taken with lamps on. A cover drawn over a lamp in the
 * page cannot hide its glow at every size: scaled down, the glow spreads past
 * the cover. Done here once, at full resolution, an unlit lamp needs nothing
 * drawn over it. The lamps come from the unit's map, <unit>-front.svg. Give an
 * original picture with --from to do one again. */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const only = process.argv.slice(2);
const images = "web_static/img";
const from = only[0] === "--from" ? only.splice(0, 2)[1] : images;
const readPanelMap = new Function(`${readFileSync("web_static/js/panel-map.js", "utf8")}; return readPanelMap;`)();
// The same unlit lamp on every unit, whatever light its picture was taken in.
const OFF = { green: "#12391b", amber: "#3f3a12", red: "#451b1a", blue: "#1b3158" };
const chrome = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";

/* Runs in the page. */
async function lampsOff(src, map, window_, OFF) {
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  // How far a pixel leans to a lamp's colour. Grey and white print come out at
  // about nothing, and so do the blue panels except against a blue lamp, which
  // is why a pixel is compared with the panel beside the lamp.
  const lean = {
    green: (r, g, b) => g - (r + b) / 2,
    amber: (r, g, b) => (r + g) / 2 - b,
    red: (r, g, b) => r - (g + b) / 2,
    blue: (r, g, b) => Math.min(g, b) - r,
  };
  const img = new Image();
  img.src = src;
  await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight;
  const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const shot = ctx.getImageData(0, 0, w, h);
  const from = new Uint8ClampedArray(shot.data);
  const to = shot.data;
  const discs = map.lamps.map((l) => ({
    x: l.box.x, y: l.box.y, r: l.box.w / 2, tone: l.tone, dark: !l.box.round,
    off: rgb(l.box.round ? OFF[l.tone] : window_),
  }));
  const near = (x, y, scale) => discs.some((d) => Math.hypot(x - d.x, y - d.y) < d.r * scale);
  const each = (d, reach, fn) => {
    for (let y = Math.max(0, Math.floor(d.y - reach)); y <= Math.min(h - 1, d.y + reach); y += 1) {
      for (let x = Math.max(0, Math.floor(d.x - reach)); x <= Math.min(w - 1, d.x + reach); x += 1) {
        const at = Math.hypot(x - d.x, y - d.y);
        if (at <= reach) fn(x, y, at, (y * w + x) * 4);
      }
    }
  };
  for (const d of discs) {
    // The panel beside this lamp: the middle value of what is not lamp-coloured.
    const ring = [];
    each(d, d.r * 4, (x, y, at, i) => {
      if (at > d.r * 2 && !near(x, y, 1.6) && (d.tone === "blue" || lean[d.tone](from[i], from[i + 1], from[i + 2]) < 6)) {
        ring.push([from[i], from[i + 1], from[i + 2]]);
      }
    });
    const panel = d.dark || ring.length < 8 ? d.off
      : [0, 1, 2].map((c) => ring.map((p) => p[c]).sort((a, b) => a - b)[ring.length >> 1]);
    const start = d.dark ? 2 : Math.max(6, lean[d.tone](...panel) + (d.tone === "blue" ? 30 : 6));
    each(d, d.r * 3, (x, y, at, i) => {
      const much = lean[d.tone](from[i], from[i + 1], from[i + 2]);
      // Right round a lamp its glow can be white, which leans to no colour. Small
      // lamps have their label closer.
      const pale = !d.dark && at < d.r * (d.r > 7 ? 2 : 1.4) ? (from[i] + from[i + 1] + from[i + 2] - panel[0] - panel[1] - panel[2]) / 3 - 6 : 0;
      const mix = Math.min(1, Math.max(0, much - start, pale) / 10);
      if (mix) for (let c = 0; c < 3; c += 1) to[i + c] = to[i + c] * (1 - mix) + panel[c] * mix;
    });
  }
  for (const d of discs) {
    if (d.dark) continue;
    // A lens: a little light at the top left, a dark edge.
    each(d, d.r + 1, (x, y, at, i) => {
      const mix = Math.min(1, Math.max(0, d.r + 0.5 - at));
      const shade = 1 + 0.45 * Math.max(0, 1 - Math.hypot(x - d.x + d.r * 0.3, y - d.y + d.r * 0.35) / d.r)
        - 0.45 * Math.max(0, at / d.r - 0.65);
      for (let c = 0; c < 3; c += 1) to[i + c] = to[i + c] * (1 - mix) + d.off[c] * shade * mix;
    });
  }
  ctx.putImageData(shot, 0, 0);
  const png = src.startsWith("data:image/png");
  return canvas.toDataURL(png ? "image/png" : "image/webp", 0.93).split(",")[1];
}

const proc = spawn(chrome, ["--headless=new", "--disable-gpu", "--remote-debugging-port=0", "--no-first-run",
  `--user-data-dir=${mkdtempSync(join(tmpdir(), "rmediy-lamps-"))}`, "about:blank"], { windowsHide: true });
const stop = setTimeout(() => { proc.kill(); console.error("timed out"); process.exit(1); }, 50000);
const port = await new Promise((resolve, reject) => {
  proc.stderr.on("data", (d) => { const m = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(d); if (m) resolve(m[1]); });
  proc.on("exit", () => reject(new Error("Chrome did not start")));
});
const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((p) => p.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let id = 0;
const waiting = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); waiting.delete(m.id); };
const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
await send("Page.enable");
for (const name of readdirSync(images).filter((n) => n.endsWith("-front.svg"))) {
  const slug = name.replace("-front.svg", "");
  if (only.length && !only.includes(slug)) continue;
  const svg = readFileSync(join(images, name), "utf8");
  const map = readPanelMap(svg);
  const file = /<image href="([^"]+)"/.exec(svg)[1];
  if (!map.lamps.length || !existsSync(join(from, file))) { console.log(slug, map.lamps.length ? "no picture there" : "no lamps on its map"); continue; }
  const src = `data:image/${file.split(".").pop()};base64,${readFileSync(join(from, file)).toString("base64")}`;
  const args = [src, map, /data-window="([^"]+)"/.exec(svg)?.[1] || "#000000", OFF].map((v) => JSON.stringify(v)).join(",");
  const reply = await send("Runtime.evaluate", { expression: `(${lampsOff})(${args})`, awaitPromise: true, returnByValue: true });
  const data = reply.result?.result?.value;
  if (!data) { console.error(slug, reply.result?.exceptionDetails?.exception?.description || "no answer"); process.exitCode = 1; continue; }
  writeFileSync(join(images, file), Buffer.from(data, "base64"));
  console.log(slug, `${map.lamps.length} lamps, ${file}`);
}
await send("Browser.close");
clearTimeout(stop);
proc.kill();
process.exit();
