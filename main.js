// Wald – WebXR forest walk (three.js). Works in Safari on Apple Vision Pro, the Quest browser and desktop browsers.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ForestAudio } from './audio.js';

const statusEl = document.getElementById('status');
const overlay = document.getElementById('overlay');
const hintEl = document.getElementById('hint');
const btnVR = document.getElementById('btn-vr');
const btnBrowser = document.getElementById('btn-browser');

// ------------------------------------------------------------------ renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(1.0);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 400);
const rig = new THREE.Group();
rig.add(camera);
scene.add(rig);
camera.position.set(0, 1.65, 0);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ------------------------------------------------------------------ shared uniforms
const U = {
  uTime: { value: 0 },
  uGust: { value: 1 },
  uSunDir: { value: new THREE.Vector3() },
  uSunCol: { value: new THREE.Color(1.0, 0.86, 0.66).multiplyScalar(2.6) },
  uSkyCol: { value: new THREE.Color(0.40, 0.50, 0.55) },
  uGndCol: { value: new THREE.Color(0.10, 0.10, 0.06) },
  uFogCol: { value: new THREE.Color(0.055, 0.07, 0.055) },
  uFogDen: { value: 0.026 },
  sunMap: { value: null },
  hgtMap: { value: null },
  skyMap: { value: null },
  uHalf: { value: 140 },
  uHmin: { value: 0 },
  uHrange: { value: 1 },
};

const COMMON_VS = /* glsl */`
  uniform float uTime, uGust, uHeight, uSway, uFlutter;
  varying vec3 vWorld; varying vec3 vNormal; varying vec2 vUv; varying float vLocalH;
  void main() {
    mat4 m = modelMatrix;
    #ifdef USE_INSTANCING
      m = modelMatrix * instanceMatrix;
    #endif
    vec4 wp = m * vec4(position, 1.0);
    float h = clamp(position.y / uHeight, 0.0, 1.0);
    vLocalH = h;
    #ifdef WIND
      float sway = pow(max(h - 0.15, 0.0) / 0.85, 1.6);
      vec3 base = (m * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      float ph = base.x * 0.13 + base.z * 0.17;
      vec3 d = vec3(sin(uTime * 0.8 + ph) + 0.5 * sin(uTime * 1.7 + ph * 2.1), 0.0,
                    cos(uTime * 0.6 + ph * 1.3) + 0.4 * sin(uTime * 1.3 + ph));
      wp.xyz += d * uSway * uGust * sway;
      #ifdef FLUTTER
        wp.xyz += vec3(sin(uTime * 5.0 + wp.x * 2.3 + wp.y * 1.7), 0.6 * sin(uTime * 6.3 + wp.z * 2.1),
                       cos(uTime * 5.5 + wp.z * 2.7)) * uFlutter * uGust * h;
      #endif
    #endif
    vWorld = wp.xyz;
    vNormal = normalize(mat3(m) * normal);
    vUv = uv;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;

const COMMON_FS_HEAD = /* glsl */`
  uniform vec3 uSunDir, uSunCol, uSkyCol, uGndCol, uFogCol, uTint;
  uniform float uFogDen, uHalf, uHmin, uHrange, uTime, uGust;
  uniform sampler2D sunMap, hgtMap, skyMap, map, nmap;
  varying vec3 vWorld; varying vec3 vNormal; varying vec2 vUv; varying float vLocalH;
  vec2 worldUV(vec3 w) { return vec2((w.x + uHalf) / (2.0 * uHalf), (-w.z + uHalf) / (2.0 * uHalf)); }
  float groundH(vec3 w) { return texture2D(hgtMap, worldUV(w)).r * uHrange + uHmin; }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float sunVis(vec3 w) {
    float h = max(w.y - groundH(w), 0.0);
    vec3 gp = w - uSunDir * (h / max(uSunDir.y, 0.2));
    // leaves moving in the wind make the sun flecks drift and shimmer
    gp.xz += vec2(sin(uTime * 0.9 + gp.x * 0.15), cos(uTime * 0.7 + gp.z * 0.13)) * 0.22 * uGust;
    float v = texture2D(sunMap, worldUV(gp)).r;
    v *= 0.78 + 0.22 * vnoise(gp.xz * 1.7 + vec2(uTime * 0.6, uTime * 0.4));
    return smoothstep(0.08, 0.85, v);
  }
  vec3 perturb(vec3 p, vec3 N, vec2 uv, vec3 mapN) {
    vec3 q0 = dFdx(p), q1 = dFdy(p); vec2 st0 = dFdx(uv), st1 = dFdy(uv);
    vec3 q1perp = cross(q1, N), q0perp = cross(N, q0);
    vec3 T = q1perp * st0.x + q0perp * st1.x, B = q1perp * st0.y + q0perp * st1.y;
    float det = max(dot(T, T), dot(B, B));
    float sc = det == 0.0 ? 0.0 : inversesqrt(det);
    return normalize(T * (mapN.x * sc) + B * (mapN.y * sc) + N * mapN.z);
  }
  vec3 applyFog(vec3 col, vec3 w) {
    vec3 v = w - cameraPosition;
    float d = length(v);
    float f = 1.0 - exp(-uFogDen * uFogDen * d * d);
    float s = pow(max(dot(v / d, uSunDir), 0.0), 6.0);
    vec3 fc = uFogCol + uSunCol * 0.06 * s;
    return mix(col, fc, f);
  }
  vec3 shade(vec3 albedo, vec3 N, vec3 w, float translucency, float aoBase) {
    float vis = sunVis(w);
    float h = max(w.y - groundH(w), 0.0);
    float sky = texture2D(skyMap, worldUV(w)).r;
    float ao = mix(0.22 + 0.78 * sky, 1.0, smoothstep(1.5, 22.0, h)) * mix(aoBase, 1.0, 0.45);
    vec3 amb = mix(uGndCol, uSkyCol, N.y * 0.5 + 0.5) * ao * 1.6;
    float nl = dot(N, uSunDir);
    vec3 col = albedo * (amb + uSunCol * vis * max(nl, 0.0));
    col += albedo * uSunCol * vis * max(-nl, 0.0) * translucency;
    return col;
  }
