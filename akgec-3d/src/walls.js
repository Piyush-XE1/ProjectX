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
const DOOR_W = 10;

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

// Boundary walls styled from the campus photos: a low brick base wall with a stone coping,
// black iron grille fence panels on top, and brick piers with stone caps at regular bays.
// The Faith Centre enclosure also gets its photographed entrance: stone piers, iron gate,
// sign board and the brick cabin with three arched hoods.
function makeFaithGate(scene, x, z, ux, uz) {
  const G = new THREE.Group();
  const stone = new THREE.MeshStandardMaterial({ color: '#8b8478', roughness: 0.95 });
  const stoneDk = new THREE.MeshStandardMaterial({ color: '#7c756a', roughness: 0.96 });
  const brick = new THREE.MeshStandardMaterial({ color: '#96432f', roughness: 0.92 });
  const brickDk = new THREE.MeshStandardMaterial({ color: '#7c3928', roughness: 0.94 });
  const white = new THREE.MeshStandardMaterial({ color: '#e9e4d6', roughness: 0.75 });
  const iron = new THREE.MeshStandardMaterial({ color: '#1e2125', roughness: 0.5, metalness: 0.4 });
  const hood = new THREE.MeshStandardMaterial({ color: '#5a3524', roughness: 0.85 });
  const dark = new THREE.MeshStandardMaterial({ color: '#1f2226', roughness: 0.7 });
  const hedge = new THREE.MeshStandardMaterial({ color: '#3f7a35', roughness: 0.95 });
  const add = (m) => { m.castShadow = m.receiveShadow = true; G.add(m); return m; };
  const bx = (w, h, d, mat, px, py, pz) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(px, py, pz); return add(m); };

  // two rubble stone piers carrying the gate
  for (const s of [-1, 1]) {
    bx(1.0, 3.0, 1.0, stone, s * 3.1, 1.5, 0);
    bx(1.16, 0.16, 1.16, white, s * 3.1, 3.08, 0);
    bx(0.5, 0.4, 0.5, brick, s * 3.1, 3.36, 0);
  }
  // black iron gate leaves between the piers
  {
    const parts = [];
    for (let i = -9; i <= 9; i++) {
      const g = new THREE.BoxGeometry(0.05, 2.3, 0.05); g.translate(i * 0.25, 1.25, 0); parts.push(g.toNonIndexed());
    }
    for (const y of [0.3, 1.35, 2.36]) { const g = new THREE.BoxGeometry(4.7, 0.07, 0.07); g.translate(0, y, 0); parts.push(g.toNonIndexed()); }
    add(new THREE.Mesh(mergeGeometries(parts), iron));
  }
  // sign board on the left pier (both faces)
  {
    const c = document.createElement('canvas'); c.width = 512; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#d9c9a2'; g.fillRect(0, 0, 512, 256);
    g.strokeStyle = '#5b2d1e'; g.lineWidth = 10; g.strokeRect(10, 10, 492, 236);
    g.fillStyle = '#5b2d1e'; g.textAlign = 'center';
    g.font = '700 66px Georgia, serif'; g.fillText('FAITH CENTRE', 256, 112);
    g.font = '600 44px Georgia, serif'; g.fillText('AKGEC CAMPUS', 256, 186);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.75 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.95), mat);
    sign.position.set(-3.1, 2.1, 0.52); G.add(sign);
    const back = sign.clone(); back.rotation.y = Math.PI; back.position.z = -0.52; G.add(back);
  }
  // brick guard cabin with three arched bays and dark curved hoods, white band and flat canopy
  {
    const cx = -8.2, cz = 1.6;
    bx(4.6, 2.7, 3.0, brick, cx, 1.35, cz);
    for (const dx of [-1.45, 0, 1.45]) {
      bx(1.05, 1.9, 0.1, dark, cx + dx, 1.15, cz + 1.53);
      const h = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 1.3, 14, 1, false, 0, Math.PI), hood);
      h.rotation.z = Math.PI / 2; h.rotation.y = Math.PI / 2;
      h.position.set(cx + dx, 2.08, cz + 1.45); add(h);
    }
    bx(4.8, 0.3, 3.2, white, cx, 2.86, cz);
    bx(5.4, 0.14, 4.0, white, cx, 3.06, cz + 0.2);
  }
  // rubble plinth wall with a hedge planter on the right of the gate
  bx(7.0, 0.8, 0.55, stoneDk, 7.3, 0.4, 0.1);
  bx(7.0, 0.14, 0.7, stone, 7.3, 0.86, 0.1);
  bx(6.4, 0.55, 0.8, hedge, 7.3, 1.2, 0.1);
  // brick paving under the entrance
  const pave = new THREE.Mesh(new THREE.PlaneGeometry(22, 6).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#a8604a', roughness: 0.95 }));
  pave.position.y = 0.03; pave.receiveShadow = true; G.add(pave);

  G.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  G.position.set(x, 0, z);
  G.rotation.y = Math.atan2(-uz, ux);      // local +x runs along the wall
  scene.add(G);
}

