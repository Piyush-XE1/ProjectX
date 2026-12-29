import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { BUILDINGS, LANES_X, LANES_Z } from './buildings.js';

// ---------------------------------------------------------------- renderer
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const DAY_SKY = new THREE.Color('#bfe3ff');
const NIGHT_SKY = new THREE.Color('#0b1026');
scene.background = DAY_SKY.clone();
scene.fog = new THREE.Fog(DAY_SKY.clone(), 380, 950);

const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.5, 2000);
const HOME_POS = new THREE.Vector3(-230, 170, 250);
const HOME_TARGET = new THREE.Vector3(0, 0, -20);
camera.position.copy(HOME_POS);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(HOME_TARGET);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.49;
controls.minDistance = 15;
controls.maxDistance = 700;
controls.update();

// ---------------------------------------------------------------- lights
const hemi = new THREE.HemisphereLight(0xffffff, 0x445533, 1.1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
sun.position.set(120, 220, 80);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -260, right: 260, top: 260, bottom: -260, near: 10, far: 800 });
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0005;
scene.add(sun);

// ---------------------------------------------------------------- helpers
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const randInt = (n) => Math.floor(Math.random() * n);
const pick = [];                 // meshes that can be clicked
const fountainParts = [];        // fountain jets (animated)
const litMaterials = [];         // emissive materials (windows)
const lampBulbs = [];            // lamp bulbs (glow at night)
const solids = [];               // building footprints {minX,maxX,minZ,maxZ} (player can't enter)
const circles = [];              // round obstacles {x,z,r}: trees, fountain, parked cars

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

const box = (w, h, d, color, opts = {}) => {
  const m = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...opts })
  );
  m.castShadow = true; m.receiveShadow = true;
  return m;
};

// ---------------------------------------------------------------- ground
const groundMat = new THREE.MeshStandardMaterial({ color: '#6c9a4e', roughness: 1 });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(420, 420), groundMat);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// ---------------------------------------------------------------- roads
const roadMat = new THREE.MeshStandardMaterial({ color: '#3b3f45', roughness: 0.95 });
function roadBox(x1, z1, x2, z2, width = 7) {
  const cx = (x1 + x2) / 2, cz = (z1 + z2) / 2;
  const w = Math.abs(x2 - x1) || width;
  const d = Math.abs(z2 - z1) || width;
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.12, d), roadMat);
  m.position.set(cx, 0.06, cz);
  m.receiveShadow = true;
  scene.add(m);
}
const ZMIN = LANES_Z[0], ZMAX = LANES_Z.at(-1), XMIN = LANES_X[0], XMAX = LANES_X.at(-1);
LANES_X.forEach((x) => roadBox(x, ZMIN, x, ZMAX));
LANES_Z.forEach((z) => roadBox(XMIN, z, XMAX, z));
roadBox(-150, ZMIN, -150, -172);          // entrance road to main gate

// lane centre dashes
const dashMat = new THREE.MeshBasicMaterial({ color: '#e8e8e8' });
for (const x of LANES_X) for (let z = ZMIN + 6; z < ZMAX - 6; z += 12) {
  const d = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.14, 4), dashMat);
  d.position.set(x, 0.07, z); scene.add(d);
}
for (const z of LANES_Z) for (let x = XMIN + 6; x < XMAX - 6; x += 12) {
  const d = new THREE.Mesh(new THREE.BoxGeometry(4, 0.14, 0.4), dashMat);
  d.position.set(x, 0.07, z); scene.add(d);
}

// ---------------------------------------------------------------- building facades
// Red brick + white concrete, as in the AKGEC campus photos.
const BRICK = '#b5583f';
const TYPE_COLORS = {
  Academic: BRICK, Administration: BRICK, Hostel: '#a9523a', Food: BRICK,
  Event: '#c9c3b5', Facility: '#c9c3b5', Entrance: '#c9b38a', Staff: BRICK,
  Sports: '#c9c3b5', Plaza: '#d9d2c2', 'Green space': '#7fb861', Parking: '#50545a',
};

function facadeTextures(wall) {
  // One tile = one floor, 4 windows wide.
  const day = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#d8d2c6'; g.fillRect(0, 0, 256, 256);   // mortar
    // brick courses: 28 x 12 px bricks, staggered, slight colour variation
    const base = new THREE.Color(wall);
    for (let row = 0; row < 256 / 12; row++) {
      const off = row % 2 ? 14 : 0;
      for (let x = -off; x < 256; x += 28) {
        const k = 0.9 + Math.random() * 0.2;
        g.fillStyle = base.clone().multiplyScalar(k).getStyle();
        g.fillRect(x + 1, row * 12 + 1, 26, 10);
      }
    }
    g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(0, 0, 256, 4);   // floor band
    for (let i = 0; i < 4; i++) {
      const x = i * 64 + 14, y = 52, w = 36, h = 150;
      g.fillStyle = '#efeae0'; g.fillRect(x - 5, y - 5, w + 10, h + 10);  // white concrete frame
      const gr = g.createLinearGradient(x, y, x, y + h);
      gr.addColorStop(0, '#b9e3ff'); gr.addColorStop(1, '#4d7fa3');
      g.fillStyle = gr; g.fillRect(x, y, w, h);
      g.fillStyle = '#efeae0';                                          // jali-style bars
      for (let b = x + 6; b < x + w; b += 9) g.fillRect(b, y, 2, h);
    }
  });
  const emissive = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 4; i++) {
      if (Math.random() < 0.45) {
        g.fillStyle = Math.random() < 0.7 ? '#ffd98a' : '#ffb84d';
        g.fillRect(i * 64 + 14, 52, 36, 160);
      }
    }
  });
  return { day, emissive };
}

function facadeMaterial(tex, len, floors) {
  const map = tex.day.clone();
  const emissiveMap = tex.emissive.clone();
  for (const t of [map, emissiveMap]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(Math.max(1, Math.round(len / 4)), floors);
    t.needsUpdate = true;
  }
  const m = new THREE.MeshStandardMaterial({
    map, emissiveMap, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0,
    roughness: 0.75, metalness: 0.05,
  });
  litMaterials.push(m);
  return m;
}

