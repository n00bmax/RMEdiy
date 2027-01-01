/* SignalRGB: the effect, its brightness, and where the devices stand on its canvas.
 * The ADI-2's own device can be moved here, and the others once that is ticked. SignalRGB
 * takes no new place for a fan or a strip. */
let srgbMoveAll = false; // never remembered, so nothing of another device moves by accident
let srgb = null;
let srgbAt = -Infinity;
let srgbBusy = false;
async function loadSignalRGB(force = false) {
  if (srgbBusy || (!force && performance.now() - srgbAt < 3000)) return;
  srgbBusy = true;
  srgbAt = performance.now();
  try { srgb = await request("/api/signalrgb"); } catch (err) { srgb = { running: false, note: err.message }; }
  srgbBusy = false;
}
async function setSignalRGB(change, label) {
  try { srgb = await request("/api/signalrgb", { method: "POST", body: JSON.stringify(change) }); }
  catch (err) { notify(`${label}: ${err.message}`, "error"); loadSignalRGB(true); }
}
/* The place a drag leads to. Ours keeps its size when moved and its corner when resized. */
function canvasDrag(box, dx, dy, resize, [w, h]) {
  const least = 8;
  if (resize) return { ...box, w: clamp(box.w + dx, least, w - box.x), h: clamp(box.h + dy, least, h - box.y) };
  return { ...box, x: clamp(box.x + dx, 0, w - box.w), y: clamp(box.y + dy, 0, h - box.h) };
}
/* One move at a time, and always the newest, or SignalRGB would trail behind the pointer. */
const moveWaiting = new Map();
let moveRunning = false;
async function moveOnCanvas(id, box) {
  moveWaiting.set(id, box);
  if (moveRunning) return;
  moveRunning = true;
  while (moveWaiting.size) {
    const [[to, where]] = moveWaiting;
    moveWaiting.delete(to);
    try { srgb = await request("/api/signalrgb/position", { method: "PUT", body: JSON.stringify({ id: to, ...where }) }); }
    catch (err) { notify(`Lighting layout: ${err.message}`, "error"); moveWaiting.clear(); loadSignalRGB(true); }
  }
  moveRunning = false;
}
function canvasBoxes(data) {
  return (data.devices || []).filter((d) => d.ours || (d.enabled && d.placed))
    .sort((a, b) => Number(Boolean(a.ours)) - Number(Boolean(b.ours)) || b.box?.w * b.box?.h - a.box?.w * a.box?.h);
}
/* Devices of one kind share a colour. */
const SRGB_GROUPS = { fan: "Fans and cooling", strip: "Strips and cables", inside: "Inside the computer", desk: "On the desk" };
function srgbGroup(type) {
  const kind = String(type).toLowerCase();
  if (/fan|aio|cool|pump|heatsink/.test(kind)) return "fan";
  if (/strip|cable/.test(kind)) return "strip";
  return /ram|motherboard|controller|gpu|psu|case/.test(kind) ? "inside" : "desk";
}
/* Every light where it is, turned with its device. SignalRGB does not report their colours.
 * Ours has its own, which move with it and have the colours the plugin sends. */
