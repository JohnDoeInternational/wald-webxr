// Wald – endless forest walk (three.js WebXR). Deterministic procedural world built from CC0 scanned assets.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ForestAudio } from '../audio.js';

const $ = id => document.getElementById(id);
const UA = navigator.userAgent;
const IS_QUEST = /OculusBrowser|Quest/i.test(UA);
const IS_VISION = /Macintosh/.test(UA) && navigator.maxTouchPoints > 1;
const Q = IS_QUEST ? { lod0: 13, lod1: 32, imp: 105, fern: 16, sap: 28, rock: 36, pr: 1.0, vsteps: 4 }
  : IS_VISION ? { lod0: 17, lod1: 40, imp: 115, fern: 22, sap: 34, rock: 45, pr: 1.0, vsteps: 6 }
  : { lod0: 19, lod1: 44, imp: 120, fern: 26, sap: 38, rock: 50, pr: Math.min(devicePixelRatio, 2), vsteps: 8 };

// ------------------------------------------------------------------ deterministic world functions
const CH = 32;            // chunk size (m)
const GEN_R = 150;        // chunks are generated far beyond the fog (fully opaque at ~100 m)
function hash(x, z, s = 0) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(s | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise(x, z, s = 0) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz, s), b = hash(ix + 1, iz, s), c = hash(ix, iz + 1, s), d = hash(ix + 1, iz + 1, s);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}
function fbm(x, z, o = 4, s = 0) { let t = 0, a = 1, f = 1, n = 0; for (let i = 0; i < o; i++) { t += a * (vnoise(x * f, z * f, s + i) * 2 - 1); n += a; a *= 0.5; f *= 2; } return t / n; }
const pathX = z => 9 * Math.sin(z * 0.011) + 5 * Math.sin(z * 0.027 + 1.3) + 2.5 * Math.sin(z * 0.061 + 2.1);
const pathMask = (x, z) => { const d = Math.abs(x - pathX(z)); return 1 - smooth(0.5, 1.6, d); };
function smooth(a, b, x) { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); }
function height(x, z) {
  const m = pathMask(x, z);
  const base = 3.2 * fbm(x / 70, z / 70, 4, 1) + 0.9 * fbm(x / 18, z / 18, 3, 7);
  const bumps = 0.12 * fbm(x / 2.2, z / 2.2, 2, 13);
  return base + bumps * (1 - 0.85 * m) - 0.05 * m;
}
const gap = (x, z) => fbm(x / 26, z / 26, 3, 21);   // > 0.18: clearing (old windthrow), more light

// ------------------------------------------------------------------ renderer
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Q.pr);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(1.0);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.05, 400);
const rig = new THREE.Group(); rig.add(camera); scene.add(rig);
camera.position.set(0, 1.65, 0);
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

const SUN = new THREE.Vector3(0.35, 0.72, -0.6).normalize();   // morning sun ahead-right of the walking direction
const U = {
  uTime: { value: 0 }, uGust: { value: 1 },
  uSunDir: { value: SUN }, uSunCol: { value: new THREE.Color(1.0, 0.82, 0.58).multiplyScalar(2.6) },
  uSkyCol: { value: new THREE.Color(0.36, 0.46, 0.50) }, uGndCol: { value: new THREE.Color(0.10, 0.09, 0.06) },
  uFogCol: { value: new THREE.Color(0.13, 0.15, 0.13) }, uFogDen: { value: 0.024 },
};

