// Footprint helpers shared by the 3D model, collisions and the minimap.
// A building is a rectangle unless it has shape 'U' or 'L'.
//   U: courtyard block, open towards the south (+z). Notch = notchW * w by notchD * d.
//   L: wing with the north-east corner cut out. Notch = notchW * w by notchD * d.

const DEFAULT_NOTCH_W = 0.5, DEFAULT_NOTCH_D = 0.45;

// Outline as [x, z] points in world coordinates, or null for a plain rectangle.
export function footprintPolygon(b) {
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
