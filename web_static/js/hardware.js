/* The Hardware page: device cards and the panel a socket opens. */

function rigPanel(photo, face, device, madi, screens = rigScreens) {
  const thumbnail = screens === headerScreens;
  const frame = document.createElement("div");
  frame.className = "rig-frame";
  frame.dataset.face = face;

  const img = document.createElement("img");
  img.src = `/img/${photo.slug}-${face}.${photo.ext || "png"}`;
  img.alt = `${photo.of}, ${face === "back" ? "rear" : "front"} panel`;
  img.title = `RME press photograph of the ${photo.of}`;
  img.loading = "lazy";
  frame.append(img);

  // A lit lamp needs no toggle: it is what the unit is doing, drawn where
  // the unit draws it, and it does not obscure the picture the way a ring
  // round a socket does.
  /* The lamps are part of Show connections, like the rear markers.
   *
   * Off by default is the right resting state for the same reason it is on
   * the back: most of the time the question is "what is this unit", and the
   * photograph answers that better without an overlay on it. The toggle is
   * for the other question - what is this unit doing - and it should light
   * the front and mark the back in one go rather than being two separate
   * ideas the user has to discover independently. */
  if (face === "front" && (thumbnail || state.rigConns)) {
    for (const l of rigLedsFor(photo.slug, madi)) {
      const lamp = document.createElement("i");
      lamp.className = "rig-led";
      lamp.dataset.tone = l.tone;
      // An off lamp is knocked back rather than painted in a guessed
      // background colour: the matrix sits on black and the status lamps on
      // blue-grey, and one flat colour cannot match both.
      lamp.dataset.lit = l.lit === false ? "0" : "1";
      if (l.flash) lamp.dataset.flash = "1";
      if (l.id) { lamp.dataset.lamp = l.id; lamp.dataset.slug = photo.slug; }
      lamp.style.left = `${l.x * 100}%`;
      lamp.style.top = `${l.y * 100}%`;
      const sty = RIG_PANELS[photo.slug]?.lamps || RIG_LED_STYLE[photo.slug];
      const size = l.r ? l.r * 2 : sty?.size;
      if (size) lamp.style.setProperty("--led-size", `${size * 100}%`);
      /* A lamp inside an LED window is a different problem from one on
         the panel. The 6432's matrix and the QS's meters sit on black, so
         an off cell there is the window itself - #070714 and #080605 as
         sampled - while an off status lamp on the blue-grey panel is a
         dark tint of its own colour. One value for both left a grid of
         grey-green dots in a black window, which reads as a meter stuck
         at its bottom segment rather than one that is off. */
      /* A lamp may name its own off colour. The UFX+ needs it: its four
         mic strips are on a silver panel where an off lamp is plain grey,
         and its STATE block is on blue four centimetres away where the
         same lamp off is a dark tint. One map per device cannot describe
         both, and the grey discs looked like holes punched in the blue. */
      const off = l.off ?? (l.dark ? sty?.offDark : sty?.off?.[l.tone]);
      if (off) lamp.style.setProperty("--led-off", off);
      lamp.title = l.why;
      frame.append(lamp);
    }
  }

  /* The screen is live whether or not Show connections is on. It is not
   * an overlay explaining the photograph; it is the photograph's one
   * actively misleading part replaced by the real thing. */
  for (const screen of (face === "front" && RIG_PANELS[photo.slug]?.screens) || []) {
    const canvas = document.createElement("canvas");
    canvas.className = "rig-screen";
    canvas.style.left = `${screen.x * 100}%`;
    canvas.style.top = `${screen.y * 100}%`;
    canvas.style.width = `${screen.w * 100}%`;
    canvas.style.height = `${screen.h * 100}%`;
    canvas.title = SCREEN_TITLES[screen.draw] || "live, from the device - not the photograph";
    frame.append(canvas);
    screens.push({ canvas, spec: screen, slug: photo.slug });
    // Render small LCDs at a readable resolution. CSS scales the bitmap
    // in proportion to the photograph, even before the image has loaded.
    if (thumbnail) {
      canvas.width = 160;
      canvas.height = 90;
      img.addEventListener("load", () => {
        canvas.height = Math.round(canvas.width * screen.h * img.naturalHeight / (screen.w * img.naturalWidth));
      });
    }
  }

  if (!thumbnail && state.rigConns) {
    for (const port of RIG_PORTS[photo.slug] || []) {
      if ((port.face || "back") !== face) continue;
      const { state: tone, why } = rigPortState(photo.slug, port, device, madi);
      // A marker that says "RMEdiy cannot tell" on every socket is clutter,
      // not information - it was 17 of 18 on this rig. Only a port RMEdiy
      // can say something definite about is drawn.
      if (tone === "unknown") continue;
      const dot = document.createElement("span");
      dot.className = "rig-port";
      dot.dataset.tone = tone;
      dot.style.left = `${port.x * 100}%`;
      dot.style.top = `${port.y * 100}%`;
      // The ring is the size of the socket it rings, so it reads as that
      // port being highlighted rather than as a dot floating near it.
      if (port.w) {
        /* A D-sub or an IEC inlet is not round, and a circle over one
         * either misses its ends or swallows its neighbours. Nor is a
         * D-sub a trapezoid: its shell has a flange that steps out top
         * and bottom, its corners are rounded, and its sides rake about
         * a third as much as a hand-written clip-path assumes. So the
         * outline is not described here at all - `clip` carries the
         * shape traced out of the photograph by .tmp/portfind, which is
         * the connector's own silhouette and cannot be wrong about a
         * connector nobody has looked at closely. A socket with no
         * trace falls back to its bounding rectangle. */
        dot.dataset.shape = "rect";
        dot.style.width = `${port.w * 100}%`;
        dot.style.height = `${(port.h ?? port.w / 3) * 100}%`;
        if (port.clip) dot.style.clipPath = port.clip;
      } else {
        dot.style.setProperty("--d", `${(port.r ?? 0.026) * 100}%`);
      }
      dot.title = `${port.label} - ${why}`;
      dot.dataset.port = port.id;
      dot.dataset.slug = photo.slug;
      /* No name printed on the picture.
       *
       * Every marked socket used to carry its own label, and on a rear
       * panel with 32 of them that is 32 captions overlapping each other
       * and the silkscreen underneath - which already says ANALOG
       * OUTPUTS and ADAT OUT, because it is a photograph of a panel with
       * the names printed on it. The labels hid the thing they were
       * labelling and repeated what was already legible. What is not on
       * the panel is which TotalMix channel comes out of a socket, and
       * that does not fit on the picture either: it is a name, a level
       * and a list of what feeds it. So the marker is just a ring, and
       * clicking it opens that beside the photo. */
      const chans = rigSocketChannels(photo.slug, port.id);
      if (rigSocketKnown(photo.slug, port.id)) dot.dataset.has = "1";
      const open = state.rigPort && state.rigPort.slug === photo.slug
        && state.rigPort.id === port.id;
      if (open) dot.dataset.open = "1";
      /* One label at a time, on the socket you are pointing at.
       *
       * Printing it on all of them was 32 captions fighting each other
       * and the silkscreen; printing it on none lost the thing that made
       * a single highlighted socket readable in the first place. The
       * label is in the markup for every marker and shown for the one
       * under the pointer or the one that is open, so the picture stays
       * a picture and still answers "what is this socket" without a
       * click. The channel name is the useful half where there is one,
       * because the socket's own name is printed on the panel already. */
      const named = chans.length
        ? `${port.label} · ${chans.slice(0, 2).map((c) => c.name).join(", ")}`
        : port.label;
      dot.append(Object.assign(document.createElement("b"), { textContent: named }));
      frame.append(dot);
    }
  }
  return frame;
}
/* The device and the MADI scan behind a photograph's slug.
 *
 * renderRig had both to hand as locals, which was fine while it was the
 * only thing that read a socket's state. The frame loop now re-reads
 * every marker, and a marker knows only its slug, so the lookup has to
 * exist outside that one function. The registry's id for a MADI device
 * is madi-<model>-<device> in decimal, which is exactly what the scan
 * record carries. */