// ---------------------------------------------------------------- labels
function makeLabel(text) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  let size = 52;
  g.font = `600 ${size}px system-ui, sans-serif`;
  while (g.measureText(text).width > 470 && size > 20) {
    size -= 2;
    g.font = `600 ${size}px system-ui, sans-serif`;
  }
  g.fillStyle = 'rgba(12,22,38,0.85)';
  g.beginPath(); g.roundRect(4, 20, 504, 88, 18); g.fill();
  g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 256, 66);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  s.scale.set(30, 7.5, 1);
  return s;
}
const labelGroup = new THREE.Group();
scene.add(labelGroup);

// ---------------------------------------------------------------- zone textures
const PX_PER_M = 10;
function zoneTexture(w, d, draw) {
  return canvasTexture(
    Math.min(1024, Math.round(w * PX_PER_M)),
    Math.min(1024, Math.round(d * PX_PER_M)),
    draw
  );
}

function drawField(g, W, H) {
  for (let i = 0; i < 10; i++) {
    g.fillStyle = i % 2 ? '#73b85f' : '#68ad55';
    g.fillRect((i * W) / 10, 0, W / 10 + 1, H);
  }
  g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = Math.max(3, W / 120);
  g.strokeRect(W * 0.05, H * 0.08, W * 0.9, H * 0.84);
  g.beginPath(); g.moveTo(W / 2, H * 0.08); g.lineTo(W / 2, H * 0.92); g.stroke();
  g.beginPath(); g.arc(W / 2, H / 2, Math.min(W, H) * 0.12, 0, Math.PI * 2); g.stroke();
}
function drawParking(g, W, H) {
  g.fillStyle = '#50545a'; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 3;
  for (let x = 0; x <= W; x += W / 12) { g.beginPath(); g.moveTo(x, H * 0.1); g.lineTo(x, H * 0.9); g.stroke(); }
  g.strokeRect(4, H * 0.1, W - 8, H * 0.8);
}
function drawCourt(g, W, H) {
  g.fillStyle = '#c98a4b'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#ffffff'; g.lineWidth = 4;
  g.strokeRect(W * 0.04, H * 0.06, W * 0.92, H * 0.88);
  g.beginPath(); g.moveTo(W / 2, H * 0.06); g.lineTo(W / 2, H * 0.94); g.stroke();
  g.beginPath(); g.arc(W / 2, H / 2, H * 0.14, 0, Math.PI * 2); g.stroke();
}
function drawLawn(g, W, H) {
  g.fillStyle = '#82bb63'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 900; i++) {
    g.fillStyle = Math.random() < 0.5 ? 'rgba(60,120,50,0.25)' : 'rgba(170,220,120,0.25)';
    g.fillRect(Math.random() * W, Math.random() * H, 3, 3);
  }
}

// ---------------------------------------------------------------- props
const benchMat = new THREE.MeshStandardMaterial({ color: '#8b5e3c', roughness: 0.9 });
function addBench(x, z, rot = 0) {
  const g = new THREE.Group();
  const seat = box(2.4, 0.15, 0.6, 0, { color: '#8b5e3c' }); seat.material = benchMat; seat.position.y = 0.5;
  const back = box(2.4, 0.6, 0.12, 0, { color: '#8b5e3c' }); back.material = benchMat; back.position.set(0, 0.85, -0.3);
  g.add(seat, back);
  g.position.set(x, 0, z); g.rotation.y = rot;
  scene.add(g);
}

const carPalette = ['#c62828', '#1e4e8c', '#eeeeee', '#2b2b2b', '#f9a825', '#2e7d32', '#8e8e93', '#6a1b9a'];
const carBody = new THREE.BoxGeometry(4.2, 1.0, 1.9);
const carCabin = new THREE.BoxGeometry(2.2, 0.75, 1.7);
const glassMat = new THREE.MeshStandardMaterial({ color: '#1b2630', roughness: 0.2, metalness: 0.4 });
function makeCar(color) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(carBody, new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.3 }));
  body.position.y = 0.8; body.castShadow = true;
  const cabin = new THREE.Mesh(carCabin, glassMat);
  cabin.position.set(-0.2, 1.55, 0); cabin.castShadow = true;
  g.add(body, cabin);
  return g;
}

