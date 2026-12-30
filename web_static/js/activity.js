/* The Activity card: every channel as a row, time from left to right, and the
 * colour is the level. A channel that dropped out, or one that should be silent and
 * is not, stands out without looking for it. */

const ACTIVITY_WHAT = [["rms", "Average (TotalMix's RMS)"], ["peak", "Highest peak"]];
function activityFields(o) {
  return `<label class="field"><span>Colour shows</span><select data-dopt="what">${ACTIVITY_WHAT.map(([v, n]) =>
    `<option value="${v}"${(o.what || "rms") === v ? " selected" : ""}>${n}</option>`).join("")}</select></label>`;
}
const pastHasRMS = () => Boolean(state.status?.totalmix?.rms_feed?.port);
/* The rows: the chosen channels, one bus, all, or those that had a signal. */
function activityCells(o, seconds, to, floor) {
  if (o.chans) return signalCells(dashChannels(o.chans).filter((ch) => !isADI8QSKey(ch.key)));
  const code = dashBusCode(o.bus);
  const cells = pastCells(false).filter((c) => ["active", "all"].includes(code) || c.key.startsWith(`${code}/`));
  return code !== "active" ? cells : cells.filter((c) => pastOf(c.keys, "peak", seconds, to).some((db) => db > -floor));
}
function activityLayout(cells, width, height) {
  const buses = [...new Set(cells.map((c) => c.key.split("/")[0]))];
  const foot = 16, free = height - foot;
  let head = buses.length > 1 ? 17 : 0;
  if (free < buses.length * head + cells.length * 3) head = 0;
  const row = Math.min(26, (free - head * buses.length) / Math.max(1, cells.length));
  const left = Math.round(clamp(width * 0.2, 56, 130));
  const rows = [];
  let y = 0, bus = "";
  for (const cell of cells) {
    const own = cell.key.split("/")[0];
    if (own !== bus) { bus = own; y += head; }
    rows.push({ cell, y });
    y += row;
  }
  return { rows, row, head, left, plot: Math.max(20, Math.floor(width - left)), bottom: y };
}
function mountActivity(host, o) {
  host.innerHTML = `<div class="card-plot"><canvas data-fill="1" role="img" aria-label="The level of each channel over time"></canvas></div>`
    + `<div class="card-foot"><button type="button" class="chip" data-act="hold" aria-pressed="false">Hold</button><button type="button" class="chip" data-act="save">Save as CSV</button><span class="hint"></span></div>`;
  const canvas = $("canvas", host), note = $(".hint", host), hold = $('[data-act="hold"]', host);
  watchSize(canvas.parentElement);
  const seconds = pastSeconds(o), sheet = document.createElement("canvas");
  let held = 0, at = null, shape = null, painted = "";
  const what = () => (o.what === "peak" || !pastHasRMS() ? "peak" : "rms");
  const to = () => held || levelPast.last;

  const paint = () => {
    askForPast(seconds);
    const now = performance.now(), floor = meterFloor(now), end = to();
    const width = hostWidth(canvas, 400), height = hostHeight(canvas, 260);
    // It is drawn again when a second is over, and when something about it changed.
    const signature = [end, levelPast.first, width, height, floor, what(), at?.x, at?.y, state.channels.length, document.documentElement.dataset.theme].join();
    if (signature !== painted) {
      painted = signature;
      const cells = levelPast.last ? activityCells(o, seconds, end, floor) : [];
      shape = { ...activityLayout(cells, width, height), end };
      drawActivity(canvas, sheet, shape, { seconds, what: what(), floor, width, height, at });
    }
    setText(note, activityNote());
  };
  const activityNote = () => {
    if (!levelPast.last) return "Reading what RMEdiy kept\u2026";
    if (!shape.rows.length) return o.chans ? "None of the chosen channels is there now." : "No signal in this time.";
    const spot = activityAt(shape, seconds, at);
    if (spot) {
      const text = (kind) => { const v = pastOf(spot.cell.keys, kind, 1, spot.second)[0]; return Number.isNaN(v) ? "not reported" : v <= -99 ? "silent" : `${formatLevel(v)} dBFS`; };
      return `${spot.cell.label}, ${pastTime(spot.second)}: peak ${text("peak")}${pastHasRMS() ? `, average ${text("rms")}` : ""}`;
    }
    const since = levelPast.first > shape.end - seconds + 1 ? ` Recorded since ${pastTime(levelPast.first)}.` : "";
    return held ? `Held at ${pastTime(held)}.` : `${what() === "rms" ? "Averages" : "Peaks"}, ${shape.rows.length} channels.${since}`;
  };
  canvas.addEventListener("pointermove", (event) => { at = { x: event.offsetX, y: event.offsetY }; paint(); });
  canvas.addEventListener("pointerleave", () => { at = null; paint(); });
  host.addEventListener("click", (event) => {
    const act = event.target.closest("[data-act]")?.dataset.act;
    if (act === "hold") {
      held = held ? 0 : levelPast.last;
      hold.setAttribute("aria-pressed", String(Boolean(held)));
      setText(hold, held ? "Go on" : "Hold");
      paint();
    } else if (act === "save" && shape?.rows.length) saveFile(`rmediy-activity-${new Date(to() * 1000).toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`, activityCSV(shape.rows.map((r) => r.cell), seconds, to()));
  });
  return paint;
}
function activityAt(shape, seconds, at) {
  if (!at || at.x < shape.left) return null;
  const row = shape.rows.find((r) => at.y >= r.y && at.y < r.y + shape.row);
  const second = shape.end - seconds + 1 + Math.min(seconds - 1, Math.floor(((at.x - shape.left) / shape.plot) * seconds));
  return row && second >= levelPast.first ? { cell: row.cell, second } : null;
}
function drawActivity(canvas, sheet, shape, { seconds, what, floor, width, height, at }) {
  const ctx = hidpi(canvas, width, height), t = theme();
  ctx.clearRect(0, 0, width, height);
  if (!shape.rows.length) return;
  const columns = Math.min(seconds, shape.plot);
  sheet.width = columns;
  sheet.height = shape.rows.length;
  const pen = sheet.getContext("2d"), image = pen.createImageData(columns, shape.rows.length);
  shape.rows.forEach(({ cell }, r) => {
    pastColumns(pastOf(cell.keys, what, seconds, shape.end), columns, what).forEach((db, x) => {
      if (Number.isNaN(db)) return;
      const [red, green, blue] = heatRGB((db + floor) / floor), i = 4 * (r * columns + x);
      image.data[i] = red; image.data[i + 1] = green; image.data[i + 2] = blue; image.data[i + 3] = 255;
    });
  });
  pen.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  const spot = at && shape.rows.find((r) => at.y >= r.y && at.y < r.y + shape.row);
  const gap = shape.row > 7 ? 1 : 0;
  let bus = "", named = -99;
  shape.rows.forEach(({ cell, y }, r) => {
    const own = cell.key.split("/")[0];
    const middle = Math.max(y + shape.row / 2, own !== bus && shape.head ? y + 5 : 6);
    ctx.textAlign = "left";
    if (own !== bus) {
      bus = own;
      if (shape.head) {
        ctx.font = `600 10px ${CANVAS_FONT}`;
        ctx.textBaseline = "alphabetic";
        ctx.fillStyle = t["--text-dim"];
        ctx.fillText({ in: "Inputs", pb: "Playback", out: "Outputs" }[bus] || bus, 0, y - 4);
      }
    }
    ctx.drawImage(sheet, 0, r, columns, 1, shape.left, y, shape.plot, Math.max(1, shape.row - gap));
    // With thin rows a name is left out where it would touch another, but never the pointed one.
    if (middle - named >= 10.5 && (!spot || Math.abs(spot.y - y) >= 10.5) || spot?.cell === cell) {
      named = middle;
      ctx.font = `10px ${CANVAS_FONT}`;
      ctx.textBaseline = "middle";
      ctx.fillStyle = spot?.cell === cell ? t["--neon"] : t["--text"];
      ctx.fillText(fitText(ctx, cell.label, shape.left - 8), 0, middle);
    }
  });
  if (spot && at.x >= shape.left) {
    ctx.strokeStyle = t["--text"];
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(at.x) + 0.5, 0);
    ctx.lineTo(Math.round(at.x) + 0.5, shape.bottom);
    ctx.stroke();
  }
  drawPastAxis(ctx, shape.left, shape.plot, Math.min(height - 3, shape.bottom + 13), seconds, shape.end);
  // What the colours mean, between the two times.
  const wide = Math.min(120, shape.plot - 170), x0 = shape.left + (shape.plot - wide) / 2, y0 = Math.min(height - 11, shape.bottom + 5);
  if (wide < 50) return;
  for (let i = 0; i < wide; i++) { ctx.fillStyle = heatCSS(i / wide); ctx.fillRect(x0 + i, y0, 1, 7); }
  ctx.fillStyle = t["--text-dim"];
  ctx.textAlign = "right";
  ctx.fillText(`\u2212${floor}`, x0 - 4, y0 + 8);
  ctx.textAlign = "left";
  ctx.fillText("0 dBFS", x0 + wide + 4, y0 + 8);
}
function activityCSV(cells, seconds, to) {
  // A name from TotalMix that begins like a formula is only text.
  const quote = (text) => `"${String(text).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  const columns = cells.flatMap((c) => ["peak", "rms"].map((what) => ({ name: quote(`${c.label} ${CELL_BUS[c.key.split("/")[0]] || ""} ${what === "rms" ? "average" : what}`), values: pastOf(c.keys, what, seconds, to) })));
  const lines = [["Time", ...columns.map((c) => c.name)].join()];
  for (let i = 0; i < seconds; i++) {
    const second = to - seconds + 1 + i;
    if (second < levelPast.first) continue;
    lines.push([new Date(second * 1000).toISOString(), ...columns.map((c) => (Number.isNaN(c.values[i]) ? "" : c.values[i].toFixed(1)))].join());
  }
  return `${lines.join("\r\n")}\r\n`;
}
