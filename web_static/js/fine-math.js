/* Calculations on the fine spectrum: 480 steps of power, 48 to an octave from 20 Hz.
 * Uses no other file and no browser. */
const FINE = { from: 20, per: 48, steps: 480 };
const NOTE_NAMES = ["C", "C\u266f", "D", "D\u266f", "E", "F", "F\u266f", "G", "G\u266f", "A", "A\u266f", "B"];
const stepHz = (step) => FINE.from * 2 ** (step / FINE.per);
const hzStep = (hz) => FINE.per * Math.log2(hz / FINE.from);
const hzText = (hz) => (hz < 1000 ? `${hz.toFixed(hz < 100 ? 1 : 0)} Hz` : `${(hz / 1000).toFixed(2)} kHz`);
function noteText(hz) {
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}
const fineDB = (power) => (power > 0 ? 10 * Math.log10(power) : -Infinity);

/* The power in a part of the spectrum, from one place to another, also between steps. */
function finePower(power, from, to) {
  let sum = 0;
  for (let i = Math.max(0, Math.floor(from)); i < Math.min(power.length, to); i++) sum += power[i] * (Math.min(to, i + 1) - Math.max(from, i));
  return sum;
}
/* Each step as the sum over `wide` steps around it. A tone keeps its level at every width,
 * and noise reads higher the wider it is, as on any analyser with bands. */
function widen(power, wide) {
  if (wide <= 1) return Float64Array.from(power);
  const before = new Float64Array(power.length + 1);
  for (let i = 0; i < power.length; i++) before[i + 1] = before[i] + power[i];
  const upTo = (x) => { const c = Math.min(power.length, Math.max(0, x)), i = Math.floor(c); return before[i] + (i < power.length ? power[i] * (c - i) : 0); };
  return Float64Array.from(power, (_, i) => Math.max(0, upTo(i + 0.5 + wide / 2) - upTo(i + 0.5 - wide / 2)));
}
/* The highest tones, strongest first: where they are, between the steps, and their level.
 * A peak stands 3 dB above what is an eighth of an octave to both sides. */
const PEAK_HALF = 2;
function finePeaks(power, most, floor) {
  const near = widen(power, 2 * PEAK_HALF + 1), found = [], least = 10 ** (floor / 10);
  for (let i = 0; i < near.length; i++) {
    if (near[i] < least) continue;
    let top = true;
    for (let d = 1; d <= 6 && top; d++) top = near[i] >= (near[i + d] ?? 0) && near[i] > (near[i - d] ?? 0);
    if (!top || (near[i - 6] ?? 0) * 2 > near[i] || (near[i + 6] ?? 0) * 2 > near[i]) continue;
    found.push(peakAt(power, i));
  }
  return found.sort((a, b) => b.db - a.db).slice(0, most);
}
function peakAt(power, i) {
  let sum = 0, at = 0;
  for (let j = Math.max(0, i - 2 * PEAK_HALF); j <= Math.min(power.length - 1, i + 2 * PEAK_HALF); j++) { sum += power[j]; at += power[j] * (j + 0.5); }
  const step = sum ? at / sum : i + 0.5;
  return { step, hz: stepHz(step), db: fineDB(sum) };
}
/* How clean a test tone is. Only where one tone is nearly everything there is: in music
 * the overtones belong to the sound. A tenth of its level may be something else. Overtones are counted up to the tenth and 20 kHz. */
function toneQuality(power) {
  const all = power.reduce((sum, p) => sum + p, 0), tone = finePeaks(power, 1, -80)[0];
  if (!tone || !(all > 0)) return null;
  const around = (step) => finePower(power, step - 3.5, step + 3.5), main = around(tone.step);
  if (main < 0.99 * all) return null;
  let over = 0, n = 0;
  for (let k = 2; k <= 10; k++) {
    const step = tone.step + hzStep(k * FINE.from);
    if (step > FINE.steps - 4) break;
    over += around(step);
    n++;
  }
  return { hz: tone.hz, db: fineDB(main), overtones: n ? Math.sqrt(over / main) : null, rest: Math.sqrt(Math.max(0, all - main) / main) };
}