// ------------------------------------------------------------------ shaders
const GLSL_COMMON = /* glsl */`
  #define VSTEPS ${Q.vsteps}
  uniform float uTime, uGust, uFogDen;
  uniform vec3 uSunDir, uSunCol, uSkyCol, uGndCol, uFogCol;
  float bayer(vec2 p) { // 4x4 ordered dither for LOD cross-fades
    vec2 q = mod(floor(p), 4.0);
    int i = int(q.x + q.y * 4.0);
    float m[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
    return (m[i] + 0.5) / 16.0;
  }
  float hash12(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y); }
  float pathX(float z) { return 9.0 * sin(z * 0.011) + 5.0 * sin(z * 0.027 + 1.3) + 2.5 * sin(z * 0.061 + 2.1); }
  vec3 perturb(vec3 p, vec3 N, vec2 uv, vec3 mapN) {
    vec3 q0 = dFdx(p), q1 = dFdy(p); vec2 st0 = dFdx(uv), st1 = dFdy(uv);
    vec3 q1perp = cross(q1, N), q0perp = cross(N, q0);
    vec3 T = q1perp * st0.x + q0perp * st1.x, B = q1perp * st0.y + q0perp * st1.y;
    float det = max(dot(T, T), dot(B, B)); float sc = det == 0.0 ? 0.0 : inversesqrt(det);
    return normalize(T * (mapN.x * sc) + B * (mapN.y * sc) + N * mapN.z);
  }
  // canopy holes projected along the sun direction: same pattern lights the floor (dapples) and the air (shafts)
  float canopyHole(vec3 p, float open) {
    vec2 q = p.xz - uSunDir.xz / uSunDir.y * p.y;
    q += vec2(sin(uTime * 0.8 + p.x * 0.2), cos(uTime * 0.6 + p.z * 0.2)) * 0.25 * uGust;
    float n = vnoise(q * 0.55) * 0.55 + vnoise(q * 1.9) * 0.3 + vnoise(q * 5.0) * 0.15;
    return smoothstep(0.66, 0.8, n + open * 0.5 - 0.12);
  }
  float hgPhase(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5) * 0.0796; }
  vec3 inscatter(vec3 dir, float d) {
    // ray-marched dusty air: light shafts where the sun passes the canopy, denser haze near the ground
    float L = min(d, 48.0), st = L / float(VSTEPS);
    float j = bayer(gl_FragCoord.xy + floor(uTime * 60.0)) ;
    float acc = 0.0;
    float groundY = cameraPosition.y - 1.65;
    for (int i = 0; i < VSTEPS; i++) {
      vec3 p = cameraPosition + dir * (st * (float(i) + j));
      float h = p.y - groundY;
      float dens = 0.4 + 0.8 * exp(-max(h, 0.0) / 5.0);
      float open = 0.35 + 0.65 * vnoise(p.xz * 0.025 + 3.0);
      acc += canopyHole(p, open) * dens;
    }
    acc *= st / 48.0;
    float ph = hgPhase(dot(dir, uSunDir), 0.62) + 0.05;
    return uSunCol * acc * ph * 1.15;
  }
  vec3 fogMix(vec3 col, vec3 w) {
    vec3 v = w - cameraPosition; float d = length(v); vec3 dir = v / d;
    float f = 1.0 - exp(-uFogDen * uFogDen * d * d);
    float s = pow(max(dot(dir, uSunDir), 0.0), 4.0);
    vec3 fc = uFogCol + uSunCol * 0.09 * s;
    return mix(col, fc, f) + inscatter(dir, d) * (1.0 - 0.6 * f);
  }
  // light = 0..1 sun visibility under the canopy; dapples move with the wind
  float dapple(vec3 w, float light) { return canopyHole(w, light); }
  vec3 shadeIt(vec3 albedo, vec3 N, vec3 w, float light, float ao, float transl) {
    float vis = dapple(w, light);
    vec3 amb = mix(uGndCol, uSkyCol, N.y * 0.5 + 0.5) * ao * 1.5;
    float nl = dot(N, uSunDir);
    return albedo * (amb + uSunCol * vis * max(nl, 0.0) + uSunCol * vis * max(-nl, 0.0) * transl);
  }
`;

