/* The scale of the meters: how dB are spread along a bar, and where it ends. */

/* Meter scale.
 *
 * A linear dB scale wastes most of the bar on levels nobody cares about: at a
 * -60 floor, everything from -60 to -20 takes two thirds of the travel and
 * the musical range is squeezed into the top third. TotalMix and DigiCheck
 * both taper their scales - compressed at the bottom, open at the top - which
 * is why their meters look alive. These anchors follow the spacing printed on
 * TotalMix's own fader scale; values between them are interpolated. */
const METER_CURVE = [
  [-90, 0.00], [-60, 0.15], [-50, 0.23], [-40, 0.31], [-30, 0.42],
  [-20, 0.55], [-12, 0.68], [-6, 0.82], [-3, 0.91], [0, 1.00],
];
function meterCurve(db) {
  if (db <= METER_CURVE[0][0]) return 0;
  if (db >= 0) return 1;
  for (let i = 1; i < METER_CURVE.length; i += 1) {
    const [x1, y1] = METER_CURVE[i];
    if (db <= x1) {
      const [x0, y0] = METER_CURVE[i - 1];
      return y0 + ((db - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return 1;
}
/* Auto scale: the smallest floor that still contains the quietest channel
 * carrying signal, so the bars use their full length instead of all bunching
 * against one end.
 *
 * Re-chosen twice a second with a 3 dB deadband, because a floor that
 * switches on a transient makes every meter on the page jump at once - the
 * scale moving is far more distracting than a bar being short. */
const AUTO_FLOORS = [40, 60, 90];
const AUTO_RECHECK_MS = 500;
const AUTO_DEADBAND_DB = 3;
let autoScaleState = { floor: 60, at: -1e9 };
function autoFloor(now) {
  if (now - autoScaleState.at < AUTO_RECHECK_MS) return autoScaleState.floor;
  autoScaleState.at = now;
  const live = Object.values(state.meters).filter((v) => typeof v === "number" && v > -120);
  if (!live.length) return autoScaleState.floor;
  // The quietest channel that is doing anything, ignoring the ones sitting
  // at the very bottom - a muted input should not drag the scale to -90.
  const loudest = Math.max(...live);
  const active = live.filter((v) => v > loudest - 60);
  const quietest = Math.min(...active);
  // A shorter scale has to clear it twice, or a level at the edge switches to and fro.
  const wanted = AUTO_FLOORS.find((f) => quietest > -f + AUTO_DEADBAND_DB * (f < autoScaleState.floor ? 2 : 1))
    ?? AUTO_FLOORS[AUTO_FLOORS.length - 1];
  if (wanted !== autoScaleState.floor) {
    autoScaleState.floor = wanted;
    dorroughTickCache.lo = null;
  }
  return autoScaleState.floor;
}
function showFloor(value) {
  for (const id of ["#meter-scale", "#overview-scale", "#opt-floor", "#surround-scale"]) {
    const node = document.querySelector(id);
    if (node && node.value !== String(value)) node.value = String(value);
  }
}
/* The floor every face reads. One place, so auto scale reaches all of them. */
function meterFloor(now = performance.now(), face = state.meterStyle) {
  if (meterOpts.autoScale) return autoFloor(now);
  if (meterOpts.floorPerFace) {
    const own = meterOpts.floorBy?.[face];
    if (own) return Math.abs(own);
  }
  return Math.abs(state.meterFloor || 60);
}
/* What counts as "there is signal here". It is the floor the meters are
 * drawing to, so a channel the list calls active is one you can actually see
 * move - with a guard, because a -40 dB floor would otherwise hide channels
 * that are quietly doing their job and make the desk look half dead. */
function signalFloor(now = performance.now()) {
  return Math.min(state.signalFloor, -Math.abs(meterFloor(now)));
}
/* The floor the controls should show and write: the active face's own when
 * they are kept apart, the shared one otherwise. */
function activeFloor() {
  if (meterOpts.floorPerFace) {
    const own = meterOpts.floorBy?.[state.meterStyle];
    if (own) return Math.abs(own);
  }
  return Math.abs(state.meterFloor || 60);
}
/* meterPercent maps dBFS onto the bar, renormalised so the selected floor is
 * still the bottom of the scale. The mixer reads none of these meter settings;
 * see drawLanes. */
function meterPercent(db, floor) {
  if (db === undefined || db === null || db <= NO_LEVEL) return 0;
  const base = meterCurve(-Math.abs(floor));
  if (base >= 1) return 0;
  return clamp(((meterCurve(db) - base) / (1 - base)) * 100, 0, 100);
}
/* Where a bar ends when its held peak is drawn over it: a little short of the
 * mark. TotalMix sends peaks only, so on dense music the bar stands right
 * against its own held peak, and a small fall could not be seen. Pixels along
 * the bar; `mark` is null when no peak is drawn. */
const peakGap = (length) => clamp(length * 0.01, 3, 10);
function barBelowPeak(run, mark, length) {
  return mark === null ? run : Math.min(run, mark - 1 - peakGap(length));
}
