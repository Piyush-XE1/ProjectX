// GTA-style minimap: a rounded square in the corner showing a top-down,
// satellite-style view of the campus. The base map is painted once from the
// campus layout; each frame it is rotated/centred on the view and overlaid with
// labels, traffic and the player marker.

import { footprintPolygon } from './footprint.js';

const ORIGIN = 500;          // base map covers world [-500, 500] on both axes
const EXTENT = 1000;
const BASE_PX = 2000;
const K = BASE_PX / EXTENT;  // base-map pixels per metre
const CSS_SIZE = 173;        // minimap size on screen (CSS px)

const GRASS = ['#4f7a38', '#6b9a4c', '#7fae5e', '#557f3c', '#8a7a4e', '#5a8741'];
const ROOF = '#a9583f';
const ROOF_EDGE = '#6e3a2a';
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function drawBase(g, { BUILDINGS, ROADS, trees }) {
  const M = (x, z) => [(x + ORIGIN) * K, (z + ORIGIN) * K];
  // filled rectangle in world metres (centre + size)
  const R = (cx, cz, w, d, color) => {
    const [u, v] = M(cx - w / 2, cz - d / 2);
    g.fillStyle = color;
    g.fillRect(u, v, w * K, d * K);
  };
  const disc = (cx, cz, r, color) => {
    const [u, v] = M(cx, cz);
    g.beginPath(); g.arc(u, v, r * K, 0, Math.PI * 2);
    g.fillStyle = color; g.fill();
  };

  // ground with dry and grassy patches
  g.fillStyle = '#5d8a42';
  g.fillRect(0, 0, BASE_PX, BASE_PX);
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = pick(GRASS);
    g.fillRect(rnd(0, BASE_PX), rnd(0, BASE_PX), rnd(2, 6), rnd(2, 6));
  }

  // roads and footpaths follow the OSM polylines (footpaths first, asphalt on top)
  const stroke = (pts, widthM, color) => {
    g.beginPath();
    pts.forEach((p, i) => { const [u, v] = M(p.x, p.z); i ? g.lineTo(u, v) : g.moveTo(u, v); });
    g.lineWidth = widthM * K;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = color;
    g.stroke();
  };
  for (const r of ROADS) if (r.cls === 'path') stroke(r.pts, 2.6, '#b9b4a6');
  for (const r of ROADS) if (r.cls === 'road') stroke(r.pts, 6, '#3f4349');

  // filled polygon in world metres (used for U and L footprints)
  const polyFill = (pts, color, dx = 0, dz = 0) => {
    g.beginPath();
    pts.forEach(([x, z], i) => {
      const [u, v] = M(x + dx, z + dz);
      i ? g.lineTo(u, v) : g.moveTo(u, v);
    });
    g.closePath();
    g.fillStyle = color;
    g.fill();
  };

  // zones first (lawns, parking, fields, courts, plaza, amphitheatre)
  for (const b of BUILDINGS) {
    const { cx, cz, w, d, kind } = b;
    if (kind === 'lawn') {
      R(cx, cz, w, d, '#7aae55');
      for (let i = 0; i < 260; i++) {
        const [u, v] = M(cx + rnd(-w / 2, w / 2), cz + rnd(-d / 2, d / 2));
        g.fillStyle = pick(['rgba(60,110,45,0.5)', 'rgba(170,210,120,0.5)']);
        g.fillRect(u, v, 2, 2);
      }
    } else if (kind === 'parking') {
      R(cx, cz, w, d, '#575b61');
      for (let x = cx - w / 2; x <= cx + w / 2; x += 3.6) R(x, cz, 0.25, d * 0.8, '#e6e6e6');
      for (const dz of [-10, 0, 10]) for (let x = cx - w / 2 + 4; x <= cx + w / 2 - 4; x += 3.6) {
        if (Math.random() < 0.7) R(x, cz + dz, 4.2, 1.9, pick(['#c62828', '#1e4e8c', '#eeeeee', '#2b2b2b', '#f9a825', '#8e8e93']));
      }
    } else if (kind === 'field') {
      for (let i = 0; i < 10; i++) R(cx - w / 2 + (i + 0.5) * (w / 10), cz, w / 10, d, i % 2 ? '#6aa853' : '#5f9e4a');
      R(cx, cz - d / 2 + 0.4, w * 0.9, 0.5, '#ffffff');
      R(cx, cz + d / 2 - 0.4, w * 0.9, 0.5, '#ffffff');
      R(cx - w * 0.45, cz, 0.5, d * 0.9, '#ffffff');
      R(cx + w * 0.45, cz, 0.5, d * 0.9, '#ffffff');
      R(cx, cz, 0.5, d * 0.9, '#ffffff');
      const [u, v] = M(cx, cz);
      g.beginPath(); g.arc(u, v, Math.min(w, d) * 0.12 * K, 0, Math.PI * 2);
      g.strokeStyle = '#ffffff'; g.lineWidth = 0.5 * K; g.stroke();
    } else if (kind === 'court') {
      R(cx, cz, w, d, '#b8733f');
      R(cx, cz - d / 2 + 0.4, w * 0.92, 0.4, '#ffffff');
      R(cx, cz + d / 2 - 0.4, w * 0.92, 0.4, '#ffffff');
      R(cx, cz, 0.4, d * 0.9, '#ffffff');
    } else if (kind === 'plaza') {
      disc(cx, cz, 20, '#d6cdb9');
      disc(cx, cz, 6.5, '#4d9cc7');
      disc(cx, cz, 4.5, '#7cc3e6');
    } else if (kind === 'amphi') {
      for (let i = 4; i >= 0; i--) disc(cx, cz, 5 + i * 2.6 + 2.6, i % 2 ? '#b5a58c' : '#9b8b74');
      disc(cx, cz, 5, '#7d6f5c');
    } else if (kind === 'gate') {
      R(cx - 13, cz, 2.2, 2.2, '#d8c7a6');
      R(cx + 13, cz, 2.2, 2.2, '#d8c7a6');
      R(cx, cz, 30, 1.4, '#8a5a2b');
    }
  }

  // building shadows (sun from the south-east), then roofs
  for (const b of BUILDINGS) {
    if (b.kind !== 'building' && b.kind !== 'arc') continue;
    const poly = footprintPolygon(b);
    if (poly) polyFill(poly, 'rgba(0,0,0,0.35)', -3, -3);   // sun from the south-east
    else R(b.cx - 3, b.cz - 3, b.w, b.d, 'rgba(0,0,0,0.35)');
  }
  for (const b of BUILDINGS) {
    const { cx, cz, w, d } = b;
    if (b.kind === 'building') {
      const roof = b.color ?? ROOF;
      const poly = footprintPolygon(b);
      if (poly) {
        polyFill(poly, roof);
      } else {
        R(cx, cz, w, d, roof);
        const [u, v] = M(cx - w / 2, cz - d / 2);
        g.strokeStyle = ROOF_EDGE; g.lineWidth = 0.8 * K;
        g.strokeRect(u, v, w * K, d * K);
        for (let i = 0; i < 6; i++) R(cx + rnd(-w / 2 + 3, w / 2 - 3), cz + rnd(-d / 2 + 3, d / 2 - 3), 1.8, 1.8, '#8c8c8c');
      }
    } else if (b.kind === 'arc') {
      // semicircular lecture block, open towards the north (see addArc)
      const Ro = Math.min(w, d) / 2 - 1, Ri = Ro - 4, n = 48;
      g.beginPath();
      for (let i = 0; i <= n; i++) {
        const a = (Math.PI * i) / n;
        const [u, v] = M(cx - Ro * Math.cos(a), cz - Ro * Math.sin(a));
        i ? g.lineTo(u, v) : g.moveTo(u, v);
      }
      for (let i = n; i >= 0; i--) {
        const a = (Math.PI * i) / n;
        const [u, v] = M(cx - Ri * Math.cos(a), cz - Ri * Math.sin(a));
        g.lineTo(u, v);
      }
      g.closePath();
      g.fillStyle = ROOF; g.fill();
    }
  }

  // trees: shadow, canopy, light highlight
  for (const t of trees) {
    const [su, sv] = M(t.x - 1.4, t.z - 1.4);
    g.beginPath(); g.arc(su, sv, 3.4 * K, 0, Math.PI * 2); g.fillStyle = 'rgba(0,0,0,0.3)'; g.fill();
    disc(t.x, t.z, 3.2, pick(['#3d7335', '#4a8a3d', '#2f6230']));
    disc(t.x - 0.9, t.z - 0.9, 1.4, '#6aa35a');
  }
}