function rigDeviceFor(slug) {
  return (state.devices || []).find((d) => rigPhoto(d)?.slug === slug) || null;
}
function rigScanFor(slug) {
  const device = rigDeviceFor(slug);
  if (!device) return null;
  return (state.madi?.devices || [])
    .find((m) => `madi-${m.model_id}-${m.device_id}` === device.id) || null;
}
function rigPhoto(device) {
  const name = `${device.model || ""} ${device.name || ""}`.toLowerCase();
  if (/adi-?2\/4/.test(name)) return null;      // the SE is a different unit
  return RIG_PHOTOS.find((p) => p.test.test(name)) || null;
}
/* The interface a MADI converter is hanging off, found by the MIDI port it
 * answered on. "UFX+ Midi Port 3" names the UFX+; matching on the leading
 * word of the port against the device's own name is what ties them. */
function rigCarrier(portName, devices) {
  const port = (portName || "").toLowerCase();
  if (!port) return null;
  return devices.find((d) => {
    if (d.kind === "madi") return false;
    const words = `${d.model || ""} ${d.name || ""}`.toLowerCase()
      .split(/[^a-z0-9+]+/).filter((w) => w.length >= 3);
    return words.some((w) => port.includes(w));
  }) || null;
}
/* gomidi appends the port index to every name, so the UFX+'s third port
 * arrives as "UFX+ Midi Port 3 2". discovery.go strips it before comparing
 * names; printing it unstripped just looks like a typo. */
function rigPortName(name) {
  return String(name || "").replace(/\s+\d+$/, "");
}
function rigPill(label, value, tone) {
  const el = document.createElement("span");
  el.className = "rig-pill";
  if (tone) el.dataset.tone = tone;
  // The value on its own, so a caller can ask whether a row already says
  // it without having to strip the label back off the text.
  el.dataset.value = String(value);
  el.dataset.key = label;
  el.innerHTML = `<b>${esc(label)}</b>${esc(String(value))}`;
  return el;
}
/* One row of the ADI-6432's front panel: 32 lamps, as the unit reports them.
 * Labelled every 8 so a lit one can be counted without counting. */