function vegMat({ map, nmap, alpha = false, doubleSide = false, height = 25, sway = 0.2, flutter = 0,
                  transl = 0, aoBase = 0.5, fadeIn = null, fadeOut = null, tint = [1, 1, 1] }) {
  const defines = {};
  if (sway > 0) defines.WIND = '';
  if (flutter > 0) defines.FLUTTER = '';
  if (nmap) defines.USE_NMAP = '';
  if (alpha) defines.USE_ALPHA = '';
  if (fadeIn) defines.FADE_IN = '';
  if (fadeOut) defines.FADE_OUT = '';
  return new THREE.ShaderMaterial({
    defines,
    uniforms: { ...U, map: { value: map }, nmap: { value: nmap }, uHeight: { value: height }, uSway: { value: sway },
      uFlutter: { value: flutter }, uTint: { value: new THREE.Color(...tint) },
      uFadeIn: { value: new THREE.Vector2(...(fadeIn || [0, 1])) }, uFadeOut: { value: new THREE.Vector2(...(fadeOut || [0, 1])) } },
    vertexShader: /* glsl */`
      uniform float uTime, uGust, uHeight, uSway, uFlutter;
      attribute float aLight;
      varying vec3 vW; varying vec3 vN; varying vec2 vUv; varying float vH; varying float vLight; varying float vDist;
      void main() {
        mat4 m = modelMatrix * instanceMatrix;
        vec4 wp = m * vec4(position, 1.0);
        float h = clamp(position.y / uHeight, 0.0, 1.0);
        vec3 base = (m * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #ifdef WIND
          float sway = pow(max(h - 0.12, 0.0) / 0.88, 1.6);
          float ph = base.x * 0.13 + base.z * 0.17;
          wp.xyz += vec3(sin(uTime * 0.8 + ph) + 0.5 * sin(uTime * 1.7 + ph * 2.1), 0.0,
                         cos(uTime * 0.6 + ph * 1.3) + 0.4 * sin(uTime * 1.3 + ph)) * uSway * uGust * sway;
          #ifdef FLUTTER
            wp.xyz += vec3(sin(uTime * 4.0 + wp.x * 2.3 + wp.y * 1.7), 0.5 * sin(uTime * 5.3 + wp.z * 2.1),
                           cos(uTime * 4.5 + wp.z * 2.7)) * uFlutter * uGust * h;
          #endif
        #endif
        vW = wp.xyz; vN = normalize(mat3(m) * normal); vUv = uv; vH = h; vLight = aLight;
        vDist = length(base.xz - cameraPosition.xz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: GLSL_COMMON + /* glsl */`
      uniform sampler2D map, nmap; uniform vec3 uTint; uniform vec2 uFadeIn, uFadeOut;
      varying vec3 vW; varying vec3 vN; varying vec2 vUv; varying float vH; varying float vLight; varying float vDist;
      void main() {
        float dth = bayer(gl_FragCoord.xy);
        #ifdef FADE_IN
          if (dth > smoothstep(uFadeIn.x, uFadeIn.y, vDist)) discard;
        #endif
        #ifdef FADE_OUT
          if (dth < smoothstep(uFadeOut.x, uFadeOut.y, vDist)) discard;
        #endif
        vec4 tx = texture2D(map, vUv);
        #ifdef USE_ALPHA
          if (tx.a < 0.45) discard;
        #endif
        vec3 N = normalize(vN);
        if (!gl_FrontFacing) N = -N;
        #ifdef USE_NMAP
          N = perturb(vW, N, vUv, texture2D(nmap, vUv).xyz * 2.0 - 1.0);
        #endif
        float light = mix(vLight, 1.0, smoothstep(0.55, 1.0, vH));
        float ao = mix(${aoBase.toFixed(2)}, 1.0, vH) * mix(0.55, 1.0, vLight);
        vec3 col = shadeIt(tx.rgb * uTint, N, vW, light, ao, ${transl.toFixed(2)});
        gl_FragColor = vec4(fogMix(col, vW), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
  });
}

// ------------------------------------------------------------------ assets
const texLoader = new THREE.TextureLoader();
const tex = (n, srgb = true, rep = false) => new Promise((res, rej) => texLoader.load('assets/' + n, t => {
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (rep) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8; res(t);
}, undefined, rej));
const A = {};
async function loadAssets() {
  const names = [['twig.png'], ['twig_n.png', false], ['fir_bark.jpg', true, true], ['fir_bark_n.jpg', false, true],
    ['floor.jpg', true, true], ['floor_n.jpg', false, true], ['mud.jpg', true, true], ['mud_n.jpg', false, true],
    ['path.jpg', true, true], ['path_n.jpg', false, true], ['fern_02_d.jpg'], ['fern_02_n.jpg', false],
    ['rock_moss_set_01_d.jpg'], ['rock_moss_set_01_n.jpg', false], ['dead_tree_trunk_d.jpg'], ['dead_tree_trunk_n.jpg', false],
    ['dry_branches_medium_01_d.jpg'], ['dry_branches_medium_01_n.jpg', false], ['impostors.png']];
  const [gltf, ...ts] = await Promise.all([new GLTFLoader().loadAsync('assets/forest.glb'), ...names.map(a => tex(...a))]);
  names.forEach((n, i) => { A[n[0].split('.')[0]] = ts[i]; });
  A.gltf = gltf;
}

// ------------------------------------------------------------------ instanced pools
class Pool {
  constructor(geometry, material, cap) {
    const g = geometry.clone();
    this.light = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    this.light.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aLight', this.light);
    this.mesh = new THREE.InstancedMesh(g, material, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0; this.cap = cap; this.n = 0;
    scene.add(this.mesh);
  }
  begin() { this.n = 0; }
  push(m, light) { if (this.n >= this.cap) return; this.mesh.setMatrixAt(this.n, m); this.light.array[this.n] = light; this.n++; }
  end() { this.mesh.count = this.n; this.mesh.instanceMatrix.needsUpdate = true; this.light.needsUpdate = true; }
}

const POOLS = {};   // key -> [Pool, ...] (one per material/primitive)
function meshesOf(o) { const out = []; o.traverse(c => { if (c.isMesh) out.push(c); }); return out; }
function byName(name) { let f = null; A.gltf.scene.traverse(o => { if (!f && o.name === name) f = o; }); return f; }

function buildPools() {
  const band = 4;
  const bark = (h, fadeIn, fadeOut) => vegMat({ map: A.fir_bark, nmap: A.fir_bark_n, height: h, sway: 0.18, aoBase: 0.35, fadeIn, fadeOut });
  const twig = (h, fadeIn, fadeOut) => vegMat({ map: A.twig, nmap: A.twig_n, alpha: true, doubleSide: true, height: h, sway: 0.18,
    flutter: 0.02, transl: 0.35, aoBase: 0.35, fadeIn, fadeOut, tint: [0.95, 1.0, 0.9] });
  const mk = (key, objName, cap, matFn) => {
    const o = byName(objName);
    if (!o) { console.warn('missing', objName); return; }
    POOLS[key] = meshesOf(o).map(m => new Pool(m.geometry, matFn(m.material.name), cap));
  };
  for (let v = 0; v < 5; v++) {
    mk(`fir${v}_0`, `fir${v}_lod0`, 80, mn => mn.includes('twig') ? twig(26, null, [Q.lod0 - band, Q.lod0]) : bark(26, null, [Q.lod0 - band, Q.lod0]));
    mk(`fir${v}_1`, `fir${v}_lod1`, 400, mn => mn.includes('twig') ? twig(26, [Q.lod0 - band, Q.lod0], [Q.lod1 - band * 2, Q.lod1])
      : bark(26, [Q.lod0 - band, Q.lod0], [Q.lod1 - band * 2, Q.lod1]));
  }
  for (let v = 0; v < 4; v++) {
    mk(`sap${v}`, `sap${v}`, 300, mn => mn.includes('twig')
      ? vegMat({ map: A.twig, nmap: A.twig_n, alpha: true, doubleSide: true, height: 4, sway: 0.05, flutter: 0.02, transl: 0.4, aoBase: 0.6, fadeOut: [Q.sap - 6, Q.sap] })
      : vegMat({ map: A.fir_bark, nmap: A.fir_bark_n, height: 4, sway: 0.05, aoBase: 0.6, fadeOut: [Q.sap - 6, Q.sap] }));
  }
  const fernMat = () => vegMat({ map: A.fern_02_d, nmap: A.fern_02_n, doubleSide: true, height: 1.0, sway: 0.06, flutter: 0.015,
    transl: 0.5, aoBase: 0.55, fadeOut: [Q.fern - 5, Q.fern] });
  for (let v = 0; v < 4; v++) if (byName(`fern${v}`)) mk(`fern${v}`, `fern${v}`, 900, fernMat);
  for (let v = 0; v < 6; v++) mk(`rock${v}`, `rock${v}`, 120, () => vegMat({ map: A.rock_moss_set_01_d, nmap: A.rock_moss_set_01_n,
    sway: 0, aoBase: 0.55, fadeOut: [Q.rock - 8, Q.rock] }));
  for (let v = 0; v < 3; v++) mk(`branches${v}`, `branches${v}`, 400, () => vegMat({ map: A.dry_branches_medium_01_d,
    nmap: A.dry_branches_medium_01_n, sway: 0, aoBase: 0.5, fadeOut: [Q.fern, Q.fern + 4] }));
  for (let v = 0; v < 2; v++) mk(`roots${v}`, `roots${v}`, 300, () => vegMat({ map: A.fir_bark, nmap: A.fir_bark_n, sway: 0,
    aoBase: 0.45, tint: [0.85, 0.8, 0.72], fadeOut: [Q.rock - 16, Q.rock - 10] }));
  mk('log0', 'log0', 60, () => vegMat({ map: A.dead_tree_trunk_d, nmap: A.dead_tree_trunk_n, sway: 0, aoBase: 0.5, fadeOut: [Q.rock - 8, Q.rock] }));
  // impostors (camera-facing quads)
  const geo = new THREE.PlaneGeometry(1, 1); geo.translate(0, 0.5, 0);
  const cell = new THREE.InstancedBufferAttribute(new Float32Array(5000), 1); cell.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aCell', cell);
  const impMat = new THREE.ShaderMaterial({
    uniforms: { ...U, map: { value: A.impostors }, uFadeIn: { value: new THREE.Vector2(Q.lod1 - band * 2, Q.lod1) } },
    vertexShader: /* glsl */`
      attribute float aCell; attribute float aLight; varying vec2 vUv; varying float vCell; varying vec3 vW; varying float vDist; varying float vLight;
      void main() {
        vec3 base = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float sx = length(instanceMatrix[0].xyz), sy = length(instanceMatrix[1].xyz);
        vec3 toCam = cameraPosition - base; toCam.y = 0.0; toCam = normalize(toCam);
        vec3 right = vec3(toCam.z, 0.0, -toCam.x);
        vec3 wp = base + right * position.x * sx + vec3(0.0, position.y * sy, 0.0);
        vUv = uv; vCell = aCell; vW = wp; vDist = length(base.xz - cameraPosition.xz); vLight = aLight;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: GLSL_COMMON + /* glsl */`
      uniform sampler2D map; uniform vec2 uFadeIn;
      varying vec2 vUv; varying float vCell; varying vec3 vW; varying float vDist; varying float vLight;
      void main() {
        if (bayer(gl_FragCoord.xy) > smoothstep(uFadeIn.x, uFadeIn.y, vDist)) discard;
        vec4 tx = texture2D(map, vec2((vCell + vUv.x) / 5.0, vUv.y));
        if (tx.a < 0.5) discard;
        vec3 col = tx.rgb * mix(0.35, 0.75, vUv.y) * mix(0.7, 1.0, vLight);
        gl_FragColor = vec4(fogMix(col, vW), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.DoubleSide,
  });
  const p = new Pool(geo, impMat, 5000);
  p.cell = cell;
  POOLS.imp = [p];
}

// ------------------------------------------------------------------ chunks
const chunks = new Map();
const terrainTex = {};
let terrainMat = null;

function chunkInstances(cx, cz) {
  const out = { trees: [], saps: [], ferns: [], rocks: [], logs: [], branches: [], roots: [] };
  const x0 = cx * CH, z0 = cz * CH;
  const cell = 4.6;
  for (let gx = 0; gx < CH / cell; gx++) for (let gz = 0; gz < CH / cell; gz++) {
    const ix = Math.floor(x0 / cell) + gx, iz = Math.floor(z0 / cell) + gz;
    const x = (ix + 0.15 + 0.7 * hash(ix, iz, 1)) * cell, z = (iz + 0.15 + 0.7 * hash(ix, iz, 2)) * cell;
    const dp = Math.abs(x - pathX(z)), g = gap(x, z);
    if (dp < 2.4) continue;
    const p = g > 0.18 ? 0.12 : 0.82;
    if (hash(ix, iz, 3) > p) continue;
    out.trees.push({ x, z, r: hash(ix, iz, 4) * 6.283, s: 0.8 + 0.45 * hash(ix, iz, 5), v: Math.floor(hash(ix, iz, 6) * 5) });
    if (hash(ix, iz, 7) < (dp < 9 ? 0.55 : 0.2)) out.roots.push({ x, z, r: hash(ix, iz, 8) * 6.283, s: 0.9 + 0.4 * hash(ix, iz, 9), v: Math.floor(hash(ix, iz, 10) * 2) });
  }
  const c2 = 2.8;
  for (let gx = 0; gx < CH / c2; gx++) for (let gz = 0; gz < CH / c2; gz++) {
    const ix = Math.floor(x0 / c2) + gx, iz = Math.floor(z0 / c2) + gz;
    const x = (ix + hash(ix, iz, 11)) * c2, z = (iz + hash(ix, iz, 12)) * c2;
    const dp = Math.abs(x - pathX(z)), g = gap(x, z);
    if (dp < 1.6) continue;
    const p = g > 0.18 ? 0.55 : (dp < 6 ? 0.18 : 0.08);
    if (hash(ix, iz, 13) < p) out.saps.push({ x, z, r: hash(ix, iz, 14) * 6.283, s: 0.7 + 0.6 * hash(ix, iz, 15), v: Math.floor(hash(ix, iz, 16) * 4) });
  }
  const c3 = 1.5;
  for (let gx = 0; gx < CH / c3; gx++) for (let gz = 0; gz < CH / c3; gz++) {
    const ix = Math.floor(x0 / c3) + gx, iz = Math.floor(z0 / c3) + gz;
    const x = (ix + hash(ix, iz, 21)) * c3, z = (iz + hash(ix, iz, 22)) * c3;
    const dp = Math.abs(x - pathX(z));
    if (dp < 1.0) continue;
    const moist = fbm(x / 9, z / 9, 2, 31);
    if (hash(ix, iz, 23) < 0.12 + Math.max(0, moist) * 1.2) out.ferns.push({ x, z, r: hash(ix, iz, 24) * 6.283, s: 1.0 + 0.9 * hash(ix, iz, 25), v: Math.floor(hash(ix, iz, 26) * 4) });
  }
  const c4 = 9;
  for (let gx = 0; gx < CH / c4; gx++) for (let gz = 0; gz < CH / c4; gz++) {
    const ix = Math.floor(x0 / c4) + gx, iz = Math.floor(z0 / c4) + gz;
    const x = (ix + hash(ix, iz, 31)) * c4, z = (iz + hash(ix, iz, 32)) * c4;
    if (Math.abs(x - pathX(z)) < 1.4) continue;
    if (hash(ix, iz, 33) < 0.3) out.rocks.push({ x, z, r: hash(ix, iz, 34) * 6.283, s: 0.4 + 0.9 * hash(ix, iz, 35) ** 2, v: Math.floor(hash(ix, iz, 36) * 6) });
    else if (hash(ix, iz, 37) < 0.08) out.logs.push({ x, z, r: hash(ix, iz, 38) * 6.283, s: 0.8 + 0.5 * hash(ix, iz, 39), v: 0 });
  }
  const c5 = 4.5;
  for (let gx = 0; gx < CH / c5; gx++) for (let gz = 0; gz < CH / c5; gz++) {
    const ix = Math.floor(x0 / c5) + gx, iz = Math.floor(z0 / c5) + gz;
    const x = (ix + hash(ix, iz, 41)) * c5, z = (iz + hash(ix, iz, 42)) * c5;
    if (Math.abs(x - pathX(z)) < 1.2) continue;
    if (hash(ix, iz, 43) < 0.45) out.branches.push({ x, z, r: hash(ix, iz, 44) * 6.283, s: 0.8 + 0.8 * hash(ix, iz, 45), v: Math.floor(hash(ix, iz, 46) * 3) });
  }
  for (const k of Object.keys(out)) for (const e of out[k]) e.y = height(e.x, e.z);
  return out;
}

function canopyAt(x, z, treesNear) {
  let d = 0;
  for (const t of treesNear) { const dx = t.x - x, dz = t.z - z; d += Math.exp(-(dx * dx + dz * dz) / (22 * t.s)); }
  return d;
}

function buildChunk(cx, cz) {
  const inst = chunkInstances(cx, cz);
  // trees of the 3x3 neighbourhood for canopy shading
  const near = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const c = chunks.get(`${cx + a},${cz + b}`);
    near.push(...(c ? c.inst.trees : chunkInstances(cx + a, cz + b).trees));
  }
  const lightOf = (x, z) => 1 / (1 + 0.55 * canopyAt(x, z, near));
  for (const k of Object.keys(inst)) for (const e of inst[k]) e.light = lightOf(e.x, e.z);
  // terrain
  const N = 33, step = CH / (N - 1);
  const pos = new Float32Array(N * N * 3), nrm = new Float32Array(N * N * 3), lit = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = cx * CH + i * step, z = cz * CH + j * step, k = j * N + i;
    const h = height(x, z);
    pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
    const e = 0.3, hx = height(x + e, z) - height(x - e, z), hz = height(x, z + e) - height(x, z - e);
    const n = new THREE.Vector3(-hx, 2 * e, -hz).normalize();
    nrm[k * 3] = n.x; nrm[k * 3 + 1] = n.y; nrm[k * 3 + 2] = n.z;
    lit[k] = lightOf(x, z);
  }
  const idx = [];
  for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) { const a = j * N + i, b = a + 1, c = a + N, d = c + 1; idx.push(a, c, b, b, c, d); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('aLight', new THREE.BufferAttribute(lit, 1));
  geo.setIndex(idx);
  const mesh = new THREE.Mesh(geo, terrainMat);
  scene.add(mesh);
  // light shafts in clearings near the path
  const beams = [];
  for (let k = 0; k < 2; k++) {
    const z = cz * CH + hash(cx, cz, 91 + k) * CH, x = pathX(z) + (hash(cx, cz, 93 + k) - 0.5) * 14;
    if (gap(x, z) > 0.2 && hash(cx, cz, 95 + k) < 0.7) beams.push(makeBeam(x, height(x, z), z, 1 + hash(cx, cz, 97 + k) * 1.5));
  }
  return { inst, mesh, beams };
}

let beamMat = null;
function makeBeam(x, y, z, r) {
  const geo = new THREE.CylinderGeometry(r, r * 1.2, 34, 12, 1, true);
  const m = new THREE.Mesh(geo, beamMat);
  m.position.set(x, y, z).addScaledVector(SUN, 16);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), SUN);
  m.renderOrder = 10;
  scene.add(m);
  return m;
}

function updateChunks(px, pz) {
  const r = Math.ceil(GEN_R / CH), ccx = Math.floor(px / CH), ccz = Math.floor(pz / CH);
  const want = new Set();
  let built = 0;
  for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) {
    const cx = ccx + a, cz = ccz + b;
    const dx = (cx + 0.5) * CH - px, dz = (cz + 0.5) * CH - pz;
    if (dx * dx + dz * dz > (GEN_R + CH) ** 2) continue;
    const key = `${cx},${cz}`; want.add(key);
    if (!chunks.has(key) && built < 3) { chunks.set(key, buildChunk(cx, cz)); built++; }   // spread work over frames
  }
  for (const [key, c] of chunks) if (!want.has(key)) {
    scene.remove(c.mesh); c.mesh.geometry.dispose();
    for (const b of c.beams) { scene.remove(b); b.geometry.dispose(); }
    chunks.delete(key);
  }
  return built;
}

