/* Capture the console's views as PNGs, for the README and release notes.
 *
 * Chrome's --screenshot flag can only load a URL and photograph the viewport,
 * which is not enough here: a meter face is chosen in localStorage rather than
 * by URL, so the VU and Dorrough walls are unreachable that way, and a view
 * taller than the window gets cut off. This drives Chrome over the DevTools
 * protocol instead - Node 24 has a WebSocket client built in, so that needs no
 * dependency - which can set the options first and capture the full page.
 *
 *   node tools/shoot-console.mjs [--base http://127.0.0.1:3333] [--out DIR]
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : dflt;
};
const BASE = arg("base", "http://127.0.0.1:3333");
const OUT = arg("out", "docs/img");
const SCALE = Number(arg("scale", "2"));   // 2 for a crisp capture, 1 to keep a repo small
const ONLY = arg("only", "");              // parts of file names, with commas between them
const PORT = Number(arg("port", "9333"));   // another one for each run at the same time

const CHROME_CANDIDATES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];

const clickFace = (face) => `(() => {
  const btns = [...document.querySelectorAll('#overview [data-style="' + ${JSON.stringify(face)} + '"]')];
  if (!btns.length) return "no " + ${JSON.stringify(face)} + " button on this view";
  btns[0].click();
  return ${JSON.stringify(face)} + " selected";
})()`;

/* Help on, and its card open for one part of the page. */
const helpOver = (find) => `(() => {
  const part = (${find})();
  if (!part) throw new Error("nothing to explain on this view");
  // Taking the picture scrolls the page, which would close the card.
  window.scrollTo(0, 0);
  window.addEventListener("scroll", (event) => event.stopImmediatePropagation(), true);
  setHelp(true);
  document.querySelector("#toast").classList.remove("show");
  setTimeout(() => part.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })), 300);
  return "help on " + (part.getAttribute("aria-label") || part.textContent.trim().slice(0, 40));
})()`;
/* The ADI-2's display needs a source, which each browser chooses for itself. */
const feedDisplay = `(() => {
  const feed = overviewMonitor.feeds().find((f) => /Spotify/.test(f.name));
  if (!feed) return "nothing to feed the ADI-2's display";
  overviewMonitor.setFeed("adi:3", feed.id);
  return "display fed";
})()`;
/* Monitor control with the ADI-2, which has its source, and the first outputs. Each browser
 * chooses those for itself as well. */
const withOutputs = (face) => `(() => {
  ${feedDisplay};
  const outputs = overviewMonitor.targets().filter((t) => t.group === "Outputs").slice(0, 6).map((t) => t.id);
  overviewMonitor.model.selected = ["adi:3", ...outputs];
  overviewMonitor.update();
  return ${clickFace(face)};
})()`;
/* Trim on the channel that feeds the most outputs. A choice of this browser: the desk
 * is not touched. */
const trimBusiest = `() => {
  const ch = state.channels.filter((c) => c.type !== "output")
    .sort((a, b) => openSendsOf(b.key).length - openSendsOf(a.key).length)[0];
  if (!trimOn(ch)) toggleTrim(ch);
  const strip = document.querySelector('.strip[data-key="' + ch.key + '"]');
  strip?.scrollIntoView({ inline: "center", block: "nearest" });
  return strip?.querySelector("[data-trim]");
}`;

/* Each shot: the view's hash, and the meter options to put in localStorage
 * first. The options are the point of several of them - the same view with a
 * different face is a different picture. */
// Every picture shows peak and RMS together, measured after the effects.
const METERS = { mixerMeters: "both", mixerBalance: true, mixerPoint: "post", meterPoint: "post", dorroughMode: "loudness" };
/* Two dashboards, each for one job, with the channels of the rig the pictures are taken on.
 * A channel that is not there is left out. */
