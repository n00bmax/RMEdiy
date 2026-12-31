// Offline spectrum resolution experiment. No driver, mixer or capture involved.
// node tools/resolution-audit.mjs [sampleRate]
// The FFT is padded 4x to sample the curve between bins. All window lengths
// reported below are the number of real samples, excluding that padding.
import assert from "node:assert/strict";

const fs = Number(process.argv[2] ?? 48000);
assert.ok(Number.isInteger(fs) && fs >= 32000 && fs <= 384000);
const tau = 2 * Math.PI, pad = 4, phases = 16;

// Window a real sine and return just the low-frequency bins of its FFT.
function tone(n, hz, phase) {
  const m = n * pad, re = new Float64Array(m), im = new Float64Array(m);
  for (let j = 0; j < n; j++) {
    re[j] = Math.sin(tau * hz * j / fs + phase) * (.5 - .5 * Math.cos(tau * j / n));
  }
  for (let i = 1, j = 0; i < m; i++) {
    let b = m >> 1;
    while (j & b) { j ^= b; b >>= 1; }
    j ^= b;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  const cos = new Float64Array(m / 2), sin = new Float64Array(m / 2);
  for (let size = 2; size <= m; size *= 2) {
    const half = size / 2;
    for (let j = 0; j < half; j++) {
      cos[j] = Math.cos(tau * j / size);
      sin[j] = -Math.sin(tau * j / size);
    }
    for (let start = 0; start < m; start += size) {
      for (let j = 0; j < half; j++) {
        const i = start + j, a = cos[j], b = sin[j];
        const k = i + half;
        const x = a * re[k] - b * im[k], y = a * im[k] + b * re[k];
        re[k] = re[i] - x; im[k] = im[i] - y;
        re[i] += x; im[i] += y;
      }
    }
  }
  const end = Math.max(4 * pad + 1, Math.ceil(150 * m / fs) + 3);
  return [re.slice(0, end), im.slice(0, end)];
}

// Linearity lets us rotate the second tone without rerunning the FFT.
// Keep the negative frequency of each real sinusoid as well.
function experiment(n) {
  const cache = new Map(), bin = fs / n, step = bin / pad;
  const read = (f, p = 0) => {
    const key = f + "/" + p;
    if (!cache.has(key)) cache.set(key, tone(n, f, p));
    return cache.get(key);
  };
  const [pure] = read(4 * bin, Math.PI / 2);
  assert.ok(Math.abs(pure[4 * pad] * 4 / n - 1) < 1e-8);
  function count(f1, f2, db = 0) {
    const [a, b] = read(f1), [c, d] = read(f2), [e, g] = read(f2, Math.PI / 2);
    let split = 0;
    for (let j = 0; j < phases; j++) {
      const phase = tau * j / phases, gain = 10 ** (db / 20);
      const x = gain * Math.cos(phase), y = gain * Math.sin(phase);
      const p = a.map((v, i) => (v + c[i]*x + e[i]*y)**2 + (b[i] + d[i]*x + g[i]*y)**2);
      // Reject phase cancellation tricks and sidelobes: require a local peak
      // near each input, each within 3 dB of its isolated amplitude.
      function peak(f, amp) {
        const tol = Math.min((f2 - f1) / 4, bin / 2);
        let k = -1;
        for (let i = 1; i < p.length - 1; i++) {
          if (Math.abs(i * step - f) > tol || p[i] < p[i-1] || p[i] < p[i+1]) continue;
          if (Math.abs(10 * Math.log10(p[i] / (amp*n/4)**2)) > 3) continue;
          if (k < 0 || p[i] > p[k]) k = i;
        }
        return k;
      }
      const l = peak(f1, 1), r = peak(f2, gain);
      if (l < 0 || r <= l + 1) continue;
      const dip = 10 * Math.log10(Math.min(p[l], p[r]) / Math.min(...p.subarray(l + 1, r)));
      if (dip >= 3) split++;
    }
    return split;
  }
  return { n, ms: +(1000*n/fs).toFixed(2), binHz: +bin.toFixed(4),
    "58+67": count(58,67), "60+63": count(60,63), "60+61": count(60,61),
    "60+60.5": count(60,60.5), "60+63 (-30dB)": count(60,63,-30) };
}

console.log("Rate", fs, "Hz. Successful splits out of", phases, "relative phases, periodic Hann.");
const results = [4096,8192,16384,32768,65536,131072,262144].map(experiment);
console.table(results);
if (fs === 48000) {
  assert.equal(results[0]["58+67"], 0);
  assert.equal(results.at(-1)["60+60.5"], phases);
}