function addZone(b) {
  const { cx, cz, w, d } = b;
  let mesh;
  if (b.kind === 'plaza') {
    const r = Math.min(w, d) / 2;
    mesh = new THREE.Mesh(
      new THREE.CircleGeometry(r, 48).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: '#d9d2c2', roughness: 0.9 })
    );
    mesh.position.set(cx, 0.05, cz);
    mesh.receiveShadow = true;
    // fountain
    const basin = box(12, 0.8, 12, 0, { color: '#bfc7cc' });
    basin.geometry.dispose(); basin.geometry = new THREE.CylinderGeometry(6, 6, 0.8, 32);
    basin.position.set(cx, 0.4, cz); scene.add(basin);
    const water = new THREE.Mesh(
      new THREE.CylinderGeometry(5.4, 5.4, 0.2, 32),
      new THREE.MeshStandardMaterial({ color: '#3fa7d6', transparent: true, opacity: 0.8, roughness: 0.1, metalness: 0.2 })
    );
    water.position.set(cx, 0.75, cz); scene.add(water);
    const jet = new THREE.Mesh(
      new THREE.CylinderGeometry(0.25, 0.4, 3, 8),
      new THREE.MeshStandardMaterial({ color: '#bfe9ff', transparent: true, opacity: 0.7 })
    );
    jet.position.set(cx, 2.2, cz);
    scene.add(jet);
    fountainParts.push(jet);
    circles.push({ x: cx, z: cz, r: 6.5 });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      addBench(cx + Math.cos(a) * 16, cz + Math.sin(a) * 16, -a + Math.PI / 2);
    }
  } else if (b.kind === 'field') {
    mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: zoneTexture(w, d, drawField), roughness: 1 })
    );
    mesh.position.set(cx, 0.06, cz);
  } else if (b.kind === 'parking') {
    mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: zoneTexture(w, d, drawParking), roughness: 0.95 })
    );
    mesh.position.set(cx, 0.06, cz);
    mesh.receiveShadow = true;
    // parked cars: 3 rows along x, random occupancy
    for (const dz of [-10, 0, 10]) {
      for (let x = -w / 2 + 4; x <= w / 2 - 4; x += 3.6) {
        if (Math.random() < 0.25) continue;
        const car = makeCar(carPalette[randInt(carPalette.length)]);
        car.position.set(cx + x, 0, cz + dz);
        car.rotation.y = Math.random() < 0.5 ? 0 : Math.PI;
        scene.add(car);
        circles.push({ x: cx + x, z: cz + dz, r: 2.1 });
      }
    }
  } else if (b.kind === 'court') {
    mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: zoneTexture(w, d, drawCourt), roughness: 0.8 })
    );
    mesh.position.set(cx, 0.06, cz);
    for (const sx of [-1, 1]) {
      const pole = box(0.3, 3.4, 0.3, 0x888888);
      pole.position.set(cx + sx * (w / 2 - 2), 1.7, cz);
      const board = box(0.2, 1.1, 1.8, 0xffffff);
      board.position.set(cx + sx * (w / 2 - 2), 3.6, cz);
      const rim = box(0.1, 0.1, 0.9, 0xff6a00); rim.position.set(cx + sx * (w / 2 - 2.5), 3.2, cz);
      scene.add(pole, board, rim);
    }
  } else if (b.kind === 'lawn') {
    mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: zoneTexture(w, d, drawLawn), roughness: 1 })
    );
    mesh.position.set(cx, 0.06, cz);
    addBench(cx - 14, cz, Math.PI / 2);
    addBench(cx + 14, cz, Math.PI / 2);
    addBench(cx, cz - 12, 0);
    addBench(cx, cz + 12, 0);
  } else if (b.kind === 'gate') {
    for (const sx of [-1, 1]) {
      const pillar = box(2.2, 7, 2.2, 0xd8c7a6);
      pillar.position.set(cx + sx * 13, 3.5, cz);
      scene.add(pillar);
    }
    const arch = box(30, 1.4, 1.6, 0x8a5a2b);
    arch.position.set(cx, 7.6, cz);
    scene.add(arch);
    mesh = box(30, 0.1, 8, 0x000000, { transparent: true, opacity: 0 });
    mesh.position.set(cx, 0.05, cz);
  }
  if (mesh) {
    mesh.userData.building = b;
    scene.add(mesh);
    pick.push(mesh);
  }
}

function addBuilding(b) {
  const floors = b.floors ?? Math.max(1, Math.round((b.h ?? 10) / 3.6));
  const h = b.h ?? floors * 3.6;
  const color = b.color ?? TYPE_COLORS[b.type] ?? '#e0ddd5';
  const tex = facadeTextures(color);
  const geo = new THREE.BoxGeometry(b.w, h, b.d);
  geo.translate(0, h / 2, 0);
  const side = (len) => facadeMaterial(tex, len, floors);
  const roof = new THREE.MeshStandardMaterial({ color: '#7d838b', roughness: 1 });
  // BoxGeometry face order: +x, -x, +y, -y, +z, -z
  const mats = [side(b.d), side(b.d), roof, roof, side(b.w), side(b.w)];
  const mesh = new THREE.Mesh(geo, mats);
  mesh.position.set(b.cx, 0, b.cz);
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.userData.building = b;
  scene.add(mesh);
  pick.push(mesh);
  b.top = h;
}

// curved lecture theatre (arc-shaped, like the LT block in the campus photos)
function addArc(b) {
  const floors = b.floors ?? 2, h = floors * 3.6;
  const tex = facadeTextures(TYPE_COLORS[b.type] ?? BRICK);
  const R = Math.min(b.w, b.d) / 2 - 1, r = R - 4;
  const n = 48;
  const shape = new THREE.Shape();
  for (let i = 0; i <= n; i++) {
    const a = (Math.PI * i) / n;
    const p = [R * Math.cos(a), R * Math.sin(a)];
    i ? shape.lineTo(p[0], p[1]) : shape.moveTo(p[0], p[1]);
  }
  for (let i = n; i >= 0; i--) {
    const a = (Math.PI * i) / n;
    shape.lineTo(r * Math.cos(a), r * Math.sin(a));
  }
  const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, curveSegments: n }).rotateX(-Math.PI / 2);
  const wall = facadeMaterial(tex, 1, 1);
  for (const t of [wall.map, wall.emissiveMap]) t.repeat.set(1 / 4, 1 / 3.6);
  const roof = new THREE.MeshStandardMaterial({ color: '#7d838b', roughness: 1 });
  // ExtrudeGeometry groups: 0 = caps (roof), 1 = sides (facade)
  const mesh = new THREE.Mesh(geo, [roof, wall]);
  mesh.position.set(b.cx, 0, b.cz);
  mesh.rotation.y = Math.PI;             // open side faces the plaza
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.userData.building = b;
  scene.add(mesh);
  pick.push(mesh);
  b.top = h;
}

// amphitheatre: stepped concentric seating rising outward, with a stage
function addAmphi(b) {
  const concrete = new THREE.MeshStandardMaterial({ color: '#c9c3b5', roughness: 0.9 });
  const seatA = new THREE.MeshStandardMaterial({ color: '#8c4a33', roughness: 0.8 });
  const group = new THREE.Group();
  for (let i = 0; i < 5; i++) {
    const ri = 5 + i * 2.6, ro = ri + 2.6, hgt = 0.6 + i * 0.7;
    const shape = new THREE.Shape();
    shape.absarc(0, 0, ro, 0, Math.PI * 2, false);
    const hole = new THREE.Path();
    hole.absarc(0, 0, ri, 0, Math.PI * 2, true);
    shape.holes.push(hole);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: hgt, bevelEnabled: false, curveSegments: 40 }).rotateX(-Math.PI / 2);
    const step = new THREE.Mesh(geo, [seatA, concrete]);
    step.castShadow = step.receiveShadow = true;
    group.add(step);
  }
  const stage = box(10, 1.2, 5, 0, { color: '#9e9383' }); stage.position.set(0, 0.6, 0);
  group.add(stage);
  group.position.set(b.cx, 0, b.cz);
  group.traverse((o) => { if (o.isMesh) { o.userData.building = b; pick.push(o); } });
  scene.add(group);
  b.top = 3;
}

