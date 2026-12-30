// Procedural noise for surface variation (grime, mottling, patchy wear).
// Tileable value noise + fractal sum, so textures repeat without visible seams.

// Small seeded PRNG (mulberry32) so the same seed always gives the same pattern.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Lattice of random values with period `p` (wraps, so the pattern tiles).
function makeLattice(p, rand) {
  const v = new Float32Array(p * p);
  for (let i = 0; i < v.length; i++) v[i] = rand();
  return v;
}

const smooth = (t) => t * t * (3 - 2 * t);

// Sample one octave at (u, v) in [0,1), lattice period p.
function sampleLattice(lat, p, u, v) {
  const x = u * p, y = v * p;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = smooth(x - x0), fy = smooth(y - y0);
  const x1 = (x0 + 1) % p, y1 = (y0 + 1) % p;
  const xa = ((x0 % p) + p) % p, ya = ((y0 % p) + p) % p;
  const a = lat[ya * p + xa], b = lat[ya * p + x1];
  const c = lat[y1 * p + xa], d = lat[y1 * p + x1];
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}

// Fractal noise in [0,1] for a w×h grid. `period` = base lattice cells across the image.
export function fbmGrid(w, h, { period = 4, octaves = 4, persistence = 0.5, seed = 1 } = {}) {
  const rand = rng(seed);
  const octs = [];
  let p = period;
  for (let o = 0; o < octaves; o++) {
    octs.push({ lat: makeLattice(p, rand), p, amp: Math.pow(persistence, o) });
    p *= 2;
  }
  let total = 0;
  for (const o of octs) total += o.amp;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const v = y / h;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      let s = 0;
      for (const o of octs) s += sampleLattice(o.lat, o.p, u, v) * o.amp;
      out[y * w + x] = s / total;
    }
  }
  return out;
}

// Multiply canvas brightness by a noise field: amount 0 = no change, 0.2 = ±20 % variation.
// Pass `tint` to also shift the colour a little (warm/cool patches), `tintAmount` controls strength.
export function applyNoise(canvas, opts = {}) {
  const { amount = 0.15, period = 4, octaves = 4, seed = 1, persistence = 0.5, tint = null, tintAmount = 0 } = opts;
  const g = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  const n = fbmGrid(w, h, { period, octaves, seed, persistence });
  const tr = tint ? tint : null;
  for (let i = 0, p = 0; i < n.length; i++, p += 4) {
    const k = 1 + amount * (n[i] * 2 - 1);            // brightness factor
    d[p] *= k; d[p + 1] *= k; d[p + 2] *= k;
    if (tr) {
      const t = (n[i] - 0.5) * 2 * tintAmount;         // -tintAmount..+tintAmount
      d[p] += tr[0] * t; d[p + 1] += tr[1] * t; d[p + 2] += tr[2] * t;
    }
  }
  g.putImageData(img, 0, 0);
  return canvas;
}
