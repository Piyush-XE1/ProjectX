// Footprint helpers shared by the 3D model, collisions and the minimap.
// A building is a rectangle unless it has shape 'U' or 'L'.
//   U: courtyard block, open towards the south (+z). Notch = notchW * w by notchD * d.
//   L: wing with the north-east corner cut out. Notch = notchW * w by notchD * d.

const DEFAULT_NOTCH_W = 0.5, DEFAULT_NOTCH_D = 0.45;

// Outline as [x, z] points in world coordinates, or null for a plain rectangle.
export function footprintPolygon(b) {
  if (b.poly) return b.poly;                  // real outline (OSM)
  if (!b.shape) return null;
  const x0 = b.cx - b.w / 2, x1 = b.cx + b.w / 2;
  const z0 = b.cz - b.d / 2, z1 = b.cz + b.d / 2;
  const nw = b.w * (b.notchW ?? DEFAULT_NOTCH_W), nd = b.d * (b.notchD ?? DEFAULT_NOTCH_D);
  if (b.shape === 'U') {
    const nx0 = b.cx - nw / 2, nx1 = b.cx + nw / 2, nz0 = z1 - nd;
    return [[x0, z0], [x1, z0], [x1, z1], [nx1, z1], [nx1, nz0], [nx0, nz0], [nx0, z1], [x0, z1]];
  }
  if (b.shape === 'L') {
    const nx0 = x1 - nw, nz1 = z0 + nd;
    return [[x0, z0], [nx0, z0], [nx0, nz1], [x1, nz1], [x1, z1], [x0, z1]];
  }
  throw new Error(`Unknown building shape: ${b.shape}`);
}

// Rectangles that together cover the footprint (used for walking collisions).
export function footprintRects(b) {
  if (b.poly) return polygonRects(b.poly);
  const x0 = b.cx - b.w / 2, x1 = b.cx + b.w / 2;
  const z0 = b.cz - b.d / 2, z1 = b.cz + b.d / 2;
  if (!b.shape) return [{ minX: x0, maxX: x1, minZ: z0, maxZ: z1 }];
  const nw = b.w * (b.notchW ?? DEFAULT_NOTCH_W), nd = b.d * (b.notchD ?? DEFAULT_NOTCH_D);
  if (b.shape === 'U') {
    const nx0 = b.cx - nw / 2, nx1 = b.cx + nw / 2, nz0 = z1 - nd;
    return [
      { minX: x0, maxX: nx0, minZ: z0, maxZ: z1 },
      { minX: nx1, maxX: x1, minZ: z0, maxZ: z1 },
      { minX: nx0, maxX: nx1, minZ: z0, maxZ: nz0 },
    ];
  }
  const nx0 = x1 - nw, nz1 = z0 + nd;
  return [
    { minX: x0, maxX: nx0, minZ: z0, maxZ: z1 },
    { minX: nx0, maxX: x1, minZ: nz1, maxZ: z1 },
  ];
}

// Split a polygon into axis-aligned rectangles (one per horizontal band between vertices).
// Exact for the polygon: no vertex lies inside a band, so each band's edge crossings are fixed.
function polygonRects(poly) {
  const zs = [...new Set(poly.map((p) => p[1]))].sort((a, b) => a - b);
  const rects = [];
  for (let i = 0; i + 1 < zs.length; i++) {
    const za = zs[i], zb = zs[i + 1], zm = (za + zb) / 2;
    const xs = [];
    for (let k = 0; k < poly.length; k++) {
      const [ax, az] = poly[k], [bx, bz] = poly[(k + 1) % poly.length];
      if ((az > zm) !== (bz > zm)) xs.push(ax + ((zm - az) * (bx - ax)) / (bz - az));
    }
    xs.sort((a, b) => a - b);
    for (let j = 0; j + 1 < xs.length; j += 2) {
      if (xs[j + 1] - xs[j] > 0.05) rects.push({ minX: xs[j], maxX: xs[j + 1], minZ: za, maxZ: zb });
    }
  }
  return rects;
}