function rigLamps(label, flags, tone) {
  const row = document.createElement("div");
  row.className = "rig-lamps";
  const name = document.createElement("span");
  name.className = "rig-lamps-name";
  name.textContent = label;
  row.append(name);
  const strip = document.createElement("div");
  strip.className = "rig-lamp-strip";
  (flags || []).forEach((on, i) => {
    const lamp = document.createElement("i");
    if (on) lamp.dataset.on = "1";
    if (tone) lamp.dataset.tone = tone;
    lamp.title = `${label} ${i + 1}`;
    strip.append(lamp);
  });
  row.append(strip);
  const count = document.createElement("span");
  count.className = "rig-lamps-count";
  const lit = (flags || []).filter(Boolean).length;
  count.textContent = lit ? `${lit}` : "--";
  row.append(count);
  return row;
}
function rigStatePills(device, madi) {
  const out = [];
  if (device.kind === "madi" && madi && madi.state) {
    const s = madi.state;
    out.push(rigPill("in", s.active_input, s.madi_lock ? "ok" : "bad"));
    out.push(rigPill("lock", s.madi_lock ? "yes" : "no", s.madi_lock ? "ok" : "bad"));
    out.push(rigPill("sync", s.madi_sync ? "yes" : "no", s.madi_sync ? "ok" : "warn"));
    out.push(rigPill("format", `${s.madi_format} ${s.madi_frame}`));
    out.push(rigPill("clock", s.clock_source));
    out.push(rigPill("rate", s.clock_range));
    out.push(rigPill("remote", s.midi_remote, s.midi_remote === "Off" ? "warn" : "ok"));
    if (s.redundancy) out.push(rigPill("redundancy", "active", "warn"));
    if (s.lock_keys) out.push(rigPill("keys", "locked", "warn"));
    return out;
  }
  if (device.kind === "totalmix") {
    const tm = state.status?.totalmix;
    // No status frame yet is not the same as a mixer that has gone away.
    if (!tm) out.push(rigPill("OSC", "waiting", "warn"));
    else out.push(rigPill("OSC", tm.online ? "online" : "offline", tm.online ? "ok" : "bad"));
    if (!tm) return out;
    if (tm.mode) out.push(rigPill("mode", tm.mode));
    if (tm.channels) out.push(rigPill("channels", tm.channels));
    return out;
  }
  if (device.kind === "adi2") {
    const adi = state.status?.adi;
    if (!adi) { out.push(rigPill("MIDI", "waiting", "warn")); return out; }
    out.push(rigPill("MIDI", adi.status_loaded ? "answering" : "silent",
      adi.status_loaded ? "ok" : "bad"));
    if (adi.midi_port_in !== undefined) {
      out.push(rigPill("ports", `in ${adi.midi_port_in} / out ${adi.midi_port_out}`));
    }
    return out;
  }
  out.push(rigPill("status", device.status || "--", device.online ? "ok" : "bad"));
  return out;
}
/* The panel a socket opens.
 *
 * A rear panel photograph can say which socket is live and nothing more -
 * there is no room on it for a name, a level and a routing list, and the
 * attempt to print even the name over every socket buried the picture.
 * So the picture marks, and this says what is on the mark.
 *
 * For an output the interesting part is not the output: it is what is
 * feeding it. TotalMix is a matrix, so "Main" is whatever has a send
 * open into out/6, and that list is the answer to the question somebody
 * walks up to the rack with - why is there nothing coming out of this
 * socket. A send sitting at the floor is routed but closed and is left
 * out, the same rule the mixer's highlight follows.
 */
/* The strip a channel belongs to, which is not always itself.
 *
 * A stereo pair is one strip in TotalMix and is addressed only at its
 * even index: out/4 and out/5 are Back Center's two halves, every send
 * into the pair is addressed to destination 4, and /output/5/volume
 * does not exist. So asking out/5 what is feeding it and where its
 * fader sits answers "nothing" and "-oo" - which is what Line out 6
 * showed while its meter was plainly reading -16 dB. The level is
 * per-channel and real; the routing and the volume belong to the pair.
 *
 * channelGroups() already works all of this out for the mixer, from the
 * matrix first and the naming convention second, and honours the user's
 * ST overrides. Going through it here means the socket panel cannot
 * disagree with the strip about what is stereo. */
function chanStrip(ch) {
  const group = channelGroups().byKey.get(ch.key);
  return group?.members?.[0] || ch;
}
/* An output's fader is not ch.level.
 *
 * ch.level carries the matrix send for the channel, which an output
 * does not have - an output has a volume, published at
 * /output/N/volume. So every output read -oo in the socket panel while
 * its real volume was 0.0, which is indistinguishable from a closed
 * output and is the first thing somebody would misread off this panel. */
