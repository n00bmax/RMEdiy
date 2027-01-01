/* ADI-2 meter colour: by hand, from the screen, from SignalRGB. */

// Swatches for the six ADI-2 meter colours, so a chip shows the colour it
// sets rather than only naming it.
const METER_COLOUR_SWATCH = {
  Green: "#00ff00", Cyan: "#00ffff", Amber: "#c8bf00",
  Monochrome: "#ffffff", Red: "#ff0000", Orange: "#ffa500",
};
function buildMeterColours() {
  const model = state.adiModel;
  const host = $("#meter-colors");
  host.innerHTML = "";
  if (!model) return;
  const meta = (model.params["12"] || []).find((p) => p.name === "Meter Color");
  if (!meta) return;
  meta.options.forEach((name, index) => {
    const button = document.createElement("button");
    button.className = "chip";
    button.textContent = name;
    button.dataset.colour = String(index);
    button.style.setProperty("--swatch", METER_COLOUR_SWATCH[name] || "currentColor");
    button.addEventListener("click", async () => {
      try {
        await request(`/metercolor/${index}`);
        notify(`Meter colour · ${name.toLowerCase()}`);
      } catch (err) { notify(`Meter colour: ${err.message}`, "error"); }
    });
    host.append(button);
  });
  markMeterColour();
}
function markMeterColour() {
  const current = rawValue(12, 33);
  if (current === undefined) return;
  for (const button of $$("#meter-colors .chip")) {
    button.classList.toggle("is-on", Number(button.dataset.colour) === current);
  }
}
/* The sync row shows three things at once: whether the loop is running, the
 * colour it last read off the screen, and which of the six meter colours that
 * maps to. Without the mapping the detected colour is not actionable. */
function renderMeterSync(sync) {
  if (!sync) return;
  state.rgbLights = sync.lights;
  const toggle = $("#rgb-sync-toggle");
  toggle.classList.toggle("is-on", Boolean(sync.enabled));
  toggle.disabled = !sync.available;

  const detected = $("#rgb-detected");
  const hex = sync.detected?.hex;
  if (hex && hex !== "#000000") {
    detected.style.background = hex;
    detected.style.color = hex;
    detected.dataset.live = sync.enabled ? "1" : "0";
    $("#rgb-detected-text").textContent = hex.toUpperCase();
  } else {
    detected.style.background = "";
    detected.dataset.live = "0";
    $("#rgb-detected-text").textContent = "not sampled";
  }

  const mappedName = sync.mapped_name || "--";
  const mapped = $("#rgb-mapped");
  mapped.style.background = METER_COLOUR_SWATCH[mappedName] || "";
  $("#rgb-mapped-text").textContent = mappedName;

  const parts = [];
  if (!sync.available) parts.push("no ADI-2 connected");
  else parts.push(`${sync.refresh_rate} ms refresh`);
  if (sync.last_sync) parts.push(`last ${new Date(sync.last_sync).toLocaleTimeString()}`);
  if (sync.set_by) parts.push(`set by ${sync.set_by}`);
  // Without these, a SignalRGB that is not sending looks identical to one
  // whose writes are being refused - both just sit there.
  if (sync.pushes) parts.push(`${sync.pushes} pushed`);
  if (sync.refused) parts.push(`${sync.refused} refused`);
  if (sync.last_refusal) parts.push(sync.last_refusal);
  if (sync.error) parts.push(sync.error);
  $("#rgb-sync-note").textContent = parts.join(" · ");

  renderPushLiveness(sync);
}
/* Is the pushing source actually there?
 *
 * SignalRGB has no connection to look at - it POSTs a colour and nothing is
 * held open - so a push count and a timestamp were all the console could
 * show, leaving the reader to work out whether "263 pushed" meant live or
 * meant it stopped an hour ago. The plugin re-sends an unchanged colour every
 * 5 s precisely so that silence is meaningful, and the server turns that into
 * source_live. This just says it in words. */