// ---------------------------------------------------------------- build campus
for (const b of BUILDINGS) {
  if (b.kind === 'building' || b.kind === 'arc') {
    solids.push({ minX: b.cx - b.w / 2, maxX: b.cx + b.w / 2, minZ: b.cz - b.d / 2, maxZ: b.cz + b.d / 2 });
  }
  if (b.kind === 'building') addBuilding(b);
  else if (b.kind === 'arc') addArc(b);
  else if (b.kind === 'amphi') addAmphi(b);
  else addZone(b);
  const top = (b.kind === 'building' || b.kind === 'arc') ? (b.h ?? b.floors * 3.6) : (b.kind === 'amphi' ? 4 : 0);
  const label = makeLabel(b.name);
  label.position.set(b.cx, top + 9, b.cz);
  labelGroup.add(label);
  b.labelSprite = label;
}

// ---------------------------------------------------------------- trees
const trunkMat = new THREE.MeshStandardMaterial({ color: '#6b4a2b', roughness: 1 });
const canopyColors = ['#3f7d3a', '#4e8f42', '#2f6b33', '#5a9a48'];
function addTree(x, z) {
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, 3.5, 6), trunkMat);
  trunk.position.y = 1.75; trunk.castShadow = true;
  const s = rand(0.9, 1.4);
  const canopy = new THREE.Mesh(
    new THREE.IcosahedronGeometry(3.2 * s, 1),
    new THREE.MeshStandardMaterial({ color: canopyColors[randInt(canopyColors.length)], roughness: 0.9, flatShading: true })
  );
  canopy.position.y = 5.2 * s; canopy.castShadow = true;
  g.add(trunk, canopy);
  g.position.set(x, 0, z);
  scene.add(g);
  circles.push({ x, z, r: 0.9 });
}
{
  let placed = 0;
  const inZone = (x, z, pad) => BUILDINGS.some((b) => {
    const hw = b.w / 2 + pad, hd = b.d / 2 + pad;
    return Math.abs(x - b.cx) < hw && Math.abs(z - b.cz) < hd;
  });
  const nearLane = (x, z) =>
    LANES_X.some((lx) => Math.abs(x - lx) < 7) || LANES_Z.some((lz) => Math.abs(z - lz) < 7);
  for (let i = 0; i < 1200 && placed < 240; i++) {
    const x = rand(-185, 185), z = rand(-185, 150);
    if (nearLane(x, z) || inZone(x, z, 3)) continue;
    if (Math.hypot(x, z) < 22) continue;   // keep the plaza clear
    addTree(x, z);
    placed++;
  }
}

// ---------------------------------------------------------------- street lamps
for (let ix = 0; ix < LANES_X.length; ix++) for (let iz = 0; iz < LANES_Z.length; iz++) {
  const x = LANES_X[ix] + 4, z = LANES_Z[iz] + 4;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 7, 6), new THREE.MeshStandardMaterial({ color: '#333' }));
  pole.position.set(x, 3.5, z);
  const bulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.5, 8, 6),
    new THREE.MeshStandardMaterial({ color: '#fff7d6', emissive: '#ffd27a', emissiveIntensity: 0 })
  );
  bulb.position.set(x, 7.2, z);
  scene.add(pole, bulb);
  lampBulbs.push(bulb.material);
}

// ---------------------------------------------------------------- pedestrian navigation graph
const NODES = [];
for (let ix = 0; ix < LANES_X.length; ix++) for (let iz = 0; iz < LANES_Z.length; iz++) {
  NODES.push({ x: LANES_X[ix], z: LANES_Z[iz], nbrs: [] });
}
const idx = (ix, iz) => ix * LANES_Z.length + iz;
for (let ix = 0; ix < LANES_X.length; ix++) for (let iz = 0; iz < LANES_Z.length; iz++) {
  const a = idx(ix, iz);
  if (ix + 1 < LANES_X.length) { const b = idx(ix + 1, iz); NODES[a].nbrs.push(b); NODES[b].nbrs.push(a); }
  if (iz + 1 < LANES_Z.length) { const b = idx(ix, iz + 1); NODES[a].nbrs.push(b); NODES[b].nbrs.push(a); }
}
function nearestNode(x, z) {
  let best = 0, bd = Infinity;
  NODES.forEach((n, i) => { const d = (n.x - x) ** 2 + (n.z - z) ** 2; if (d < bd) { bd = d; best = i; } });
  return best;
}
for (const b of BUILDINGS) b.entry = nearestNode(b.cx, b.cz);

function findPath(from, to) {
  if (from === to) return [from];
  const prev = new Array(NODES.length).fill(-1);
  const q = [from]; prev[from] = from;
  let head = 0;
  while (head < q.length) {
    const c = q[head++];
    if (c === to) break;
    for (const n of NODES[c].nbrs) if (prev[n] === -1) { prev[n] = c; q.push(n); }
  }
  if (prev[to] === -1) return [from];
  const path = [];
  for (let c = to; c !== from; c = prev[c]) path.push(c);
  path.push(from);
  return path.reverse();
}
const segLen = (i, j) => Math.hypot(NODES[j].x - NODES[i].x, NODES[j].z - NODES[i].z);

// ---------------------------------------------------------------- students
const skinTones = ['#f1c9a5', '#d9a77c', '#b07a52', '#8d5a3b', '#e8b890'];
const shirtColors = ['#2d6cdf', '#e4572e', '#17a589', '#f5b041', '#8e44ad', '#ffffff', '#222831', '#c0392b', '#1abc9c'];
const bodyGeo = new THREE.CylinderGeometry(0.42, 0.5, 1.4, 8);
const headGeo = new THREE.SphereGeometry(0.3, 10, 8);
const legGeo = new THREE.BoxGeometry(0.28, 0.9, 0.28);
const pantsMat = new THREE.MeshStandardMaterial({ color: '#2b3442', roughness: 0.9 });
const headMats = skinTones.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 }));