export function buildBoundaryWalls({ BUILDINGS, ROADS, scene, solids, materials = [] }) {
  const girls = BUILDINGS.filter((b) => b.name && b.name.startsWith('Girls Hostel'));
  const faith = BUILDINGS.filter((b) => b.name === 'Faith Centre');
  const gate = BUILDINGS.find((b) => b.kind === 'gate');
  const girlsSenior = girls.find((b) => b.name === 'Girls Hostel 3');

  // the three enclosures, each a closed polygon, with the openings they need
  const girlsPoly = bbox(girls, 12);
  const faithPoly = bbox(faith, 20);
  // Campus boundary, measured from the satellite view 063530 (100 m scale bar = 210 px) and the OSM building
  // limits. It runs 8 m outside the outer buildings and cuts back at the north-west corner to the main gate:
  // the edge between the first two points is the gate frontage (44 m across the entrance road), so the wall
  // meets the gate columns instead of passing 50 m away from them.
  const campusPoly = [];
  if (gate) {
    const hx = gate.ax ?? 1, hz = gate.az ?? 0, half = (gate.w ?? 44) / 2;
    campusPoly.push({ x: gate.cx + hx * half, z: gate.cz + hz * half }, { x: gate.cx - hx * half, z: gate.cz - hz * half });
  }
  campusPoly.push({ x: -168.4, z: -242.9 }, { x: -122.6, z: -274.5 }, { x: -98.1, z: -274.5 }, { x: -13.7, z: -244.2 },
    { x: 183.8, z: -161.4 }, { x: 268.4, z: -103.7 }, { x: 268.4, z: -21.7 }, { x: 252.2, z: 155.1 },
    { x: 201.5, z: 266.2 }, { x: 88.9, z: 266.2 }, { x: -109.2, z: 119.0 }, { x: -242.5, z: -93.3 }, { x: -236.0, z: -148.0 });

  const enclosures = [
    { poly: girlsPoly, explicit: girlsSenior ? [{ x: girlsSenior.cx, z: girlsPoly[2].z, w: DOOR_W }] : [] },
    { poly: faithPoly, explicit: [] },
    { poly: campusPoly, explicit: gate && snapToPolygon(campusPoly, { x: gate.cx, z: gate.cz }).d < 2 ? [{ x: gate.cx, z: gate.cz, w: gate.w ?? 44 }] : [] },
  ];

  const BASE_H = 1.45, FENCE_H = 0.95, BASE_T = 0.42;
  const pierMats = [
    new THREE.MeshStandardMaterial({ color: '#8f4530', roughness: 0.92 }),
    new THREE.MeshStandardMaterial({ color: '#8b8478', roughness: 0.95 }),
    new THREE.MeshStandardMaterial({ color: '#8f4530', roughness: 0.92 }),
  ];
  const stoneMat = new THREE.MeshStandardMaterial({ color: '#b1aa9c', roughness: 0.9 });
  // alpha-cut iron grille panel for the fence on top of the wall
  const fenceMat = (() => {
    const c = document.createElement('canvas'); c.width = 128; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#1f2226';
    g.fillRect(0, 0, 128, 9); g.fillRect(0, 60, 128, 5); g.fillRect(0, 119, 128, 9);
    for (let x = 2; x < 128; x += 16) g.fillRect(x, 0, 4, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.55, metalness: 0.35 });
  })();

  const partsByEnc = enclosures.map(() => []);
  const piersByEnc = enclosures.map(() => []);
  const stoneParts = [];
  const fenceParts = [];
  const faithCrossings = [];
  let roadOpenings = 0;

  for (const [ei, { poly, explicit }] of enclosures.entries()) {
    const wallParts = partsByEnc[ei];
    const pierParts = piersByEnc[ei];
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
          if (ei === 1) {
            faithCrossings.push({ x: a.x + (b.x - a.x) * hit.t, z: a.z + (b.z - a.z) * hit.t, ux: (b.x - a.x) / L, uz: (b.z - a.z) / L });
          }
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
      const ang = -Math.atan2(uz, ux);
      const gaps = openings[e].map(([u0, u1]) => [Math.max(0, u0), Math.min(L, u1)]).filter(([u0, u1]) => u1 > u0).sort((p, q) => p[0] - q[0]);
      const merged = [];
      for (const g of gaps) {
        if (merged.length && g[0] <= merged[merged.length - 1][1]) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], g[1]);
        else merged.push(g.slice());
      }
      let s0 = 0;
      const pieces = [];
      for (const [g0, g1] of merged) { if (g0 > s0) pieces.push([s0, g0]); s0 = g1; }
      if (s0 < L) pieces.push([s0, L]);
      for (const [p0, p1] of pieces) {
        const len = p1 - p0;
        if (len < 0.1) continue;
        const pa = at(p0), pb = at(p1);
        const mx = (pa.x + pb.x) / 2, mz = (pa.z + pb.z) / 2;
        // low brick base wall
        const seg = new THREE.BoxGeometry(len, BASE_H, BASE_T);
        seg.rotateY(ang);
        seg.translate(mx, BASE_H / 2, mz);
        wallParts.push(seg);
        // stone coping
        const cop = new THREE.BoxGeometry(len + 0.05, 0.12, BASE_T + 0.16);
        cop.rotateY(ang); cop.translate(mx, BASE_H + 0.06, mz);
        stoneParts.push(cop);
        // iron grille fence panel on top
        const fence = new THREE.PlaneGeometry(len, FENCE_H);
        const uv = fence.attributes.uv;
        for (let k = 0; k < uv.count; k++) uv.setX(k, uv.getX(k) * (len / 1.6));
        fence.rotateY(ang);
        fence.translate(mx, BASE_H + 0.12 + FENCE_H / 2, mz);
        fenceParts.push(fence);
        // brick piers with stone caps at regular bays
        const bays = Math.max(1, Math.round(len / 5.5));
        for (let k = 0; k <= bays; k++) {
          const sPos = k === 0 ? 0.4 : k === bays ? len - 0.4 : (len * k) / bays;
          const pp = at(p0 + sPos);
          const pier = new THREE.BoxGeometry(0.7, PIER_H + 0.2, 0.7);
          pier.rotateY(ang); pier.translate(pp.x, (PIER_H + 0.2) / 2, pp.z);
          pierParts.push(pier);
          const cap = new THREE.BoxGeometry(0.84, 0.14, 0.84);
          cap.rotateY(ang); cap.translate(pp.x, PIER_H + 0.28, pp.z);
          stoneParts.push(cap);
        }
        // collision: chop into short pieces with axis-aligned boxes
        const steps = Math.max(1, Math.ceil(len / 3));
        for (let k = 0; k < steps; k++) {
          const q0 = at(p0 + (len * k) / steps), q1 = at(p0 + (len * (k + 1)) / steps);
          solids.push({
            minX: Math.min(q0.x, q1.x) - BASE_T / 2, maxX: Math.max(q0.x, q1.x) + BASE_T / 2,
            minZ: Math.min(q0.z, q1.z) - BASE_T / 2, maxZ: Math.max(q0.z, q1.z) + BASE_T / 2,
          });
        }
      }
      // piers at the ends of each opening
      for (const [g0, g1] of merged) {
        for (const s of [g0, g1]) {
          if (s <= 0 || s >= L) continue;
          const p = at(s);
          const pier = new THREE.BoxGeometry(0.8, PIER_H + 0.35, 0.8);
          pier.translate(p.x, (PIER_H + 0.35) / 2, p.z);
          pierParts.push(pier);
          const cap = new THREE.BoxGeometry(0.94, 0.14, 0.94);
          cap.translate(p.x, PIER_H + 0.42, p.z);
          stoneParts.push(cap);
          solids.push({ minX: p.x - 0.4, maxX: p.x + 0.4, minZ: p.z - 0.4, maxZ: p.z + 0.4 });
        }
      }
    }
  }

  partsByEnc.forEach((parts, i) => {
    if (!parts.length) return;
    const mat = materials[i] ?? new THREE.MeshStandardMaterial({ color: '#cfc5b2', roughness: 0.9 });
    // world-space UVs: the brick or stone tile is 2.4 m wide and 1 m high on every wall, whatever its length
    const wallGeo = mergeGeometries(parts);
    const WU = wallGeo.attributes.uv, WP = wallGeo.attributes.position;
    for (let k = 0; k < WU.count; k++) WU.setXY(k, (WP.getX(k) + WP.getZ(k)) / 2.4, WP.getY(k) / 1.0);
    WU.needsUpdate = true;
    const wallMesh = new THREE.Mesh(wallGeo, mat);
    wallMesh.castShadow = wallMesh.receiveShadow = true;
    scene.add(wallMesh);
    const pm = new THREE.Mesh(mergeGeometries(piersByEnc[i]), pierMats[i]);
    pm.castShadow = pm.receiveShadow = true;
    scene.add(pm);
  });
  if (stoneParts.length) {
    const sm = new THREE.Mesh(mergeGeometries(stoneParts.map((g) => g.toNonIndexed())), stoneMat);
    sm.castShadow = sm.receiveShadow = true;
    scene.add(sm);
  }
  if (fenceParts.length) {
    const fm = new THREE.Mesh(mergeGeometries(fenceParts.map((g) => g.toNonIndexed())), fenceMat);
    fm.castShadow = true;
    scene.add(fm);
  }
  // the photographed Faith Centre entrance, placed on the wall where the path to it crosses
  if (faithCrossings.length) {
    const c = faithCrossings.sort((p, q) => Math.hypot(p.x - faith[0].cx, p.z - faith[0].cz) - Math.hypot(q.x - faith[0].cx, q.z - faith[0].cz))[0];
    makeFaithGate(scene, c.x, c.z, c.ux, c.uz);
  }
  return { polygons: enclosures.map((e) => e.poly), roadOpenings };
}
