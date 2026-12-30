// Boundary walls for the campus.
// Three enclosures, nested:
//   1. Girls' hostels: a wall around the three Girls Hostels, opening near Girls Hostel 3 (the senior block).
//   2. Faith Centre: a wall around the Faith Centre, with an opening where the path to it crosses the wall.
//   3. Whole campus: a wall around everything, with the opening at the Main Gate.
// Any road or path that crosses a wall also gets an opening, so vehicles and walkers can still get through.
// Units are metres. x = east, z = south.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const WALL_H = 2.4;     // wall height
const WALL_T = 0.5;            // wall thickness
const PIER_W = 1.3, PIER_H = 3.0;
const GATE_W = 12, DOOR_W = 10;
const OUTER_OFFSET = 15;       // how far the campus wall sits outside the outermost buildings

const bbox = (list, pad) => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const b of list) {
    x0 = Math.min(x0, b.cx - b.w / 2); x1 = Math.max(x1, b.cx + b.w / 2);
    z0 = Math.min(z0, b.cz - b.d / 2); z1 = Math.max(z1, b.cz + b.d / 2);
  }
  return [
    { x: x0 - pad, z: z0 - pad }, { x: x1 + pad, z: z0 - pad },
    { x: x1 + pad, z: z1 + pad }, { x: x0 - pad, z: z1 + pad },
  ];
};

// segment intersection: parameters along ab (t) and cd (u), or null
function segHit(a, b, c, d) {
  const rx = b.x - a.x, rz = b.z - a.z, sx = d.x - c.x, sz = d.z - c.z;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const qx = c.x - a.x, qz = c.z - a.z;
  const t = (qx * sz - qz * sx) / den, u = (qx * rz - qz * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u } : null;
}

// convex hull (monotone chain), counter-clockwise
function hull(points) {
  const p = points.map((q) => ({ x: q.x, z: q.z })).sort((a, b) => a.x - b.x || a.z - b.z);
  const cross = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

// push a convex counter-clockwise polygon outwards by d (mitred corners)
function offsetPolygon(poly, d) {
  const n = poly.length, normals = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const ex = b.x - a.x, ez = b.z - a.z, L = Math.hypot(ex, ez);
    normals.push({ x: ez / L, z: -ex / L });   // outward for counter-clockwise order
  }
  return poly.map((p, i) => {
    const n0 = normals[(i - 1 + n) % n], n1 = normals[i];
    const k = d / (1 + n0.x * n1.x + n0.z * n1.z);
    return { x: p.x + (n0.x + n1.x) * k, z: p.z + (n0.z + n1.z) * k };
  });
}

// the edge of a closed polygon nearest to a point, and the position along it
function snapToPolygon(poly, P) {
  let best = null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz;
    const t = Math.max(0, Math.min(1, ((P.x - a.x) * dx + (P.z - a.z) * dz) / L2));
    const d = Math.hypot(a.x + dx * t - P.x, a.z + dz * t - P.z);
    if (!best || d < best.d) best = { edge: i, t, d };
  }
  return best;
}


// point inside a convex counter-clockwise polygon
function insideConvex(poly, q) {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if ((b.x - a.x) * (q.z - a.z) - (b.z - a.z) * (q.x - a.x) < 0) return false;
  }
  return true;
}
function distToSeg(x, z, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2));
  return Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
}