`;
const COMMON_FS_TAIL = /* glsl */`
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

function makeMat({ kind, map = null, nmap = null, tint = [1, 1, 1], height = 25, sway = 0.25, flutter = 0.0,
                   wind = true, alpha = false, translucency = 0.0, ao = 0.5, doubleSide = false }) {
  const defines = {};
  if (wind) defines.WIND = '';
  if (flutter > 0) defines.FLUTTER = '';
  if (nmap) defines.USE_NMAP = '';
  let body;
  if (kind === 'fern') {
    body = `
      float a_ = abs(vUv.x - 0.5) * 2.0;
      float f_ = fract(vUv.y * 26.0 - a_ * 0.9);
      float ser = sin(a_ * 60.0) * 0.06;
      float thr = 0.62 - a_ * 0.42 + ser;
      bool pin = abs(f_ - 0.35) < thr * 0.5;
      bool rach = a_ < 0.05;
      if (!(pin || rach) || a_ > 0.97) discard;
      vec3 albedo = uTint * (0.75 + 0.5 * a_) * (0.85 + 0.3 * vUv.y);
      vec3 N = normalize(vNormal); if (!gl_FrontFacing) N = -N;
      vec3 col = shade(albedo, N, vWorld, ${translucency.toFixed(2)}, ${ao.toFixed(2)});
      gl_FragColor = vec4(applyFog(col, vWorld), 1.0);`;
  } else if (kind === 'mossy') {
    body = `
      vec3 N = normalize(vNormal);
      float n = vnoise(vWorld.xz * 2.0) * 0.6 + vnoise(vWorld.xz * 9.0) * 0.4;
      float moss = smoothstep(0.35, 0.75, N.y + (n - 0.5) * 0.9);
      vec3 albedo = mix(uTint * (0.7 + 0.5 * n), vec3(0.07, 0.12, 0.03) * (0.7 + 0.6 * n), moss);
      vec3 col = shade(albedo, N, vWorld, 0.0, ${ao.toFixed(2)});
      gl_FragColor = vec4(applyFog(col, vWorld), 1.0);`;
  } else {
    body = `
      vec4 tx = texture2D(map, vUv);
      ${alpha ? 'if (tx.a < 0.5) discard;' : ''}
      vec3 albedo = tx.rgb * uTint;
      vec3 N = normalize(vNormal); ${doubleSide ? 'if (!gl_FrontFacing) N = -N;' : ''}
      #ifdef USE_NMAP
        N = perturb(vWorld, N, vUv, texture2D(nmap, vUv).xyz * 2.0 - 1.0);
      #endif
      vec3 col = shade(albedo, N, vWorld, ${translucency.toFixed(2)}, ${ao.toFixed(2)});
      gl_FragColor = vec4(applyFog(col, vWorld), 1.0);`;
  }
  return new THREE.ShaderMaterial({
    defines,
    uniforms: {
      ...U,
      map: { value: map }, nmap: { value: nmap },
      uTint: { value: new THREE.Color(...tint) },
      uHeight: { value: height }, uSway: { value: sway }, uFlutter: { value: flutter },
    },
    vertexShader: COMMON_VS,
    fragmentShader: COMMON_FS_HEAD + 'void main() {' + body + COMMON_FS_TAIL + '}',
    side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
  });
}