// ------------------------------------------------------------------ per-frame instance assignment
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
function fill(camPos) {
  for (const arr of Object.values(POOLS)) for (const p of arr) p.begin();
  const put = (key, e, extra) => {
    const arr = POOLS[key]; if (!arr) return;
    _q.setFromAxisAngle(_up, e.r); _s.setScalar(e.s); _p.set(e.x, e.y - 0.05, e.z);
    _m.compose(_p, _q, _s);
    for (const p of arr) { p.push(_m, e.light); if (extra) extra(p); }
  };
  for (const c of chunks.values()) {
    for (const e of c.inst.trees) {
      const dx = e.x - camPos.x, dz = e.z - camPos.z, d = Math.sqrt(dx * dx + dz * dz);
      if (d < Q.lod0) put(`fir${e.v}_0`, e);
      if (d > Q.lod0 - 5 && d < Q.lod1) put(`fir${e.v}_1`, e);
      if (d > Q.lod1 - 9 && d < Q.imp) {
        const p = POOLS.imp[0];
        _q.identity(); _s.set(16 * e.s, 32 * e.s, 1); _p.set(e.x, e.y - 0.4 * e.s, e.z);
        _m.compose(_p, _q, _s);
        p.cell.array[p.n] = e.v; p.push(_m, e.light);
      }
    }
    const near = (e, R) => { const dx = e.x - camPos.x, dz = e.z - camPos.z; return dx * dx + dz * dz < R * R; };
    for (const e of c.inst.saps) if (near(e, Q.sap)) put(`sap${e.v}`, e);
    for (const e of c.inst.ferns) if (near(e, Q.fern)) put(`fern${e.v % fernVariants}`, e);
    for (const e of c.inst.rocks) if (near(e, Q.rock)) put(`rock${e.v}`, e);
    for (const e of c.inst.logs) if (near(e, Q.rock)) put('log0', e);
    for (const e of c.inst.branches) if (near(e, Q.fern + 4)) put(`branches${e.v}`, e);
    for (const e of c.inst.roots) if (near(e, Q.rock - 10)) put(`roots${e.v}`, e);
  }
  for (const arr of Object.values(POOLS)) for (const p of arr) p.end();
  if (POOLS.imp) POOLS.imp[0].cell.needsUpdate = true;
}
let fernVariants = 1;