export function buildBoundaryWalls({ BUILDINGS, ROADS, scene, solids, materials = [] }) {
  const girls = BUILDINGS.filter((b) => b.name && b.name.startsWith('Girls Hostel'));
  const faith = BUILDINGS.filter((b) => b.name === 'Faith Centre');
  const gate = BUILDINGS.find((b) => b.kind === 'gate');
  const girlsSenior = girls.find((b) => b.name === 'Girls Hostel 3');

  // the three enclosures, each a closed polygon, with the openings they need
  const girlsPoly = bbox(girls, 12);
  const faithPoly = bbox(faith, 20);
  const corners = [];
  for (const b of BUILDINGS) {
    corners.push({ x: b.cx - b.w / 2, z: b.cz - b.d / 2 }, { x: b.cx + b.w / 2, z: b.cz - b.d / 2 },
      { x: b.cx + b.w / 2, z: b.cz + b.d / 2 }, { x: b.cx - b.w / 2, z: b.cz + b.d / 2 });
  }
  const campusPoly = offsetPolygon(hull(corners), OUTER_OFFSET);
  // the north-west wall runs straight through the Main Gate: skip the corner that bulges past it
  const bulge = campusPoly.findIndex((p) => Math.hypot(p.x + 214, p.z + 244) < 25);
  if (bulge >= 0) campusPoly.splice(bulge, 1);

  const enclosures = [
    { poly: girlsPoly, explicit: girlsSenior ? [{ x: girlsSenior.cx, z: girlsPoly[2].z, w: DOOR_W }] : [] },
    { poly: faithPoly, explicit: [] },
    { poly: campusPoly, explicit: gate && !insideConvex(campusPoly, { x: gate.cx, z: gate.cz }) ? [{ x: gate.cx, z: gate.cz, w: GATE_W }] : [] },
  ];

  const partsByEnc = enclosures.map(() => []);
  let roadOpenings = 0;
  for (const [ei, { poly, explicit }] of enclosures.entries()) {
  const wallParts = partsByEnc[ei];
    // openings on each edge, as intervals along the edge (metres)
    const openings = poly.map(() => []);
    for (const o of explicit) {
      const s = snapToPolygon(poly, o);
      const a = poly[s.edge], b = poly[(s.edge + 1) % poly.length];
      const L = Math.hypot(b.x - a.x, b.z - a.z);
      openings[s.edge].push([s.t * L - o.w / 2, s.t * L + o.w / 2]);
    }
    // any road or path that crosses this wall gets an opening, so it stays usable
    for (const r of ROADS) {
      const hw = r.width / 2 + 2;
      for (let i = 0; i + 1 < r.pts.length; i++) {
        for (let e = 0; e < poly.length; e++) {
          const a = poly[e], b = poly[(e + 1) % poly.length];
          const hit = segHit(a, b, r.pts[i], r.pts[i + 1]);
          if (!hit) continue;
          const L = Math.hypot(b.x - a.x, b.z - a.z);
          openings[e].push([hit.t * L - hw, hit.t * L + hw]);
          roadOpenings++;
        }
      }
    }
    // stop the campus wall where it would run alongside a road outside the college (that road is not college land)
    if (explicit.length === 1 && poly === campusPoly) {
      const outside = ROADS.filter((r) => r.pts.length >= 2 && r.pts.some((q) => !insideConvex(poly, q)));
      for (let e = 0; e < poly.length; e++) {
        const a = poly[e], b = poly[(e + 1) % poly.length];
        const L = Math.hypot(b.x - a.x, b.z - a.z);
        for (let k = 0; k <= 40; k++) {
          const t = k / 40, x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
          let near = false;
          for (const r of outside) {
            for (let i = 0; i + 1 < r.pts.length && !near; i++) {
              if (distToSeg(x, z, r.pts[i], r.pts[i + 1]) < r.width / 2 + 7) near = true;
            }
          }
          if (near) openings[e].push([t * L - 4, t * L + 4]);
        }
      }
    }
    // build the wall pieces on each edge, leaving the openings out
    for (let e = 0; e < poly.length; e++) {
      const a = poly[e], b = poly[(e + 1) % poly.length];
      const L = Math.hypot(b.x - a.x, b.z - a.z);
      const ux = (b.x - a.x) / L, uz = (b.z - a.z) / L;
      const at = (s) => ({ x: a.x + ux * s, z: a.z + uz * s });
      const gaps = openings[e].map(([u0, u1]) => [Math.max(0, u0), Math.min(L, u1)]).filter(([u0, u1]) => u1 > u0).sort((p, q) => p[0] - q[0]);
      // merge overlapping openings
      const merged = [];
      for (const g of gaps) {
        if (merged.length && g[0] <= merged[merged.length - 1][1]) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], g[1]);
        else merged.push(g.slice());
      }
      // solid pieces between openings
      let s0 = 0;
      const pieces = [];
      for (const [g0, g1] of merged) { if (g0 > s0) pieces.push([s0, g0]); s0 = g1; }
      if (s0 < L) pieces.push([s0, L]);
      for (const [p0, p1] of pieces) {
        const len = p1 - p0;
        if (len < 0.1) continue;
        const pa = at(p0), pb = at(p1);
        const seg = new THREE.BoxGeometry(len, WALL_H, WALL_T);
        seg.rotateY(-Math.atan2(pb.z - pa.z, pb.x - pa.x));
        seg.translate((pa.x + pb.x) / 2, WALL_H / 2, (pa.z + pb.z) / 2);
        wallParts.push(seg);
        // collision: chop into short pieces with axis-aligned boxes
        const steps = Math.max(1, Math.ceil(len / 3));
        for (let k = 0; k < steps; k++) {
          const q0 = at(p0 + (len * k) / steps), q1 = at(p0 + (len * (k + 1)) / steps);
          solids.push({
            minX: Math.min(q0.x, q1.x) - WALL_T / 2, maxX: Math.max(q0.x, q1.x) + WALL_T / 2,
            minZ: Math.min(q0.z, q1.z) - WALL_T / 2, maxZ: Math.max(q0.z, q1.z) + WALL_T / 2,
          });
        }
      }
      // piers at the ends of each opening
      for (const [g0, g1] of merged) {
        for (const s of [g0, g1]) {
          if (s <= 0 || s >= L) continue;
          const p = at(s);
          const pier = new THREE.BoxGeometry(PIER_W, PIER_H, PIER_W);
          pier.translate(p.x, PIER_H / 2, p.z);
          wallParts.push(pier);
          solids.push({ minX: p.x - PIER_W / 2, maxX: p.x + PIER_W / 2, minZ: p.z - PIER_W / 2, maxZ: p.z + PIER_W / 2 });
        }
      }
    }
  }

  partsByEnc.forEach((parts, i) => {
    if (!parts.length) return;
    const mat = materials[i] ?? new THREE.MeshStandardMaterial({ color: '#cfc5b2', roughness: 0.9 });
    const wallMesh = new THREE.Mesh(mergeGeometries(parts), mat);
    wallMesh.castShadow = wallMesh.receiveShadow = true;
    scene.add(wallMesh);
  });
  return { polygons: enclosures.map((e) => e.poly), roadOpenings };
}