const SPEAKERS = { lay: "7.1", spk: "L:out/0,R:out/1,C:out/2,LFE:out/3,SL:out/4,SR:out/5,RL:out/6,RR:out/7" };
const SOURCE = "pb/62";
const THEATRE = { name: "Home theatre", items: [
  { t: "scope", x: 0, y: 0, w: 4, h: 9, o: SPEAKERS },
  { t: "faces", x: 4, y: 0, w: 8, h: 9, o: { ...SPEAKERS, face: "analogue", title: "Speakers" } },
  { t: "quickmix", x: 0, y: 9, w: 8, h: 8, o: { chans: "out/0,out/1,out/2,out/3,out/4,out/6" } },
  { t: "hardware", x: 8, y: 9, w: 4, h: 4 }, { t: "spectrogram", x: 8, y: 13, w: 4, h: 4, o: { minutes: "1" } },
] };
const ANALYSER = { name: "Analyser", items: [
  { t: "meters", x: 0, y: 0, w: 8, h: 6, o: { chans: SOURCE, face: "analogue", title: "Playing" } },
  { t: "phase", x: 8, y: 0, w: 4, h: 6 },
  { t: "curve", x: 0, y: 6, w: 8, h: 6 }, { t: "stereo", x: 8, y: 6, w: 4, h: 6, o: { chan: SOURCE, minutes: "1" } },
  { t: "loudness", x: 0, y: 12, w: 5, h: 5, o: { chans: `${SOURCE},out/0,out/1,out/6` } }, { t: "spectrogram", x: 5, y: 12, w: 7, h: 5, o: { minutes: "1" } },
] };
const SHOTS = [
  { file: "console-overview.png", view: "overview", opts: {}, w: 1600, h: 1000,
    face: "analogue", action: withOutputs("analogue") },
  { file: "console-mixer.png", view: "mixer", opts: {}, w: 1600, h: 1300 },
  {
    file: "console-submix.png", view: "mixer", opts: {}, w: 1600, h: 1300,
    /* Pick the output that lights the most sources, rather than a fixed one:
     * which output carries a real submix differs per rig, and a screenshot of
     * an empty selection demonstrates nothing. */
    action: `(() => {
      const outs = [...document.querySelectorAll('.strip[data-bus="output"]')]
        .filter((s) => s.dataset.submixable !== "0");
      let best = null, bestLit = -1;
      for (const s of outs) {
        s.click();
        const lit = document.querySelectorAll('.strip[data-routed="1"]').length;
        if (lit > bestLit) { bestLit = lit; best = s; }
        s.click();
      }
      if (best) best.click();
      return best ? best.querySelector(".strip-name")?.textContent + " / " + bestLit + " sources" : "none";
    })()`,
  },
  /* With Show connections off the Hardware page is four product photographs,
     which is the one state of it that shows nothing RMEdiy knows - the
     panels then display whatever RME's press shot had lit. The toggle is
     what the page is for, so the screenshot takes it on. */
  { file: "console-hardware.png", view: "hardware", opts: {}, w: 1600, h: 1220, settle: 6000,
    action: `(() => {
      ${feedDisplay};
      const t = document.querySelector("#rig-conns");
      if (!t) return "no connections toggle";
      if (!t.classList.contains("is-on")) t.click();
      return t.classList.contains("is-on") ? "show connections on" : "toggle did not take";
    })()` },
  { file: "console-diagrams.png", view: "hardware", opts: {}, w: 1600, h: 1260,
    action: `(() => { document.querySelector('#rig-view [data-view="diagrams"]').click(); return "block diagrams"; })()` },
  { file: "console-surround-patch.png", view: "surround", opts: {}, w: 1600, h: 900,
    action: `(() => {
      const b = document.querySelector("#surround-patch-open");
      if (!b) return "no patch button";
      b.click();
      return document.querySelector("#surround-patch")?.open ? "patch sheet open" : "sheet did not open";
    })()` },
  /* The meter face is state.meterStyle, held in memory rather than in
   * localStorage, so it cannot be seeded - the button has to be clicked. */
  { file: "console-meters-dorrough.png", view: "overview", opts: {}, w: 1600, h: 1100,
    face: "dorrough", action: withOutputs("dorrough") },
  { file: "console-dash.png", view: "dash", opts: {}, w: 1600, h: 1000, board: THEATRE, wait: 62000,
    action: feedDisplay },
  /* The editor is per channel, so the shot picks an output: it is the only
   * bus that carries a room EQ, which is the half of the sheet a picture of
   * an input would not show at all. */
  { file: "console-channel.png", view: "mixer", opts: {}, w: 1600, h: 1300,
    action: `(() => {
      const s = [...document.querySelectorAll('.strip[data-bus="output"]')]
        .find((x) => x.querySelector('[data-edit="eq"]'));
      if (!s) throw new Error("no output strip with an EQ chip");
      s.querySelector('[data-edit="eq"]').click();
      return s.querySelector(".strip-name")?.textContent ?? "opened";
    })()` },
  { file: "console-device.png", view: "device", opts: {}, w: 1600, h: 760,
    action: `(() => {
      const d = [...document.querySelectorAll("#device-rail [data-device]")]
        .find((x) => /ufx|fireface|totalmix/i.test(x.textContent));
      if (!d) throw new Error("no totalmix device in the rail");
      d.click();
      return d.textContent.trim().slice(0, 40);
    })()` },
  { file: "console-lighting.png", view: "overview", opts: {}, w: 1600, h: 1000, clip: "#over-lighting",
    action: `(() => { document.querySelector(".over-colour").open = true; return "lighting open"; })()` },
  { file: "console-adi.png", view: "adi", opts: {}, w: 1600, h: 1100 },
  { file: "classic-overview.png", view: "overview", opts: {}, w: 1600, h: 1000, theme: "classic",
    face: "dorrough", action: withOutputs("dorrough") },
  { file: "classic-mixer.png", view: "mixer", opts: {}, w: 1600, h: 1300, theme: "classic" },
  { file: "console-help.png", view: "mixer", opts: {}, w: 1600, h: 1300, action: helpOver(trimBusiest) },
  { file: "classic-mixer-help.png", view: "mixer", opts: {}, w: 1600, h: 1300, theme: "classic",
    action: helpOver(`() => [...document.querySelectorAll("#mixer .strip")].filter((s) => /^Main/.test(s.textContent.trim()))
      .map((s) => [...s.querySelectorAll("button")].find((b) => b.textContent.trim() === "EQ")).find(Boolean)`) },
  { file: "classic-help.png", view: "adi", opts: {}, w: 1600, h: 1000, theme: "classic",
    action: helpOver(`() => [...document.querySelectorAll("#adi [data-setting]")]
      .find((row) => /crossfeed/i.test(row.dataset.setting) && row.offsetParent && row.getBoundingClientRect().bottom < 900)
      || [...document.querySelectorAll("#adi [data-setting]")].find((row) => row.offsetParent)`) },
  { file: "classic-meters.png", view: "overview", opts: {}, w: 1600, h: 1100, theme: "classic",
    face: "analogue", action: withOutputs("analogue") },
  { file: "classic-surround.png", view: "surround", opts: {}, w: 1600, h: 900, theme: "classic" },
  { file: "classic-dash.png", view: "dash", opts: {}, w: 1600, h: 1000, board: ANALYSER, wait: 62000, theme: "classic", face: "dorrough" },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpTargets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new CDP(ws);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      const p = c.pending.get(msg.id);
      if (!p) return;
      c.pending.delete(msg.id);
      msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result);
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  close() { this.ws.close(); }
}