function paintSrgbLights(canvas, boxes, [w, h]) {
  const ratio = window.devicePixelRatio || 1, wide = canvas.clientWidth, scale = wide / w;
  canvas.width = Math.round(wide * ratio);
  canvas.height = Math.round(h * scale * ratio);
  const pen = canvas.getContext("2d");
  pen.globalAlpha = 0.75;
  for (const d of boxes) {
    if (d.ours || !d.lights) continue;
    const { x, y, w: bw, h: bh } = d.box;
    pen.setTransform(ratio * scale, 0, 0, ratio * scale, 0, 0);
    pen.translate(x + bw / 2, y + bh / 2);
    pen.rotate(d.rotation * Math.PI / 180);
    pen.fillStyle = cssVar(`--srgb-${srgbGroup(d.type)}`, "#888");
    for (const [lx, ly] of d.lights) { pen.beginPath(); pen.arc((lx - 0.5) * bw, (ly - 0.5) * bh, 0.8, 0, 7); pen.fill(); }
  }
}
/* The colours our lights see now, as the plugin sent them. */
function srgbSeen(lights) {
  return lights ? lights.match(/.{6}/g).map((c) => `#${c}`) : [];
}
/* Our effect's own settings, as SignalRGB lists them. */
function lookMarkup(one) {
  const at = `data-look="${esc(one.property)}"`, name = esc(one.label);
  if (one.values) return `<label><span>${name}</span><select ${at}>${one.values.map((v) => `<option>${esc(v)}</option>`).join("")}</select></label>`;
  if (one.type === "boolean") return `<label><span>${name}</span><input type="checkbox" ${at}></label>`;
  if (one.type === "color") return `<label><span>${name}</span><input type="color" ${at}></label>`;
  return one.type === "number" ? `<label><span>${name}</span><input type="number" min="${one.min}" max="${one.max}" ${at}></label>` : "";
}
const lookOn = (value) => value === "1" || value === "true";
function lookChange(el) {
  const value = el.type === "checkbox" ? el.checked : el.type === "number" ? clamp(Number(el.value), Number(el.min), Number(el.max)) : el.value;
  return { look: { [el.dataset.look]: value } };
}
const lightingMarkup = `<p class="empty" data-say></p>
  <div class="srgb-body" hidden>
    <div class="srgb-bar">
      <button type="button" class="toggle" data-srgb="enabled" aria-label="Lighting on"></button>
      <label class="srgb-effect"><span>Effect</span><select data-srgb="effect"></select></label>
      <label class="srgb-layout"><span>Layout</span><select data-srgb="layout"></select></label>
      <label class="srgb-bright"><span>Brightness</span><input type="range" min="0" max="100" data-srgb="brightness"><output></output></label>
      <button type="button" class="chip" data-srgb="meters" title="Our own effect: your lights follow the levels of the interface">Lights follow the meters</button>
    </div>
    <div class="srgb-bar srgb-look" hidden></div>
    <div class="srgb-room"><div class="srgb-stage" aria-label="SignalRGB's layout"></div></div>
    <p class="srgb-key"><span data-key></span><label><input type="checkbox" data-all> Move other devices too</label></p>
    <p class="hint" data-note></p>
  </div>`;