// ------------------------------------------------------------------ loading
const texLoader = new THREE.TextureLoader();
function tex(name, { srgb = true, repeat = false } = {}) {
  return new Promise((res, rej) => texLoader.load('assets/' + name, t => {
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
    t.anisotropy = 8;
    res(t);
  }, undefined, rej));
}

const ASSETS = {};
async function load() {
  const [world, terrainBuf, gltf, ...texs] = await Promise.all([
    fetch('assets/world.json').then(r => r.json()),
    fetch('assets/terrain.bin').then(r => r.arrayBuffer()),
    new GLTFLoader().loadAsync('assets/forest.glb'),
    tex('tex_leafcluster.png'), tex('tex_needles.png'), tex('tex_bark_beech.png', { repeat: true }),
    tex('tex_bark_spruce.png', { repeat: true }), tex('tex_litter.png', { repeat: true }),
    tex('tex_path.png', { repeat: true }), tex('tex_moss.png', { repeat: true }), tex('sunmap.png', { srgb: false }),
    tex('skymap.png', { srgb: false }), tex('tex_leafcluster_n.png', { srgb: false }),
    tex('tex_bark_beech_n.png', { srgb: false, repeat: true }), tex('tex_bark_spruce_n.png', { srgb: false, repeat: true }),
    tex('tex_litter_n.png', { srgb: false, repeat: true }), tex('tex_path_n.png', { srgb: false, repeat: true }),
    tex('tex_impostors.png'),
  ]);
  const [leaf, needles, barkB, barkS, litter, pathT, moss, sunmap, skymap, leafN, barkBN, barkSN, litterN, pathN, imp] = texs;
  Object.assign(ASSETS, { world, terrainBuf, gltf, leaf, needles, barkB, barkS, litter, pathT, moss, sunmap,
    skymap, leafN, barkBN, barkSN, litterN, pathN, imp });
}

// ------------------------------------------------------------------ terrain
let G = 0, HALF = 140, HEIGHTS = null;
function groundHeight(x, z) {
  const by = -z;
  const fx = (x + HALF) / (2 * HALF) * (G - 1), fy = (by + HALF) / (2 * HALF) * (G - 1);
  const ix = Math.max(0, Math.min(G - 2, Math.floor(fx))), iy = Math.max(0, Math.min(G - 2, Math.floor(fy)));
  const tx = Math.min(Math.max(fx - ix, 0), 1), ty = Math.min(Math.max(fy - iy, 0), 1);
  const h = (r, c) => HEIGHTS[r * G + c];
  return (h(iy, ix) * (1 - tx) + h(iy, ix + 1) * tx) * (1 - ty) + (h(iy + 1, ix) * (1 - tx) + h(iy + 1, ix + 1) * tx) * ty;
}