async function main() {
  const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!chrome) { console.error("no Chrome found; looked in:\n  " + CHROME_CANDIDATES.join("\n  ")); process.exit(2); }

  // Fail early and clearly if the console is not up, rather than capturing
  // five pictures of an error page.
  try {
    const r = await fetch(`${BASE}/api/console/stats`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (err) { console.error(`cannot reach the console at ${BASE}: ${err.message}`); process.exit(2); }

  mkdirSync(OUT, { recursive: true });
  const profile = join(process.env.TEMP || "/tmp", `rmediy-shoot-${process.pid}`);

  const proc = spawn(chrome, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--mute-audio",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "about:blank",
  ], { stdio: "ignore" });

  let targets = null;
  for (let i = 0; i < 50 && !targets; i++) {
    await sleep(200);
    try { targets = (await cdpTargets()).filter((t) => t.type === "page"); } catch { /* not up yet */ }
  }
  if (!targets?.length) { proc.kill(); console.error("Chrome never exposed a page target"); process.exit(2); }

  const cdp = await CDP.open(targets[0].webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  const shots = SHOTS.filter((s) => !ONLY || ONLY.split(",").some((part) => s.file.includes(part)));
  for (const shot of shots) {
    await cdp.send("Emulation.setDeviceMetricsOverride",
      { width: shot.w, height: shot.h, deviceScaleFactor: SCALE, mobile: false });

    // Seed the options, then load the view. Writing them before the first
    // paint matters: boot() reads localStorage once.
    await cdp.send("Page.navigate", { url: `${BASE}/` });
    await sleep(1500);
    await cdp.send("Runtime.evaluate", {
      expression: `(() => {
        const cur = JSON.parse(localStorage.getItem("rmediy.meterOpts") || "{}");
        localStorage.setItem("rmediy.meterOpts", JSON.stringify({ ...cur, ...${JSON.stringify({ ...METERS, ...shot.opts })} }));
        // The face is its own key, not part of meterOpts, and it persists -
        // so clicking VU for one shot left every later shot on VU, and the
        // dash came out showing a Dorrough wall. Set it for every shot.
        localStorage.setItem("rmediy.meterStyle", ${JSON.stringify(shot.face || "digital")});
        const board = ${JSON.stringify(shot.board || null)};
        if (board) localStorage.setItem("rmediy.dashboards", JSON.stringify({ active: "shot", list: [{ id: "shot", ...board }] }));
        else localStorage.removeItem("rmediy.dashboards");
        localStorage.setItem("rmediy.theme", ${JSON.stringify(shot.theme || "dark")});
      })()`,
    });
    /* A Page.navigate whose URL differs only in the fragment is a
     * same-document navigation: the view changes, because app.js routes on
     * hashchange, but boot() never runs again - so the settings written
     * above are never read, and every shot after the first kept whichever
     * meter face the run had last clicked. The query makes each shot a
     * different document, so it is a real load. A Page.reload instead
     * raced the navigate and reloaded the URL before it. */
    await cdp.send("Page.navigate", { url: `${BASE}/?shot=${shot.file}#${shot.view}` });
    // Long enough for the websocket to connect, the dump to land and the
    // ballistics to settle: a meter caught mid-attack reads as a bug.
    await sleep(shot.wait || 6000);

    // Taking a picture resizes the page, and for one frame the browser leaves
    // out the contents of channels it counted as outside it.
    await cdp.send("Runtime.evaluate", { expression: `document.head.append(Object.assign(
      document.createElement("style"), { textContent: ".strip { content-visibility: visible !important; }" }))` });
    if (shot.action) {
      const r = await cdp.send("Runtime.evaluate", { expression: shot.action, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`${shot.file}: ${r.exceptionDetails.text}`);
      shot.note = r.result?.value;
      await sleep(shot.settle || (shot.clip ? 5000 : 1200));
    }

    // Navigating to #view scrolls that element into position, which cuts the
    // header off the top of the picture.
    await cdp.send("Runtime.evaluate", { expression: "window.scrollTo(0, 0)" });
    await sleep(400);

    const { contentSize } = await cdp.send("Page.getLayoutMetrics");
    // One part of a page, with a little room around it.
    const part = shot.clip && (await cdp.send("Runtime.evaluate", { returnByValue: true,
      expression: `(() => { const r = document.querySelector(${JSON.stringify(shot.clip)}).getBoundingClientRect(); return { x: r.x - 8, y: r.y + scrollY, width: r.width + 16, height: r.height + 8 }; })()` })).result.value;
    const { data } = await cdp.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: part ? { ...part, scale: SCALE } : { x: 0, y: 0, width: shot.w, height: Math.min(contentSize.height, shot.h), scale: SCALE },
    });
    const path = join(OUT, shot.file);
    writeFileSync(path, Buffer.from(data, "base64"));
    console.log(`  ${shot.file.padEnd(30)} ${shot.view.padEnd(9)} ${(Buffer.from(data, "base64").length / 1024).toFixed(0).padStart(4)} kB${shot.note ? "  // " + shot.note : ""}`);
  }

  cdp.close();
  proc.kill();
  // Windows holds the profile open for a moment after Chrome exits.
  for (let i = 0; i < 12 && existsSync(profile); i++) {
    await sleep(400);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* try again */ }
  }
  if (existsSync(profile)) console.warn(`left a Chrome profile at ${profile}`);
  console.log(`\nwrote ${shots.length} images to ${OUT}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