function chanFader(ch) {
  const strip = chanStrip(ch);
  if (strip.bus === "out") {
    const v = ctlValue(`/output/${strip.index}/volume`);
    if (v !== null && v !== undefined) return Number(v);
  }
  return strip.level;
}
function rigPortPanel(slug, portID) {
  const port = (RIG_PORTS[slug] || []).find((x) => x.id === portID);
  if (!port) return null;
  const chans = rigSocketChannels(slug, portID);

  const panel = document.createElement("div");
  panel.className = "rig-panel rig-panel--port";

  const head = document.createElement("header");
  head.innerHTML = `<h4>${esc(port.label)}</h4>`;
  const close = Object.assign(document.createElement("button"),
    { className: "chip", textContent: "close", title: "Close this socket" });
  close.dataset.portClose = "1";
  head.append(close);
  panel.append(head);

  const qs = slug === "adi8qs" ? adi8qsLiveSocket(portID) : null;
  if (qs) {
    const cells = adi8qsMeterKeys(portID).map((key, n) => ({
      key, keys: [key],
      label: `${qs.side === "ad" ? "A/D" : "D/A"} ${qs.from + n + 1}`,
    }));
    /* Which MADI channel an analogue socket lands on is deliberately not
     * stated. The block is 33-40 - that much is read off the panel ID
     * and confirmed by TotalMix naming in/62 "MA 33/34" - but which
     * socket sits on which channel inside the block is a routing
     * question, not an arithmetic one. Socket 1 to channel 33 in order
     * is the obvious guess and it is wrong on this rig, and it would in
     * any case depend on the INPUT selector, since with "Digital input"
     * chosen the A/D is not what feeds MADI. Nothing in the 11h reply or
     * the parameter dump says which. So the panel shows the meter the
     * converter does report and names the block, and leaves the rest
     * open rather than printing a mapping nobody checked. */
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = (qs.side === "ad"
      ? "The converter's own A/D meter. Eight steps, not a continuous "
        + "reading - it is the front panel's ladder, so it moves in bands. "
      : "The converter's own D/A meter. ")
      + `The unit fills MADI channels ${ADI8QS_MADI_FIRST}-${ADI8QS_MADI_FIRST + 7}`
      + ` (${adi8qsDeskStrips()}); which socket is on which of them is not reported.`;
    panel.append(note);
    const canvas = document.createElement("canvas");
    canvas.className = "rig-portmeter";
    panel.append(canvas);
    rigMeters.push({ canvas, cells, style: "adi8qs" });
    return panel;
  }

  const metered = chans.length ? null : madiSocket(slug, portID);
  if (metered) {
    const names = rigScanFor(slug)?.report?.[metered.side === "ad" ? "ad_names" : "da_names"];
    const cells = madiSocketKeys(slug, portID).map((key, n) => ({
      key, keys: [key],
      label: names?.[metered.from + n] || `${metered.side === "ad" ? "In" : "Out"} ${metered.from + n + 1}`,
    }));
    const canvas = document.createElement("canvas");
    canvas.className = "rig-portmeter";
    panel.append(canvas);
    rigMeters.push({ canvas, cells });
    return panel;
  }

  if (!chans.length) {
    const info = rigSocketInfo(slug, portID);
    if (!info) return null;
    const box = document.createElement("div");
    box.className = "rig-info";
    box.innerHTML = rigInfoHTML(info);
    panel.append(box);
    if (slug === "adi2" || slug === "adi2dac") {
      const go = Object.assign(document.createElement("button"),
        { type: "button", className: "chip", textContent: "Change these on the ADI-2 page" });
      go.addEventListener("click", () => switchView("adi"));
      panel.append(go);
    }
    return panel;
  }

  /* An AES breakout says two things the desk cannot: whether the
   * converter has lock on each of its four AES inputs, and - on the one
   * connector that collides with the ADI-8 QS's block - that the return
   * half is not this unit's. Both belong here rather than in the ring's
   * tooltip, because this is where somebody stands when a channel has
   * gone missing and they are deciding which cable to pull. */
  const aesRange = slug === "adi6432" ? /^aes-(\d+)-(\d+)$/.exec(portID) : null;
  if (aesRange) {
    const st = (state.madi?.devices || []).find((d) => d.state)?.state;
    const lock = (st?.aes_lock || []).slice(Number(aesRange[1]) - 1, Number(aesRange[2]));
    const bits = [];
    if (lock.length) {
      const n = lock.filter(Boolean).length;
      bits.push(n
        ? `${n} of its ${lock.length} AES inputs ${n === 1 ? "is" : "are"} locked.`
        : `None of its ${lock.length} AES inputs is locked, so nothing is coming in on them.`);
    }
    bits.push("A 1:1 breakout - the panel prints this connector's MADI block, "
      + "and the desk numbers MADI from in/30, so these are its strips.");
    if (portID === RIG_6432_QS_OVERLAP) {
      bits.push("These are also the ADI-8 QS's channels: whichever converter "
        + "is last in the MADI ring owns the return half.");
    }
    panel.append(Object.assign(document.createElement("p"),
      { className: "hint", textContent: bits.join(" ") }));
  }

  /* The meters here are the meters. Not a bar drawn for this panel.
   *
   * This had its own name-bar-readout row, which meant a second meter
   * implementation with its own idea of the floor, no ballistics, and
   * no notion of the face the user picked - so the socket panel showed
   * a flat bar while the page behind it showed their Dorrough. Every
   * wall on this console goes through paintMeterCells, which resolves a
   * level once per channel per frame and hands it to the chosen face,
   * and so does this: one meter, drawn the same way, wherever it
   * appears. Changing the face or the floor in the settings sheet
   * changes it here too, which is the whole point. */
  /* Strips, not channel indices - signalCells is the one place that
   * knows how the desk pairs them, and it is what every other wall on
   * this console is drawn from.
   *
   * Listing the channels raw put both halves of every stereo pair in
   * the panel, so a breakout carrying four AES pairs came out as eight
   * rows: "MA 33/34" followed by "Output 64", which is that same strip's
   * right half wearing its generated default name. Sixteen rows of that
   * on an eight-channel connector is why the panel needed a scrollbar of
   * its own inside a page that already had one. */
  const chanCells = signalCells(chans).map((cell) => {
    const ch = state.channelsByKey?.get(cell.key);
    return ch?.mute ? { ...cell, label: `${cell.label} (muted)` } : cell;
  });
  const chanCanvas = document.createElement("canvas");
  chanCanvas.className = "rig-portmeter";
  panel.append(chanCanvas);
  rigMeters.push({ canvas: chanCanvas, cells: chanCells });

  const fdr = document.createElement("div");
  fdr.className = "rig-portfdr";
  fdr.innerHTML = chans.map((ch) =>
    `<span>${chans.length > 1 ? esc(ch.name) + " " : ""}volume</span>` +
    `<b>${esc(formatDB(chanFader(ch)))}</b>`).join("");
  panel.append(fdr);

  // What feeds it. Outputs only - an input is a source, it has none -
  // and not on a breakout, where the sends into the first two of sixteen
  // channels say nothing about the connector.
  if (chans[0].bus === "out" && !aesRange) {
    for (const ch of chans.slice(0, 2)) {
      // The same test the mixer's routed highlight uses, so the two
      // cannot disagree about whether a send is open. A send parked at
      // the floor is routed but closed and must not be listed.
      const dest = chanStrip(ch).index;
      const srcs = (state.sends || [])
        .filter((x) => x.destination === dest && sendIsOpen(x))
        .sort((a, b) => b.level - a.level)
        .slice(0, 16);
      const box = document.createElement("div");
      box.className = "rig-portsrc";
      const stripName = chanStrip(ch).name;
      box.innerHTML = `<h5>Feeding ${esc(stripName)}` +
        `${stripName === ch.name ? "" : " (this socket's pair)"}</h5>`;
      if (!srcs.length) {
        box.append(Object.assign(document.createElement("p"),
          { className: "hint", textContent: "Nothing is sending into it." }));
      } else {
        /* A source gets a meter too, for the same reason the output
         * does: "Spotify is feeding this at -12" does not say whether
         * Spotify is playing. The send level and the signal on it are
         * different questions and the panel is there to answer the
         * second one. */
        /* Paired through signalCells, the same way every other wall in
         * the console pairs channels. A stereo strip sends from its even
         * index only - Spotify is pb/62 and pb/63 is never addressed -
         * so listing the send's source channel on its own drew Spotify
         * as a mono meter here while the mixer, the overview and
         * TotalMix itself all show it as one stereo strip. The send
         * level is attached afterwards rather than being built into a
         * second copy of the pairing rule. */
        const levelByKey = new Map();
        const srcChans = [];
        for (const x of srcs) {
          const key = `${x.bus}/${x.source}`;
          levelByKey.set(key, x.level);
          const src = state.channelsByKey?.get(key);
          if (src) srcChans.push(src);
          else srcChans.push({ key, bus: x.bus, index: x.source, name: `${x.bus} ${x.source + 1}` });
        }
        const cells = signalCells(srcChans).map((cell) => {
          const lv = levelByKey.get(cell.key);
          return lv === undefined ? cell : { ...cell, label: `${cell.label}  ${formatDB(lv)}` };
        });
        const canvas = document.createElement("canvas");
        canvas.className = "rig-portmeter";
        box.append(canvas);
        rigMeters.push({ canvas, cells });
      }
      panel.append(box);
    }
  }
  return panel;
}
function rigDeviceCard(device, madi) {
  const card = document.createElement("article");
  card.className = "rig-node";
  card.dataset.online = device.online ? "1" : "0";

  /* Every reading appears once, and the short ones live in the header.
   *
   * The page kept saying the same thing twice. The ADI-2's title read
   * "ADI-2 PRO" with a MODEL row underneath repeating it, and its hint
   * read "MIDI in 5 / out 6" with a MIDI PORTS row repeating that. The
   * header is the more compact of the two, so where they collide the row
   * is what goes.
   *
   * What is left splits by length rather than by category. A reading of a
   * few characters - 12 parameter sets, mode global, DSP 4% - is a chip:
   * it reads at a glance and costs no height, because the header band is
   * there whether or not anything is in it. A longer one, or one worth
   * lining up against the reading above it, stays a row. That is what
   * makes the panel short enough to sit level with the photograph.
   *
   * A device whose readings all fit in the header gets no panel, and the
   * pair collapses to one column: a heading over nothing is worse than
   * no heading. */
  const title = String(device.name || device.model || "device");
  const hint = String(device.transport || device.kind || "");
  const norm = (v) => String(v ?? "").trim().toLowerCase();
  const sameAs = (a, b) => {
    const x = norm(a);
    const y = norm(b);
    if (!x || !y) return false;
    // "OSC 127.0.0.1:7001 <- :9001" against "127.0.0.1:7001 <- :9001" is
    // one reading with a label stuck on the front, so the tail counts too.
    return x === y || y.endsWith(x) || x.endsWith(y);
  };

  const all = (device.kind === "madi" ? madiFacts(madi) : rigFacts(device, madi))
    .filter(([, v]) => !sameAs(v, title) && !sameAs(v, hint));

  /* Every reading is a chip. There is no readings panel any more.
   *
   * It went through three shapes - tiles under the photograph, a column
   * beside it, a column of one-line rows - and each was the same handful
   * of readings given a box, a heading and a column of its own. Six or
   * eight short values do not need that: they are chips, they sit in the
   * header band that exists anyway, and the card is then a photograph
   * with a line of readings over it, which is the whole thing. */
  const chips = all;

  const head = document.createElement("header");
  head.innerHTML = `<h3>${esc(title)}</h3>` +
    (hint ? `<span class="hint">${esc(hint)}</span>` : "");
  card.append(head);

  const photo = rigPhoto(device);
  const shot = document.createElement("div");
  shot.className = "rig-shot";
  if (photo) {
    // One panel, built the same way whichever face it is. "both" draws the
    // two side by side, which is what the rear markers are usually read
    // against - a socket means more next to the knob it belongs to.
    const faces = state.rigFace === "both" ? ["front", "back"] : [state.rigFace];
    shot.dataset.faces = String(faces.length);
    for (const face of faces) shot.append(rigPanel(photo, face, device, madi));
  } else {
    shot.dataset.empty = "1";
    shot.textContent = "no photograph for this model";
  }
  /* The photograph and the readings sit side by side rather than stacked.
   *
   * A rack panel is very wide and very short - the ADI-8 QS is 1400x132 -
   * so a card holding one is mostly empty either side of it, while the
   * facts underneath pushed the next device off the screen. Four units
   * stacked that way could not be seen at once, which is the one thing a
   * page called Rig is for. The facts take the space the panel was wasting,
   * and a narrow window puts them back underneath. */
  card.append(shot);

  /* The readings are their own panel beside the photograph, not a column
   * inside the same box. Glued in, one border round the pair said "these
   * are one thing" while the contents are two: a picture of a unit, and
   * what it is reporting. Two panels say that, and the readings keep a
   * heading of their own. */
  const body = document.createElement("div");
  body.className = "rig-pair";
  body.append(card);

  // A socket that has been clicked opens its panel beside the photograph,
  // which is what the second column of the pair exists for.
  /* The socket panel is not in here.
   *
   * It was, beside the photograph inside the card, and that was wrong
   * twice over. A rear panel photograph is wide and short - the UFX+ is
   * about 200px tall - and a socket feeding six sources is 450, so
   * opening one doubled the card's height and shoved the rest of the
   * page down: clicking a socket moved the thing you had just clicked.
   * And it took its width out of the photograph, which is the one thing
   * on this page that must not shrink. The page has margin going spare
   * at either side of the chain; the panel lives there now, in a rail
   * of its own, and the cards do not move at all when it opens. */

  /* One chip, in the header, next to the name.
   *
   * The pill row and the labelled rows underneath were the same readings
   * twice: the 6432 showed IN Optical, LOCK yes, SYNC yes, FORMAT 64ch
   * 48k, CLOCK MADI, RATE Single Speed, REMOTE MADI as chips, and then
   * MADI INPUT Optical, FORMAT 64ch // 48k frame, CLOCK MADI // Single
   * Speed, MIDI REMOTE MADI, LOCK locked and synced as rows. Four lines
   * of panel to say what was already said, and the rows say it better
   * because they are labelled and aligned.
   *
   * What a chip is good for is the one reading you want before you read
   * anything - is this thing answering - and the header has room for it
   * at no height at all. So the first pill, which is the liveness one for
   * every device kind, goes there and the rest go. */
  const pills = document.createElement("div");
  pills.className = "rig-pills";
  const words = (v) => String(v ?? "").toLowerCase().match(/[a-z0-9]+/g) || [];
  const said = new Set(all.map(([, v]) => norm(v)));
  const saidWords = all.map(([, v]) => new Set(words(v)));
  let locked = false;
  for (const pill of rigStatePills(device, madi)) {
    // A state pill that only restates a reading goes. What is kept is
    // liveness, which no reading carries.
    if (said.has(norm(pill.dataset.value))) continue;
    // "64ch 48k" is already in "64ch // 48k frame".
    const mine = words(pill.dataset.value);
    if (mine.length && saidWords.some((set) => mine.every((w) => set.has(w)))) continue;
    if (norm(pill.dataset.key) === "lock") locked = true;
    pills.append(pill);
  }
  for (const [k, v, tone] of chips) {
    // The lock and sync chips above say this, and carry the colour.
    if (locked && norm(k) === "lock") continue;
    pills.append(rigPill(k, v, { good: "ok", bad: "bad" }[tone]));
  }
  if (pills.children.length) head.append(pills);

  // A device that is not a MADI converter used to get two pills and nothing
  // else, which is most of why this page looked empty.

  // The ADI-6432 reports its whole front panel, so draw it.
  if (device.kind === "madi" && madi?.state) {
    const s = madi.state;
    const panel = document.createElement("div");
    panel.className = "rig-panel";

    /* The lamp rows are the same four rows the photograph's input matrix
     * shows, so they are the fallback rather than a second copy: with Show
     * connections on they are on the panel where they belong, next to the
     * labels RME printed for them, and repeating them underneath is 128
     * lamps of duplicate. With it off there is nowhere else to read them.
     * Same data, one place at a time. */
    if (!state.rigConns) {
      /* 32 lamps is wider than any side column should be, so this row
       * block spans the pair and sits underneath both. The narrow column
       * is for readings you scan; a 64-channel map is something you look
       * across, and it needs the width. */
      const rows = document.createElement("div");
      rows.className = "rig-panel rig-panel--wide";
      rows.append(rigLamps("MADI audio", s.madi_audio, "audio"));
      rows.append(rigLamps("AES lock", s.aes_lock, "lock"));
      rows.append(rigLamps("AES sync", s.aes_sync, "lock"));
      rows.append(rigLamps("AES audio", s.aes_audio, "audio"));
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = "One lamp per stereo pair, so 32 lamps is 64 channels. "
        + "Turn on Show connections to read these off the panel itself.";
      rows.append(note);
      body.append(rows);
    }
  }

  // The ADI-8 QS reports its panel too, in a different shape: eight trims
  // each way and a clock section rather than 128 lamps.
  if (device.kind === "madi" && madi?.state_8qs) {
    const s = madi.state_8qs;
    const panel = document.createElement("div");
    /* --wide as well, which is what puts it in a card. Without it the
       block has a top border and nothing else, so on the Hardware page the
       QS's four lamp rows floated on the page background between its card
       and the 6432's - reading as rows belonging to neither unit. The
       6432's equivalent block had the class and looked right, which is
       why it took a screenshot to notice. */
    panel.className = "rig-panel rig-panel--wide";
    // Eight lamps a row rather than 32, so these sit under the photograph.
    panel.append(rigLamps("trim in", s.trim_in?.map((v) => v !== 0), "audio"));
    panel.append(rigLamps("muted out", s.mute_outputs, "lock"));
    // Four AES ports, not one. Lock/Sync 3 carries AES 2-4 and went
    // undecoded for a while, so the panel used to show AES 1 alone.
    panel.append(rigLamps("AES lock", s.aes_lock, "lock"));
    panel.append(rigLamps("AES sync", s.aes_sync, "lock"));
    body.append(panel);
  }

  const report = device.kind === "madi" ? madi?.report : null;
  if (report?.lamps || report?.table || report?.routing) {
    const panel = document.createElement("div");
    panel.className = "rig-panel rig-panel--wide";
    for (const l of report.lamps || []) panel.append(rigLamps(l.name, l.on, l.tone));
    panel.insertAdjacentHTML("beforeend", madiReportHTML(report));
    body.append(panel);
  }
  return body;
}
function rigLink(label, detail, tone) {
  const link = document.createElement("div");
  link.className = "rig-link";
  if (tone) link.dataset.tone = tone;
  link.innerHTML = `<span class="rig-link-line"></span>` +
    `<span class="rig-link-label"><b>${esc(label)}</b>` +
    `${detail ? esc(detail) : ""}</span>` +
    `<span class="rig-link-line"></span>`;
  return link;
}
function rigAgo(iso) {
  if (!iso) return "never";
  const secs = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return secs < 90 ? `${Math.round(secs)}s ago` : `${Math.round(secs / 60)}m ago`;
}
/* The detail rail. Rendered beside the chain rather than inside a card,
 * and separately from it, so opening or closing a socket never relays
 * out a single device panel. */
