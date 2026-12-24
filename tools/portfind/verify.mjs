// Draw the port table that app.js actually ships, over the photograph
// it describes, at whatever zoom is asked for.
//
// The page renders these markers at about 800px wide, where a socket is
// 17px and a three-pixel error is invisible. The photographs are 1400px
// and the markers are fractions, so they can be drawn as large as
// needed - and an error that is invisible on the page is obvious here.
//
//   node tools/portfind/verify.mjs adi8qs-back .tmp/qs.png 0.0 0.5
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const SLUG = process.argv[2];                 // e.g. adi8qs-back
const OUT = process.argv[3];
const X0 = Number(process.argv[4] ?? 0), X1 = Number(process.argv[5] ?? 1);
const W = Number(process.env.PORTFIND_WIDTH ?? 2400);

// Scratch files go beside the output, so the tool needs no path from
// anyone's machine baked into it.
const VFDIR = dirname(OUT);

// Pull the device's entry out of RIG_PORTS by bracket matching, so the
// table stays the single source and this never drifts from it.
const src = readFileSync("web_static/app.js", "utf8");
const key = SLUG.replace(/-(front|back)$/, "");
const face = SLUG.endsWith("-front") ? "front" : "back";
const at = src.indexOf(`  ${key}: [`, src.indexOf("const RIG_PORTS"));
if (at < 0) throw new Error(`no RIG_PORTS entry for ${key}`);
let depth = 0, end = at;
for (let i = src.indexOf("[", at); i < src.length; i++) {
  if (src[i] === "[") depth++;
  else if (src[i] === "]") { depth--; if (!depth) { end = i; break; } }
}
const body = src.slice(at, end);

const ports = [...body.matchAll(/\{[^{}]*\}/g)].map((m) => {
  const o = {};
  for (const f of m[0].matchAll(/(\w+):\s*(?:"((?:[^"\\]|\\.)*)"|([-\d.]+))/g)) {
    o[f[1]] = f[2] !== undefined ? f[2] : Number(f[3]);
  }
  return o;
}).filter((p) => (p.face || "back") === face);

const marks = ports.map((p, i) => {
  const w = p.w ?? p.r, h = p.h;
  const geom = p.w
    ? `width:${p.w * 100}%;height:${(p.h ?? p.w / 3) * 100}%;`
    : `width:${(p.r ?? 0.026) * 100}%;aspect-ratio:1;border-radius:50%;`;
  const clip = p.clip ? `clip-path:${p.clip};` : "";
  return `
  <div class="m" style="left:${p.x * 100}%;top:${p.y * 100}%;${geom}${clip}"></div>
  <div class="t" style="left:${p.x * 100}%;top:${p.y * 100}%">${i}</div>`;
}).join("");

const html = `<!DOCTYPE html><html><head><style>
  html,body{margin:0;background:#0b0f14;}
  #clip{width:${W}px;overflow:hidden;}
  #wrap{position:relative;width:${(W / (X1 - X0)).toFixed(2)}px;
    margin-left:${(-X0 * W / (X1 - X0)).toFixed(2)}px;}
  #wrap img{width:100%;display:block;}
  .m{position:absolute;transform:translate(-50%,-50%);box-sizing:border-box;
     background:rgba(0,229,255,0.30);border:1px solid rgba(0,229,255,0.95);}
  .t{position:absolute;transform:translate(-50%,-50%);color:#ff3b6b;
     font:700 12px monospace;text-shadow:0 0 3px #000,0 0 3px #000;}
</style></head><body><div id="clip"><div id="wrap">
  <img src="http://127.0.0.1:3333/img/${SLUG}.png">${marks}
</div></div></body></html>`;

const file = `${VFDIR}/vf-${SLUG}.html`;
writeFileSync(file, html);

const dir = `${VFDIR}/cdp-${Date.now()}`;
const chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless=new", "--remote-debugging-port=9371", `--user-data-dir=${dir}`,
   `--window-size=${W},1400`, "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(2500);
const list = await (await fetch("http://127.0.0.1:9371/json/list")).json();
const ws = new WebSocket(list.find((t) => t.type === "page").webSocketDebuggerUrl);
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) pend.get(m.id)(m.result); };
const send = (m, p = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
await new Promise((r) => ws.onopen = r);
await send("Page.enable");
await send("Page.navigate", { url: "file:///" + file });
await wait(3500);
const b = await send("Runtime.evaluate", { expression:
  `(()=>{const r=document.getElementById("clip").getBoundingClientRect();
   return JSON.stringify({x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height});})()`,
  returnByValue: true });
const shot = await send("Page.captureScreenshot", { format: "png", clip: { ...JSON.parse(b.result.value), scale: 1 }, captureBeyondViewport: true });
writeFileSync(OUT, Buffer.from(shot.data, "base64"));
console.log("wrote", OUT, "with", ports.length, `${face} ports from RIG_PORTS.${key}`);
ws.close(); chrome.kill();
