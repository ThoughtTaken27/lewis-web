// Compares speech made on this device with a reference made at full precision, so "it ran" also means "it sounds right".
const SIZE = 1024, HOP = 480, BANDS = 20, RATE = 24000;
const edges = Array.from({ length: BANDS + 1 }, (_, i) => Math.round(SIZE * 80 * Math.pow(10000 / 80, i / BANDS) / RATE));
for (let i = 1; i <= BANDS; i++) edges[i] = Math.max(edges[i], edges[i - 1] + 1);
const win = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len;
    for (let k = 0; k < len / 2; k++) {
      const c = Math.cos(a * k), s = Math.sin(a * k);
      for (let i = k; i < n; i += len) {
        const q = i + len / 2, xr = re[q] * c - im[q] * s, xi = re[q] * s + im[q] * c;
        re[q] = re[i] - xr; im[q] = im[i] - xi; re[i] += xr; im[i] += xi;
      }
    }
  }
}

export function measure(x) {
  let bad = 0, peak = 0;
  for (const v of x) { if (!Number.isFinite(v)) bad++; else if (Math.abs(v) > peak) peak = Math.abs(v); }
  const power = new Float64Array(BANDS), env = [];
  if (!bad) for (let at = 0; at + SIZE <= x.length; at += HOP) {
    const re = new Float32Array(SIZE), im = new Float32Array(SIZE);
    let e = 0;
    for (let i = 0; i < SIZE; i++) { re[i] = x[at + i] * win[i]; e += x[at + i] ** 2; }
    env.push(+Math.sqrt(e / SIZE).toFixed(5));
    fft(re, im);
    for (let b = 0; b < BANDS; b++) for (let k = edges[b]; k < edges[b + 1]; k++) power[b] += re[k] ** 2 + im[k] ** 2;
  }
  const frames = Math.max(env.length, 1);
  return { samples: x.length, bad, peak: +peak.toFixed(4), bands: Array.from(power, p => +(10 * Math.log10(p / frames + 1e-9)).toFixed(2)), env };
}

export function compare(a, ref) {
  if (a.bad || !a.env.length) return { ok: false, why: a.bad ? 'broken samples' : 'no audio' };
  const spectrum = a.bands.reduce((s, v, i) => s + Math.abs(v - ref.bands[i]), 0) / a.bands.length;
  const n = Math.min(a.env.length, ref.env.length), mean = e => e.slice(0, n).reduce((s, v) => s + v, 0) / n;
  const ma = mean(a.env), mr = mean(ref.env);
  let ab = 0, aa = 0, rr = 0;
  for (let i = 0; i < n; i++) { const p = a.env[i] - ma, q = ref.env[i] - mr; ab += p * q; aa += p * p; rr += q * q; }
  const shape = ab / Math.sqrt(aa * rr + 1e-12), length = a.samples / ref.samples;
  return { ok: spectrum < 3 && shape > 0.85 && Math.abs(length - 1) < 0.04 && a.peak < 1.5, spectrum: +spectrum.toFixed(2), shape: +shape.toFixed(3), length: +length.toFixed(3) };
}