function renderRigDetail() {
  const rail = $("#rig-detail");
  if (!rail) return;
  rail.innerHTML = "";
  dropDetachedRigMeters();
  if (!state.rigPort) { rail.hidden = true; return; }
  const before = rigMeters.length;
  const panel = rigPortPanel(state.rigPort.slug, state.rigPort.id);
  if (!panel) { rail.hidden = true; return; }
  rail.hidden = false;
  rail.append(panel);

  /* Spend the column's height on the meters.
   *
   * meterGrid sizes a cell the way a cell reads well in a wall of them,
   * which for one horizontal ladder is 34px - and the rail is a column
   * the height of the window with one socket's worth of content in it,
   * so a socket opened from the unit at the foot of the chain drew a
   * 34px line under a screen of nothing. The budget is the window less
   * the panel's own furniture, split between however many meters the
   * panel asked for, and paintFaceGrid caps the stretch so a strip does
   * not become a box with a line in it. */
  const mine = rigMeters.slice(before);
  if (mine.length) {
    const room = Math.max(0, (Number(window.innerHeight) || 900) - 200);
    const each = Math.floor(room / mine.length);
    for (const m of mine) m.fill = each;
  }

  /* Beside the device it belongs to, not at the top of the page.
   *
   * The rail is a column of its own next to a chain several screens
   * long, so a panel opened from the 6432 at the bottom was drawn level
   * with the ADI-2 at the top - a reading next to the wrong unit, which
   * is worse than no reading. It is offset to the card whose socket was
   * clicked, and sticks only once that card has scrolled past the top,
   * so it stays on screen while you are looking at that unit and does
   * not wander up to another one. */
  positionRigRail();
}
/* Beside its device, but never below the fold.
 *
 * Anchoring to the card is right and was not enough: the chain is
 * several screens long, so a socket on the last unit put the panel at
 * the very bottom of the page with the whole right-hand column empty
 * above it - a sliver of meter in the last 190px of the window. The
 * anchor is now the card's top or the lowest point that still leaves
 * the whole panel on screen, whichever is higher, so the panel rises
 * into the empty space instead of hanging off the end. Sticky still
 * handles scrolling the other way, and this runs on scroll as well as
 * on render, because both numbers move when the user scrolls. */