const walkers = [];
const STUDENTS = 90;
function makeStudent() {
  const g = new THREE.Group();
  const shirt = new THREE.MeshStandardMaterial({ color: shirtColors[randInt(shirtColors.length)], roughness: 0.8 });
  const body = new THREE.Mesh(bodyGeo, shirt); body.position.y = 1.6; body.castShadow = true;
  const head = new THREE.Mesh(headGeo, headMats[randInt(headMats.length)]); head.position.y = 2.6; head.castShadow = true;
  const l1 = new THREE.Mesh(legGeo, pantsMat); l1.position.set(-0.2, 0.45, 0);
  const l2 = new THREE.Mesh(legGeo, pantsMat); l2.position.set(0.2, 0.45, 0);
  g.add(body, head, l1, l2);
  g.scale.setScalar(1.25);
  g.rotation.order = 'YXZ';
  scene.add(g);
  return g;
}
for (let i = 0; i < STUDENTS; i++) {
  const w = {
    group: makeStudent(),
    node: randInt(NODES.length),
    path: [], seg: 0, d: 0,
    ox: 0, oz: 0, kvx: 0, kvz: 0, knockT: 0,
    speed: rand(1.1, 1.6),
    mode: 'inside', timer: rand(0, 8),
  };
  w.group.visible = false;
  walkers.push(w);
}
function assignTrip(w) {
  const b = BUILDINGS[randInt(BUILDINGS.length)];
  w.path = findPath(w.node, b.entry);
  w.seg = 0; w.d = 0; w.mode = 'walk';
  if (w.path.length < 2) enterBuilding(w);
}
function enterBuilding(w) {
  w.node = w.path[w.path.length - 1];
  w.mode = 'inside';
  w.timer = rand(3, 10);
  w.group.visible = false;
}
function updateWalker(w, dt) {
  // knockback: slide, fall over, then get up
  if (w.knockT > 0) {
    w.knockT -= dt;
    w.ox += w.kvx * dt; w.oz += w.kvz * dt;
    const damp = Math.exp(-5 * dt); w.kvx *= damp; w.kvz *= damp;
    const t = Math.max(0, w.knockT);
    w.group.rotation.x = Math.max(0, Math.min(Math.PI / 2, (1.8 - t) * 8, t * 8));
    if (w.knockT <= 0) { w.knockT = 0; w.group.rotation.x = 0; }
  }
  const decay = Math.exp(-2 * dt); w.ox *= decay; w.oz *= decay;
  if (w.mode === 'inside') {
    w.timer -= dt;
    if (w.timer <= 0) { w.group.visible = true; assignTrip(w); }
    return;
  }
  w.d += w.speed * dt;
  while (w.seg < w.path.length - 1) {
    const L = segLen(w.path[w.seg], w.path[w.seg + 1]);
    if (w.d < L) break;
    w.d -= L; w.seg++;
  }
  if (w.seg >= w.path.length - 1) { enterBuilding(w); return; }
  const a = NODES[w.path[w.seg]], b = NODES[w.path[w.seg + 1]];
  const L = segLen(w.path[w.seg], w.path[w.seg + 1]) || 1;
  const f = w.d / L;
  // walk on the pavement, 4.5 m to the side of the road centreline
  const nx = -(b.z - a.z) / L, nz = (b.x - a.x) / L;
  const x = a.x + (b.x - a.x) * f + nx * 4.5;
  const z = a.z + (b.z - a.z) * f + nz * 4.5;
  w.group.position.set(x + w.ox, 0, z + w.oz);
  w.group.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
}
// students start spread out
walkers.forEach((w) => { w.node = randInt(NODES.length); });

// ---------------------------------------------------------------- vehicles on ring roads
function perimeter(ix0, ix1, iz0, iz1) {
  const pts = [];
  for (let ix = ix0; ix <= ix1; ix++) pts.push([LANES_X[ix], LANES_Z[iz0]]);
  for (let iz = iz0 + 1; iz <= iz1; iz++) pts.push([LANES_X[ix1], LANES_Z[iz]]);
  for (let ix = ix1 - 1; ix >= ix0; ix--) pts.push([LANES_X[ix], LANES_Z[iz1]]);
  for (let iz = iz1 - 1; iz > iz0; iz--) pts.push([LANES_X[ix0], LANES_Z[iz]]);
  return pts;
}
function makeLoop(pts) {
  const segs = []; let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segs.push({ a, b, len, start: total });
    total += len;
  }
  return { segs, total };
}
function loopPoint(loop, s) {
  s = ((s % loop.total) + loop.total) % loop.total;
  for (const seg of loop.segs) {
    if (s <= seg.start + seg.len) {
      const f = (s - seg.start) / seg.len;
      return {
        x: seg.a[0] + (seg.b[0] - seg.a[0]) * f,
        z: seg.a[1] + (seg.b[1] - seg.a[1]) * f,
        dx: seg.b[0] - seg.a[0], dz: seg.b[1] - seg.a[1], len: seg.len,
      };
    }
  }
  return null;
}
const loops = [makeLoop(perimeter(0, 5, 0, 5)), makeLoop(perimeter(1, 4, 1, 4))];
const cars = [];
for (const [li, n] of [[0, 7], [1, 4]]) {
  for (let i = 0; i < n; i++) {
    const car = makeCar(carPalette[randInt(carPalette.length)]);
    scene.add(car);
    cars.push({ mesh: car, loop: loops[li], s: rand(0, loops[li].total), speed: rand(7, 11) });
  }
}
function updateCar(c, dt) {
  c.s += c.speed * dt;
  const p = loopPoint(c.loop, c.s);
  if (!p) return;
  // drive on the right-hand side of the lane (offset 1.8 m)
  const nx = -p.dz / p.len, nz = p.dx / p.len;
  c.mesh.position.set(p.x + nx * 1.8, 0, p.z + nz * 1.8);
  c.mesh.rotation.y = -Math.atan2(p.dz, p.dx);
}

// ---------------------------------------------------------------- environment (day / night)
let nightT = 0, nightTarget = 0;
const groundDay = new THREE.Color('#6c9a4e'), groundNight = new THREE.Color('#1d2a24');
function updateEnvironment(t) {
  scene.background.copy(DAY_SKY).lerp(NIGHT_SKY, t);
  scene.fog.color.copy(scene.background);
  hemi.intensity = lerp(1.1, 0.25, t);
  sun.intensity = lerp(2.2, 0.05, t);
  groundMat.color.copy(groundDay).lerp(groundNight, t);
  for (const m of litMaterials) m.emissiveIntensity = t * 1.3;
  for (const m of lampBulbs) m.emissiveIntensity = t * 3;
}

