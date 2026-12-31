/* The calculations behind the meters, one step at a time: what there was, what is there
 * now and how long it took give what comes next. They know no channel, face, setting or
 * page, so each can be tried by itself. levels.js keeps what they need between frames.
 * module-check holds this file to that. */

/* One step of a first-order lag. 1 - e^(-dt/tau) is the exact step response, so it is
 * right at any frame rate. */
const towards = (had, target, dt, tau) => had + (target - had) * (1 - Math.exp(-dt / tau));

/* A peak meter: a short way up, and down by a fixed number of dB a second. */
function attackRelease(had, target, dt, attackS, releaseDbS) {
  if (target < had) return Math.max(target, had - releaseDbS * dt);
  const value = towards(had, target, dt, attackS);
  // Stop chasing an asymptote once the gap is inaudible.
  return target - value < 0.05 ? target : value;
}

/* A held peak: { db, since }, and what it shows now. After the hold it falls until the
 * level meets it. */
function holdStep(had, level, now, holdMs, fallDbS) {
  if (!had || level >= had.db) return { held: { db: level, since: now }, shown: level };
  const over = now - had.since - holdMs;
  if (over <= 0) return { held: had, shown: had.db };
  const fallen = had.db - (over / 1000) * fallDbS;
  return fallen <= level ? { held: { db: level, since: now }, shown: level } : { held: had, shown: fallen };
}

/* Readings with the time each arrived, { t, v }, oldest first. `way` is how long the way
 * to a new reading is after a pause: the level held until then. */
function noteReading(h, value, at, way, keep) {
  const n = h.t.length;
  if (n && h.v[n - 1] === value) return; // nothing new arrived
  if (n && at - h.t[n - 1] > way + 30) { h.t.push(at - way); h.v.push(h.v[n - 1]); }
  h.t.push(at);
  h.v.push(value);
  if (h.t.length > keep) {
    h.t.splice(0, h.t.length - keep);
    h.v.splice(0, h.v.length - keep);
  }
}
/* The reading at a moment, on the line between the two around it. */
function readingAt({ t, v }, at) {
  const n = t.length;
  if (at >= t[n - 1]) return v[n - 1];
  for (let i = n - 1; i > 0; i -= 1) {
    if (t[i - 1] > at) continue;
    const a = v[i - 1], b = v[i];
    // A silent channel reads -Infinity; there is no line to that.
    if (!Number.isFinite(a) || !Number.isFinite(b)) return a;
    return a + (b - a) * ((at - t[i - 1]) / (t[i] - t[i - 1]));
  }
  return v[0];
}
/* The highest reading after one moment and up to another, or -Infinity. */
function highestBetween({ t, v }, after, until) {
  let top = -Infinity;
  for (let i = t.length - 1; i >= 0 && t[i] > after; i -= 1) if (t[i] <= until) top = Math.max(top, v[i]);
  return top;
}