// ------------------------------------------------------------------ terrain & sky materials
function buildMaterials() {
  terrainMat = new THREE.ShaderMaterial({
    uniforms: { ...U, floorT: { value: A.floor }, floorN: { value: A.floor_n }, mudT: { value: A.mud }, mudN: { value: A.mud_n },
      pathT: { value: A.path }, pathN: { value: A.path_n } },
    vertexShader: /* glsl */`
      attribute float aLight; varying vec3 vW; varying vec3 vN; varying float vLight;
      void main() { vW = (modelMatrix * vec4(position, 1.0)).xyz; vN = normal; vLight = aLight;
        gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0); }`,
    fragmentShader: GLSL_COMMON + /* glsl */`
      uniform sampler2D floorT, floorN, mudT, mudN, pathT, pathN;
      varying vec3 vW; varying vec3 vN; varying float vLight;
      void main() {
        vec2 uv = vW.xz / 2.5;
        float n1 = vnoise(vW.xz * 0.08), n2 = vnoise(vW.xz * 0.5 + 7.0);
        // two texture scales to hide tiling
        vec3 fl = mix(texture2D(floorT, uv).rgb, texture2D(floorT, uv * 0.31 + 0.17).rgb, 0.35);
        vec3 md = texture2D(mudT, uv * 0.8).rgb;
        float dp = abs(vW.x - pathX(vW.z)) + (n2 - 0.5) * 0.6;
        float pm = 1.0 - smoothstep(0.45, 1.1, dp);
        float mudAmt = clamp(smoothstep(0.55, 0.8, n1) + (1.0 - smoothstep(1.0, 1.9, dp)) * 0.6, 0.0, 1.0);
        vec3 albedo = mix(fl * vec3(0.55, 0.52, 0.5), md, mudAmt * 0.7);
        vec3 pt = texture2D(pathT, uv * 0.7).rgb * vec3(0.78, 0.7, 0.62);
        albedo = mix(albedo, mix(md, pt, 0.5), pm);
        vec3 nA = texture2D(floorN, uv).xyz * 2.0 - 1.0, nB = texture2D(pathN, uv * 0.7).xyz * 2.0 - 1.0;
        vec3 N = perturb(vW, normalize(vN), uv, normalize(mix(nA, nB, pm)));
        float ao = mix(0.3, 1.0, vLight);
        vec3 col = shadeIt(albedo, N, vW, vLight * vLight, ao, 0.0);
        gl_FragColor = vec4(fogMix(col, vW), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  beamMat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uSunCol: U.uSunCol },
    vertexShader: `varying vec3 vN; varying vec3 vW; varying float vY;
      void main(){ vY = uv.y; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `uniform float uTime; uniform vec3 uSunCol; varying vec3 vN; varying vec3 vW; varying float vY;
      void main(){ vec3 V = normalize(cameraPosition - vW); float d = length(cameraPosition - vW);
        float a = pow(abs(dot(normalize(vN), V)), 2.0) * smoothstep(0.0, 0.25, vY) * smoothstep(1.0, 0.5, vY)
          * smoothstep(2.0, 8.0, d) * (1.0 - smoothstep(45.0, 80.0, d)) * (0.85 + 0.15 * sin(uTime * 0.7 + vW.x * 0.3)) * 0.022;
        gl_FragColor = vec4(uSunCol * a, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position);
      vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; }`,
    fragmentShader: GLSL_COMMON + `varying vec3 vDir;
      void main(){ vec3 d = normalize(vDir);
        vec3 sky = mix(vec3(0.78, 0.84, 0.86), vec3(0.38, 0.54, 0.74), clamp(d.y, 0.0, 1.0));
        sky += vec3(1.0, 0.9, 0.7) * pow(max(dot(d, uSunDir), 0.0), 40.0) * 2.0;
        gl_FragColor = vec4(mix(uFogCol, sky, smoothstep(0.12, 0.55, d.y)) + inscatter(d, 60.0) * 0.8, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, depthWrite: false,
  }));
  sky.frustumCulled = false; sky.renderOrder = -1; scene.add(sky);
}

// ------------------------------------------------------------------ dust motes drifting through the sunbeams
let dust = null;
function buildDust() {
  const n = IS_QUEST ? 900 : 2000, R = 9;
  const pos = new Float32Array(n * 3), seed = new Float32Array(n);
  for (let i = 0; i < n; i++) { pos[i * 3] = (Math.random() * 2 - 1) * R; pos[i * 3 + 1] = Math.random() * 6; pos[i * 3 + 2] = (Math.random() * 2 - 1) * R; seed[i] = Math.random(); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const m = new THREE.ShaderMaterial({
    uniforms: { ...U, uCenter: { value: new THREE.Vector3() }, uR: { value: R }, uPx: { value: renderer.getPixelRatio() } },
    vertexShader: /* glsl */`
      uniform float uTime, uGust; uniform vec3 uSunDir;
      float hash12(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y); }
      float canopyHole(vec3 p, float open) {
        vec2 q = p.xz - uSunDir.xz / uSunDir.y * p.y;
        q += vec2(sin(uTime * 0.8 + p.x * 0.2), cos(uTime * 0.6 + p.z * 0.2)) * 0.25 * uGust;
        float n = vnoise(q * 0.55) * 0.55 + vnoise(q * 1.9) * 0.3 + vnoise(q * 5.0) * 0.15;
        return smoothstep(0.66, 0.8, n + open * 0.5 - 0.12);
      }
      uniform vec3 uCenter; uniform float uR, uPx; attribute float aSeed; varying float vB;
      void main() {
        vec3 p = position + vec3(sin(uTime * 0.07 + aSeed * 40.0), sin(uTime * 0.05 + aSeed * 17.0) * 0.4 - uTime * 0.02, cos(uTime * 0.06 + aSeed * 23.0)) * 1.5;
        p.xz = mod(p.xz - uCenter.xz + uR, 2.0 * uR) - uR + uCenter.xz;   // wrap around the walker
        p.y = mod(p.y, 6.0) + uCenter.y - 1.0;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        float lit = canopyHole(p, 0.6);
        vB = lit * (0.6 + 0.4 * sin(uTime * 2.0 + aSeed * 60.0)) * smoothstep(uR, uR * 0.6, length(p.xz - uCenter.xz));
        gl_PointSize = clamp(uPx * 7.0 / max(-mv.z, 0.3) * (0.5 + aSeed), 1.0, 6.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uSunCol; varying float vB;
      void main() { vec2 c = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.0, length(c));
        if (vB * a < 0.01) discard;
        gl_FragColor = vec4(uSunCol * vB * a * 0.22, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  dust = new THREE.Points(g, m); dust.frustumCulled = false; dust.renderOrder = 11; scene.add(dust);
}

// ------------------------------------------------------------------ walking (endless, along the path)
const walk = { z: 0, speed: 0, target: 0, max: 0.75 };
const audio = new ForestAudio();
window.__audio = audio;
const toggle = () => { walk.target = walk.target > 0 ? 0 : walk.max; };
let yaw = 0, pitch = 0, drag = false, mv = 0, lx = 0, ly = 0;
renderer.domElement.addEventListener('pointerdown', e => { drag = true; mv = 0; lx = e.clientX; ly = e.clientY; });
addEventListener('pointerup', () => { if (drag && mv < 6 && !renderer.xr.isPresenting) toggle(); drag = false; });
addEventListener('pointermove', e => { if (!drag || renderer.xr.isPresenting) return;
  const dx = e.clientX - lx, dy = e.clientY - ly; mv += Math.abs(dx) + Math.abs(dy); lx = e.clientX; ly = e.clientY;
  yaw -= dx * 0.004; pitch = Math.max(-1.2, Math.min(1.2, pitch - dy * 0.004)); });
addEventListener('keydown', e => { if (e.code === 'Space') { toggle(); e.preventDefault(); } });
for (let i = 0; i < 2; i++) { const c = renderer.xr.getController(i); c.addEventListener('select', toggle); rig.add(c); }

const clock = new THREE.Clock();
let fillTimer = 0, lastFill = new THREE.Vector3(1e9, 0, 0);
const camW = new THREE.Vector3();
function frame() {
  const dt = Math.min(clock.getDelta(), 0.1), t = clock.elapsedTime;
  U.uTime.value = t;
  const gust = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.21)) * (0.5 + 0.5 * Math.sin(t * 0.13 + 1.7));
  U.uGust.value = gust;
  walk.speed += Math.max(-0.5 * dt, Math.min(0.5 * dt, walk.target - walk.speed));
  const dxdz = (pathX(walk.z - 0.5) - pathX(walk.z + 0.5));
  walk.z -= walk.speed * dt / Math.sqrt(1 + dxdz * dxdz);
  const x = pathX(walk.z);
  rig.position.set(x, height(x, walk.z), walk.z);
  if (!renderer.xr.isPresenting) camera.rotation.set(pitch, yaw, 0, 'YXZ');
  camera.getWorldPosition(camW);
  const built = updateChunks(camW.x, camW.z);
  fillTimer -= dt;
  if (built || fillTimer <= 0 || camW.distanceTo(lastFill) > 1.5) { fill(camW); fillTimer = 0.25; lastFill.copy(camW); }
  if (dust) dust.material.uniforms.uCenter.value.copy(camW);
  audio.update(camera, gust, walk.speed, dt);
  renderer.render(scene, camera);
}

async function start() {
  try { await loadAssets(); } catch (e) { $('status').textContent = 'Fehler beim Laden: ' + e.message; console.error(e); return; }
  fernVariants = [0, 1, 2, 3].filter(v => byName(`fern${v}`)).length || 1;
  buildMaterials();
  buildPools();
  buildDust();
  // pre-build everything around the start so nothing pops in
  while (updateChunks(pathX(0), 0) > 0) { /* build all chunks in range */ }
  fill(new THREE.Vector3(pathX(0), 0, 0));
  renderer.setAnimationLoop(frame);
  $('status').textContent = '';
  $('btn-browser').disabled = false;
  if (navigator.xr && await navigator.xr.isSessionSupported('immersive-vr').catch(() => false)) $('btn-vr').disabled = false;
  else $('btn-vr').textContent = 'VR nicht verfügbar';
}
$('btn-browser').addEventListener('click', () => { $('overlay').classList.add('hidden'); audio.start(); });
$('btn-vr').addEventListener('click', async () => {
  audio.start();
  const s = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'hand-tracking'] });
  renderer.xr.setSession(s);
  $('overlay').classList.add('hidden');
  s.addEventListener('end', () => $('overlay').classList.remove('hidden'));
});
window.__wald = {
  snapshot(z = null, yawDeg = 0, pitchDeg = 0, w = 800, h = 450) {
    if (z !== null) walk.z = z;
    yaw = yawDeg * Math.PI / 180; pitch = pitchDeg * Math.PI / 180;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    frame(); while (updateChunks(camW.x, camW.z) > 0) {} fill(camW); frame();
    return renderer.domElement.toDataURL('image/jpeg', 0.85);
  },
  info: () => renderer.info.render, chunks: () => chunks.size,
};
start();