// ---------------------------------------------------------------- UI
const ui = {
  time: document.getElementById('btn-time'),
  pause: document.getElementById('btn-pause'),
  speed: document.getElementById('btn-speed'),
  rotate: document.getElementById('btn-rotate'),
  labels: document.getElementById('btn-labels'),
  reset: document.getElementById('btn-reset'),
  play: document.getElementById('btn-play'),
  list: document.getElementById('list'),
  info: document.getElementById('info'),
  stats: document.getElementById('stats'),
};
let paused = false;
const SPEEDS = [1, 3, 6];
let speedIdx = 0;
let labelsOn = true;

ui.time.onclick = () => {
  nightTarget = nightTarget ? 0 : 1;
  ui.time.textContent = nightTarget ? 'Day mode' : 'Night mode';
  ui.time.classList.toggle('active', !!nightTarget);
};
ui.pause.onclick = () => {
  paused = !paused;
  ui.pause.textContent = paused ? 'Resume people' : 'Pause people';
  ui.pause.classList.toggle('active', paused);
};
ui.speed.onclick = () => {
  speedIdx = (speedIdx + 1) % SPEEDS.length;
  ui.speed.textContent = `Speed ${SPEEDS[speedIdx]}x`;
};
ui.rotate.onclick = () => {
  controls.autoRotate = !controls.autoRotate;
  controls.autoRotateSpeed = 0.6;
  ui.rotate.textContent = controls.autoRotate ? 'Auto-rotate on' : 'Auto-rotate off';
  ui.rotate.classList.toggle('active', controls.autoRotate);
};
ui.labels.onclick = () => {
  labelsOn = !labelsOn;
  labelGroup.visible = labelsOn;
  ui.labels.textContent = labelsOn ? 'Hide labels' : 'Show labels';
  ui.labels.classList.toggle('active', !labelsOn);
};
ui.reset.onclick = () => { ui.info.hidden = true; flyTo(HOME_POS, HOME_TARGET); };
ui.play.onclick = () => setMode(game.mode === 'play' ? 'orbit' : 'play');
document.getElementById('info-close').onclick = () => { ui.info.hidden = true; };

// sidebar list
const TYPE_ORDER = ['Academic', 'Administration', 'Hostel', 'Food', 'Event', 'Facility', 'Staff', 'Sports', 'Plaza', 'Green space', 'Parking', 'Entrance'];
const sorted = [...BUILDINGS].sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type));
for (const b of sorted) {
  const btn = document.createElement('button');
  btn.innerHTML = `${b.name}<small>${b.type}</small>`;
  btn.onclick = () => select(b);
  ui.list.appendChild(btn);
}

// info card
function select(b) {
  ui.info.hidden = false;
  document.getElementById('info-type').textContent = b.type;
  document.getElementById('info-name').textContent = b.name;
  document.getElementById('info-floors').textContent =
    b.kind === 'building' ? `${b.floors ?? Math.round(b.h / 3.6)} (approx. ${Math.round(b.top ?? b.h ?? 0)} m tall)` : '-';
  document.getElementById('info-size').textContent = `${b.w} m x ${b.d} m`;
  if (game.mode === 'orbit') flyToBuilding(b);
}

// camera fly-to
let fly = null;
function flyTo(pos, target) {
  fly = {
    t: 0,
    fromPos: camera.position.clone(), fromTarget: controls.target.clone(),
    toPos: pos.clone(), toTarget: target.clone(),
  };
}
function flyToBuilding(b) {
  const target = new THREE.Vector3(b.cx, (b.top ?? 0) * 0.4, b.cz);
  const dir = camera.position.clone().sub(controls.target).normalize();
  const dist = THREE.MathUtils.clamp(Math.max(b.w, b.d) * 1.9, 45, 220);
  flyTo(target.clone().addScaledVector(dir, dist), target);
}
controls.addEventListener('start', () => { fly = null; });

// ---------------------------------------------------------------- picking
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function pointerHit(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObjects(pick, false)[0];
  return hit ? hit.object.userData.building : null;
}
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt) return;
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
  downAt = null;
  if (moved > 5) return;
  if (game.mode !== 'play') {
    const b = pointerHit(e);
    if (b) select(b);
  }
});
renderer.domElement.addEventListener('pointermove', (e) => {
  renderer.domElement.style.cursor = pointerHit(e) ? 'pointer' : 'grab';
});

// ================================================================ PLAY MODE (walk around, drive, mission)
const TOTAL_ITEMS = 12;
const GATE = { x: -150, z: -165 };
const game = { mode: 'orbit', score: 0, bonks: 0, collected: 0, stage: 0, camYaw: 0.8, dragging: false, toast: '', toastT: 0 };
const keys = {};
const down = (...codes) => codes.some((c) => keys[c]);
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const hud = {
  root: document.getElementById('hud'),
  mission: document.getElementById('hud-mission'),
  score: document.getElementById('hud-score'),
  speed: document.getElementById('hud-speed'),
  prompt: document.getElementById('hud-prompt'),
  toast: document.getElementById('hud-toast'),
};

// you: a student in yellow, and a red car on the entrance road
const playerModel = makeStudent();
playerModel.children[0].material.color.set('#ffcc00');
playerModel.visible = false;
const player = { x: -143, z: -140, vx: 0, vz: 0, inCar: false, legPhase: 0 };
// car heading theta: forward = (cos theta, sin theta)
const carState = { x: -150, z: -140, theta: -Math.PI / 2, speed: 0, mesh: makeCar('#e53935') };
scene.add(carState.mesh);

// certificates to collect
const itemGeo = new THREE.OctahedronGeometry(0.6);
const itemMat = new THREE.MeshStandardMaterial({ color: '#ffd54a', emissive: '#ff9800', emissiveIntensity: 0.6, roughness: 0.3, metalness: 0.5 });
let items = [];

window.addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (game.mode !== 'play') return;
  if (e.code === 'Escape') setMode('orbit');
  if (e.code === 'KeyE' && !e.repeat) interact();
  if (e.code === 'KeyR' && !e.repeat) restartMission();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
renderer.domElement.addEventListener('pointerdown', () => { if (game.mode === 'play') game.dragging = true; });
window.addEventListener('pointerup', () => { game.dragging = false; });
renderer.domElement.addEventListener('pointermove', (e) => {
  if (game.mode === 'play' && game.dragging) game.camYaw -= e.movementX * 0.006;
});

