import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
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
import { OutlinePass } from 'three/examples/jsm/postprocessing/OutlinePass.js';

// ---------------------------------------------------------------- renderer
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true, stencil: false, powerPreference: 'high-performance' });
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));   // capped: the post-processing passes cost more at 2x
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;   // soft edges come from shadow.radius (PCFSoft ignores it)
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.94;
renderer.outputColorSpace = THREE.SRGBColorSpace;
app.appendChild(renderer.domElement);
// recover from a lost WebGL context instead of freezing
renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); console.warn('WebGL context lost; waiting for restore'); });
renderer.domElement.addEventListener('webglcontextrestored', () => { console.info('WebGL context restored'); location.reload(); });

const scene = new THREE.Scene();
const DAY_SKY = new THREE.Color('#bfe3ff');
const NIGHT_SKY = new THREE.Color('#0b1026');
scene.background = DAY_SKY.clone();
scene.fog = new THREE.Fog(DAY_SKY.clone(), 500, 1500);

// sky dome: gradient from a pale horizon to a deeper zenith, with a soft glow around the sun
const SUN_OFFSET = new THREE.Vector3(150, 135, 95);   // lower afternoon sun: longer, warmer shadows
const skyUniforms = {
  top: { value: new THREE.Color('#2f6fd6') },
  horizon: { value: new THREE.Color('#f3e9d8') },
  sunDir: { value: SUN_OFFSET.clone().normalize() },
  cloudCol: { value: new THREE.Color('#ffffff') },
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
      uniform vec3 top; uniform vec3 horizon; uniform vec3 sunDir; uniform vec3 cloudCol;
      varying vec3 vDir;
      float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n2(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x),
                   mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(horizon, top, pow(h, 0.55));
        float s = max(dot(d, normalize(sunDir)), 0.0);
        col += vec3(1.0, 0.92, 0.75) * (pow(s, 48.0) * 0.5 + pow(s, 6.0) * 0.12);
        // soft sun halo around the disc
        col += vec3(1.0, 0.85, 0.6) * pow(s, 2.2) * 0.06;
        // horizon haze band
        col += vec3(0.95, 0.85, 0.7) * smoothstep(0.0, 0.12, d.y) * smoothstep(0.22, 0.06, d.y) * 0.18;
        // soft cloud layer: fractal noise projected onto a flat plane above the campus
        vec2 cuv = d.xz / max(d.y, 0.06) * 0.5;
        float n = n2(cuv) * 0.5 + n2(cuv * 2.1 + 3.7) * 0.3 + n2(cuv * 4.3 + 9.1) * 0.2;
        float cover = smoothstep(0.5, 0.78, n) * smoothstep(0.02, 0.22, d.y);
        col = mix(col, cloudCol, cover * 0.8);
        gl_FragColor = vec4(col, 1.0);
      }`,
  })
);
sky.renderOrder = -1;
scene.add(sky);
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.5, 5000);   // far past the sky dome (radius 1900)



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
const sun = new THREE.DirectionalLight(0xffe8cc, 2.5);   // warmer, stronger key light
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
// star field, visible at night
const stars = new THREE.Points(
  new THREE.BufferGeometry(),
  new THREE.PointsMaterial({ color: '#ffffff', size: 1.2, transparent: true, opacity: 0, sizeAttenuation: false })
);
{
  const N = 400;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const r = 1800;
    pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    pos[i * 3 + 1] = Math.abs(r * Math.cos(phi)) + 100;
    pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  stars.geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
}
scene.add(stars);

// moon, visible at night
const moon = new THREE.Mesh(
  new THREE.SphereGeometry(8, 24, 16),
  new THREE.MeshBasicMaterial({ color: '#f2ecd8', transparent: true, opacity: 0 })
);
moon.position.set(-400, 320, -200);
scene.add(moon);
const moonGlow = new THREE.Mesh(
  new THREE.SphereGeometry(16, 24, 16),
  new THREE.MeshBasicMaterial({ color: '#f2ecd8', transparent: true, opacity: 0.12, depthWrite: false })
);
moonGlow.position.copy(moon.position);
scene.add(moonGlow);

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
// concrete roof: light grey, panel joints, weather stains and grain (so roofs are not flat slabs)
function roofTexture() {
  const t = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#a8aaa6'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 2500; i++) {
      g.fillStyle = choose(['#9a9c97', '#b4b6b1', '#8f918c', '#bbbcb6']);
      g.fillRect(Math.random() * 256, Math.random() * 256, 2 + Math.random() * 3, 2 + Math.random() * 3);
    }
    for (let i = 0; i < 16; i++) {
      g.fillStyle = 'rgba(58,58,55,0.09)';
      g.beginPath(); g.ellipse(Math.random() * 256, Math.random() * 256, 8 + Math.random() * 20, 6 + Math.random() * 14, Math.random() * 3, 0, Math.PI * 2); g.fill();
    }
    g.strokeStyle = 'rgba(66,66,62,0.3)'; g.lineWidth = 1.5;
    for (let x = 0; x <= 256; x += 64) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 256); g.stroke(); }
    for (let y = 0; y <= 256; y += 128) { g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke(); }
  }, { amount: 0.12, period: 4, seed: 83 });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return attachRough(attachNormal(t, { strength: 2 }), { min: 0.85, max: 1, seed: 89 });
}
const roofBase = roofTexture();
// roof material: grey concrete tile, tinted by the OSM roof colour when one is tagged
const roofMaterial = (color, rx = 1, ry = 1) =>
  newSurface(cloneTex(roofBase, rx, ry), 0.95, { color: color ?? '#9aa0a4' });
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
// tiling textures for walls: brick courses and rubble stone, sized for world-space UVs (see walls.js)
function brickTileTexture() {
  const t = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#8c7f72'; g.fillRect(0, 0, 256, 256);            // mortar
    const bw = 64, bh = 32;
    for (let row = 0, y = 0; y < 256; row++, y += bh) {
      const off = row % 2 ? bw / 2 : 0;
      for (let x = -off; x < 256; x += bw) {
        g.fillStyle = choose(BRICKS);
        g.fillRect(x + 2, y + 2, bw - 4, bh - 4);
        g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x + 2, y + 2, bw - 4, 2);
      }
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
function stoneTileTexture() {
  const t = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#7d776d'; g.fillRect(0, 0, 256, 256);            // mortar joints
    const greys = ['#a59f93', '#8f8878', '#b7ae9b', '#6f6a60', '#9c9386'];
    for (let y = 0; y < 256;) {
      const h = 28 + Math.floor(Math.random() * 20);
      let x = -Math.floor(Math.random() * 40);
      while (x < 256) {
        const w = 40 + Math.floor(Math.random() * 50);
        g.fillStyle = choose(greys);
        g.fillRect(x + 2, y + 2, w - 4, h - 4);
        x += w;
      }
      y += h;
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
const photoWall = (name) => new THREE.MeshStandardMaterial({ map: loadPhoto(name, '#a9583f'), roughness: 0.85 });
// paving and lawn are drawn (brick pavers, mown grass); the photo crops for them are not shipped
const paveBase = attachRough(attachNormal(paveTexture(), { strength: 3, invert: true }), { min: 0.7, max: 1, seed: 61 });
const asphaltBase = attachRough(attachNormal(asphaltTexture(), { strength: 3 }), { min: 0.8, max: 1, period: 8, seed: 71 });
const lawnBase = attachRough(attachNormal(lawnTexture(), { strength: 2 }), { min: 0.85, max: 1, period: 6, seed: 67 });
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

// storey height in metres. 3.3 m is the usual floor-to-floor height of the campus blocks;
// the photos were used to count storeys (Main Block 4, Back Block 4, Lecture Complex 3, CS-IT 8).
const FLOOR_H = 3.3;

// a square-section bar between two 3D points (for steel lattice work: gate and amphitheatre frames)
function barGeo(a, b, t = 0.12, t2 = t) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  if (len < 1e-4) return null;
  const g = new THREE.BoxGeometry(t, t2, len);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.normalize()));
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return g.toNonIndexed();
}
// lattice over a parametric surface P(u, v), u and v in [0, 1]: chords in both directions plus diagonals
function latticeGeo(P, nu, nv, t = 0.12, diag = true) {
  const parts = [];
  const at = (i, j) => P(i / nu, j / nv);
  const add = (a, b, th) => { const g = barGeo(a, b, th); if (g) parts.push(g); };
  for (let i = 0; i <= nu; i++) for (let j = 0; j < nv; j++) add(at(i, j), at(i, j + 1), t);
  for (let j = 0; j <= nv; j++) for (let i = 0; i < nu; i++) add(at(i, j), at(i + 1, j), t);
  if (diag) for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) add(at(i, j), at(i + 1, j + 1), t * 0.75);
  return mergeGeometries(parts);
}
// text board (college name, block signs): drawn on a canvas so it needs no font file in the repo
function signTexture(text, { w = 1024, h = 256, bg = '#d9cba6', fg = '#5b2d1e', size = 92, weight = 700, family = 'Georgia, serif', sub = '' } = {}) {
  return canvasTexture(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.strokeStyle = fg; g.lineWidth = 10; g.strokeRect(12, 12, w - 24, h - 24);
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    let s = size;
    g.font = `${weight} ${s}px ${family}`;
    while (g.measureText(text).width > w - 90 && s > 22) { s -= 4; g.font = `${weight} ${s}px ${family}`; }
    g.fillText(text, w / 2, sub ? h * 0.4 : h / 2);
    if (sub) { g.font = `600 ${Math.round(size * 0.42)}px ${family}`; g.fillText(sub, w / 2, h * 0.74); }
  });
}

// ---------------------------------------------------------------- ground
const groundMat = newSurface(cloneTex(lawnBase, 110, 110), 1, { color: '#dde3cc' });
// the amphitheatre is sunk below the lawn, so the lawn has a hole there
const AMPHI_R = 21.6;     // outer radius of the seating
const AMPHI_FLOOR = -3.6; // arena floor, sunk 3.6 m below the lawn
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
// white centre line on vehicle roads, merged into one mesh
{
  const lineParts = [];
  for (const r of ROADS) {
    if (r.cls !== 'road') continue;
    for (let i = 0; i + 1 < r.pts.length; i++) {
      const a = r.pts[i], b = r.pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.5) continue;
      const ang = -Math.atan2(dz, dx);
      // dashed: 2 m paint, 2 m gap
      const dashLen = 2.0, gap = 2.0, step = dashLen + gap;
      for (let s = 0; s + dashLen <= len; s += step) {
        const f0 = s / len, f1 = (s + dashLen) / len;
        const x0 = a.x + dx * f0, z0 = a.z + dz * f0;
        const x1 = a.x + dx * f1, z1 = a.z + dz * f1;
        const g = new THREE.BoxGeometry(dashLen, 0.012, 0.12);
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3((x0 + x1) / 2, 0.126, (z0 + z1) / 2),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ang),
          new THREE.Vector3(1, 1, 1));
        g.applyMatrix4(m);
        lineParts.push(g.toNonIndexed());
      }
    }
  }
  if (lineParts.length) {
    const lineMesh = new THREE.Mesh(mergeGeometries(lineParts),
      new THREE.MeshStandardMaterial({ color: '#f4ecd6', roughness: 0.6, emissive: '#f4ecd6', emissiveIntensity: 0.05 }));
    lineMesh.receiveShadow = true;
    scene.add(lineMesh);
  }
}
// concrete kerbs along both edges of every vehicle road, merged into one mesh
{
  const kerbParts = [];
  for (const r of ROADS) {
    if (r.cls !== 'road' || r.id >= 900000000) continue;   // no kerbs on the two gate roads: the entrance apron is open
    for (let i = 0; i + 1 < r.pts.length; i++) {
      const a = r.pts[i], b = r.pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      const ang = -Math.atan2(dz, dx);
      const nx = -dz / len, nz = dx / len;          // unit normal to the segment
      for (const side of [-1, 1]) {
        const off = r.width / 2 + 0.17;
        const g = new THREE.BoxGeometry(len + 0.2, 0.16, 0.34);   // small overlap closes the gap at bends
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3((a.x + b.x) / 2 + nx * off * side, 0.08, (a.z + b.z) / 2 + nz * off * side),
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
      new THREE.MeshStandardMaterial({ color: '#8d897f', roughness: 0.9 }));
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
    const rows = floors ?? Math.max(1, Math.round(h / FLOOR_H));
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

const carPalette = ['#b42828', '#1c467e', '#e8e8e6', '#26272b', '#d99a1f', '#2a6e30', '#7d8288', '#5b2a7a'];
const glassMat = new THREE.MeshStandardMaterial({ color: '#161d24', roughness: 0.12, metalness: 0.5 });
const tyreMat = new THREE.MeshStandardMaterial({ color: '#141517', roughness: 0.95 });
const hubMat = new THREE.MeshStandardMaterial({ color: '#9aa0a6', roughness: 0.4, metalness: 0.6 });
const lightFrontMat = new THREE.MeshStandardMaterial({ color: '#fff6dc', emissive: '#ffe9b0', emissiveIntensity: 0.2, roughness: 0.3 });
const lightRearMat = new THREE.MeshStandardMaterial({ color: '#b01818', emissive: '#ff2a1a', emissiveIntensity: 0.25, roughness: 0.4 });
const wheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.22, 16).rotateX(Math.PI / 2);
const hubGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.23, 10).rotateX(Math.PI / 2);
// tapered cabin: a box whose top is pulled in, so it reads as a car roof rather than a crate
const cabinGeo = (() => {
  const g = new THREE.BoxGeometry(2.35, 0.68, 1.64);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) > 0) { p.setX(i, p.getX(i) * 0.72 - 0.06); p.setZ(i, p.getZ(i) * 0.88); }
  }
  g.computeVertexNormals();
  return g;
})();
function makeCar(color) {
  const g = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.32, metalness: 0.35 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(4.25, 0.58, 1.84), paint);
  body.position.y = 0.62; body.castShadow = body.receiveShadow = true;
  const sill = new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.26, 1.66), new THREE.MeshStandardMaterial({ color: '#1d1e21', roughness: 0.8 }));
  sill.position.y = 0.38;
  const cabin = new THREE.Mesh(cabinGeo, glassMat);
  cabin.position.set(-0.18, 1.24, 0); cabin.castShadow = true;
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.06, 1.44), paint);
  roof.position.set(-0.24, 1.58, 0); roof.castShadow = true;
  g.add(body, sill, cabin, roof);
  for (const sx of [-1.35, 1.35]) for (const sz of [-0.86, 0.86]) {
    const w = new THREE.Mesh(wheelGeo, tyreMat); w.position.set(sx, 0.33, sz); w.castShadow = true;
    const h = new THREE.Mesh(hubGeo, hubMat); h.position.set(sx, 0.33, sz);
    g.add(w, h);
  }
  for (const sz of [-0.62, 0.62]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.34), lightFrontMat); hl.position.set(2.12, 0.68, sz); g.add(hl);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.14, 0.3), lightRearMat); tl.position.set(-2.12, 0.7, sz); g.add(tl);
  }
  const bumperF = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.2, 1.78), new THREE.MeshStandardMaterial({ color: '#202226', roughness: 0.7 })); bumperF.position.set(2.1, 0.42, 0);
  const bumperR = bumperF.clone(); bumperR.position.x = -2.1;
  g.add(bumperF, bumperR);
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
    // Main gate, rebuilt from the street-view photos:
    //  - two pairs of round brick columns with stone ring bands (11.6 m tall)
    //  - a wide arched steel space-frame canopy (42 x 22 m), with floodlight masts along the outer edge
    //  - a brick screen wall on one side carrying the college name board
    //  - a black ornamental iron gate between the inner columns, low brick walls with stone coping
    //  - a brick security cabin with a hipped tiled roof and wide eaves, on a stone plinth with steps
    // Local frame: x = across the road, z = -along (along positive runs into the campus).
    const ax = b.ax, az = b.az;
    const ang = Math.atan2(-az, ax);
    const G = new THREE.Group();
    const P = (across, along, y) => new THREE.Vector3(across, y, -along);
    const brickG = new THREE.MeshStandardMaterial({ color: '#9a4631', roughness: 0.92 });
    const brickDk = new THREE.MeshStandardMaterial({ color: '#7f3a29', roughness: 0.95 });
    const stoneG = new THREE.MeshStandardMaterial({ color: '#8e877b', roughness: 0.95 });
    const creamG = new THREE.MeshStandardMaterial({ color: '#e6dcc8', roughness: 0.8 });
    const steelG = new THREE.MeshStandardMaterial({ color: '#3b4148', roughness: 0.45, metalness: 0.6 });
    const tileG = new THREE.MeshStandardMaterial({ color: '#7c3f2d', roughness: 0.9 });
    const ironG = new THREE.MeshStandardMaterial({ color: '#1e2125', roughness: 0.5, metalness: 0.4 });
    const glassG = new THREE.MeshStandardMaterial({ color: '#2a3540', roughness: 0.15, metalness: 0.5 });
    const addM = (m, mat, x, y, z) => {
      if (mat) m.material = mat;
      if (x !== undefined) m.position.set(x, y, z);
      m.castShadow = m.receiveShadow = true; G.add(m); return m;
    };
    const addB = (across, along, y, w, h, d, mat) => addM(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat), null, across, y, -along);

    // 1. four round brick columns with stone bands (inner pair 13.2 m apart: the entrance road is 12-15 m wide on the satellite)
    for (const aX of [-10.6, -6.6, 6.6, 10.6]) {
      addM(new THREE.Mesh(new THREE.CylinderGeometry(0.92, 1.0, 11.6, 20), brickG), null, aX, 5.8, 0);
      addM(new THREE.Mesh(new THREE.CylinderGeometry(1.18, 1.22, 0.7, 20), stoneG), null, aX, 0.35, 0);
      for (const y of [3.3, 6.3, 9.3]) addM(new THREE.Mesh(new THREE.CylinderGeometry(1.04, 1.04, 0.34, 20), stoneG), null, aX, y, 0);
      addM(new THREE.Mesh(new THREE.CylinderGeometry(1.08, 1.08, 0.3, 20), stoneG), null, aX, 11.55, 0);
    }

    // 2. arched steel space-frame canopy over the whole entrance
    const canopyP = (u, v) => {
      const across = -21 + 42 * u;
      return P(across, -11 + 22 * v, 12.4 + 2.4 * (2 * u - 1) ** 2 - 0.9 * (2 * v - 1) ** 2);
    };
    addM(new THREE.Mesh(latticeGeo(canopyP, 18, 10, 0.15), steelG));
    // heavier edge beams and two main ribs
    {
      const parts = [];
      const beam = (a, b, t) => { const g = barGeo(a, b, t); if (g) parts.push(g); };
      for (let k = 0; k < 5; k++) {
        const [v0, v1] = [k / 5, (k + 1) / 5];
        beam(canopyP(0, v0), canopyP(0, v1), 0.32); beam(canopyP(1, v0), canopyP(1, v1), 0.32);
      }
      for (let k = 0; k < 10; k++) {
        const [u0, u1] = [k / 10, (k + 1) / 10];
        beam(canopyP(u0, 0), canopyP(u1, 0), 0.32); beam(canopyP(u0, 1), canopyP(u1, 1), 0.32);
      }
      beam(canopyP(0, 0), canopyP(0, 1), 0.3); beam(canopyP(1, 0), canopyP(1, 1), 0.3);
      addM(new THREE.Mesh(mergeGeometries(parts), steelG));
    }
    // floodlight masts on the outer edge of the canopy, as in the photo
    for (const u of [0.18, 0.34, 0.5, 0.66, 0.82]) {
      const base = canopyP(u, 0);
      addB(base.x, -11, base.y + 1.1, 0.1, 2.2, 0.1, steelG);
      const head = addB(base.x, -11, base.y + 2.3, 0.6, 0.3, 0.4, steelG);
      head.rotation.x = 0.5;
    }

    // 3. brick screen wall with the college name board (on the left side), between brick fins
    addB(-16.4, 2.8, 3.7, 10.4, 7.4, 0.55, brickDk);
    for (let x = -21.2; x <= -11.61; x += 1.2) addB(x, 2.8, 3.8, 0.3, 7.6, 1.15, brickG);
    addB(-16.4, 2.8, 7.68, 10.8, 0.26, 1.25, creamG);
    {
      const signMat = new THREE.MeshStandardMaterial({ map: signTexture('AJAY KUMAR GARG ENGINEERING COLLEGE', { size: 88, sub: 'AKGEC  ·  GHAZIABAD' }), roughness: 0.7, side: THREE.DoubleSide });
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 2.5), signMat);
      sign.position.set(-16.4, 5.35, -2.8 - 0.3); sign.rotation.y = Math.PI;
      G.add(sign);
      const sign2 = sign.clone(); sign2.position.z = -2.8 + 0.3; sign2.rotation.y = 0; G.add(sign2);
    }

    // 4. black ornamental iron gate between the inner columns
    {
      const parts = [];
      for (let x = -5.5; x <= 5.51; x += 0.3) { const g = barGeo(P(x, -0.3, 0.16), P(x, -0.3, 2.55), 0.05); if (g) parts.push(g); }
      for (const y of [0.34, 1.92, 2.58]) { const g = barGeo(P(-5.6, -0.3, y), P(5.6, -0.3, y), 0.08); if (g) parts.push(g); }
      for (let x = -5.2; x <= 5.21; x += 0.65) {
        const ring = new THREE.TorusGeometry(0.26, 0.04, 6, 14).toNonIndexed();
        ring.translate(x, 2.1, 0.3); parts.push(ring);
      }
      addM(new THREE.Mesh(mergeGeometries(parts), ironG));
    }

    // 5. low brick boundary walls with stone coping, flanking the entrance
    for (const s of [-1, 1]) {
      addB(s * 16.35, 0, 0.78, 9.3, 1.55, 0.5, brickDk);
      addB(s * 16.35, 0, 1.64, 9.4, 0.16, 0.66, stoneG);
      addB(s * 21.3, 0, 1.05, 0.95, 2.1, 0.95, brickG);
      addB(s * 21.3, 0, 2.2, 1.15, 0.22, 1.15, creamG);
    }

    // 6. security cabin: brick walls, hipped terracotta roof, wide cream eaves, stone plinth and steps
    {
      const cX = 14.6, cL = 5.6;
      addB(cX, cL, 0.11, 7.0, 0.22, 6.0, stoneG);                       // plinth
      addB(cX, cL, 1.75, 4.4, 3.1, 3.8, brickG);                        // cabin walls
      for (const w of [-1.0, 1.0]) {
        addB(cX + w, cL + 1.92, 2.0, 1.3, 1.15, 0.08, glassG);         // windows on the front
        addB(cX + w, cL - 1.92, 2.0, 1.3, 1.15, 0.08, glassG);
      }
      addB(cX + 2.22, cL, 1.55, 0.08, 2.3, 0.95, ironG);               // door on the side
      addB(cX, cL, 3.4, 6.1, 0.18, 5.5, creamG);                       // wide eaves slab
      const hip = addM(new THREE.Mesh(new THREE.ConeGeometry(4.25, 1.5, 4), tileG), null, cX, 4.2, -cL);
      hip.rotation.y = Math.PI / 4; hip.scale.set(1.0, 1, 0.9);
      // low stone parapet round the plinth, with an opening for the steps
      for (const s of [-1, 1]) addB(cX + s * 3.35, cL, 0.62, 0.3, 0.6, 5.6, stoneG);
      addB(cX, cL - 2.85, 0.62, 7.0, 0.6, 0.3, stoneG);
      for (const s of [-1, 1]) addB(cX + s * 2.2, cL + 2.85, 0.62, 2.4, 0.6, 0.3, stoneG);
      for (let k = 0; k < 3; k++) addB(cX, cL + 3.1 + k * 0.34, 0.15 - k * 0.07, 2.4, 0.14, 0.36, stoneG);   // steps
      // railings on the parapet
      const rail = [];
      for (const s of [-1, 1]) {
        const a = P(cX + s * 3.35, cL - 2.8, 1.55), b2 = P(cX + s * 3.35, cL + 2.8, 1.55);
        const g = barGeo(a, b2, 0.07); if (g) rail.push(g);
        for (let k = 0; k <= 4; k++) {
          const p = P(cX + s * 3.35, cL - 2.8 + k * 1.4, 0.0);
          const post = barGeo(new THREE.Vector3(p.x, 0.9, p.z), new THREE.Vector3(p.x, 1.55, p.z), 0.06); if (post) rail.push(post);
        }
      }
      const gr = barGeo(P(cX - 3.35, cL - 2.85, 1.55), P(cX + 3.35, cL - 2.85, 1.55), 0.07); if (gr) rail.push(gr);
      addM(new THREE.Mesh(mergeGeometries(rail), steelG));
    }

    // 7. twin-arm cream street lamps inside the gate
    for (const s of [-1, 1]) {
      addM(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, 6.2, 10), creamG), null, s * 8.0, 3.1, -8.5);
      addB(s * 8.0, 8.5, 6.1, 2.0, 0.09, 0.09, creamG);
      for (const e of [-0.95, 0.95]) {
        const lamp = addM(new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8), creamG), null, s * 8.0 + e, 6.0, -8.5);
        lamp.userData.lamp = true;
      }
    }

    const pickBox = new THREE.Mesh(new THREE.BoxGeometry(44, 0.1, 24), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 }));
    pickBox.position.y = 0.05; G.add(pickBox);
    pickBox.userData.building = b; pick.push(pickBox);
    G.position.set(cx, 0, cz);
    G.rotation.y = ang;
    G.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    pickBox.castShadow = pickBox.receiveShadow = false;
    scene.add(G);
    b.top = 16;
    mesh = null;
  }
  if (mesh) {
    mesh.userData.building = b;
    scene.add(mesh);
    pick.push(mesh);
  }
}


// ---- roof details (Level 3): parapets on academic and hostel blocks, plus the water tank on the Water Tank block (OSM: storage_tank).
const tankMat = new THREE.MeshStandardMaterial({ color: '#c9ced6', roughness: 0.6, metalness: 0.2 });
const PARAPET_TYPES = new Set(['Academic', 'Hostel']);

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
    // elevated green steel tank, as in the aerial photo: cylindrical drum with a conical bottom, on four braced legs
    const tankG = new THREE.Group();
    const green = new THREE.MeshStandardMaterial({ color: '#6f8f7a', roughness: 0.55, metalness: 0.3 });
    const steelM = new THREE.MeshStandardMaterial({ color: '#4a5058', roughness: 0.5, metalness: 0.5 });
    const legH = 7.5, r = 3.0;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.28, legH, 0.28), steelM);
      leg.position.set(sx * 2.0, legH / 2, sz * 2.0); tankG.add(leg);
    }
    for (let k = 1; k <= 3; k++) for (const s of [-1, 1]) {
      const brace = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.1, 0.1), steelM); brace.position.set(0, (legH * k) / 4, s * 2.0); tankG.add(brace);
      const brace2 = brace.clone(); brace2.rotation.y = Math.PI / 2; brace2.position.set(s * 2.0, (legH * k) / 4, 0); tankG.add(brace2);
    }
    const ring = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.25, 4.4), steelM); ring.position.y = legH; tankG.add(ring);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, 1.4, 24), green); cone.rotation.x = Math.PI; cone.position.y = legH + 0.7; tankG.add(cone);
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 4.6, 24), green); drum.position.y = legH + 1.4 + 2.3; tankG.add(drum);
    for (const y of [legH + 2.2, legH + 4.2, legH + 5.6]) {
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(r + 0.04, 0.07, 6, 28), steelM); hoop.rotation.x = Math.PI / 2; hoop.position.y = y; tankG.add(hoop);
    }
    const cap = new THREE.Mesh(new THREE.ConeGeometry(r + 0.25, 1.1, 24), green); cap.position.y = legH + 6.0 + 0.55; tankG.add(cap);
    tankG.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    tankG.position.set(b.cx, top, b.cz);
    scene.add(tankG);
    return;
  }
  if (!PARAPET_TYPES.has(b.type)) return;
  addParapet(b, top);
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
      bands.push(boxAt(L, 0.45, 0.5, mx + nx * 0.25, f * FLOOR_H, mz + nz * 0.25, ang));
    }
    // balconies: one bay per 4 m, at each floor line above the ground floor
    const bays = Math.max(1, Math.floor(L / 4));
    for (let k = 0; k < bays; k++) {
      const t = (k + 0.5) / bays;
      const px = ax + dx * t, pz = az + dz * t;
      const bw = (L / bays) * 0.8;
      for (let f = 1; f < floors; f++) {
        slabs.push(boxAt(bw, 0.25, 1.4, px + nx * 0.7, f * FLOOR_H, pz + nz * 0.7, ang));
        rails.push(boxAt(bw, 0.9, 0.06, px + nx * 1.35, f * FLOOR_H + 0.6, pz + nz * 1.35, ang));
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
  const floors = b.floors ?? Math.max(1, Math.round((b.h ?? 10) / FLOOR_H));
  const h = b.h ?? floors * FLOOR_H;
  addRoofDetails(b, h);
  const color = b.color ?? TYPE_COLORS[b.type] ?? '#e0ddd5';
  const tex = facadeTextures(color, b.facade);
  if (b.shape || b.poly) {
    // U / L / OSM footprints: extrude the outline (same materials as the box version)
    const roofM = roofMaterial(b.roofColor, 1 / 8, 1 / 8);
    const wallM = facadeMaterial(tex, 1, h, floors);
    // ExtrudeGeometry UVs: u runs along the outline, v runs up the extrusion depth (= height)
    for (const t of [wallM.map, wallM.emissiveMap]) t.repeat.set(1 / 4, floors / h);
    const outline = new THREE.Shape(footprintPolygon(b).map(([x, z]) => new THREE.Vector2(x, -z)));
    if (b.id === 'mech') {
      // the OSM Mechanical Block outline includes the open amphitheatre courtyard: cut the bowl out of it
      const am = BUILDINGS.find((q) => q.kind === 'amphi');
      if (am) { const hole = new THREE.Path(); hole.absarc(am.cx, -am.cz, 24, 0, Math.PI * 2, true); outline.holes.push(hole); }
    }
    const geo = new THREE.ExtrudeGeometry(outline, { depth: h, bevelEnabled: false }).rotateX(-Math.PI / 2);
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
  const side = (len) => facadeMaterial(tex, len, h, floors);
  const roof = roofMaterial(b.roofColor, Math.max(1, b.w / 8), Math.max(1, b.d / 8));
  const mats = [side(b.d), side(b.d), roof, roof, side(b.w), side(b.w)];
  const mesh = new THREE.Mesh(geo, mats);
  mesh.position.set(b.cx, 0, b.cz);
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.userData.building = b;
  scene.add(mesh);
  pick.push(mesh);
  b.top = h;
}

// Lecture Complex, rebuilt from the four photos: three storeys in a cream concrete frame on a
// curved (crescent) brick body; round cream columns with cantilevered floor bands and white
// railings; brick end towers with tall cream fins and stacked louvred windows; an external
// brick stair tower; and the raised curved walkway on brick piers with cream lamp posts in front.
function addArc(b) {
  const floors = b.floors ?? 3, h = floors * FLOOR_H;
  const rx = b.w / 2 - 1, rz = b.d / 2 - 1, T = 13;
  const riX = Math.max(3, rx - T), riZ = Math.max(2, rz - T);
  const seg = 36;
  const cream = new THREE.MeshStandardMaterial({ color: '#e3d9c2', roughness: 0.75 });
  const white = new THREE.MeshStandardMaterial({ color: '#eef0ee', roughness: 0.4, metalness: 0.3 });
  const brick = new THREE.MeshStandardMaterial({ color: '#9a4631', roughness: 0.9 });
  const brickDk = new THREE.MeshStandardMaterial({ color: '#7f3a29', roughness: 0.92 });
  const louvre = new THREE.MeshStandardMaterial({ color: '#465468', roughness: 0.55, metalness: 0.25 });
  const lampC = new THREE.MeshStandardMaterial({ color: '#efe7d2', roughness: 0.6 });
  const tex = facadeTextures(BRICK, 'brick');
  const wallM = facadeMaterial(tex, 1, h, floors);
  for (const t of [wallM.map, wallM.emissiveMap, wallM.normalMap, wallM.roughnessMap]) t.repeat.set(1 / 4, floors / h);
  const roofM = roofMaterial(b.roofColor, 1 / 8, 1 / 8);

  // shape helpers in the world plane (x east, +z south); extruded upward
  const arcShape = (ox, oz, ix, iz, a0 = 0, a1 = Math.PI) => {
    const s = new THREE.Shape();
    for (let i = 0; i <= seg; i++) { const a = a0 + ((a1 - a0) * i) / seg; const x = ox * Math.cos(a), z = oz * Math.sin(a); i ? s.lineTo(x, -z) : s.moveTo(x, -z); }
    for (let i = seg; i >= 0; i--) { const a = a0 + ((a1 - a0) * i) / seg; s.lineTo(ix * Math.cos(a), -iz * Math.sin(a)); }
    return s;
  };
  const extrude = (shape, depth, y0 = 0) => new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 4 }).rotateX(-Math.PI / 2).translate(0, y0, 0);

  const G = new THREE.Group();
  // curved brick body with the brick window facade
  const body = new THREE.Mesh(extrude(arcShape(rx, rz, riX, riZ), h), [roofM, wallM]);
  body.castShadow = body.receiveShadow = true;
  body.userData.building = b;
  G.add(body); pick.push(body);
  // cream slab bands at each floor and a deeper roof parapet, projecting past the brick face
  for (let f = 1; f <= floors; f++) {
    const depth = f === floors ? 0.85 : 0.42;
    G.add(new THREE.Mesh(extrude(arcShape(rx + 0.98, rz + 0.98, rx - 0.5, Math.max(1.5, rz - 0.5)), depth, f * FLOOR_H - depth), cream));
  }
  // round cream columns along the outer curve, one bay every ~4.5 m
  const aLen = Math.PI * ((3 * (rx + rz + 1.1)) / 2 - Math.sqrt((rx + 0.55) * (rz + 0.55))) / 2;   // half the ellipse perimeter
  const bays = Math.max(6, Math.round(aLen / 4.5));
  for (let i = 0; i <= bays; i++) {
    const a = 0.03 * Math.PI + (0.94 * Math.PI * i) / bays;
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.32, h, 12), cream);
    col.position.set((rx + 0.55) * Math.cos(a), h / 2, (rz + 0.55) * Math.sin(a));
    G.add(col);
  }
  // white corridor railings between the columns at every floor, and along the roof edge
  const addRail = (ax, az, y) => {
    const pts = [];
    for (let i = 0; i <= 30; i++) { const a = 0.02 * Math.PI + (0.96 * Math.PI * i) / 30; pts.push(new THREE.Vector3(ax * Math.cos(a), y, az * Math.sin(a))); }
    const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 60, 0.04, 5), white);
    m.castShadow = true; G.add(m);
  };
  for (let f = 1; f < floors; f++) for (const dy of [0.32, 0.72, 1.12]) addRail(rx + 0.9, rz + 0.9, f * FLOOR_H + dy);
  addRail(rx + 0.9, rz + 0.9, h + 0.82);

  // ground-level brick colonnade under a curved cream walkway on the outer curve (photo 133623)
  {
    const PW = 2.6, WY = 1.0;                       // walkway projection and its height above the lawn
    const ox = rx + 0.98 + PW, oz = rz + 0.98 + PW;
    const walk = new THREE.Mesh(extrude(arcShape(ox, oz, rx + 0.98, rz + 0.98), 0.3, WY), cream);
    walk.castShadow = walk.receiveShadow = true; G.add(walk);
    // brick piers every ~4 m carry the walkway, each capped in cream
    const pRx = ox - 0.45, pRz = oz - 0.45, pairs = Math.max(8, Math.round(aLen / 4));
    for (let i = 0; i <= pairs; i++) {
      const a = 0.04 * Math.PI + (0.92 * Math.PI * i) / pairs;
      const px = pRx * Math.cos(a), pz = pRz * Math.sin(a);
      const pier = new THREE.Mesh(new THREE.BoxGeometry(0.6, WY, 0.6), brick);
      pier.position.set(px, WY / 2, pz); pier.rotation.y = -Math.atan2(pz / pRz, px / pRx); pier.castShadow = pier.receiveShadow = true; G.add(pier);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.14, 0.72), cream);
      cap.position.set(px, WY + 0.07, pz); cap.rotation.y = pier.rotation.y; G.add(cap);
    }
    // white balustrade on the walkway's outer edge
    for (const dy of [0.35, 0.9]) addRail(ox - 0.15, oz - 0.15, WY + dy);
  }

  // brick end towers: tall cream corner fins, cream floor bands and stacked louvred windows
  for (const s of [-1, 1]) {
    const tx = s * (rx - 3.2), tz = 2.6, tw = 5.2, td = 11.0, th = h + 2.0;
    const twr = new THREE.Mesh(new THREE.BoxGeometry(tw, th, td), brickDk);
    twr.position.set(tx, th / 2, tz); twr.castShadow = twr.receiveShadow = true; G.add(twr);
    for (const ez of [-1, 1]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.55, th + 0.5, 0.55), cream);
      fin.position.set(tx + s * (tw / 2 - 0.2), (th + 0.5) / 2, tz + ez * (td / 2 - 0.2)); fin.castShadow = true; G.add(fin);
    }
    for (let f = 1; f <= floors; f++) {
      const band = new THREE.Mesh(new THREE.BoxGeometry(tw + 0.3, 0.3, td + 0.24), cream);
      band.position.set(tx, f * FLOOR_H, tz); G.add(band);
    }
    for (let f = 0; f < floors; f++) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(tw - 1.6, FLOOR_H - 1.2, 0.12), louvre);
      win.position.set(tx, f * FLOOR_H + FLOOR_H * 0.58, tz + td / 2 + 0.07); G.add(win);
      const frame = new THREE.Mesh(new THREE.BoxGeometry(tw - 1.4, 0.14, 0.18), white);
      frame.position.set(tx, f * FLOOR_H + FLOOR_H * 0.58 + (FLOOR_H - 1.2) / 2, tz + td / 2 + 0.08); G.add(frame);
    }
  }

  // external brick stair tower with a cream cap (near the right end, as in the side photo)
  {
    const a = 0.16 * Math.PI;
    const stair = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, h + 1.0, 16), brick);
    stair.position.set((rx + 1.6) * Math.cos(a), (h + 1.0) / 2, (rz + 1.6) * Math.sin(a)); G.add(stair);
    const capS = new THREE.Mesh(new THREE.CylinderGeometry(2.05, 2.05, 0.35, 16), cream);
    capS.position.set(stair.position.x, h + 1.05, stair.position.z); G.add(capS);
  }

  // raised curved walkway in front: cream deck on brick piers with cream caps, white railings, lamp posts
  {
    const woX = rx + 13.6, woZ = rz + 13.6, wiX = rx + 11.0, wiZ = rz + 11.0, DECK_Y = 4.2;
    const a0 = 0.05 * Math.PI, a1 = 0.95 * Math.PI;
    const deck = new THREE.Mesh(extrude(arcShape(woX, woZ, wiX, wiZ, a0, a1), 0.4, DECK_Y), cream);
    deck.castShadow = deck.receiveShadow = true; G.add(deck);
    const mX = (woX + wiX) / 2, mZ = (woZ + wiZ) / 2;
    for (const dy of [0.45, 0.85, 1.25]) {
      const pts = [];
      for (let i = 0; i <= 30; i++) { const a = a0 + ((a1 - a0) * i) / 30; pts.push(new THREE.Vector3(mX * Math.cos(a), DECK_Y + 0.4 + dy, mZ * Math.sin(a))); }
      const rail = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 60, 0.045, 5), white);
      rail.castShadow = true; G.add(rail);
    }
    const piers = Math.max(6, Math.round((a1 - a0) / 0.105));
    for (let i = 0; i <= piers; i++) {
      const a = a0 + ((a1 - a0) * i) / piers;
      const px = (mX - 0.6) * Math.cos(a), pz = (mZ - 0.6) * Math.sin(a);
      const pier = new THREE.Mesh(new THREE.BoxGeometry(1.05, DECK_Y, 1.05), brick);
      pier.position.set(px, DECK_Y / 2, pz); G.add(pier);
      const capP = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.28, 1.3), cream);
      capP.position.set(px, DECK_Y - 0.14, pz); G.add(capP);
      if (i % 2 === 0) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 2.3, 8), lampC);
        post.position.set(px, DECK_Y + 1.15, pz); G.add(post);
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 8), lampC);
        lamp.position.set(px, DECK_Y + 2.4, pz); G.add(lamp);
      }
    }
  }

  // the LECTURE THEATRES sign board on a brick plinth in the forecourt
  {
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.5, 0.12), new THREE.MeshStandardMaterial({
      map: signTexture('LECTURE THEATRES', { w: 512, h: 256, bg: '#f2efe6', fg: '#26324a', size: 64, family: 'system-ui, sans-serif' }), roughness: 0.7 }));
    board.position.set(-2.0, 1.35, rz + 17.5); board.rotation.x = -0.25; board.castShadow = true; G.add(board);
    const stand = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.6, 0.5), brick);
    stand.position.set(-2.0, 0.3, rz + 17.3); G.add(stand);
  }

  G.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  body.userData.building = b;
  G.rotation.y = Math.PI;   // concave (theatre) side faces north, where the path passes in front
  G.position.set(b.cx, 0, b.cz);
  scene.add(G);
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

// Amphitheatre, rebuilt from its two photos: a sunken bowl with nine curved brick seating
// tiers (grass strips, stone benches, two radial stairs), a circular stage against a brick
// backstage block wrapped by a curved cream veranda with railings, a big curved steel
// space-frame shell sweeping over the building, and two tall black lattice masts on stone
// plinths in the bowl. Local frame: stage to the north (-z).
function addAmphi(b) {
  const G = new THREE.Group();
  const floorY = AMPHI_FLOOR;                 // -1.55 m, the sunken arena floor
  const seg = 36;
  const stone = new THREE.MeshStandardMaterial({ color: '#b3a795', roughness: 0.9 });
  const stoneDk = new THREE.MeshStandardMaterial({ color: '#8c8274', roughness: 0.92 });
  const seatTop = new THREE.MeshStandardMaterial({ color: '#a2543c', roughness: 0.88 });
  const grass = new THREE.MeshStandardMaterial({ color: '#5f8a45', roughness: 1 });
  const brickM = new THREE.MeshStandardMaterial({ color: '#9a4631', roughness: 0.9 });
  const brickDk = new THREE.MeshStandardMaterial({ color: '#7f3a29', roughness: 0.92 });
  const creamM = new THREE.MeshStandardMaterial({ color: '#ddd3bd', roughness: 0.8 });
  const steelM = new THREE.MeshStandardMaterial({ color: '#3b4148', roughness: 0.45, metalness: 0.6 });
  const concrete = new THREE.MeshStandardMaterial({ color: '#b9b2a4', roughness: 0.9 });
  const white = new THREE.MeshStandardMaterial({ color: '#e6e8e6', roughness: 0.4, metalness: 0.3 });

  // ring sector in the world plane (x east, +z south), extruded upward from y0
  const ringShape = (ri, ro, a0, a1, czOff = 0) => {
    const s = new THREE.Shape();
    for (let i = 0; i <= seg; i++) { const a = a0 + ((a1 - a0) * i) / seg; const x = ro * Math.cos(a), z = czOff + ro * Math.sin(a); i ? s.lineTo(x, -z) : s.moveTo(x, -z); }
    for (let i = seg; i >= 0; i--) { const a = a0 + ((a1 - a0) * i) / seg; s.lineTo(ri * Math.cos(a), -(czOff + ri * Math.sin(a))); }
    return s;
  };
  const extrude = (shape, depth, y0) => new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 4 }).rotateX(-Math.PI / 2).translate(0, y0, 0);
  const add = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.castShadow = m.receiveShadow = true; G.add(m); return m; };

  // arena floor and brick-paved apron around the bowl
  add(new THREE.CircleGeometry(AMPHI_R, 48).rotateX(-Math.PI / 2).translate(0, floorY, 0), stoneDk);
  {
    const apron = new THREE.Mesh(new THREE.RingGeometry(AMPHI_R - 1.2, AMPHI_R + 2.2, 48).rotateX(-Math.PI / 2), newSurface(cloneTex(paveBase, 12, 12), 0.9));
    apron.position.y = 0.035; apron.receiveShadow = true; G.add(apron);
  }

  // seating: nine tiers, split by two radial stairs at 0.28 pi and 0.72 pi
  const TIERS = 9, INNER = 8.6, TREAD = 1.32, RISE = 0.33, BASE = 0.3;   // top tier ends about 0.3 m below the lawn
  const a0 = -0.05 * Math.PI, a1 = 1.05 * Math.PI;
  const stairsAng = [0.28 * Math.PI, 0.72 * Math.PI];
  const tierTop = (i) => floorY + BASE + (i + 1) * RISE;
  const spansFor = (gapHalfRad) => {
    const g = gapHalfRad;
    return [[a0, stairsAng[0] - g], [stairsAng[0] + g, stairsAng[1] - g], [stairsAng[1] + g, a1]];
  };
  for (let i = 0; i < TIERS; i++) {
    const ri = INNER + i * TREAD, ro = ri + TREAD, top = tierTop(i);
    for (const [s0, s1] of spansFor(0.5 / ri)) {
      add(extrude(ringShape(ri, ro, s0, s1), top - floorY, floorY), [seatTop, stone]);
      if (i % 2 === 1) add(extrude(ringShape(ri + 0.56, ri + 1.02, s0, s1), 0.04, top + 0.005), [grass, grass]);
    }
    // stone benches on the wider tiers
    if (i >= 2 && i % 2 === 0) {
      for (const a of [0.1, 0.4, 0.6, 0.9]) {
        const ang = a * Math.PI, rm = ri + TREAD / 2;
        const bench = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.16, 0.55), stoneDk);
        bench.position.set(rm * Math.cos(ang), top + 0.08, rm * Math.sin(ang));
        bench.rotation.y = -(Math.PI / 2 + ang); bench.castShadow = bench.receiveShadow = true; G.add(bench);
      }
    }
  }
  // two radial stairs: stone treads climbing from the arena floor to the lawn
  for (const aS of stairsAng) {
    for (let k = 0; k < TIERS; k++) {
      const r = INNER + (k + 0.5) * TREAD, top = tierTop(k);
      const tread = new THREE.Mesh(new THREE.BoxGeometry(1.0, top - floorY, TREAD), concrete);
      tread.position.set(r * Math.cos(aS), (top + floorY) / 2, r * Math.sin(aS));
      tread.rotation.y = -(Math.PI / 2 + aS); tread.castShadow = tread.receiveShadow = true; G.add(tread);
    }
  }

  // stage: a low circular concrete platform against the backstage building
  {
    const stage = new THREE.Mesh(new THREE.CylinderGeometry(10.5, 10.5, 1.1, 40, 1, false, -Math.PI / 2, Math.PI), concrete);
    stage.position.set(0, floorY + 0.55, -12.0); stage.castShadow = stage.receiveShadow = true; G.add(stage);
    for (const z of [-4.2, -6.4, -8.6]) add(new THREE.BoxGeometry(14, 0.03, 0.06).translate(0, floorY + 1.11, z), stoneDk);
  }

  // backstage block: brick, like the campus buildings
  add(new THREE.BoxGeometry(22, 8.2, 9).translate(0, 4.1, -20.5), facadeMaterial(facadeTextures(BRICK, 'brick'), 22, 8.2, 2));
  add(new THREE.BoxGeometry(22.6, 0.3, 9.6).translate(0, 8.3, -20.5), creamM);

  // curved cream veranda around the stage front, on stone-clad brick piers
  {
    const CZ = -2.5, R = 13.6, va = 0.42 * Math.PI;    // arc centred on the stage side (angle -pi/2)
    const b0 = -Math.PI / 2 - va, b1 = -Math.PI / 2 + va;
    for (let i = 0; i <= 10; i++) {
      const a = b0 + ((b1 - b0) * i) / 10;
      const px = R * Math.cos(a), pz = CZ + R * Math.sin(a);
      const pier = new THREE.Mesh(new THREE.BoxGeometry(0.75, 3.4, 0.6), brickDk);
      pier.position.set(px, 1.7, pz); pier.rotation.y = -(Math.PI / 2 + a); pier.castShadow = true; G.add(pier);
      const clad = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.5, 0.75), stoneDk);
      clad.position.set(px, 0.8, pz); clad.rotation.y = -(Math.PI / 2 + a); G.add(clad);
    }
    // cream beam, balcony slab and recessed upper brick wall
    add(extrude(ringShape(R - 1.0, R + 0.8, b0, b1, CZ), 0.5, 3.4), creamM);
    add(extrude(ringShape(R - 1.6, R + 1.4, b0, b1, CZ), 0.3, 3.9), creamM);
    add(extrude(ringShape(R - 1.3, R - 0.7, b0, b1, CZ), 3.3, 4.2), brickM);
    add(extrude(ringShape(R - 1.9, R + 0.7, b0, b1, CZ), 0.5, 7.5), creamM);
    for (const dy of [0.35, 0.75, 1.15]) {
      const pts = [];
      for (let i = 0; i <= 24; i++) { const a = b0 + ((b1 - b0) * i) / 24; pts.push(new THREE.Vector3((R + 1.0) * Math.cos(a), 4.2 + dy, CZ + (R + 1.0) * Math.sin(a))); }
      const rail = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.045, 5), white);
      rail.castShadow = true; G.add(rail);
    }
  }

  // big curved steel space-frame shell sweeping over the stage building
  const shellP = (u, v) => new THREE.Vector3(-15 + 30 * u, 10.2 + 5.6 * v + 1.5 * (2 * u - 1) ** 2, -10.5 - 11 * v);
  add(latticeGeo(shellP, 18, 8, 0.11), steelM);
  {
    const parts = [];
    const beam = (a, b, t) => { const g = barGeo(a, b, t); if (g) parts.push(g); };
    for (let k = 0; k < 5; k++) { const [v0, v1] = [k / 5, (k + 1) / 5]; beam(shellP(0, v0), shellP(0, v1), 0.28); beam(shellP(1, v0), shellP(1, v1), 0.28); }
    for (let k = 0; k < 10; k++) { const [u0, u1] = [k / 10, (k + 1) / 10]; beam(shellP(u0, 0), shellP(u1, 0), 0.28); beam(shellP(u0, 1), shellP(u1, 1), 0.28); }
    add(mergeGeometries(parts), steelM);
    // four steel columns carrying the shell
    for (const [u, v] of [[0.08, 0.92], [0.92, 0.92], [0.3, 0.55], [0.7, 0.55]]) {
      const topP = shellP(u, v), botP = new THREE.Vector3(topP.x, 0, topP.z);
      const g = barGeo(botP, topP, 0.2); if (g) { const m = new THREE.Mesh(g, steelM); m.castShadow = true; G.add(m); }
    }
  }

  // two tall black lattice masts on stone plinths in the bowl
  for (const mx of [-3.8, 3.8]) {
    const mz = 2.2, baseTop = floorY + 0.95;
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.95, 2.8), stoneDk);
    plinth.position.set(mx, floorY + 0.475, mz); plinth.castShadow = plinth.receiveShadow = true; G.add(plinth);
    const parts = [];
    const H = 13.2, hs = 0.36;
    const corners = [[-hs, -hs], [hs, -hs], [hs, hs], [-hs, hs]];
    for (const [dx, dz] of corners) { const g = barGeo(new THREE.Vector3(mx + dx, baseTop, mz + dz), new THREE.Vector3(mx + dx, baseTop + H, mz + dz), 0.08); if (g) parts.push(g); }
    for (let y = 0.6; y < H; y += 1.25) {
      for (let c = 0; c < 4; c++) {
        const [ax2, az2] = corners[c], [bx2, bz2] = corners[(c + 1) % 4];
        const g = barGeo(new THREE.Vector3(mx + ax2, baseTop + y, mz + az2), new THREE.Vector3(mx + bx2, baseTop + y, mz + bz2), 0.05);
        if (g) parts.push(g);
        const g2 = barGeo(new THREE.Vector3(mx + ax2, baseTop + y, mz + az2), new THREE.Vector3(mx + bx2, baseTop + y + 1.25, mz + bz2), 0.045);
        if (g2) parts.push(g2);
      }
    }
    const mast = new THREE.Mesh(mergeGeometries(parts), steelM); mast.castShadow = true; G.add(mast);
    // floodlight pair on top
    for (const dx of [-0.5, 0.5]) {
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.3, 0.3), steelM);
      head.position.set(mx + dx, baseTop + H + 0.15, mz); head.rotation.x = 0.5; G.add(head);
    }
  }

  G.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  G.position.set(b.cx, 0, b.cz);
  scene.add(G);
  G.children.forEach((o) => { if (o.isMesh) { o.userData.building = b; if (!pick.includes(o)) pick.push(o); } });
  b.top = 17;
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
  if (b.kind === 'building' || b.kind === 'arc') {
    solids.push(...footprintRects(b));
  }
  if (b.kind === 'building') addBuilding(b);
  else if (b.kind === 'arc') addArc(b);
  else if (b.kind === 'amphi') addAmphi(b);
  else addZone(b);
  const top = (b.kind === 'building' || b.kind === 'arc') ? (b.h ?? b.floors * FLOOR_H) : (b.kind === 'amphi' ? 20 : b.kind === 'gate' ? 17 : 0);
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
const canopyBases = ['#3a7335', '#467f3c', '#31672f'];
function canopyCluster(base) {
  // leaf clusters: a main crown with smaller lobes around it for a natural, irregular silhouette
  const lobes = [[0, 0, 0, 1.0], [0.75, 0.35, 0.25, 0.72], [-0.7, 0.25, -0.35, 0.78],
    [0.15, 0.75, -0.55, 0.62], [-0.25, -0.25, 0.75, 0.66], [0.55, -0.05, -0.7, 0.6],
    [-0.95, -0.35, 0.45, 0.5], [0.9, -0.5, 0.7, 0.48], [0.1, 0.95, 0.6, 0.5], [-0.35, 0.6, -0.95, 0.46]];
  const parts = lobes.map(([x, y, z, r]) => {
    // merge shared corners first, so the lobe shades smoothly instead of showing flat facets
    const g = mergeVertices(lumpy(new THREE.IcosahedronGeometry(3.0 * r, 2)), 1e-3);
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
const canopyMat = withSSS(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), { color: '#8fd05a', strength: 0.35 });
// wind sway on the canopy: a vertex displacement driven by a time uniform, so leaves rustle
const WIND = { time: { value: 0 } };
{
  const prevBefore = canopyMat.onBeforeCompile;
  const prevKey = canopyMat.customProgramCacheKey;
  canopyMat.onBeforeCompile = (shader, renderer) => {
    prevBefore?.(shader, renderer);
    Object.assign(shader.uniforms, WIND);
    if (!shader.vertexShader.includes('uniform float uWindTime')) {
      shader.vertexShader = shader.vertexShader
        .replace('void main() {', 'uniform float uWindTime;\nvoid main() {')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.x += sin(uWindTime * 1.6 + position.y * 0.4 + position.x * 0.25) * 0.18 * clamp(1.0 - (position.y + 4.0) / 12.0, 0.0, 1.0);\ntransformed.z += cos(uWindTime * 1.3 + position.z * 0.3 + position.x * 0.2) * 0.12 * clamp(1.0 - (position.y + 4.0) / 12.0, 0.0, 1.0);');
    }
  };
  canopyMat.customProgramCacheKey = () => (prevKey ? prevKey.call(canopyMat) : '') + '|wind';
  canopyMat.needsUpdate = true;
}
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
  // slight per-tree colour variation, so no two crowns look the same
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const fill = canopyGeos.map(() => 0);
  treeSpecs.forEach((t, i) => {
    trunkInst.setMatrixAt(i, m4.compose(pos.set(t.x, 0, t.z), q.setFromAxisAngle(up, t.ry), sc.setScalar(t.s)));
    const k = fill[t.v]++;
    canopyInst[t.v].setMatrixAt(k, m4.compose(pos.set(t.x, 5.2 * t.s, t.z), q.setFromAxisAngle(up, t.ry), sc.setScalar(t.s)));
    canopyInst[t.v].setColorAt(k, new THREE.Color(rand(0.84, 1.04), rand(0.9, 1.06), rand(0.8, 1.0)));
  });
  for (const im of canopyInst) if (im.instanceColor) im.instanceColor.needsUpdate = true;
  scene.add(trunkInst, ...canopyInst);
}

// instanced foliage: low shrubs over open ground, one draw call (same rules as the tree scatter)
{
  const shrubs = [];
  const inZone = (x, z, pad) => BUILDINGS.some((b) => {
    const hw = b.w / 2 + pad, hd = b.d / 2 + pad;
    return Math.abs(x - b.cx) < hw && Math.abs(z - b.cz) < hd;
  });
  for (let i = 0; i < 9000 && shrubs.length < 850; i++) {
    const x = rand(-370, 350), z = rand(-320, 280);
    if (nearRoad(x, z, 3) || inZone(x, z, 3)) continue;
    shrubs.push({ x, z, s: rand(0.6, 1.3), c: new THREE.Color().setHSL(rand(0.22, 0.3), rand(0.45, 0.6), rand(0.2, 0.36)) });
  }
  // each shrub is three overlapping lobes, so it reads as a bush rather than a ball
  const geo = mergeGeometries([
    [0, 0.3, 0, 0.9], [0.55, 0.1, 0.3, 0.6], [-0.5, 0.05, -0.25, 0.65],
  ].map(([x, y, z, r]) => new THREE.IcosahedronGeometry(r, 0).translate(x, y, z)));
  const mat = withSSS(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1 }), { color: '#8fd05a', strength: 0.3 });
  // reuse the same wind uniform for shrub sway
  {
    const prevBefore = mat.onBeforeCompile;
    const prevKey = mat.customProgramCacheKey;
    mat.onBeforeCompile = (shader, renderer) => {
      prevBefore?.(shader, renderer);
      Object.assign(shader.uniforms, WIND);
      if (!shader.vertexShader.includes('uniform float uWindTime')) {
        shader.vertexShader = shader.vertexShader
          .replace('void main() {', 'uniform float uWindTime;\nvoid main() {')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.x += sin(uWindTime * 2.0 + position.x * 0.6) * 0.06;\ntransformed.z += cos(uWindTime * 1.7 + position.z * 0.6) * 0.05;');
      }
    };
    mat.customProgramCacheKey = () => (prevKey ? prevKey.call(mat) : '') + '|wind';
    mat.needsUpdate = true;
  }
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
          new THREE.SphereGeometry(0.3, 10, 8),
          new THREE.MeshStandardMaterial({ color: '#d8d6cc', roughness: 0.4, emissive: '#ffd27a', emissiveIntensity: 0 })
        );
        bulb.position.set(x, 7.2, z);
        // soft glow sprite around the bulb
        const glowTex = (() => {
          const c = document.createElement('canvas'); c.width = c.height = 64;
          const g = c.getContext('2d');
          const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
          grd.addColorStop(0, 'rgba(255,210,122,0.9)');
          grd.addColorStop(1, 'rgba(255,210,122,0)');
          g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
          return new THREE.CanvasTexture(c);
        })();
        const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
        glow.position.set(x, 7.2, z);
        glow.scale.set(6, 6, 1);
        scene.add(pole, bulb, glow);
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
const _faceMats = {
  eyeWhite: new THREE.MeshStandardMaterial({ color: '#f2f2f2', roughness: 0.3 }),
  eye: new THREE.MeshStandardMaterial({ color: '#1a1a1a', roughness: 0.4 }),
  brow: new THREE.MeshStandardMaterial({ color: '#1e1410', roughness: 0.6 }),
  skin: new THREE.MeshStandardMaterial({ color: '#d9a77c', roughness: 0.6 }),
};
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
  const skinColor = skinTones[randInt(skinTones.length)];
  const p = studentParts(
    shirtColors[randInt(shirtColors.length)],
    skinColor,
    hairColors[randInt(hairColors.length)],
    pantsColours[randInt(pantsColours.length)]);
  const add = (geo, parent) => { const m = new THREE.Mesh(geo, studentMat); m.castShadow = true; parent.add(m); return m; };
  const limb = (x, y) => { const pv = new THREE.Group(); pv.position.set(x, y, 0); g.add(pv); return pv; };
  const legL = limb(-0.2, 0.94), legR = limb(0.2, 0.94);
  const armL = limb(-0.44, 1.82), armR = limb(0.44, 1.82);
  add(p.leg, legL); add(p.leg, legR); const armGeo = p.arm(); add(armGeo, armL); add(armGeo, armR);
  add(p.body, g);
  // face on the head: eye whites, dark pupils, brows and a small mouth
  const eyeWhiteM = _faceMats.eyeWhite;
  const eyeM = _faceMats.eye;
  const browM = _faceMats.brow;
  const skinM = _faceMats.skin;
  for (const sx of [-0.09, 0.09]) {
    const white = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), eyeWhiteM);
    white.position.set(sx, 2.52, 0.22); g.add(white);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6), eyeM);
    pupil.position.set(sx, 2.52, 0.255); g.add(pupil);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.012, 0.012), browM);
    brow.position.set(sx, 2.57, 0.23); g.add(brow);
  }
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.018, 0.012), eyeM);
  mouth.position.set(0, 2.4, 0.245); g.add(mouth);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 4), _faceMats.skin.clone());
  nose.material.color.set(skinColor);
  nose.position.set(0, 2.46, 0.26); g.add(nose);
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
const groundDay = new THREE.Color('#dde3cc'), groundNight = new THREE.Color('#2c3b33');
function updateEnvironment(t) {
  scene.background.copy(DAY_SKY).lerp(NIGHT_SKY, t);
  skyUniforms.horizon.value.copy(DAY_SKY).lerp(NIGHT_SKY, t);
  scene.fog.color.copy(scene.background);
  // natural daylight: a blue sky fill, a strong warm key light, so sunlit walls and shadows read clearly
  hemi.intensity = lerp(0.62, 0.3, t);
  if (giProbe) giProbe.intensity = lerp(0.3, 0.12, t);
  sun.intensity = lerp(3.1, 0.04, t);
  skyUniforms.top.value.set('#1e63c9').lerp(NIGHT_SKY, t);
  skyUniforms.cloudCol.value.set('#ffffff').lerp(new THREE.Color('#26314c'), t);
  groundMat.color.copy(groundDay).lerp(groundNight, t);
  for (const m of litMaterials) m.emissiveIntensity = t * 1.3;
  for (const m of lampBulbs) m.emissiveIntensity = t * 3;
  moon.visible = moonGlow.visible = t > 0.05;
  moon.material.opacity = t;
  moonGlow.material.opacity = 0.12 * t;
  stars.material.opacity = Math.max(0, (t - 0.3) / 0.7) * 0.9;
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
// auto day/night cycle toggle (button added to the panel)
let autoCycle = false;
const autoBtn = document.createElement('button');
autoBtn.textContent = 'Auto day/night: off';
autoBtn.onclick = () => {
  autoCycle = !autoCycle;
  autoBtn.textContent = autoCycle ? 'Auto day/night: on' : 'Auto day/night: off';
  autoBtn.classList.toggle('active', autoCycle);
};
document.querySelector('#panel .controls')?.appendChild(autoBtn);

// fullscreen toggle
const fsBtn = document.createElement('button');
fsBtn.textContent = 'Fullscreen';
fsBtn.onclick = async () => {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    else await document.exitFullscreen();
  } catch (e) { console.info('Fullscreen not available:', e.message); }
};
document.querySelector('#panel .controls')?.appendChild(fsBtn);
// top-down view button
const topBtn = document.createElement('button');
topBtn.textContent = 'Top view';
topBtn.onclick = () => {
  const t = controls.target.clone();
  camera.position.set(t.x, 600, t.z + 1);
  controls.target.copy(t);
  controls.update();
};
document.querySelector('#panel .controls')?.appendChild(topBtn);
// hook into the loop: advance nightTarget slowly when autoCycle is on
const _origUpdateEnv = updateEnvironment;
// we instead drive nightTarget in frame(); add below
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
    new THREE.MeshStandardMaterial({ map: brickTileTexture(), roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ map: stoneTileTexture(), roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ map: brickTileTexture(), roughness: 0.9 }),
  ],
});

// sidebar list
const TYPE_ORDER = ['Academic', 'Administration', 'Hostel', 'Food', 'Event', 'Facility', 'Staff', 'Sports', 'Plaza', 'Green space', 'Parking', 'Entrance'];
const sorted = [...BUILDINGS].sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type));
// search filter for the building list
const searchInput = document.createElement('input');
searchInput.type = 'search';
searchInput.placeholder = 'Search buildings…';
searchInput.style.cssText = 'width:100%;padding:6px 8px;margin-bottom:6px;border-radius:6px;border:1px solid #3a4a6a;background:#1a2338;color:#e6eaf2';
ui.list.parentNode.insertBefore(searchInput, ui.list);
const listButtons = [];
for (const b of sorted) {
  const btn = document.createElement('button');
  btn.innerHTML = `${b.name}<small>${b.type}</small>`;
  btn.onclick = () => select(b);
  ui.list.appendChild(btn);
  listButtons.push({ btn, b });
}
searchInput.addEventListener('input', () => {
  const q = searchInput.value.trim().toLowerCase();
  for (const { btn, b } of listButtons) {
    btn.style.display = !q || b.name.toLowerCase().includes(q) || b.type.toLowerCase().includes(q) ? '' : 'none';
  }
});

// info card
function select(b) {
  ui.info.hidden = false;
  // highlight the selected building in the 3D view
  try {
    const mesh = pick.find((m) => m.userData && m.userData.building === b);
    outlinePass.selectedObjects = mesh ? [mesh] : [];
  } catch (e) { /* pick not ready */ }
  document.getElementById('info-type').textContent = b.type;
  document.getElementById('info-name').textContent = b.name;
  document.getElementById('info-floors').textContent =
    b.kind === 'building' ? `${b.floors ?? Math.round(b.h / FLOOR_H)} storeys, about ${Math.round(b.top ?? b.h ?? 0)} m` : '-';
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
    else { outlinePass.selectedObjects = []; ui.info.hidden = true; }
  }
});
const tooltip = document.getElementById('tooltip');
renderer.domElement.addEventListener('pointermove', (e) => {
  renderer.domElement.style.cursor = pointerHit(e) ? 'pointer' : 'grab';
  const b = !game.walking ? pointerHit(e) : null;
  if (b && tooltip) {
    tooltip.textContent = `${b.name} (${b.type})`;
    tooltip.style.left = (e.clientX + 12) + 'px';
    tooltip.style.top = (e.clientY + 12) + 'px';
    tooltip.hidden = false;
  } else if (tooltip) {
    tooltip.hidden = true;
  }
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
  const shirt = new THREE.MeshStandardMaterial({ color: '#2f5f9e', roughness: 0.85 });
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
// soft blob shadow under the player, in addition to the cast shadow
const playerShadow = new THREE.Mesh(
  new THREE.CircleGeometry(0.6, 16).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false })
);
playerShadow.visible = false;
scene.add(playerShadow);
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
  if (e.code === 'KeyN' && !e.repeat) ui.time.click();
  if (e.code === 'KeyR' && !e.repeat) ui.reset.click();
  if (e.code === 'KeyP' && !e.repeat) {
    renderer.domElement.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `akgec-campus-${Date.now()}.png`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
  }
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
  playerShadow.position.set(player.x, 0.05, player.z);
  playerShadow.visible = true;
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
  // breathing: subtle chest expansion, stronger when standing still
  g.breath = (g.breath ?? 0) + dt * (1.6 - 0.4 * Math.min(1, sp / 2));
  const breathAmt = (1 - Math.min(1, sp / 1.2)) * 0.012 + 0.004;
  M.torso.scale.y = 1 + Math.sin(g.breath) * breathAmt;
  M.torso.scale.x = 1 - Math.sin(g.breath) * breathAmt * 0.4;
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
  playerShadow.visible = on;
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
    density: { value: 0.012 },
    fogTop: { value: 16 },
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
      for (int i = 0; i < 2; i++) {
        s += a * vnoise(p);
        p = p * 2.03 + vec3(1.7, 9.2, 3.1);
        a *= 0.5;
      }
      return s;
    }
    float densityAt(vec3 p) {
      float h = exp(-max(p.y, 0.0) * 0.16);
      float n = fbm(p * 0.03 + vec3(time * 0.02, 0.0, time * 0.015));
      return smoothstep(0.45, 0.75, n) * h;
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
      // for sky pixels keep marching far past the campus, so the haze fades out smoothly instead of ending in a hard dome
      float tMax = depth >= 1.0 ? 4000.0 : length(toP);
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

      const int STEPS = 12;
      float dt = (t1 - t0) / float(STEPS);
      float jitter = hash3(vec3(gl_FragCoord.xy, time));
      float T = 1.0;
      vec3 S = vec3(0.0);
      float phase = 0.25 + 0.75 * pow(max(dot(dir, sunDir), 0.0), 8.0);
      for (int i = 0; i < STEPS; i++) {
        float t = t0 + (float(i) + jitter) * dt;
        float sigma = density * densityAt(camPos + dir * t);
        if (sigma > 1e-4) {
          vec3 lightCol = fogColor * 0.92 + sunColor * phase * 0.22;
          S += T * sigma * dt * lightCol;
          T *= exp(-sigma * dt);
        }
      }
      gl_FragColor = vec4(col.rgb * T + S, 1.0);
    }`,
};
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
// no screen-space AO here: it blanked the frame. Contact shading is baked (see bakedContact).
// outline around the selected building
const outlinePass = new OutlinePass(new THREE.Vector2(innerWidth, innerHeight), scene, camera);
outlinePass.edgeStrength = 3;
outlinePass.edgeGlow = 0.5;
outlinePass.edgeThickness = 1;
outlinePass.visibleEdgeColor.set('#ffe08a');
outlinePass.hiddenEdgeColor.set('#ffe08a');
composer.addPass(outlinePass);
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
    saturation: { value: 1.06 },
    contrast: { value: 1.16 },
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
      // subtle film grain
      float grain = (fract(sin(dot(vUv, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.04;
      col += grain;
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

  if (autoCycle) nightTarget = 0.5 + 0.5 * Math.sin(elapsed * 0.05);
  nightT += (nightTarget - nightT) * Math.min(1, dt * 2.5);
  updateEnvironment(nightT);
  updateLeaves(elapsed, dt);
  WIND.time.value = elapsed;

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
const LEAVES = 420;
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
  uRimStrength: { value: 0.07 },
  uRimPower: { value: 3.0 },
  uAerialStrength: { value: 0.14 },   // how much distance desaturates and blue-shifts (aerial perspective)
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
  float af = ( 1.0 - exp( -aerialD * 0.0026 ) ) * uAerialStrength;
  float lum = dot( outgoingLight, vec3( 0.2126, 0.7152, 0.0722 ) );
  outgoingLight = mix( outgoingLight, vec3( lum * 0.85, lum * 0.95, lum * 1.1 ), af );
}
`;
scene.traverse((o) => {
  if (!o.isMesh) return;
  for (const m of [].concat(o.material)) {
    if (!m.isMeshStandardMaterial || m.userData.rimPatched) continue;   // shared materials: patch once
    m.userData.rimPatched = true;
    m.envMapIntensity = 0.22;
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
// pause rendering when the tab is hidden, to save battery and GPU
let running = true;
document.addEventListener('visibilitychange', () => {
  running = !document.hidden;
  if (running) clock.getDelta();
});
const _origFrame = frame;
// wrap frame to honour the running flag
function frameWrapped() {
  if (!running) return;
  _origFrame();
}
renderer.setAnimationLoop(frameWrapped);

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
