// AKGEC campus layout for the 3D simulation.
// Positions come from OpenStreetMap (see campus-data.js, ODbL). Shapes are the OSM
// bounding boxes, so buildings are rectangles. Names follow the Google Maps labels
// where OSM has none. Units are metres. x = east, z = south (north is -z).
import { REF, ROADS as RAW_ROADS, BLOCKS, POINTS, GATE_LATLON } from './campus-data.js';
import { OSM_OUTLINES, OSM_ROOF_COLOURS, OSM_ROOF_SHAPES } from './osm-outlines.js';

const K_LAT = 111000;                                   // metres per degree of latitude
const K_LON = 111320 * Math.cos((REF.lat * Math.PI) / 180); // metres per degree of longitude
export const toX = (lon) => (lon - REF.lon) * K_LON;
export const toZ = (lat) => -(lat - REF.lat) * K_LAT;

// Floors used when OSM has no building:levels tag (storey height 3.3 m, see FLOOR_H in main.js).
const DEFAULT_FLOORS = { Academic: 3, Hostel: 5, Staff: 3, Food: 1, Facility: 2 };

// Vehicle roads and walkways in world coordinates.
export const ROADS = RAW_ROADS.map((r) => ({
  id: r.id,
  name: r.name ?? '',
  cls: r.cls,
  width: r.cls === 'road' ? 6 : 2.6,
  pts: r.pts.map(([lat, lon]) => ({ x: toX(lon), z: toZ(lat) })),
}));

const rectOf = ([minLat, minLon, maxLat, maxLon]) => {
  const x0 = toX(minLon), x1 = toX(maxLon), z0 = toZ(maxLat), z1 = toZ(minLat);
  return { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, w: Math.max(6, Math.abs(x1 - x0)), d: Math.max(6, Math.abs(z1 - z0)) };
};

// The gate sits across the road at the Main Block / TIFAC / MCA junction (start of gate road A): 'across' runs
// perpendicular to the road at the gate. The path's last point is the gate end.
const gatePts = RAW_ROADS.find((r) => r.id === 900000001).pts.map(([la, lo]) => ({ x: toX(lo), z: toZ(la) })).reverse();
const gateEndPt = gatePts[gatePts.length - 1], gateNearPt = gatePts[gatePts.length - 2];
const gateLen = Math.hypot(gateNearPt.x - gateEndPt.x, gateNearPt.z - gateEndPt.z);
const GATE_AX = -(gateNearPt.z - gateEndPt.z) / gateLen;
const GATE_AZ = (gateNearPt.x - gateEndPt.x) / gateLen;

// Kinds: building | arc (curved lecture theatre) | amphi | field | lawn | court | gate
export const BUILDINGS = [
  ...BLOCKS.map((blk) => {
    const kind = blk.kind ?? 'building';
    // real OSM outline where we have one; otherwise the bounding-box rectangle
    const ring = OSM_OUTLINES[blk.id];
    let r, poly;
    if (ring) {
      poly = ring.map(([lat, lon]) => [toX(lon), toZ(lat)]);
      const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
      r = { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, w: Math.max(6, x1 - x0), d: Math.max(6, z1 - z0) };
    } else {
      r = rectOf(blk.b);
    }
    return {
      id: blk.id,
      name: blk.name,
      kind,
      type: blk.type ?? (kind === 'building' ? 'Academic' : 'Green space'),
      photo: blk.photo,
      ...r,
      ...(poly ? { poly } : {}),
      ...(OSM_ROOF_COLOURS[blk.id] ? { roofColor: OSM_ROOF_COLOURS[blk.id] } : {}),
      ...(OSM_ROOF_SHAPES[blk.id] ? { roofShape: OSM_ROOF_SHAPES[blk.id] } : {}),
      ...(blk.h ? { h: blk.h } : {}),   // explicit height when it is not a whole number of storeys
      floors: blk.levels ?? DEFAULT_FLOORS[blk.type] ?? 3,
    };
  }),
  ...POINTS.map((p) => ({
    id: p.id, name: p.name, kind: p.kind, type: 'Event',
    cx: toX(p.lon), cz: toZ(p.lat), w: 42, d: 42,          // bowl 41 m across, from the satellite screenshots
  })),
  // main gate at the start of the road past the Library, TIFAC and the Main Block
  {
    id: 'gate', name: 'Main Gate', kind: 'gate', type: 'Entrance',
    cx: toX(GATE_LATLON[1]), cz: toZ(GATE_LATLON[0]), w: 44, d: 26, h: 12, ax: GATE_AX, az: GATE_AZ,
  },
];

// Player spawn: the first clear point along the road from the gate (at least 12 m
// in), facing the gate. Starts at the gate end and walks along the road.
const solidAt = (x, z, pad) => BUILDINGS.some((b) =>
  (b.kind === 'building' || b.kind === 'arc') &&
  Math.abs(x - b.cx) < b.w / 2 + pad && Math.abs(z - b.cz) < b.d / 2 + pad);
const fromGate = RAW_ROADS.find((r) => r.id === 900000001).pts.map(([la, lo]) => ({ x: toX(lo), z: toZ(la) }));
function alongRoad(pts, dist) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (dist <= len) return { x: a.x + ((b.x - a.x) * dist) / len, z: a.z + ((b.z - a.z) * dist) / len };
    dist -= len;
  }
  return null;
}
let spawnAt = null;
for (let dist = 12; dist < 120 && !spawnAt; dist += 1) {
  const p = alongRoad(fromGate, dist);
  if (!p) break;
  if (!solidAt(p.x, p.z, 2)) spawnAt = p;
}
const gateXZ = fromGate[0];
const gd = Math.hypot(gateXZ.x - spawnAt.x, gateXZ.z - spawnAt.z);
export const SPAWN = {
  x: spawnAt.x,
  z: spawnAt.z,
  toGate: { x: (gateXZ.x - spawnAt.x) / gd, z: (gateXZ.z - spawnAt.z) / gd },
};