// circle-vs-world collision. Pushes obj {x,z} out of buildings and obstacles.
function resolve(obj, r) {
  let hit = false;
  for (const s of solids) {
    const inside = obj.x > s.minX && obj.x < s.maxX && obj.z > s.minZ && obj.z < s.maxZ;
    if (inside) {
      hit = true;
      const opts = [
        [obj.x - s.minX, 'x', s.minX - r], [s.maxX - obj.x, 'x', s.maxX + r],
        [obj.z - s.minZ, 'z', s.minZ - r], [s.maxZ - obj.z, 'z', s.maxZ + r],
      ].sort((a, b) => a[0] - b[0]);
      obj[opts[0][1]] = opts[0][2];
      continue;
    }
    const cx = THREE.MathUtils.clamp(obj.x, s.minX, s.maxX);
    const cz = THREE.MathUtils.clamp(obj.z, s.minZ, s.maxZ);
    const dx = obj.x - cx, dz = obj.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 < r * r) {
      hit = true;
      const d = Math.sqrt(d2) || 0.001;
      const push = (r - d) / d;
      obj.x += dx * push; obj.z += dz * push;
    }
  }
  for (const c of circles) {
    const dx = obj.x - c.x, dz = obj.z - c.z;
    const min = r + c.r;
    const d2 = dx * dx + dz * dz;
    if (d2 < min * min) {
      hit = true;
      const d = Math.sqrt(d2) || 0.001;
      const push = (min - d) / d;
      obj.x += dx * push; obj.z += dz * push;
    }
  }
  return hit;
}

function knockWalker(w, fx, fz, power) {
  if (w.knockT > 0) return;
  const dx = w.group.position.x - fx, dz = w.group.position.z - fz;
  const L = Math.hypot(dx, dz) || 1;
  w.kvx = (dx / L) * power; w.kvz = (dz / L) * power;
  w.knockT = 1.8;
}

function showToast(msg) { game.toast = msg; game.toastT = 2.5; }
const currentPos = () => (player.inCar ? { x: carState.x, z: carState.z } : { x: player.x, z: player.z });

function walkPlayer(dt) {
  let ix = 0, iz = 0;
  if (down('KeyW', 'ArrowUp')) iz += 1;
  if (down('KeyS', 'ArrowDown')) iz -= 1;
  if (down('KeyD', 'ArrowRight')) ix += 1;
  if (down('KeyA', 'ArrowLeft')) ix -= 1;
  // camera-relative: forward = (-sin, -cos), right = (cos, -sin)
  const s = Math.sin(game.camYaw), c = Math.cos(game.camYaw);
  let dx = c * ix - s * iz, dz = -s * ix - c * iz;
  const L = Math.hypot(dx, dz);
  const maxS = down('ShiftLeft', 'ShiftRight') ? 8 : 4.2;
  if (L > 0) { dx /= L; dz /= L; }
  const k = 1 - Math.exp(-10 * dt);
  player.vx += (dx * maxS * (L > 0 ? 1 : 0) - player.vx) * k;
  player.vz += (dz * maxS * (L > 0 ? 1 : 0) - player.vz) * k;
  player.x += player.vx * dt;
  player.z += player.vz * dt;
  resolve(player, 0.5);

  const sp = Math.hypot(player.vx, player.vz);
  if (sp > 0.3) playerModel.rotation.y = Math.atan2(player.vx, player.vz);
  player.legPhase += dt * sp * 2.5;
  const legs = playerModel.children;
  const swing = sp > 0.3 ? Math.sin(player.legPhase) * 0.6 : 0;
  legs[2].rotation.x = swing; legs[3].rotation.x = -swing;
  playerModel.position.set(player.x, 0, player.z);

  // bumping into students knocks them over
  if (sp > 0.5) {
    for (const w of walkers) {
      if (!w.group.visible || w.knockT > 0) continue;
      const d = Math.hypot(w.group.position.x - player.x, w.group.position.z - player.z);
      if (d < 1.2) { knockWalker(w, player.x, player.z, 3 + sp * 0.5); game.bonks++; game.score += 10; }
    }
  }
}

function driveCar(dt) {
  const cs = carState;
  const thr = down('KeyW', 'ArrowUp'), brk = down('KeyS', 'ArrowDown');
  const steer = (down('KeyD', 'ArrowRight') ? 1 : 0) - (down('KeyA', 'ArrowLeft') ? 1 : 0);
  if (thr) cs.speed += 13 * dt;
  else if (brk) cs.speed -= (cs.speed > 0.5 ? 24 : 9) * dt;   // reverse when stopped
  else cs.speed *= Math.exp(-0.8 * dt);
  cs.speed = THREE.MathUtils.clamp(cs.speed, -8, 24);
  const dir = cs.speed >= 0 ? 1 : -1;
  cs.theta += steer * 1.8 * Math.min(1, Math.abs(cs.speed) / 6) * dir * dt;
  cs.x += Math.cos(cs.theta) * cs.speed * dt;
  cs.z += Math.sin(cs.theta) * cs.speed * dt;
  if (resolve(cs, 2.0) && Math.abs(cs.speed) > 3) cs.speed *= 0.4;

  // traffic cars bump you
  for (const t of cars) {
    const dx = cs.x - t.mesh.position.x, dz = cs.z - t.mesh.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 3.4 && d > 0.01) {
      const push = 3.4 - d;
      cs.x += (dx / d) * push; cs.z += (dz / d) * push;
      cs.speed *= 0.6;
    }
  }
  // hitting students
  if (Math.abs(cs.speed) > 3) {
    for (const w of walkers) {
      if (!w.group.visible || w.knockT > 0) continue;
      const d = Math.hypot(w.group.position.x - cs.x, w.group.position.z - cs.z);
      if (d < 2.6) {
        knockWalker(w, cs.x, cs.z, Math.abs(cs.speed) * 0.7);
        game.bonks++; game.score += 25;
        showToast('BONK! +25');
      }
    }
  }
  cs.mesh.position.set(cs.x, 0, cs.z);
  cs.mesh.rotation.y = -cs.theta;
}

