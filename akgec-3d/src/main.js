import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BUILDINGS, ROADS, SPAWN, toX, toZ } from './buildings.js';
import { buildBoundaryWalls } from './walls.js';
import { OSM_TREES } from './osm-outlines.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { LightProbeGenerator } from 'three/examples/jsm/lights/LightProbeGenerator.js';
import { applyNoise, normalFromCanvas, roughnessFromCanvas } from './noise.js';
import { createMinimap } from './minimap.js';
import { footprintPolygon, footprintRects } from './footprint.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

// ---------------------------------------------------------------- renderer
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));   // capped: the post-processing passes cost more at 2x
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;   // soft edges come from shadow.radius (PCFSoft ignores it)
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const DAY_SKY = new THREE.Color('#bfe3ff');
const NIGHT_SKY = new THREE.Color('#0b1026');
scene.background = DAY_SKY.clone();
scene.fog = new THREE.Fog(DAY_SKY.clone(), 380, 950);

// sky dome: gradient from a pale horizon to a deeper zenith, with a soft glow around the sun
const skyUniforms = {
  top: { value: new THREE.Color('#2f6fd6') },
  horizon: { value: new THREE.Color('#f3e9d8') },
  sunDir: { value: new THREE.Vector3(120, 220, 80).normalize() },
};
const sky = new THREE.Mesh(
  new THREE.SphereGeometry(1900, 32, 16),
  new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 top; uniform vec3 horizon; uniform vec3 sunDir;
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y, 0.0, 1.0);
        vec3 col = mix(horizon, top, pow(h, 0.55));
        float s = max(dot(normalize(vDir), normalize(sunDir)), 0.0);
        col += vec3(1.0, 0.92, 0.75) * (pow(s, 48.0) * 0.5 + pow(s, 6.0) * 0.12);
        gl_FragColor = vec4(col, 1.0);
      }`,
  })
);
sky.renderOrder = -1;
scene.add(sky);
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.5, 2000);



const HOME_POS = new THREE.Vector3(-330, 280, 360);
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
const hemi = new THREE.HemisphereLight(0xdfeeff, 0x4a5a36, 0.85);   // cooler sky fill, less flat
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffe2b0, 2.5);   // warmer, stronger key light
const SUN_OFFSET = new THREE.Vector3(120, 220, 80);   // direction the sun comes from
sun.position.copy(SUN_OFFSET);
scene.add(sun.target);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.radius = 4;          // blur width in shadow-map texels: soft penumbra
sun.shadow.normalBias = 0.02;   // less acne on the blurred edges
Object.assign(sun.shadow.camera, { left: -520, right: 520, top: 520, bottom: -520, near: 10, far: 1400 });
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0005;
scene.add(sun);

// ---------------------------------------------------------------- water caustics
// Tileable light-network pattern (periodic sines only, so it repeats without seams). Drawn additively
// over the water and scrolled in frame(), so the light appears to ripple.
let causticTex = null;
function getCausticTexture() {
  if (causticTex) return causticTex;
  const N = 256;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d');
  const img = g.createImageData(N, N);
  const TAU = Math.PI * 2;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      const a = 0.5 + 0.5 * Math.sin(TAU * (4 * u + 0.4 * Math.sin(TAU * 3 * v)));
      const b = 0.5 + 0.5 * Math.sin(TAU * (5 * v + 0.4 * Math.sin(TAU * 4 * u)));
      const k = Math.pow(a * b, 2.5);                 // bright thin lines where the two waves overlap
      const p = (y * N + x) * 4;
      img.data[p] = 255; img.data[p + 1] = 245; img.data[p + 2] = 210;
      img.data[p + 3] = Math.round(255 * Math.min(1, k * 1.4));
    }
  }
  g.putImageData(img, 0, 0);
  causticTex = new THREE.CanvasTexture(c);
  causticTex.wrapS = causticTex.wrapT = THREE.RepeatWrapping;
  causticTex.repeat.set(2, 2);
  return causticTex;
}

// ---------------------------------------------------------------- subsurface scattering (cheap, no extra pass)
// Light passes softly around the terminator, and light arriving from behind a surface (through leaves,
// petals, skin) picks up a tint. Only the materials passed through withSSS get this; the rest of the scene is unchanged.
const SSS_CHUNK = `
uniform float uSSSWrap;
uniform vec3 uSSSColor;
uniform float uSSSStrength;
` + THREE.ShaderChunk.lights_physical_pars_fragment
  .replace(
    'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );',
    'float ndlRaw = dot( geometryNormal, directLight.direction );\n\tfloat dotNL = saturate( ( ndlRaw + uSSSWrap ) / ( 1.0 + uSSSWrap ) );'
  )
  .replace(
    'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
    'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );\n\treflectedLight.directDiffuse += directLight.color * uSSSColor * uSSSStrength * saturate( -ndlRaw ) * BRDF_Lambert( material.diffuseColor );'
  );
function withSSS(mat, { color = '#ffffff', strength = 0.4, wrap = 0.3 } = {}) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSSSColor = { value: new THREE.Color(color) };
    shader.uniforms.uSSSStrength = { value: strength };
    shader.uniforms.uSSSWrap = { value: wrap };
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_pars_fragment>', SSS_CHUNK);
  };
  mat.customProgramCacheKey = () => `sss-${color}-${strength}-${wrap}`;
  return mat;
}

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

function canvasTexture(w, h, draw, noise = null) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  if (noise) applyNoise(c, noise);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

// ---- surface textures (photo-based: brick, cream concrete, paving, lawn, asphalt)
const choose = (arr) => arr[Math.floor(Math.random() * arr.length)];
function cloneTex(t, rx, ry) {
  const c = t.clone();
  c.wrapS = c.wrapT = THREE.RepeatWrapping;
  c.repeat.set(rx, ry);
  c.needsUpdate = true;
  if (t.userData.normal) c.userData.normal = cloneTex(t.userData.normal, rx, ry);
  if (t.userData.rough) c.userData.rough = cloneTex(t.userData.rough, rx, ry);
  return c;
}
// normal maps: baked from a texture's luminance and stored on t.userData.normal
function normalTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
function attachNormal(t, opts) {
  t.userData.normal = normalTexture(normalFromCanvas(t.image, opts));
  return t;
}
// roughness maps: green channel scales the material roughness (NoColorSpace: data, not colour)
function attachRough(t, opts) {
  const tex = normalTexture(roughnessFromCanvas(t.image, opts));
  t.userData.rough = tex;
  return t;
}
const nmap = (t) => t.userData.normal ?? null;
const rmap = (t) => t.userData.rough ?? null;
// standard material with the texture's own normal map (same repeat as its colour map)
function newSurface(map, roughness, extra = {}) {
  return new THREE.MeshStandardMaterial({ map, normalMap: nmap(map), roughnessMap: rmap(map), roughness, ...extra });
}
function paveTexture() {
  const t = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#d3c5b4'; g.fillRect(0, 0, 256, 256);            // mortar
    const bw = 32, bh = 12;
    for (let row = 0, y = 0; y < 256; row++, y += bh) {
      const off = row % 2 ? bw / 2 : 0;
      for (let x = -off; x < 256; x += bw) {
        g.fillStyle = choose(['#b5654b', '#a85a42', '#c07054', '#9e5140', '#b96048']);
        g.fillRect(x + 1, y + 1, bw - 2, bh - 2);
      }
    }
  }, { amount: 0.14, period: 4, seed: 11, tint: [30, 12, 0], tintAmount: 0.3 });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
function asphaltTexture() {
  const t = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#4a4e55'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 3000; i++) {
      g.fillStyle = choose(['#3b3f45', '#5a5f66', '#44484f']);
      g.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 2, 1 + Math.random() * 2);
    }
    // imperfections: oily stains and patched spots (drawn wrapped, so the tile still repeats seamlessly)
    for (let i = 0; i < 40; i++) {
      const x = Math.random() * 256, y = Math.random() * 256;
      const rx = 3 + Math.random() * 10, ry = 2 + Math.random() * 6, rot = Math.random() * 3;
      g.fillStyle = Math.random() < 0.5 ? 'rgba(20,22,26,0.12)' : 'rgba(110,104,96,0.10)';
      for (const dx of [-256, 0, 256]) for (const dy of [-256, 0, 256]) {
        g.beginPath(); g.ellipse(x + dx, y + dy, rx, ry, rot, 0, Math.PI * 2); g.fill();
      }
    }
    // hairline cracks
    g.strokeStyle = 'rgba(18,18,20,0.35)'; g.lineWidth = 1;
    for (let i = 0; i < 10; i++) {
      let x = 20 + Math.random() * 216, y = 20 + Math.random() * 216;
      g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 8; k++) { x += (Math.random() - 0.5) * 10; y += Math.random() * 4; g.lineTo(x, y); }
      g.stroke();
    }
  }, { amount: 0.18, period: 8, octaves: 5, seed: 23 });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
function lawnTexture() {
  const t = canvasTexture(512, 512, (g) => {
    g.fillStyle = '#6f9d4a'; g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 6000; i++) {
      g.fillStyle = choose(['#5d8c3d', '#83ad58', '#6a9746', '#91b865']);
      g.fillRect(Math.random() * 512, Math.random() * 512, 2 + Math.random() * 3, 2 + Math.random() * 3);
    }
    for (let x = 0; x < 512; x += 64) { g.fillStyle = 'rgba(255,255,255,0.05)'; g.fillRect(x, 0, 32, 512); }   // mowing stripes
    for (let i = 0; i < 25; i++) {                                                                          // dry patches
      g.fillStyle = 'rgba(170,150,95,0.18)';
      g.beginPath(); g.arc(Math.random() * 512, Math.random() * 512, 12 + Math.random() * 28, 0, Math.PI * 2); g.fill();
    }
  }, { amount: 0.16, period: 4, seed: 37, tint: [40, 25, -10], tintAmount: 0.3 });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
// real campus photos (crops from scripts/make-photo-textures.mjs); fall back to a flat colour
const texLoader = new THREE.TextureLoader();
function loadPhoto(name, fallbackColor, noise = null, normal = null, rough = null) {
  // placeholder flat normal (points straight up) until the photo has loaded
  const flat = document.createElement('canvas');
  flat.width = flat.height = 1;
  flat.getContext('2d').fillStyle = 'rgb(128,128,255)';
  flat.getContext('2d').fillRect(0, 0, 1, 1);
  const nt = normalTexture(flat);
  const white = document.createElement('canvas');
  white.width = white.height = 1;
  white.getContext('2d').fillStyle = '#ffffff';
  white.getContext('2d').fillRect(0, 0, 1, 1);
  const rt = normalTexture(white);
  const t = texLoader.load(`/photos/${name}.jpg`, (loaded) => {
    // work on a canvas copy so the photo can be altered: clones share the source, so they update too
    const c = document.createElement('canvas');
    c.width = loaded.image.width; c.height = loaded.image.height;
    c.getContext('2d').drawImage(loaded.image, 0, 0);
    if (noise) {
      applyNoise(c, noise);
      loaded.source.data = c;
      loaded.image = c;
      loaded.needsUpdate = true;
    }
    if (normal) {
      nt.source.data = normalFromCanvas(c, normal);
      nt.needsUpdate = true;
    }
    if (rough) {
      rt.source.data = roughnessFromCanvas(c, rough);
      rt.needsUpdate = true;
    }
  }, undefined, () => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = fallbackColor;
    g.fillRect(0, 0, 64, 64);
    t.image = c;
    t.needsUpdate = true;
  });
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  t.userData.normal = nt;
  t.userData.rough = rt;
  return t;
}
const photoWall = (name) => new THREE.MeshStandardMaterial({ map: loadPhoto(name, '#a9583f'), roughness: 0.85 });
const paveBase = loadPhoto('path', '#b5654b', { amount: 0.12, period: 4, seed: 41, tint: [25, 10, 0], tintAmount: 0.3 }, { strength: 4, invert: true }, { min: 0.7, max: 1, seed: 61 });
const asphaltBase = attachRough(attachNormal(asphaltTexture(), { strength: 3 }), { min: 0.8, max: 1, period: 8, seed: 71 });
const lawnBase = loadPhoto('lawn', '#6f9d4a', { amount: 0.14, period: 6, seed: 53, tint: [35, 20, -8], tintAmount: 0.3 }, { strength: 3 }, { min: 0.85, max: 1, period: 6, seed: 67 });
// brick-paved footpath / plaza area on the ground
function pavedArea(cx, cz, w, d, y) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
    newSurface(cloneTex(paveBase, Math.max(1, w / 3), Math.max(1, d / 3)), 0.9)
  );
  m.position.set(cx, y, cz);
  m.receiveShadow = true;
  scene.add(m);
}
// topiary: rows of rounded shrubs around lawns (as in the photos)
const hedgeMat = withSSS(new THREE.MeshStandardMaterial({ color: '#2f6b2a', roughness: 1, flatShading: true }), { color: '#8fd06a', strength: 0.45 });
const hedgeGeo = new THREE.IcosahedronGeometry(0.85, 1);
function hedgeRect(cx, cz, w, d) {
  const ix = w / 2 - 1.5, iz = d / 2 - 1.5, step = 2.6;
  const pts = [];
  for (let x = -ix; x <= ix + 0.01; x += step) { pts.push([cx + x, cz - iz], [cx + x, cz + iz]); }
  for (let z = -iz + step; z < iz; z += step) { pts.push([cx - ix, cz + z], [cx + ix, cz + z]); }
  const inst = new THREE.InstancedMesh(hedgeGeo, hedgeMat, pts.length);
  const m = new THREE.Matrix4();
  pts.forEach(([x, z], i) => {
    m.makeTranslation(x, 0.7, z);
    inst.setMatrixAt(i, m);
    circles.push({ x, z, r: 0.85 });
  });
  inst.castShadow = true; inst.receiveShadow = true;
  scene.add(inst);
}
// lumpy canopy (deterministic, so no cracks between vertices)
function lumpy(geo) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const f = 1 + 0.12 * Math.sin(x * 2.1 + z * 1.3) * Math.cos(y * 1.7);
    pos.setXYZ(i, x * f, y * f, z * f);
  }
  geo.computeVertexNormals();
  return geo;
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
const groundMat = newSurface(cloneTex(lawnBase, 110, 110), 1, { color: '#ffffff' });
// the amphitheatre is sunk below the lawn, so the lawn has a hole there
const AMPHI_R = 21.6;     // outer radius of the seating
const AMPHI_FLOOR = -1.55; // arena floor, below ground level
{
  const amphiB = BUILDINGS.find((b) => b.kind === 'amphi');
  const shape = new THREE.Shape();
  shape.moveTo(-550, -550); shape.lineTo(550, -550); shape.lineTo(550, 550); shape.lineTo(-550, 550); shape.closePath();
  if (amphiB) {
    const hole = new THREE.Path();
    hole.absarc(amphiB.cx, -amphiB.cz, AMPHI_R, 0, Math.PI * 2, true);   // shape y = -world z
    shape.holes.push(hole);
  }
  const geo = new THREE.ShapeGeometry(shape, 24);
  const pos = geo.attributes.position, uv = geo.attributes.uv;
  // same 0..1 texture mapping as the old 1100 m plane, so the lawn texture does not change
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + 550) / 1100, (pos.getY(i) + 550) / 1100);
  geo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(geo, groundMat);
  ground.receiveShadow = true;
  scene.add(ground);
}

// ---------------------------------------------------------------- roads
const roadMat = new THREE.MeshStandardMaterial({ color: '#3b3f45', roughness: 0.95 });
function roadBox(x1, z1, x2, z2, width = 7) {
  const cx = (x1 + x2) / 2, cz = (z1 + z2) / 2;
  const w = Math.abs(x2 - x1) || width;
  const d = Math.abs(z2 - z1) || width;
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.12, d),
    newSurface(cloneTex(asphaltBase, Math.max(1, w / 12), Math.max(1, d / 12)), 0.95));
  m.position.set(cx, 0.06, cz);
  m.receiveShadow = true;
  scene.add(m);
}
// road and footpath surfaces follow the OSM polylines (one box per segment)
const roadSurface = newSurface(asphaltBase, 0.95);
const pathSurface = newSurface(paveBase, 0.9);
function segmentMesh(a, b, width, y, material) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.01) return;
  const m = new THREE.Mesh(new THREE.BoxGeometry(len, 0.12, width), material);   // exact length: no overhang at bends
  m.position.set((a.x + b.x) / 2, y, (a.z + b.z) / 2);
  m.rotation.y = -Math.atan2(dz, dx);   // box runs along +x; rotate it onto the segment
  m.receiveShadow = true;
  scene.add(m);
}
for (const r of ROADS) for (let i = 0; i + 1 < r.pts.length; i++) {
  if (r.cls === 'road') segmentMesh(r.pts[i], r.pts[i + 1], r.width, 0.06, roadSurface);
  else segmentMesh(r.pts[i], r.pts[i + 1], r.width, 0.045, pathSurface);
}
// round joint at every bend, so the outer corner of the trimmed segments is filled
{
  const joints = { road: [], path: [] };
  for (const r of ROADS) {
    const y = r.cls === 'road' ? 0.06 : 0.045;
    for (let i = 1; i + 1 < r.pts.length; i++) {
      const p = r.pts[i];
      joints[r.cls === 'road' ? 'road' : 'path'].push(
        new THREE.CircleGeometry(r.width / 2, 16).rotateX(-Math.PI / 2).translate(p.x, y + 0.061, p.z));   // top of the 0.12 m segment slab
    }
  }
  for (const [key, mat] of [['road', roadSurface], ['path', pathSurface]]) {
    if (!joints[key].length) continue;
    const m = new THREE.Mesh(mergeGeometries(joints[key]), mat);
    m.receiveShadow = true;
    scene.add(m);
  }
}
// concrete kerbs along both edges of every vehicle road, merged into one mesh
{
  const kerbParts = [];
  for (const r of ROADS) {
    if (r.cls !== 'road') continue;
    for (let i = 0; i + 1 < r.pts.length; i++) {
      const a = r.pts[i], b = r.pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      const ang = -Math.atan2(dz, dx);
      const nx = -dz / len, nz = dx / len;          // unit normal to the segment
      for (const side of [-1, 1]) {
        const off = r.width / 2 + 0.25;
        const g = new THREE.BoxGeometry(len + 0.3, 0.22, 0.5);   // small overlap closes the gap at bends
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3((a.x + b.x) / 2 + nx * off * side, 0.11, (a.z + b.z) / 2 + nz * off * side),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ang),
          new THREE.Vector3(1, 1, 1));
        g.applyMatrix4(m);
        kerbParts.push(g.toNonIndexed());
      }
    }
  }
  if (kerbParts.length) {
    const kerbMesh = new THREE.Mesh(
      mergeGeometries(kerbParts),
      new THREE.MeshStandardMaterial({ color: '#c9c6bd', roughness: 0.9 }));
    kerbMesh.castShadow = kerbMesh.receiveShadow = true;
    scene.add(kerbMesh);
  }
}

// ---------------------------------------------------------------- building facades
// Red brick + white concrete, as in the AKGEC campus photos.
const BRICK = '#b5583f';
const TYPE_COLORS = {
  Academic: BRICK, Administration: BRICK, Hostel: '#a9523a', Food: BRICK,
  Event: BRICK, Facility: BRICK, Entrance: '#c9b38a', Staff: BRICK,
  Sports: '#c9c3b5', Plaza: '#d9d2c2', 'Green space': '#7fb861', Parking: '#50545a',
};

const BRICKS = ['#a3482f', '#b5593b', '#98402b', '#bd6441', '#a94d33', '#c2684a'];
const CREAM = '#d9d0bd';
// One tile = 4 m wide x one floor. Brick courses, cream slab band, deep window recesses,
// cream surrounds and louvred (vertical fin) screens, as in the campus photos.
function facadeTextures(wall, style = 'brick') {
  const S = 512;
  const wins = [0, 1, 2, 3].map((i) => ({ x: i * 128 + 36, y: 110, w: 56, h: 300 }));
  const day = canvasTexture(S, S, (g) => {
    if (style === 'concrete') {
      g.fillStyle = CREAM; g.fillRect(0, 0, S, S);
      g.fillStyle = '#c4baa4';
      for (let x = 0; x < S; x += 64) g.fillRect(x, 0, 3, S);      // panel joints
    } else {
      // exposed red brick (as on the campus), darker mortar, varied brick tones
      g.fillStyle = '#8c7f72'; g.fillRect(0, 0, S, S);
      const bw = 34, bh = 12;
      for (let row = 0, y = 0; y < S; row++, y += bh) {
        const off = row % 2 ? bw / 2 : 0;
        for (let x = -off; x < S; x += bw) {
          g.fillStyle = choose(BRICKS);
          g.fillRect(x + 1, y + 1, bw - 2, bh - 2);
          g.fillStyle = 'rgba(255,255,255,0.10)';
          g.fillRect(x + 1, y + 1, bw - 2, 1);                     // lit top edge
          g.fillStyle = 'rgba(0,0,0,0.12)';
          g.fillRect(x + 1, y + bh - 2, bw - 2, 1);                // shaded bottom edge
        }
      }
    }
    // slab band between floors (thin, so the brick stays exposed)
    g.fillStyle = style === 'concrete' ? CREAM : '#b9b1a0'; g.fillRect(0, S - (style === 'concrete' ? 22 : 12), S, style === 'concrete' ? 22 : 12);
    const frame = style === 'concrete' ? CREAM : '#4d525a';   // window surround
    const fm = style === 'concrete' ? 8 : 3;
    for (const w of wins) {
      g.fillStyle = frame; g.fillRect(w.x - fm, w.y - fm, w.w + fm * 2, w.h + fm * 2);
      g.fillStyle = '#343942'; g.fillRect(w.x, w.y, w.w, w.h);                  // dark recess
      g.fillStyle = '#7d848c';
      for (let x = w.x + 5; x < w.x + w.w - 3; x += 9) g.fillRect(x, w.y, 3, w.h);  // louvre fins
      g.fillStyle = frame; g.fillRect(w.x - fm, w.y + w.h + fm, w.w + fm * 2, 8);   // sill
    }
  });
  const emissive = canvasTexture(S, S, (g) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, S, S);
    for (const w of wins) {
      if (Math.random() < 0.4) {
        g.fillStyle = Math.random() < 0.7 ? '#ffd98a' : '#ffb84d';
        g.fillRect(w.x, w.y, w.w, w.h);
      }
    }
  }, { amount: 0.08, period: 8, octaves: 5, seed: 5, persistence: 0.55 });
  attachNormal(day, { strength: style === 'concrete' ? 1.5 : 4 });
  attachRough(day, { min: 0.7, max: 1, seed: 79 });
  return { day, emissive };
}

function facadeMaterial(tex, len, h, floors) {
  const map = tex.day.clone();
  const emissiveMap = tex.emissive.clone();
  const normalMap = tex.day.userData.normal.clone();
  const roughnessMap = tex.day.userData.rough.clone();
  for (const t of [map, emissiveMap, normalMap, roughnessMap]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    // one texture tile = one storey, so every window row and slab line sits on a real floor
    const rows = floors ?? Math.max(1, Math.round(h / 3.6));
    t.repeat.set(Math.max(1, Math.round(len / 4)), rows);
    t.needsUpdate = true;
  }
  const m = new THREE.MeshStandardMaterial({
    map, emissiveMap, normalMap, roughnessMap, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0,
    roughness: 0.8, metalness: 0.02,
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
      newSurface(cloneTex(paveBase, 5, 5), 0.9)
    );
    mesh.position.set(cx, 0.05, cz);
    mesh.receiveShadow = true;
    // fountain
    const basin = box(12, 0.8, 12, 0, { color: '#bfc7cc' });
    basin.geometry.dispose(); basin.geometry = new THREE.CylinderGeometry(6, 6, 0.8, 32);
    basin.position.set(cx, 0.4, cz); scene.add(basin);
    // planar reflection of the sky and the trees around the basin
    const mirror = new Reflector(new THREE.CircleGeometry(5.4, 32), {
      clipBias: 0.003, textureWidth: 512, textureHeight: 512, color: 0x6fb8d8,
    });
    mirror.rotation.x = -Math.PI / 2;
    mirror.position.set(cx, 0.8, cz); scene.add(mirror);
    // caustic light on the water surface (additive, scrolled each frame)
    const causticMat = new THREE.MeshBasicMaterial({
      map: getCausticTexture(), transparent: true, opacity: 0.85, depthWrite: false,
      blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const caustic = new THREE.Mesh(new THREE.CircleGeometry(5.4, 32).rotateX(-Math.PI / 2), causticMat);
    caustic.position.set(cx, 0.81, cz); scene.add(caustic);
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
    const tex = attachRough(attachNormal(zoneTexture(w, d, drawLawn), { strength: 2 }), { min: 0.85, max: 1, seed: 73 });
    if (b.poly) {
      // real grass outline (OSM): shape in the ground plane, texture mapped over its bounding box
      const shape = new THREE.Shape(b.poly.map(([x, z]) => new THREE.Vector2(x, -z)));
      const geo = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2);
      const x0 = cx - w / 2, z1 = cz + d / 2;
      const pos = geo.attributes.position, uv = geo.attributes.uv;
      for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) - x0) / w, (z1 - pos.getZ(i)) / d);
      uv.needsUpdate = true;
      mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, normalMap: nmap(tex), roughness: 1 }));
      mesh.position.set(0, 0.06, 0);
    } else {
      mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
        new THREE.MeshStandardMaterial({ map: tex, normalMap: nmap(tex), roughness: 1 })
      );
      mesh.position.set(cx, 0.06, cz);
      hedgeRect(cx, cz, w, d);
    }
    addBench(cx - 14, cz, Math.PI / 2);
    addBench(cx + 14, cz, Math.PI / 2);
    addBench(cx, cz - 12, 0);
    addBench(cx, cz + 12, 0);
  } else if (b.kind === 'gate') {
    // Main gate, modelled on the entrance: brick piers and low walls, a flat steel canopy on
    // brick columns, flagpoles and a guard hut. Built across the road (b.ax, b.az).
    const ax = b.ax, az = b.az;
    const ux = az, uz = -ax;                 // along the road, into the campus
    const ang = Math.atan2(-az, ax);         // rotation that lines a box's x-axis up with 'across'
    const place = (across, along, y, wAcross, h, wAlong, color, rotX = 0) => {
      const m = box(wAcross, h, wAlong, color);
      m.position.set(cx + ax * across + ux * along, y, cz + az * across + uz * along);
      m.rotation.set(rotX, ang, 0);
      scene.add(m);
      return m;
    };
    const BRICK_GATE = 0xb5583f, CREAM_GATE = 0xe6dccb, STEEL_GATE = 0xc3cad0;
    for (const s of [-1, 1]) {
      place(s * 16.5, 0, 3.5, 2.6, 7, 2.6, BRICK_GATE);            // gate pier
      place(s * 16.5, 0, 7.1, 3.0, 0.4, 3.0, CREAM_GATE);          // pier cap
      place(s * 26, 0, 0.9, 16, 1.8, 0.5, BRICK_GATE);             // low boundary wall
      for (const a of [18, 26, 34]) place(s * a, 0, 1.9, 0.8, 0.3, 0.8, CREAM_GATE); // wall posts
    }
    place(0, 0, 8.4, 38, 0.4, 9, STEEL_GATE);                       // flat canopy
    for (const a of [-15, -9, -3, 3, 9, 15]) for (const l of [-3.5, 3.5])
      place(a, l, 4.0, 0.8, 8.0, 0.8, BRICK_GATE);                  // canopy columns
    place(-24, 7, 1.4, 3.2, 2.8, 2.8, BRICK_GATE);                  // guard hut
    place(-24, 7, 2.95, 3.6, 0.3, 3.4, CREAM_GATE);                 // hut roof
    for (const a of [-22, 22]) {                                    // flagpoles
      place(a, -6, 7, 0.25, 14, 0.25, 0xdddddd);
      place(a, -6 + 1.6, 13.2, 2.4, 0.5, 0.06, 0xff9933);
      place(a, -6 + 1.6, 12.7, 2.4, 0.5, 0.06, 0xffffff);
      place(a, -6 + 1.6, 12.2, 2.4, 0.5, 0.06, 0x138808);
    }
    mesh = box(38, 0.1, 9, 0x000000, { transparent: true, opacity: 0 });
    mesh.rotation.y = ang;
    mesh.position.set(cx, 0.05, cz);
  }
  if (mesh) {
    mesh.userData.building = b;
    scene.add(mesh);
    pick.push(mesh);
  }
}


// ---- roof details (Level 3): solar panels (college booklet: on academic complexes and hostels),
// and the water tank on the Water Tank block (OSM: storage_tank).
const solarMat = new THREE.MeshStandardMaterial({ color: '#23406e', roughness: 0.35, metalness: 0.45 });
const tankMat = new THREE.MeshStandardMaterial({ color: '#c9ced6', roughness: 0.6, metalness: 0.2 });
const SOLAR_TYPES = new Set(['Academic', 'Hostel']);

// parapet: a low wall along the roof edge (visible on the campus photos), per outline edge
const parapetMat = new THREE.MeshStandardMaterial({ color: '#cfc6b2', roughness: 0.9 });
function addParapet(b, top) {
  let ring = b.poly ?? footprintPolygon(b);
  if (!ring) {
    const x0 = b.cx - b.w / 2, x1 = b.cx + b.w / 2, z0 = b.cz - b.d / 2, z1 = b.cz + b.d / 2;
    ring = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  }
  const H = 0.9, T = 0.35, edges = [];
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
    const L = Math.hypot(bx - ax, bz - az);
    if (L < 0.5) continue;
    edges.push({ mx: (ax + bx) / 2, mz: (az + bz) / 2, L, theta: Math.atan2(-(bz - az), bx - ax) });
  }
  if (!edges.length) return;
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, H, T), parapetMat, edges.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
  edges.forEach((e, i) => {
    q.setFromEuler(new THREE.Euler(0, e.theta, 0));
    sc.set(e.L, 1, 1);
    m.compose(new THREE.Vector3(e.mx, top + H / 2, e.mz), q, sc);
    inst.setMatrixAt(i, m);
  });
  inst.castShadow = true; inst.receiveShadow = true;
  scene.add(inst);
}
function addRoofDetails(b, top) {
  if (b.kind !== 'building') return;
  if (b.id === 'water-tank') {
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 3.2, 20), tankMat);
    tank.position.set(b.cx, top + 1.6, b.cz);   // base on the roof
    tank.castShadow = true;
    scene.add(tank);
    return;
  }
  if (!SOLAR_TYPES.has(b.type)) return;
  addParapet(b, top);
  // panel grid over the real footprint, keeping 2.5 m from the edge
  const rects = footprintRects(b);
  const inside = (x, z) => rects.some((r) => x > r.minX + 2.5 && x < r.maxX - 2.5 && z > r.minZ + 2.5 && z < r.maxZ - 2.5);
  const spots = [];
  const x0 = Math.min(...rects.map((r) => r.minX)), x1 = Math.max(...rects.map((r) => r.maxX));
  const z0 = Math.min(...rects.map((r) => r.minZ)), z1 = Math.max(...rects.map((r) => r.maxZ));
  for (let x = x0 + 2.5; x < x1 - 2.5; x += 2.4) {
    for (let z = z0 + 2.5; z < z1 - 2.5; z += 2.0) {
      if (inside(x, z)) spots.push([x, z]);
    }
  }
  if (!spots.length) return;
  const geo = new THREE.BoxGeometry(1.8, 0.08, 1.0);
  const inst = new THREE.InstancedMesh(geo, solarMat, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.28, 0, 0));
  spots.forEach(([x, z], i) => {
    m.compose(new THREE.Vector3(x, top + 0.7, z), q, new THREE.Vector3(1, 1, 1));
    inst.setMatrixAt(i, m);
  });
  inst.castShadow = true;
  scene.add(inst);
}

// photo walls: one photo spans the whole facade (u across the footprint, v up the height),
// instead of the default world-unit UVs that repeat the photo every metre
function remapFacadeUV(geo) {
  const P = geo.attributes.position, U = geo.attributes.uv;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < P.count; i++) {
    x0 = Math.min(x0, P.getX(i)); x1 = Math.max(x1, P.getX(i));
    z0 = Math.min(z0, P.getZ(i)); z1 = Math.max(z1, P.getZ(i));
    y0 = Math.min(y0, P.getY(i)); y1 = Math.max(y1, P.getY(i));
  }
  const sx = (x1 - x0) + (z1 - z0) || 1, sy = (y1 - y0) || 1;
  for (let i = 0; i < P.count; i++) {
    U.setXY(i, ((P.getX(i) - x0) + (P.getZ(i) - z0)) / sx, (P.getY(i) - y0) / sy);
  }
  U.needsUpdate = true;
}

// CS-IT style facade, from its photo: a cream string band and a row of balconies with black
// railings at each floor line, along every edge of the outline. Merged into one mesh.
function addStackedBalconies(b, floors, h) {
  const ring = footprintPolygon(b);
  const cx = ring.reduce((t, p) => t + p[0], 0) / ring.length;
  const cz = ring.reduce((t, p) => t + p[1], 0) / ring.length;
  const slabs = [], rails = [], bands = [];
  const boxAt = (w, hh, d, x, y, z, ang) => {
    const g = new THREE.BoxGeometry(w, hh, d);
    g.rotateY(ang);
    g.translate(x, y, z);
    return g;
  };
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    if (L < 2) continue;
    // outward normal: the perpendicular that points away from the centroid
    let nx = -dz / L, nz = dx / L;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    if ((mx - cx) * nx + (mz - cz) * nz < 0) { nx = -nx; nz = -nz; }
    const ang = Math.atan2(-dz, dx);
    // string band at every floor line, running the full edge
    for (let f = 1; f < floors; f++) {
      bands.push(boxAt(L, 0.45, 0.5, mx + nx * 0.25, f * 3.6, mz + nz * 0.25, ang));
    }
    // balconies: one bay per 4 m, at each floor line above the ground floor
    const bays = Math.max(1, Math.floor(L / 4));
    for (let k = 0; k < bays; k++) {
      const t = (k + 0.5) / bays;
      const px = ax + dx * t, pz = az + dz * t;
      const bw = (L / bays) * 0.8;
      for (let f = 1; f < floors; f++) {
        slabs.push(boxAt(bw, 0.25, 1.4, px + nx * 0.7, f * 3.6, pz + nz * 0.7, ang));
        rails.push(boxAt(bw, 0.9, 0.06, px + nx * 1.35, f * 3.6 + 0.6, pz + nz * 1.35, ang));
      }
    }
  }
  const cream = new THREE.MeshStandardMaterial({ color: '#e6dcc6', roughness: 0.7 });
  const iron = new THREE.MeshStandardMaterial({ color: '#1f2226', roughness: 0.6, metalness: 0.4 });
  const add = (geos, mat) => {
    if (!geos.length) return;
    const m = new THREE.Mesh(mergeGeometries(geos), mat);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
  };
  add(bands, cream);
  add(slabs, cream);
  add(rails, iron);
}

// Main Block (Administration) facade, from its photo: a grey concrete frame with floor bands
// and vertical piers along every edge of the outline. Merged into one mesh.
function addConcreteFrame(b, floors, h) {
  const ring = footprintPolygon(b);
  const cx = ring.reduce((t, p) => t + p[0], 0) / ring.length;
  const cz = ring.reduce((t, p) => t + p[1], 0) / ring.length;
  const bands = [], piers = [];
  const boxAt = (w, hh, d, x, y, z, ang) => {
    const g = new THREE.BoxGeometry(w, hh, d);
    g.rotateY(ang);
    g.translate(x, y, z);
    return g;
  };
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    if (L < 2) continue;
    let nx = -dz / L, nz = dx / L;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    if ((mx - cx) * nx + (mz - cz) * nz < 0) { nx = -nx; nz = -nz; }
    const ang = Math.atan2(-dz, dx);
    for (let f = 1; f <= floors; f++) {
      bands.push(boxAt(L, 0.35, 0.6, mx + nx * 0.2, f * (h / floors), mz + nz * 0.2, ang));
    }
    const n = Math.max(1, Math.floor(L / 5));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      piers.push(boxAt(0.6, h, 0.7, ax + dx * t + nx * 0.35, h / 2, az + dz * t + nz * 0.35, ang));
    }
  }
  const concrete = new THREE.MeshStandardMaterial({ color: '#8e9091', roughness: 0.9 });
  for (const geos of [bands, piers]) {
    if (!geos.length) continue;
    const m = new THREE.Mesh(mergeGeometries(geos), concrete);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
  }
}

// Central Library entry on the Main Block, from the sideview photo: a projecting concrete canopy,
// an arched dark doorway and steps. Placed on the front facade (the flagpole-lawn side).
function addLibraryEntry(b, ring) {
  const cx = ring.reduce((t, p) => t + p[0], 0) / ring.length;
  const cz = ring.reduce((t, p) => t + p[1], 0) / ring.length;
  let best = null, bestDot = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    if (L < 6) continue;
    let nx = -dz / L, nz = dx / L;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    if ((mx - cx) * nx + (mz - cz) * nz < 0) { nx = -nx; nz = -nz; }
    // front: the facade facing the flagpole lawn, i.e. perpendicular to the line from the Amphitheatre to the Main Gate (photo 142349)
    const dot = nx * -0.139 + nz * -0.991;
    if (dot > bestDot) { bestDot = dot; best = { mx, mz, nx, nz, dx, dz, L }; }
  }
  if (!best) return;
  const { mx, mz, nx, nz, dx, dz, L } = best;
  const ang = Math.atan2(-dz, dx);
  const concrete = new THREE.MeshStandardMaterial({ color: '#8e9091', roughness: 0.9 });
  const dark = new THREE.MeshStandardMaterial({ color: '#2a2622', roughness: 0.6 });
  const brick = new THREE.MeshStandardMaterial({ color: '#8a3d2b', roughness: 0.85 });
  const place = (geo, x, y, z, mat) => {
    geo.rotateY(ang);
    geo.translate(x, y, z);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
  };
  // canopy: a slab over the entry, 3 m out from the facade
  place(new THREE.BoxGeometry(7, 0.4, 3), mx + nx * 1.5, 3.6, mz + nz * 1.5, concrete);
  // brick surround with a dark arched doorway (a box and a half-cylinder top)
  place(new THREE.BoxGeometry(4.2, 3.2, 0.5), mx + nx * 0.25, 1.6, mz + nz * 0.25, brick);
  place(new THREE.BoxGeometry(2.6, 2.4, 0.3), mx + nx * 0.5, 1.2, mz + nz * 0.5, dark);
  const arch = new THREE.CylinderGeometry(1.3, 1.3, 0.3, 12, 1, false, 0, Math.PI).rotateX(Math.PI / 2);
  place(arch, mx + nx * 0.5, 2.4, mz + nz * 0.5, dark);
  // steps up to the entry
  for (let k = 0; k < 3; k++) {
    place(new THREE.BoxGeometry(4.2, 0.2, 0.6), mx + nx * (1.2 + 0.6 * k), 0.1 + 0.2 * k, mz + nz * (1.2 + 0.6 * k), concrete);
  }
}

// Civil Lawn, from its photo: a brick footpath across the lawn and benches beside it
function addCivilLawnDetail(b) {
  const { cx, cz, w, d } = b;
  pavedArea(cx, cz, w * 0.9, 3, 0.07);
  const bench = new THREE.MeshStandardMaterial({ color: '#3b4a5c', roughness: 0.6, metalness: 0.2 });
  const seat = new THREE.MeshStandardMaterial({ color: '#8a7a64', roughness: 0.8 });
  for (const sx of [-0.3, 0.3]) {
    for (const sz of [-1, 1]) {
      const g = new THREE.Group();
      const top = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.08, 0.6), seat);
      top.position.y = 0.45;
      const back = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.5, 0.06), bench);
      back.position.set(0, 0.75, -0.3);
      const legA = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.45, 0.5), bench);
      legA.position.set(-0.9, 0.22, 0);
      const legB = legA.clone();
      legB.position.x = 0.9;
      g.add(top, back, legA, legB);
      g.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
      g.position.set(cx + sx * w, 0, cz + sz * 4);
      scene.add(g);
    }
  }
}

function addBuilding(b) {
  const floors = b.floors ?? Math.max(1, Math.round((b.h ?? 10) / 3.6));
  const h = b.h ?? floors * 3.6;
  addRoofDetails(b, h);
  const color = b.color ?? TYPE_COLORS[b.type] ?? '#e0ddd5';
  const tex = facadeTextures(color, b.facade);
  if (b.shape || b.poly) {
    // U / L / OSM footprints: extrude the outline (same materials as the box version)
    const roofM = new THREE.MeshStandardMaterial({ color: b.roofColor ?? '#7d838b', roughness: 1 });
    const wallM = b.photo ? photoWall(b.photo) : facadeMaterial(tex, 1, h, floors);
    // ExtrudeGeometry UVs: u runs along the outline, v runs up the extrusion depth (= height)
    if (!b.photo) for (const t of [wallM.map, wallM.emissiveMap]) t.repeat.set(1 / 4, floors / h);
    const outline = new THREE.Shape(footprintPolygon(b).map(([x, z]) => new THREE.Vector2(x, -z)));
    const geo = new THREE.ExtrudeGeometry(outline, { depth: h, bevelEnabled: false }).rotateX(-Math.PI / 2);
    if (b.photo) remapFacadeUV(geo);
    const mesh = new THREE.Mesh(geo, [roofM, wallM]);   // groups: 0 = roof, 1 = walls
    if (b.photo === 'cs') addStackedBalconies(b, floors, h);
    if (b.photo === 'admin') addConcreteFrame(b, floors, h);
    if (b.photo === 'admin') addLibraryEntry(b, footprintPolygon(b));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.building = b;
    scene.add(mesh);
    pick.push(mesh);
    if (b.roofShape === 'pyramidal' && b.poly) {
      // pyramid roof: apex above the centroid, one triangle per outline edge
      const ring = footprintPolygon(b);
      const cx = ring.reduce((t, p) => t + p[0], 0) / ring.length;
      const cz = ring.reduce((t, p) => t + p[1], 0) / ring.length;
      const apexY = h + 4.5;
      const pos = [];
      for (let i = 0; i < ring.length; i++) {
        const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
        pos.push(cx, apexY, cz, ax, h, az, bx, h, bz);
      }
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      pg.computeVertexNormals();
      const pm = new THREE.MeshStandardMaterial({
        color: b.roofColor ?? '#7d838b', roughness: 1, side: THREE.DoubleSide,
      });
      const pyramid = new THREE.Mesh(pg, pm);
      pyramid.castShadow = pyramid.receiveShadow = true;
      scene.add(pyramid);
    }
    b.top = h;
    return;
  }
  const geo = new THREE.BoxGeometry(b.w, h, b.d);
  geo.translate(0, h / 2, 0);
  const side = (len) => (b.photo ? photoWall(b.photo) : facadeMaterial(tex, len, h, floors));
  const roof = new THREE.MeshStandardMaterial({ color: b.roofColor ?? '#7d838b', roughness: 1 });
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
  const tex = facadeTextures(TYPE_COLORS[b.type] ?? BRICK, b.facade);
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
  const wall = b.photo ? photoWall(b.photo) : facadeMaterial(tex, 1, h, floors);
  if (!b.photo) for (const t of [wall.map, wall.emissiveMap]) t.repeat.set(1 / 4, floors / h);   // one storey per tile
  if (b.photo) remapFacadeUV(geo);
  const roof = new THREE.MeshStandardMaterial({ color: b.roofColor ?? '#7d838b', roughness: 1 });
  // ExtrudeGeometry groups: 0 = caps (roof), 1 = sides (facade)
  const mesh = new THREE.Mesh(geo, [roof, wall]);
  // cream floor bands that project past the facade, as in the photo: one at each floor line and on the roof edge
  const cream = new THREE.MeshStandardMaterial({ color: '#e6dcc6', roughness: 0.7 });
  for (let f = 1; f <= floors; f++) {
    const band = new THREE.Shape();
    const Ro = R + 0.9, ri = r - 0.2, n2 = 48;
    for (let i = 0; i <= n2; i++) { const a = (Math.PI * i) / n2; i ? band.lineTo(Ro * Math.cos(a), Ro * Math.sin(a)) : band.moveTo(Ro * Math.cos(a), Ro * Math.sin(a)); }
    for (let i = n2; i >= 0; i--) { const a = (Math.PI * i) / n2; band.lineTo(ri * Math.cos(a), ri * Math.sin(a)); }
    const bg = new THREE.ExtrudeGeometry(band, { depth: 0.35, bevelEnabled: false, curveSegments: n2 }).rotateX(-Math.PI / 2).translate(0, f * 3.6 - 0.2, 0);
    const bm = new THREE.Mesh(bg, cream);
    bm.castShadow = bm.receiveShadow = true;
    mesh.add(bm);
  }
  // white balcony rails on the outer edge of each floor band, and a brick stair tower
  const brick = new THREE.MeshStandardMaterial({ color: '#a4502f', roughness: 0.85 });
  const rail = new THREE.MeshStandardMaterial({ color: '#f2efe8', roughness: 0.5 });
  for (let f = 1; f <= floors; f++) {
    const Ro = R + 0.9, ri = Ro - 0.12, n3 = 48;
    const rs = new THREE.Shape();
    for (let i = 0; i <= n3; i++) { const a = (Math.PI * i) / n3; i ? rs.lineTo(Ro * Math.cos(a), Ro * Math.sin(a)) : rs.moveTo(Ro * Math.cos(a), Ro * Math.sin(a)); }
    for (let i = n3; i >= 0; i--) { const a = (Math.PI * i) / n3; rs.lineTo(ri * Math.cos(a), ri * Math.sin(a)); }
    const rg = new THREE.ExtrudeGeometry(rs, { depth: 0.95, bevelEnabled: false, curveSegments: n3 }).rotateX(-Math.PI / 2).translate(0, f * 3.6 + 0.35, 0);
    mesh.add(new THREE.Mesh(rg, rail));
  }
  const tower = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.7, h + 1.8, 14), brick);
  const ta = Math.PI * 0.14;
  tower.position.set(b.cx - (R + 0.2) * Math.cos(ta), (h + 1.8) / 2, b.cz + (R + 0.2) * Math.sin(ta));
  tower.castShadow = true;
  scene.add(tower);
  // brick base piers with cream caps, under the outer edge
  for (let i = 0; i < 9; i++) {
    const a = (Math.PI * (i + 0.5)) / 9;
    const px = b.cx - (R + 0.7) * Math.cos(a), pz = b.cz + (R + 0.7) * Math.sin(a);
    const pier = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.8, 1.1), brick);
    pier.position.set(px, 0.9, pz);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.25, 1.3), cream);
    cap.position.set(px, 1.92, pz);
    pier.castShadow = cap.castShadow = true;
    scene.add(pier, cap);
  }
  mesh.position.set(b.cx, 0, b.cz);
  mesh.rotation.y = Math.PI;             // open side faces the plaza
  const colMat = new THREE.MeshStandardMaterial({ color: '#e0d6c2', roughness: 0.7 });
  for (let i = 0; i < 9; i++) {
    const a = (Math.PI * (i + 0.5)) / 9;
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, h, 12), colMat);
    col.position.set(b.cx - (R - 0.3) * Math.cos(a), h / 2, b.cz + (R - 0.3) * Math.sin(a));
    col.castShadow = true;
    scene.add(col);
  }
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.userData.building = b;
  scene.add(mesh);
  pick.push(mesh);
  b.top = h;
}

// one seating ring as a flat shape, with an opening (gapAngle +/- gapHalf) for the stairs
function ringWithGap(ri, ro, gapAngle, gapHalf) {
  const a0 = gapAngle + gapHalf, a1 = gapAngle - gapHalf + Math.PI * 2;
  const s = new THREE.Shape();
  s.moveTo(ro * Math.cos(a0), ro * Math.sin(a0));
  s.absarc(0, 0, ro, a0, a1, false);
  s.lineTo(ri * Math.cos(a1), ri * Math.sin(a1));
  s.absarc(0, 0, ri, a1, a0, true);
  s.closePath();
  return s;
}

// amphitheatre: a sunken bowl. The arena floor is below ground; the seating rises outward from it
// to just above the lawn, with a stairway down from the lawn on the stage side.
function addAmphi(b) {
  const concrete = new THREE.MeshStandardMaterial({ color: '#c9c3b5', roughness: 0.9 });
  const seatA = new THREE.MeshStandardMaterial({ color: '#8c4a33', roughness: 0.8 });
  const group = new THREE.Group();
  const STAIR_SIDE = -Math.PI / 2;          // shape angle -pi/2 is world +z: the stairs face +z
  for (let i = 0; i < 5; i++) {
    const ri = 5 + i * 2.6, ro = ri + 2.6;
    const top = AMPHI_FLOOR + 0.36 * (i + 1);   // each row rises above the one in front of it
    const shape = ringWithGap(ri, ro, STAIR_SIDE, 2.2 / ri);   // ~4.4 m wide opening
    const geo = new THREE.ExtrudeGeometry(shape, { depth: top - AMPHI_FLOOR, bevelEnabled: false, curveSegments: 40 })
      .rotateX(-Math.PI / 2).translate(0, AMPHI_FLOOR, 0);
    const step = new THREE.Mesh(geo, [seatA, concrete]);
    step.castShadow = step.receiveShadow = true;
    group.add(step);
  }
  // arena floor, visible through the opening and inside the seating
  const floorGeo = new THREE.CircleGeometry(AMPHI_R, 40).rotateX(-Math.PI / 2).translate(0, AMPHI_FLOOR, 0);
  const floor = new THREE.Mesh(floorGeo, concrete);
  floor.receiveShadow = true;
  group.add(floor);
  // stairs: eight treads, each 0.2 m down, from the lawn (first tread just above it) to the arena floor
  const TREADS = 8, TREAD_D = 2.0, RISE = 0.2;
  for (let k = 0; k < TREADS; k++) {
    const top = 0.05 - RISE * k;
    const zc = AMPHI_R - TREAD_D * (k + 0.5);
    const tread = box(4.4, top - AMPHI_FLOOR, TREAD_D, '#c9c3b5');
    tread.position.set(0, (top + AMPHI_FLOOR) / 2, zc);
    tread.castShadow = tread.receiveShadow = true;
    group.add(tread);
  }
  // stage: a low platform on the arena floor, at the foot of the stairs
  const stage = box(10, 0.4, 5, '#9e9383');
  stage.position.set(0, AMPHI_FLOOR + 0.2, 0);
  group.add(stage);
  // steel truss roof over the stage, as in the photo: arched ribs across the stage, joined by
  // longitudinal purlins, on steel columns at the base of each rib
  const steel = new THREE.MeshStandardMaterial({ color: '#4a5058', metalness: 0.6, roughness: 0.45 });
  const RIB_R = 12.5, RIB_HALF = 11, RIB_TOP = 6.6;          // arch: 22 m span, about 6.6 m high
  const alpha = Math.asin(RIB_HALF / RIB_R), yc = -(RIB_R - RIB_TOP);
  const ribZ = [-7.5, -5, -2.5, 0, 2.5, 5, 7.5];
  const ribPts = (t0, t1) => {
    const pts = [];
    for (let i = 0; i <= 28; i++) {
      const t = t0 + ((t1 - t0) * i) / 28;
      pts.push(new THREE.Vector3(RIB_R * Math.sin(t), yc + RIB_R * Math.cos(t), 0));
    }
    return pts;
  };
  const base = AMPHI_FLOOR + 0.6;                           // rib feet stand 0.6 m above the arena floor
  for (const z of ribZ) {
    const rib = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ribPts(-alpha, alpha)), 40, 0.13, 6, false), steel);
    rib.position.set(0, base, z);
    rib.castShadow = true;
    group.add(rib);
    for (const sx of [-1, 1]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.6, 8), steel);
      col.position.set(sx * RIB_HALF, AMPHI_FLOOR + 0.3, z);
      col.castShadow = true;
      group.add(col);
    }
  }
  // purlins: lines along the stage between the ribs, at the rib height for each x
  for (const x of [-8, -4, 0, 4, 8]) {
    const y = base + yc + Math.sqrt(RIB_R * RIB_R - x * x);
    const purlin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 16), steel);
    purlin.position.set(x, y, 0);
    purlin.castShadow = true;
    group.add(purlin);
  }
  group.position.set(b.cx, 0, b.cz);
  group.traverse((o) => { if (o.isMesh) { o.userData.building = b; pick.push(o); } });
  scene.add(group);
  b.top = 3;
}

// Faith Centre roof, from its photo: a grey conical roof on eight sides, a white eave ring
// and a glass lantern at the top. Sits on the walls at height h.
function addFaithRoof(b, h) {
  // forecourt: stone and white paving around the pavilion, with fountain basins, benches and hedges as in the photo
  const forecourt = new THREE.Mesh(
    new THREE.PlaneGeometry(36, 36).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: '#d9d1bd', roughness: 0.9 }));
  forecourt.position.set(b.cx, 0.06, b.cz);
  forecourt.receiveShadow = true;
  scene.add(forecourt);
  const stone = new THREE.MeshStandardMaterial({ color: '#c9c3b5', roughness: 0.85 });
  const hedgeM = new THREE.MeshStandardMaterial({ color: '#3f7a35', roughness: 0.95 });
  const waterM = new THREE.MeshStandardMaterial({ color: '#6fb3d6', roughness: 0.1, metalness: 0.2 });
  const fc = new THREE.Group();
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const basin = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.3, 0.5, 16), stone);
      basin.position.set(sx * 22, 0.25, sz * 9);
      const water = new THREE.Mesh(new THREE.CircleGeometry(1.9, 16).rotateX(-Math.PI / 2), waterM);
      water.position.set(sx * 22, 0.52, sz * 9);
      fc.add(basin, water);
    }
    for (const z of [-12, 12]) {
      const bench = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.45, 0.6), stone);
      bench.position.set(sx * 9, 0.23, z);
      fc.add(bench);
    }
    const hedge = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.9, 16), hedgeM);
    hedge.position.set(sx * 27, 0.45, 0);
    fc.add(hedge);
  }
  fc.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  fc.position.set(b.cx, 0, b.cz);
  scene.add(fc);
  const g = new THREE.Group();
  const grey = new THREE.MeshStandardMaterial({ color: '#5f656b', roughness: 0.9, side: THREE.DoubleSide });
  const brick = new THREE.MeshStandardMaterial({ color: '#a4502f', roughness: 0.85 });
  const white = new THREE.MeshStandardMaterial({ color: '#eef1f2', roughness: 0.6 });
  const glass = new THREE.MeshStandardMaterial({ color: '#7fb7d9', roughness: 0.2, metalness: 0.3 });
  const steel = new THREE.MeshStandardMaterial({ color: '#50565c', roughness: 0.5, metalness: 0.5 });
  // grey roof: a surface of revolution, wide at the eave and rising to the lantern, as in the photo
  const prof = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    prof.push(new THREE.Vector2(2.6 + 14.4 * Math.pow(1 - t, 1.25), h + 7 * t));
  }
  const roof = new THREE.Mesh(new THREE.LatheGeometry(prof, 8), grey);
  roof.rotation.y = Math.PI / 8;
  // white flat canopy ring under the eave, as in the photo
  const eave = new THREE.Mesh(new THREE.CylinderGeometry(17.5, 17.5, 0.45, 8), white);
  eave.position.y = h + 0.22;
  eave.rotation.y = Math.PI / 8;
  // lantern: glass drum with a steel cap and a steel ring at its base
  const lantern = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.0, 2.2, 8), glass);
  lantern.position.y = h + 7.6;
  const cap = new THREE.Mesh(new THREE.ConeGeometry(3.4, 1.4, 8), steel);
  cap.position.y = h + 9.3;
  cap.rotation.y = Math.PI / 8;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(2.8, 0.14, 6, 16), steel);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = h + 6.5;
  // brick piers under the eave, as in the photo (the red columns between the stone walls)
  const pier = new THREE.BoxGeometry(0.9, 2.6, 0.9);
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * Math.PI / 4;
    const p = new THREE.Mesh(pier, brick);
    p.position.set(Math.sin(a) * 15.2, h + 1.3, Math.cos(a) * 15.2);
    p.rotation.y = a;
    g.add(p);
  }
  // flat white canopy wings on both sides of the pavilion, as in the photo
  for (const sx of [-1, 1]) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(12, 0.4, 4.2), white);
    wing.position.set(sx * 21.5, h + 2.7, 0);
    wing.castShadow = true;
    g.add(wing);
  }
  g.add(roof, eave, lantern, cap, ring);
  g.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  g.position.set(b.cx, 0, b.cz);
  scene.add(g);
}

// ---------------------------------------------------------------- build campus
for (const b of BUILDINGS) {
  if (b.kind === 'building' || b.kind === 'arc') solids.push(...footprintRects(b));
  if (b.kind === 'building') addBuilding(b);
  else if (b.kind === 'arc') addArc(b);
  else if (b.kind === 'amphi') addAmphi(b);
  else addZone(b);
  const top = (b.kind === 'building' || b.kind === 'arc') ? (b.h ?? b.floors * 3.6) : (b.kind === 'amphi' ? 4 : 0);
  if (b.id === 'faith') addFaithRoof(b, top);
  if (b.id === 'civil-lawn') addCivilLawnDetail(b);
  if (b.name) {
    const label = makeLabel(b.name);
    label.position.set(b.cx, top + 9, b.cz);
    labelGroup.add(label);
    b.labelSprite = label;
  }
}

// ---------------------------------------------------------------- trees
// distance check against every road and footpath polyline (true if within width/2 + pad)
function nearRoad(x, z, pad) {
  for (const r of ROADS) for (let i = 0; i + 1 < r.pts.length; i++) {
    const a = r.pts[i], b = r.pts[i + 1];
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    if (Math.hypot(a.x + dx * t - x, a.z + dz * t - z) < r.width / 2 + pad) return true;
  }
  return false;
}
// Canopies: a cluster of overlapping crown lobes (not one ball), with leaf colour that varies
// across the crown and is darker underneath. Three shared shapes, one shared material.
const canopyBases = ['#3f7d3a', '#4e8f42', '#35703a'];
function canopyCluster(base) {
  // leaf clusters: a main crown with smaller lobes around it for a natural, irregular silhouette
  const lobes = [[0, 0, 0, 1.0], [0.75, 0.35, 0.25, 0.72], [-0.7, 0.25, -0.35, 0.78],
    [0.15, 0.75, -0.55, 0.62], [-0.25, -0.25, 0.75, 0.66], [0.55, -0.05, -0.7, 0.6],
    [-0.95, -0.35, 0.45, 0.5], [0.9, -0.5, 0.7, 0.48], [0.1, 0.95, 0.6, 0.5], [-0.35, 0.6, -0.95, 0.46]];
  const parts = lobes.map(([x, y, z, r]) => {
    const g = lumpy(new THREE.IcosahedronGeometry(3.0 * r, 2));
    g.translate(x * 3.0, y * 3.0, z * 3.0);
    return g;
  });
  const merged = mergeGeometries(parts);
  const pos = merged.attributes.position, col = new Float32Array(pos.count * 3);
  const c = new THREE.Color(base);
  for (let i = 0; i < pos.count; i++) {
    const shade = THREE.MathUtils.lerp(0.6, 1.08, THREE.MathUtils.clamp((pos.getY(i) + 4) / 8, 0, 1))
      * (0.86 + Math.random() * 0.28);
    col.set([c.r * shade, c.g * shade, c.b * shade], i * 3);
  }
  merged.setAttribute('color', new THREE.BufferAttribute(col, 3));
  merged.computeVertexNormals();
  return merged;
}
const trunkMat = new THREE.MeshStandardMaterial({ color: '#6b4a2b', roughness: 1 });
// tapered trunk with five branches that lean up and out; the tips are buried in the canopy
const trunkGeo = (() => {
  const parts = [new THREE.CylinderGeometry(0.2, 0.5, 4.4, 9, 3).translate(0, 2.2, 0)];
  const branches = [
    [[0, 2.0, 0], [1.6, 4.4, 0.8]], [[0, 2.2, 0], [-1.5, 4.6, 0.6]], [[0, 2.4, 0], [0.4, 5.0, -1.6]],
    [[0, 2.6, 0], [-0.6, 5.4, 1.5]], [[0, 3.0, 0], [0.1, 5.8, 0.1]],
  ];
  for (const [a, b] of branches) {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
    const dir = B.clone().sub(A), len = dir.length();
    const g = new THREE.CylinderGeometry(0.05, 0.15, len, 6).translate(0, len / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
    parts.push(g.translate(A.x, A.y, A.z));
  }
  return mergeGeometries(parts);
})();
const canopyGeos = canopyBases.map((b) => canopyCluster(b));
const canopyMat = withSSS(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true }), { color: '#9be05a', strength: 0.6 });
const treeSpecs = [];   // every tree, recorded here and turned into instanced meshes once all are placed
function addTree(x, z) {
  const s = rand(0.9, 1.4);
  treeSpecs.push({ x, z, s, ry: rand(0, Math.PI * 2), v: randInt(canopyGeos.length) });   // each tree turned differently
  circles.push({ x, z, r: 0.9, tree: true });
}
{
  let placed = 0;
  const inZone = (x, z, pad) => BUILDINGS.some((b) => {
    const hw = b.w / 2 + pad, hd = b.d / 2 + pad;
    return Math.abs(x - b.cx) < hw && Math.abs(z - b.cz) < hd;
  });
  for (let i = 0; i < 6000 && placed < 700; i++) {
    const x = rand(-370, 350), z = rand(-320, 280);
    if (nearRoad(x, z, 3) || inZone(x, z, 3)) continue;
    addTree(x, z);
    placed++;
  }
}

// individually mapped OSM trees (natural=tree): planted at their real positions
for (const [la, lo] of OSM_TREES) addTree(toX(lo), toZ(la));

// OSM tree rows (natural=tree_row), [lat, lon] polylines
const OSM_TREE_ROWS = [
  [[28.6743501,77.5044800],[28.6743213,77.5044490],[28.6742920,77.5044554],[28.6742678,77.5045012],[28.6742813,77.5047023],[28.6743731,77.5047121],[28.6743501,77.5044800]],
  [[28.6743340,77.5041455],[28.6743531,77.5043694],[28.6743254,77.5044126],[28.6742954,77.5044059],[28.6742669,77.5043720],[28.6742525,77.5041344],[28.6743340,77.5041455]],
];
{
  for (const row of OSM_TREE_ROWS) {
    const pts = row.map(([la, lo]) => ({ x: toX(lo), z: toZ(la) }));
    for (let i = 0; i + 1 < pts.length; i++) {
      const a0 = pts[i], a1 = pts[i + 1];
      const len = Math.hypot(a1.x - a0.x, a1.z - a0.z);
      for (let d = 0; d < len; d += 4) {
        const t = d / len;
        addTree(a0.x + (a1.x - a0.x) * t, a0.z + (a1.z - a0.z) * t);
      }
    }
  }
}

// instancing: all trees share one trunk mesh and one canopy mesh per canopy variant (one draw call each)
{
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeSpecs.length);
  trunkInst.castShadow = true; trunkInst.frustumCulled = false;
  const canopyInst = canopyGeos.map((g, v) => {
    const im = new THREE.InstancedMesh(g, canopyMat, Math.max(1, treeSpecs.filter((t) => t.v === v).length));
    im.count = treeSpecs.filter((t) => t.v === v).length;
    im.castShadow = true; im.frustumCulled = false;
    return im;
  });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const fill = canopyGeos.map(() => 0);
  treeSpecs.forEach((t, i) => {
    trunkInst.setMatrixAt(i, m4.compose(pos.set(t.x, 0, t.z), q.setFromAxisAngle(up, t.ry), sc.setScalar(t.s)));
    const k = fill[t.v]++;
    canopyInst[t.v].setMatrixAt(k, m4.compose(pos.set(t.x, 5.2 * t.s, t.z), q.setFromAxisAngle(up, t.ry), sc.setScalar(t.s)));
  });
  scene.add(trunkInst, ...canopyInst);
}

// instanced foliage: low shrubs over open ground, one draw call (same rules as the tree scatter)
{
  const shrubs = [];
  const inZone = (x, z, pad) => BUILDINGS.some((b) => {
    const hw = b.w / 2 + pad, hd = b.d / 2 + pad;
    return Math.abs(x - b.cx) < hw && Math.abs(z - b.cz) < hd;
  });
  for (let i = 0; i < 12000 && shrubs.length < 1200; i++) {
    const x = rand(-370, 350), z = rand(-320, 280);
    if (nearRoad(x, z, 3) || inZone(x, z, 3)) continue;
    shrubs.push({ x, z, s: rand(0.6, 1.3), c: new THREE.Color().setHSL(rand(0.22, 0.3), rand(0.45, 0.6), rand(0.2, 0.36)) });
  }
  // each shrub is three overlapping lobes, so it reads as a bush rather than a ball
  const geo = mergeGeometries([
    [0, 0.3, 0, 0.9], [0.55, 0.1, 0.3, 0.6], [-0.5, 0.05, -0.25, 0.65],
  ].map(([x, y, z, r]) => new THREE.IcosahedronGeometry(r, 0).translate(x, y, z)));
  const mat = withSSS(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, flatShading: true }), { color: '#8fd06a', strength: 0.4 });
  const inst = new THREE.InstancedMesh(geo, mat, shrubs.length);
  inst.castShadow = inst.receiveShadow = true;
  inst.frustumCulled = false;
  const m4 = new THREE.Matrix4(), pos = new THREE.Vector3(), sc = new THREE.Vector3(), q = new THREE.Quaternion();
  shrubs.forEach((b, i) => {
    pos.set(b.x, 0.5 * b.s, b.z);
    sc.set(b.s, b.s * 0.7, b.s);
    inst.setMatrixAt(i, m4.compose(pos, q, sc));
    inst.setColorAt(i, b.c);
  });
  inst.instanceColor.needsUpdate = true;
  scene.add(inst);
}

// ---------------------------------------------------------------- street lamps
{
  let travelled = 0, next = 12.5;   // distance along the road network, lamps every 25 m
  for (const r of ROADS) {
    if (r.cls !== 'road') continue;
    for (let i = 0; i + 1 < r.pts.length; i++) {
      const a = r.pts[i], b = r.pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const ux = (b.x - a.x) / len, uz = (b.z - a.z) / len;
      for (; next < travelled + len; next += 25) {
        const s = next - travelled;
        const x = a.x + ux * s + uz * 4.5, z = a.z + uz * s - ux * 4.5;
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
      travelled += len;
    }
  }
}

// ---------------------------------------------------------------- pedestrian navigation graph
const NODES = [];
const nodeIndex = new Map();
function nodeAt(x, z) {
  const key = `${Math.round(x * 2)},${Math.round(z * 2)}`;   // merge points within ~0.5 m
  let i = nodeIndex.get(key);
  if (i === undefined) { i = NODES.length; NODES.push({ x, z, nbrs: [] }); nodeIndex.set(key, i); }
  return i;
}
for (const r of ROADS) for (let i = 0; i + 1 < r.pts.length; i++) {
  const a = nodeAt(r.pts[i].x, r.pts[i].z), b = nodeAt(r.pts[i + 1].x, r.pts[i + 1].z);
  if (a !== b && !NODES[a].nbrs.includes(b)) { NODES[a].nbrs.push(b); NODES[b].nbrs.push(a); }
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
// Each student is built from separate parts (trousers, shoes, shirt, arms, hands, neck, head,
// hair), coloured per part with vertex colours and merged into one mesh.
const hairColors = ['#1e1410', '#2b1d12', '#4a3322', '#0f0c0a', '#6b4a2b'];
const pantsColours = ['#2b3442', '#3d3a36', '#1f2a3a', '#4a4f5a', '#2a2a2e'];
const studentMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
function colourGeo(geo, hex) {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
// Body parts for one student. Limbs are built relative to their pivot (hip or shoulder)
// so they can swing while walking; the torso, head and hair stay as one mesh.
function studentParts(shirt, skin, hair, pants) {
  const shoe = '#1d1d1f';
  const leg = mergeGeometries([
    colourGeo(new THREE.CylinderGeometry(0.14, 0.13, 0.95, 8).translate(0, -0.47, 0), pants),
    colourGeo(new THREE.BoxGeometry(0.2, 0.12, 0.36).translate(0, -0.9, 0.04), shoe),
  ]);
  const arm = () => mergeGeometries([
    colourGeo(new THREE.CylinderGeometry(0.1, 0.09, 0.9, 8).translate(0, -0.45, 0), shirt),
    colourGeo(new THREE.SphereGeometry(0.09, 8, 6).translate(0, -0.95, 0), skin),
  ]);
  const body = mergeGeometries([
    colourGeo(new THREE.CylinderGeometry(0.4, 0.42, 0.42, 10).translate(0, 1.02, 0), pants),   // hips
    colourGeo(new THREE.CylinderGeometry(0.36, 0.42, 1.0, 10).translate(0, 1.6, 0), shirt),     // torso
    colourGeo(new THREE.CylinderGeometry(0.12, 0.13, 0.22, 8).translate(0, 2.2, 0), skin),       // neck
    colourGeo(new THREE.SphereGeometry(0.27, 12, 9).scale(1, 1.12, 0.95).translate(0, 2.5, 0), skin),
    colourGeo(new THREE.SphereGeometry(0.29, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55).translate(0, 2.55, -0.02), hair),
  ]);
  return { body, leg, arm };
}

const walkers = [];
const STUDENTS = 90;
function makeStudent() {
  const g = new THREE.Group();
  const p = studentParts(
    shirtColors[randInt(shirtColors.length)],
    skinTones[randInt(skinTones.length)],
    hairColors[randInt(hairColors.length)],
    pantsColours[randInt(pantsColours.length)]);
  const add = (geo, parent) => { const m = new THREE.Mesh(geo, studentMat); m.castShadow = true; parent.add(m); return m; };
  const limb = (x, y) => { const pv = new THREE.Group(); pv.position.set(x, y, 0); g.add(pv); return pv; };
  const legL = limb(-0.2, 0.94), legR = limb(0.2, 0.94);
  const armL = limb(-0.44, 1.82), armR = limb(0.44, 1.82);
  add(p.leg, legL); add(p.leg, legR); const armGeo = p.arm(); add(armGeo, armL); add(armGeo, armR);
  add(p.body, g);
  g.userData.limbs = { legL, legR, armL, armR };
  g.scale.setScalar(0.62);   // ~1.8 m tall: the student model was built about twice person size
  g.rotation.order = 'YXZ';
  scene.add(g);
  return g;
}
for (let i = 0; i < STUDENTS; i++) {
  const w = {
    group: makeStudent(),
    node: randInt(NODES.length),
    path: [], seg: 0, d: 0,
    ox: 0, oz: 0,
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
// turn an angle towards a target by a fraction k of the remaining difference (no snapping at corners)
function turnAngle(cur, target, k) {
  const d = Math.atan2(Math.sin(target - cur), Math.cos(target - cur));
  return cur + d * k;
}
function updateWalker(w, dt) {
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
  const cxl = a.x + (b.x - a.x) * f, czl = a.z + (b.z - a.z) * f;
  // keep off buildings: try the pavement on this side, then the other side, then the centreline
  const wallAt = (x, z) => solids.some((s) => x > s.minX - 0.5 && x < s.maxX + 0.5 && z > s.minZ - 0.5 && z < s.maxZ + 0.5);
  let side = 4.5;
  if (wallAt(cxl + nx * side, czl + nz * side)) side = -4.5;
  if (wallAt(cxl + nx * side, czl + nz * side)) side = 0;
  const x = cxl + nx * side;
  const z = czl + nz * side;
  // head turns smoothly into each new segment instead of snapping at corners
  const target = -Math.atan2(b.z - a.z, b.x - a.x);
  w.heading = w.heading === undefined ? target : turnAngle(w.heading, target, 1 - Math.exp(-10 * dt));
  // gait: a small bob and roll that follow the distance walked, so the figure feels like it is stepping
  w.gait = (w.gait ?? 0) + dt * w.speed * 4.2;
  const step = Math.sin(w.gait);
  // final push-out from any building, so side-steps and avoidance never leave a student inside a wall
  const pos = { x: x + w.ox, z: z + w.oz };
  resolve(pos, 0.45);
  w.ox = pos.x - x; w.oz = pos.z - z;
  w.group.position.set(pos.x, Math.abs(step) * 0.05, pos.z);
  w.group.rotation.y = w.heading;
  w.group.rotation.z = step * 0.03;
  // arms and legs swing in opposite pairs
  const { legL, legR, armL, armR } = w.group.userData.limbs;
  const swing = step * 0.5;
  legL.rotation.x = swing; legR.rotation.x = -swing;
  armL.rotation.x = -swing * 0.6; armR.rotation.x = swing * 0.6;
}
// students start spread out
walkers.forEach((w) => { w.node = randInt(NODES.length); });

// ---------------------------------------------------------------- vehicles on ring roads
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
// cars drive out and back along the longest vehicle roads (no dead ends in the model)
const polyLength = (pts) => pts.reduce((t, p, i) => (i ? t + Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) : 0), 0);
const driveRoads = ROADS.filter((r) => r.cls === 'road' && r.pts.length >= 3)
  .sort((a, b) => polyLength(b.pts) - polyLength(a.pts)).slice(0, 3);
const loops = driveRoads.map((r) => {
  const pts = r.pts.map((p) => [p.x, p.z]);
  return makeLoop([...pts, ...pts.slice(1, -1).reverse()]);
});
const cars = [];
for (const [li, n] of [[0, 6], [1, 4], [2, 3]]) {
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
  // turn smoothly through corners rather than snapping
  const target = -Math.atan2(p.dz, p.dx);
  c.heading = c.heading === undefined ? target : turnAngle(c.heading, target, 1 - Math.exp(-6 * dt));
  c.mesh.rotation.y = c.heading;
}

// ---------------------------------------------------------------- environment (day / night)
let nightT = 0, nightTarget = 0;
const groundDay = new THREE.Color('#ffffff'), groundNight = new THREE.Color('#2c3b33');
function updateEnvironment(t) {
  scene.background.copy(DAY_SKY).lerp(NIGHT_SKY, t);
  skyUniforms.top.value.set('#3f7fd0').lerp(NIGHT_SKY, t);
  skyUniforms.horizon.value.copy(DAY_SKY).lerp(NIGHT_SKY, t);
  scene.fog.color.copy(scene.background);
  // softer, studio-like daylight: more sky fill, a gentler sun (night unchanged)
  hemi.intensity = lerp(1.3, 0.25, t);
  if (giProbe) giProbe.intensity = lerp(0.6, 0.15, t);
  sun.intensity = lerp(1.9, 0.05, t);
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
  walk: document.getElementById('btn-walk'),
  tour: document.getElementById('btn-tour'),
  brief: document.getElementById('btn-brief'),
  list: document.getElementById('list'),
  info: document.getElementById('info'),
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
ui.walk.onclick = () => setWalking(!game.walking);
document.getElementById('info-close').onclick = () => { ui.info.hidden = true; };

// settings (gear icon) panel, fog controls
const panel = document.getElementById('panel');
const settingsBtn = document.getElementById('settings-btn');
settingsBtn.onclick = () => {
  panel.hidden = !panel.hidden;
  settingsBtn.classList.toggle('active', !panel.hidden);
};
// ---------------------------------------------------------------- ambient occlusion (baked contact shading)
// Screen-space AO washed out or blanked the frame in this setup, so the contact darkening is baked
// into soft decals on the ground: a band along each building's base and a pool under each tree.
const aoGroup = new THREE.Group();
scene.add(aoGroup);
const AO_LIFT = 0.04;   // above the ground and paving, below the walls
function bakedContact(ring, reach) {
  const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
  const x0 = Math.min(...xs) - reach, x1 = Math.max(...xs) + reach;
  const z0 = Math.min(...zs) - reach, z1 = Math.max(...zs) + reach;
  const W = x1 - x0, D = z1 - z0;
  const ppm = Math.min(8, 1024 / Math.max(W, D));              // pixels per metre
  const c = document.createElement('canvas');
  c.width = Math.ceil(W * ppm); c.height = Math.ceil(D * ppm);
  const g = c.getContext('2d');
  const path = () => {
    g.beginPath();
    ring.forEach(([x, z], i) => {
      const px = (x - x0) * ppm, py = (z - z0) * ppm;
      if (i) g.lineTo(px, py); else g.moveTo(px, py);
    });
    g.closePath();
  };
  // stacked strokes, widest first: each one adds a little darkness, so the wall base is darkest and fades out
  const steps = 14;
  g.lineJoin = 'round';
  for (let i = steps; i >= 1; i--) {
    g.strokeStyle = 'rgba(0,0,0,0.09)';
    g.lineWidth = (i / steps) * reach * 2 * ppm;
    path(); g.stroke();
  }
  path(); g.fillStyle = 'rgba(0,0,0,0.5)'; g.fill();
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(W, D).rotateX(-Math.PI / 2), mat);
  mesh.position.set((x0 + x1) / 2, AO_LIFT, (z0 + z1) / 2);
  return mesh;
}
for (const b of BUILDINGS) {
  if (b.kind !== 'building' && b.kind !== 'arc') continue;
  const ring = b.poly ?? footprintPolygon(b);
  if (ring && ring.length >= 3) aoGroup.add(bakedContact(ring, 2.2));
}
// soft dark pool under every OSM tree, one instanced decal
{
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(0,0,0,0.5)');
  grd.addColorStop(0.5, 'rgba(0,0,0,0.25)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  const R = 2.8;
  const mat = new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const inst = new THREE.InstancedMesh(new THREE.PlaneGeometry(2 * R, 2 * R).rotateX(-Math.PI / 2), mat, OSM_TREES.length);
  const m4 = new THREE.Matrix4();
  OSM_TREES.forEach(([la, lo], i) => { m4.makeTranslation(toX(lo), AO_LIFT, toZ(la)); inst.setMatrixAt(i, m4); });
  inst.instanceMatrix.needsUpdate = true;
  aoGroup.add(inst);
}
// settings toggle: shows or hides the baked contact shading (on by default)
const aoBtn = document.getElementById('btn-ao');
function setAO(on) {
  aoGroup.visible = on;
  aoBtn.textContent = on ? 'Ambient occlusion: on' : 'Ambient occlusion: off';
  aoBtn.classList.toggle('active', on);
}
aoBtn.onclick = () => setAO(!aoGroup.visible);
setAO(true);
const fogBtn = document.getElementById('btn-fog');
fogBtn.onclick = () => {
  const on = fogPass.uniforms.enabled.value < 0.5;
  fogPass.uniforms.enabled.value = on ? 1 : 0;
  fogBtn.textContent = on ? 'Fog: on' : 'Fog: off';
  fogBtn.classList.toggle('active', on);
};
const fogSlider = document.getElementById('fog-density');
fogSlider.oninput = () => { fogPass.uniforms.density.value = Number(fogSlider.value); };

// boundary walls: girls' hostels, Faith Centre, and the whole campus, with openings
buildBoundaryWalls({
  BUILDINGS, ROADS, scene, solids,
  // Faith Centre walls use the stone-and-brick photo; the campus and girls' hostel walls use the brick photo
  materials: [
    new THREE.MeshStandardMaterial({ map: loadPhoto('bwall_main', '#9a6a55'), roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ map: loadPhoto('bwall_faith', '#8f8a80'), roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ map: loadPhoto('bwall_main', '#9a6a55'), roughness: 0.9 }),
  ],
});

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
  if (!game.walking) flyToBuilding(b);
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

// ---- presentation tour: flies through one building of each main type, with a caption
const TOUR_TYPES = ['Entrance', 'Academic', 'Administration', 'Hostel', 'Food', 'Sports', 'Event'];
const TOUR_STOP_MS = 6500;
const tourCaption = document.getElementById('tour-caption');
let tourStops = [];
let tourIdx = 0;
let tourTimer = null;
function tourShow() {
  const b = tourStops[tourIdx];
  tourCaption.textContent = `${tourIdx + 1} / ${tourStops.length}   ${b.name} (${b.type})`;
  tourCaption.hidden = false;
  flyToBuilding(b);
}
function tourNext() {
  tourIdx += 1;
  if (tourIdx >= tourStops.length) return stopTour();
  tourShow();
  tourTimer = setTimeout(tourNext, TOUR_STOP_MS);
}
function startTour() {
  if (game.walking) setWalking(false);
  tourStops = TOUR_TYPES.map((t) => BUILDINGS.find((b) => b.type === t)).filter(Boolean);
  if (!tourStops.length) return;
  tourIdx = 0;
  ui.tour.textContent = 'Stop tour';
  ui.tour.classList.add('active');
  tourShow();
  tourTimer = setTimeout(tourNext, TOUR_STOP_MS);
}
function stopTour() {
  clearTimeout(tourTimer);
  tourTimer = null;
  tourCaption.hidden = true;
  ui.tour.textContent = 'Presentation tour';
  ui.tour.classList.remove('active');
}
ui.tour.onclick = () => (tourTimer || !tourCaption.hidden ? stopTour() : startTour());
// the user taking over the camera ends the tour
controls.addEventListener('start', () => { if (tourTimer) stopTour(); });

// ---- "About this model" brief
const briefCard = document.getElementById('brief');
ui.brief.onclick = () => { briefCard.hidden = !briefCard.hidden; };
document.getElementById('brief-close').onclick = () => { briefCard.hidden = true; };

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
  if (!game.walking) {
    const b = pointerHit(e);
    if (b) select(b);
  }
});
renderer.domElement.addEventListener('pointermove', (e) => {
  renderer.domElement.style.cursor = pointerHit(e) ? 'pointer' : 'grab';
});

// ================================================================ WALK AROUND CAMPUS
// A free-walking visitor. Students keep going about their day and step aside for you.
const game = { walking: false, camYaw: 0.8, camPitch: 0.26, camDist: 5.2, dragging: false };
const keys = {};
const down = (...codes) => codes.some((c) => keys[c]);
// touch input: joystick sets touchMove (x right, y forward); Run toggles touchRun
const isTouch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
if (isTouch) document.body.classList.add('touch');

// ---- landscape phone app ----
// Phones are used sideways: show a "turn your phone" card when held upright.
const rotateHint = document.getElementById('rotate-hint');
function updateOrientationHint() {
  if (!rotateHint) return;
  rotateHint.hidden = !(isTouch && innerHeight > innerWidth);
}
updateOrientationHint();
window.addEventListener('resize', updateOrientationHint);
// Lock to landscape once the user first taps (browsers only allow fullscreen and
// orientation locks from a user gesture). Unsupported browsers just keep the hint.
if (isTouch) {
  window.addEventListener('pointerdown', async function lockLandscape() {
    window.removeEventListener('pointerdown', lockLandscape);
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.();
      await screen.orientation?.lock?.('landscape');
    } catch (err) {
      console.info('Landscape lock not available:', err.message);
    }
  });
}
const touchMove = { x: 0, y: 0 };
let touchRun = false;
const WALK_SPEED = 2.2;   // m/s, normal walking pace
const RUN_SPEED = 5;      // m/s, brisk walk
const hudRoot = document.getElementById('hud');
// joystick: drag the thumb; the offset from the centre is the walking direction (deadzone 12 %)
{
  const joy = document.getElementById('joystick');
  const knob = document.getElementById('knob');
  let joyId = null;
  const moveThumb = (e) => {
    const r = joy.getBoundingClientRect();
    let dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
    let dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    const reach = r.width * 0.3;
    knob.style.transform = `translate(${dx * reach}px, ${dy * reach}px)`;
    const live = Math.min(1, m) >= 0.12;
    touchMove.x = live ? dx : 0;
    touchMove.y = live ? -dy : 0;   // screen up = forward
  };
  const release = (e) => {
    if (e.pointerId !== joyId) return;
    joyId = null;
    touchMove.x = touchMove.y = 0;
    knob.style.transform = '';
  };
  joy.addEventListener('pointerdown', (e) => { joyId = e.pointerId; joy.setPointerCapture(e.pointerId); moveThumb(e); });
  joy.addEventListener('pointermove', (e) => { if (e.pointerId === joyId) moveThumb(e); });
  joy.addEventListener('pointerup', release);
  joy.addEventListener('pointercancel', release);
  const runBtn = document.getElementById('touch-run');
  runBtn.onclick = () => { touchRun = !touchRun; runBtn.classList.toggle('active', touchRun); };
  document.getElementById('touch-inspect').onclick = () => { if (game.walking && nearBlock) select(nearBlock); };
}

// you (a visitor in blue)
// the player: a proportioned adult figure (~1.8 units tall) with jointed limbs
function makeHuman() {
  const g = new THREE.Group();
  const skin = withSSS(new THREE.MeshStandardMaterial({ color: '#c68a5e', roughness: 0.6 }), { color: '#ff7a4d', strength: 0.3 });
  const shirt = new THREE.MeshStandardMaterial({ color: '#2d6cdf', roughness: 0.8 });
  const trousers = new THREE.MeshStandardMaterial({ color: '#2b3442', roughness: 0.9 });
  const shoe = new THREE.MeshStandardMaterial({ color: '#1d1d1f', roughness: 0.5 });
  const hair = new THREE.MeshStandardMaterial({ color: '#1e1410', roughness: 0.9 });
  const dark = new THREE.MeshStandardMaterial({ color: '#15100d', roughness: 0.6 });
  const m = (geo, mat, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    return mesh;
  };
  const pivot = (x, y, z) => { const p = new THREE.Group(); p.position.set(x, y, z); return p; };

  // legs: hip -> knee -> ankle -> shoe. Thigh 0.44 m, shin 0.41 m, ankle 0.07 m off the floor
  const LEG_T = 0.44, LEG_S = 0.41;
  const makeLeg = (x) => {
    const hip = pivot(x, 0.92, 0);
    hip.add(m(new THREE.CapsuleGeometry(0.075, LEG_T - 0.15, 4, 10), trousers, 0, -LEG_T / 2, 0));
    const knee = pivot(0, -LEG_T, 0);
    knee.add(m(new THREE.CapsuleGeometry(0.065, LEG_S - 0.14, 4, 10), trousers, 0, -LEG_S / 2, 0));
    const ankle = pivot(0, -LEG_S, 0);
    ankle.add(m(new THREE.BoxGeometry(0.13, 0.08, 0.26), shoe, 0, -0.04, 0.05));
    knee.add(ankle);
    hip.add(knee);
    hip.userData = { knee, ankle };
    return hip;
  };
  // arms: shoulder pivot -> upper arm + elbow -> forearm + hand
  const makeArm = (x) => {
    const sh = pivot(x, 1.42, 0);
    sh.add(m(new THREE.CapsuleGeometry(0.055, 0.22, 4, 8), shirt, 0, -0.16, 0));
    const el = pivot(0, -0.33, 0);
    el.add(m(new THREE.CapsuleGeometry(0.045, 0.2, 4, 8), skin, 0, -0.14, 0));
    el.add(m(new THREE.SphereGeometry(0.052, 10, 8), skin, 0, -0.3, 0));
    sh.add(el);
    sh.userData = { elbow: el };
    return sh;
  };

  const legL = makeLeg(-0.11), legR = makeLeg(0.11);
  const armL = makeArm(-0.27), armR = makeArm(0.27);

  // torso: pelvis + chest, shirt tucked into trousers
  const pelvis = m(new THREE.BoxGeometry(0.36, 0.14, 0.22), trousers, 0, 1.0, 0);
  const torso = m(new THREE.CapsuleGeometry(0.17, 0.42, 6, 14), shirt, 0, 1.34, 0);
  torso.scale.set(1.25, 1, 0.8);
  const neck = m(new THREE.CylinderGeometry(0.06, 0.065, 0.12, 10), skin, 0, 1.6, 0);

  // head with face and hair
  const head = new THREE.Group();
  head.position.set(0, 1.76, 0);
  const skull = m(new THREE.SphereGeometry(0.115, 18, 14), skin, 0, 0.02, 0);
  skull.scale.set(0.92, 1.12, 1.0);
  head.add(skull);
  head.add(m(new THREE.SphereGeometry(0.13, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), hair, 0, 0.03, -0.005));
  head.add(m(new THREE.BoxGeometry(0.22, 0.12, 0.1), hair, 0, 0.08, -0.06));
  for (const sx of [-1, 1]) {
    head.add(m(new THREE.SphereGeometry(0.025, 8, 6), skin, sx * 0.115, 0.0, 0.0));
    head.add(m(new THREE.SphereGeometry(0.018, 8, 6), dark, sx * 0.04, 0.03, 0.1));
    head.add(m(new THREE.BoxGeometry(0.045, 0.012, 0.012), hair, sx * 0.04, 0.065, 0.1));
  }
  head.add(m(new THREE.BoxGeometry(0.03, 0.06, 0.03), skin, 0, -0.01, 0.12));
  head.add(m(new THREE.BoxGeometry(0.05, 0.11, 0.1), skin, 0, -0.03, 0.09).translateZ(0));
  head.add(m(new THREE.BoxGeometry(0.06, 0.012, 0.01), dark, 0, -0.07, 0.115));

  g.add(legL, legR, pelvis, torso, neck, head, armL, armR);
  g.userData = { legL, legR, armL, armR, head, torso, pelvis, neck };
  return g;
}
const playerModel = makeHuman();
playerModel.visible = false;
scene.add(playerModel);   // the walking visitor (hidden until walk mode starts)
const player = { x: 60, z: -14, vx: 0, vz: 0, legPhase: 0 };

// a car parked by the main gate (static, you can't drive it)
const parkedCar = makeCar('#e53935');
const carX = SPAWN.x + SPAWN.toGate.z * 6, carZ = SPAWN.z - SPAWN.toGate.x * 6;
parkedCar.position.set(carX, 0, carZ);
parkedCar.rotation.y = -Math.atan2(SPAWN.toGate.z, SPAWN.toGate.x);   // car runs along the road
scene.add(parkedCar);
circles.push({ x: carX, z: carZ, r: 2.1 });

window.addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (game.walking && e.code === 'Escape') setWalking(false);
  if (game.walking && e.code === 'KeyE' && !e.repeat && nearBlock) select(nearBlock);
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
const walkHint = document.getElementById('hud-keys');
const HINT_KEYS = walkHint.textContent;
renderer.domElement.addEventListener('pointerdown', () => {
  if (game.walking) game.dragging = true;
  walkHint.textContent = HINT_KEYS;   // the click gives the page keyboard focus
});
// keys held when the window loses focus would otherwise stay stuck
window.addEventListener('blur', () => { for (const k of Object.keys(keys)) keys[k] = false; });
window.addEventListener('pointerup', () => { game.dragging = false; });
renderer.domElement.addEventListener('pointermove', (e) => {
  if (game.walking && game.dragging) {
    game.camYaw -= e.movementX * 0.006;
    game.camPitch = THREE.MathUtils.clamp(game.camPitch + e.movementY * 0.004, -0.15, 1.1);
  }
});
renderer.domElement.addEventListener('wheel', (e) => {
  if (!game.walking) return;
  e.preventDefault();
  game.camDist = THREE.MathUtils.clamp(game.camDist + e.deltaY * 0.01, 2.5, 14);
}, { passive: false });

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

function walkPlayer(dt) {
  let ix = 0, iz = 0;
  if (down('KeyW', 'ArrowUp')) iz += 1;
  if (down('KeyS', 'ArrowDown')) iz -= 1;
  if (down('KeyD', 'ArrowRight')) ix += 1;
  if (down('KeyA', 'ArrowLeft')) ix -= 1;
  ix = THREE.MathUtils.clamp(ix + touchMove.x, -1, 1);
  iz = THREE.MathUtils.clamp(iz + touchMove.y, -1, 1);
  // camera-relative: forward = (-sin, -cos), right = (cos, -sin)
  const s = Math.sin(game.camYaw), c = Math.cos(game.camYaw);
  let dx = c * ix - s * iz, dz = -s * ix - c * iz;
  const L = Math.hypot(dx, dz);
  const maxS = (down('ShiftLeft', 'ShiftRight') || touchRun) ? RUN_SPEED : WALK_SPEED;
  if (L > 0) { dx /= L; dz /= L; }
  const k = 1 - Math.exp(-8 * dt);
  player.vx += (dx * maxS * (L > 0 ? 1 : 0) - player.vx) * k;
  player.vz += (dz * maxS * (L > 0 ? 1 : 0) - player.vz) * k;
  player.x += player.vx * dt;
  player.z += player.vz * dt;
  resolve(player, 0.5);

  const sp = Math.hypot(player.vx, player.vz);
  if (sp > 0.25) {                                  // turn smoothly towards the direction of travel
    let diff = Math.atan2(player.vx, player.vz) - playerModel.rotation.y;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    playerModel.rotation.y += diff * (1 - Math.exp(-12 * dt));
  }
  animateHuman(dt, sp);
  playerModel.position.set(player.x, 0, player.z);
}

// ---------------------------------------------------------------- player gait
// Feet are planted by two-bone IK: a foot stays still on the floor while its leg is in stance,
// and only lifts in swing. Heel strikes first and the toe leaves last (heel-to-toe). The body
// counter-rotates the shoulders against the hips, leans into turns, lags the head and torso
// behind the body, and the arms swing from the shoulder with the follow-through lagging the legs.
const LEG_T = 0.44, LEG_S = 0.41, ANKLE_H = 0.07, HIP_H = 0.92;
const smooth01 = (t) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
function solveLeg(fz, fy) {
  // hip-local foot target (z forward, y up) -> forward angles of thigh and shin (0 = straight down)
  const D0 = Math.hypot(fz, fy);
  const D = Math.min(Math.max(D0, 0.05), (LEG_T + LEG_S) * 0.998);
  const base = Math.atan2(fz, -fy);
  const cosA = (LEG_T * LEG_T + D * D - LEG_S * LEG_S) / (2 * LEG_T * D);
  const alpha = Math.acos(Math.max(-1, Math.min(1, cosA)));
  const a = base + alpha;                        // thigh: knee forward
  const kz = LEG_T * Math.sin(a), ky = -LEG_T * Math.cos(a);
  const s = Math.atan2(fz - kz, -(fy - ky));     // shin: knee to foot
  return { a, s };
}
// foot path for one leg at gait phase p (0..1): z forward from hip, lift, and foot pitch (toe down +)
function footAt(p, S, lift) {
  if (p < 0.6) {
    const u = p / 0.6;
    return { z: 0.3 * S - p * S, y: 0, pitch: -0.25 + 0.8 * smooth01(u) };
  }
  const u = (p - 0.6) / 0.4;
  return { z: -0.3 * S + u * 0.6 * S, y: lift * Math.sin(Math.PI * u), pitch: 0.55 - 0.8 * smooth01(u) };
}
function animateHuman(dt, sp) {
  const M = playerModel.userData;
  const g = (M.gait ??= { cycle: 0, w: 0, run: 0, lean: 0, yawRate: 0, lastYaw: playerModel.rotation.y, torsoYaw: 0, torsoLean: 0, headYaw: 0 });
  // blend between standing and walking/running so nothing snaps
  g.w += (Math.min(1, sp / 0.5) - g.w) * (1 - Math.exp(-8 * dt));
  g.run += (Math.min(1, Math.max(0, (sp - 2.6) / 1.4)) - g.run) * (1 - Math.exp(-5 * dt));
  const S = 0.55 + 0.2 * sp;                     // stride length grows with speed
  g.cycle += (sp / S) * dt;                      // gait cycles per second
  const cyc = g.cycle;
  const w = g.w;
  // hips drop slightly as the stride widens so both feet can reach the floor
  const SS = S * w + 0.15 * (1 - w);
  const reach = (LEG_T + LEG_S) * 0.995;
  const hipH = Math.min(HIP_H, ANKLE_H + Math.sqrt(Math.max(0.01, reach * reach - (0.3 * SS) ** 2)));
  const dh = hipH - HIP_H;
  const lift = 0.1 + 0.05 * Math.min(1, sp / 5);

  // yaw rate and lean into turns (springy, so the torso and clothes lag)
  let dy = playerModel.rotation.y - g.lastYaw;
  dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  g.lastYaw = playerModel.rotation.y;
  const yawRate = dy / Math.max(dt, 1e-4);
  g.yawRate += (yawRate - g.yawRate) * (1 - Math.exp(-10 * dt));
  const leanTarget = Math.max(-0.16, Math.min(0.16, -g.yawRate * Math.min(sp, 4) * 0.03)) * w;
  g.lean += (leanTarget - g.lean) * (1 - Math.exp(-6 * dt));

  // legs: IK to the foot path, with heel-to-toe pitch
  const legs = [[M.legL, 0], [M.legR, 0.5]];
  for (const [hip, off] of legs) {
    const p = (cyc + off) - Math.floor(cyc + off);
    const f = footAt(p, SS, lift * w);
    const restZ = 0, restY = 0;
    const fz = restZ + (f.z - restZ) * w;
    const fy = ANKLE_H - hipH + (restY + f.y * w);
    const pitch = f.pitch * w;
    const { a, s } = solveLeg(fz, fy);
    hip.rotation.x = -a;
    hip.userData.knee.rotation.x = a - s;
    hip.userData.ankle.rotation.x = pitch + s;
  }

  // pelvis and shoulders: hips turn with the lead leg, shoulders counter-rotate
  const sw = Math.sin(2 * Math.PI * cyc);
  M.pelvis.rotation.y = sw * 0.07 * w;
  M.pelvis.rotation.z = -sw * 0.025 * w;
  g.torsoYaw += (-M.pelvis.rotation.y * 1.6 - g.torsoYaw) * (1 - Math.exp(-5 * dt));
  M.torso.rotation.y = g.torsoYaw;
  M.torso.rotation.z = g.lean;
  M.torso.rotation.x = -0.14 * g.run;            // forward lean when running
  M.pelvis.position.y = 1.0 + dh;
  M.torso.position.y = 1.34 + dh;
  M.neck.position.y = 1.6 + dh;

  // head lags the torso (hair and collar follow behind)
  g.headYaw += (-g.torsoYaw * 0.6 - g.headYaw) * (1 - Math.exp(-3 * dt));
  const bob = Math.abs(sw) * 0.02 * w;
  M.head.position.y = 1.76 + dh + bob;
  M.head.rotation.y = g.headYaw + Math.sin(performance.now() * 0.0007) * 0.04 * (1 - w);
  M.head.rotation.x = -M.torso.rotation.x * 0.5;

  // arms: swing from the shoulder, the opposite leg, with a lag so the motion runs down the body
  const lag = 0.06;
  const armL = M.armL, armR = M.armR;
  armL.position.y = 1.42 + dh; armR.position.y = 1.42 + dh;
  armL.rotation.x = Math.sin(2 * Math.PI * (cyc + 0.5 - lag)) * 0.5 * w - 0.08 * g.run;
  armR.rotation.x = Math.sin(2 * Math.PI * (cyc - lag)) * 0.5 * w - 0.08 * g.run;
  armL.rotation.y = -g.torsoYaw * 0.6; armR.rotation.y = -g.torsoYaw * 0.6;
  const elbow = -0.3 - 0.35 * g.run;
  armL.userData.elbow.rotation.x = elbow * w + (-0.12) * (1 - w);
  armR.userData.elbow.rotation.x = elbow * w + (-0.12) * (1 - w);
  M.legL.position.y = M.legR.position.y = HIP_H + dh;
  M.legL.position.x = -0.11; M.legR.position.x = 0.11;
}

// students step aside when you walk close, then return to their route
function avoidStudents(dt) {
  for (const w of walkers) {
    if (!w.group.visible) continue;
    const dx = w.group.position.x - player.x, dz = w.group.position.z - player.z;
    const d = Math.hypot(dx, dz);
    if (d < 2.4 && d > 0.01) {
      const push = (2.4 - d) * 2 * dt;
      w.ox += (dx / d) * push;
      w.oz += (dz / d) * push;
    }
  }
}

// Over-the-shoulder follow camera (GTA-style). Sits behind and slightly right of the
// character, can be tilted (game.camPitch) and zoomed (game.camDist), and pulls in
// when a wall or tree is between it and the character.
const camState = { init: false, pos: new THREE.Vector3(), look: new THREE.Vector3() };
function solidAtXZ(x, z, pad) {
  for (const s of solids) if (x > s.minX - pad && x < s.maxX + pad && z > s.minZ - pad && z < s.maxZ + pad) return true;
  for (const c of circles) if (Math.hypot(x - c.x, z - c.z) < c.r + pad) return true;
  return false;
}
function updateCameraWalk(dt, snap = false) {
  const back = { x: Math.sin(game.camYaw), z: Math.cos(game.camYaw) };    // character -> camera
  const right = { x: Math.cos(game.camYaw), z: -Math.sin(game.camYaw) };
  const SHOULDER = 0.55;                                                 // metres right of the body
  const ox = player.x + right.x * SHOULDER, oz = player.z + right.z * SHOULDER;
  const hc = Math.cos(game.camPitch), hs = Math.sin(game.camPitch);
  let dist = game.camDist;
  for (let t = 0.6; t <= game.camDist; t += 0.25) {
    if (solidAtXZ(ox + back.x * t * hc, oz + back.z * t * hc, 0.35)) { dist = Math.max(0.8, t - 0.25); break; }
  }
  const desPos = new THREE.Vector3(ox + back.x * dist * hc, 1.55 + dist * hs, oz + back.z * dist * hc);
  const desLook = new THREE.Vector3(ox, 1.45, oz);
  if (!camState.init || snap) {
    camState.pos.copy(desPos); camState.look.copy(desLook); camState.init = true;
  } else {
    const k = 1 - Math.exp(-(dist < 3 ? 22 : 10) * dt);               // move in quickly when a wall pushes the camera closer
    camState.pos.lerp(desPos, k);
    camState.look.lerp(desLook, 1 - Math.exp(-12 * dt));
  }
  camera.position.copy(camState.pos);
  camera.lookAt(camState.look);
}

function setWalking(on) {
  game.walking = on;
  controls.enabled = !on;
  fly = null;
  hudRoot.style.display = on ? 'block' : 'none';
  ui.walk.textContent = on ? 'Stop walking (Esc)' : 'Walk around campus';
  ui.walk.classList.toggle('active', on);
  playerModel.visible = on;
  if (on) {
    ui.info.hidden = true;
    // start just inside the main gate, facing it, camera behind
    player.x = SPAWN.x; player.z = SPAWN.z; player.vx = 0; player.vz = 0;
    // camera sits behind the player (away from the gate), the figure faces the gate
    game.camYaw = Math.atan2(-SPAWN.toGate.x, -SPAWN.toGate.z);
    playerModel.rotation.y = Math.atan2(SPAWN.toGate.x, SPAWN.toGate.z);
    playerModel.position.set(player.x, 0, player.z);
  } else {
    flyTo(HOME_POS, HOME_TARGET);
  }
}

// ---------------------------------------------------------------- volumetric fog (post-process)
// Ray-marches through a haze layer from the camera to each pixel's depth, so buildings
// and trees block it. Density is noise-driven, thickest near the ground, and drifts slowly.
const FOG_DAY = new THREE.Color('#cfe2ec');
const FOG_NIGHT = new THREE.Color('#2b3550');
const VolumetricFog = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    invProj: { value: new THREE.Matrix4() },
    camWorld: { value: new THREE.Matrix4() },
    camPos: { value: new THREE.Vector3() },
    fogColor: { value: FOG_DAY.clone() },
    density: { value: 0.05 },
    fogTop: { value: 30 },
    time: { value: 0 },
    sunDir: { value: new THREE.Vector3(0, 1, 0) },
    sunColor: { value: new THREE.Color('#fff1d6') },
    enabled: { value: 1 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform mat4 invProj;
    uniform mat4 camWorld;
    uniform vec3 camPos;
    uniform vec3 fogColor;
    uniform float density;
    uniform float fogTop;
    uniform float time;
    uniform vec3 sunDir;
    uniform vec3 sunColor;
    uniform float enabled;
    varying vec2 vUv;

    float hash3(vec3 p) {
      p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
      p *= 17.0;
      return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
    }
    float vnoise(vec3 x) {
      vec3 i = floor(x);
      vec3 f = fract(x);
      f = f * f * (3.0 - 2.0 * f);
      float n000 = hash3(i);
      float n100 = hash3(i + vec3(1.0, 0.0, 0.0));
      float n010 = hash3(i + vec3(0.0, 1.0, 0.0));
      float n110 = hash3(i + vec3(1.0, 1.0, 0.0));
      float n001 = hash3(i + vec3(0.0, 0.0, 1.0));
      float n101 = hash3(i + vec3(1.0, 0.0, 1.0));
      float n011 = hash3(i + vec3(0.0, 1.0, 1.0));
      float n111 = hash3(i + vec3(1.0, 1.0, 1.0));
      return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
                 mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
    }
    float fbm(vec3 p) {
      float s = 0.0;
      float a = 0.5;
      for (int i = 0; i < 3; i++) {
        s += a * vnoise(p);
        p = p * 2.03 + vec3(1.7, 9.2, 3.1);
        a *= 0.5;
      }
      return s;
    }
    float densityAt(vec3 p) {
      float h = exp(-max(p.y, 0.0) * 0.1);
      float n = fbm(p * 0.03 + vec3(time * 0.02, 0.0, time * 0.015));
      return smoothstep(0.38, 0.72, n) * h;
    }

    void main() {
      vec4 col = texture2D(tDiffuse, vUv);
      if (enabled < 0.5) { gl_FragColor = col; return; }

      float depth = texture2D(tDepth, vUv).x;
      vec4 clip = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec4 v = invProj * clip;
      v /= v.w;
      vec3 wp = (camWorld * v).xyz;
      vec3 toP = wp - camPos;
      float tMax = depth >= 1.0 ? 600.0 : length(toP);
      vec3 dir = toP / max(length(toP), 1e-4);

      // only march through the fog layer (y in [0, fogTop])
      float t0 = 0.0;
      float t1 = tMax;
      if (abs(dir.y) > 1e-4) {
        float ta = (0.0 - camPos.y) / dir.y;
        float tb = (fogTop - camPos.y) / dir.y;
        t0 = max(t0, min(ta, tb));
        t1 = min(t1, max(ta, tb));
      } else if (camPos.y < 0.0 || camPos.y > fogTop) {
        t1 = -1.0;
      }
      if (t1 <= t0) { gl_FragColor = col; return; }

      const int STEPS = 20;
      float dt = (t1 - t0) / float(STEPS);
      float jitter = hash3(vec3(gl_FragCoord.xy, time));
      float T = 1.0;
      vec3 S = vec3(0.0);
      float phase = 0.4 + 0.6 * pow(max(dot(dir, sunDir), 0.0), 8.0);
      for (int i = 0; i < STEPS; i++) {
        float t = t0 + (float(i) + jitter) * dt;
        float sigma = density * densityAt(camPos + dir * t);
        if (sigma > 1e-4) {
          vec3 lightCol = fogColor + sunColor * phase * 0.6;
          S += T * sigma * dt * lightCol;
          T *= exp(-sigma * dt);
        }
      }
      gl_FragColor = vec4(col.rgb * T + S, 1.0);
    }`,
};
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
// ambient occlusion: soft darkening where walls meet ground and in building recesses (radius in metres)
const fogPass = new ShaderPass(VolumetricFog);
composer.addPass(fogPass);
// bloom: only the brightest pixels (lit windows, lamps, the sun on water) glow
const bloomPass = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.38, 0.5, 0.92);   // threshold high: only lamps, windows and sun glints glow
composer.addPass(bloomPass);
// colour grading: saturation, contrast and a warm (day) to cool (night) tint, applied in linear light
const gradePass = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null },
    saturation: { value: 1.14 },
    contrast: { value: 1.1 },
    tint: { value: new THREE.Vector3(1.04, 1.0, 0.94) },
    vignette: { value: 0.28 },
  },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float saturation; uniform float contrast; uniform vec3 tint; uniform float vignette;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      vec3 col = mix(vec3(l), c.rgb, saturation);
      col = (col - 0.18) * contrast + 0.18;
      // split toning: warm highlights, cool shadows (golden-hour look)
      float lum2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col *= mix(vec3(0.97, 0.99, 1.06), vec3(1.05, 1.0, 0.92), smoothstep(0.25, 0.8, lum2));
      col = max(col * tint, 0.0);
      // soft vignette draws the eye to the centre of the view
      vec2 q = vUv - 0.5;
      col *= 1.0 - vignette * dot(q, q) * 2.2;
      gl_FragColor = vec4(col, c.a);
    }`,
});
composer.addPass(gradePass);
composer.addPass(new OutputPass());   // ACES filmic tone mapping (renderer.toneMapping) and sRGB encoding
// depth buffers for the fog pass (rebuilt on resize)
function attachDepth() {
  for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
    rt.depthTexture?.dispose();
    rt.depthBuffer = true;
    rt.depthTexture = new THREE.DepthTexture(rt.width, rt.height);
  }
}
attachDepth();

// ---------------------------------------------------------------- minimap
const drawMinimap = createMinimap(document.getElementById('minimap'), {
  BUILDINGS, ROADS, trees: circles.filter((c) => c.tree),
});
const trafficView = () => cars.map((c) => ({ x: c.mesh.position.x, z: c.mesh.position.z }));

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.elapsedTime;
  const simDt = paused ? 0 : dt * SPEEDS[speedIdx];

  nightT += (nightTarget - nightT) * Math.min(1, dt * 2.5);
  updateEnvironment(nightT);
  updateLeaves(elapsed, dt);
  // bloom mostly at night (lit windows and lamps); faint by day so hot highlights don't glow
  bloomPass.strength = lerp(0.12, 0.5, nightT);
  // grade warm by day, cool by night
  gradePass.uniforms.tint.value.set(
    lerp(1.03, 0.9, nightT), lerp(1.0, 0.97, nightT), lerp(0.95, 1.1, nightT)
  );

  for (const w of walkers) updateWalker(w, simDt);
  for (const c of cars) updateCar(c, simDt);
  const jetScale = 0.6 + 0.4 * Math.sin(elapsed * 4);
  for (const j of fountainParts) j.scale.y = jetScale;
  if (causticTex) { causticTex.offset.set(elapsed * 0.03, elapsed * 0.02); }

  if (fly) {
    fly.t = Math.min(1, fly.t + dt / 1.2);
    const e = easeInOut(fly.t);
    camera.position.lerpVectors(fly.fromPos, fly.toPos, e);
    controls.target.lerpVectors(fly.fromTarget, fly.toTarget, e);
    if (fly.t >= 1) fly = null;
  }

  if (game.walking) {
    walkPlayer(dt);
    avoidStudents(dt);
    updateCameraWalk(dt);
    updateInteract();
  } else {
    controls.update();
  }
  camera.updateMatrixWorld();
  const fu = fogPass.uniforms;
  fu.invProj.value.copy(camera.projectionMatrixInverse);
  fu.camWorld.value.copy(camera.matrixWorld);
  fu.camPos.value.copy(camera.position);
  fu.time.value = elapsed;
  fu.fogColor.value.copy(FOG_DAY).lerp(FOG_NIGHT, nightT);
  fu.sunDir.value.copy(SUN_OFFSET).normalize();
  // shadows: a tight, sharp box around the character when walking; a wide box in orbit view.
  // The box is snapped to whole shadow-map texels so shadows don't shimmer as it moves.
  const focusX = game.walking ? player.x : controls.target.x;
  const focusZ = game.walking ? player.z : controls.target.z;
  const reach = game.walking ? 130 : 520;
  if (sun.shadow.camera.right !== reach) {
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach });
    sun.shadow.camera.updateProjectionMatrix();
  }
  const texel = (2 * reach) / sun.shadow.mapSize.x;
  const sx = Math.round(focusX / texel) * texel, sz = Math.round(focusZ / texel) * texel;
  sun.target.position.set(sx, 0, sz);
  sun.position.set(sx + SUN_OFFSET.x, SUN_OFFSET.y, sz + SUN_OFFSET.z);
  sun.target.updateMatrixWorld();
  fogPass.uniforms.tDepth.value = composer.readBuffer.depthTexture;
  composer.render();
  if (game.walking) {
    drawMinimap({ mode: 'walk', px: player.x, pz: player.z, yaw: game.camYaw, radius: 95, cars: trafficView() });
  } else {
    drawMinimap({
      mode: 'orbit', px: controls.target.x, pz: controls.target.z, yaw: 0, radius: 200, cars: trafficView(),
      dir: { x: controls.target.x - camera.position.x, z: controls.target.z - camera.position.z },
    });
  }

}
// particles: leaves drifting down from the canopies (one instanced mesh, moved each frame)
const LEAVES = 600;
const leaves = new THREE.InstancedMesh(
  new THREE.PlaneGeometry(0.35, 0.22),
  new THREE.MeshStandardMaterial({ color: '#ffffff', side: THREE.DoubleSide, roughness: 0.8 }),
  LEAVES
);
const leafTints = ['#7cae3f', '#9bc24b', '#c9a23a', '#8b5a2b'];
const leafData = [];
for (let i = 0; i < LEAVES; i++) {
  const t = treeSpecs.length ? treeSpecs[randInt(treeSpecs.length)] : { x: 0, z: 0, s: 1 };
  const top = 6 * t.s + rand(0, 2);
  leafData.push({ x: t.x, z: t.z, r: rand(0.5, 4) * t.s, a: rand(0, Math.PI * 2), y: rand(0.3, top), top, speed: rand(0.5, 1.0), phase: rand(0, 100) });
  leaves.setColorAt(i, new THREE.Color(leafTints[randInt(leafTints.length)]));
}
leaves.instanceColor.needsUpdate = true;
leaves.frustumCulled = false;
scene.add(leaves);
const _lm = new THREE.Matrix4(), _lq = new THREE.Quaternion(), _ls = new THREE.Vector3(1, 1, 1), _lp = new THREE.Vector3(), _le = new THREE.Euler();
function updateLeaves(elapsed, dt) {
  for (let i = 0; i < LEAVES; i++) {
    const d = leafData[i];
    d.y -= d.speed * dt;
    if (d.y < 0.3) { d.y = d.top; d.a = rand(0, Math.PI * 2); }    // respawn at the canopy top
    const sway = Math.sin(elapsed * 1.3 + d.phase) * 0.9;
    _lp.set(d.x + Math.cos(d.a) * d.r + sway, d.y, d.z + Math.sin(d.a) * d.r + Math.cos(elapsed * 0.9 + d.phase) * 0.6);
    _le.set(elapsed * 1.7 + d.phase, elapsed * 1.1 + d.phase, 0);
    _lq.setFromEuler(_le);
    leaves.setMatrixAt(i, _lm.compose(_lp, _lq, _ls));
  }
  leaves.instanceMatrix.needsUpdate = true;
}

// ---------------------------------------------------------------- global illumination (baked)
// One cube-map capture of the campus gives indirect light with colour bleeding from walls, roofs and grass.
// It is captured once at start-up, so it does not follow the sun; its strength does follow day and night.
let giProbe = null;
{
  const giTarget = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType });
  const giCam = new THREE.CubeCamera(0.5, 3000, giTarget);
  giCam.position.set(-100, 2, -30);     // middle of the campus
  scene.add(giCam);
  giCam.update(renderer, scene);
  scene.remove(giCam);
  giProbe = LightProbeGenerator.fromCubeRenderTarget(renderer, giTarget);
  giProbe.intensity = 0.6;
  scene.add(giProbe);
}

// ---------------------------------------------------------------- rim light and reflections
// Reflections: a neutral studio environment, applied at low strength so surfaces pick up soft highlights
// and sheen without changing their colour much.
{
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
}
// Fresnel rim: surfaces brighten at grazing view angles (edges of roofs, walls and trees read more clearly).
const RIM = {
  uRimColor: { value: new THREE.Color('#cfe6ff') },
  uRimStrength: { value: 0.22 },
  uRimPower: { value: 3.0 },
  uAerialStrength: { value: 0.35 },   // how much distance desaturates and blue-shifts (aerial perspective)
};
const RIM_UNIFORMS = `
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform float uRimPower;
uniform float uAerialStrength;
`;
const RIM_BODY = `
{
  float rimF = 1.0 - saturate( dot( normalize( normal ), normalize( vViewPosition ) ) );
  outgoingLight += uRimColor * pow( rimF, uRimPower ) * uRimStrength;
  float aerialD = length( vViewPosition );
  float af = ( 1.0 - exp( -aerialD * 0.004 ) ) * uAerialStrength;
  float lum = dot( outgoingLight, vec3( 0.2126, 0.7152, 0.0722 ) );
  outgoingLight = mix( outgoingLight, vec3( lum * 0.85, lum * 0.95, lum * 1.1 ), af );
}
`;
scene.traverse((o) => {
  if (!o.isMesh) return;
  for (const m of [].concat(o.material)) {
    if (!m.isMeshStandardMaterial || m.userData.rimPatched) continue;   // shared materials: patch once
    m.userData.rimPatched = true;
    m.envMapIntensity = 0.35;
    // chain onto any existing patch (SSS) and cache key, then add the rim
    const prevBefore = m.onBeforeCompile;
    const prevKey = m.customProgramCacheKey;
    m.onBeforeCompile = (shader, renderer) => {
      prevBefore?.(shader, renderer);
      Object.assign(shader.uniforms, RIM);
      // inject once per shader: a second patch would redeclare the uniforms and fail to compile
      if (!shader.fragmentShader.includes('uniform float uAerialStrength;')) {
        shader.fragmentShader = shader.fragmentShader
          .replace('void main() {', RIM_UNIFORMS + 'void main() {')
          .replace('#include <opaque_fragment>', RIM_BODY + '#include <opaque_fragment>');
      }
    };
    m.customProgramCacheKey = () => (prevKey ? prevKey.call(m) : '') + '|rim';
    m.needsUpdate = true;
  }
});
renderer.setAnimationLoop(frame);

window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  attachDepth();
});

// ---------------------------------------------------------------- opening view
// The site opens in third person, behind the character, who stands just inside the
// main gate and faces it. Esc returns to the orbit view; the button starts walking again.
setWalking(true);
renderer.domElement.setAttribute('tabindex', '0');
renderer.domElement.focus({ preventScroll: true });
window.focus();
walkHint.textContent = 'Click the campus once, then use WASD to walk';
updateCameraWalk(0, true);

// ---------------------------------------------------------------- interaction prompt
// Walking up to a named block shows its name; press E to open its info card.
const interactPrompt = document.createElement('div');
interactPrompt.id = 'interact-prompt';
hudRoot.appendChild(interactPrompt);
let nearBlock = null;
function updateInteract() {
  let best = null, bd = 8;
  for (const b of BUILDINGS) {
    if (!b.name) continue;
    const dx = Math.max(Math.abs(player.x - b.cx) - b.w / 2, 0);
    const dz = Math.max(Math.abs(player.z - b.cz) - b.d / 2, 0);
    const d = Math.hypot(dx, dz);
    if (d < bd) { bd = d; best = b; }
  }
  nearBlock = best;
  const text = best ? `E  ${best.name}` : '';
  if (interactPrompt.textContent !== text) interactPrompt.textContent = text;
}
