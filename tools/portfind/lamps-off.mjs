/* Paint every lamp on the front panel pictures unlit.
 *
 *   node tools/portfind/lamps-off.mjs [slug ...]     with RMEdiy running
 *
 * The press pictures were taken with lamps on. A cover drawn over a lamp in the
 * page cannot hide its glow at every size: scaled down, the glow spreads past
 * the cover. Done here once, at full resolution, an unlit lamp needs nothing
 * drawn over it. The lamp positions come from the page's own tables. A new
 * picture has to be done once; doing one again changes nothing that shows. */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const only = process.argv.slice(2);
const chrome = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const base = process.env.RMEDIY || "http://127.0.0.1:3333";

/* Runs in the page. */
async function lampsOff(slugs) {
  const out = [];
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
  for (const photo of RIG_PHOTOS) {
    if (slugs.length && !slugs.includes(photo.slug)) continue;
    const style = RIG_PANELS[photo.slug]?.lamps || RIG_LED_STYLE[photo.slug];
    const lamps = rigLedsFor(photo.slug, rigScanFor(photo.slug));
    const src = performance.getEntriesByType("resource").map((e) => e.name)
      .find((n) => n.includes(`/img/${photo.slug}-front.`));
    if (!style || !lamps.length) { out.push({ slug: photo.slug, skipped: "no lamps in its table" }); continue; }
    let img = null;
    for (const url of [src, `/img/${photo.slug}-front.webp`, `/img/${photo.slug}-front.png`]) {
      if (!url) continue;
      const probe = new Image();
      probe.src = url;
      try { await probe.decode(); img = probe; break; } catch { /* the other format */ }
    }
    if (!img) { out.push({ slug: photo.slug, skipped: "picture not found" }); continue; }
    const w = img.naturalWidth, h = img.naturalHeight;
    const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const shot = ctx.getImageData(0, 0, w, h);
    const from = new Uint8ClampedArray(shot.data);
    const to = shot.data;
    const discs = lamps.map((l) => ({
      x: l.x * w, y: l.y * h, r: (l.r || style.size / 2) * w, tone: l.tone, dark: Boolean(l.dark),
      off: rgb(l.off ?? (l.dark ? style.offDark : style.off?.[l.tone]) ?? "#0b2b16"),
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
        const mix = Math.min(1, Math.max(0, (much - start) / 10));
        if (mix) for (let c = 0; c < 3; c += 1) to[i + c] = to[i + c] * (1 - mix) + panel[c] * mix;
      });
    }
    for (const d of discs) {
      each(d, d.r + 1, (x, y, at, i) => {
        const mix = Math.min(1, Math.max(0, d.r + 0.5 - at));
        for (let c = 0; c < 3; c += 1) to[i + c] = to[i + c] * (1 - mix) + d.off[c] * mix;
      });
    }
    ctx.putImageData(shot, 0, 0);
    const png = /\.png/.test(img.src);
    out.push({ slug: photo.slug, lamps: discs.length, size: `${w}x${h}`, file: `${photo.slug}-front.${png ? "png" : "webp"}`,
      data: canvas.toDataURL(png ? "image/png" : "image/webp", 0.93).split(",")[1] });
  }
  return out;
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
await send("Page.navigate", { url: `${base}/#rig` });
await sleep(4000);
const reply = await send("Runtime.evaluate", { expression: `(${lampsOff})(${JSON.stringify(only)})`, awaitPromise: true, returnByValue: true });
const done = reply.result?.result?.value;
if (!done) { console.error(reply.result?.exceptionDetails?.exception?.description || "no answer from the page"); process.exitCode = 1; }
for (const r of done || []) {
  if (r.data) writeFileSync(new URL(`../../web_static/img/${r.file}`, import.meta.url), Buffer.from(r.data, "base64"));
  console.log(r.slug, r.skipped || `${r.lamps} lamps, ${r.size}, ${r.file}`);
}
await send("Browser.close");
clearTimeout(stop);
proc.kill();
process.exit();