function exitCar() {
  const s = Math.sin(carState.theta), c = Math.cos(carState.theta);
  const o = { x: carState.x - s * 2.6, z: carState.z + c * 2.6 };   // left side of the car
  resolve(o, 0.5);
  player.x = o.x; player.z = o.z;
  player.vx = 0; player.vz = 0;
  player.inCar = false;
  carState.speed = 0;
}

function interact() {
  if (player.inCar) { exitCar(); playerModel.visible = true; return; }
  if (Math.hypot(player.x - carState.x, player.z - carState.z) < 4.5 && Math.abs(carState.speed) < 2) {
    player.inCar = true;
    playerModel.visible = false;
  }
}

function updateCameraPlay(dt) {
  const p = currentPos();
  const inCar = player.inCar;
  // in a car, the camera swings behind the car while driving
  if (inCar && !game.dragging && Math.abs(carState.speed) > 3) {
    const auto = Math.atan2(-Math.cos(carState.theta), -Math.sin(carState.theta));
    game.camYaw += wrapAngle(auto - game.camYaw) * (1 - Math.exp(-1.5 * dt));
  }
  const dist = inCar ? 11 : 7, h = inCar ? 4.5 : 3;
  const des = new THREE.Vector3(p.x + Math.sin(game.camYaw) * dist, h, p.z + Math.cos(game.camYaw) * dist);
  camera.position.lerp(des, 1 - Math.exp(-8 * dt));
  camera.lookAt(p.x, 1.6, p.z);
}

function spawnItems() {
  for (const it of items) scene.remove(it.mesh);
  items = [];
  for (let guard = 0; items.length < TOTAL_ITEMS && guard < 5000; guard++) {
    const x = rand(-170, 170), z = rand(-170, 140);
    if (Math.hypot(x - GATE.x, z - GATE.z) < 20) continue;
    if (resolve({ x, z }, 1.2)) continue;
    const mesh = new THREE.Mesh(itemGeo, itemMat);
    mesh.position.set(x, 1.4, z);
    mesh.visible = game.mode === 'play';
    scene.add(mesh);
    items.push({ mesh, x, z, got: false });
  }
}

function restartMission() {
  game.stage = 0; game.collected = 0; game.score = 0; game.bonks = 0;
  spawnItems();
  showToast('New mission: collect the certificates!');
}

function updateGame(dt) {
  if (player.inCar) driveCar(dt); else walkPlayer(dt);
  const p = currentPos();
  for (const it of items) {
    if (it.got) continue;
    it.mesh.rotation.y += dt * 2;
    it.mesh.position.y = 1.4 + Math.sin(performance.now() / 300 + it.x) * 0.2;
    if (Math.hypot(p.x - it.x, p.z - it.z) < 2.4) {
      it.got = true;
      scene.remove(it.mesh);
      game.collected++; game.score += 100;
      showToast(`Certificate ${game.collected}/${TOTAL_ITEMS}`);
    }
  }
  if (game.stage === 0 && game.collected >= TOTAL_ITEMS) {
    game.stage = 1;
    showToast('All certificates collected! Head to the Main Gate.');
  }
  if (game.stage === 1 && Math.hypot(p.x - GATE.x, p.z - GATE.z) < 14) {
    game.stage = 2; game.score += 500;
    showToast('Mission complete! +500');
  }
  if (game.toastT > 0) game.toastT -= dt;
  updateHud();
}

function updateHud() {
  hud.mission.textContent = game.stage === 0
    ? `Mission: collect certificates (${game.collected}/${TOTAL_ITEMS})`
    : game.stage === 1 ? 'Mission: go to the Main Gate' : 'Mission complete! Press R to play again';
  hud.score.textContent = `Score ${game.score}   Bonks ${game.bonks}`;
  hud.speed.textContent = player.inCar ? `${Math.round(Math.abs(carState.speed) * 3.6)} km/h` : 'On foot';
  const nearCar = Math.hypot(player.x - carState.x, player.z - carState.z) < 4.5 && Math.abs(carState.speed) < 2;
  hud.prompt.textContent = player.inCar ? 'E: get out' : nearCar ? 'E: drive the car' : '';
  hud.toast.textContent = game.toastT > 0 ? game.toast : '';
}

function setItemsVisible(v) { for (const it of items) it.mesh.visible = v && !it.got; }

function setMode(m) {
  game.mode = m;
  const play = m === 'play';
  controls.enabled = !play;
  fly = null;
  hud.root.style.display = play ? 'block' : 'none';
  ui.play.textContent = play ? 'Exit play (Esc)' : 'Play as a student';
  ui.play.classList.toggle('active', play);
  if (play) {
    ui.info.hidden = true;
    if (items.length === 0 || game.stage === 2) restartMission();
    else setItemsVisible(true);
    playerModel.visible = !player.inCar;
  } else {
    if (player.inCar) exitCar();
    playerModel.visible = false;
    setItemsVisible(false);
    flyTo(HOME_POS, HOME_TARGET);
  }
}

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
let statsTimer = 0;
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.elapsedTime;
  const simDt = paused ? 0 : dt * SPEEDS[speedIdx];

  nightT += (nightTarget - nightT) * Math.min(1, dt * 2.5);
  updateEnvironment(nightT);

  for (const w of walkers) updateWalker(w, simDt);
  for (const c of cars) updateCar(c, simDt);
  const jetScale = 0.6 + 0.4 * Math.sin(elapsed * 4);
  for (const j of fountainParts) j.scale.y = jetScale;

  if (fly) {
    fly.t = Math.min(1, fly.t + dt / 1.2);
    const e = easeInOut(fly.t);
    camera.position.lerpVectors(fly.fromPos, fly.toPos, e);
    controls.target.lerpVectors(fly.fromTarget, fly.toTarget, e);
    if (fly.t >= 1) fly = null;
  }

  if (game.mode === 'play') {
    updateGame(dt);
    updateCameraPlay(dt);
  } else {
    controls.update();
  }
  renderer.render(scene, camera);

  statsTimer += dt;
  if (statsTimer > 0.4) {
    statsTimer = 0;
    const inside = walkers.filter((w) => w.mode === 'inside').length;
    ui.stats.innerHTML =
      `Students walking: <b>${STUDENTS - inside}</b><br>` +
      `Inside buildings: <b>${inside}</b><br>` +
      `Vehicles on roads: <b>${cars.length}</b>`;
  }
}
renderer.setAnimationLoop(frame);

window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