function positionRigRail() {
  const rail = $("#rig-detail");
  const chain = $("#rig-chain");
  if (!rail || rail.hidden || !chain || !state.rigPort) return;
  const card = [...$$(".rig-node")].find((n) =>
    n.querySelector(`.rig-port[data-slug="${state.rigPort.slug}"]`));
  if (!card) return;
  const chainTop = chain.getBoundingClientRect().top;
  const cardTop = card.getBoundingClientRect().top - chainTop;
  const panelH = rail.firstElementChild
    ? rail.firstElementChild.getBoundingClientRect().height : 0;
  const vh = Number(window.innerHeight) || 900;
  const lowest = vh - 12 - panelH - chainTop;
  const top = Math.min(cardTop, Math.max(0, lowest));
  rail.style.setProperty("--rig-rail-top", `${Math.max(0, Math.round(top))}px`);
}
function renderRig() {
  dropRigScreens();
  renderRigDetail();
  const host = $("#rig-chain");
  if (!host) return;
  const devices = state.devices || [];
  const scans = state.madi?.devices || [];
  // Two panels in one card need the width that is otherwise empty either
  // side; the CSS reads this rather than every card deciding for itself.
  host.dataset.faces = state.rigFace === "both" ? "2" : "1";
  // The registry's id for a MADI device is madi-<model>-<device>, decimal,
  // which is exactly what the scan record carries.
  const scanFor = (d) => scans.find((m) => `madi-${m.model_id}-${m.device_id}` === d.id) || null;

  host.replaceChildren();
  if (!devices.length) {
    host.innerHTML = `<p class="hint">No devices yet. RMEdiy looks for them at startup.</p>`;
    return;
  }

  const converters = devices.filter((d) => d.kind === "madi");
  const direct = devices.filter((d) => d.kind !== "madi");
  const carrier = new Map();
  for (const c of converters) {
    const scan = scanFor(c);
    carrier.set(c, scan ? rigCarrier(scan.port_name, devices) : null);
  }

  host.append(rigHostCard());

  for (const device of direct) {
    const branch = document.createElement("div");
    branch.className = "rig-branch";
    branch.append(rigLink("USB", device.kind === "adi2" ? "MIDI SysEx" : "OSC over UDP",
      device.online ? "live" : "dead"));
    branch.append(rigDeviceCard(device, null));
    for (const conv of converters) {
      if (carrier.get(conv) !== device) continue;
      const scan = scanFor(conv);
      branch.append(rigLink(...rigLinkText(scan, scans)));
      branch.append(rigDeviceCard(conv, scan));
    }
    host.append(branch);
  }

  // A converter whose carrier could not be worked out still belongs here;
  // saying "somewhere on this MIDI port" is better than leaving it out.
  for (const conv of converters) {
    if (carrier.get(conv)) continue;
    const scan = scanFor(conv);
    const branch = document.createElement("div");
    branch.className = "rig-branch";
    branch.append(rigLink(...rigLinkText(scan, scans)));
    branch.append(rigDeviceCard(conv, scan));
    host.append(branch);
  }

  const hint = $("#rig-hint");
  if (hint) {
    hint.textContent = `${devices.length} device${devices.length === 1 ? "" : "s"}`
      + (state.madi?.scanned_at ? ` · MADI scanned ${rigAgo(state.madi.scanned_at)}` : "");
  }
}
async function loadRig() {
  // Both, and not just the scan. The rail is populated by whatever else
  // happened to run first, so opening the Rig view straight after a reload
  // found state.devices empty and drew "no devices" over a working rig.
  const jobs = [
    request("/api/midi/madi").then((m) => { state.madi = m; }),
    // The server's own numbers, for the host card. A failure here must not
    // take the rig down with it - the page is still useful without them.
    request("/api/console/stats").then((st) => { state.serverStats = st; })
      .catch(() => { state.serverStats = null; }),
  ];
  if (!(state.devices || []).length) jobs.push(loadDevices());
  if (!Object.keys(RIG_PANELS).length) jobs.push(request("/img/panels.json").then(useRigPanels));
  await Promise.allSettled(jobs);
  renderRig();
}