function renderPushLiveness(sync) {
  const row = $("#rgb-live");
  if (!row) return;

  const pushSource = sync.source === "signalrgb";
  row.hidden = !pushSource;
  if (!pushSource) return;

  const label = sync.source === "signalrgb" ? "SignalRGB" : sync.source;
  let stateName;
  let text;

  if (!sync.last_push) {
    stateName = "waiting";
    text = `${label}: never pushed. Is the "RMEdiy ADI-2" device enabled in SignalRGB?`;
  } else if (sync.source_live) {
    stateName = "live";
    text = `${label} connected · ${sync.pushes} pushed`;
  } else {
    stateName = "stale";
    const silent = sync.silent_for_s || 0;
    const ago = silent < 120 ? `${silent}s` : `${Math.round(silent / 60)} min`;
    text = `${label} silent for ${ago} · last colour still showing`;
  }

  row.dataset.state = stateName;
  $("#rgb-live-text").textContent = text;

  // Offer to install the plugin only when it would help: the source is
  // SignalRGB and nothing has ever pushed. Offering it to someone whose
  // lighting is already working is noise.
  if (stateName === "waiting") refreshPluginOffer();
  else {
    const box = $("#plugin-install");
    if (box) box.hidden = true;
    pluginOfferCheckedAt = -Infinity;
  }
}
/* renderPushLiveness runs from renderStatus, i.e. on every status frame, and
 * "waiting" is the normal state whenever SignalRGB is not pushing - so an
 * unguarded check here is an HTTP request several times a second, forever.
 * The answer changes only when someone installs the plugin or enables the
 * device, so once every 30 s is plenty, and the install itself refreshes the
 * panel directly. */
let pluginOfferCheckedAt = -Infinity;
let pluginOfferInFlight = false;
const PLUGIN_OFFER_INTERVAL_MS = 30000;
/* "Never pushed" has two causes that look identical: the plugin is not
 * installed, or it is installed and the device is switched off in SignalRGB.
 * Asking the server which one it is turns a dead end into one click or one
 * instruction. */
async function refreshPluginOffer(force = false) {
  const box = $("#plugin-install");
  if (!box) return;
  const now = performance.now();
  if (!force && (pluginOfferInFlight || now - pluginOfferCheckedAt < PLUGIN_OFFER_INTERVAL_MS)) return;
  pluginOfferCheckedAt = now;
  pluginOfferInFlight = true;
  try {
    const info = await request("/api/signalrgb/plugin");
    if (!info.supported) { box.hidden = true; return; }

    const text = $("#plugin-install-text");
    const button = $("#plugin-install-go");
    box.hidden = false;

    if (info.installed && info.up_to_date) {
      text.textContent = `Plugin installed at ${info.path}. Enable the ` +
        `"RMEdiy ADI-2" device in SignalRGB, or restart SignalRGB if you just added it.`;
      button.hidden = true;
    } else if (info.installed) {
      text.textContent = `An older copy of the plugin is at ${info.path}.`;
      button.hidden = false;
      button.textContent = "Update plugin";
    } else if ((info.candidates || []).length) {
      text.textContent = `The SignalRGB plugin is not installed. Found SignalRGB at ` +
        `${info.candidates[0]}.`;
      button.hidden = false;
      button.textContent = "Install plugin";
    } else {
      text.textContent = info.note ||
        "Could not find SignalRGB's Plugins folder - its location is a setting, so it cannot be guessed.";
      button.hidden = true;
    }
  } catch {
    box.hidden = true;
  } finally {
    pluginOfferInFlight = false;
  }
}
async function installSignalRGBPlugin() {
  const text = $("#plugin-install-text");
  const button = $("#plugin-install-go");
  if (!text || !button) return;
  button.disabled = true;
  try {
    const res = await request("/api/signalrgb/plugin/install", { method: "POST" });
    text.textContent = `Installed to ${res.dir}. ${res.next}`;
    button.hidden = true;
    // Re-read rather than trust the write: the panel should now say the
    // plugin is present and current, from the server's own view of disk.
    pluginOfferCheckedAt = -Infinity;
  } catch (err) {
    text.textContent = err.message;
  } finally {
    button.disabled = false;
  }
}
/* The meter colour can come from three places, and only one may drive the
 * device at a time: with the screen sampler and SignalRGB both writing, the
 * meters flicker between whatever each picked and neither looks broken enough
 * to diagnose. The server enforces that; this picks it. */
