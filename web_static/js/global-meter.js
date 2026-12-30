/* Every channel of the interface at once, after DIGICheck's Global Level Meter: one
 * thin bar each, inputs over playback over outputs, the same number above itself. */
const GLOBAL_ROWS = [["in", "Inputs"], ["pb", "Playback"], ["out", "Outputs"]];
const globalShape = new WeakMap();
function paintGlobalMeter(now, canvas) {
  const rows = GLOBAL_ROWS.map(([bus, name]) => ({ name, list: (state.channels || []).filter((c) => c.bus === bus) })).filter((r) => r.list.length);
  if (!rows.length) { dashPlaceholder(canvas, "TotalMix has not reported its channels yet."); return; }
  dashPlaceholder(canvas, null);
  if (!globalShape.has(canvas)) wireGlobalMeter(canvas);
  const width = hostWidth(canvas, 640), height = hostHeight(canvas, 240), ctx = hidpi(canvas, width, height), t = theme(), floor = meterFloor(now);
  ctx.clearRect(0, 0, width, height);
  const count = Math.max(...rows.flatMap((r) => r.list.map((c) => c.index))) + 1;
  const left = width > 420 ? 56 : 0, slot = (width - left) / count, tall = height / rows.length, foot = 14, run = tall - foot - 6;
  const bar = Math.max(1, slot - (slot > 5 ? 2 : slot > 3 ? 1 : 0.5));
  globalShape.set(canvas, { rows, left, slot, tall });
  rows.forEach(({ name, list }, r) => {
    const bottom = (r + 1) * tall - foot, colour = meterGradient(ctx, 0, bottom, 0, bottom - run, t);
    ctx.font = `10px ${CANVAS_FONT}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = t["--text-dim"];
    if (left) ctx.fillText(name, 0, bottom - run / 2);
    ctx.fillStyle = t["--meter-track"];
    for (const ch of list) ctx.fillRect(left + ch.index * slot, bottom - run, bar, run);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    for (const ch of list) {
      const x = left + ch.index * slot, db = ballistic(`pk:${ch.key}`, Math.max(MIN_DB, ...meterValues(ch.key)), now);
      const held = state.peakHold ? peakFor(`gm:${ch.key}`, db, now) : MIN_DB;
      const mark = held > -floor ? (meterPercent(held, floor) / 100) * run : null;
      const lit = Math.max(0, barBelowPeak((meterPercent(db, floor) / 100) * run, mark, run));
      ctx.fillStyle = colour;
      ctx.fillRect(x, bottom - lit, bar, lit);
      if (mark !== null) { ctx.fillStyle = holdColour(t) || colour; ctx.fillRect(x, bottom - mark - 1, bar, 1.5); }
      // It reached full scale since the Meters page's list was started.
      if (session.byKey.get(ch.key)?.full) { ctx.fillStyle = t["--meter-clip"]; ctx.fillRect(x, bottom - run - 4, bar, 3); }
      if (ch.index % 8 === 0) { ctx.fillStyle = t["--text-dim"]; ctx.fillText(String(ch.index + 1), x + Math.max(bar / 2, 6), bottom + 11); }
    }
  });
}
function globalMeterAt(canvas, event) {
  const s = globalShape.get(canvas);
  if (!s?.rows) return null;
  const index = Math.floor((event.offsetX - s.left) / s.slot);
  return s.rows[Math.floor(event.offsetY / s.tall)]?.list.find((c) => c.index === index) || null;
}
function wireGlobalMeter(canvas) {
  globalShape.set(canvas, {});
  canvas.style.cursor = "pointer";
  canvas.addEventListener("pointermove", (event) => {
    const ch = globalMeterAt(canvas, event);
    const title = ch ? `${ch.name}: ${formatLevel(Math.max(MIN_DB, ...meterValues(ch.key)))} dBFS. Press to go to it in the mixer.` : "";
    if (canvas.title !== title) canvas.title = title;
  });
  canvas.addEventListener("click", (event) => {
    const ch = document.body.dataset.dashEdit === "1" ? null : globalMeterAt(canvas, event);
    if (ch && !isEmbedded()) goToStrip(channelGroups().byKey.get(ch.key)?.members[0] || ch);
  });
}