function mountLighting(host) {
  host.classList.add("srgb");
  host.innerHTML = lightingMarkup;
  const part = (name) => host.querySelector(`[data-srgb="${name}"]`);
  const stage = host.querySelector(".srgb-stage");
  const look = host.querySelector(".srgb-look");
  let drag = null, shown = "", lists = "", looks = "", painted = "";
  const free = (d) => Boolean(d?.movable && state.canWrite && (d.ours || srgbMoveAll));
  const deviceOf = (el) => srgb?.devices?.find((d) => d.id === el?.dataset.id);
  const put = (el, box, [w, h]) => {
    const style = { left: box.x / w, top: box.y / h, width: box.w / w, height: box.h / h };
    for (const [name, share] of Object.entries(style)) el.style[name] = `${(share * 100).toFixed(2)}%`;
    el.dataset.top = box.y < 12 ? 1 : 0;
  };
  part("enabled").addEventListener("click", () => setSignalRGB({ enabled: !srgb.enabled }, "Lighting"));
  part("effect").addEventListener("change", (e) => setSignalRGB({ effect: e.target.value }, "Effect"));
  part("layout").addEventListener("change", (e) => setSignalRGB({ layout: e.target.value }, "Layout"));
  part("brightness").addEventListener("change", (e) => setSignalRGB({ brightness: Number(e.target.value) }, "Brightness"));
  part("brightness").addEventListener("input", (e) => setText(host.querySelector("output"), `${e.target.value} %`));
  part("meters").addEventListener("click", () => setSignalRGB({ effect: srgb.our_effect }, "Effect"));
  host.querySelector("[data-all]").addEventListener("change", (e) => { srgbMoveAll = e.target.checked; });
  look.addEventListener("change", (e) => setSignalRGB(lookChange(e.target), "Effect"));
  stage.addEventListener("pointerdown", (event) => {
    const box = event.target.closest("[data-id]"), device = deviceOf(box);
    if (!free(device)) return;
    event.preventDefault();
    box.focus();
    stage.setPointerCapture(event.pointerId);
    drag = { box, id: device.id, from: device.box, to: device.box, x: event.clientX, y: event.clientY, resize: Boolean(event.target.closest("i")) };
  });
  stage.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const scale = srgb.canvas[0] / stage.clientWidth;
    drag.to = canvasDrag(drag.from, (event.clientX - drag.x) * scale, (event.clientY - drag.y) * scale, drag.resize, srgb.canvas);
    put(drag.box, drag.to, srgb.canvas);
    moveOnCanvas(drag.id, drag.to);
  });
  const drop = () => { drag = null; shown = ""; };
  stage.addEventListener("pointerup", drop);
  stage.addEventListener("pointercancel", drop);
  stage.addEventListener("keydown", (event) => {
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    const device = deviceOf(event.target.closest("[data-id]"));
    if (!way || !free(device)) return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : 2;
    device.box = canvasDrag(device.box, way[0] * step, way[1] * step, false, srgb.canvas);
    moveOnCanvas(device.id, device.box);
  });
  return () => {
    loadSignalRGB();
    const on = Boolean(srgb?.running), say = host.querySelector("[data-say]");
    say.hidden = on;
    host.querySelector(".srgb-body").hidden = !on;
    if (!on) { setText(say, srgb ? srgb.note : "Asking SignalRGB..."); return; }
    const locked = !state.canWrite;
    const now = JSON.stringify([srgb.effects, srgb.layouts, srgb.effect, srgb.layout]);
    if (now !== lists) {
      lists = now;
      const known = srgb.effects.some((e) => e.id === srgb.effect.id);
      part("effect").innerHTML = (known ? "" : `<option value="">${esc(srgb.effect.name)}</option>`) + srgb.effects.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join("");
      part("effect").value = known ? srgb.effect.id : "";
      part("layout").innerHTML = srgb.layouts.map((l) => `<option>${esc(l)}</option>`).join("");
      part("layout").value = srgb.layout;
      host.querySelector(".srgb-layout").hidden = srgb.layouts.length < 2;
      part("meters").hidden = !srgb.our_effect || srgb.effect_unread || srgb.our_effect === srgb.effect.id;
    }
    const has = srgb.look || [];
    const names = JSON.stringify(has.map((one) => [one.property, one.values]));
    if (names !== looks) { looks = names; look.innerHTML = has.map(lookMarkup).join(""); look.hidden = !has.length; }
    for (const one of has) {
      const el = look.querySelector(`[data-look="${one.property}"]`);
      if (!el || el === document.activeElement) continue;
      if (el.type === "checkbox") el.checked = lookOn(one.value); else el.value = one.value;
      // Its own colour is only of use when it is chosen.
      if (el.type === "color") el.closest("label").hidden = !has.some((o) => o.value === "Own Colour");
    }
    for (const el of host.querySelectorAll("[data-srgb], [data-look]")) el.disabled = locked;
    part("enabled").classList.toggle("is-on", srgb.enabled);
    part("enabled").setAttribute("aria-pressed", String(srgb.enabled));
    if (document.activeElement !== part("brightness")) {
      part("brightness").value = srgb.brightness;
      setText(host.querySelector("output"), `${srgb.brightness} %`);
    }
    const seen = srgbSeen(state.rgbLights);
    stage.querySelectorAll("b").forEach((light, i) => { light.style.background = seen[i] || ""; });
    host.querySelector("[data-all]").checked = srgbMoveAll;
    host.querySelector("[data-all]").disabled = locked;
    if (drag || moveRunning) return;
    const boxes = canvasBoxes(srgb);
    const key = JSON.stringify([boxes, srgb.canvas, srgb.can_move, srgb.effect_unread, locked, srgbMoveAll]);
    const size = `${stage.clientWidth} ${window.devicePixelRatio} ${document.documentElement.dataset.theme}`;
    if (key === shown) {
      if (size !== painted) { painted = size; paintSrgbLights(stage.querySelector("canvas"), boxes, srgb.canvas); }
      return;
    }
    shown = key;
    painted = size;
    const held = stage.contains(document.activeElement) && document.activeElement.dataset.id;
    stage.hidden = !boxes.length;
    stage.style.aspectRatio = srgb.canvas.join(" / ");
    stage.innerHTML = boxes.map((d) => (d.ours
      ? `<button type="button" class="srgb-box" data-ours="1" data-id="${esc(d.id)}" data-still="${free(d) ? 0 : 1}" title="Takes its colour from this part of the picture. Drag it, or use the arrow keys."><span>ADI-2</span><em>${"<b></b>".repeat(16)}</em><i></i></button>`
      : `<${free(d) ? "button type=\"button\"" : "div"} class="srgb-box" data-id="${esc(d.id)}" data-free="${free(d) ? 1 : 0}" data-group="${srgbGroup(d.type)}" data-tall="${d.box.w * 2 < d.box.h ? 1 : 0}" data-corner="${d.no_size ? 1 : 0}" title="${esc(d.of ? `${d.name}, on ${d.of}` : d.name)}${d.no_size ? ". Only its top left corner is known, not its size." : ""}"><span>${esc(d.of ? d.name.replace(/^Corsair /, "") : d.name)}</span>${free(d) && !d.rotation ? "<i></i>" : ""}</${free(d) ? "button" : "div"}>`)).join("") + "<canvas></canvas>";
    paintSrgbLights(stage.lastElementChild, boxes, srgb.canvas);
    const many = (group) => boxes.filter((d) => !d.ours && srgbGroup(d.type) === group).length;
    host.querySelector("[data-key]").innerHTML = Object.entries(SRGB_GROUPS).filter(([group]) => many(group))
      .map(([group, name]) => `<span data-group="${group}">${name} <small>${many(group)}</small></span>`).join("");
    boxes.forEach((d, i) => {
      put(stage.children[i], d.no_size ? { ...d.box, w: 6, h: 6 } : d.box, srgb.canvas);
      if (!d.ours && d.rotation) stage.children[i].style.transform = `rotate(${d.rotation}deg)`;
    });
    if (held) [...stage.querySelectorAll("[data-id]")].find((el) => el.dataset.id === held)?.focus();
    const parts = srgb.devices.filter((d) => d.parts).length;
    setText(host.querySelector("[data-note]"), [srgb.effect_unread ? "Restart SignalRGB once. It reads our effect, which lets the lights follow the meters, only when it starts." : "", srgb.move_note || "Drag ADI-2 to choose which part of the picture colours its meters. Fans and strips are moved in SignalRGB.",
      parts ? `Fans and strips on ${parts} ${parts === 1 ? "controller are" : "controllers are"} not reported.` : "",
      srgb.unplaced ? `${srgb.unplaced} ${srgb.unplaced === 1 ? "fan or strip has" : "fans and strips have"} no place in this layout.` : ""].filter(Boolean).join(" "));
  };
}
/* The same controls stand on the Overview, in Setup and on a dashboard card. */
function wireLighting() {
  const places = $$("[data-lighting]").map((host) => ({ host, update: mountLighting(host) }));
  setInterval(() => {
    if (document.hidden) return;
    for (const { host, update } of places) if (host.offsetParent) update();
  }, 250);
}