const SOURCE_NOTE = {
  manual: "Nothing changes the colour automatically. Use the chips on the overview.",
  screen: "RMEdiy samples the display and region below, and picks the nearest meter colour.",
  signalrgb: "SignalRGB's \u201cRMEdiy ADI-2\u201d device pushes its canvas colour in, so the DAC follows the rest of the PC's lighting. RMEdiy's own sampler stays off.",
  pulse: "RMEdiy cycles the meter colours on a timer. The ADI-2 has no brightness control, so a pulse can only change hue - there is nothing to fade.",
};
const regionState = {
  display: 0,
  displays: [],
  // The region in real display pixels; zero width or height means all of it.
  rect: { x: 0, y: 0, width: 0, height: 0 },
  scale: 1,
};
function markSource(source) {
  for (const button of $$("#rgb-source button")) {
    button.classList.toggle("is-active", button.dataset.source === source);
  }
  $("#rgb-source-note").textContent = SOURCE_NOTE[source] || "";
  $("#over-lighting").hidden = source !== "signalrgb";
  // The region only matters when RMEdiy is doing the sampling.
  const picker = $("#region-stage");
  const dim = source !== "screen";
  if (picker) picker.style.opacity = dim ? "0.45" : "1";
  for (const el of $$(".region-controls input, .region-controls select")) el.disabled = dim;
}
async function setColourSource(source) {
  try {
    const result = await request("/api/adi/metercolor/sync", {
      method: "POST", body: JSON.stringify({ source }),
    });
    markSource(result.sync?.source || source);
    renderMeterSync(result.sync);
    notify(`Colour source · ${source}`);
  } catch (err) { notify(`Colour source: ${err.message}`, "error"); }
}
// Reflect whether this binary can capture a screen at all. The form goes, but
// the source button and a line of explanation stay: someone looking for the setting should find it and be told
// why it is unavailable, not conclude the console has lost a feature.
function applyCaptureAvailability(available, note) {
  state.captureAvailable = available;

  const controls = $("#region-controls");
  if (controls) {
    // Nothing here can work without capture, so it is not shown at all.
    controls.hidden = !available;
    controls.querySelectorAll("input, select, button").forEach((el) => {
      el.disabled = !available;
    });
  }
  const stage = $("#region-stage");
  if (stage) stage.hidden = !available;

  const screenButton = document.querySelector('[data-source="screen"]');
  if (screenButton) {
    screenButton.disabled = !available;
    screenButton.title = available ? "" :
      "This copy of RMEdiy has no screen capture. Use the rmediy-screencapture download instead.";
  }

  const banner = $("#no-capture-note");
  if (banner) {
    banner.hidden = available;
    banner.textContent = available ? "" :
      "Screen needs the rmediy-screencapture download; the other sources work in this build.";
  }
}
async function loadDisplays() {
  const select = $("#region-display");
  if (!select) return;
  try {
    const info = await request("/api/displays");

    // A build made without -tags screencapture cannot sample a display at
    // all. Leaving these controls live means Apply writes a region that will
    // never be read and the Screen source can be selected to no effect -
    // which looks like a broken sampler rather than a build without one.
    applyCaptureAvailability(info.capture_available !== false, info.capture_note);

    regionState.displays = info.displays || [];
    regionState.display = info.selected ?? 0;
    regionState.rect = {
      x: info.region?.x || 0, y: info.region?.y || 0,
      width: info.region?.width || 0, height: info.region?.height || 0,
    };
    select.innerHTML = regionState.displays.map((d) =>
      `<option value="${d.index}">${d.index}: ${d.width}\u00d7${d.height}` +
      `${d.primary ? " (primary)" : ` at ${d.x},${d.y}`}</option>`).join("");
    select.value = String(regionState.display);
    $("#region-note").hidden = state.captureAvailable === false;
    if (info.error) $("#region-note").textContent = info.error;
    // Asking for a preview this build cannot produce just renders a broken
    // image over the "no preview" label. Mark the stage empty and stop.
    if (info.capture_available === false) {
      const stage = $("#region-stage");
      if (stage) stage.dataset.empty = "1";
      const img = $("#region-preview");
      if (img) img.removeAttribute("src");
      return;
    }
    await loadPreview();
  } catch (err) {
    $("#region-note").textContent = err.message;
  }
}
function loadPreview() {
  const img = $("#region-preview");
  const stage = $("#region-stage");
  if (!img) return Promise.resolve();
  return new Promise((resolve) => {
    img.onload = () => {
      stage.dataset.empty = "0";
      const display = regionState.displays.find((d) => d.index === regionState.display);
      // Everything on screen is in preview pixels; everything saved is in
      // display pixels. One scale factor converts between them.
      regionState.scale = display && img.naturalWidth
        ? display.width / img.naturalWidth
        : 1;
      drawRegion();
      resolve();
    };
    img.onerror = () => { stage.dataset.empty = "1"; img.removeAttribute("src"); resolve(); };
    // Fetched and not named in src, because the server asks for the key here.
    requestPicture(`/api/displays/preview?display=${regionState.display}`).then((url) => {
      img.addEventListener("load", () => URL.revokeObjectURL(url), { once: true });
      img.src = url;
    }, (err) => { img.onerror(); $("#region-note").textContent = err.message; });
  });
}
/* Put the rectangle where the numbers say, and keep the number boxes in step. */
function drawRegion() {
  const box = $("#region-box");
  const img = $("#region-preview");
  if (!box || !img) return;
  const r = regionState.rect;
  $("#region-x").value = String(r.x);
  $("#region-y").value = String(r.y);
  $("#region-w").value = String(r.width);
  $("#region-h").value = String(r.height);

  const display = regionState.displays.find((d) => d.index === regionState.display);
  if (!r.width || !r.height) {
    // The whole display: show the rectangle filling it rather than hiding it,
    // so it is obvious what is being captured.
    box.style.left = "0px";
    box.style.top = "0px";
    box.style.width = `${img.clientWidth}px`;
    box.style.height = `${img.clientHeight}px`;
    $("#region-note").textContent = display
      ? `Capturing the whole display: ${display.width}\u00d7${display.height}.`
      : "Capturing the whole display.";
    return;
  }
  // display pixels per rendered pixel, so the box tracks the image at any
  // layout width
  const unit = display && img.clientWidth ? display.width / img.clientWidth : 1;
  box.style.left = `${r.x / unit}px`;
  box.style.top = `${r.y / unit}px`;
  box.style.width = `${r.width / unit}px`;
  box.style.height = `${r.height / unit}px`;
  $("#region-note").textContent =
    `Capturing ${r.width}\u00d7${r.height} at ${r.x},${r.y} on display ${regionState.display}.`;
}
function clampRegion() {
  const display = regionState.displays.find((d) => d.index === regionState.display);
  if (!display) return;
  const r = regionState.rect;
  r.x = Math.max(0, Math.min(Math.round(r.x), display.width - 1));
  r.y = Math.max(0, Math.min(Math.round(r.y), display.height - 1));
  r.width = Math.max(0, Math.min(Math.round(r.width), display.width - r.x));
  r.height = Math.max(0, Math.min(Math.round(r.height), display.height - r.y));
}
let regionPickerWired = false;
function initRegionPicker() {
  const stage = $("#region-stage");
  const box = $("#region-box");
  const img = $("#region-preview");
  if (!stage || !box || !img || regionPickerWired) return;
  regionPickerWired = true;

  for (const button of $$("#rgb-source button")) {
    button.addEventListener("click", () => setColourSource(button.dataset.source));
  }

  $("#region-display").addEventListener("change", async (e) => {
    regionState.display = Number(e.target.value);
    await loadPreview();
  });
  $("#region-refresh").addEventListener("click", () => loadPreview());
  $("#region-full").addEventListener("click", () => {
    regionState.rect = { x: 0, y: 0, width: 0, height: 0 };
    drawRegion();
  });
  for (const id of ["x", "y", "w", "h"]) {
    $(`#region-${id}`).addEventListener("change", () => {
      regionState.rect = {
        x: Number($("#region-x").value) || 0,
        y: Number($("#region-y").value) || 0,
        width: Number($("#region-w").value) || 0,
        height: Number($("#region-h").value) || 0,
      };
      clampRegion();
      drawRegion();
    });
  }
  $("#region-apply").addEventListener("click", applyRegion);
  const pluginGo = $("#plugin-install-go");
  if (pluginGo) pluginGo.addEventListener("click", () => installSignalRGBPlugin());

  // Drag to move, drag the grip to resize, drag on bare preview to draw a new
  // rectangle. All three are the same gesture with a different starting rect.
  let drag = null;

  /* Pointer position in display pixels.
   *
   * Measured against the *image*, not the stage: those were the same thing
   * only while the stage happened to be exactly the picture's width. It is
   * also clamped to the picture, so a drag that strays past the edge stops
   * there rather than running on and being clamped afterwards - which is
   * what put the rectangle somewhere other than where it was dropped.
   *
   * x and y get their own scale. The preview keeps the display's aspect
   * ratio so they agree today, but deriving the vertical scale from the
   * horizontal one is an assumption with nothing enforcing it. */
  const pointerPos = (event) => {
    const display = regionState.displays.find((d) => d.index === regionState.display);
    const rect = img.getBoundingClientRect();
    if (!display || !rect.width || !rect.height) return null;
    const px = Math.min(Math.max(event.clientX - rect.left, 0), rect.width);
    const py = Math.min(Math.max(event.clientY - rect.top, 0), rect.height);
    return {
      x: px * (display.width / rect.width),
      y: py * (display.height / rect.height),
    };
  };

  const pointerDown = (event) => {
    if (event.button !== 0) return;
    const at = pointerPos(event);
    if (!at) return;
    const grip = event.target.classList.contains("region-grip");
    const inside = event.target === box || grip;
    drag = {
      mode: grip ? "resize" : inside ? "move" : "draw",
      startX: at.x,
      startY: at.y,
      origin: { ...regionState.rect },
    };
    if (drag.mode === "draw") {
      regionState.rect = { x: at.x, y: at.y, width: 1, height: 1 };
      drag.origin = { ...regionState.rect };
    }
    stage.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  };

  const pointerMove = (event) => {
    if (!drag) return;
    const at = pointerPos(event);
    if (!at) return;
    const { x, y } = at;
    const dx = x - drag.startX;
    const dy = y - drag.startY;
    if (drag.mode === "move") {
      regionState.rect.x = drag.origin.x + dx;
      regionState.rect.y = drag.origin.y + dy;
    } else if (drag.mode === "resize") {
      regionState.rect.width = Math.max(1, drag.origin.width + dx);
      regionState.rect.height = Math.max(1, drag.origin.height + dy);
    } else {
      regionState.rect.x = Math.min(drag.startX, x);
      regionState.rect.y = Math.min(drag.startY, y);
      regionState.rect.width = Math.max(1, Math.abs(dx));
      regionState.rect.height = Math.max(1, Math.abs(dy));
    }
    clampRegion();
    drawRegion();
  };

  const pointerUp = () => { drag = null; };

  stage.addEventListener("pointerdown", pointerDown);
  stage.addEventListener("pointermove", pointerMove);
  stage.addEventListener("pointerup", pointerUp);
  stage.addEventListener("pointercancel", pointerUp);
  window.addEventListener("resize", drawRegion);
}
/* The region is part of the config, so applying it is a config save - but of
 * only these fields, so an unrelated half-filled form field cannot ride along
 * with it. */
async function applyRegion() {
  try {
    const current = await request("/api/config");
    current.sync = current.sync || {};
    current.sync.rgb = current.sync.rgb || {};
    current.sync.rgb.display = regionState.display;
    current.sync.rgb.region = { ...regionState.rect };
    await request("/api/config", {
      method: "PUT", body: JSON.stringify(current),
    });
    notify(`Capture region · display ${regionState.display}`);
    $("#region-note").textContent = regionState.rect.width
      ? `Saved: ${regionState.rect.width}\u00d7${regionState.rect.height} at ` +
        `${regionState.rect.x},${regionState.rect.y} on display ${regionState.display}.`
      : `Saved: the whole of display ${regionState.display}.`;
  } catch (err) { notify(`Region: ${err.message}`, "error"); }
}