export function createMinimap(canvas, data) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const S = Math.round(CSS_SIZE * dpr);
  canvas.width = S; canvas.height = S;
  canvas.style.width = `${CSS_SIZE}px`; canvas.style.height = `${CSS_SIZE}px`;
  const U = S / CSS_SIZE;   // device px per CSS px

  const base = document.createElement('canvas');
  base.width = base.height = BASE_PX;
  drawBase(base.getContext('2d'), data);
  const labels = data.BUILDINGS.map((b) => ({ cx: b.cx, cz: b.cz, text: b.name.split(' (')[0] }));

  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  return function draw(v) {
    // v: { mode: 'walk'|'orbit', px, pz, yaw, radius, cars, dir? }
    const sc = S / (2 * v.radius);                    // device px per metre
    const yaw = v.mode === 'walk' ? v.yaw : 0;        // walking: map turns with you
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const px = v.px, pz = v.pz;
    // world -> minimap pixels (forward of the player points up)
    const T = (wx, wz) => [
      S / 2 + sc * ((wx - px) * cs - (wz - pz) * sn),
      S / 2 + sc * ((wx - px) * sn + (wz - pz) * cs),
    ];

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(0, 0, S, S, 22 * U);
    ctx.clip();

    ctx.fillStyle = '#4d7a3c';
    ctx.fillRect(0, 0, S, S);
    // base map: world metres -> minimap pixels
    ctx.setTransform(
      (sc * cs) / K, (sc * sn) / K,
      (-sc * sn) / K, (sc * cs) / K,
      S / 2 + sc * ((-ORIGIN - px) * cs - (-ORIGIN - pz) * sn),
      S / 2 + sc * ((-ORIGIN - px) * sn + (-ORIGIN - pz) * cs),
    );
    ctx.drawImage(base, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // traffic
    ctx.fillStyle = '#f5f5f5';
    for (const c of v.cars) {
      const [x, y] = T(c.x, c.z);
      ctx.fillRect(x - 1.6 * U, y - 1.6 * U, 3.2 * U, 3.2 * U);
    }

    // building labels, kept upright
    ctx.font = `700 ${Math.round(9.5 * U)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3 * U;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.fillStyle = '#ffffff';
    for (const l of labels) {
      const [x, y] = T(l.cx, l.cz);
      if (x < 4 * U || x > S - 4 * U || y < 4 * U || y > S - 4 * U) continue;
      ctx.strokeText(l.text, x, y);
      ctx.fillText(l.text, x, y);
    }

    // player marker (walk) or view direction (overview)
    const cx = S / 2, cy = S / 2;
    let angle, mx = cx, my = cy;
    if (v.mode === 'walk') {
      angle = -Math.PI / 2;                           // always pointing up
    } else {
      [mx, my] = T(px, pz);
      // direction the camera looks in, on the map (north-up, so x and z map straight across)
      const dir = v.dir ?? { x: 0, z: 1 };
      angle = Math.atan2(dir.z, dir.x);
    }
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(angle + Math.PI / 2);
    // pulsing ring around the player marker
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.004);
    ctx.beginPath(); ctx.arc(0, 0, (11 + pulse * 4) * U, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(45,156,255,${0.5 - pulse * 0.3})`;
    ctx.lineWidth = 1.5 * U; ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -10 * U); ctx.lineTo(-7 * U, 7 * U); ctx.lineTo(7 * U, 7 * U); ctx.closePath();
    ctx.fillStyle = '#2d9cff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * U;
    ctx.fill(); ctx.stroke();
    ctx.restore();
    if (v.mode !== 'walk') {
      ctx.beginPath(); ctx.arc(mx, my, 3 * U, 0, Math.PI * 2);
      ctx.fillStyle = '#2d9cff'; ctx.fill();
    }

    // north indicator on the rim
    const nx = sn, ny = -cs;                          // screen direction of world north
    ctx.font = `800 ${Math.round(12 * U)}px system-ui, sans-serif`;
    ctx.fillStyle = '#ff6b5b';
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.strokeText('N', cx + nx * (S / 2 - 16 * U), cy + ny * (S / 2 - 16 * U));
    ctx.fillText('N', cx + nx * (S / 2 - 16 * U), cy + ny * (S / 2 - 16 * U));
    ctx.restore();

    // rim
    ctx.beginPath();
    ctx.roundRect(2 * U, 2 * U, S - 4 * U, S - 4 * U, 21 * U);
    ctx.lineWidth = 5 * U;
    ctx.strokeStyle = '#0b1220';
    ctx.stroke();
  };
}