function buildTerrain() {
  const { world, terrainBuf } = ASSETS;
  G = world.grid; HALF = world.half;
  HEIGHTS = new Float32Array(terrainBuf, 0, G * G);
  const pathMask = new Uint8Array(terrainBuf, G * G * 4, G * G);
  let hmin = Infinity, hmax = -Infinity;
  for (const v of HEIGHTS) { hmin = Math.min(hmin, v); hmax = Math.max(hmax, v); }
  // height + path texture (row 0 = blender -y = texture bottom with flipY=false -> v=0)
  const data = new Uint8Array(G * G * 4);
  for (let i = 0; i < G * G; i++) {
    data[i * 4] = Math.round((HEIGHTS[i] - hmin) / (hmax - hmin) * 255);
    data[i * 4 + 1] = pathMask[i];
    data[i * 4 + 3] = 255;
  }
  const ht = new THREE.DataTexture(data, G, G, THREE.RGBAFormat);
  ht.magFilter = ht.minFilter = THREE.LinearFilter;
  ht.needsUpdate = true;
  U.hgtMap.value = ht; U.uHalf.value = HALF; U.uHmin.value = hmin; U.uHrange.value = (hmax - hmin);
  U.sunMap.value = ASSETS.sunmap;
  U.skyMap.value = ASSETS.skymap;
  ASSETS.sunmap.magFilter = THREE.LinearFilter;

  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(G * G * 3);
  for (let r = 0; r < G; r++) for (let c = 0; c < G; c++) {
    const i = r * G + c;
    pos[i * 3] = -HALF + c / (G - 1) * 2 * HALF;
    pos[i * 3 + 1] = HEIGHTS[i];
    pos[i * 3 + 2] = -(-HALF + r / (G - 1) * 2 * HALF);
  }
  const idx = [];
  for (let r = 0; r < G - 1; r++) for (let c = 0; c < G - 1; c++) {
    const a = r * G + c, b = a + 1, d = a + G, e = d + 1;
    idx.push(a, b, d, b, e, d);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, litter: { value: ASSETS.litter }, pathT: { value: ASSETS.pathT }, moss: { value: ASSETS.moss },
      litterN: { value: ASSETS.litterN }, pathN: { value: ASSETS.pathN } },
    vertexShader: /* glsl */`
      varying vec3 vWorld; varying vec3 vNormal;
      void main() { vWorld = (modelMatrix * vec4(position, 1.0)).xyz; vNormal = normal;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0); }`,
    fragmentShader: COMMON_FS_HEAD.replace('varying vec2 vUv; varying float vLocalH;', '') + /* glsl */`
      uniform sampler2D litter, pathT, moss, litterN, pathN;
      void main() {
        vec2 uv = vWorld.xz * 0.5;
        vec3 lit = texture2D(litter, uv).rgb;
        vec3 lit2 = texture2D(litter, uv * 0.37 + 0.31).rgb;
        lit = mix(lit, lit2, 0.35);
        vec3 pth = texture2D(pathT, uv * 0.8).rgb;
        vec3 ms = texture2D(moss, vWorld.xz * 0.33).rgb;
        float n = vnoise(vWorld.xz * 0.35) * 0.6 + vnoise(vWorld.xz * 1.3) * 0.4;
        float pm = texture2D(hgtMap, worldUV(vWorld)).g;
        pm = smoothstep(0.35, 0.75, pm + (vnoise(vWorld.xz * 2.5) - 0.5) * 0.35);
        float mossAmt = smoothstep(0.62, 0.74, n) * (1.0 - pm);
        vec3 albedo = mix(lit, ms, mossAmt);
        albedo = mix(albedo, pth, pm);
        albedo *= 0.8 + 0.4 * vnoise(vWorld.xz * 0.15);
        vec3 N = normalize(vNormal);
        vec3 nl = texture2D(litterN, uv).xyz * 2.0 - 1.0;
        vec3 np = texture2D(pathN, uv * 0.8).xyz * 2.0 - 1.0;
        vec3 nm = normalize(mix(nl, np, pm));
        N = perturb(vWorld, N, uv, nm);
        vec3 col = shade(albedo, N, vWorld, 0.0, 0.6);
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  scene.add(new THREE.Mesh(geo, mat));
}

// ------------------------------------------------------------------ sky
function buildSky() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uSunDir: U.uSunDir, uFogCol: U.uFogCol },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position);
      vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; }`,
    fragmentShader: `uniform vec3 uSunDir, uFogCol; varying vec3 vDir;
      void main(){ vec3 d = normalize(vDir);
        vec3 sky = mix(vec3(0.75, 0.82, 0.86), vec3(0.36, 0.52, 0.72), clamp(d.y, 0.0, 1.0));
        sky += vec3(1.0, 0.9, 0.7) * pow(max(dot(d, uSunDir), 0.0), 40.0) * 2.0;
        float t = smoothstep(0.08, 0.5, d.y);
        gl_FragColor = vec4(mix(uFogCol, sky, t), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, depthWrite: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  scene.add(sky);
}

// ------------------------------------------------------------------ path
let PATH = [], PATH_S = [], PATH_LEN = 0;
function buildPath() {
  const p = ASSETS.world.path;   // blender coords [x, y, z]
  PATH = p.map(([x, y, z]) => new THREE.Vector3(x, z, -y));
  PATH_S = [0];
  for (let i = 1; i < PATH.length; i++) PATH_S.push(PATH_S[i - 1] + PATH[i].distanceTo(PATH[i - 1]));
  PATH_LEN = PATH_S[PATH_S.length - 1];
}
function pathAt(s, out = new THREE.Vector3()) {
  s = Math.max(0, Math.min(PATH_LEN, s));
  let lo = 0, hi = PATH_S.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (PATH_S[m] < s) lo = m; else hi = m; }
  const t = (s - PATH_S[lo]) / Math.max(PATH_S[hi] - PATH_S[lo], 1e-6);
  return out.copy(PATH[lo]).lerp(PATH[hi], t);
}

// ------------------------------------------------------------------ vegetation (instanced, distance culled)
const TYPES = {
  beeches:  { prefix: 'beech',   radius: 58, height: 25, sway: 0.25 },
  spruces:  { prefix: 'spruce',  radius: 58, height: 27, sway: 0.22 },
  saplings: { prefix: 'sapling', radius: 30, height: 3,  sway: 0.06 },
  ferns:    { prefix: 'fern',    radius: 16, height: 1.2, sway: 0.05 },
  rocks:    { prefix: 'rock',    radius: 50, height: 1,  sway: 0 },
};
const groups = [];
const UA = navigator.userAgent;
const IS_QUEST = /OculusBrowser|Quest/i.test(UA);
const IS_VISION = /Macintosh/.test(UA) && navigator.maxTouchPoints > 1;
const QUALITY = IS_QUEST ? { tree: 45, sap: 24, fern: 12, rock: 35, imp: 115 }
  : IS_VISION ? { tree: 55, sap: 30, fern: 15, rock: 45, imp: 135 }
  : { tree: 62, sap: 34, fern: 18, rock: 50, imp: 135 };
TYPES.beeches.radius = TYPES.spruces.radius = QUALITY.tree;
TYPES.saplings.radius = QUALITY.sap; TYPES.ferns.radius = QUALITY.fern; TYPES.rocks.radius = QUALITY.rock;
let qScale = 1.0;   // reduced automatically when the frame rate drops
const IMP = { mesh: null, list: [] };

function buildImpostors() {
  for (const g of groups) {
    if (g.type !== 'beeches' && g.type !== 'spruces') continue;
    for (const e of g.list) IMP.list.push({ pos: e.pos, s: e.s, cell: g.type === 'spruces' ? 2 : (e.v % 2) });
  }
  const geo = new THREE.PlaneGeometry(1, 1); geo.translate(0, 0.5, 0);
  const cells = new THREE.InstancedBufferAttribute(new Float32Array(IMP.list.length), 1);
  cells.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aCell', cells);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, imp: { value: ASSETS.imp } },
    vertexShader: /* glsl */`
      attribute float aCell; varying vec2 vUv; varying float vCell; varying vec3 vWorld; varying vec3 vNormal; varying float vLocalH;
      void main() {
        vec3 base = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float sx = length(instanceMatrix[0].xyz), sy = length(instanceMatrix[1].xyz);
        vec3 toCam = cameraPosition - base; toCam.y = 0.0; toCam = normalize(toCam);
        vec3 right = vec3(toCam.z, 0.0, -toCam.x);
        vec3 wp = base + right * position.x * sx + vec3(0.0, 1.0, 0.0) * position.y * sy;
        vUv = uv; vCell = aCell; vWorld = wp; vNormal = toCam; vLocalH = 0.0;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: COMMON_FS_HEAD + /* glsl */`
      uniform sampler2D imp; varying float vCell;
      void main() {
        vec4 tx = texture2D(imp, vec2((vCell + vUv.x) / 3.0, vUv.y));
        if (tx.a < 0.5) discard;
        float sky = texture2D(skyMap, worldUV(vWorld)).r;
        vec3 col = tx.rgb * mix(0.25, 0.6, sky) * mix(0.8, 1.2, vUv.y);
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.DoubleSide,
  });
  IMP.mesh = new THREE.InstancedMesh(geo, mat, IMP.list.length);
  IMP.mesh.count = 0; IMP.mesh.frustumCulled = false;
  IMP.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(IMP.mesh);
}

function materialFor(name, type) {
  const T = TYPES[type] || { height: 1, sway: 0 };
  const n = (name || '').toLowerCase();
  if (n.includes('leaves')) return makeMat({ kind: 'tex', map: ASSETS.leaf, nmap: ASSETS.leafN, alpha: true, doubleSide: true, translucency: 0.55,
    height: T.height, sway: T.sway, flutter: 0.03, ao: type === 'saplings' ? 0.55 : 0.6 });
  if (n.includes('needles')) return makeMat({ kind: 'tex', map: ASSETS.needles, alpha: true, doubleSide: true, translucency: 0.25,
    height: T.height, sway: T.sway, flutter: 0.01, ao: 0.5 });
  if (n.includes('bark_spruce')) return makeMat({ kind: 'tex', map: ASSETS.barkS, nmap: ASSETS.barkSN, height: T.height, sway: T.sway, ao: 0.45 });
  if (n.includes('bark')) return makeMat({ kind: 'tex', map: ASSETS.barkB, nmap: ASSETS.barkBN, height: T.height, sway: T.sway, ao: 0.45 });
  if (n.includes('fern')) return makeMat({ kind: 'fern', tint: [0.09, 0.20, 0.035], doubleSide: true, translucency: 0.5,
    height: T.height, sway: T.sway, flutter: 0.02, ao: 0.55 });
  if (n.includes('log')) return makeMat({ kind: 'mossy', tint: [0.13, 0.09, 0.06], wind: false, ao: 0.45 });
  return makeMat({ kind: 'mossy', tint: [0.30, 0.29, 0.27], wind: false, ao: 0.45 });
}

function meshesOf(obj) {
  const out = [];
  obj.traverse(o => { if (o.isMesh) out.push(o); });
  return out;
}

function buildVegetation() {
  const root = ASSETS.gltf.scene;
  const byName = {};
  root.traverse(o => { if (o.name) byName[o.name] = o; });
  for (const [type, cfg] of Object.entries(TYPES)) {
    const inst = ASSETS.world.inst[type] || [];
    const variants = [];
    for (let v = 0; v < 10; v++) { const o = byName[`${cfg.prefix}_${v}`]; if (o) variants.push(o); }
    if (!variants.length) { console.warn('no variants for', type); continue; }
    const list = inst.map(([x, y, z, rz, s, v]) => ({
      pos: new THREE.Vector3(x, z, -y), rz, s, v: v % variants.length,
    }));
    const vmeshes = variants.map((vo, vi) => {
      const cap = list.filter(e => e.v === vi).length || 1;
      return meshesOf(vo).map(m => {
        const im = new THREE.InstancedMesh(m.geometry, materialFor(m.material && m.material.name, type), cap);
        im.count = 0;
        im.frustumCulled = false;
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        scene.add(im);
        return im;
      });
    });
    groups.push({ type, cfg, list, vmeshes });
  }
  // fallen logs (static)
  for (const [name, o] of Object.entries(byName)) {
    if (!name.startsWith('log_') || !o.isMesh) continue;
    const m = new THREE.Mesh(o.geometry, materialFor('log'));
    o.updateWorldMatrix(true, false);
    m.applyMatrix4(o.matrixWorld);
    scene.add(m);
  }
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
function cullVegetation(camPos) {
  for (const g of groups) {
    const r = g.cfg.radius * qScale, r2 = r * r;
    const counts = g.vmeshes.map(() => 0);
    for (const e of g.list) {
      const dx = e.pos.x - camPos.x, dz = e.pos.z - camPos.z;
      if (dx * dx + dz * dz > r2) continue;
      _q.setFromAxisAngle(_up, e.rz);
      _s.setScalar(e.s);
      _m.compose(e.pos, _q, _s);
      const k = counts[e.v]++;
      for (const im of g.vmeshes[e.v]) im.setMatrixAt(k, _m);
    }
    g.vmeshes.forEach((arr, vi) => arr.forEach(im => { im.count = counts[vi]; im.instanceMatrix.needsUpdate = true; }));
  }
  if (IMP.mesh) {
    const rin = TYPES.beeches.radius * qScale, rout = QUALITY.imp;
    const cells = IMP.mesh.geometry.getAttribute('aCell');
    let k = 0;
    for (const e of IMP.list) {
      const dx = e.pos.x - camPos.x, dz = e.pos.z - camPos.z, d2 = dx * dx + dz * dz;
      if (d2 <= rin * rin || d2 > rout * rout) continue;
      _q.identity(); _s.set(16 * e.s, 32 * e.s, 1);
      _m.compose(_tmpBase.set(e.pos.x, e.pos.y - 0.5 * e.s, e.pos.z), _q, _s);
      IMP.mesh.setMatrixAt(k, _m); cells.array[k] = e.cell; k++;
    }
    IMP.mesh.count = k; IMP.mesh.instanceMatrix.needsUpdate = true; cells.needsUpdate = true;
  }
}
const _tmpBase = new THREE.Vector3();

// ------------------------------------------------------------------ light shafts in the clearings
const beams = [];
function buildBeams() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uSunCol: U.uSunCol, uGust: U.uGust },
    vertexShader: `varying vec3 vN; varying vec3 vW; varying float vY;
      void main(){ vY = uv.y; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz;
        vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `uniform float uTime; uniform vec3 uSunCol; varying vec3 vN; varying vec3 vW; varying float vY;
      void main(){ vec3 V = normalize(cameraPosition - vW);
        float edge = pow(abs(dot(normalize(vN), V)), 2.0);
        float along = smoothstep(0.0, 0.25, vY) * smoothstep(1.0, 0.55, vY);
        float near = smoothstep(1.5, 7.0, length(cameraPosition - vW));
        float flick = 0.85 + 0.15 * sin(uTime * 0.7 + vW.x * 0.3 + vW.z * 0.2);
        float a = edge * along * near * flick * 0.045;
        gl_FragColor = vec4(uSunCol * a, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  const sun = U.uSunDir.value;
  const rnd = mulberry32(7);
  for (const s of [56, 104, 147]) {
    const c = pathAt(s);
    for (let k = 0; k < 7; k++) {
      const r = 0.6 + rnd() * 1.6, len = 30;
      const geo = new THREE.CylinderGeometry(r, r * 1.15, len, 12, 1, true);
      const m = new THREE.Mesh(geo, mat);
      const p = c.clone().add(new THREE.Vector3((rnd() - 0.5) * 9, 0, (rnd() - 0.5) * 9));
      p.y = groundHeight(p.x, p.z);
      m.position.copy(p).addScaledVector(sun, len * 0.5 - 1.0);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), sun);
      m.renderOrder = 10;
      scene.add(m);
      beams.push(m);
    }
  }
}

function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// ------------------------------------------------------------------ walking
const walk = { s: 22, dir: 1, speed: 0, target: 0, max: 0.75 };
const audio = new ForestAudio();
function toggleWalk() {
  if (walk.target > 0) { walk.target = 0; hint('Angehalten'); }
  else {
    if (walk.s >= PATH_LEN - 4) walk.dir = -1;
    if (walk.s <= 4) walk.dir = 1;
    walk.target = walk.max; hint('Gehen …');
  }
}
let hintTimer = 0;
function hint(t) { hintEl.textContent = t; clearTimeout(hintTimer); hintTimer = setTimeout(() => hintEl.textContent = '', 1800); }

// desktop look controls
let yaw = 0, pitch = 0, dragging = false, moved = 0, lx = 0, ly = 0;
renderer.domElement.addEventListener('pointerdown', e => { dragging = true; moved = 0; lx = e.clientX; ly = e.clientY; });
window.addEventListener('pointerup', () => { if (dragging && moved < 6 && !renderer.xr.isPresenting) toggleWalk(); dragging = false; });
window.addEventListener('pointermove', e => {
  if (!dragging || renderer.xr.isPresenting) return;
  const dx = e.clientX - lx, dy = e.clientY - ly; moved += Math.abs(dx) + Math.abs(dy); lx = e.clientX; ly = e.clientY;
  yaw -= dx * 0.004; pitch = Math.max(-1.2, Math.min(1.2, pitch - dy * 0.004));
});
window.addEventListener('keydown', e => { if (e.code === 'Space') { toggleWalk(); e.preventDefault(); } });

// XR input: pinch (Vision Pro transient-pointer), hand pinch or trigger (Quest)
for (let i = 0; i < 2; i++) {
  const c = renderer.xr.getController(i);
  c.addEventListener('select', toggleWalk);
  rig.add(c);
}

// ------------------------------------------------------------------ main loop
const clock = new THREE.Clock();
let cullTimer = 0, fpsAcc = 0, fpsN = 0;
const tmp = new THREE.Vector3(), camWorld = new THREE.Vector3();
function frame() {
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;
  U.uTime.value = t;
  const gust = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.21)) * (0.5 + 0.5 * Math.sin(t * 0.13 + 1.7));
  U.uGust.value = gust;

  // smooth, comfortable speed changes
  const acc = 0.5;
  walk.speed += Math.max(-acc * dt, Math.min(acc * dt, walk.target - walk.speed));
  walk.s += walk.speed * walk.dir * dt;
  if (walk.s > PATH_LEN - 3 || walk.s < 3) { walk.s = Math.max(3, Math.min(PATH_LEN - 3, walk.s)); walk.target = 0; }
  pathAt(walk.s, tmp);
  rig.position.set(tmp.x, groundHeight(tmp.x, tmp.z), tmp.z);
  if (!renderer.xr.isPresenting) camera.rotation.set(pitch, yaw, 0, 'YXZ');

  // frame-rate guard: shrink detail radii if the headset can't keep up
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 3) {
    const fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0;
    const target = renderer.xr.isPresenting ? 68 : 45;
    if (fps < target && qScale > 0.6) qScale = Math.max(0.6, qScale - 0.1);
    else if (fps > target + 12 && qScale < 1.0) qScale = Math.min(1.0, qScale + 0.05);
  }
  camera.getWorldPosition(camWorld);
  cullTimer -= dt;
  if (cullTimer <= 0) { cullVegetation(camWorld); cullTimer = 0.5; }
  audio.update(camera, gust, walk.speed, dt);
  renderer.render(scene, camera);
}

// ------------------------------------------------------------------ start
async function start() {
  try {
    await load();
  } catch (e) {
    statusEl.textContent = 'Fehler beim Laden: ' + e.message; console.error(e); return;
  }
  const { az, el } = ASSETS.world.sun;
  // blender sun direction (towards the sun) -> three coords
  U.uSunDir.value.set(Math.cos(az) * Math.cos(el), Math.sin(el), -Math.sin(az) * Math.cos(el)).normalize();
  buildTerrain();
  buildSky();
  buildPath();
  buildVegetation();
  buildImpostors();
  buildBeams();
  // look along the path at the start
  const a = pathAt(walk.s), b = pathAt(walk.s + 5);
  const heading = Math.atan2(-(b.x - a.x), -(b.z - a.z));
  rig.rotation.y = heading;
  cullVegetation(rig.position);
  renderer.setAnimationLoop(frame);
  statusEl.textContent = '';
  btnBrowser.disabled = false;
  if (navigator.xr && await navigator.xr.isSessionSupported('immersive-vr').catch(() => false)) {
    btnVR.disabled = false;
  } else {
    btnVR.textContent = 'VR nicht verfügbar';
  }
}

btnBrowser.addEventListener('click', () => { overlay.classList.add('hidden'); audio.start(); });
btnVR.addEventListener('click', async () => {
  audio.start();
  const session = await navigator.xr.requestSession('immersive-vr', {
    optionalFeatures: ['local-floor', 'hand-tracking'],
  });
  renderer.xr.setSession(session);
  overlay.classList.add('hidden');
  session.addEventListener('end', () => overlay.classList.remove('hidden'));
});

start();

// debug hook (used for automated preview snapshots)
window.__wald = {
  snapshot(s = null, yawDeg = 0, pitchDeg = 0, w = 800, h = 450) {
    if (s !== null) walk.s = s;
    yaw = yawDeg * Math.PI / 180; pitch = pitchDeg * Math.PI / 180;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    frame(); cullVegetation(camWorld); frame();
    return renderer.domElement.toDataURL('image/jpeg', 0.8);
  },
  info() { return renderer.info.render; },
  quality() { return { QUALITY, qScale, IS_QUEST, IS_VISION }; },
};
