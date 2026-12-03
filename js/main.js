/* =====================================================================
   DUSTLINE — client. Renderer, atmosphere, streaming terrain, truck,
   survival, raiders, audio, HUD, atlas.
   ===================================================================== */
import * as THREE from './three.module.js';
import { buildTruck, PAINTS, L_TRUCK, L_MASK } from './truck.js';
import * as I from './inventory.js';
import { createInvUI } from './invui.js';
import { loadItemModels, renderIcons, MODELS, ICONS } from './itemmodels.js';
const C = window.WorldCore;
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));

/* ---------------- settings & storage ---------------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem('dustline_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('dustline_' + k, JSON.stringify(v)); } catch (e) { } }
};
const SET = Object.assign({ units: 'mph', qual: 1, time: 30, assist: 1, raid: 1, vol: 0.7, live: 1, dynres: 1, vegcol: 1, paint: 0 }, store.get('settings', {}));
// near: L0 vegetation within this distance (m) of the camera uses full-detail meshes and casts shadows,
// the rest of L0 uses the mid meshes. thin: share of small vegetation (shrubs, rocks, dead trees) kept.
// clouds: sky noise octaves. Index 3 (Very low) is listed first in the menu; indices stay stable for saves.
// post: HDR target + grading pass (msaa: its samples). cloudRes / cloudSteps: sky cubemap face size and
// ray-march steps of the cloud shader (one face is redrawn per frame). shafts: light shafts in the post pass.
const QUAL = [
  { radius: 42000, lodk: 0.95, shadow: 1024, dpr: 1, veg: 0.6, near: 120, thin: 0.6, clouds: 4, post: 1, msaa: 2, cloudRes: 160, cloudSteps: 12, shafts: 0 },
  { radius: 72000, lodk: 1.15, shadow: 2048, dpr: 1.5, veg: 1, near: 170, thin: 1, clouds: 5, post: 1, msaa: 4, cloudRes: 320, cloudSteps: 18, shafts: 1 },
  { radius: 110000, lodk: 1.4, shadow: 4096, dpr: 2, veg: 1, near: 260, thin: 1, clouds: 5, post: 1, msaa: 4, cloudRes: 384, cloudSteps: 26, shafts: 1 },
  { radius: 42000, lodk: 0.8, shadow: 0, dpr: 1, veg: 0.5, near: 90, thin: 0.4, clouds: 3, post: 0, msaa: 0, cloudRes: 96, cloudSteps: 8, shafts: 0 }
];
if (!QUAL[SET.qual]) SET.qual = 1;
let Q = QUAL[SET.qual];

/* ---------------- renderer ---------------- */
const canvas = $('gl');
// The scene renders into an HDR target with its own MSAA (see POST), so the canvas needs none.
// Very low (no post pass) renders straight to the canvas without anti-aliasing.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.92;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = SET.qual >= 1 ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 1, 0.3, 200000);
// dynamic resolution: scale (<= 1) on top of the quality's pixel ratio, see dynRes()
const DR = { scale: 1, sum: 0, n: 0, good: 0, lock: 0 };
const DR_MIN = 0.6;
function resize() {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, Q.dpr) * DR.scale);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize); resize();

/* ---------------- shared atmosphere uniforms ---------------- */
const U = {
  uSunDir: { value: new THREE.Vector3(0.3, 0.5, 0.2).normalize() },
  uSunCol: { value: new THREE.Vector3(1, 0.9, 0.8) },
  uZenith: { value: new THREE.Vector3(0.1, 0.2, 0.45) },
  uHorizon: { value: new THREE.Vector3(0.5, 0.55, 0.6) },
  uDustCol: { value: new THREE.Vector3(0.5, 0.38, 0.26) },
  uFogDen: { value: 2e-5 }, uFogFall: { value: 0.0012 }, uFogBase: { value: 0 },
  uDust: { value: 0 }, uTime: { value: 0 }, uOrg: { value: new THREE.Vector2() },
  uCloud: { value: 0.35 }, uNight: { value: 0 }, uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
  // fog mood: tint colour and amount (teal mist in the Pacific Northwest, amber desert haze ...),
  // and how strongly the sun glows through it (light piercing the mist)
  uFogTint: { value: new THREE.Vector3(0.3, 0.45, 0.45) }, uFogTintAmt: { value: 0 }, uMistGlow: { value: 0.2 }
};
const GL_NOISE = `
float h21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vn(vec2 p, float per){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  vec2 i1 = mod(i + 1.0, per); i = mod(i, per);
  return mix(mix(h21(i), h21(vec2(i1.x, i.y)), u.x), mix(h21(vec2(i.x, i1.y)), h21(i1), u.x), u.y); }
`;
/* salt flats and dry lakes. q: metres (wrapped every 8192 m by uOrg, so every grid here divides 8192);
   fw: metres per pixel (fwidth), used to fade detail into its mean colour before it aliases.
   Salt crust (Bonneville, Badwater): ~2 m polygons with raised white pressure ridges, fine cracks inside.
   Clay playa (Black Rock, Alvord): ~1 m mud plates with dark cracks, smaller plates inside, lighter curled rims. */
const GL_PLAYA = `
vec2 plH(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
// Voronoi on a grid that repeats every per cells: x = distance to the nearest cell edge (cell units), y = cell hash
vec2 plVor(vec2 p, float per, float jit){
  vec2 i = floor(p), f = fract(p), mr = vec2(0.0), mc = vec2(0.0); float md = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y)), c = mod(i + g, per), r = g + 0.5 + jit * (plH(c) - 0.5) - f;
    float d = dot(r, r); if (d < md) { md = d; mr = r; mc = c; }
  }
  float ed = 8.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 g = vec2(float(x), float(y)), c = mod(i + g, per), r = g + 0.5 + jit * (plH(c) - 0.5) - f;
    vec2 dr = r - mr; if (dot(dr, dr) > 1e-5) ed = min(ed, dot(0.5 * (mr + r), normalize(dr)));
  }
  return vec2(ed, plH(mc).x);
}
// a line of width w (cell units) along the cell edges, antialiased; aa = pixel size in cell units
float plLine(float ed, float w, float aa){ return 1.0 - smoothstep(w - aa, w + aa, ed); }
vec3 saltCrust(vec2 q, float fw){
  vec2 wq = q + 1.6 * vec2(vn(q * 0.125, 1024.0), vn(q * 0.125 + 31.0, 1024.0));      // bend the polygons
  float big = vn(q * 0.0078125, 64.0), mid = vn(q * 0.0625, 512.0);
  vec3 cell = mix(vec3(0.5, 0.46, 0.37), vec3(0.6, 0.55, 0.45), mid);                    // linear; the lighting is tuned for darker desert, so keep it below white
  cell = mix(cell, vec3(0.38, 0.35, 0.28), smoothstep(0.62, 0.9, big) * 0.6);           // damp grey pans
  float s1 = clamp(fw / 2.0, 0.0, 1.0), v1 = 1.0 - smoothstep(0.06, 0.3, s1);           // 2 m ridges
  float s2 = clamp(fw / 0.5, 0.0, 1.0), v2 = 1.0 - smoothstep(0.08, 0.35, s2);          // 0.5 m cracks
  vec3 c = cell;
  if (v1 > 0.0) {
    vec2 a = plVor(wq * 0.5, 4096.0, 0.85);
    c *= 0.94 + 0.1 * a.y;                                                               // plate to plate tone
    float ridge = plLine(a.x, 0.065, s1 * 0.75), halo = (1.0 - smoothstep(0.065, 0.26, a.x)) * (1.0 - ridge);
    vec3 rc = vec3(0.74, 0.69, 0.58);
    c = mix(c, c * 0.84, halo * halo * 0.7 * v1);                                       // soft shadow beside the ridge
    c = mix(c, rc, ridge * v1);
    c = mix(c, rc * 0.82, plLine(a.x, 0.012, s1 * 0.75) * v1 * 0.5);                     // hairline on the ridge top
  }
  if (v2 > 0.0) { vec2 b = plVor(wq * 2.0, 16384.0, 0.9); c = mix(c, c * 0.8, plLine(b.x, 0.03, s2 * 0.75) * v2 * 0.6); }
  return mix(cell * (0.97 + 0.03 * (1.0 - v1)), c, max(v1, v2));
}
vec3 clayPlaya(vec2 q, float fw){
  vec2 wq = q + 0.5 * vec2(vn(q * 0.25, 2048.0), vn(q * 0.25 + 17.0, 2048.0));
  float big = vn(q * 0.0078125, 64.0), mid = vn(q * 0.0625, 512.0);
  vec3 cell = mix(vec3(0.27, 0.21, 0.13), vec3(0.34, 0.27, 0.17), mid);
  cell = mix(cell, vec3(0.42, 0.37, 0.27), smoothstep(0.55, 0.85, big) * 0.5);          // pale alkali patches
  float s1 = clamp(fw / 1.0, 0.0, 1.0), v1 = 1.0 - smoothstep(0.05, 0.28, s1);          // 1 m plates
  float s2 = clamp(fw / 0.25, 0.0, 1.0), v2 = 1.0 - smoothstep(0.06, 0.3, s2);          // 0.25 m plates
  vec3 c = cell, crack = vec3(0.06, 0.05, 0.038);
  if (v1 > 0.0) {
    vec2 a = plVor(wq, 8192.0, 0.9);
    c *= 0.9 + 0.18 * a.y;
    c = mix(c, c * 1.18, (plLine(a.x, 0.14, s1) - plLine(a.x, 0.045, s1)) * v1 * 0.7); // curled, sun-bleached rims
    c = mix(c, crack, plLine(a.x, 0.03, s1 * 0.75) * v1);
  }
  if (v2 > 0.0) { vec2 b = plVor(wq * 4.0, 32768.0, 0.9); c = mix(c, mix(c, crack, 0.6), plLine(b.x, 0.035, s2 * 0.75) * v2); }
  return mix(cell * (0.95 + 0.02 * (1.0 - v1)), c, max(v1, v2));
}
`;
const GL_ATMO = `
uniform vec3 uSunDir; uniform vec3 uSunCol; uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uDustCol;
uniform float uFogDen; uniform float uFogFall; uniform float uFogBase; uniform float uDust;
uniform vec3 uFogTint; uniform float uFogTintAmt; uniform float uMistGlow;
vec3 skyBase(vec3 d){
  float y = max(d.y, 0.0);
  float t = pow(1.0 - y, 3.5);
  vec3 c = mix(uZenith, uHorizon, t);
  float sd = max(dot(d, uSunDir), 0.0);
  c += uSunCol * (pow(sd, 5.0) * 0.16 + pow(sd, 40.0) * 0.35) * (0.4 + 0.6 * t);
  c = mix(c, uHorizon * 0.85, smoothstep(0.0, -0.3, d.y));
  c = mix(c, uDustCol * (0.25 + 0.75 * max(uSunDir.y + 0.1, 0.0)), uDust * (0.5 + 0.5 * t));
  return c;
}
vec3 fogColor(vec3 d){
  vec3 fc = mix(skyBase(d), uFogTint * (0.35 + 0.65 * length(uSunCol) / 1.7), uFogTintAmt);
  return fc + uSunCol * pow(max(dot(d, uSunDir), 0.0), 6.0) * uMistGlow;   // sun glowing through the haze
}
vec3 applyFog(vec3 col, vec3 wp){
  vec3 v = wp - cameraPosition; float dist = length(v); vec3 d = v / max(dist, 1e-3);
  float b = uFogFall; float dy = d.y * dist;
  float dens = uFogDen * exp(-b * (cameraPosition.y - uFogBase));
  float integ = abs(dy * b) > 1e-4 ? (1.0 - exp(-b * dy)) / (b * dy) : 1.0;
  float f = clamp(1.0 - exp(-dens * dist * integ), 0.0, 1.0);
  return mix(col, fogColor(d), f);
}
`;
function patch(mat, o = {}) {
  mat.onBeforeCompile = (sh) => {
    for (const k in U) sh.uniforms[k] = U[k];
    let vs = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;\nuniform float uTime;\n' + (o.vhead || ''))
      .replace('#include <project_vertex>', '#include <project_vertex>\n{ vec4 fw = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\n fw = instanceMatrix * fw;\n#endif\n vW = (modelMatrix * fw).xyz; }\n' + (o.vbody || ''));
    let fs = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;\nuniform float uTime; uniform vec2 uOrg;\n' + GL_ATMO + GL_NOISE + (o.fhead || ''))
      .replace('#include <tonemapping_fragment>', 'gl_FragColor.rgb = applyFog(gl_FragColor.rgb, vW);\n#include <tonemapping_fragment>');
    if (o.vert) vs = o.vert(vs);
    if (o.frag) fs = o.frag(fs);
    sh.vertexShader = vs; sh.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => 'dl_' + (o.key || mat.type);
  return mat;
}

/* ---------------- sky ----------------
   The sky and its clouds are ray-marched into a cubemap (skyCube), one face per frame, so the
   expensive cloud shader runs for 1/6 of a cube face's pixels each frame. The visible dome samples
   the cube and adds the sharp things (sun disc, moon, stars) through the cloud transmittance kept
   in alpha. The cube also feeds the PMREM environment lighting. */
const GL_CLOUDS = `
uniform float uCloud; uniform float uNight; uniform vec3 uMoonDir; uniform vec2 uCloudOff; uniform float uTime;
float h31(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vn3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }
float vn2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1,0)), f.x), mix(h21(i + vec2(0,1)), h21(i + vec2(1,1)), f.x), f.y); }
// cumulus field. p: metres (x, z world; y above the camera). Returns extinction per metre.
float cloudD(vec3 p, bool detail){
  float h = (p.y - 1300.0) / 5200.0;
  if (h < 0.0 || h > 1.0) return 0.0;
  float cov = uCloud;
  // cells ~4 km apart: one cumulus each; more cover = more and bigger cells
  vec2 w = p.xz * 0.00014 + vec2(uTime * 0.001, uTime * 0.0004);
  float big = vn2(w) * 0.65 + vn2(w * 2.3 + 7.3) * 0.35;
  float cell = smoothstep(0.52 - cov * 0.42, 0.86 - cov * 0.26, big);
  // lumps ~1 km, warped so they roll over each other like cauliflower
  vec3 q = p * 0.0007 + vec3(uTime * 0.01, -uTime * 0.004, uTime * 0.005);
  vec3 wq = q + (vec3(vn3(q * 0.5 + 3.1), vn3(q * 0.5 + 7.7), vn3(q * 0.5 + 1.3)) - 0.5) * 1.3;
  float lobes = vn3(wq) * 0.6 + vn3(wq * 2.03) * 0.4;
  float topH = 0.36 + 0.64 * cov;                                    // how tall they grow
  float d = cell * 1.35 - h / topH * 0.95 + (lobes - 0.5) * 0.9 - 0.1;    // dome: narrower with height
  d *= smoothstep(0.0, 0.025, h);                                    // flat base
  if (detail && d > -0.08) d -= (1.0 - (vn3(q * 4.1) * 0.65 + vn3(q * 8.7) * 0.35)) * 0.14;   // crisp eroded edges
  return clamp(d * 3.0, 0.0, 1.0) * 0.008;
}
float hg(float c, float g){ float g2 = g * g; return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
vec4 cloudMarch(vec3 d){
  if (d.y < 0.012 || uCloud < 0.02) return vec4(0.0, 0.0, 0.0, 1.0);
  float t0 = 1300.0 / d.y;
  if (t0 > 95000.0) return vec4(0.0, 0.0, 0.0, 1.0);
  float t1 = min(6500.0 / d.y, t0 + 18000.0);
  float dt = (t1 - t0) / float(CLOUD_STEPS);
  float t = t0 + dt * h21(gl_FragCoord.xy);
  bool moon = uSunDir.y < -0.05;
  vec3 L = moon ? uMoonDir : uSunDir;
  vec3 Lc = moon ? vec3(0.05, 0.065, 0.11) * uNight : uSunCol;
  float mu = dot(d, L);
  float phase = mix(hg(mu, 0.6), hg(mu, -0.25), 0.35) * 12.566;      // forward glow + soft back-scatter
  vec3 acc = vec3(0.0); float T = 1.0;
  vec3 off = vec3(uCloudOff.x, 0.0, uCloudOff.y);
  for (int i = 0; i < CLOUD_STEPS; i++) {
    vec3 p = d * t + off;
    float den = cloudD(p, true);
    if (den > 1e-5) {
      float ls = cloudD(p + L * 200.0, false) * 200.0 + cloudD(p + L * 650.0, false) * 450.0;
      // single scattering + two softer orders for multiple scattering: dense clouds stay bright
      float e1 = exp(-ls * 1.1), e2 = exp(-ls * 0.32), e3 = exp(-ls * 0.1);
      float a = 1.0 - exp(-den * dt);
      float h = clamp((p.y - 1300.0) / 5200.0, 0.0, 1.0);
      vec3 skyC = uZenith * 0.45 + uHorizon * 0.55;
      vec3 amb = mix(skyC, vec3(dot(skyC, vec3(0.333))), 0.5) * (0.65 + 0.55 * h);   // grey-blue shaded sides
      float powder = 1.0 - exp(-den * 500.0);
      vec3 col = Lc * (e1 * phase + e2 * 0.5 * mix(phase, 1.0, 0.6) + e3 * 0.28) * (0.45 + 0.55 * powder) * 1.2 + amb;
      acc += T * a * col;
      T *= 1.0 - a;
      if (T < 0.02) break;
    }
    t += dt;
  }
  // far clouds fade into the horizon haze (aerial perspective)
  float fa = 1.0 - exp(-t0 / 42000.0);
  acc = mix(acc, skyBase(d) * (1.0 - T), fa);
  return vec4(acc, T);
}
`;
// cube pass: sky gradient + clouds (no sun disc), alpha = how much the clouds let through
const skyCubeMat = new THREE.ShaderMaterial({
  uniforms: Object.assign({ uCloudOff: { value: new THREE.Vector2() } }, U),
  defines: { CLOUD_STEPS: Q.cloudSteps }, depthWrite: false, depthTest: false, side: THREE.BackSide,
  vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `varying vec3 vDir;
  ${GL_ATMO}${GL_NOISE}${GL_CLOUDS}
  void main(){
    vec3 d = normalize(vDir);
    vec3 sky = d.y > 0.0 ? skyBase(d) : skyBase(normalize(vec3(d.x, 0.0, d.z) + vec3(1e-4, 0.0, 0.0))) * 0.92;  // (straight down: no NaN)
    vec4 cl = cloudMarch(d);
    gl_FragColor = vec4(sky * cl.a + cl.rgb, cl.a);
  }`
});
const skyCubeScene = new THREE.Scene();
skyCubeScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 48, 24), skyCubeMat));
let skyCubeRT = null, skyCubeCam = null, skyFace = 0;
function makeSkyCube() {
  if (skyCubeRT) skyCubeRT.dispose();
  skyCubeRT = new THREE.WebGLCubeRenderTarget(Q.cloudRes, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  skyCubeCam = new THREE.CubeCamera(1, 1000, skyCubeRT);
  skyCubeCam.updateMatrixWorld(true);
  if (skyMat) { skyMat.uniforms.tSky.value = skyCubeRT.texture; skyMat.uniforms.uTexel.value = 1.6 / Q.cloudRes; }
  skyCubeMat.defines.CLOUD_STEPS = Q.cloudSteps; skyCubeMat.needsUpdate = true;
  updateSkyCube(true);
}
// redraw one face (or all): clouds drift slowly, so a face every frame looks continuous
function updateSkyCube(all) {
  if (!skyCubeRT) return;
  if (skyCubeCam.coordinateSystem !== renderer.coordinateSystem) { skyCubeCam.coordinateSystem = renderer.coordinateSystem; skyCubeCam.updateCoordinateSystem(); }
  skyCubeMat.uniforms.uCloudOff.value.set(((O.x + camera.position.x) % 1e6 + 1e6) % 1e6, ((-(O.y) + camera.position.z) % 1e6 + 1e6) % 1e6);
  const prev = renderer.getRenderTarget(), cams = skyCubeCam.children;
  for (let k = 0; k < (all ? 6 : 1); k++) {
    const f = all ? k : skyFace; skyFace = (skyFace + 1) % 6;
    renderer.setRenderTarget(skyCubeRT, f);
    renderer.render(skyCubeScene, cams[f]);
  }
  renderer.setRenderTarget(prev);
}
let skyMat = null;
skyMat = new THREE.ShaderMaterial({
  uniforms: Object.assign({ tSky: { value: null }, uTexel: { value: 0.006 } }, U), depthWrite: false, depthTest: false, side: THREE.BackSide,
  vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `uniform float uTime; uniform float uNight; uniform vec3 uMoonDir; uniform samplerCube tSky; uniform float uTexel; varying vec3 vDir;
  ${GL_ATMO}${GL_NOISE}
  void main(){
    vec3 d = normalize(vDir);
    // 5 taps about one cube texel apart: soft clouds instead of magnified texel blocks
    vec3 ta = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), tb = cross(d, ta);
    float o = uTexel;
    vec4 sk = textureCube(tSky, d) * 0.4 + (textureCube(tSky, d + ta * o) + textureCube(tSky, d - ta * o) + textureCube(tSky, d + tb * o) + textureCube(tSky, d - tb * o)) * 0.15;
    vec3 c = sk.rgb; float T = sk.a;
    float sd = dot(d, uSunDir);
    c += uSunCol * smoothstep(0.99955, 0.99985, sd) * 30.0 * smoothstep(-0.03, 0.01, d.y) * (1.0 - uDust * 0.8) * T;
    if (d.y > 0.0) {
      vec3 sp = d * 380.0; vec3 ip = floor(sp);
      float h = h21(ip.xy + ip.z * 17.31);
      float st = step(0.9972, h) * smoothstep(0.55, 0.0, length(fract(sp) - 0.5));
      c += vec3(0.9, 0.92, 1.0) * st * uNight * (0.7 + 0.3 * sin(uTime * 4.0 + h * 300.0)) * 2.0 * (1.0 - uDust) * T;
      float mw = smoothstep(0.35, 0.0, abs(dot(d, normalize(vec3(0.3, 0.55, -0.75))))) * vn(d.xz * 9.0 + d.y * 4.0, 4096.0);
      c += vec3(0.06, 0.07, 0.1) * mw * uNight * 0.4 * T;
    }
    float md = dot(d, uMoonDir);
    c += vec3(0.85, 0.88, 0.95) * smoothstep(0.99975, 0.99987, md) * uNight * 2.2 * T;
    // thick weather: the low sky dissolves into the fog colour too
    float fs = clamp(uFogDen * 800.0, 0.0, 0.9) * (1.0 - smoothstep(-0.05, 0.55, d.y));
    c = mix(c, fogColor(d), fs);
    c += vec3(0.1, 0.13, 0.2) * pow(max(md, 0.0), 40.0) * uNight * 0.5;
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 48, 24), skyMat);
sky.frustumCulled = false; sky.renderOrder = -10;
scene.add(sky);
const pmrem = new THREE.PMREMGenerator(renderer);
let envRT = null, envSunY = -9, envTime = 0;
function updateEnv(force) {
  const now = performance.now();
  if (!force && (Math.abs(U.uSunDir.value.y - envSunY) < 0.015 || now - envTime < 1500) && now - envTime < 8000) return;
  envSunY = U.uSunDir.value.y; envTime = now;
  const rt = pmrem.fromCubemap(skyCubeRT.texture);
  scene.environment = rt.texture; scene.environmentIntensity = 0.6;   // a vivid sky should not tint everything blue
  if (envRT) envRT.dispose();
  envRT = rt;
}

/* ---------------- post: HDR target + one grading pass ----------------
   exposure -> light shafts -> radial speed blur -> filmic curve (ACES fit) -> saturation, vibrance,
   contrast, split toning (shadow / highlight tints) -> vignette -> sRGB + dither. All grading values
   come from updateAtmosphere (time of day, weather, biome) and the speed of the camera. */
const POST = { on: false, rt: null, w: 0, h: 0 };
const postMat = new THREE.ShaderMaterial({
  uniforms: {
    tColor: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uExposure: { value: 1 },
    uSat: { value: 1.18 }, uVib: { value: 0.35 }, uContrast: { value: 1.08 },
    uShadowTint: { value: new THREE.Vector3(0.96, 1.0, 1.06) }, uHighTint: { value: new THREE.Vector3(1.05, 1.0, 0.94) },
    uVig: { value: 0.28 }, uSpeed: { value: 0 }, uSunUV: { value: new THREE.Vector2(0.5, 0.5) }, uShafts: { value: 0 },
    uShaftCol: { value: new THREE.Vector3(1, 0.8, 0.6) }, uTime: U.uTime
  },
  defines: { SHAFTS: Q.shafts },
  depthWrite: false, depthTest: false,
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: `uniform sampler2D tColor; uniform vec2 uRes; uniform float uExposure, uSat, uVib, uContrast, uVig, uSpeed, uShafts, uTime;
  uniform vec3 uShadowTint, uHighTint, uShaftCol; uniform vec2 uSunUV; varying vec2 vUv;
  vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
  float lum(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
  void main(){
    vec2 uv = vUv;
    vec4 c0 = texture2D(tColor, uv); vec3 c = c0.rgb;
    if (uSpeed > 0.002 && c0.a > 0.5) {               // radial blur, strongest at the edges: rushing past
      vec2 dir = uv - 0.5; float k = uSpeed * smoothstep(0.12, 0.75, length(dir * vec2(uRes.x / uRes.y, 1.0)));
      vec3 acc = c;
      for (int i = 1; i < 8; i++) acc += texture2D(tColor, uv - dir * k * 0.055 * float(i) / 7.0).rgb;
      c = acc / 8.0;
    }
    #if SHAFTS
    if (uShafts > 0.002) {              // light shafts: march toward the sun, gather bright sky
      vec2 dv = (uSunUV - uv) / 22.0; float il = 0.0, dec = 1.0;
      vec2 p = uv + dv * fract(sin(dot(gl_FragCoord.xy, vec2(41.3, 289.1))) * 9187.1);   // jittered start: no ghost copies
      for (int i = 0; i < 22; i++) { p += dv; vec3 s = texture2D(tColor, clamp(p, 0.001, 0.999)).rgb; il += min(max(lum(s) - 1.1, 0.0), 1.2) * dec; dec *= 0.94; }
      float fall = smoothstep(1.2, 0.0, length((uv - uSunUV) * vec2(uRes.x / uRes.y, 1.0)));
      c += uShaftCol * il * uShafts * 0.045 * fall;
    }
    #endif
    c = aces(c * uExposure);
    float l = lum(c);
    c = mix(vec3(l), c, uSat);
    float s = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
    c = mix(vec3(l), c, 1.0 + uVib * (1.0 - s));                       // vibrance: lift dull colours most
    c = clamp(c, 0.0, 1.0);
    c = mix(c, c * c * (3.0 - 2.0 * c), uContrast - 1.0);              // S-curve
    c *= mix(uShadowTint, uHighTint, smoothstep(0.05, 0.75, lum(c)));
    vec2 vq = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
    c *= 1.0 - (uVig + uSpeed * 0.25) * smoothstep(0.35, 1.05, length(vq) * 1.25);
    c = clamp(c, 0.0, 1.0);
    c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
    float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 61.0, vec2(12.9898, 78.233))) * 43758.5453);
    gl_FragColor = vec4(c + (n - 0.5) / 255.0, 1.0);
  }`
});
const postScene = new THREE.Scene(), postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
{ const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)); g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const m = new THREE.Mesh(g, postMat); m.frustumCulled = false; postScene.add(m); }
const _dbs = new THREE.Vector2();
function postSetup() {
  POST.on = !!Q.post && renderer.extensions.has('EXT_color_buffer_float');
  postMat.defines.SHAFTS = Q.shafts; postMat.needsUpdate = true;
  if (POST.rt) { POST.rt.dispose(); POST.rt = null; }
  POST.w = POST.h = 0;
}
function renderFrame() {
  const cab = cabView() || (FOOT.on && EXIT.t < 0.7);   // the cab pass also while the view glides out of the seat
  if (cab) camera.layers.disable(L_TRUCK); else camera.layers.enable(L_TRUCK);
  cabSun.visible = cab;
  renderer.info.reset();
  if (!POST.on) { renderer.render(scene, camera); if (cab) renderCab(false); return; }
  renderer.getDrawingBufferSize(_dbs);
  if (!POST.rt || POST.w !== _dbs.x || POST.h !== _dbs.y) {
    if (POST.rt) POST.rt.dispose();
    POST.rt = new THREE.WebGLRenderTarget(_dbs.x, _dbs.y, { type: THREE.HalfFloatType, samples: Q.msaa, depthBuffer: true });
    POST.w = _dbs.x; POST.h = _dbs.y; postMat.uniforms.uRes.value.set(_dbs.x, _dbs.y);
  }
  renderer.setRenderTarget(POST.rt);
  renderer.render(scene, camera);
  if (cab) renderCab(true);
  renderer.setRenderTarget(null);
  postMat.uniforms.tColor.value = POST.rt.texture;
  postMat.uniforms.uExposure.value = renderer.toneMappingExposure;
  renderer.render(postScene, postCam);
}

/* ---------------- lights ---------------- */
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.castShadow = Q.shadow > 0;
sun.shadow.mapSize.set(Q.shadow || 512, Q.shadow || 512);
const SH = 130;
Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 1, far: 1400 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.6;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0x8899aa, 0x3a3226, 1.0);
scene.add(hemi);
/* The player's truck lives on layer L_TRUCK. Chase views draw it with the world. Cab and hood views
   hide it from the world pass (it still casts world shadows) and draw it in a second pass on top
   (renderCab): own camera with a 2 cm near plane, own small sun shadow (crisp pillar and roof shadows
   across the dash), and a mask pass that zeroes alpha under opaque truck pixels so the post pass
   keeps the cab out of the speed blur. */
camera.layers.enable(L_TRUCK); sun.shadow.camera.layers.enable(L_TRUCK); hemi.layers.enable(L_TRUCK);
renderer.info.autoReset = false;
const cabSun = new THREE.DirectionalLight(0xffffff, 0);
cabSun.layers.set(L_TRUCK); cabSun.visible = false; cabSun.castShadow = Q.shadow > 0;
cabSun.shadow.mapSize.set(1024, 1024); cabSun.shadow.bias = -0.0004; cabSun.shadow.normalBias = 0.015;
Object.assign(cabSun.shadow.camera, { left: -3.4, right: 3.4, top: 3.4, bottom: -3.4, near: 0.5, far: 24 });
cabSun.shadow.camera.layers.set(L_TRUCK);
scene.add(cabSun, cabSun.target);
const cabCam = new THREE.PerspectiveCamera(66, 1, 0.02, 120);
const maskMat = new THREE.MeshBasicMaterial({ color: 0, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.ZeroFactor, depthWrite: false });
const CAB = { occ: 1, occT: 0, occTarget: 1 };
const cabView = () => !FOOT.on && (camMode === 2 || camMode === 3) && (G.state === 'drive' || G.state === 'map');
function renderCab(mask) {
  cabCam.position.copy(camera.position); cabCam.quaternion.copy(camera.quaternion);
  if (cabCam.fov !== camera.fov || cabCam.aspect !== camera.aspect) { cabCam.fov = camera.fov; cabCam.aspect = camera.aspect; cabCam.updateProjectionMatrix(); }
  renderer.autoClear = false; renderer.clearDepth();
  cabCam.layers.set(L_TRUCK); renderer.render(scene, cabCam);
  if (mask) { scene.overrideMaterial = maskMat; cabCam.layers.set(L_MASK); renderer.render(scene, cabCam); scene.overrideMaterial = null; }
  renderer.autoClear = true;
}
// cab light: the world sun (or moon) through the windows, dimmed while terrain hides it
const _ld = new THREE.Vector3();
function updateCabLight(dt) {
  _ld.copy(sun.position).sub(sun.target.position).normalize();
  if ((CAB.occT -= dt) <= 0) {
    CAB.occT = 0.25; CAB.occTarget = 1;
    if (_ld.y > 0) {
      const wx = wxOf(truck.pos.x), wy = wyOf(truck.pos.z), y0 = truck.pos.y + 0.8;
      for (let d = 6; d < 2500; d *= 1.45) if (terrainH(wx + _ld.x * d, wy - _ld.z * d) > y0 + _ld.y * d) { CAB.occTarget = 0; break; }
    }
  }
  CAB.occ = damp(CAB.occ, CAB.occTarget, 3, dt);
  cabSun.color.copy(sun.color); cabSun.intensity = sun.intensity * CAB.occ;
  cabSun.target.position.copy(truck.pos); cabSun.position.copy(truck.pos).addScaledVector(_ld, 10);
  cabSun.target.updateMatrixWorld();
}

/* ---------------- materials ---------------- */
const terrainMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.96, metalness: 0, envMapIntensity: 0.9 }), {
  key: 'terrain',
  vhead: 'attribute vec4 tcol; attribute vec4 aux; varying vec4 vCol; varying vec4 vAux; varying vec3 vN;',
  vbody: 'vCol = tcol; vAux = aux; vN = normal;',
  fhead: 'varying vec4 vCol; varying vec4 vAux; varying vec3 vN;' + GL_PLAYA,
  frag: (s) => s.replace('#include <color_fragment>', `
  {
    vec2 q = vW.xz + uOrg;
    vec3 base = pow(vCol.rgb, vec3(2.2));
    float n1 = vn(q * 0.25, 2048.0), n2 = vn(q * 0.03125, 256.0), n3 = vn(q * 2.0, 16384.0), n4 = vn(q * 0.0078125, 64.0);
    base *= 0.74 + 0.30 * n2 + 0.18 * n4 + 0.12 * n1 - 0.07 * n3;
    vec3 N = normalize(vN);
    float slope = 1.0 - N.y;
    vec3 rock = mix(vec3(0.12, 0.105, 0.09), vec3(0.23, 0.2, 0.17), n1 * 0.6 + n4 * 0.4);
    rock = mix(rock, base * 0.8, 0.35);
    rock *= 0.82 + 0.22 * sin(vW.y * 0.85 + n2 * 4.0);
    float rk = smoothstep(0.2, 0.38, slope + (n1 - 0.5) * 0.12 + (n2 - 0.5) * 0.1);
    base = mix(base, rock, rk);
    if (vAux.z + vAux.w > 0.004) {          // salt flats and dry lakes: polygon crust or mud cracks
      float fw = length(fwidth(q));
      base = mix(base, saltCrust(q, fw), vAux.z * (1.0 - rk));
      base = mix(base, clayPlaya(q, fw), vAux.w * (1.0 - rk));
    }
    float sn = vAux.x * smoothstep(0.5, 0.78, N.y + (n2 - 0.5) * 0.25);
    base = mix(base, vec3(0.78, 0.81, 0.86), sn);
    base = mix(base, vec3(0.03, 0.03, 0.032), vAux.y * 0.9);
    diffuseColor.rgb = base;
  }`)
});
const roadMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.86, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, envMapIntensity: 0.7 }), {
  key: 'road',
  vhead: 'attribute vec2 ruv; attribute vec2 raux; varying vec2 vR; varying vec2 vU;',
  vbody: 'vR = raux; vU = ruv;',
  fhead: 'varying vec2 vR; varying vec2 vU;',
  frag: (s) => s.replace('#include <color_fragment>', `
  {
    vec2 q = vW.xz + uOrg;
    float u = vU.x, sa = vU.y, au = abs(u);
    float cls = floor(vR.x / 60.0 + 0.01); float dir = floor(mod(vR.x, 60.0) / 10.0 + 0.01) - 1.0;
    float sand = vR.y / 255.0;
    float n1 = vn(q * 0.5, 4096.0), n2 = vn(q * 0.0625, 512.0), n3 = vn(q * 4.0, 32768.0);
    vec3 asph = vec3(0.036, 0.036, 0.038) * (0.72 + 0.35 * n1 + 0.3 * n2) + 0.008 * n3;
    asph = mix(asph, vec3(0.02, 0.02, 0.021), step(0.74, vn(q * 0.03125 + 9.0, 256.0)) * 0.85);
    float cr = 1.0 - smoothstep(0.0, 0.03, abs(vn(q * 0.25 + 3.7, 2048.0) - 0.5));
    float cr2 = 1.0 - smoothstep(0.0, 0.02, abs(vn(q * 1.0 + 1.3, 8192.0) - 0.5));
    asph = mix(asph, vec3(0.01), max(cr * 0.75, cr2 * 0.5 * n2));
    vec3 col = asph;
    if (au > 1.0) col = mix(vec3(0.09, 0.075, 0.058), vec3(0.15, 0.12, 0.09), n1);
    float e = cls < 0.5 ? 0.66 : (cls < 1.5 ? 0.71 : 0.84);
    float lw = 0.022, m = 0.0; vec3 mc = vec3(0.7, 0.68, 0.63);
    if (cls < 0.5) {
      float yl = 1.0 - smoothstep(lw, lw * 1.7, abs(u + dir * e));
      float wl = 1.0 - smoothstep(lw, lw * 1.7, abs(u - dir * e));
      float dash = (1.0 - smoothstep(lw, lw * 1.7, au)) * step(mod(sa, 12.0), 3.0);
      m = max(max(yl, wl), dash); if (yl > 0.5) mc = vec3(0.72, 0.5, 0.1);
    } else {
      float edge = 1.0 - smoothstep(lw, lw * 1.7, abs(au - e));
      float cen = cls < 1.5 ? 1.0 - smoothstep(lw * 0.6, lw * 1.1, abs(au - 0.04)) : (1.0 - smoothstep(lw, lw * 1.7, au)) * step(mod(sa, 12.0), 4.0);
      m = max(edge, cen); if (cen > 0.5) mc = vec3(0.72, 0.5, 0.1);
    }
    if (cls > 2.5) { // dirt road: packed earth, two wheel ruts, no paint
      vec3 dc = mix(vec3(0.12, 0.08, 0.045), vec3(0.19, 0.135, 0.08), n1 * 0.7 + n2 * 0.3) * (0.85 + 0.3 * sand);
      float rut = 1.0 - smoothstep(0.1, 0.22, abs(au - 0.45));
      col = mix(dc * (1.0 - 0.22 * rut), vec3(0.11, 0.1, 0.07), step(1.0, au) * 0.4);
      m = 0.0;
    }
    float wear = smoothstep(0.2, 0.75, vn(q * 0.125 + 3.1, 1024.0)) * (0.6 + 0.4 * n3);
    m *= step(au, 1.0) * (0.25 + 0.75 * wear);
    col = mix(col, mc * 0.5, m);
    float sd = sand * smoothstep(0.42, 0.8, vn(q * 0.0625 + 7.0, 512.0) * 0.8 + au * 0.4 + n1 * 0.15);
    col = mix(col, vec3(0.4, 0.3, 0.19), sd);
    float leaf = (1.0 - sand) * smoothstep(0.7, 0.95, vn(q * 0.5 + 21.0, 4096.0)) * smoothstep(0.4, 1.0, au) * 0.6;
    col = mix(col, vec3(0.16, 0.09, 0.03), leaf);
    diffuseColor.rgb = col;
  }`)
});
/* water: retro tropical look (think 90s racing-game beaches), kept cheap. Per vertex (waux): kind (sea, lake,
   river), depth below the water line (1/20 m units), river flow, tropical strength (full in the Keys and the Gulf,
   muted in the north). Depth colour in hard bands (turquoise shallows -> blue -> ultramarine), wave shading in
   3 steps, scrolling highlight stripes, a pulsing foam line at the shore, sun glints. Two noise lookups, no
   reflection or refraction pass; fog is applied by patch(). All patterns repeat every 8192 m (uOrg wrap). */
const GL_WATER = `
  {
    float d = vWa.y * 12.75, trop = vWa.w, kind = floor(vWa.x * 255.0 + 0.5);
    vec2 q = vW.xz + uOrg; float t = uTime;
    float sp = kind > 1.5 ? 1.6 : kind > 0.5 ? 0.6 : 1.0;           // rivers run, lakes are calm
    float n1 = vn(q * 0.0625 + vec2(t * 0.03, t * 0.017) * sp, 512.0);          // big slow warp (16 m)
    float n2 = vn(q * 0.5 + vec2(-t * 0.21, t * 0.15) * sp, 4096.0);            // ripples (2 m)
    // depth colour, banded: the bands wobble a little so they read as shapes, not contour lines
    vec3 sh = mix(vec3(0.16, 0.42, 0.38), vec3(0.12, 0.95, 0.80), trop);
    vec3 md = mix(vec3(0.05, 0.25, 0.32), vec3(0.00, 0.58, 0.86), trop);
    vec3 dp = mix(vec3(0.02, 0.09, 0.16), vec3(0.03, 0.18, 0.58), trop);
    float db = d + (n1 - 0.5) * 0.9;
    float k1 = floor(clamp(smoothstep(0.35, 2.2, db) * 3.0, 0.0, 3.0)) / 3.0;
    float k2 = floor(clamp(smoothstep(2.4, 3.9, db) * 2.0, 0.0, 2.0)) / 2.0;   // open water (carve plateau 4 m) is deep
    vec3 base = mix(mix(sh, md, k1), dp, k2);
    // wave normal from a travelling wave (period divides 8192 m) warped by n1
    float ph = TAU * (q.x * 448.0 + q.y * 192.0) / 8192.0 - t * 1.3 * sp + n1 * 7.0;
    float sw = sin(ph), cw = cos(ph);
    vec3 nW = normalize(vec3(-cw * 0.10 + (n2 - 0.5) * 0.12, 1.0, -cw * 0.045 + (n2 - 0.5) * 0.12));
    vec3 Vd = normalize(cameraPosition - vW);
    // light: three's own light (with shadows), wave shading quantised to 3 steps
    float rel = dot(nW, uSunDir) / max(uSunDir.y, 0.05);
    float lq = 0.8 + 0.2 * floor(clamp(rel, 0.0, 1.6) * 1.9);
    vec3 dir = reflectedLight.directDiffuse * lq, amb = reflectedLight.indirectDiffuse;
    float lum = dot(dir + amb, vec3(0.333));
    vec3 col = base * (dir + amb) * 1.15;
    // highlight stripes: crests of the travelling wave, broken up by the ripples
    float stripe = smoothstep(0.82, 0.96, sw) * smoothstep(0.35, 0.65, n2) * (1.0 - k2 * 0.6);
    col += vec3(0.75, 0.95, 1.0) * stripe * lum * mix(0.35, 0.7, trop);
    // caustic net in the shallows
    float cn = 1.0 - abs(n2 * 2.0 - 1.0);
    col += vec3(0.6, 1.0, 0.9) * smoothstep(0.86, 0.97, cn) * (1.0 - smoothstep(0.6, 2.6, d)) * lum * 0.5 * trop;
    // sky tint at grazing angles (no reflection pass)
    float fr = pow(1.0 - clamp(dot(nW, Vd), 0.0, 1.0), 4.0);
    col = mix(col, uHorizon * (0.55 + 0.45 * uSunCol), fr * 0.45);
    // foam: a line at the shore that breathes, and a thin wave line rolling in
    float pulse = 0.5 + 0.5 * sin(t * 1.4 + n1 * 9.0);
    float foam = 1.0 - smoothstep(0.08, 0.3 + 0.18 * pulse, d);
    float roll = fract(t * 0.22 + n1 * 0.6);
    foam = max(foam, (1.0 - smoothstep(0.0, 0.07, abs(d - (0.75 - roll * 0.6)))) * (1.0 - roll) * 0.8 * (1.0 - step(1.5, kind)));
    foam *= step(0.004, vWa.y + 0.004 * step(d, 0.0)) * smoothstep(0.3, 0.55, n2 + 0.25);
    col = mix(col, vec3(0.95, 0.98, 1.0) * max(lum, 0.04) * 1.25, foam);
    // sun glints: thresholded ripples where the sun reflects
    float g = pow(max(dot(reflect(-Vd, nW), uSunDir), 0.0), 28.0) * smoothstep(0.0, 0.12, uSunDir.y);
    col += uSunCol * step(0.95, vn(q * 2.0 + vec2(t * 0.9, -t * 0.6), 16384.0)) * g * 3.0;
    outgoingLight = col;
    diffuseColor.a = max(mix(0.5, 0.93, smoothstep(0.15, 3.0, d)), foam);
  }
`;
const waterMat = patch(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, transparent: true, envMapIntensity: 1 }), {
  key: 'water',
  vhead: 'attribute vec4 waux; varying vec4 vWa;',
  vbody: 'vWa = waux;',
  fhead: 'varying vec4 vWa;\n#define TAU 6.283185307\n',
  frag: (s) => s.replace('#include <opaque_fragment>', GL_WATER + '#include <opaque_fragment>')
});
const bridgeMat = patch(new THREE.MeshStandardMaterial({ color: 0x6f6a62, roughness: 0.9, side: THREE.DoubleSide }), { key: 'bridge' });
const vegMat = patch(new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), {
  key: 'veg',
  vhead: 'attribute float fol;',
  vert: (s) => s.replace('#include <color_vertex>', `
  #if defined(USE_INSTANCING_COLOR)
    vColor = vec3(1.0);
    vec3 ic = pow(instanceColor.xyz, vec3(2.2));
    vColor.xyz = mix(vec3(0.05, 0.035, 0.022) * (0.6 + instanceColor.r), ic, fol);
  #endif`).replace('#include <begin_vertex>', `#include <begin_vertex>
  #ifdef USE_INSTANCING
  { vec2 ph = instanceMatrix[3].xz * 0.13; float sw = sin(uTime * 1.3 + ph.x + ph.y) * 0.010 + sin(uTime * 2.9 + ph.x * 1.7) * 0.005;
    transformed.x += sw * position.y * position.y * fol; transformed.z += sw * 0.7 * position.y * position.y * fol; }
  #endif`)
});
const BW = { dx: 3.6, fl: 3.4, w: 1.3, y0: 0.9, y1: 2.25 };   // window grid: core.js BWIN_DX, BFLOOR, BWIN_W, BWIN_Y0, BWIN_Y1
/* buildings: procedural concrete, gravel roofs, moss by biome (core.js BUILDINGS for the geometry).
   kind: 0 outer wall, 1 inner wall / ceiling, 2 gravel roof, 3 inner floor, 4 rusty metal, 5 wood, 6 plain concrete,
   7 painted metal door; +8 = indoors (dim ambient light). wl: wall coords (along the wall from its centre, height
   above the ground floor). Upper-floor windows are painted here, on the same columns as the real ground-floor holes
   (core.js bldCols): blacked out, boarded, shuttered or shattered, picked per window. paint = 1 also paints the
   ground floor (solid boxes, far LODs). Detail uses local wall coords, or world coords (wrapped by uOrg) on flats. */
const GL_BLD = `
float bConc(vec2 p, float sd){
  float b1 = vn(p * 0.32 + sd * 31.0, 1e4), b2 = vn(p * 1.9 + sd * 7.0, 1e4), g = h21(floor(p * 45.0));
  float c = 0.8 + 0.26 * b1 + 0.1 * b2 + 0.05 * (g - 0.5);
  float fy = fract(p.y / 1.2); c *= 1.0 - 0.16 * (1.0 - smoothstep(0.006, 0.018, min(fy, 1.0 - fy) * 1.2));   // formwork joints
  vec2 th = (fract(p / vec2(0.6, 1.2) + vec2(0.5, 0.25)) - 0.5) * vec2(0.6, 1.2);
  c *= 1.0 - 0.45 * (1.0 - smoothstep(0.018, 0.03, length(th)));                                                  // tie holes
  return c;
}
vec3 bMoss(vec3 col, float m){ return mix(col, vec3(0.045, 0.065, 0.025), clamp(m, 0.0, 0.8)); }
vec3 bWood(vec2 p, float sd){
  float pl = fract(p.y / 0.2), id = floor(p.y / 0.2);
  vec3 c = vec3(0.30, 0.21, 0.12) * (0.65 + 0.5 * h21(vec2(id, sd * 9.0))) * (0.8 + 0.3 * vn(vec2(p.x * 0.8, p.y * 9.0) + id, 1e4));
  return c * (1.0 - 0.75 * step(pl, 0.07));
}
vec3 bRust(vec2 p, vec3 paint){ float r = vn(p * 1.3, 1e4) * 0.7 + vn(p * 6.0, 1e4) * 0.3; return mix(paint, vec3(0.13, 0.055, 0.02), smoothstep(0.5, 0.75, r)); }
vec3 bldSurf(float kind, vec2 wl, float halfL, float sd, float moss, float topRel, float paint, vec3 wq, vec3 nW, out float rough){
  rough = 0.95;
  vec2 fq = wq.xz;                                                  // world coords for flats (wrapped every 8192 m)
  vec2 sq = vec2(wq.x + wq.z, wq.y);                                // world coords for props
  vec3 grey = vec3(0.115, 0.11, 0.1) * (0.82 + 0.36 * sd);
  if (kind < 0.5) {                                                 // outer wall
    vec3 col = grey * bConc(wl, sd);
    col *= 1.0 - 0.22 * smoothstep(0.55, 0.85, vn(vec2(wl.x * 2.2, wl.y * 0.07) + sd * 3.0, 1e4));   // rain streaks
    col *= 1.0 - 0.3 * smoothstep(1.0, -0.5, wl.y);                                                  // grime at the foot
    float m = moss * 0.45 * (smoothstep(0.62, 0.85, vn(wl * 0.7 + sd * 5.0, 1e4) + 0.3 * smoothstep(1.2, -0.5, wl.y)) + 0.5 * smoothstep(0.72, 0.92, vn(vec2(wl.x * 3.0, wl.y * 0.12) + 9.0, 1e4)));
    col = bMoss(col, m);
    // painted windows
    float n = max(0.0, floor((2.0 * halfL - 1.2) / ${BW.dx.toFixed(1)}));
    float sh = mod(n, 2.0) > 0.5 ? 0.0 : ${(BW.dx / 2).toFixed(2)};
    float u = (wl.x + sh) / ${BW.dx.toFixed(1)} + 0.5, cI = floor(u), fu = fract(u);
    float cen = cI * ${BW.dx.toFixed(1)} - sh;
    float row = floor(wl.y / ${BW.fl.toFixed(1)}), fv = wl.y - row * ${BW.fl.toFixed(1)};
    bool okCol = n > 0.5 && abs(cen) <= (n - 1.0) * ${(BW.dx / 2).toFixed(2)} + 0.01 && abs(cen) < halfL - 1.2;
    bool okRow = row >= 1.0 - paint && wl.y + 0.5 < topRel;
    float lx = (fu - 0.5) * ${BW.dx.toFixed(1)}, ly = fv - ${BW.y0.toFixed(2)};
    if (okCol && okRow) {
      float wi = step(abs(lx), ${(BW.w / 2).toFixed(2)}) * step(0.0, ly) * step(ly, ${(BW.y1 - BW.y0).toFixed(2)});
      float sill = step(abs(lx), ${(BW.w / 2 + 0.12).toFixed(2)}) * step(-0.12, ly) * step(ly, 0.0);
      col = mix(col, grey * 1.12, sill);
      if (wi > 0.5) {
        float v = h21(vec2(cI, row) + sd * 13.0);
        vec2 lp = vec2(lx, ly);
        if (v < 0.42) { col = vec3(0.012, 0.012, 0.014); rough = 0.4; }                                       // blacked out
        else if (v < 0.62) col = bWood(lp + vec2(cI * 3.1, row), sd);                                        // boarded
        else if (v < 0.82) { col = bRust(lp + cI, vec3(0.1, 0.12, 0.11)) * (0.75 + 0.35 * step(0.18, fract(ly / 0.11))); rough = 0.6; }   // shutters
        else {                                                                                               // shattered
          float e = min(${(BW.w / 2).toFixed(2)} - abs(lx), min(ly, ${(BW.y1 - BW.y0).toFixed(2)} - ly));
          float shard = step(0.85, vn(lp * 7.0 + vec2(cI, row) * 3.7, 1e4) + 0.45 * (1.0 - smoothstep(0.03, 0.22, e)));   // jagged glass left in the frame
          col = mix(vec3(0.012), vec3(0.07, 0.085, 0.095), shard); rough = mix(0.9, 0.08, shard);
        }
      }
    }
    return col;
  }
  if (kind < 1.5) {                                                 // inner wall / ceiling: old paint on the lower wall
    vec2 p = nW.y < -0.5 ? fq : wl;
    vec3 col = grey * 0.95 * bConc(p, sd);
    float paintLow = step(wl.y, 1.15) * step(0.32, vn(p * 1.4 + sd, 1e4)) * step(0.5, abs(nW.y) < 0.5 ? 1.0 : 0.0);
    return mix(col, vec3(0.3, 0.33, 0.26) * (0.8 + 0.2 * vn(p * 3.0, 1e4)), paintLow);
  }
  if (kind < 2.5) {                                                 // gravel roof
    float g = h21(floor(fq * 9.0)), g2 = h21(floor(fq * 23.0) + 7.0);
    vec3 col = mix(vec3(0.085, 0.08, 0.072), vec3(0.19, 0.18, 0.16), g * 0.7 + g2 * 0.3) * (0.85 + 0.25 * vn(fq * 0.5, 4096.0));
    col *= 1.0 - 0.3 * smoothstep(0.62, 0.8, vn(fq * 0.25 + sd * 3.0, 2048.0));                        // old puddles
    return bMoss(col, moss * 0.6 * smoothstep(0.62, 0.82, vn(fq * 0.6 + 4.0, 4915.2)) * (0.6 + 0.4 * g));
  }
  if (kind < 3.5) {                                                 // inner floor: dusty concrete, debris
    vec3 col = grey * 1.05 * bConc(fq * 0.7, sd);
    return col * (1.0 - 0.6 * step(0.94, h21(floor(fq * 18.0))));
  }
  if (kind < 4.5) { rough = 0.7; return bRust(sq, vec3(0.13, 0.135, 0.13)); }                          // rusty metal
  if (kind < 5.5) return bWood(abs(nW.y) > 0.5 ? fq * 2.0 : sq, sd);                                  // wood
  if (kind < 6.5) {                                                 // plain concrete (lip, reveals, steps, roof huts)
    vec3 col = grey * bConc(abs(nW.y) > 0.5 ? fq : sq, sd);
    return bMoss(col, moss * (nW.y > 0.5 ? 1.0 : 0.5) * smoothstep(0.5, 0.8, vn(sq * 0.8 + 2.0, 1e4)));
  }
  rough = 0.6; return bRust(sq * 1.5, vec3(0.14, 0.05, 0.035));                                         // painted metal door
}
`;
const bldMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, envMapIntensity: 0.8 }), {
  key: 'bld',
  vhead: 'attribute vec4 ba; attribute vec4 bb; varying vec4 vBa; varying vec4 vBb; varying vec3 vNw;',
  vbody: 'vBa = ba; vBb = bb; vNw = normal;',
  fhead: 'varying vec4 vBa; varying vec4 vBb; varying vec3 vNw;\n' + GL_BLD,
  frag: (s) => s.replace('#include <color_fragment>', `
  float bRough = 0.95, bKind = vBa.z, bIn = step(7.5, bKind);
  diffuseColor.rgb = bldSurf(bKind - 8.0 * bIn, vBa.xy, vBb.x, vBa.w, vBb.y, vBb.z, vBb.w, vec3(vW.x + uOrg.x, vW.y, vW.z + uOrg.y), vNw, bRough);
  bIn = max(bIn, step(abs(bKind - 1.0), 0.1) + step(abs(bKind - 3.0), 0.1));`)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = bRough;')
    .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n  reflectedLight.indirectDiffuse *= mix(1.0, 0.2, bIn); reflectedLight.indirectSpecular *= mix(1.0, 0.1, bIn);')
});
// far LODs: the same boxes instanced (unit box, base at 0); moss in the instance colour's red channel
const huskMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, envMapIntensity: 0.8 }), {
  key: 'husk',
  vhead: 'varying vec3 vLp; varying vec3 vLn; varying vec3 vSc; varying float vSeed; varying float vMoss;',
  vbody: `#ifdef USE_INSTANCING
  { vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)); vSc = sc; vLp = position * sc; vLn = normal; vSeed = fract(instanceMatrix[3].x * 0.0137 + instanceMatrix[3].z * 0.0291); }
  #endif
  vMoss = 0.4;
  #ifdef USE_INSTANCING_COLOR
  vMoss = instanceColor.r;
  #endif`,
  fhead: 'varying vec3 vLp; varying vec3 vLn; varying vec3 vSc; varying float vSeed; varying float vMoss;\n' + GL_BLD,
  frag: (s) => s.replace('#include <color_fragment>', `
  { float rr; bool side = abs(vLn.x) > 0.5;
    float kind = vLn.y > 0.5 ? 2.0 : 0.0;
    diffuseColor.rgb = bldSurf(kind, vec2(side ? vLp.z : vLp.x, vLp.y - 1.5), (side ? vSc.z : vSc.x) * 0.5, vSeed, vMoss, vSc.y - 1.5, 1.0,
      vec3(vW.x + uOrg.x, vW.y, vW.z + uOrg.y), vLn, rr); }`)
});
const paintMat = patch(new THREE.MeshStandardMaterial({ color: 0x7d2b1f, roughness: 0.7, metalness: 0.2 }), { key: 'canopy' });
const wreckMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0.25, envMapIntensity: 0.8 }), {
  key: 'wreck',
  vhead: 'varying vec3 vLp2;', vbody: 'vLp2 = position;', fhead: 'varying vec3 vLp2;',
  frag: (s) => s.replace('#include <color_fragment>', `#include <color_fragment>
  { float r = vn(vLp2.xy * 3.0 + vLp2.z * 2.0 + vW.xz * 0.01, 1e4); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.06, 0.02), smoothstep(0.45, 0.8, r)); if (vLp2.y > 0.95 && vLp2.y < 1.35 && abs(vLp2.x) < 1.0) diffuseColor.rgb = vec3(0.01); }`)
});
const poleMat = patch(new THREE.MeshLambertMaterial({ color: 0x4a3b2c }), { key: 'pole' });
const wireMat = patch(new THREE.LineBasicMaterial({ color: 0x151515 }), { key: 'wire' });

/* ---------------- geometry helpers ---------------- */
function merge(parts) {
  // parts: [geometry, fol, colorTweak?] -> non-indexed merged geometry with 'fol'
  let n = 0; const gs = parts.map(([g, f]) => { const gg = g.index ? g.toNonIndexed() : g; n += gg.attributes.position.count; return [gg, f]; });
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), fol = new Float32Array(n);
  let o = 0;
  for (const [g, f] of gs) {
    g.computeVertexNormals();
    pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
    fol.fill(f, o, o + g.attributes.position.count); o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('fol', new THREE.BufferAttribute(fol, 1));
  return out;
}
const T = (g, x, y, z) => { g.translate(x, y, z); return g; };
function jitter(g, amt, seed) {
  const r = C.rng(seed), p = g.attributes.position; const m = new Map();
  for (let i = 0; i < p.count; i++) {
    const k = p.getX(i).toFixed(3) + ',' + p.getY(i).toFixed(3) + ',' + p.getZ(i).toFixed(3);
    if (!m.has(k)) m.set(k, [(r() - .5) * amt, (r() - .5) * amt, (r() - .5) * amt]);
    const d = m.get(k); p.setXYZ(i, p.getX(i) + d[0], p.getY(i) + d[1], p.getZ(i) + d[2]);
  }
  return g;
}
const VEG_GEO = [];
// 0 conifer (unit height)
VEG_GEO[0] = merge([[T(new THREE.CylinderGeometry(0.035, 0.05, 0.3, 5), 0, 0.15, 0), 0],
  [T(new THREE.ConeGeometry(0.5, 0.42, 7), 0, 0.36, 0), 1], [T(new THREE.ConeGeometry(0.4, 0.38, 7), 0, 0.6, 0), 1], [T(new THREE.ConeGeometry(0.28, 0.36, 7), 0, 0.82, 0), 1]]);
// 1 broadleaf
VEG_GEO[1] = merge([[T(new THREE.CylinderGeometry(0.04, 0.07, 0.5, 5), 0, 0.25, 0), 0],
  [jitter(T(new THREE.IcosahedronGeometry(0.36, 1), 0, 0.66, 0), 0.12, 3), 1], [jitter(T(new THREE.IcosahedronGeometry(0.26, 1), 0.2, 0.55, 0.12), 0.1, 4), 1], [jitter(T(new THREE.IcosahedronGeometry(0.24, 1), -0.18, 0.58, -0.14), 0.1, 5), 1]]);
// 2 dead tree
{
  const parts = [[T(new THREE.CylinderGeometry(0.03, 0.07, 1, 5), 0, 0.5, 0), 0]];
  const r = C.rng(9);
  for (let i = 0; i < 5; i++) { const b = new THREE.CylinderGeometry(0.012, 0.025, 0.4, 4); b.translate(0, 0.2, 0); b.rotateZ(0.5 + r() * 0.6); b.rotateY(r() * 6.28); b.translate(0, 0.45 + r() * 0.45, 0); parts.push([b, 0]); }
  VEG_GEO[2] = merge(parts);
}
// 3 shrub / sage
VEG_GEO[3] = merge([[jitter(T(new THREE.IcosahedronGeometry(0.5, 1), 0, 0.3, 0), 0.25, 7).scale(1, 0.75, 1), 1]]);
// 4 saguaro
{
  const p = [[T(new THREE.CylinderGeometry(0.075, 0.085, 1, 8), 0, 0.5, 0), 1]];
  for (const [s, h, l] of [[1, 0.45, 0.3], [-1, 0.55, 0.25]]) {
    p.push([T(new THREE.CylinderGeometry(0.05, 0.05, 0.16, 6).rotateZ(Math.PI / 2), s * 0.12, h, 0), 1]);
    p.push([T(new THREE.CylinderGeometry(0.05, 0.055, l, 6), s * 0.2, h + l / 2, 0), 1]);
  }
  VEG_GEO[4] = merge(p);
}
// 5 joshua tree
{
  const p = [[T(new THREE.CylinderGeometry(0.06, 0.09, 0.6, 6), 0, 0.3, 0), 0]];
  const r = C.rng(15);
  for (let i = 0; i < 4; i++) {
    const a = r() * 6.28, l = 0.3 + r() * 0.2;
    const b = new THREE.CylinderGeometry(0.04, 0.05, l, 5); b.translate(0, l / 2, 0); b.rotateZ(0.6); b.rotateY(a); b.translate(0, 0.55, 0); p.push([b, 0]);
    const tip = new THREE.IcosahedronGeometry(0.13, 0); tip.scale(1, 1.3, 1);
    tip.translate(Math.cos(a) * Math.sin(0.6) * l * -1 * 0 + Math.sin(0.6) * l * Math.cos(-a) * -1, 0.55 + Math.cos(0.6) * l, Math.sin(0.6) * l * Math.sin(-a) * -1);
    p.push([tip, 1]);
  }
  VEG_GEO[5] = merge(p);
}
// 6 rock
VEG_GEO[6] = merge([[jitter(new THREE.IcosahedronGeometry(0.6, 1), 0.35, 21), 1]]);
// 7 juniper
VEG_GEO[7] = merge([[T(new THREE.CylinderGeometry(0.04, 0.06, 0.3, 5), 0, 0.15, 0), 0], [jitter(T(new THREE.IcosahedronGeometry(0.42, 1), 0, 0.55, 0), 0.18, 31).scale(1, 1.1, 1), 1]]);
// 8 palm
{
  const p = [];
  for (let i = 0; i < 6; i++) p.push([T(new THREE.CylinderGeometry(0.03, 0.04, 0.16, 6), Math.sin(i / 6 * 1.2) * 0.05, 0.08 + i * 0.155, 0), 0]);
  for (let i = 0; i < 9; i++) {
    const f = new THREE.PlaneGeometry(0.5, 0.09, 4, 1);
    const ps = f.attributes.position; for (let k = 0; k < ps.count; k++) { const x = ps.getX(k) + 0.25; ps.setXYZ(k, x, ps.getY(k) - x * x * 0.9, ps.getZ(k)); }
    f.rotateX(-Math.PI / 2 + 0.2); f.rotateY(i / 9 * 6.28); f.translate(0.05, 0.95, 0); p.push([f, 1]);
  }
  VEG_GEO[8] = merge(p);
}
// simplified far versions (L1+)
const VEG_FAR = [];
VEG_FAR[0] = merge([[T(new THREE.ConeGeometry(0.45, 0.85, 5, 1, true), 0, 0.52, 0), 1]]);
VEG_FAR[1] = merge([[jitter(T(new THREE.IcosahedronGeometry(0.4, 0), 0, 0.62, 0), 0.08, 3), 1]]);
VEG_FAR[2] = VEG_GEO[2]; VEG_FAR[3] = merge([[T(new THREE.IcosahedronGeometry(0.5, 0), 0, 0.3, 0).scale(1, 0.75, 1), 1]]);
VEG_FAR[4] = merge([[T(new THREE.CylinderGeometry(0.08, 0.08, 1, 4, 1, true), 0, 0.5, 0), 1]]); VEG_FAR[5] = VEG_GEO[5];
VEG_FAR[6] = merge([[new THREE.IcosahedronGeometry(0.6, 0), 1]]); VEG_FAR[7] = merge([[T(new THREE.IcosahedronGeometry(0.45, 0), 0, 0.55, 0), 1]]); VEG_FAR[8] = VEG_GEO[8];
// mid versions: L0 vegetation beyond Q.near. Same silhouettes as the near meshes, about 3-4x fewer triangles
// (open cylinders/cones, icosahedra without subdivision). Near: conifer 83, broadleaf 260 tris; mid: 36, 66.
const VEG_MID = [];
VEG_MID[0] = merge([[T(new THREE.CylinderGeometry(0.035, 0.05, 0.3, 3, 1, true), 0, 0.15, 0), 0],
  [T(new THREE.ConeGeometry(0.5, 0.42, 5, 1, true), 0, 0.36, 0), 1], [T(new THREE.ConeGeometry(0.4, 0.38, 5, 1, true), 0, 0.6, 0), 1], [T(new THREE.ConeGeometry(0.28, 0.36, 5, 1, true), 0, 0.82, 0), 1]]);
VEG_MID[1] = merge([[T(new THREE.CylinderGeometry(0.04, 0.07, 0.5, 3, 1, true), 0, 0.25, 0), 0],
  [jitter(T(new THREE.IcosahedronGeometry(0.38, 0), 0, 0.66, 0), 0.1, 3), 1], [jitter(T(new THREE.IcosahedronGeometry(0.28, 0), 0.2, 0.55, 0.12), 0.08, 4), 1], [jitter(T(new THREE.IcosahedronGeometry(0.26, 0), -0.18, 0.58, -0.14), 0.08, 5), 1]]);
{
  const parts = [[T(new THREE.CylinderGeometry(0.03, 0.07, 1, 4, 1, true), 0, 0.5, 0), 0]];
  const r = C.rng(9);
  for (let i = 0; i < 5; i++) { const b = new THREE.CylinderGeometry(0.012, 0.025, 0.4, 3, 1, true); b.translate(0, 0.2, 0); b.rotateZ(0.5 + r() * 0.6); b.rotateY(r() * 6.28); b.translate(0, 0.45 + r() * 0.45, 0); parts.push([b, 0]); }
  VEG_MID[2] = merge(parts);
}
VEG_MID[3] = VEG_FAR[3];
{
  const p = [[T(new THREE.CylinderGeometry(0.075, 0.085, 1, 5), 0, 0.5, 0), 1]];
  for (const [s, h, l] of [[1, 0.45, 0.3], [-1, 0.55, 0.25]]) {
    p.push([T(new THREE.CylinderGeometry(0.05, 0.05, 0.16, 4, 1, true).rotateZ(Math.PI / 2), s * 0.12, h, 0), 1]);
    p.push([T(new THREE.CylinderGeometry(0.05, 0.055, l, 4), s * 0.2, h + l / 2, 0), 1]);
  }
  VEG_MID[4] = merge(p);
}
{
  const p = [[T(new THREE.CylinderGeometry(0.06, 0.09, 0.6, 4, 1, true), 0, 0.3, 0), 0]];
  const r = C.rng(15);
  for (let i = 0; i < 4; i++) {
    const a = r() * 6.28, l = 0.3 + r() * 0.2;
    const b = new THREE.CylinderGeometry(0.04, 0.05, l, 3, 1, true); b.translate(0, l / 2, 0); b.rotateZ(0.6); b.rotateY(a); b.translate(0, 0.55, 0); p.push([b, 0]);
    const tip = new THREE.OctahedronGeometry(0.13, 0); tip.scale(1, 1.3, 1);
    tip.translate(Math.sin(0.6) * l * Math.cos(-a) * -1, 0.55 + Math.cos(0.6) * l, Math.sin(0.6) * l * Math.sin(-a) * -1);
    p.push([tip, 1]);
  }
  VEG_MID[5] = merge(p);
}
VEG_MID[6] = VEG_FAR[6];
VEG_MID[7] = merge([[T(new THREE.CylinderGeometry(0.04, 0.06, 0.3, 3, 1, true), 0, 0.15, 0), 0], [T(new THREE.IcosahedronGeometry(0.45, 0), 0, 0.55, 0), 1]]);
{
  const p = [];
  for (let i = 0; i < 3; i++) p.push([T(new THREE.CylinderGeometry(0.03, 0.04, 0.32, 4, 1, true), Math.sin(i / 3 * 1.2) * 0.05, 0.16 + i * 0.31, 0), 0]);
  for (let i = 0; i < 9; i++) {
    const f = new THREE.PlaneGeometry(0.5, 0.09, 2, 1);
    const ps = f.attributes.position; for (let k = 0; k < ps.count; k++) { const x = ps.getX(k) + 0.25; ps.setXYZ(k, x, ps.getY(k) - x * x * 0.9, ps.getZ(k)); }
    f.rotateX(-Math.PI / 2 + 0.2); f.rotateY(i / 9 * 6.28); f.translate(0.05, 0.95, 0); p.push([f, 1]);
  }
  VEG_MID[8] = merge(p);
}
// far nodes (L1, L2) used the full meshes for these three; the mid ones read the same at that range
VEG_FAR[2] = VEG_MID[2]; VEG_FAR[5] = VEG_MID[5]; VEG_FAR[8] = VEG_MID[8];
// husk variants: unit box with broken top
const HUSK_GEO = (() => { const g = new THREE.BoxGeometry(1, 1, 1); g.translate(0, 0.5, 0); return [g, g, g, g]; })();   // plain concrete boxes (far LODs)
const CANOPY_GEO = (() => {
  const parts = [];
  const roof = new THREE.BoxGeometry(1, 0.13, 1); roof.translate(0, 0.93, 0); parts.push(roof);
  for (const [x, z] of [[-0.38, -0.3], [0.38, -0.3], [-0.38, 0.3], [0.38, 0.3]]) { const c = new THREE.BoxGeometry(0.025, 0.87, 0.04); c.translate(x, 0.435, z); parts.push(c); }
  for (const x of [-0.18, 0.18]) { const pm = new THREE.BoxGeometry(0.05, 0.3, 0.07); pm.translate(x, 0.15, 0); parts.push(pm); const isl = new THREE.BoxGeometry(0.3, 0.04, 0.15); isl.translate(x, 0.02, 0); parts.push(isl); }
  const g = merge(parts.map(p => [p, 0])); return g;
})();
// wrecks (unit: real metres, forward +X)
function carGeo(kind) {
  const parts = [];
  const add = (w, h, d, x, y, z) => { const b = new THREE.BoxGeometry(w, h, d); b.translate(x, y, z); parts.push([b, 1]); };
  if (kind === 0) { add(4.5, 0.6, 1.8, 0, 0.55, 0); add(2.3, 0.5, 1.6, -0.3, 1.1, 0); }
  else if (kind === 1) { add(5.2, 0.65, 1.9, 0, 0.6, 0); add(1.7, 0.6, 1.75, 0.7, 1.2, 0); add(2.3, 0.35, 1.9, -1.3, 1.05, 0); }
  else { add(5.0, 1.5, 1.95, 0, 1.05, 0); add(0.8, 0.5, 1.8, 2.2, 0.55, 0); }
  for (const [x, z] of [[1.4, 0.82], [1.4, -0.82], [-1.4, 0.82], [-1.4, -0.82]]) { const w = new THREE.CylinderGeometry(0.34, 0.34, 0.25, 10).rotateX(Math.PI / 2); w.translate(x, 0.32, z); parts.push([w, 0]); }
  return merge(parts);
}
const WRECK_GEO = [carGeo(0), carGeo(1), carGeo(2)];
const WRECK_COLS = [[0.35, 0.12, 0.08], [0.25, 0.3, 0.32], [0.42, 0.38, 0.3], [0.2, 0.22, 0.25], [0.45, 0.3, 0.12], [0.15, 0.25, 0.2], [0.3, 0.28, 0.26], [0.5, 0.45, 0.4]];
const POLE_GEO = merge([[T(new THREE.CylinderGeometry(0.12, 0.16, 9, 6), 0, 4.5, 0), 0], [T(new THREE.BoxGeometry(0.14, 0.14, 2.6), 0, 8.2, 0), 0]]);

/* ---------------- data loading ---------------- */
const FILES = [['data/meta.json', 278640], ['data/pack.json', 141], ['data/dem.png', 2533202], ['data/layers.png', 159855], ['data/lines.png', 4100680], ['data/atlas.jpg', 813395]];
/* binary layers ship as lossless RGB PNGs (3 bytes per pixel); decode back to bytes and verify */
async function unpackPNG(buf, info) {
  const bmp = await createImageBitmap(new Blob([buf], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
  const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data, n = info.len, out = new Uint8Array(n);
  for (let i = 0, j = 0; j < n; i += 4) { out[j++] = d[i]; if (j < n) out[j++] = d[i + 1]; if (j < n) out[j++] = d[i + 2]; }
  let a = 1, b = 0; for (let i = 0; i < n; i++) { a = (a + out[i]) % 65521; b = (b + a) % 65521; }
  if (((b << 16) | a) >>> 0 !== info.adler >>> 0) throw new Error('Map data did not decode cleanly in this browser.');
  return out.buffer;
}
async function loadAll(onp) {
  const got = new Array(FILES.length).fill(0), total = FILES.reduce((a, f) => a + f[1], 0);
  const res = await Promise.all(FILES.map(async ([url], i) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Could not load ' + url);
    const reader = r.body.getReader(); const chunks = []; let n = 0;
    for (; ;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); n += value.length; got[i] = n; onp(got.reduce((a, b) => a + b, 0) / total); }
    const buf = new Uint8Array(n); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
    return buf.buffer;
  }));
  return res;
}

/* ---------------- world state ---------------- */
const O = { x: 0, y: 0 };                    // floating origin (world metres)
const toScene = (wx, wy, out) => { out.x = wx - O.x; out.z = -(wy - O.y); return out; };
const wxOf = (x) => x + O.x, wyOf = (z) => O.y - z;
let workers = [], wBusy = [], meta = null, dataBufs = null, atlasURL = null;

/* ---------------- live map data ----------------
   js/fetcher.js downloads and decodes elevation + OSM tiles. Every tile is
   installed here and in every build worker, in the same order. A node waits
   in the queue until every tile it needs (C.liveNeeds) is settled. */
const LV = { on: false, f: null, pend: new Set(), waiters: [], fails: 0, got: 0 };
const tkZ = (k) => Math.floor(k / 268435456), tkX = (k) => Math.floor(k / 16384) % 16384, tkY = (k) => k % 16384;
function liveInit() {
  return new Promise((res) => {
    let done = false; const fin = (ok) => { if (!done) { done = true; res(ok); } };
    try {
      LV.f = new Worker('js/fetcher.js');
      LV.f.onmessage = (e) => { const m = e.data; if (m.type === 'ready') fin(m.ok); else if (m.type === 'maptile') onMapTile(m); else onTile(m); };
      LV.f.onerror = (e) => { console.error('fetcher', e.message); fin(false); };
      LV.f.postMessage({ type: 'init' });
      setTimeout(() => fin(false), 15000);
    } catch (e) { fin(false); }
  });
}
function onTile(m) {
  LV.pend.delete(m.key);
  if (m.type === 'dem') {
    C.addDem(m.z, m.x, m.y, m.h);
    for (const w of workers) w.postMessage({ type: 'dem', z: m.z, x: m.x, y: m.y, h: m.h });
    if (!m.h) LV.fails++;
  } else if (m.type === 'vec') {
    C.addVec(m.z, m.x, m.y, m.data);
    for (const w of workers) w.postMessage({ type: 'vec', z: m.z, x: m.x, y: m.y, data: m.data });
    if (!m.data) LV.fails++;
  }
  LV.got++;
  if (LV.waiters.length) LV.waiters = LV.waiters.filter(w => !w());
  if (loadingWorld) lodDirty = true;
  dispatch();
}
function liveReq(type, k, pri) {
  const key = type + k;
  if (LV.pend.has(key)) return;
  LV.pend.add(key);
  LV.f.postMessage({ type, key, z: tkZ(k), x: tkX(k), y: tkY(k), pri });
}
function liveReady(n) {
  if (!LV.on) return true;
  if (!n.needs) n.needs = C.liveNeeds(n.l, n.ix, n.iy);
  let ok = true;
  for (const k of n.needs.dem) if (!C.LIVE.dem.has(k)) { ok = false; liveReq('dem', k, n.pri); }
  for (const k of n.needs.vec) if (!C.LIVE.vec.has(k)) { ok = false; liveReq('vec', k, n.pri); }
  return ok;
}
/* fetch the tiles around a spot (spawn) and resolve once they are settled */
function livePrefetch(x, y, r) {
  const dem = [...C.tilesFor(C.ZROAD, x - r, y - r, x + r, y + r, new Set())], vec = [...C.tilesFor(C.ZV, x - r, y - r, x + r, y + r, new Set())];
  for (const k of dem) if (!C.LIVE.dem.has(k)) liveReq('dem', k, -1);
  for (const k of vec) if (!C.LIVE.vec.has(k)) liveReq('vec', k, -1);
  const done = () => dem.every(k => C.LIVE.dem.has(k)) && vec.every(k => C.LIVE.vec.has(k));
  return new Promise((res) => { if (done()) res(); else LV.waiters.push(() => { if (done()) { res(); return true; } return false; }); });
}
/* forget tiles no wanted node needs any more (built nodes keep their meshes) */
function liveEvict() {
  const L = C.LIVE;
  if (!LV.on || (L.dem.size < 120 && L.vec.size < 160)) return;
  const keepD = new Set(), keepV = new Set();
  for (const k of desLeaf) {
    const n = NODES.get(k); if (!n) continue;
    if (!n.needs) n.needs = C.liveNeeds(n.l, n.ix, n.iy);
    for (const t of n.needs.dem) keepD.add(t);
    for (const t of n.needs.vec) keepV.add(t);
  }
  const dem = [...L.dem.keys()].filter(k => !keepD.has(k) && !LV.pend.has('dem' + k)).slice(0, Math.max(0, L.dem.size - 90));
  const vec = [...L.vec.keys()].filter(k => !keepV.has(k) && !LV.pend.has('vec' + k)).slice(0, Math.max(0, L.vec.size - 120));
  if (!dem.length && !vec.length) return;
  for (const k of dem) C.dropDem(k);
  for (const k of vec) C.dropVec(k);
  for (const w of workers) w.postMessage({ type: 'drop', dem, vec });
}

/* ---------------- streaming terrain ---------------- */
const NODES = new Map();
const L0 = new Map();
const OBST = new Map();   // 32 m cell -> array of obstacles
const LOOT = new Map();   // id -> spot
let looted = new Set(store.get('looted', []));
const desLeaf = new Set(), desInt = new Set();
let queue = [], lodDirty = true, lastLodPos = { x: 1e12, y: 1e12 };
const nkey = (l, x, y) => l + '/' + x + '/' + y;
const okey = (cx, cy) => cx * 100003 + cy;
let shown = new Set();

function computeDesired(px, py) {
  desLeaf.clear(); desInt.clear();
  const R = Q.radius, S7 = 256 * 128;
  const rec = (l, ix, iy) => {
    const S = 256 * (1 << l), x0 = ix * S, y0 = iy * S;
    const dx = Math.max(x0 - px, 0, px - x0 - S), dy = Math.max(y0 - py, 0, py - y0 - S);
    const d = Math.hypot(dx, dy);
    if (d > R) return;
    const k = nkey(l, ix, iy);
    if (l > 0 && d < S * Q.lodk) { desInt.add(k); for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) rec(l - 1, ix * 2 + a, iy * 2 + b); }
    else { desLeaf.add(k); if (!NODES.has(k)) { const n = { key: k, l, ix, iy, ready: false, pri: d / S + l * 0.05 }; NODES.set(k, n); queue.push(n); } else { const n = NODES.get(k); if (!n.ready) n.pri = d / S + l * 0.05; } }
  };
  for (let ix = Math.floor((px - R) / S7); ix <= Math.floor((px + R) / S7); ix++)
    for (let iy = Math.floor((py - R) / S7); iy <= Math.floor((py + R) / S7); iy++) rec(7, ix, iy);
  queue = queue.filter(n => desLeaf.has(n.key) || (NODES.delete(n.key), false));
  queue.sort((a, b) => a.pri - b.pri);
}
function cover(l, ix, iy, out) {
  const k = nkey(l, ix, iy);
  if (desLeaf.has(k)) { const n = NODES.get(k); if (n && n.ready) { out.push(n); return true; } return coverCache(l, ix, iy, out); }
  if (!desInt.has(k)) return true;
  const tmp = []; let ok = true;
  for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) if (!cover(l - 1, ix * 2 + a, iy * 2 + b, tmp)) ok = false;
  if (ok) { for (const t of tmp) out.push(t); return true; }
  const n = NODES.get(k); if (n && n.ready) { out.push(n); return true; }
  for (const t of tmp) out.push(t); return false;
}
function coverCache(l, ix, iy, out) {
  if (l === 0) return false;
  const tmp = [];
  for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
    const n = NODES.get(nkey(l - 1, ix * 2 + a, iy * 2 + b));
    if (n && n.ready) tmp.push(n); else if (!coverCache(l - 1, ix * 2 + a, iy * 2 + b, tmp)) return false;
  }
  for (const t of tmp) out.push(t); return true;
}
function refreshVisible(px, py) {
  const out = [], S7 = 256 * 128, R = Q.radius; let complete = true;
  for (let ix = Math.floor((px - R) / S7); ix <= Math.floor((px + R) / S7); ix++)
    for (let iy = Math.floor((py - R) / S7); iy <= Math.floor((py + R) / S7); iy++) if (!cover(7, ix, iy, out)) complete = false;
  const ns = new Set(out);
  for (const n of shown) if (!ns.has(n) && n.group) n.group.visible = false;
  const now = performance.now();
  for (const n of ns) { if (n.group) n.group.visible = true; n.used = now; }
  shown = ns;
  // evict
  if (NODES.size > 900) {
    const cand = [...NODES.values()].filter(n => n.ready && !ns.has(n) && !desLeaf.has(n.key)).sort((a, b) => a.used - b.used);
    for (let i = 0; i < cand.length && NODES.size > 700; i++) disposeNode(cand[i]);
  }
  return complete;
}
function dispatch() {
  for (let w = 0; w < workers.length; w++) {
    if (wBusy[w] || !queue.length) continue;
    let qi = -1;
    for (let i = 0; i < queue.length; i++) if (liveReady(queue[i])) { qi = i; break; }
    if (qi < 0) break;
    const n = queue.splice(qi, 1)[0];
    wBusy[w] = n.key;
    workers[w].postMessage({ type: 'build', key: n.key, level: n.l, ix: n.ix, iy: n.iy });
  }
}
function onWorker(w, e) {
  const m = e.data;
  if (m.type === 'ready') { workers[w].ready = true; return; }
  wBusy[w] = null;
  if (m.type === 'error') { console.error('worker', m.msg); const n = NODES.get(m.key); if (n) NODES.delete(m.key); dispatch(); return; }
  const n = NODES.get(m.key);
  if (!n) { dispatch(); return; }
  buildNodeObjects(n, m);
  n.ready = true; n.used = performance.now(); n.group.visible = false;
  lodDirty = true;
  dispatch();
}
function instanced(geo, mat, mats, cols, cast, recv) {
  const n = mats.length / 16;
  const im = new THREE.InstancedMesh(geo, mat, 0); // 0: don't allocate a matrix buffer we replace at once
  im.count = n;
  im.instanceMatrix = new THREE.InstancedBufferAttribute(mats, 16);
  if (cols) im.instanceColor = new THREE.InstancedBufferAttribute(cols, 3);
  im.castShadow = !!cast; im.receiveShadow = recv !== false;
  im.computeBoundingSphere();
  return im;
}
// second view of the same instances with another mesh (shares the GPU buffers and bounds)
function twin(im, geo) {
  const t = new THREE.InstancedMesh(geo, im.material, 0);
  t.count = im.count; t.instanceMatrix = im.instanceMatrix; t.instanceColor = im.instanceColor;
  t.boundingSphere = im.boundingSphere; t.receiveShadow = im.receiveShadow; t.castShadow = false;
  return t;
}
// keep a stable share of small vegetation on low settings (hash of the position, so it does not flicker)
const THIN = new Set([2, 3, 6]);
function thinVeg(v) {
  if (Q.thin >= 1 || !THIN.has(v.type)) return v;
  const keep = [];
  for (let q = 0; q < v.n; q++) {
    const h = Math.sin(v.m[q * 16 + 12] * 12.9898 + v.m[q * 16 + 14] * 78.233) * 43758.5453;
    if (h - Math.floor(h) < Q.thin) keep.push(q);
  }
  if (keep.length === v.n) return v;
  const m = new Float32Array(keep.length * 16), c = new Float32Array(keep.length * 3);
  keep.forEach((q, i) => { m.set(v.m.subarray(q * 16, q * 16 + 16), i * 16); c.set(v.c.subarray(q * 3, q * 3 + 3), i * 3); });
  return { type: v.type, n: keep.length, m, c };
}
// L0 vegetation: full meshes (and shadows) near the camera, mid meshes further out. Hysteresis avoids flicker.
function updateVegLod() {
  const wx = wxOf(camera.position.x), wy = wyOf(camera.position.z);
  for (const n of shown) {
    if (!n.vegNear) continue;
    const dx = Math.max(n.x0 - wx, 0, wx - n.x0 - n.size), dy = Math.max(n.y0 - wy, 0, wy - n.y0 - n.size);
    const d = Math.hypot(dx, dy), near = n.vegIsNear ? d < Q.near + 25 : d < Q.near;
    if (near === n.vegIsNear) continue;
    n.vegIsNear = near;
    for (const im of n.vegNear) im.visible = near;
    for (const im of n.vegMid) im.visible = !near;
  }
}
function addObstacle(n, o) {
  const r = o.r || Math.max(o.hx, o.hy);
  const cx0 = Math.floor((o.x - r) / 32), cx1 = Math.floor((o.x + r) / 32), cy0 = Math.floor((o.y - r) / 32), cy1 = Math.floor((o.y + r) / 32);
  for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
    const k = okey(cx, cy); let a = OBST.get(k); if (!a) { a = []; OBST.set(k, a); } a.push(o); n.okeys.push(k);
  }
  n.obst.push(o);
}
function buildNodeObjects(n, m) {
  const g = new THREE.Group();
  n.x0 = m.x0; n.y0 = m.y0; n.size = m.size; n.okeys = []; n.obst = []; n.loot = [];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(m.nor, 3, true));
  geo.setAttribute('tcol', new THREE.BufferAttribute(m.col, 4, true));
  geo.setAttribute('aux', new THREE.BufferAttribute(m.aux, 4, true));
  geo.setIndex(new THREE.BufferAttribute(m.idx, 1));
  geo.computeBoundingSphere();
  const tm = new THREE.Mesh(geo, terrainMat);
  tm.receiveShadow = n.l <= 2; tm.castShadow = n.l <= 1;
  g.add(tm);
  if (m.water) {
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.BufferAttribute(m.water.pos, 3));
    wg.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(m.water.pos.length).map((_, i) => i % 3 === 1 ? 1 : 0), 3));
    wg.setAttribute('waux', new THREE.BufferAttribute(m.water.aux, 4, true));
    wg.setIndex(new THREE.BufferAttribute(m.water.idx, 1)); wg.computeBoundingSphere();
    const wm = new THREE.Mesh(wg, waterMat); wm.renderOrder = 2; wm.receiveShadow = true; g.add(wm);
  }
  if (m.road) {
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(m.road.pos, 3));
    rg.setAttribute('normal', new THREE.BufferAttribute(m.road.nor, 3));
    rg.setAttribute('ruv', new THREE.BufferAttribute(m.road.uv, 2));
    rg.setAttribute('raux', new THREE.BufferAttribute(m.road.aux, 2));
    rg.setIndex(new THREE.BufferAttribute(m.road.idx, 1)); rg.computeBoundingSphere();
    const rm = new THREE.Mesh(rg, roadMat); rm.receiveShadow = true; g.add(rm);
  }
  if (m.bridge) {
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(m.bridge.pos, 3));
    bg.setAttribute('normal', new THREE.BufferAttribute(m.bridge.nor, 3));
    bg.setIndex(new THREE.BufferAttribute(m.bridge.idx, 1)); bg.computeBoundingSphere();
    const bm = new THREE.Mesh(bg, bridgeMat); bm.castShadow = true; bm.receiveShadow = true; g.add(bm);
  }
  if (m.veg) for (const v0 of m.veg) {
    if (Q.veg < 1 && n.l > 0 && v0.type !== 0 && v0.type !== 1) continue;
    const v = thinVeg(v0);
    if (!v.n) continue;
    if (n.l === 0) {
      const im = instanced(VEG_GEO[v.type], vegMat, v.m, v.c, v.type !== 3, true), mid = twin(im, VEG_MID[v.type]);
      im.visible = false; g.add(im, mid);
      (n.vegNear ||= []).push(im); (n.vegMid ||= []).push(mid); n.vegIsNear = false;
    } else g.add(instanced(VEG_FAR[v.type], vegMat, v.m, v.c, false, n.l <= 1));
    if (n.l === 0 && (v.type <= 2 || v.type === 4 || v.type === 5 || v.type === 7 || v.type === 8 || v.type === 6)) {
      for (let q = 0; q < v.n; q++) {
        const o = q * 16, sx = Math.hypot(v.m[o], v.m[o + 1], v.m[o + 2]), sy = Math.hypot(v.m[o + 4], v.m[o + 5], v.m[o + 6]);
        if (v.type === 6 && sx < 1.4) continue;
        if (v.type === 7 && sy < 3.5) continue;
        const r = v.type === 6 ? sx * 0.55 : v.type === 0 ? 0.25 + sy * 0.012 : 0.3 + sy * 0.01;
        addObstacle(n, { t: 'c', x: m.x0 + v.m[o + 12], y: m.y0 - v.m[o + 14], r, h: v.m[o + 13] + (v.type === 6 ? sx * 0.6 : 50), tree: v.type !== 6, veg: true });
      }
    }
  }
  if (m.bld) {
    const B = m.bld, nb = B.length / 9, BI = m.bint, groups = new Map();
    const moss = m.bmesh ? 0 : 0.4;   // far boxes: a middle amount of moss
    for (let q = 0; q < nb; q++) {
      const o = q * 9, kind = B[o + 7];
      if (kind !== 2 && m.bmesh) {                       // level 0: drawn by the building mesh
        const wx = m.x0 + B[o], wy = m.y0 - B[o + 2], yaw = B[o + 3];
        const ob = { t: 'b', x: wx, y: wy, hx: B[o + 4] / 2, hy: B[o + 5] / 2, c: Math.cos(yaw), s: Math.sin(yaw), h: B[o + 1] + B[o + 6] };
        if (BI && BI[q * 4] > -1e8) {                    // walkable ground floor: walls with door gaps, floor, ceiling
          const W = m.bwall, walls = [];
          for (let k = BI[q * 4 + 2], e = k + BI[q * 4 + 3]; k < e; k++) walls.push({ x: m.x0 + W[k * 6], y: m.y0 + W[k * 6 + 1], c: W[k * 6 + 2], s: W[k * 6 + 3], hx: W[k * 6 + 4], hy: W[k * 6 + 5] });
          const doors = [], D = m.bdoor;
          for (let k = 0; k < D.length; k += 6) if (D[k + 5] === q) doors.push({ x: m.x0 + D[k], y: m.y0 + D[k + 1], nx: D[k + 2], ny: D[k + 3] });
          ob.room = { F: BI[q * 4], C: BI[q * 4 + 1], walls, doors };
        }
        addObstacle(n, ob);
        continue;
      }
      const gk = kind === 2 ? 'c' : kind === 1 ? 't' : 'h0';
      if (!groups.has(gk)) groups.set(gk, []);
      groups.get(gk).push(q);
      if (n.l === 0 && kind === 2) {
        const wx = m.x0 + B[o], wy = m.y0 - B[o + 2], yaw = B[o + 3];
        for (const [lx, lz] of [[-0.38, -0.3], [0.38, -0.3], [-0.38, 0.3], [0.38, 0.3], [-0.18, 0], [0.18, 0]]) {
          const px = lx * B[o + 4], pz = lz * B[o + 5];
          addObstacle(n, { t: 'c', x: wx + px * Math.cos(yaw) + pz * Math.sin(yaw), y: wy + px * Math.sin(yaw) - pz * Math.cos(yaw), r: lx === 0.18 || lx === -0.18 ? 0.6 : 0.3, h: B[o + 1] + 6 });
        }
        // ids from the position: the id slot is float32 and loses digits (live ids are large), so ids collided
        const pts = [-0.18, 0.18].map((lx) => { const px = lx * B[o + 4]; return [wx + px * Math.cos(yaw), wy + px * Math.sin(yaw)]; });   // the two pump islands
        n.loot.push({ id: 'p' + Math.round(wx) + '_' + Math.round(wy), kind: 'pump', x: wx, y: wy, r: 12, pts, ah: B[o + 1] });
      }
    }
    for (const [gk, list] of groups) {
      const mats = new Float32Array(list.length * 16), cols = gk === 'c' ? null : new Float32Array(list.length * 3).fill(moss);
      list.forEach((q, i) => { const o = q * 9; C.compose(mats, i * 16, B[o + 3], 0, 0, B[o + 4], B[o + 6], B[o + 5], B[o], B[o + 1], B[o + 2]); });
      const geo = gk === 'c' ? CANOPY_GEO : gk === 't' ? HUSK_GEO[3] : HUSK_GEO[0];
      g.add(instanced(geo, gk === 'c' ? paintMat : huskMat, mats, cols, n.l <= 1, true));
    }
  }
  if (m.bmesh) {
    const bg = new THREE.BufferGeometry(), M = m.bmesh;
    bg.setAttribute('position', new THREE.BufferAttribute(M.pos, 3));
    bg.setAttribute('normal', new THREE.BufferAttribute(M.nor, 3, true));
    bg.setAttribute('ba', new THREE.BufferAttribute(M.ba, 4));
    bg.setAttribute('bb', new THREE.BufferAttribute(M.bb, 4));
    bg.setIndex(new THREE.BufferAttribute(M.idx, 1)); bg.computeBoundingSphere();
    const bm = new THREE.Mesh(bg, bldMat); bm.castShadow = true; bm.receiveShadow = true; g.add(bm);
  }
  if (m.bitems) {   // crates and barrels on ground floors: obstacles on foot, loot
    const I = m.bitems;
    for (let k = 0; k < I.length; k += 6) {
      const wx = m.x0 + I[k], wy = m.y0 + I[k + 1], F = I[k + 2], kind = I[k + 3] === C.BITEM.CRATE ? 'crate' : 'barrel';
      if (kind === 'crate') addObstacle(n, { t: 'b', x: wx, y: wy, hx: 0.44, hy: 0.38, c: Math.cos(I[k + 4]), s: Math.sin(I[k + 4]), h: F + 0.72, item: kind, F });
      else addObstacle(n, { t: 'c', x: wx, y: wy, r: 0.32, h: F + 0.92, item: kind, F });
      n.loot.push({ id: 'k' + Math.round(wx * 10) + '_' + Math.round(wy * 10), kind, x: wx, y: wy, r: -1.6, h: F });
    }
  }
  if (m.wrecks) {
    const Wd = m.wrecks, nw = Wd.length / 8, byV = [[], [], []];
    for (let q = 0; q < nw; q++) byV[Wd[q * 8 + 5]].push(q);
    byV.forEach((list, v) => {
      if (!list.length) return;
      const mats = new Float32Array(list.length * 16), cols = new Float32Array(list.length * 3);
      list.forEach((q, i) => {
        const o = q * 8, roll = Wd[o + 4];
        const lift = roll > 3 ? (v === 2 ? 2.2 : 1.6) : roll > 1 ? 0.95 : 0;
        C.compose(mats, i * 16, Wd[o + 3], 0, roll, 1, 1, 1, Wd[o], Wd[o + 1] + lift, Wd[o + 2]);
        const c = WRECK_COLS[Wd[o + 6]]; cols[i * 3] = c[0]; cols[i * 3 + 1] = c[1]; cols[i * 3 + 2] = c[2];
        const wx = m.x0 + Wd[o], wy = m.y0 - Wd[o + 2], yaw = Wd[o + 3];
        addObstacle(n, { t: 'b', x: wx, y: wy, hx: 2.5, hy: 1.0, c: Math.cos(yaw), s: Math.sin(yaw), h: Wd[o + 1] + 1.8, wreck: true });
        n.loot.push({ id: 'w' + Math.round(wx) + '_' + Math.round(wy), kind: 'wreck', x: wx, y: wy, r: 5.5, ah: Wd[o + 1], c: Math.cos(yaw), s: Math.sin(yaw) });   // position id (see husks)
      });
      g.add(instanced(WRECK_GEO[v], wreckMat, mats, cols, true, true));
    });
  }
  if (m.poles) {
    const P = m.poles, np = P.length / 6, mats = new Float32Array(np * 16);
    for (let q = 0; q < np; q++) { const o = q * 6; C.compose(mats, q * 16, P[o + 3], P[o + 4], P[o + 5] ? Math.PI / 2 : 0, 1, 1, 1, P[o], P[o + 1], P[o + 2]); }
    g.add(instanced(POLE_GEO, poleMat, mats, null, n.l === 0, true));
  }
  if (m.wires) {
    const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.BufferAttribute(m.wires, 3)); wg.computeBoundingSphere();
    g.add(new THREE.LineSegments(wg, wireMat));
  }
  if (m.heights) L0.set(n.ix + ',' + n.iy, { h: m.heights, x0: m.x0, y0: m.y0 });
  for (const s of n.loot) LOOT.set(s.id, s);
  g.position.set(m.x0 - O.x, 0, -(m.y0 - O.y));
  // nodes never move except on rebase: skip the per-frame matrix work for them and their meshes
  g.traverse(o => { o.matrixAutoUpdate = false; });
  g.updateMatrix();
  n.group = g;
  scene.add(g);
}
function disposeNode(n) {
  if (n.group) {
    scene.remove(n.group);
    n.group.traverse(o => { if (o.geometry && !o.geometry.shared && !isShared(o.geometry)) o.geometry.dispose(); if (o.isInstancedMesh) o.dispose(); });
  }
  if (n.l === 0) L0.delete(n.ix + ',' + n.iy);
  if (n.okeys) for (const k of n.okeys) { const a = OBST.get(k); if (a) { const f = a.filter(o => !n.obst.includes(o)); if (f.length) OBST.set(k, f); else OBST.delete(k); } }
  if (n.loot) for (const s of n.loot) LOOT.delete(s.id);
  NODES.delete(n.key); shown.delete(n);
}
const SHARED = new Set([...VEG_GEO, ...VEG_FAR, ...VEG_MID, ...HUSK_GEO, CANOPY_GEO, ...WRECK_GEO, POLE_GEO]);
const isShared = (g) => SHARED.has(g);
function rebase(nx, ny) {
  const dx = nx - O.x, dy = ny - O.y;
  O.x = nx; O.y = ny;
  for (const n of NODES.values()) if (n.group) { n.group.position.set(n.x0 - O.x, 0, -(n.y0 - O.y)); n.group.updateMatrix(); }
  for (const v of vehicles) { v.pos.x -= dx; v.pos.z += dy; }
  FOOT.pos.x -= dx; FOOT.pos.z += dy;
  camPos.x -= dx; camPos.z += dy; camera.position.x -= dx; camera.position.z += dy;

  particles.shift(dx, dy); streaks.shift(dx, dy);
  U.uOrg.value.set(((O.x % 8192) + 8192) % 8192, -(((O.y % 8192) + 8192) % 8192));
}

/* ---------------- ground queries (physics) ---------------- */
const GQ = { h: 0, nx: 0, ny: 1, nz: 0, road: false, cls: -1 };
let carRoads = null, carRoadsPos = { x: 1e12, y: 1e12 };
function terrainH(wx, wy) {
  const ix = Math.floor(wx / 256), iy = Math.floor(wy / 256);
  const t = L0.get(ix + ',' + iy);
  if (!t) return C.heightAt(wx, wy);
  const res = C.RESN, dx = 256 / res;
  const fu = clamp((wx - t.x0) / dx, 0, res - 1e-6), fv = clamp((wy - t.y0) / dx, 0, res - 1e-6);
  const i = Math.floor(fu), j = Math.floor(fv), u = fu - i, v = fv - j, H = t.h, R1 = res + 1;
  const a = H[j * R1 + i], b = H[j * R1 + i + 1], c = H[(j + 1) * R1 + i], d = H[(j + 1) * R1 + i + 1];
  return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
}
function ground(x, z, yHint) {
  const wx = wxOf(x), wy = wyOf(z);
  let h = terrainH(wx, wy);
  const e = 0.7;
  const hx = terrainH(wx + e, wy), hy = terrainH(wx, wy + e);
  let nx = -(hx - h) / e, nz = (hy - h) / e, ny = 1;
  GQ.road = false; GQ.cls = -1;
  if (carRoads && carRoads.n) {
    if ((yHint != null ? C.roadUnder(carRoads, wx, wy, yHint + 1.2) : C.nearestSeg(carRoads, wx, wy, 20)) >= 0) {
      const cls = carRoads.cls[C.NR.k], d = C.NR.d;
      const median = cls === 0 && d < 3.6;
      if (d < C.RW[cls] + 0.4 && !median) {
        const rh = C.NR.h + 0.12;
        if (rh > h - 0.05) {
          const ex = carRoads.bx[C.NR.k] - carRoads.ax[C.NR.k], ey = carRoads.by[C.NR.k] - carRoads.ay[C.NR.k], el = Math.hypot(ex, ey) || 1;
          const g = (carRoads.hb[C.NR.k] - carRoads.ha[C.NR.k]) / el;
          h = rh; nx = -g * ex / el; nz = g * ey / el; ny = 1;
          GQ.road = true; GQ.cls = cls;
        }
      }
    }
  }
  const l = Math.hypot(nx, ny, nz);
  GQ.h = h; GQ.nx = nx / l; GQ.ny = ny / l; GQ.nz = nz / l;
  return GQ;
}
function refreshCarRoads(wx, wy) {
  if (Math.hypot(wx - carRoadsPos.x, wy - carRoadsPos.y) < 25) return;
  carRoadsPos = { x: wx, y: wy };
  carRoads = C.gather(wx - 1, wy - 1, wx + 1, wy + 1, 70, 0, 1);
}

/* ---------------- vehicle ---------------- */
// mu: forward grip (driving, braking, climbing), lat: sideways grip as a share of mu.
// Off-road keeps most of its forward grip, so hills can be climbed, but slides sideways more easily.
const SURF = [ // grip, sideways share, rolling resistance, name
  { mu: 1.02, lat: 0.95, rr: 0.012, n: 'asphalt' }, { mu: 0.86, lat: 0.8, rr: 0.03, n: 'dirt' }, { mu: 0.74, lat: 0.76, rr: 0.06, n: 'sand' },
  { mu: 0.56, lat: 0.8, rr: 0.04, n: 'snow' }, { mu: 0.86, lat: 0.8, rr: 0.035, n: 'grass' }, { mu: 0.6, lat: 0.7, rr: 0.085, n: 'mud' },
  { mu: 0.97, lat: 0.86, rr: 0.013, n: 'salt' }, { mu: 0.92, lat: 0.84, rr: 0.016, n: 'playa' }];   // salt flats and dry lakes: fast, hard, slide a bit
const BOOST = 2.3;  // power mode: engine torque multiplier
const GEARS = [-3.4, 3.3, 2.15, 1.5, 1.12, 0.86, 0.69], FINAL = 3.7;
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3(), _v6 = new THREE.Vector3(), _m3 = new THREE.Matrix3(), _q = new THREE.Quaternion();
class Vehicle {
  constructor(o) {
    this.mass = o.mass || 1700;
    this.pos = new THREE.Vector3(); this.q = new THREE.Quaternion(); this.v = new THREE.Vector3(); this.w = new THREE.Vector3();
    const L = o.dim[0], Hh = o.dim[1], Wd = o.dim[2], m = this.mass;
    this.Ib = new THREE.Vector3(m / 12 * (Hh * Hh + Wd * Wd), m / 12 * (L * L + Wd * Wd), m / 12 * (L * L + Hh * Hh)).multiplyScalar(1.15);
    this.wheels = o.wheels.map((p, i) => ({ local: new THREE.Vector3(...p), front: p[0] > 0, comp: 0, prevComp: 0, contact: false, spin: 0, rot: 0, slip: 0, slipL: 0, surf: 0, mesh: null }));
    this.rest = 0.42; this.radius = o.radius || 0.39; this.k = o.k || 40000; this.cb = 2600; this.cr = 4200;
    this.corners = [];
    for (const x of [-L / 2, L / 2]) for (const y of [-0.35, Hh - 0.4]) for (const z of [-Wd / 2, Wd / 2]) this.corners.push(new THREE.Vector3(x, y, z));
    this.ctl = { thr: 0, brk: 0, steer: 0, hb: 0 };
    this.steerA = 0; this.gear = 1; this.rpm = 900; this.shiftT = 0; this.power = o.power || 1; this.maxSteer = 0.62;
    this.driveF = 0; this.speed = 0; this.surf = 0; this.onRoad = false; this.airT = 0; this.mesh = o.mesh; this.impact = 0;
    this.lastHit = 0; this.engineOn = true; this.sideSlip = 0; this.waterY = -1e9;
    this.boost = false;   // power mode (player truck)
    this.stab = o.stab !== false;  // arcade stability: slide limiter, steering help, anti-roll
  }
  place(x, y, z, yaw) {
    this.pos.set(x, y, z); this.q.setFromAxisAngle(_v1.set(0, 1, 0), yaw); this.v.set(0, 0, 0); this.w.set(0, 0, 0);
    for (const w of this.wheels) { w.comp = w.prevComp = 0.1; }
    this.anchor = null;
  }
  axes() {
    this.fwd = (this.fwd || new THREE.Vector3()).set(1, 0, 0).applyQuaternion(this.q);
    this.up = (this.up || new THREE.Vector3()).set(0, 1, 0).applyQuaternion(this.q);
    this.right = (this.right || new THREE.Vector3()).set(0, 0, 1).applyQuaternion(this.q);
  }
  /* Arcade stability, on top of the tyre model (all in yaw/roll rates, so it never adds speed):
     1. slide limiter: past ~22 deg of body slip (~50 deg on the handbrake) the rotation that makes
        the slide worse is damped hard. Drifts hold their angle instead of spinning, and a panic
        counter-steer cannot whip the truck round the other way.
     2. steering help: yaw rate eases toward what the front wheels ask for (bicycle model, capped
        by grip), so the truck turns in readily and settles after a slide.
     3. roll damping: body roll motion is damped, so curbs and slides do not build up into a roll. */
  stabilize(dt) {
    const up = this.up, fwd = this.fwd, right = this.right;
    const vf = this.v.dot(fwd), vs = this.v.dot(right), vh = Math.hypot(vf, vs);
    const r = this.w.dot(up), hb = this.ctl.hb > 0;
    let dr = 0;
    if (vh > 3) {
      const beta = Math.atan2(vs, Math.abs(vf)), lim = hb ? 1.15 : 0.38;
      const over = Math.abs(beta) - lim;
      // yaw rate r changes vs by vf*r: it grows the slide when r*vs*vf > 0
      if (over > 0 && r * vs * vf > 0) dr -= r * (1 - Math.exp(-dt * (6 + 60 * over)));
      if (!hb && vf > 2) {
        const rMax = 9.81 * 0.95 / vh;
        const rDes = clamp(-vf * Math.tan(this.steerA) / 3.0, -rMax, rMax);
        dr += (rDes - r) * (1 - Math.exp(-dt * 2.2)) * clamp((vh - 3) / 5, 0, 1);
      } else if (hb && Math.abs(this.ctl.steer) > 0.2 && vf > 4) {
        // handbrake + steering: swing the tail round a little faster (tighter turns)
        dr -= Math.sign(this.ctl.steer) * 2.4 * dt * clamp((vf - 4) / 6, 0, 1);
      }
    }
    this.w.addScaledVector(up, dr);
    const roll = this.w.dot(fwd);
    this.w.addScaledVector(fwd, -roll * (1 - Math.exp(-dt * 3)));
  }
  applyImpulse(J, r) { // J world impulse at world offset r
    this.v.addScaledVector(J, 1 / this.mass);
    _v5.crossVectors(r, J); this.invIw(_v5); this.w.add(_v5);
  }
  invIw(t) { // t <- I_world^-1 t
    _q.copy(this.q).invert(); t.applyQuaternion(_q);
    t.x /= this.Ib.x; t.y /= this.Ib.y; t.z /= this.Ib.z; t.applyQuaternion(this.q); return t;
  }
  step(dt) {
    this.axes();
    const F = _v1.set(0, -9.81 * this.mass, 0), Tq = _v2.set(0, 0, 0);
    const up = this.up, fwd = this.fwd, right = this.right;
    const vf0 = this.v.dot(fwd);
    this.speed = this.v.length();
    // steering, softened with speed
    const maxA = this.maxSteer / (1 + Math.abs(vf0) / 16);
    let tgt = this.ctl.steer * maxA;
    if (this.assist && Math.abs(vf0) > 6) { const beta = Math.atan2(this.v.dot(right), Math.abs(vf0)); tgt = clamp(tgt + beta * 0.35, -this.maxSteer, this.maxSteer); } // light auto counter-steer; stabilize() does the rest
    this.steerA = damp(this.steerA, tgt, 9, dt);
    // engine & gearbox
    const g = GEARS[this.gear], wr = this.radius;
    let wheelRpm = Math.abs(vf0) / wr * 60 / (2 * Math.PI);
    let rpm = wheelRpm * Math.abs(g) * FINAL;
    const thr = this.engineOn ? this.ctl.thr : 0;
    if (rpm < 1100) rpm = lerp(900, 1100 + 2600 * thr, clamp(1 - rpm / 1100, 0, 1)) + rpm * 0.2;
    this.rpm = damp(this.rpm, Math.min(rpm, 6300), 12, dt);
    if (this.shiftT > 0) this.shiftT -= dt;
    else if (this.gear > 0) {
      if (this.rpm > 5600 && this.gear < 6) { this.gear++; this.shiftT = 0.28; }
      else if (this.rpm < 2300 && this.gear > 1) { this.gear--; this.shiftT = 0.2; }
    }
    // reverse logic
    if (this.ctl.brk > 0.2 && vf0 < 0.6 && this.ctl.thr < 0.05 && this.gear !== 0) { this.revT = (this.revT || 0) + dt; if (this.revT > 0.25) { this.gear = 0; this.shiftT = 0.2; } } else this.revT = 0;
    if (this.gear === 0 && this.ctl.thr > 0.1 && vf0 > -0.6) { this.gear = 1; this.shiftT = 0.15; }
    const tc = (r) => 300 + 170 * Math.sin(clamp((r - 900) / 5000, 0, 1) * Math.PI * 0.95);
    let torque = tc(this.rpm) * (this.gear === 0 ? this.ctl.brk : thr) * this.power * (this.boost && this.gear !== 0 ? BOOST : 1);
    if (this.rpm > 6100 || this.shiftT > 0) torque = 0;
    if (this.gear === 0 && vf0 < -9) torque = 0;
    this.driveF = torque * g * FINAL * 0.88 / wr;
    const brkIn = this.gear === 0 ? this.ctl.thr : this.ctl.brk;
    // suspension + tyres
    let grounded = 0;
    for (const w of this.wheels) {
      const mount = _v3.copy(w.local).applyQuaternion(this.q).add(this.pos);
      const gq = ground(mount.x, mount.z, mount.y);
      const dist = (mount.y - gq.h) / Math.max(up.y, 0.25);
      const maxL = this.rest + this.radius;
      w.surf = gq.road ? (gq.cls === 4 ? 1 : 0) : (this.surfCache != null ? this.surfCache : 4);
      if (dist < maxL && up.y > 0.1) {
        grounded++;
        const comp = Math.min(maxL - dist, this.rest + 0.1);
        // damper speed capped (a real damper's blow-off): a step in the ground jolts, it does not launch
        const cv = clamp((comp - w.prevComp) / dt, -3, 3); w.prevComp = comp; w.comp = comp;
        let Fs = this.k * comp + (cv > 0 ? this.cb : this.cr) * cv;
        if (comp > this.rest * 0.85) Fs += (comp - this.rest * 0.85) * this.k * 10;
        Fs = Math.max(0, Fs);
        w.contact = true;
        const n = _v4.set(gq.nx, gq.ny, gq.nz);
        const r = _v5.copy(mount).addScaledVector(up, -dist).sub(this.pos);
        const rx = r.x, ry = r.y, rz = r.z;
        // contact point velocity
        const vx = this.v.x + this.w.y * rz - this.w.z * ry, vy = this.v.y + this.w.z * rx - this.w.x * rz, vz = this.v.z + this.w.x * ry - this.w.y * rx;
        const sa = w.front ? this.steerA : 0, cs = Math.cos(sa), sn = Math.sin(sa);
        let fx = fwd.x * cs + right.x * sn, fy = fwd.y * cs + right.y * sn, fz = fwd.z * cs + right.z * sn;
        const fd = fx * n.x + fy * n.y + fz * n.z; fx -= n.x * fd; fy -= n.y * fd; fz -= n.z * fd;
        const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
        let sx = fy * n.z - fz * n.y, sy = fz * n.x - fx * n.z, sz = fx * n.y - fy * n.x;
        const sl = Math.hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl;
        const vf = vx * fx + vy * fy + vz * fz, vs = vx * sx + vy * sy + vz * sz;
        const S = SURF[w.surf];
        let mu = S.mu * (this.gripMul || 1);
        const Fz = Math.min(Fs, this.mass * 9.81 * 1.4);
        // longitudinal. Traction control (arcade): the drive force stays under the grip, so throttle
        // alone does not break the rear loose (still lets it slide once it is sideways)
        let Fx = this.driveF * (w.front ? 0.4 : 0.6) * 0.5;
        if (this.stab && !this.ctl.hb) Fx = clamp(Fx, -mu * Fz * 0.8, mu * Fz * 0.8);
        const bmax = this.parked ? 12000 : 7200 * brkIn * (w.front ? 0.6 : 0.4) + (this.ctl.hb && !w.front ? 9000 : 0);
        Fx += -clamp(vf * 5000, -bmax, bmax);
        Fx -= clamp(vf * 3, -1, 1) * S.rr * Fz + (thr < 0.05 ? vf * 18 : 0);
        // lateral (Pacejka-like, falls off past the peak so the truck can slide)
        const alpha = Math.atan2(vs, Math.abs(vf) + 1.2);
        // rear a little grippier than the front: the truck pushes wide before it oversteers
        let latMu = mu * S.lat * (w.front ? 1 : 1.06) * (this.ctl.hb && !this.parked && !w.front ? 0.45 : 1);
        // peak near 15 deg, then only ~6% less grip when sliding (was ~25%): slides stay slides, not spins
        let Fy = -latMu * Fz * Math.sin(1.3 * Math.atan(8.5 * alpha));
        const lowS = clamp(Math.abs(vf) / 4, 0, 1);
        Fy = lerp(-clamp(vs * Fz * 1.1, -latMu * Fz, latMu * Fz), Fy, lowS);
        // friction circle
        const maxF = mu * Fz * 1.05;
        if (Math.abs(Fx) > maxF) { w.slipL = Math.abs(Fx) - maxF; Fx = Math.sign(Fx) * maxF; } else w.slipL = 0;
        const latMax = Math.sqrt(Math.max(0, maxF * maxF - Fx * Fx * 0.85));
        Fy = clamp(Fy, -latMax, latMax);
        w.slip = Math.abs(vs) + w.slipL / 2500;
        const Fxw = up.x * Fs + fx * Fx + sx * Fy, Fyw = up.y * Fs + fy * Fx + sy * Fy, Fzw = up.z * Fs + fz * Fx + sz * Fy;
        F.x += Fxw; F.y += Fyw; F.z += Fzw;
        // suspension force at the contact point; tyre forces act as if from lower down (arcade
        // anti-roll: cornering and slides lean the body much less, so they do not tip it over)
        const ru = rx * up.x + ry * up.y + rz * up.z, lowr = this.stab ? 0.65 : 0;
        const qx = rx - up.x * ru * lowr, qy = ry - up.y * ru * lowr, qz = rz - up.z * ru * lowr;
        const tx_ = fx * Fx + sx * Fy, ty_ = fy * Fx + sy * Fy, tz_ = fz * Fx + sz * Fy;
        const sxw = up.x * Fs, syw = up.y * Fs, szw = up.z * Fs;
        Tq.x += ry * szw - rz * syw + qy * tz_ - qz * ty_; Tq.y += rz * sxw - rx * szw + qz * tx_ - qx * tz_; Tq.z += rx * syw - ry * sxw + qx * ty_ - qy * tx_;
        w.spin = vf / this.radius + (w.slipL > 0 && !w.front ? Math.sign(this.driveF) * 8 : 0);
      } else { w.contact = false; w.comp = 0; w.prevComp = 0; w.slip = 0; w.spin *= 0.99; if (!w.front && thr > 0.1) w.spin += thr * 2; }
      w.rot += w.spin * dt;
    }
    this.grounded = grounded;
    this.airT = grounded ? 0 : this.airT + dt;
    // aero drag & downforce
    const sp = this.speed;
    F.addScaledVector(this.v, -0.72 * sp);
    F.addScaledVector(up, -0.4 * sp * sp * (grounded ? 1 : 0));
    // body contact with ground (rollovers)
    for (const c of this.corners) {
      const p = _v3.copy(c).applyQuaternion(this.q).add(this.pos);
      const gq = ground(p.x, p.z, p.y);
      const pen = gq.h - p.y;
      if (pen > 0) {
        const rx = p.x - this.pos.x, ry = p.y - this.pos.y, rz = p.z - this.pos.z;
        const vx = this.v.x + this.w.y * rz - this.w.z * ry, vy = this.v.y + this.w.z * rx - this.w.x * rz, vz = this.v.z + this.w.x * ry - this.w.y * rx;
        const vn = vx * gq.nx + vy * gq.ny + vz * gq.nz;
        let Fn = pen * 160000 - Math.min(0, vn) * 14000; Fn = Math.max(0, Fn);
        const tx = vx - gq.nx * vn, ty = vy - gq.ny * vn, tz = vz - gq.nz * vn, tl = Math.hypot(tx, ty, tz) || 1;
        const Ff = Math.min(Fn * 0.6, tl * 4000);
        const fxw = gq.nx * Fn - tx / tl * Ff, fyw = gq.ny * Fn - ty / tl * Ff, fzw = gq.nz * Fn - tz / tl * Ff;
        F.x += fxw; F.y += fyw; F.z += fzw;
        Tq.x += ry * fzw - rz * fyw; Tq.y += rz * fxw - rx * fzw; Tq.z += rx * fyw - ry * fxw;
        if (vn < -5) this.impact = Math.max(this.impact, -vn);
      }
    }
    // wading and floating (lakes, rivers, the sea): drag on the wet part, lift on the body, a slow paddle
    if (this.waterY > -1e8) {
      const wet = clamp((this.waterY - (this.pos.y - 0.9)) / 2.1, 0, 1), body = clamp((this.waterY - (this.pos.y - 0.35)) / 1.55, 0, 1);
      if (wet > 0) {
        F.addScaledVector(this.v, -this.mass * 1.4 * wet);
        F.y += this.mass * 9.81 * 2.6 * body;          // floats with the water about halfway up the doors
        if (body > 0.2) {
          F.addScaledVector(fwd, (this.ctl.thr - this.ctl.brk * 0.6) * this.mass * 2.2 * body);
          const vfw = this.v.dot(fwd), r = this.w.dot(up), rDes = -this.ctl.steer * 0.45 * (vfw < -0.5 ? -1 : 1);
          this.w.addScaledVector(up, (rDes - r) * (1 - Math.exp(-dt * 2)) * body);
          this.w.multiplyScalar(1 - dt * 1.5 * body);
          // float upright: turn up toward the sky, damp rolling and pitching (an arcade boat, not a capsize)
          _v3.set(-up.z, 0, up.x); this.w.addScaledVector(_v3, dt * 9 * body);
          const wu = this.w.dot(up); _v4.copy(this.w).addScaledVector(up, -wu); this.w.addScaledVector(_v4, -Math.min(1, dt * 4 * body));
        }
      }
    }
    // integrate
    this.v.addScaledVector(F, dt / this.mass);
    this.invIw(Tq); this.w.addScaledVector(Tq, dt);
    this.w.multiplyScalar(grounded ? 0.999 : 0.9995);
    if (this.stab && grounded >= 3) this.stabilize(dt);
    if (!grounded) { // light air control
      _v3.copy(right).multiplyScalar(this.ctl.thr - this.ctl.brk).addScaledVector(up, -this.ctl.steer * 0.8); this.w.addScaledVector(_v3, dt * 1.2);
    }
    // parking brake (H): once nearly stopped on ground it can grip (under ~37 deg), hold the truck on
    // its spot. Tyre forces alone let it creep down slopes. A hard knock (> 1.2 m/s) breaks the hold.
    if (this.parked && grounded >= 3 && up.y > 0.8 && this.speed < 1.2) {
      if (!this.anchor) this.anchor = this.pos.clone();
      this.v.x = (this.anchor.x - this.pos.x) * 4; this.v.z = (this.anchor.z - this.pos.z) * 4;
      this.w.addScaledVector(up, -this.w.dot(up));     // no yaw creep either
    } else this.anchor = null;
    this.pos.addScaledVector(this.v, dt);
    const wq = _q.set(this.w.x * dt * 0.5, this.w.y * dt * 0.5, this.w.z * dt * 0.5, 0).multiply(this.q);
    this.q.x += wq.x; this.q.y += wq.y; this.q.z += wq.z; this.q.w += wq.w; this.q.normalize();
    this.sideSlip = Math.abs(this.v.dot(right));
  }
}
function collideObstacles(veh) {
  const wx = wxOf(veh.pos.x), wy = wyOf(veh.pos.z);
  veh.axes();
  const fx = veh.fwd.x, fy = -veh.fwd.z;
  let hit = 0;
  for (const off of [1.7, 0, -1.7]) {
    const cx = wx + fx * off, cy = wy + fy * off, cr = 1.0;
    const k0x = Math.floor((cx - 4) / 32), k1x = Math.floor((cx + 4) / 32), k0y = Math.floor((cy - 4) / 32), k1y = Math.floor((cy + 4) / 32);
    for (let kx = k0x; kx <= k1x; kx++) for (let ky = k0y; ky <= k1y; ky++) {
      const arr = OBST.get(okey(kx, ky)); if (!arr) continue;
      for (const o of arr) {
        if (veh.pos.y > o.h + 0.5 || (o.veg && !SET.vegcol)) continue;   // trees and rocks can be switched off
        let nx, ny, pen;
        if (o.t === 'c') {
          const dx = cx - o.x, dy = cy - o.y, d = Math.hypot(dx, dy);
          if (d >= cr + o.r || d < 1e-4) continue;
          nx = dx / d; ny = dy / d; pen = cr + o.r - d;
        } else {
          const dx = cx - o.x, dy = cy - o.y;
          const lx = dx * o.c + dy * o.s, ly = -dx * o.s + dy * o.c;
          const qx = clamp(lx, -o.hx, o.hx), qy = clamp(ly, -o.hy, o.hy);
          let ex = lx - qx, ey = ly - qy, d = Math.hypot(ex, ey);
          if (d >= cr) continue;
          if (d < 1e-4) { // centre inside box
            const px = o.hx - Math.abs(lx), py = o.hy - Math.abs(ly);
            if (px < py) { ex = Math.sign(lx); ey = 0; pen = px + cr; } else { ex = 0; ey = Math.sign(ly); pen = py + cr; }
            d = 1;
          } else pen = cr - d;
          ex /= d; ey /= d;
          nx = ex * o.c - ey * o.s; ny = ex * o.s + ey * o.c;
        }
        // to scene: x = nx, z = -ny
        const n = _v3.set(nx, 0, -ny);
        veh.pos.addScaledVector(n, pen * 0.9);
        const r = _v4.set(fx * off, 0.2, -fy * off);
        const vx = veh.v.x + veh.w.y * r.z - veh.w.z * r.y, vz = veh.v.z + veh.w.x * r.y - veh.w.y * r.x;
        const vn = vx * n.x + vz * n.z;
        if (vn < 0) {
          const e = 0.15;
          _v5.crossVectors(r, n); veh.invIw(_v5); const k = 1 / veh.mass + _v5.cross(r).dot(n);
          const j = -(1 + e) * vn / k;
          const J = _v1.copy(n).multiplyScalar(j);
          // friction
          const tx = vx - n.x * vn, tz = vz - n.z * vn, tl = Math.hypot(tx, tz);
          if (tl > 1e-3) { J.x -= tx / tl * Math.min(j * 0.4, tl * veh.mass * 0.3); J.z -= tz / tl * Math.min(j * 0.4, tl * veh.mass * 0.3); }
          veh.applyImpulse(J, r);
          hit = Math.max(hit, -vn);
        }
      }
    }
  }
  return hit;
}
function collideCars(a, b) {
  a.axes(); b.axes();
  let hit = 0;
  for (const oa of [1.6, 0, -1.6]) for (const ob of [1.6, 0, -1.6]) {
    const pa = _v3.copy(a.fwd).multiplyScalar(oa).add(a.pos), pb = _v4.copy(b.fwd).multiplyScalar(ob).add(b.pos);
    const dx = pa.x - pb.x, dz = pa.z - pb.z, dy = pa.y - pb.y, d = Math.hypot(dx, dz);
    if (d > 2.0 || Math.abs(dy) > 2 || d < 1e-3) continue;
    const n = _v5.set(dx / d, 0, dz / d), pen = 2.0 - d;
    a.pos.addScaledVector(n, pen * 0.5); b.pos.addScaledVector(n, -pen * 0.5);
    const rv = (a.v.x - b.v.x) * n.x + (a.v.z - b.v.z) * n.z;
    if (rv < 0) {
      const j = -(1.2) * rv / (1 / a.mass + 1 / b.mass);
      const J = _v1.copy(n).multiplyScalar(j);
      a.applyImpulse(J, _v2.copy(a.fwd).multiplyScalar(oa)); J.multiplyScalar(-1); b.applyImpulse(J, _v2.copy(b.fwd).multiplyScalar(ob));
      hit = Math.max(hit, -rv);
    }
  }
  return hit;
}

/* ---------------- truck models ---------------- */
function std(c, r, m, e) { const mt = new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m || 0 }); if (e) { mt.emissive = new THREE.Color(e); mt.emissiveIntensity = 0; } return patch(mt, { key: 'car' }); }
function buildBuggy() {
  const g = new THREE.Group();
  const frame = std(0x2a1a14, 0.6, 0.6), body = std(0x4a1d12, 0.7, 0.3), dark = std(0x111111, 0.8), spike = std(0x8a8a80, 0.35, 0.8);
  const box = (w, h, d, x, y, z, m) => { const mm = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); mm.position.set(x, y, z); mm.castShadow = true; g.add(mm); return mm; };
  box(4.2, 0.4, 1.8, 0, 0, 0, body); box(1.4, 0.3, 1.7, 1.4, 0.3, 0, body);
  for (const [x, z] of [[0.6, 0.8], [0.6, -0.8], [-0.9, 0.8], [-0.9, -0.8]]) box(0.08, 1.1, 0.08, x, 0.75, z, frame);
  box(1.6, 0.08, 1.7, -0.15, 1.3, 0, frame);
  box(0.6, 0.4, 1.0, -1.4, 0.45, 0, std(0x333333, 0.5, 0.7));
  for (let i = -2; i <= 2; i++) { const s = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.6, 5), spike); s.rotation.z = -Math.PI / 2; s.position.set(2.4, 0.05, i * 0.38); g.add(s); }
  const wheels = [];
  const tire = new THREE.CylinderGeometry(0.45, 0.45, 0.4, 14).rotateX(Math.PI / 2);
  for (let i = 0; i < 4; i++) { const wg = new THREE.Group(); const t = new THREE.Mesh(tire, dark); t.castShadow = true; wg.add(t); g.add(wg); wheels.push(wg); }
  const eye = std(0x330000, 0.4, 0, 0xff5a1a); box(0.06, 0.12, 1.2, 2.12, 0.28, 0, eye);
  return { group: g, wheels, hl: eye, tl: null };
}

const vehicles = [];
const truckModel = buildTruck({ patch, paint: PAINTS[SET.paint] || PAINTS[0], units: SET.units });
scene.add(truckModel.group);
const truck = new Vehicle({ dim: [5.0, 1.6, 1.9], wheels: [[1.55, -0.1, 0.84], [1.55, -0.1, -0.84], [-1.45, -0.1, 0.84], [-1.45, -0.1, -0.84]], mesh: truckModel, mass: 1750 });
truck.assist = !!SET.assist;
vehicles.push(truck);
// headlights
const headL = [];
for (const z of [0.68, -0.68]) {
  const s = new THREE.SpotLight(0xfff0d8, 0, 160, 0.42, 0.55, 1.4);
  s.position.set(2.52, 0.1, z); s.target.position.set(30, -1.6, z * 3);
  truckModel.group.add(s, s.target); headL.push(s);
}
const cabLight = new THREE.PointLight(0xffd6a0, 0, 3, 2); cabLight.position.set(-0.3, 0.93, 0); cabLight.layers.set(L_TRUCK); truckModel.group.add(cabLight);
let lightsOn = false;
// flashlight on foot (L). Always in the scene at intensity 0 when off, so switching it does not recompile shaders.
const flash = new THREE.SpotLight(0xfff2dc, 0, 45, 0.46, 0.5, 1.5); scene.add(flash, flash.target);
let flashOn = false;

/* ---------------- particles: dust, smoke, ambient motes ---------------- */
const particles = (() => {
  const N = 900;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * 3), col = new Float32Array(N * 4), size = new Float32Array(N);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('pcol', new THREE.BufferAttribute(col, 4));
  geo.setAttribute('psize', new THREE.BufferAttribute(size, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uScale: { value: 400 }, ...U },
    vertexShader: `attribute vec4 pcol; attribute float psize; varying vec4 vC; uniform float uScale;
      void main(){ vC = pcol; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = psize * uScale / max(-mv.z, 0.5); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec4 vC; void main(){ vec2 d = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.0, length(d)); gl_FragColor = vec4(vC.rgb, vC.a * a);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`
  });
  const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; pts.renderOrder = 5; scene.add(pts);
  const P = []; for (let i = 0; i < N; i++) P.push({ life: 0, max: 1, x: 0, y: -1e5, z: 0, vx: 0, vy: 0, vz: 0, s0: 1, s1: 3, r: 1, g: 1, b: 1, a: 0.5 });
  let head = 0;
  return {
    mat,
    emit(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a) { const p = P[head]; head = (head + 1) % N; Object.assign(p, { life, max: life, x, y, z, vx, vy, vz, s0, s1, r, g, b, a }); },
    shift(dx, dy) { for (const p of P) { p.x -= dx; p.z += dy; } },
    update(dt, wind) {
      for (let i = 0; i < N; i++) {
        const p = P[i];
        if (p.life > 0) {
          p.life -= dt; const t = 1 - p.life / p.max;
          p.vx += (wind.x - p.vx) * dt * 0.8; p.vz += (wind.z - p.vz) * dt * 0.8; p.vy += (0.25 - p.vy) * dt * 0.6;
          p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
          pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
          size[i] = lerp(p.s0, p.s1, Math.sqrt(t));
          col[i * 4] = p.r; col[i * 4 + 1] = p.g; col[i * 4 + 2] = p.b; col[i * 4 + 3] = p.a * Math.sin(Math.min(1, t * 4) * Math.PI / 2) * (1 - t);
        } else col[i * 4 + 3] = 0;
      }
      geo.attributes.position.needsUpdate = true; geo.attributes.pcol.needsUpdate = true; geo.attributes.psize.needsUpdate = true;
    }
  };
})();

/* ---------------- camera ---------------- */
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let camMode = 0, camYaw = 0, camPitch = 0, camDist = 7.5, lookIdle = 9, camInit = false;
const ENTER = { t: 1, from: new THREE.Vector3(), q: new THREE.Quaternion() }, EXIT = { t: 1, from: new THREE.Vector3(), q: new THREE.Quaternion() }, _q3 = new THREE.Quaternion(), _q4 = new THREE.Quaternion();
const CAMS = [2, 3, 0], CAM_NAME = { 2: 'First person', 3: 'Hood camera', 0: 'Chase camera' };
const _eul = new THREE.Euler(), _q2 = new THREE.Quaternion();
function updateCamera(dt, v) {
  flash.intensity = 0; handObj.visible = false;   // flashlight and the item in hand only on foot
  v.axes();
  const speed = v.v.length();
  const flatF = _v1.set(v.fwd.x, 0, v.fwd.z).normalize();
  if (speed > 3) { const vd = _v2.set(v.v.x, 0, v.v.z).normalize(); flatF.lerp(vd, clamp((speed - 3) / 12, 0, 0.6)).normalize(); }
  lookIdle += dt;
  // the view eases back to the road only while driving
  if (lookIdle > 2.5 && speed > 3) { camYaw = damp(camYaw, 0, 1.6, dt); camPitch = damp(camPitch, 0, 1.6, dt); }
  let target = _v3, look = _v4;
  const fast = clamp((speed - 10) / 50, 0, 1);   // 0 below ~22 mph, 1 at ~135 mph
  if (camMode === 0) {
    // pull back and sit a little lower as speed builds: the road rushes under the camera
    const d = camDist * (1 + fast * 0.22), h = 2.5 - fast * 0.45;
    const cy = Math.cos(camYaw), sy = Math.sin(camYaw);
    const bx = -(flatF.x * cy - flatF.z * sy), bz = -(flatF.z * cy + flatF.x * sy);
    target.set(v.pos.x + bx * d, v.pos.y + h + camPitch * d * 0.8, v.pos.z + bz * d);
    look.copy(v.pos).addScaledVector(flatF, 3.5); look.y += 1.1;
    if (!camInit) { camPos.copy(target); camInit = true; }
    const stiff = 7 + fast * 9;   // some lag sells acceleration; too much and the truck shrinks away at speed
    camPos.x = damp(camPos.x, target.x, stiff, dt); camPos.z = damp(camPos.z, target.z, stiff, dt); camPos.y = damp(camPos.y, target.y, 5, dt);
    const gh = ground(camPos.x, camPos.z).h + 0.9; if (camPos.y < gh) camPos.y = gh;
    camLook.lerp(look, 1 - Math.exp(-14 * dt));
  } else if (camMode === 2 || camMode === 3) {
    // cab: the driver's eye on a spring (truckModel.state.head); hood: rigid, low on the bonnet.
    // The mouse looks around (wide in the cab, a little on the hood); it eases back after a few seconds of driving.
    const cabM = camMode === 2, h = truckModel.state.head;
    if (cabM) _v5.copy(truckModel.eye).add(h); else _v5.copy(truckModel.hoodEye);
    camPos.copy(_v5.applyQuaternion(v.q).add(v.pos));
    const yaw = clamp(-camYaw, cabM ? -2.3 : -0.6, cabM ? 2.3 : 0.6), pitch = clamp(-camPitch * 0.8, -0.85, 0.3) + (cabM ? -0.045 : -0.035);
    _q2.setFromEuler(_eul.set(pitch, -Math.PI / 2 - yaw, cabM ? h.z * 0.6 : 0, 'YXZ'));
    camera.position.copy(camPos); camera.quaternion.copy(v.q).multiply(_q2);
    camLook.copy(camPos).add(_v4.set(0, 0, -10).applyQuaternion(camera.quaternion));
  }
  if (camMode === 0) { camera.position.copy(camPos); camera.lookAt(camLook); }
  // getting in: the view glides from where your eyes were (kept in truck coordinates) to the driver's seat
  if (ENTER.t < 1) {
    ENTER.t = Math.min(1, ENTER.t + dt / 0.85); const k = ENTER.t * ENTER.t * (3 - 2 * ENTER.t);
    _v5.copy(ENTER.from).applyQuaternion(v.q).add(v.pos); camera.position.lerpVectors(_v5, camera.position, k);
    _q3.copy(v.q).multiply(ENTER.q); camera.quaternion.slerpQuaternions(_q3, _q4.copy(camera.quaternion), k);
    if (ENTER.t > 0.75 && truckModel.doorOpen('doorL')) truckModel.setDoor('doorL', false);
  }
  // speed shake: fine, fast, stronger off-road (incommensurate sines, so it never loops visibly).
  // In the cab the head spring does most of this, so the shake is light there.
  {
    const off = v === truck && !GQ.road ? 2.2 : 1, t = U.uTime.value, k = camMode === 2 ? 0.25 : camMode === 3 ? 0.6 : 1;
    const a = (Math.pow(clamp((speed - 16) / 45, 0, 1), 1.6) * 0.045 * off + Math.min(0.12, (v.impact || 0) * 0.01)) * k;
    camera.translateX(a * (Math.sin(t * 31.7) * 0.6 + Math.sin(t * 17.3 + 1.7) * 0.4));
    camera.translateY(a * (Math.sin(t * 27.1 + 0.6) * 0.6 + Math.sin(t * 13.9 + 2.9) * 0.4));
    camera.rotateZ(a * 0.25 * Math.sin(t * 9.3));
  }
  // field of view widens with speed (and a little more in power mode on the throttle)
  const kick = v.boost && v.ctl && v.ctl.thr > 0.5 ? 4 * clamp(speed / 30, 0, 1) : 0;
  const fov = camMode === 2 ? 64 + Math.pow(fast, 0.85) * 8 : (camMode === 3 ? 68 : 60) + Math.pow(fast, 0.85) * 22 + kick;
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov = damp(camera.fov, fov, 2.5, dt); camera.updateProjectionMatrix(); }
  postMat.uniforms.uSpeed.value = clamp((speed - 24) / 40, 0, 1) * (camMode === 2 ? 0.5 : 0.9);
  streaks.update(dt, v, camMode === 2 ? 0 : clamp((speed - 20) / 30, 0, 1));
}

/* ---------------- on foot and fly (noclip) ----------------
   X leaves or enters the truck, Z toggles flying. On foot: first person, WASD, Shift runs,
   Space jumps, E searches as from the truck. Flying: WASD along the view, Space up, Ctrl down,
   mouse wheel sets the speed (2 m/s .. 3 km/s), Shift x3. While on foot the world (streaming,
   origin, shadows, HUD) follows the player; the truck stays parked on its handbrake. */
const FOOT = { on: false, fly: false, pos: new THREE.Vector3(), v: new THREE.Vector3(), yaw: 0, pitch: 0, flySpeed: 40, grounded: false, bob: 0, speed: 0 };
const focus = () => FOOT.on ? FOOT.pos : truck.pos;
const FOOT_EYE = 1.65, FOOT_R = 0.4, FOOT_WALK = 7.5, FOOT_RUN = 14, FOOT_JUMP = 7.5, FOOT_G = 22;
function lockPointer() { try { if (document.pointerLockElement !== canvas) { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => { }); } } catch (e) { } } // can be refused (no focus): drag-look still works
function unlockPointer() { try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) { } }
function setParkBrake(on, msg) {
  truck.parked = on; truck.anchor = null; audio.thump(on ? 1.2 : 0.6);
  toast(msg || (on ? 'Handbrake on' : 'Handbrake off'), '', 1300);
}
function toggleParkBrake() {
  if (FOOT.on && Math.hypot(FOOT.pos.x - truck.pos.x, FOOT.pos.z - truck.pos.z) > 8) { toast('Walk back to the truck to reach the handbrake'); return; }
  setParkBrake(!truck.parked);
}
function toggleFoot() {
  if (!FOOT.on) {
    if (truck.speed > 4) { toast('Slow down to get out'); return; }
    truck.axes();
    FOOT.on = true; FOOT.fly = false;
    EXIT.from.copy(camera.position).sub(truck.pos).applyQuaternion(_q3.copy(truck.q).invert()); EXIT.q.copy(_q3).multiply(camera.quaternion); EXIT.t = 0;
    FOOT.pos.copy(truck.pos).addScaledVector(truck.right, -1.7).addScaledVector(truck.fwd, -0.3);   // in the driver's doorway
    FOOT.pos.y = ground(FOOT.pos.x, FOOT.pos.z, truck.pos.y + 1).h;
    FOOT.v.set(0, 0, 0); FOOT.yaw = Math.atan2(-truck.fwd.z, truck.fwd.x); FOOT.pitch = 0;
    truckModel.setDoor('doorL', true); ENTER.t = 1;
    toast('On foot. X by the open driver\'s door: get in · right-click doors and the tailgate · Shift: run · Space: jump · L: flashlight · Z: fly', '', 5000);
    if (!truck.parked) toast('The handbrake is off: the truck may roll. H sets it', 'warn', 5000);
    lockPointer();
  } else {
    const d = Math.hypot(FOOT.pos.x - truck.pos.x, FOOT.pos.z - truck.pos.z);
    if (FOOT.fly) { toast('Land first (Z), then get in'); return; }
    if (!nearPart('doorL')) { toast(d > 6 ? 'Walk back to the truck to get in' : truckModel.doorOpen('doorL') ? 'Stand at the open driver\'s door to get in' : 'Open the driver\'s door first (right-click it)'); return; }
    truck.axes();
    ENTER.from.copy(camera.position).sub(truck.pos).applyQuaternion(_q3.copy(truck.q).invert()); ENTER.q.copy(_q3).multiply(camera.quaternion); ENTER.t = 0;
    FOOT.on = false; camInit = false; camMode = 2; camYaw = 0; camPitch = 0; lockPointer();
  }
}
/* O: the same place in Google Earth (web), from the camera: position, height, compass heading and tilt.
   Heading: grid bearing plus the LCC grid convergence (C.inv), so it points the same way on the real globe. */
function openEarth() {
  const d = camera.getWorldDirection(_v6), cx = camera.position.x, cz = camera.position.z;
  const ll = C.inv(wxOf(cx), wyOf(cz), [0, 0, 0]);
  const heading = (((Math.atan2(d.x, -d.z) + ll[2]) * 180 / Math.PI) % 360 + 360) % 360;
  const tilt = clamp(90 + Math.asin(clamp(d.y, -1, 1)) * 180 / Math.PI, 0, 90);   // 90: level, 0: straight down
  const alt = Math.max(camera.position.y, ground(cx, cz).h + 1.7);
  const url = `https://earth.google.com/web/@${ll[1].toFixed(6)},${ll[0].toFixed(6)},${alt.toFixed(1)}a,0d,60y,${heading.toFixed(1)}h,${tilt.toFixed(1)}t,0r`;
  unlockPointer(); window.open(url, '_blank', 'noopener');
  toast('Opened Google Earth here in a new tab', '', 2200);
  return url;
}
function toggleFly() {
  if (!FOOT.on) { if (truck.speed > 4) { toast('Slow down first'); return; } toggleFoot(); if (!FOOT.on) return; }
  FOOT.fly = !FOOT.fly; FOOT.v.set(0, 0, 0);
  toast(FOOT.fly ? 'Flying. Mouse wheel: speed · Space up · Ctrl down · Shift faster · Z: land' : 'Walking', '', FOOT.fly ? 4500 : 1600);
}
function footInput(dt) {
  let mx = 0, mz = 0, up = 0, run = keys.has('ShiftLeft') || keys.has('ShiftRight'), jump = pressed.has('Space');
  if (keys.has('KeyW') || keys.has('ArrowUp')) mz += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) mz -= 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
  if (keys.has('Space')) up += 1;
  if (keys.has('ControlLeft') || keys.has('ControlRight')) up -= 1;
  let pads = []; try { pads = navigator.getGamepads ? navigator.getGamepads() : []; } catch (e) { }
  for (const p of pads) {
    if (!p) continue;
    const ax = p.axes[0] || 0, ay = p.axes[1] || 0, rx = p.axes[2] || 0, ry = p.axes[3] || 0;
    if (Math.abs(ax) > 0.15) mx += ax; if (Math.abs(ay) > 0.15) mz -= ay;
    if (Math.abs(rx) > 0.15) FOOT.yaw -= rx * dt * 2.6; if (Math.abs(ry) > 0.15) FOOT.pitch = clamp(FOOT.pitch - ry * dt * 2, -1.5, 1.5);
    if (p.buttons[0] && p.buttons[0].pressed) { up = 1; if (!p._j) jump = true; } p._j = p.buttons[0] && p.buttons[0].pressed;
    if (p.buttons[7] && p.buttons[7].value > 0.3) run = true;
    if (p.buttons[6] && p.buttons[6].value > 0.3) up = -1;
  }
  return { mx: clamp(mx, -1, 1), mz: clamp(mz, -1, 1), up, run, jump };
}
function updateFoot(dt) {
  const f = FOOT, c = footInput(dt);
  const cy = Math.cos(f.yaw), sy = Math.sin(f.yaw);
  if (f.fly) {
    const cp = Math.cos(f.pitch), sp = Math.sin(f.pitch);
    const dx = cp * cy * c.mz + sy * c.mx, dy = sp * c.mz + c.up, dz = -cp * sy * c.mz + cy * c.mx;
    const l = Math.hypot(dx, dy, dz), v = f.flySpeed * (c.run ? 3 : 1);
    const tx = l > 0 ? dx / l * v : 0, ty = l > 0 ? dy / l * v : 0, tz = l > 0 ? dz / l * v : 0;
    const k = 1 - Math.exp(-8 * dt);   // quick but smooth start and stop
    f.v.x += (tx - f.v.x) * k; f.v.y += (ty - f.v.y) * k; f.v.z += (tz - f.v.z) * k;
    f.pos.addScaledVector(f.v, dt);
    f.grounded = false; f.speed = f.v.length();
    return;
  }
  // walking / running: quick on the ground, a little air control
  const heavy = handHeavy();   // a full jerry can or water jug in hand: 30% slower, no running
  const l = Math.hypot(c.mx, c.mz), sp = (c.run && !heavy ? FOOT_RUN : FOOT_WALK) * (heavy ? 0.7 : 1) * Math.min(1, l);
  const tx = l > 0 ? (cy * c.mz + sy * c.mx) / l * sp : 0, tz = l > 0 ? (-sy * c.mz + cy * c.mx) / l * sp : 0;
  const k = 1 - Math.exp(-(f.grounded ? 14 : 2.5) * dt);
  f.v.x += (tx - f.v.x) * k; f.v.z += (tz - f.v.z) * k;
  if (c.jump && f.grounded) { f.v.y = FOOT_JUMP; f.grounded = false; }
  f.v.y -= FOOT_G * dt;
  const was = f.grounded;
  f.pos.addScaledVector(f.v, dt);
  collideFoot(f.pos);
  let g = ground(f.pos.x, f.pos.z, f.pos.y + 0.6).h;
  const rm = roomAt(wxOf(f.pos.x), wyOf(f.pos.z), f.pos.y);
  if (rm) {   // inside a building's ground floor: stand on the floor slab, keep the head under the ceiling
    g = Math.max(g, rm.F);
    if (f.pos.y + FOOT_EYE + 0.2 > rm.C) { f.pos.y = rm.C - FOOT_EYE - 0.2; f.v.y = Math.min(f.v.y, 0); }
  }
  // land, or stick to the ground running downhill (no hopping off every slope)
  if (f.pos.y <= g || (was && f.v.y <= 0 && f.pos.y - g < 0.35 + Math.hypot(f.v.x, f.v.z) * dt * 1.2)) { f.pos.y = g; f.v.y = 0; f.grounded = true; }
  else f.grounded = false;
  f.speed = Math.hypot(f.v.x, f.v.z);
  f.bob += f.grounded ? f.speed * dt * 1.6 : 0;
  if (f.pos.y < -600) { f.pos.y = ground(f.pos.x, f.pos.z).h + 2; f.v.set(0, 0, 0); }
}
/* the walkable ground floor under a point (feet height y), or null. OSM footprints can overlap: take the highest
   floor the feet can reach. */
function roomAt(wx, wy, y) {
  const arr = OBST.get(okey(Math.floor(wx / 32), Math.floor(wy / 32))); if (!arr) return null;
  let best = null;
  for (const o of arr) {
    if (!o.room || y < o.room.F - 1.8 || y > o.room.C || (best && o.room.F <= best.F)) continue;
    const dx = wx - o.x, dy = wy - o.y;
    if (Math.abs(dx * o.c + dy * o.s) < o.hx && Math.abs(-dx * o.s + dy * o.c) < o.hy) best = o.room;
  }
  return best;
}
/* push the player out of trees/rocks (unless switched off), buildings (walls and doors on the ground floor), wrecks and the truck */
function collideFoot(p) {
  const wx = wxOf(p.x), wy = wyOf(p.z), r = FOOT_R;
  const kx0 = Math.floor((wx - 4) / 32), kx1 = Math.floor((wx + 4) / 32), ky0 = Math.floor((wy - 4) / 32), ky1 = Math.floor((wy + 4) / 32);
  let ox = 0, oy = 0;
  const box = (cx, cy, c, s, hx, hy) => {
    const dx = wx - cx, dy = wy - cy, lx = dx * c + dy * s, ly = -dx * s + dy * c;
    const qx = clamp(lx, -hx, hx), qy = clamp(ly, -hy, hy);
    let ex = lx - qx, ey = ly - qy, d = Math.hypot(ex, ey), pen;
    if (d >= r) return;
    if (d < 1e-4) { const px = hx - Math.abs(lx), py = hy - Math.abs(ly); if (px < py) { ex = Math.sign(lx) || 1; ey = 0; pen = px + r; } else { ex = 0; ey = Math.sign(ly) || 1; pen = py + r; } }
    else { pen = r - d; ex /= d; ey /= d; }
    ox += (ex * c - ey * s) * pen; oy += (ex * s + ey * c) * pen;
  };
  for (let kx = kx0; kx <= kx1; kx++) for (let ky = ky0; ky <= ky1; ky++) {
    const arr = OBST.get(okey(kx, ky)); if (!arr) continue;
    for (const o of arr) {
      if (p.y > o.h - 0.2 || (o.veg && !SET.vegcol)) continue;
      if (o.t === 'c') { const dx = wx - o.x, dy = wy - o.y, d = Math.hypot(dx, dy), m = r + o.r; if (d < m && d > 1e-4) { ox += dx / d * (m - d); oy += dy / d * (m - d); } }
      else if (o.room && p.y > o.room.F - 1.8 && p.y < o.room.C - 0.3) { for (const w of o.room.walls) box(w.x, w.y, w.c, w.s, w.hx, w.hy); }   // ground floor: walls, door gaps
      else box(o.x, o.y, o.c, o.s, o.hx, o.hy);
    }
  }
  if (Math.abs(p.y - truck.pos.y) < 2.2) { truck.axes(); const fx = truck.fwd.x, fy = -truck.fwd.z; box(wxOf(truck.pos.x), wyOf(truck.pos.z), fx, fy, 2.5, 1.0); }
  p.x += ox; p.z -= oy;
}
/* wind streaks: faint lines fixed in the world that the camera rushes past at speed */
const streaks = (() => {
  const N = 160, pos = new Float32Array(N * 6), col = new Float32Array(N * 6), P = [];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const m = new THREE.LineSegments(g, mat); m.frustumCulled = false; m.renderOrder = 7; m.visible = false; scene.add(m);
  for (let i = 0; i < N; i++) P.push(new THREE.Vector3(0, -1e6, 0));
  const f = new THREE.Vector3(), r = new THREE.Vector3(), u = new THREE.Vector3(), q = new THREE.Vector3();
  const spawn = (p, near) => { // ahead of the camera, in a ring around its forward axis
    const a = Math.random() * Math.PI * 2, rad = 2.5 + Math.random() * 7, ahead = near ? 4 + Math.random() * 40 : 30 + Math.random() * 14;
    p.copy(camera.position).addScaledVector(f, ahead).addScaledVector(r, Math.cos(a) * rad).addScaledVector(u, Math.sin(a) * rad * 0.6);
  };
  return {
    update(dt, v, k) {
      m.visible = k > 0.01 && !FOOT.on;
      if (!m.visible) return;
      camera.getWorldDirection(f); r.crossVectors(f, camera.up).normalize(); u.crossVectors(r, f);
      const sp = v.v.length(), len = sp * 0.05, c = U.uHorizon.value, br = 0.22 * k;
      for (let i = 0; i < N; i++) {
        const p = P[i];
        q.copy(p).sub(camera.position);
        if (q.dot(f) < 0.5 || q.length() > 60) spawn(p, p.y < -1e5);
        const o = i * 6;
        pos[o] = p.x; pos[o + 1] = p.y; pos[o + 2] = p.z;
        pos[o + 3] = p.x + v.v.x / (sp || 1) * len; pos[o + 4] = p.y + v.v.y / (sp || 1) * len; pos[o + 5] = p.z + v.v.z / (sp || 1) * len;
        col[o] = (0.5 + c.x) * br; col[o + 1] = (0.5 + c.y) * br; col[o + 2] = (0.5 + c.z) * br;   // head bright, tail fades out
        col[o + 3] = col[o + 4] = col[o + 5] = 0;
      }
      g.attributes.position.needsUpdate = true; g.attributes.color.needsUpdate = true;
    },
    shift(dx, dy) { for (const p of P) { p.x -= dx; p.z += dy; } }
  };
})();
function updateFootCamera(dt) {
  postMat.uniforms.uSpeed.value = 0; streaks.update(dt, truck, 0);
  const f = FOOT;
  camera.position.copy(f.pos);
  camera.position.y += f.fly ? 0 : FOOT_EYE + Math.sin(f.bob * 2) * 0.04 * clamp(f.speed / FOOT_WALK, 0, 1.5);
  camera.rotation.set(f.pitch, f.yaw - Math.PI / 2, 0, 'YXZ');
  if (EXIT.t < 1) {   // getting out: from the seat (kept in truck coordinates) to where you stand
    EXIT.t = Math.min(1, EXIT.t + dt / 0.85); const k = EXIT.t * EXIT.t * (3 - 2 * EXIT.t);
    _v5.copy(EXIT.from).applyQuaternion(truck.q).add(truck.pos); camera.position.lerpVectors(_v5, camera.position, k);
    _q3.copy(truck.q).multiply(EXIT.q); camera.quaternion.slerpQuaternions(_q3, _q4.copy(camera.quaternion), k);
  }
  camPos.copy(camera.position);
  // flashlight: from the right hand, aimed where you look
  camera.updateMatrixWorld();
  flash.position.set(0.25, -0.3, 0).applyMatrix4(camera.matrixWorld);
  flash.target.position.set(0, 0, -10).applyMatrix4(camera.matrixWorld); flash.target.updateMatrixWorld();
  flash.intensity = flashOn && !f.fly ? 55 : 0;
  placeHand();
  const fov = 72 + (f.fly ? clamp(Math.log2(Math.max(1, f.speed / 40)) * 4, 0, 18) : clamp(f.speed - FOOT_WALK, 0, 8) * 0.6);
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov = damp(camera.fov, fov, 4, dt); camera.updateProjectionMatrix(); }
}

/* ---------------- input ---------------- */
const keys = new Set();
const pressed = new Set();
window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) {
    if (e.code === 'KeyG' && e.target.closest('#qm')) { e.target.blur(); pressed.add('KeyG'); }   // G still closes the quick menu
    return;
  }
  if (e.code === 'Tab') e.preventDefault();
  if (INVMODE && invUI.keydown(e)) { e.preventDefault(); return; }   // R rotates while dragging, 1-5 binds the item under the mouse
  if (e.code === 'KeyO' && !e.repeat && G.state === 'drive' && !G.paused && !INVMODE) { openEarth(); return; }   // a new tab needs the key event itself
  if (!keys.has(e.code)) pressed.add(e.code);
  keys.add(e.code);
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code) || (FOOT.fly && e.code.startsWith('Control'))) e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());
let dragging = false, lastMX = 0, lastMY = 0;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => { if (e.button === 2) keys.add('Mouse2'); dragging = true; lastMX = e.clientX; lastMY = e.clientY; audio.init(); if (G.state === 'drive' && !G.paused && !INVMODE && !(FOOT.on && FOOT.fly)) lockPointer(); });
window.addEventListener('mouseup', (e) => { dragging = false; if (e.button === 2) keys.delete('Mouse2'); });
window.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement === canvas) {
    if (FOOT.on) { FOOT.yaw -= e.movementX * 0.0024; FOOT.pitch = clamp(FOOT.pitch - e.movementY * 0.0024, -1.5, 1.5); return; }
    // in the truck: look around the cab (or orbit the chase camera)
    camYaw -= e.movementX * 0.0032; camPitch = clamp(camPitch + e.movementY * 0.0026, -0.4, 1.2);
    if (camMode !== 0) camYaw = clamp(camYaw, camMode === 2 ? -2.3 : -0.6, camMode === 2 ? 2.3 : 0.6);
    lookIdle = 0; return;
  }
  if (!dragging) return;
  if (FOOT.on) { FOOT.yaw -= (e.clientX - lastMX) * 0.005; FOOT.pitch = clamp(FOOT.pitch - (e.clientY - lastMY) * 0.005, -1.5, 1.5); lastMX = e.clientX; lastMY = e.clientY; return; }
  camYaw -= (e.clientX - lastMX) * 0.006; camPitch = clamp(camPitch + (e.clientY - lastMY) * 0.004, -0.3, 1.2);
  lastMX = e.clientX; lastMY = e.clientY; lookIdle = 0;
});
canvas.addEventListener('wheel', (e) => {
  if (FOOT.on) {
    if (!FOOT.fly) return;
    FOOT.flySpeed = clamp(FOOT.flySpeed * (e.deltaY > 0 ? 1 / 1.25 : 1.25), 2, 3000);
    const kmh = FOOT.flySpeed * (SET.units === 'mph' ? 2.237 : 3.6);
    toast('Fly speed ' + Math.round(kmh) + (SET.units === 'mph' ? ' mph' : ' km/h'), '', 900);
    return;
  }
  camDist = clamp(camDist * (e.deltaY > 0 ? 1.1 : 0.9), 4.5, 30);
}, { passive: true });
const ctlS = { steer: 0 };
function readControls(dt) {
  let thr = 0, brk = 0, steer = 0, hb = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) thr = 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) brk = 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) steer -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) steer += 1;
  if (keys.has('Space')) hb = 1;
  // keyboard steering ramps, returns faster
  const rate = steer === 0 ? 5 : (Math.sign(steer) !== Math.sign(ctlS.steer) ? 6 : 2.6);
  ctlS.steer = clamp(ctlS.steer + clamp(steer - ctlS.steer, -rate * dt, rate * dt), -1, 1);
  let st = ctlS.steer;
  let pads = [];
  try { pads = navigator.getGamepads ? navigator.getGamepads() : []; } catch (e) { pads = []; }
  for (const p of pads) {
    if (!p) continue;
    const ax = p.axes[0] || 0; if (Math.abs(ax) > 0.08) st = Math.sign(ax) * Math.pow(Math.abs(ax), 1.5);
    const rt = p.buttons[7] ? p.buttons[7].value : 0, lt = p.buttons[6] ? p.buttons[6].value : 0;
    if (rt > 0.02) thr = Math.max(thr, rt); if (lt > 0.02) brk = Math.max(brk, lt);
    if (p.buttons[0] && p.buttons[0].pressed) hb = 1;
    const rx = p.axes[2] || 0, ry = p.axes[3] || 0; if (Math.abs(rx) > 0.15 || Math.abs(ry) > 0.15) { camYaw -= rx * dt * 2.5; camPitch = clamp(camPitch + ry * dt * 1.5, -0.3, 1.2); lookIdle = 0; }
    if (p.buttons[2] && p.buttons[2].pressed) keys.add('PadUse'); else keys.delete('PadUse');   // X: hold to use, like right-click
    if (p.buttons[3] && p.buttons[3].pressed && !p._y) pressed.add('KeyC'); p._y = p.buttons[3] && p.buttons[3].pressed;
    if (p.buttons[9] && p.buttons[9].pressed && !p._s) pressed.add('Escape'); p._s = p.buttons[9] && p.buttons[9].pressed;
    if (p.buttons[8] && p.buttons[8].pressed && !p._b) pressed.add('KeyM'); p._b = p.buttons[8] && p.buttons[8].pressed;
    if (p.buttons[1] && p.buttons[1].pressed && !p._pw) pressed.add('KeyQ'); p._pw = p.buttons[1] && p.buttons[1].pressed;
    if (p.buttons[11] && p.buttons[11].pressed && !p._ex) pressed.add('KeyX'); p._ex = p.buttons[11] && p.buttons[11].pressed;
    if (p.buttons[10] && p.buttons[10].pressed && !p._fl) pressed.add('KeyZ'); p._fl = p.buttons[10] && p.buttons[10].pressed;
  }
  return { thr, brk, steer: st, hb };
}

/* ---------------- audio ---------------- */
const audio = {
  ctx: null, on: false,
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    try {
      const A = new (window.AudioContext || window.webkitAudioContext)();
      this.ctx = A;
      this.master = A.createGain(); this.master.gain.value = SET.vol; this.master.connect(A.destination);
      const noiseBuf = A.createBuffer(1, A.sampleRate * 2, A.sampleRate); const d = noiseBuf.getChannelData(0); let b = 0;
      for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; b = (b + 0.02 * w) / 1.02; d[i] = b * 3.5; }
      const white = A.createBuffer(1, A.sampleRate, A.sampleRate); const wd = white.getChannelData(0); for (let i = 0; i < wd.length; i++) wd[i] = Math.random() * 2 - 1;
      const src = (buf) => { const s = A.createBufferSource(); s.buffer = buf; s.loop = true; s.start(); return s; };
      // engine: two detuned saws + sub, through a lowpass
      this.e1 = A.createOscillator(); this.e1.type = 'sawtooth';
      this.e2 = A.createOscillator(); this.e2.type = 'sawtooth'; this.e2.detune.value = 14;
      this.e3 = A.createOscillator(); this.e3.type = 'square';
      this.ef = A.createBiquadFilter(); this.ef.type = 'lowpass'; this.ef.Q.value = 3;
      this.eg = A.createGain(); this.eg.gain.value = 0;
      const g3 = A.createGain(); g3.gain.value = 0.5;
      this.cabLP = A.createBiquadFilter(); this.cabLP.type = 'lowpass'; this.cabLP.frequency.value = 20000; this.cabLP.Q.value = 0.5; this.cabLP.connect(this.master);
      this.e1.connect(this.ef); this.e2.connect(this.ef); this.e3.connect(g3); g3.connect(this.ef); this.ef.connect(this.eg); this.eg.connect(this.cabLP);
      this.e1.start(); this.e2.start(); this.e3.start();
      // rumble
      this.rum = src(noiseBuf); this.rf = A.createBiquadFilter(); this.rf.type = 'lowpass'; this.rf.frequency.value = 180; this.rg = A.createGain(); this.rg.gain.value = 0;
      this.rum.connect(this.rf); this.rf.connect(this.rg); this.rg.connect(this.cabLP);
      // wind
      this.wn = src(noiseBuf); this.wf = A.createBiquadFilter(); this.wf.type = 'bandpass'; this.wf.frequency.value = 500; this.wf.Q.value = 0.6; this.wg = A.createGain(); this.wg.gain.value = 0;
      this.wn.connect(this.wf); this.wf.connect(this.wg); this.wg.connect(this.cabLP);
      // tyre squeal
      this.sq = src(white); this.sf = A.createBiquadFilter(); this.sf.type = 'bandpass'; this.sf.frequency.value = 1100; this.sf.Q.value = 9; this.sg = A.createGain(); this.sg.gain.value = 0;
      this.sq.connect(this.sf); this.sf.connect(this.sg); this.sg.connect(this.cabLP);
      // gravel
      this.gv = src(white); this.gf = A.createBiquadFilter(); this.gf.type = 'lowpass'; this.gf.frequency.value = 900; this.gg = A.createGain(); this.gg.gain.value = 0;
      this.gv.connect(this.gf); this.gf.connect(this.gg); this.gg.connect(this.cabLP);
      // reverb for radio
      const ir = A.createBuffer(2, A.sampleRate * 3.5, A.sampleRate);
      for (let c = 0; c < 2; c++) { const x = ir.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / x.length, 2.6); }
      this.rev = A.createConvolver(); this.rev.buffer = ir;
      this.radioG = A.createGain(); this.radioG.gain.value = 0;
      this.radioG.connect(this.rev); this.rev.connect(this.master); this.radioG.connect(this.master);
      this.on = true;
    } catch (e) { console.warn('audio', e); }
  },
  update(v, dt, offroad) {
    if (!this.on) return;
    const A = this.ctx, t = A.currentTime;
    const rpm = v.rpm, thr = v.ctl.thr, f = rpm / 60 * 2;
    const run = v.engineOn ? 1 : 0;
    this.e1.frequency.setTargetAtTime(f, t, 0.03); this.e2.frequency.setTargetAtTime(f * 1.005, t, 0.03); this.e3.frequency.setTargetAtTime(f / 2, t, 0.03);
    this.ef.frequency.setTargetAtTime(220 + thr * 1300 + rpm * 0.12, t, 0.05);
    this.eg.gain.setTargetAtTime(run * (0.05 + thr * 0.07), t, 0.05);
    const sp = v.speed;
    this.rg.gain.setTargetAtTime(Math.min(0.5, sp * 0.012) * (offroad ? 1.6 : 0.8), t, 0.1);
    this.wg.gain.setTargetAtTime(Math.min(0.35, sp * sp * 0.00012), t, 0.1); this.wf.frequency.setTargetAtTime(300 + sp * 12, t, 0.2);
    let slip = 0; for (const w of v.wheels) if (w.contact && w.surf === 0) slip = Math.max(slip, w.slip);
    this.sg.gain.setTargetAtTime(clamp((slip - 2.5) * 0.03, 0, 0.12), t, 0.04);
    this.gg.gain.setTargetAtTime(offroad && v.grounded ? Math.min(0.12, sp * 0.006) : 0, t, 0.08);
  },
  cabFilter(inCab) {
    if (inCab === this.inCab) return; this.inCab = inCab;
    this.cabLP.frequency.setTargetAtTime(inCab ? 2400 : 20000, this.ctx.currentTime, 0.15);
  },
  thump(strength) {
    if (!this.on) return;
    const A = this.ctx, o = A.createOscillator(), g = A.createGain(); o.type = 'sine'; o.frequency.value = 70; g.gain.value = Math.min(0.6, strength * 0.06);
    g.gain.setTargetAtTime(0, A.currentTime, 0.12); o.connect(g); g.connect(this.master); o.start(); o.stop(A.currentTime + 0.6);
  },
  /* generative radio: slow pads in a few moods; tapes add moods */
  radioOn: false, station: 0, nextChord: 0, voices: [],
  stations: [
    { name: 'KDST 88.1: Dusk', root: 45, scale: [0, 3, 5, 7, 10], wave: 'sine', bright: 900 },
    { name: 'Tape: Open Country', root: 43, scale: [0, 2, 4, 7, 9], wave: 'triangle', bright: 1600 },
    { name: 'Tape: Night Interstate', root: 40, scale: [0, 2, 3, 7, 8], wave: 'sawtooth', bright: 600 },
    { name: 'Tape: High Desert', root: 47, scale: [0, 1, 5, 7, 8], wave: 'triangle', bright: 1200 },
    { name: 'Tape: Rain on the Plains', root: 41, scale: [0, 2, 5, 7, 9], wave: 'sine', bright: 700 },
    { name: 'Tape: Rust Belt', root: 38, scale: [0, 3, 5, 6, 10], wave: 'sawtooth', bright: 500 },
  ],
  radio(dt) {
    if (!this.on) return;
    const A = this.ctx, t = A.currentTime;
    this.radioG.gain.setTargetAtTime(this.radioOn ? 0.5 : 0, t, 0.6);
    if (!this.radioOn || t < this.nextChord) return;
    const st = this.stations[this.station];
    const deg = [0, 3, 1, 4, 2][Math.floor(Math.random() * 5)];
    const dur = 7 + Math.random() * 4;
    const notes = [0, 2, 4].map(i => st.root + 12 + st.scale[(deg + i) % 5] + 12 * Math.floor((deg + i) / 5));
    notes.push(st.root + st.scale[deg % 5]);
    if (Math.random() < 0.6) notes.push(st.root + 24 + st.scale[(deg + 4) % 5]);
    for (const n of notes) {
      const o = A.createOscillator(), g = A.createGain(), f = A.createBiquadFilter();
      o.type = st.wave; o.frequency.value = 440 * Math.pow(2, (n - 69) / 12); o.detune.value = (Math.random() - 0.5) * 12;
      f.type = 'lowpass'; f.frequency.value = st.bright;
      g.gain.value = 0; g.gain.setTargetAtTime(0.05, t, 1.6); g.gain.setTargetAtTime(0, t + dur - 1, 1.8);
      o.connect(f); f.connect(g); g.connect(this.radioG); o.start(t); o.stop(t + dur + 6);
    }
    // a sparse melody note
    if (Math.random() < 0.7) {
      const o = A.createOscillator(), g = A.createGain();
      o.type = 'sine'; const n = st.root + 24 + st.scale[Math.floor(Math.random() * 5)];
      o.frequency.value = 440 * Math.pow(2, (n - 69) / 12);
      const t0 = t + 1 + Math.random() * 3; g.gain.value = 0; g.gain.setTargetAtTime(0.04, t0, 0.05); g.gain.setTargetAtTime(0, t0 + 0.3, 1.2);
      o.connect(g); g.connect(this.radioG); o.start(t0); o.stop(t0 + 6);
    }
    this.nextChord = t + dur - 1.5;
  }
};

/* ---------------- game state ---------------- */
const G = {
  state: 'title', paused: false,
  fuel: 55, tank: 80, water: 85, food: 80, health: 100, cond: 100, inv: { cans: 1, bottles: 2, scrap: 2, tapes: 0 },
  time: 7.4, day: 1, odo: 0, states: new Set(), lastState: '', trail: [], waypoint: null,
  god: !!store.get('god', false), interact: null, interactT: 0, raiderT: 70, thirstT: 0, hungerT: 0, weather: { kind: 'clear', t: 6, fog: 1.5e-5, dust: 0, cloud: 0.3, target: null }
};
function saveGame() {
  if (G.state !== 'drive') return;
  const wx = wxOf(truck.pos.x), wy = wyOf(truck.pos.z);
  truck.axes();
  store.set('save', { wx, wy, h: truck.pos.y, yaw: Math.atan2(-truck.fwd.z, truck.fwd.x), fuel: G.fuel, water: G.water, food: G.food, health: G.health, cond: G.cond, time: G.time, day: G.day, odo: G.odo, states: [...G.states], wp: G.waypoint, station: audio.station, parked: !!truck.parked });
  store.set('looted', [...looted].slice(-6000));
  store.set('inv', packInv());
  store.set('trail', G.trail.slice(-5000));
}
G.trail = store.get('trail', []);

/* ---------------- time, sun, weather ---------------- */
function sunVector(hours, lat) {
  const H = (hours / 24) * 2 * Math.PI - Math.PI, phi = lat * Math.PI / 180, dec = -14 * Math.PI / 180;
  const e = -Math.cos(dec) * Math.sin(H), n = Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.cos(H) * Math.sin(phi), u = Math.sin(dec) * Math.sin(phi) + Math.cos(dec) * Math.cos(H) * Math.cos(phi);
  return new THREE.Vector3(e, u, -n).normalize();
}
// fog: density, dust: dust storm, cloud: cumulus cover 0..1, rain: rain streaks, mood: fog tint
// strength. Clear days keep fair-weather cumulus: the sky should never look empty.
const WEATHERS = {
  clear: { fog: 1.2e-5, dust: 0, cloud: 0.3, rain: 0, mood: 0 },
  haze: { fog: 5.5e-5, dust: 0.12, cloud: 0.25, rain: 0, mood: 0.35 },
  cloudy: { fog: 2.2e-5, dust: 0, cloud: 0.55, rain: 0, mood: 0.1 },
  overcast: { fog: 1.5e-4, dust: 0, cloud: 0.96, rain: 0, mood: 0.45 },
  dust: { fog: 1.1e-3, dust: 0.85, cloud: 0.3, rain: 0, mood: 0.6 },
  mist: { fog: 1.1e-3, dust: 0, cloud: 0.6, rain: 0, mood: 0.8 },
  rain: { fog: 4.5e-4, dust: 0, cloud: 0.9, rain: 1, mood: 0.7 },
};
// weather odds by biome group (core.js: 1 hot desert, 2 cold desert, 3 steppe, 4 mediterranean,
// 5 humid, 6 oceanic / Pacific Northwest, 7 continental, 8 subarctic, 9 tundra)
const WODDS = {
  arid: [['clear', 0.5], ['haze', 0.18], ['dust', 0.12], ['cloudy', 0.2]],
  pnw: [['mist', 0.27], ['rain', 0.22], ['overcast', 0.13], ['cloudy', 0.16], ['clear', 0.22]],
  green: [['clear', 0.32], ['cloudy', 0.3], ['haze', 0.1], ['rain', 0.11], ['mist', 0.07], ['overcast', 0.1]],
  north: [['clear', 0.35], ['cloudy', 0.25], ['mist', 0.2], ['overcast', 0.12], ['rain', 0.08]],
  med: [['clear', 0.6], ['haze', 0.2], ['cloudy', 0.2]],
};
const biomeKey = (g) => g >= 1 && g <= 3 ? 'arid' : g === 6 ? 'pnw' : g === 4 ? 'med' : g >= 8 ? 'north' : 'green';
function pickWeather(region) {
  let r = Math.random();
  for (const [k, w] of WODDS[biomeKey(region.grp)]) { if ((r -= w) <= 0) return k; }
  return 'clear';
}
let region = { grp: 3, lat: 39, lon: -100, state: '' };
const col3 = (r, g, b) => new THREE.Vector3(r, g, b);
/* sky palette by sun height (sin of elevation), linear radiance before exposure:
   night navy -> violet/magenta dusk -> blood red just after sunset -> furnace orange at sunset ->
   golden hour -> deep saturated blue day. hemiS / hemiG: sky and ground ambient. */
const SKYK = [
  { e: -0.30, zen: [0.004, 0.006, 0.022], hor: [0.008, 0.012, 0.034], sun: [0, 0, 0], sat: 0.9 },
  { e: -0.15, zen: [0.012, 0.010, 0.050], hor: [0.12, 0.035, 0.11], sun: [0, 0, 0], sat: 1.05 },
  { e: -0.05, zen: [0.05, 0.03, 0.15], hor: [0.85, 0.15, 0.10], sun: [1.0, 0.12, 0.03], sat: 1.3 },
  { e: 0.00, zen: [0.11, 0.07, 0.25], hor: [1.35, 0.34, 0.10], sun: [1.9, 0.42, 0.09], sat: 1.34 },
  { e: 0.07, zen: [0.10, 0.17, 0.45], hor: [1.15, 0.58, 0.26], sun: [1.9, 0.92, 0.38], sat: 1.28 },
  { e: 0.20, zen: [0.04, 0.16, 0.62], hor: [0.5, 0.64, 0.86], sun: [1.8, 1.42, 1.0], sat: 1.16 },
  { e: 0.50, zen: [0.025, 0.12, 0.66], hor: [0.32, 0.54, 0.92], sun: [1.85, 1.68, 1.5], sat: 1.12 },
];
const _k = (key, e) => {
  let i = 0; while (i < SKYK.length - 2 && e > SKYK[i + 1].e) i++;
  const A = SKYK[i], B = SKYK[i + 1], t = clamp((e - A.e) / (B.e - A.e), 0, 1), s = t * t * (3 - 2 * t);
  const a = A[key], b = B[key];
  return Array.isArray(a) ? col3(lerp(a[0], b[0], s), lerp(a[1], b[1], s), lerp(a[2], b[2], s)) : lerp(a, b, s);
};
const MOOD = { // fog tint, split tone (shadows, highlights)
  pnw: { tint: [0.13, 0.30, 0.29], sh: [0.9, 1.03, 1.05], hi: [1.0, 1.03, 0.97] },
  north: { tint: [0.20, 0.30, 0.36], sh: [0.92, 1.0, 1.08], hi: [1.02, 1.01, 0.97] },
  arid: { tint: [0.78, 0.50, 0.27], sh: [0.98, 0.97, 1.05], hi: [1.07, 1.0, 0.9] },
  green: { tint: [0.30, 0.40, 0.42], sh: [0.95, 1.0, 1.07], hi: [1.04, 1.0, 0.95] },
  med: { tint: [0.6, 0.5, 0.42], sh: [0.96, 0.99, 1.06], hi: [1.06, 1.0, 0.93] },
};
const _sp = new THREE.Vector3(), _gc = new THREE.Color();
function updateAtmosphere(dt) {
  const s = sunVector(G.time, region.lat || 39);
  const W = G.weather;
  W.t -= dt * (SET.time || 1) / 3600;
  if (W.t <= 0) { if (!W.lock) W.kind = pickWeather(region); W.t = 3 + Math.random() * 9; }  // lock: set from the quick menu
  const tw = WEATHERS[W.kind];
  const k = 1 - Math.exp(-dt * 0.05);
  W.fog = lerp(W.fog, tw.fog, k); W.dust = lerp(W.dust, tw.dust, k); W.cloud = lerp(W.cloud, tw.cloud, k);
  W.rain = lerp(W.rain || 0, tw.rain, k * 3); W.mood = lerp(W.mood || 0, tw.mood, k);
  const e = s.y;
  const day = sstep(-0.12, 0.2, e), night = 1 - sstep(-0.2, 0.02, e);
  const warm = sstep(-0.08, 0.0, e) * (1 - sstep(0.05, 0.22, e));     // sunset / golden-hour weight
  U.uSunDir.value.copy(s);
  const grey = W.cloud > 0.8 ? (W.cloud - 0.8) * 2.5 : 0;              // only overcast greys the sky
  // direct sun under cloud: heavy cover leaves soft, diffuse light; mist lets some sun pierce through
  const shade = (1 - W.dust * 0.6) * (1 - sstep(0.55, 1.0, W.cloud) * 0.8) * (1 - W.mood * 0.3);
  const sunCol = _k('sun', e).multiplyScalar(sstep(-0.06, 0.02, e) * shade);
  U.uSunCol.value.copy(sunCol);
  const zen = _k('zen', e), hor = _k('hor', e);
  const mood = MOOD[biomeKey(region.grp)];
  const gz = col3(0.2, 0.22, 0.26).multiplyScalar(0.15 + day * 0.85), gh = col3(0.42, 0.44, 0.46).multiplyScalar(0.12 + day * 0.88);
  zen.lerp(gz, grey * 0.8); hor.lerp(gh, grey * 0.7);
  if (W.mood > 0.4 && biomeKey(region.grp) !== 'arid') { // moody wet weather: cool teal-green air
    const t = (W.mood - 0.4) * 1.2 * day;
    hor.lerp(col3(...mood.tint).multiplyScalar(1.4), t * 0.55); zen.lerp(col3(mood.tint[0] * 0.5, mood.tint[1] * 0.7, mood.tint[2] * 1.1), t * 0.4);
  }
  U.uZenith.value.copy(zen); U.uHorizon.value.copy(hor);
  U.uDustCol.value.set(0.6, 0.38, 0.18).multiplyScalar(0.15 + day * 0.85);
  U.uFogDen.value = W.fog; U.uDust.value = W.dust; U.uCloud.value = W.cloud; U.uNight.value = night;
  // fog mood: biome tint in bad weather, the sunset colour at sunset (the whole world glows)
  U.uFogTint.value.set(...mood.tint).lerp(hor, warm * 0.8);
  U.uFogTintAmt.value = clamp(W.mood * 0.75 + warm * 0.45, 0, 0.85) * (0.3 + 0.7 * day);
  U.uMistGlow.value = 0.18 + W.mood * 0.9 + warm * 0.5;
  const moon = col3(-s.x * 0.7 + 0.2, Math.max(0.35, -s.y * 0.8 + 0.3), -s.z * 0.7 - 0.1).normalize();
  U.uMoonDir.value.copy(moon);
  // light from sun or moon
  const useSun = e > -0.04;
  const ld = useSun ? s : moon;
  sun.color.setRGB(useSun ? sunCol.x : 0.5, useSun ? sunCol.y : 0.58, useSun ? sunCol.z : 0.8);
  sun.intensity = useSun ? 2.3 * sstep(-0.04, 0.06, e) : 0.25 * night;
  const tp = focus();
  const snap = 2 * SH / (Q.shadow || 512);
  const cx = Math.round(tp.x / snap) * snap, cz = Math.round(tp.z / snap) * snap;
  sun.target.position.set(cx, tp.y, cz);
  sun.position.set(cx + ld.x * 600, tp.y + Math.max(ld.y, 0.05) * 600, cz + ld.z * 600);
  renderer.toneMappingExposure = lerp(1.7, 0.95, day) * (1 - warm * 0.06) * (1 - W.mood * 0.14);
  // ambient: sky colour from above, warm bounce below; at sunset both carry the furnace glow
  { // ambient from the sky, half desaturated: a vivid sky should not paint the whole world blue
    const r = zen.x * 0.3 + hor.x * 0.7, g = zen.y * 0.3 + hor.y * 0.7, b = zen.z * 0.3 + hor.z * 0.7, l = (r + g + b) / 3, ds = 0.5 - warm * 0.35;
    hemi.color.setRGB(lerp(r, l, ds), lerp(g, l, ds), lerp(b, l, ds)).multiplyScalar(2.0);
  }
  hemi.groundColor.setRGB(0.16, 0.13, 0.1).multiplyScalar(0.15 + 0.85 * day).lerp(_gc.setRGB(hor.x * 0.35, hor.y * 0.22, hor.z * 0.15), warm * 0.7);
  hemi.intensity = 0.25 + 0.6 * day + warm * 0.25 + (1 - shade) * 0.45 * day;   // dull days: more sky fill
  // grading
  const pu = postMat.uniforms;
  pu.uSat.value = _k('sat', e) * (1 - W.dust * 0.15) * (1 - grey * 0.12);
  pu.uVib.value = 0.4; pu.uContrast.value = 1.1 + warm * 0.06;
  const sw = col3(1.0, 0.9, 1.08), hw = col3(1.1, 0.97, 0.86);     // sunset: magenta shadows, orange highlights
  pu.uShadowTint.value.set(...mood.sh).lerp(sw, warm); pu.uHighTint.value.set(...mood.hi).lerp(hw, warm);
  pu.uVig.value = 0.22 + W.mood * 0.12;
  // light shafts: through mist and rain most, golden hour next, a hint at noon
  _sp.copy(camera.position).addScaledVector(s, 5000).project(camera);
  const onScreen = _sp.z < 1 && Math.abs(_sp.x) < 1.6 && Math.abs(_sp.y) < 1.6 && e > -0.03 ? 1 - sstep(1.0, 1.6, Math.max(Math.abs(_sp.x), Math.abs(_sp.y))) : 0;
  pu.uSunUV.value.set(_sp.x * 0.5 + 0.5, _sp.y * 0.5 + 0.5);
  pu.uShafts.value = onScreen * (0.25 + W.mood * 1.1 + warm * 0.45) * (1 - grey * 0.5);
  pu.uShaftCol.value.copy(sunCol).multiplyScalar(1 / Math.max(0.3, Math.max(sunCol.x, sunCol.y, sunCol.z)));
  rain.set(W.rain || 0);
  // headlights at dusk
  const dark = e < 0.04 || W.fog > 1.5e-4;
  const want = lightsOn || dark;
  for (const h of headL) { h.intensity = want ? 260 : 0; h.visible = want; } // invisible: not in the shaders at all
  truckModel.hl.emissiveIntensity = want ? 4 : 0;
  cabLight.intensity = night > 0.5 ? 0.6 : 0; cabLight.visible = night > 0.5;
  updateEnv(false);
}
/* rain: 1800 streaks in a 50 m box that follows the camera, moved entirely in the vertex shader */
const rain = (() => {
  const N = 1800, pos = new Float32Array(N * 6), seed = new Float32Array(N * 6);
  for (let i = 0; i < N; i++) { const a = Math.random(), b = Math.random(), c = Math.random(), r = Math.random(); for (let v = 0; v < 2; v++) { seed.set([a, b, c], i * 6 + v * 3); pos[i * 6 + v * 3 + 1] = v; } void r; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('seed', new THREE.BufferAttribute(seed, 3));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uRain: { value: 0 }, uTime: U.uTime, uCam: { value: new THREE.Vector3() }, uWind: { value: new THREE.Vector3(1.5, 0, 0.8) }, uCol: { value: new THREE.Vector3(0.6, 0.66, 0.7) } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec3 seed; uniform float uRain, uTime; uniform vec3 uCam, uWind; varying float vA;
      void main(){
        float B = 50.0; vec3 fall = vec3(uWind.x, -14.0, uWind.z);
        vec3 p = seed * B + fall * uTime * (0.9 + 0.2 * seed.x);
        p = mod(p - uCam + B * 0.5, B) - B * 0.5 + uCam;
        p -= fall * 0.05 * position.y;
        vA = step(seed.y, uRain) * 0.35 * (1.0 - smoothstep(10.0, 25.0, length(p - uCam)));
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `uniform vec3 uCol; varying float vA; void main(){ if (vA < 0.01) discard; gl_FragColor = vec4(uCol * vA, 1.0); }`
  });
  const m = new THREE.LineSegments(g, mat); m.frustumCulled = false; m.renderOrder = 6; m.visible = false; scene.add(m);
  return { set(v) { mat.uniforms.uRain.value = v; m.visible = v > 0.02; mat.uniforms.uCam.value.copy(camera.position); mat.uniforms.uCol.value.copy(U.uHorizon.value).multiplyScalar(0.5).addScalar(0.25); } };
})();

/* ---------------- survival & interaction ---------------- */
function toast(msg, cls, ms) {
  const d = document.createElement('div'); d.className = 'toast ' + (cls || ''); d.textContent = msg;
  $('toasts').appendChild(d);
  setTimeout(() => { d.style.transition = 'opacity .8s'; d.style.opacity = 0; setTimeout(() => d.remove(), 900); }, ms || 3200);
  while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
}
const TAPES = ['Open Country', 'Night Interstate', 'High Desert', 'Rain on the Plains', 'Rust Belt'];
/* =====================================================================
   INVENTORY AND ITEMS (docs/INVENTORY.md). Logic: js/inventory.js. Screen: js/invui.js.
   Data: data/items.json (the catalog), data/containers.json (grids, mount slots, loot tables, start loadout).
   Your gear: backpack grid + shoulder slot + hotbar (pointers, 1-5 takes an item in hand). The truck: glovebox,
   passenger seat and gun rack (E in the cab); bed, side racks, roof rack and tool mounts (E next to it).
   On foot, right-click (held) uses what you look at and the item in your hand (findInteraction).
   Containers in the world (crates, barrels, wrecks, raider buggies) open a grid that is searched one item at a time.
   Items without a .glb model show as purple-black checker cubes (on the truck, dropped, in hand).
   Items whose game system does not exist yet (hunger, health, weapons, campfires, ...) can be found, carried and
   stored; their Use waits (items.json `needs`).
   ===================================================================== */
const [ITEMS_JSON, CONT_JSON] = await Promise.all(['data/items.json', 'data/containers.json'].map((u) => fetch(u).then((r) => r.json())));
const CAT = new I.Catalog(ITEMS_JSON), CSPEC = CONT_JSON;
const INV = { bags: null, loot: new Map(), drops: [], hot: { binds: [null, null, null, null, null], hand: null }, pumps: new Set(), pumpLeft: new Map(), dirty: true, cargo: 0 };
let INVMODE = null;   // null, or the open screen: 'self', 'cab', 'truck', 'loot'
const LOOT_LABEL = { crate: 'crate', barrel: 'barrel', wreck: 'wreck', raider: 'raider buggy' };
function freshBags() {
  const P = CSPEC.player, T = CSPEC.truck, b = {
    backpack: I.makeGrid('backpack', P.backpack.name, P.backpack.grid[0], P.backpack.grid[1]),
    shoulder: I.makeSlots('shoulder', P.shoulder.name, P.shoulder.slots, P.shoulder.allowedTag)
  };
  for (const zone of [T.cab, T.exterior]) for (const [k, z] of Object.entries(zone)) b[k] = z.grid ? I.makeGrid(k, z.name, z.grid[0], z.grid[1]) : I.makeSlots(k, z.name, z.slots, z.allowedTag);
  return b;
}
function newInventory() {
  Object.assign(INV, { bags: freshBags(), loot: new Map(), drops: [], hot: { binds: [null, null, null, null, null], hand: null }, pumps: new Set(), pumpLeft: new Map() });
  for (const [k, list] of Object.entries(CSPEC.start)) if (k[0] !== '_' && INV.bags[k]) for (const [id, n, res] of list) I.insert(CAT, INV.bags[k], I.makeItem(CAT, id, n, res));
  const first = (id) => INV.bags.backpack.items.find((o) => o.id === id);
  ['flashlight', 'water_bottle', 'wrench', 'granola_bar'].forEach((id, i) => { INV.hot.binds[i] = first(id) ? first(id).uid : null; });
  invChanged();
}
function packInv() {
  return { v: 1, uid: I.nextUid(), bags: Object.fromEntries(Object.entries(INV.bags).map(([k, c]) => [k, I.pack(c)])), hot: INV.hot,
    loot: [...INV.loot].slice(-1500).map(([k, g]) => [k, I.pack(g)]), drops: INV.drops.slice(-300), pumps: [...INV.pumps].slice(-3000), pumpLeft: [...INV.pumpLeft].slice(-500) };
}
function loadInv(sv) {
  if (!sv || sv.v !== 1) { newInventory(); return; }
  const fresh = freshBags(); INV.bags = {};
  for (const k in fresh) INV.bags[k] = sv.bags[k] ? I.unpack(CAT, sv.bags[k]) : fresh[k];
  INV.loot = new Map((sv.loot || []).map(([k, g]) => [k, I.unpack(CAT, g)]));
  INV.drops = (sv.drops || []).filter((d) => CAT.has(d.inst.id)); INV.hot = sv.hot || { binds: [null, null, null, null, null], hand: null }; INV.pumps = new Set(sv.pumps || []); INV.pumpLeft = new Map(sv.pumpLeft || []);
  I.setUid(sv.uid || 1); invChanged();
}
const INV_PLAYER = () => [INV.bags.backpack, INV.bags.shoulder];
const INV_CAB = () => [INV.bags.glovebox, INV.bags.passenger, INV.bags.gunrack];
const INV_EXT = () => [INV.bags.bed, INV.bags.side_left, INV.bags.side_right, INV.bags.roof, INV.bags.tools];
const truckDist = () => FOOT.on ? Math.hypot(FOOT.pos.x - truck.pos.x, FOOT.pos.z - truck.pos.z) : 0;
const atTruck = (d = 5) => truckDist() < d;
/* the truck's storage: the cab through an open door (or from the seat), the bed and racks through the open tailgate */
const PART_PT = { doorL: new THREE.Vector3(0.05, 0, -1.45), doorR: new THREE.Vector3(0.05, 0, 1.45), tailgate: new THREE.Vector3(-3.25, 0, 0) };
const PART_NAME = { doorL: 'driver\'s door', doorR: 'passenger door', tailgate: 'tailgate' };
function nearPart(k, d = 1.9) {
  if (!FOOT.on || !truckModel.doorOpen(k)) return false;
  const p = _v6.copy(PART_PT[k]).applyMatrix4(truckModel.group.matrixWorld);
  return Math.hypot(FOOT.pos.x - p.x, FOOT.pos.z - p.z) < d && Math.abs(FOOT.pos.y - p.y) < 2.5;
}
const cabAccess = () => !FOOT.on || nearPart('doorL') || nearPart('doorR');
const extAccess = () => nearPart('tailgate');
const reach = () => [...INV_PLAYER(), ...(cabAccess() ? INV_CAB() : []), ...(extAccess() ? INV_EXT() : [])];     // what your hands can get to right now
const itemsOf = (conts, id) => conts.flatMap((c) => I.listItems(c).filter((o) => o.id === id && o.found).map((inst) => ({ c, inst })));
const handInst = () => { const f = INV.hot.hand != null ? I.findInst(INV_PLAYER(), INV.hot.hand) : null; return f ? f.inst : null; };
function handHeavy() { const h = handInst(); if (!h) return false; const d = CAT.get(h.id); return !!d.heavyInHand && d.resource && h.res > d.resource.max * 0.5; }
const itemName = (inst) => CAT.get(inst.id).name;
function invChanged() {
  // empty stacks go; hotbar binds follow their items: anything no longer in your own gear unbinds
  for (const c of [...INV_PLAYER(), ...INV_CAB(), ...INV_EXT(), ...INV.loot.values()]) for (const o of I.listItems(c)) if (o.n <= 0) I.remove(c, o);
  const mine = new Set(INV_PLAYER().flatMap((c) => I.listItems(c).map((o) => o.uid)));
  INV.hot.binds = INV.hot.binds.map((u) => (u != null && mine.has(u) ? u : null));
  if (INV.hot.hand != null && !mine.has(INV.hot.hand)) INV.hot.hand = null;
  INV.cargo = [...INV_CAB(), ...INV_EXT()].reduce((a, c) => a + I.containerWeight(CAT, c), 0);
  INV.dirty = true;
}
/* the screen */
const invUI = createInvUI({
  cat: CAT, root: $('inv'),
  isOpen: () => !!INVMODE,
  find: (uid) => I.findInst(INV_PLAYER(), uid),
  changed: () => invChanged(),
  bind: (i, uid) => {
    if (!I.findInst(INV_PLAYER(), uid)) { toast('Only your own gear goes on the hotbar'); return; }
    INV.hot.binds = INV.hot.binds.map((u) => (u === uid ? null : u)); INV.hot.binds[i] = uid; invChanged(); invUI.redraw();
  },
  transfer: (inst, from, to) => {
    I.remove(from, inst);
    for (const c of to) if (I.insert(CAT, c, inst)) { invChanged(); invUI.redraw(); return; }
    if (inst.n > 0) I.insert(CAT, from, inst) || dropItem(inst);
    toast('No room for the ' + itemName(inst)); invChanged(); invUI.redraw();
  },
  drop: (inst) => dropItem(inst),
  icon: (id) => ICONS.get(id) || null,
  actions: (inst, c) => itemActions(inst, c)
});
function openInv(mode, grid) {
  const right = mode === 'cab' ? INV_CAB() : mode === 'truck' ? INV_EXT() : mode === 'loot' ? [grid] : [];
  const title = { cab: 'Cab', truck: 'Truck', loot: '', self: '' }[mode];
  INVMODE = mode; invUI.open(INV_PLAYER(), right, { hot: INV.hot, title, search: mode === 'loot' ? grid : null });
  $('prompt').classList.add('hide'); document.body.classList.add('invopen'); unlockPointer();
}
function closeInv() { invUI.close(); INVMODE = null; document.body.classList.remove('invopen'); invChanged(); if (!(FOOT.on && FOOT.fly) && G.state === 'drive' && !G.paused) lockPointer(); }
/* the grid of a world container (rolled from its id the first time; saved after that) */
function lootGrid(spot) {
  let g = INV.loot.get(spot.id);
  if (!g) {
    const spec = CSPEC.loot[spot.kind];
    g = I.rollLoot(CAT, spec, spot.id, spot.id);
    if (spec.fuel) { const r = I.rng(I.hashStr(spot.id + 'f')); g.fuel = Math.round(spec.fuel[0] + r() * (spec.fuel[1] - spec.fuel[0])); }
    INV.loot.set(spot.id, g);
  }
  return g;
}
function openLoot(spot) {
  const g = lootGrid(spot);
  if (spot.kind === 'raider') { const v = vehicles.find((q) => q.lootId === spot.id); if (v) v.stripped = true; }
  looted.add(spot.id);
  openInv('loot', g);
}
/* items in the world: dropped where you stand (or beside the truck), a checker cube until there is a model */
function dropItem(inst) {
  let x, y, h;
  if (FOOT.on) { x = wxOf(FOOT.pos.x) + Math.cos(FOOT.yaw) * 0.8; y = wyOf(FOOT.pos.z) + Math.sin(FOOT.yaw) * 0.8; h = FOOT.pos.y; }
  else { truck.axes(); x = wxOf(truck.pos.x - truck.right.x * 2.2); y = wyOf(truck.pos.z - truck.right.z * 2.2); h = ground(truck.pos.x - truck.right.x * 2.2, truck.pos.z - truck.right.z * 2.2).h; }
  const sx = x - O.x, sz = -(y - O.y), rm = roomAt(x, y, h);
  h = rm ? rm.F : ground(sx, sz, h + 1).h;
  INV.drops.push({ x, y, h, inst: { ...inst, x: 0, y: 0, rot: 0, found: true } });
  invChanged();
}
function pickUp(dr) {
  const inst = dr.inst;
  if (!reach().some((c) => I.insert(CAT, c, inst))) { toast('No room for the ' + itemName(inst)); invChanged(); return; }
  INV.drops.splice(INV.drops.indexOf(dr), 1); toast('Picked up the ' + itemName(inst), '', 1600); invChanged();
}
/* ---- using things ----
   On foot, hold right-click on what you look at (the dot in the middle of the screen). What it does depends on the
   target and on the item in your hand: see findInteraction(). Nothing in the world can be used from the cab. */
function pourCan(inst) {
  const room = G.tank - G.fuel, a = Math.min(room, inst.res);
  if (inst.res < 0.1) { toast('The jerry can is empty'); return; }
  if (room < 0.5) { toast('The tank is full'); return; }
  inst.res = Math.round((inst.res - a) * 100) / 100; G.fuel += a;
  toast('Poured ' + Math.round(a) + ' L into the tank'); if (G.cond > 0) truck.engineOn = true; invChanged();
}
function drinkBottle(inst, c) {
  const d = CAT.get(inst.id);
  if (!(inst.res > 0.01)) { toast('The bottle is empty'); return; }
  G.water = Math.min(100, G.water + (d.consumables.thirst || 30) * inst.res / d.resource.max);
  if (inst.n > 1) { inst.n--; const e = I.makeItem(CAT, inst.id, 1, 0); if (!I.insert(CAT, c, e) && !INV_PLAYER().some((q) => I.insert(CAT, q, e))) dropItem(e); }
  else inst.res = 0;
  toast('You drink. Warm, but it helps.', '', 1800); invChanged();
}
const fx = (v) => (v > 0 ? '+' : '') + v;
function eatItem(inst) {   // food, eaten cold (cooking waits for campfires)
  const d = CAT.get(inst.id), e = (d.consumables && d.consumables.cold) || {};
  G.food = clamp(G.food + (e.hunger || 0), 0, 100); G.water = clamp(G.water + (e.thirst || 0), 0, 100); G.health = clamp(G.health + (e.health || 0), 0, 100);
  inst.n--; toast('You eat the ' + d.name.toLowerCase().replace(/\s*\(.*\)$/, '') + ' (' + fx(e.hunger || 0) + ' food' + (e.thirst ? ', ' + fx(e.thirst) + ' water' : '') + ')', '', 2000); invChanged();
}
function healItem(inst) {
  const d = CAT.get(inst.id), k = d.consumables.health || 0;
  G.health = Math.min(100, G.health + k); inst.n--;
  toast('You use the ' + d.name.toLowerCase() + ' (+' + k + ' health)', '', 2000); invChanged();
}
function fillWater(conts) {   // lakes, rivers, the jug: fill every empty or part-full water container
  let n = 0;
  for (const c of conts) for (const o of I.listItems(c)) { const d = CAT.get(o.id); if (d.resource && d.resource.type === 'water' && o.res < d.resource.max) { o.res = d.resource.max; n += o.n; } }
  invChanged(); return n;
}
const scrapCount = () => I.count(INV_PLAYER(), 'scrap_metal');
function repairTruck(inst) {   // wrench in hand: one piece of scrap from your backpack; duct tape in hand: the tape
  const use = CAT.get(inst.id).use.action;
  if (use === 'patch') { G.cond = Math.min(100, G.cond + (CAT.get(inst.id).repair || 10)); inst.n--; toast('Taped it up. It will hold (+10)', '', 1800); }
  else if (I.take(CAT, INV_PLAYER(), 'scrap_metal', 1)) { G.cond = Math.min(100, G.cond + CAT.get('scrap_metal').repair); toast('Bolted on a piece of scrap (+20)', '', 1800); }
  else toast('No scrap metal in your backpack');
  invChanged();
}
function flashlightInst() {
  const h = handInst(); if (h && h.id === 'flashlight' && h.res > 0) return h;
  const f = itemsOf(INV_PLAYER(), 'flashlight').find((x) => x.inst.res > 0); return f ? f.inst : null;
}
function putBattery(conts) {
  const f = itemsOf(INV_PLAYER(), 'flashlight').map((x) => x.inst).sort((a, b) => a.res - b.res)[0];
  if (!f) { toast('No flashlight'); return; }
  if (f.res > CAT.get('flashlight').resource.max - 0.05) { toast('The flashlight is full'); return; }
  if (!I.take(CAT, conts, 'batteries', 1)) { toast('No batteries'); return; }
  f.res = CAT.get('flashlight').resource.max; toast('New batteries in the flashlight'); invChanged();
}
function unpackBox(inst, c) {
  const y = CAT.get(inst.id).use.yields, loose = I.makeItem(CAT, y.id, 1);
  inst.n--; let left = y.n;
  while (left > 0) {
    const k = Math.min(left, CAT.get(y.id).maxStack), part = { ...loose, uid: I.makeItem(CAT, y.id, 1).uid, n: k };
    left -= k;
    if (!I.insert(CAT, c, part) && !INV_PLAYER().some((q) => I.insert(CAT, q, part))) dropItem(part);
  }
  toast('Unpacked ' + y.n + ' ' + CAT.get(y.id).name); invChanged();
}
/* the right-click menu in the inventory */
const NEEDS_TXT = { weapons: 'Weapons are not in the game yet', campfires: 'Campfires are not in the game yet' };
const IN_HAND_TXT = 'Take it in hand (1-5), look at the truck and hold right-click';
function itemActions(inst, c) {
  const d = CAT.get(inst.id), use = d.use && d.use.action, A = [], mine = INV_PLAYER().includes(c);
  const add = (label, enabled, run, note) => A.push({ label, enabled, run, note });
  if (use === 'drink') add('Drink', inst.res > 0.01, () => drinkBottle(inst, c), inst.res > 0.01 ? '+' + d.consumables.thirst + ' water' : 'Empty: refill at a lake, river or the jug');
  if (use === 'eat') { const e = d.consumables.cold || {}; add('Eat', true, () => eatItem(inst), fx(e.hunger || 0) + ' food' + (e.thirst ? ', ' + fx(e.thirst) + ' water' : '')); }
  if (use === 'heal') add('Use', G.health < 99.5, () => healItem(inst), G.health < 99.5 ? '+' + d.consumables.health + ' health' : 'You are not hurt');
  if (use === 'pour') add('Pour into the tank', false, null, IN_HAND_TXT + ' (' + Math.round(inst.res) + ' L in the can)');
  if (use === 'refill') { const empt = itemsOf(reach(), 'water_bottle').filter((x) => x.inst.res < 1).length; add('Fill the water bottles', inst.res >= 1 && empt > 0, () => { let n = 0; for (const x of itemsOf(reach(), 'water_bottle')) while (x.inst.res < 1 && inst.res >= 1 && n < 99) { const k = x.inst.n; if (inst.res < k) break; inst.res -= k; x.inst.res = 1; n += k; } toast('Filled ' + n + ' bottle' + (n === 1 ? '' : 's')); invChanged(); }, Math.round(inst.res) + ' L in the jug'); }
  if (use === 'flashlight') add(flashOn ? 'Turn off' : 'Turn on', FOOT.on && inst.res > 0, () => { flashOn = !flashOn; }, inst.res > 0 ? (inst.res * 60 | 0) + ' min of light left' : 'Dead: put in batteries');
  if (use === 'battery') add('Put in the flashlight', true, () => putBattery([c, ...INV_PLAYER()]));
  if (use === 'repair' || use === 'patch') add(use === 'patch' ? 'Patch the truck (+10)' : 'Repair the truck', false, null, IN_HAND_TXT + (use === 'repair' ? ' (uses scrap from your backpack, +20 each)' : ''));
  if (use === 'unpack') add('Unpack', true, () => unpackBox(inst, c), d.use.yields.n + ' ' + CAT.get(d.use.yields.id).name);
  if (use === 'atlas') add('Read the atlas', true, () => { closeInv(); openMap(true); });
  if (use === 'cassette') add('Play in the cab', true, () => toast('Tapes add radio stations: press N in the truck'));
  if (d.needs && !use) add('Use', false, null, NEEDS_TXT[d.needs] || 'Waits for ' + d.needs);
  if (mine) add(INV.hot.hand === inst.uid ? 'Put away (empty hands)' : 'Take in hand', true, () => { INV.hot.hand = INV.hot.hand === inst.uid ? null : inst.uid; });
  if (mine && d.mountTags.includes('shoulder') && c !== INV.bags.shoulder) add('Sling on the shoulder', !INV.bags.shoulder.items[0], () => { I.remove(c, inst); I.insert(CAT, INV.bags.shoulder, inst) || I.insert(CAT, c, inst); });
  if (inst.n > 1) add('Split the stack', true, () => { const h = I.splitHalf(inst); if (!I.insert(CAT, c, h)) { inst.n += h.n; toast('No room to split'); } });
  add('Drop', true, () => { I.remove(c, inst); dropItem(inst); });
  return A;
}
/* ---- what you see: the item models (js/itemmodels.js), or checker cubes until an item has one ---- */
const CHECK_TEX = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 8; const x = cv.getContext('2d');
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { x.fillStyle = (i + j) % 2 ? '#000000' : '#8a1cff'; x.fillRect(i, j, 1, 1); }
  const t = new THREE.CanvasTexture(cv); t.magFilter = t.minFilter = THREE.NearestFilter; t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = false; return t;
})();
const checkMat = patch(new THREE.MeshStandardMaterial({ map: CHECK_TEX, roughness: 0.55, metalness: 0, emissive: 0x2a0750, emissiveIntensity: 0.25 }), { key: 'check' });
const CUBE = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);   // origin at the bottom centre, like the models (docs/INVENTORY.md 9)
const MODEL_TPL = new Map();   // id -> the loaded model with fog-patched materials (clones share geometry and materials)
function modelTpl(id) {
  let t = MODEL_TPL.get(id); if (t) return t;
  const src = MODELS.get(id); if (!src) return null;
  t = src.clone(true); const mats = new Map();
  t.traverse((m) => {
    if (!m.isMesh) return;
    m.castShadow = true; m.receiveShadow = true;
    if (!mats.has(m.material.uuid)) mats.set(m.material.uuid, patch(m.material.clone(), { key: 'item' }));
    m.material = mats.get(m.material.uuid);
  });
  MODEL_TPL.set(id, t); return t;
}
function itemMesh(id) {
  const t = modelTpl(id); if (t) return t.clone(true);
  const m = new THREE.Mesh(CUBE, checkMat), sz = CAT.get(id).size; m.scale.set(sz[0], sz[1], sz[2]); m.castShadow = true; m.receiveShadow = true; return m;
}
// mount sockets in truck coordinates (x forward, y up, z right): where racked items sit
const MOUNTS = {
  side_left: [[-1.3, 0.02, -0.99], [-1.8, 0.02, -0.99]], side_right: [[-1.3, 0.02, 0.99], [-1.8, 0.02, 0.99]],
  roof: [[0.28, 1.19, -0.38], [0.28, 1.19, 0.38], [-0.45, 1.19, -0.38], [-0.45, 1.19, 0.38]],
  tools: [[-0.99, 0.5, -0.45], [-0.99, 0.5, 0.45]], gunrack: [[-0.84, 0.92, 0], [-0.84, 1.04, 0]]
};
let mountKey = '', mountMeshes = [];
function syncMounts() {
  const key = Object.keys(MOUNTS).map((k) => INV.bags[k].items.map((o) => (o ? o.id : '-')).join(',')).join('|');
  if (key === mountKey) return; mountKey = key;
  for (const m of mountMeshes) truckModel.group.remove(m);
  mountMeshes = [];
  for (const [k, pts] of Object.entries(MOUNTS)) INV.bags[k].items.forEach((o, i) => {
    if (!o) return;
    const m = itemMesh(o.id), p = pts[i];
    m.position.set(p[0], p[1], p[2]);
    if (k === 'tools') m.rotation.x = -Math.PI / 2;            // long tools stand up behind the cab
    if (k === 'side_left' || k === 'side_right') m.rotation.y = Math.PI / 2;
    m.traverse((q) => { q.layers.set(L_TRUCK); q.layers.enable(L_MASK); });
    m.userData.item = true;
    truckModel.group.add(m); mountMeshes.push(m);
  });
}
const dropGroup = new THREE.Group(); scene.add(dropGroup);
let dropKey = '';
function syncDrops() {
  const key = INV.drops.map((d) => d.inst.uid).join(',');
  if (key !== dropKey) { dropKey = key; dropGroup.clear(); for (const d of INV.drops) { const m = itemMesh(d.inst.id); m.userData.d = d; dropGroup.add(m); } }
  for (const m of dropGroup.children) { const d = m.userData.d; m.position.set(d.x - O.x, d.h, -(d.y - O.y)); m.rotation.y = (d.inst.uid * 2.4) % 6.283; }
}
const handObj = new THREE.Group(); handObj.visible = false; scene.add(handObj);
let handId = null;
function placeHand() {   // the item in hand, held low on the right in first person
  const h = FOOT.on && !FOOT.fly && !INVMODE ? handInst() : null;
  handObj.visible = !!h; if (!h) return;
  if (h.id !== handId) {
    handId = h.id; handObj.clear();
    const m = itemMesh(h.id), sz = CAT.get(h.id).size, k = Math.min(1, 0.24 / Math.max(...sz));
    m.scale.multiplyScalar(k); m.position.y = -sz[1] * k / 2; m.rotation.y = -0.55;
    m.traverse((q) => { q.castShadow = false; });
    handObj.add(m);
  }
  handObj.position.set(0.28, -0.27, -0.72).applyMatrix4(camera.matrixWorld);
  handObj.quaternion.copy(camera.quaternion);
}
newInventory();   // a fresh loadout until a game starts or loads (newGame / restore replace it)
// models arrive after the game starts: then the icons, and every placed item is rebuilt with its model
loadItemModels(CAT).then(() => {
  renderIcons(CAT, 44);
  mountKey = ''; dropKey = ''; handId = null; INV.dirty = true; if (INVMODE) invUI.redraw();
});
/* HUD hotbar */
function drawHotbar() {
  const el = $('hot'); el.innerHTML = '';
  INV.hot.binds.forEach((uid, i) => {
    const f = uid != null ? I.findInst(INV_PLAYER(), uid) : null, b = document.createElement('div');
    b.className = 'hb' + (f ? '' : ' empty') + (f && INV.hot.hand === uid ? ' on' : '');
    if (f) {
      const d = CAT.get(f.inst.id), ic = ICONS.get(f.inst.id);
      b.innerHTML = (ic ? `<img src="${ic}" alt="">` : '') + `<span class="t"><u>${i + 1}</u>${d.name.replace(/\s*\(.*\)$/, '')}</span>` + (f.inst.n > 1 ? `<span class="n">×${f.inst.n}</span>` : '') + (d.resource ? `<i><b style="width:${Math.round(f.inst.res / d.resource.max * 100)}%"></b></i>` : '');
    } else b.innerHTML = `<u>${i + 1}</u>`;
    el.appendChild(b);
  });
  INV.dirty = false;
}
/* what the truck model shows (bed cans, footwell bottles, bed scrap, dash tapes) */
const truckShows = () => !INV.bags ? {} : ({ cans: itemsOf([INV.bags.bed], 'jerry_can').length, bottles: itemsOf([INV.bags.passenger, INV.bags.glovebox], 'water_bottle').reduce((a, x) => a + x.inst.n, 0),
  scrap: itemsOf([INV.bags.bed], 'scrap_metal').reduce((a, x) => a + x.inst.n, 0), tapes: itemsOf([INV.bags.glovebox, INV.bags.passenger], 'cassette_tape').length });
const tapeCount = () => Math.min(TAPES.length, itemsOf([...INV_PLAYER(), ...INV_CAB(), ...INV_EXT()], 'cassette_tape').reduce((a, x) => a + x.inst.n, 0));
/* hand pumps at old fuel stations: each holds 25-60 L (from its id), pumped into the jerry can in your hand */
function pumpStock(spot) {
  if (INV.pumps.has(spot.id)) return 0;
  if (INV.pumpLeft.has(spot.id)) return INV.pumpLeft.get(spot.id);
  const r = I.rng(I.hashStr(spot.id + 'p')); return Math.round(25 + r() * 35);
}
function pumpFuel(spot, can) {
  const l = pumpStock(spot), a = Math.min(l, 20 - can.res);
  can.res = Math.round((can.res + a) * 100) / 100;
  if (l - a < 0.5) { INV.pumps.add(spot.id); INV.pumpLeft.delete(spot.id); } else INV.pumpLeft.set(spot.id, l - a);
  toast('Pumped ' + Math.round(a) + ' L into the jerry can' + (l - a < 0.5 ? '. The pump is dry now.' : ''), '', 2200); invChanged();
}
function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

/* ---- aiming: a ray from the eye along the view, out to arm's reach ---- */
const REACH = 3.0;
const AIM = { o: new THREE.Vector3(), d: new THREE.Vector3(), ray: new THREE.Ray(), inv: new THREE.Matrix4(), it: null };
function raySphere(cx, cy, cz, r) {   // distance along the view ray to a sphere (scene coordinates), Infinity on a miss
  const ox = AIM.o.x - cx, oy = AIM.o.y - cy, oz = AIM.o.z - cz, b = ox * AIM.d.x + oy * AIM.d.y + oz * AIM.d.z, c = ox * ox + oy * oy + oz * oz - r * r;
  if (c < 0) return 0;
  const h = b * b - c; return h < 0 || b > 0 ? Infinity : -b - Math.sqrt(h);
}
function rayBoxW(wx, wy, h0, c, s, hx, hy, hz) {   // the same for a box in world coordinates (yaw as cos/sin, like obstacles)
  const dx = wxOf(AIM.o.x) - wx, dy = wyOf(AIM.o.z) - wy, vx0 = AIM.d.x, vy0 = -AIM.d.z;
  const O3 = [dx * c + dy * s, -dx * s + dy * c, AIM.o.y - h0 - hz / 2], V3 = [vx0 * c + vy0 * s, -vx0 * s + vy0 * c, AIM.d.y], E = [hx, hy, hz / 2];
  let t0 = 0, t1 = Infinity;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(V3[k]) < 1e-9) { if (Math.abs(O3[k]) > E[k]) return Infinity; continue; }
    let a = (-E[k] - O3[k]) / V3[k], b = (E[k] - O3[k]) / V3[k]; if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b); if (t0 > t1) return Infinity;
  }
  return t0;
}
// the truck in its own frame (x forward, y up, z right; the driver sits at -z): body box, door and tailgate areas
const TRUCK_BOX = new THREE.Box3(new THREE.Vector3(-2.75, -0.8, -0.97), new THREE.Vector3(2.75, 1.45, 0.97));
// the door and tailgate panels in their own (unswung) coordinates
const PANEL_BOX = {
  doorL: new THREE.Box3(new THREE.Vector3(-0.72, -0.36, -0.97), new THREE.Vector3(0.9, 1.0, -0.8)),
  doorR: new THREE.Box3(new THREE.Vector3(-0.72, -0.36, 0.8), new THREE.Vector3(0.9, 1.0, 0.97)),
  tailgate: new THREE.Box3(new THREE.Vector3(-2.62, -0.3, -0.9), new THREE.Vector3(-2.5, 0.42, 0.9))
};
function truckPart(p) {
  if (Math.abs(p.z) > 0.9 && p.x > -0.72 && p.x < 0.9 && p.y > -0.4 && p.y < 1.0) return p.z < 0 ? 'doorL' : 'doorR';
  if (p.x < -2.6 && p.y > -0.4 && p.y < 0.45) return 'tailgate';
  return null;
}
function truckRay() { AIM.inv.copy(truckModel.group.matrixWorld).invert(); return AIM.ray.set(AIM.o, AIM.d).applyMatrix4(AIM.inv); }
function aimTarget() {
  camera.getWorldPosition(AIM.o); camera.getWorldDirection(AIM.d);
  const wx = wxOf(FOOT.pos.x), wy = wyOf(FOOT.pos.z);
  let best = null, bt = REACH;
  const hit = (t, tg) => { if (t < bt) { bt = t; best = tg; } };
  for (const s of LOOT.values()) {
    const dd = Math.hypot(s.x - wx, s.y - wy);
    if (s.kind === 'crate' || s.kind === 'barrel') { if (dd < 5) hit(raySphere(s.x - O.x, s.h + 0.42, -(s.y - O.y), 0.55), { kind: 'spot', spot: s }); }
    else if (s.kind === 'wreck') { if (dd < 8 && s.ah != null) hit(rayBoxW(s.x, s.y, s.ah, s.c, s.s, 2.5, 1.0, 1.7), { kind: 'spot', spot: s }); }
    else if (s.kind === 'pump' && s.pts && dd < 30) for (const p of s.pts) hit(rayBoxW(p[0], p[1], s.ah, 1, 0, 0.6, 0.6, 1.8), { kind: 'spot', spot: s });
  }
  for (const v of vehicles) if (v.ai && v.dead) hit(raySphere(v.pos.x, v.pos.y, v.pos.z, 1.7), { kind: 'spot', spot: { id: v.lootId, kind: 'raider' } });
  for (const q of INV.drops) {
    if (Math.hypot(q.x - wx, q.y - wy) > 5) continue;
    const sz = CAT.get(q.inst.id).size;
    hit(raySphere(q.x - O.x, q.h + sz[1] / 2, -(q.y - O.y), Math.max(0.25, Math.max(...sz) * 0.6)), { kind: 'drop', drop: q });
  }
  if (atTruck(7)) {
    const ray = truckRay(), p = ray.intersectBox(TRUCK_BOX, _v1);
    if (p) hit(ray.origin.distanceTo(p), { kind: 'truck', part: truckPart(p) });
    for (const [k, box] of Object.entries(PANEL_BOX)) {
      if (truckModel.doorAmount(k) < 0.3) continue;
      AIM.inv.copy(truckModel.modules[k].matrixWorld).invert();
      const r2 = AIM.ray.set(AIM.o, AIM.d).applyMatrix4(AIM.inv), q = r2.intersectBox(box, _v2);
      if (q) hit(r2.origin.distanceTo(q), { kind: 'truck', part: k });
    }
  }
  return best;
}

/* what right-click does right now: { key, label (hold to do), note (shown, nothing to do), need (s), info, run } */
let waterProbe = null;
/* doors and the tailgate: right-click opens or closes them; E at an open one opens that storage, X at the driver's gets in */
function partAction(k, inside) {
  const open = truckModel.doorOpen(k);
  const info = !open || inside ? '' : k === 'tailgate' ? 'E: bed and racks' : k === 'doorL' ? 'E: cab storage · X: get in' : 'E: cab storage';
  return { key: k + (open ? 'c' : 'o'), part: k, label: (open ? 'Close the ' : 'Open the ') + PART_NAME[k], info, need: 0, run: () => truckModel.setDoor(k, !open) };
}
function cabInteraction() {   // in the driver's seat (first person): look at a door to open or close it; nothing else
  if (camMode !== 2 || ENTER.t < 1) return null;
  camera.getWorldPosition(AIM.o); camera.getWorldDirection(AIM.d);
  const r = truckRay(); if (Math.abs(r.direction.z) < 0.2) return null;
  const t = ((r.direction.z > 0 ? 0.86 : -0.86) - r.origin.z) / r.direction.z, p = _v1.copy(r.direction).multiplyScalar(t).add(r.origin);
  if (t < 0 || t > 1.6 || p.x < -0.7 || p.x > 0.89 || p.y < -0.25 || p.y > 0.95) return null;
  return partAction(p.z < 0 ? 'doorL' : 'doorR', true);
}
function findInteraction() {
  if (FOOT.on && FOOT.fly) return null;
  if (!FOOT.on) return cabInteraction();   // from the cab: only its doors (no looting, no refuelling)
  const h = handInst(), hd = h ? CAT.get(h.id) : null, use = hd && hd.use ? hd.use.action : null;
  const T = aimTarget();
  if (T && T.kind === 'drop') return { key: 'd' + T.drop.inst.uid, label: 'Pick up the ' + itemName(T.drop.inst), need: 0.25, run: () => pickUp(T.drop) };
  if (T && T.kind === 'spot') {
    const s = T.spot, k = s.kind;
    if (k === 'pump') {
      const l = pumpStock(s);
      if (use !== 'pour') return { key: s.id, note: l < 0.5 ? 'The pump is dry' : 'Hand pump: take a jerry can in hand to fill it' };
      if (l < 0.5) return { key: s.id, note: 'The pump is dry' };
      if (h.res > 19.5) return { key: s.id, note: 'The jerry can is full' };
      return { key: s.id + 'p', label: 'Fill the jerry can at the pump', info: 'Can ' + Math.round(h.res) + ' / 20 L', need: 2.5, run: () => pumpFuel(s, h) };
    }
    const g = INV.loot.get(s.id);
    if (use === 'pour' && (k === 'wreck' || k === 'raider') && h.res < 19.5 && lootGrid(s).fuel > 0.5)
      return { key: s.id + 's', label: 'Siphon fuel into the jerry can', info: 'Can ' + Math.round(h.res) + ' / 20 L', need: 2.5,
        run: () => { const gg = lootGrid(s), a = Math.min(gg.fuel, 20 - h.res); gg.fuel -= a; h.res += a; toast('Siphoned ' + Math.round(a) + ' L', '', 1800); invChanged(); } };
    if (g && g.items.length === 0) return { key: s.id, note: 'Empty ' + LOOT_LABEL[k] };
    return { key: s.id + 'o', label: (g ? 'Open the ' : 'Search the ') + LOOT_LABEL[k], need: 0, run: () => openLoot(s) };
  }
  if (T && T.kind === 'truck') {
    if (T.part) return partAction(T.part, false);   // doors and tailgate; tools work on the rest of the body
    if (use === 'pour') {
      const it = { key: 'tank', showFuel: true, info: 'Tank ' + Math.round(G.fuel) + ' / ' + G.tank + ' L · can ' + Math.round(h.res) + ' L' };
      if (h.res < 0.1) it.note = 'The jerry can is empty';
      else if (G.fuel > G.tank - 0.5) it.note = 'The tank is full';
      else Object.assign(it, { label: 'Pour into the tank', need: 2, run: () => pourCan(h) });
      return it;
    }
    if (use === 'repair' || use === 'patch') {
      const sc = scrapCount(), it = { key: 'fix', showCond: true, info: 'Truck ' + Math.round(G.cond) + '%' + (use === 'repair' ? ' · scrap ×' + sc + ' in your backpack' : '') };
      if (G.cond >= 99) it.note = 'The truck is in good shape';
      else if (use === 'repair' && !sc) it.note = 'No scrap metal in your backpack';
      else Object.assign(it, { label: use === 'patch' ? 'Patch it with duct tape (+10)' : 'Repair: bolt on a piece of scrap (+20)', need: use === 'patch' ? 2 : 3, run: () => repairTruck(h) });
      return it;
    }
    return null;
  }
  // nothing in reach: water at your feet (lakes, ponds, rivers and streams, not the sea), then the item in your hand.
  // The water probe runs while standing still and is kept until you move 1 m.
  const P = FOOT.pos, wx = wxOf(P.x), wy = wyOf(P.z);
  if (!waterProbe || Math.hypot(wx - waterProbe.x, wy - waterProbe.y) > 1 || Math.abs(P.y - waterProbe.h) > 0.5) {
    let seen = null;
    for (const [ox, oy] of [[0, 0], [5, 0], [-5, 0], [0, 5], [0, -5], [4, 4], [-4, 4], [4, -4], [-4, -4]]) {
      const w = C.waterAt(wx + ox, wy + oy);
      if (w.lvl > -1e8 && P.y - w.lvl < 4) { seen = { cls: w.cls, live: w.live }; if (w.cls !== C.WAT.OCEAN) break; }
    }
    if (seen === null && !(C.LIVE.on && C.waterAt(wx, wy).live)) {   // baked rivers only where there is no live water data
      const reg = C.regionAt(wx, wy);
      if (reg.ocean > 0.4 && Math.abs(P.y) < 8) seen = { cls: C.WAT.OCEAN };
      else { const rv = C.gather(wx - 1, wy - 1, wx + 1, wy + 1, 70, 1, 1); if (rv.n && C.nearestSeg(rv, wx, wy, 60) >= 0 && P.y - C.NR.h < 6) seen = { cls: -1 }; }
    }
    waterProbe = { x: wx, y: wy, h: P.y, seen };
  }
  const seen = waterProbe.seen;
  if (seen && seen.cls === C.WAT.OCEAN) { if (!use) return { key: 'sea', note: 'Sea water. Not drinkable.' }; }
  else if (seen) return { key: 'water', label: 'Collect and boil water', info: 'Drink your fill and fill your bottles', need: 3,
    run: () => { G.water = Math.min(100, G.water + 30); const n = fillWater(INV_PLAYER()); toast('Boiled water. Drank your fill' + (n ? ' and filled ' + n + ' container' + (n > 1 ? 's' : '') : '') + '.'); } };
  if (!h) return null;
  const nm = hd.name.toLowerCase().replace(/\s*\(.*\)$/, '');
  if (use === 'drink') return h.res > 0.01 ? { key: 'u' + h.uid, label: 'Drink the ' + nm, info: 'Water ' + Math.round(G.water) + '%', need: 1.2, run: () => { const f = I.findInst(INV_PLAYER(), h.uid); if (f) drinkBottle(h, f.c); } } : { key: 'u' + h.uid, note: 'The bottle is empty: fill it at a lake or river' };
  if (use === 'eat') { const e = hd.consumables.cold || {}; return G.food >= 99 ? { key: 'u' + h.uid, note: 'You are not hungry' } : { key: 'u' + h.uid, label: 'Eat the ' + nm, info: fx(e.hunger || 0) + ' food · Food ' + Math.round(G.food) + '%', need: 1.5, run: () => eatItem(h) }; }
  if (use === 'heal') return G.health >= 99.5 ? { key: 'u' + h.uid, note: 'You are not hurt' } : { key: 'u' + h.uid, label: 'Use the ' + nm, info: '+' + hd.consumables.health + ' health · Health ' + Math.round(G.health) + '%', need: Math.min(3, hd.consumables.overSec || 1.5), run: () => healItem(h) };
  return null;
}
function survival(dt) {
  const gameSec = dt * SET.time;
  if (G.god) { G.fuel = G.tank; G.cond = 100; }   // god mode (quick menu): no fuel use, no damage
  // fuel
  else if (G.fuel > 0) {
    G.fuel -= (0.00035 + truck.ctl.thr * (truck.rpm / 6000) * 0.0145 * (truck.boost ? 1.5 : 1)) * (1 + 0.15 * Math.min(1, INV.cargo / CSPEC.truck.heavyLoadKg)) * dt;  // power mode drinks a bit more
    if (G.fuel <= 0) { G.fuel = 0; toast('Out of fuel. Take a jerry can in hand and hold right-click on the truck, or search wrecks nearby.', 'warn', 6000); }
  }
  truck.engineOn = G.fuel > 0 && G.cond > 0;
  truck.power = 0.55 + 0.45 * clamp(G.cond / 60, 0, 1);
  // water and food (gentle: a day and a bit for water, two days for food); health only drops while one is empty, and never to zero
  G.water = Math.max(0, G.water - gameSec * 100 / (1.3 * 86400));
  G.food = Math.max(0, G.food - gameSec * 100 / (2 * 86400));
  if (G.water <= 0 || G.food <= 0) G.health = Math.max(10, G.health - gameSec * 100 / 86400);
  else if (G.water > 40 && G.food > 40) G.health = Math.min(100, G.health + gameSec * 100 / (1.5 * 86400));
  $('thirst').style.opacity = G.water < 12 ? (12 - G.water) / 12 : 0;
  if (G.water < 15 && (G.thirstT -= dt) <= 0) { G.thirstT = 60; toast(G.water <= 0 ? 'You are badly dehydrated. Drink, or find water.' : 'You are thirsty. Take a water bottle in hand (1-5) and hold right-click.', 'warn', 4500); }
  if (G.food < 12 && (G.hungerT -= dt) <= 0) { G.hungerT = 90; toast(G.food <= 0 ? 'You are starving. Eat something.' : 'You are hungry. Take food in hand (1-5) and hold right-click.', 'warn', 4500); }
  // impacts
  if (truck.impact > 6) { const dmg = G.god ? 0 : (truck.impact - 6) * 1.6; G.cond = Math.max(0, G.cond - dmg); audio.thump(truck.impact); if (dmg > 4) toast('Truck damaged', 'warn', 1500); }
  truck.impact = 0;
  // odometer & trail
  const dd = truck.v.length() * dt; G.odo += dd;
  const wx = wxOf(truck.pos.x), wy = wyOf(truck.pos.z);
  const lastT = G.trail[G.trail.length - 1];
  if (!lastT || Math.hypot(lastT[0] - wx, lastT[1] - wy) > 250) G.trail.push([Math.round(wx), Math.round(wy)]);
}
function useItems() {
  if (pressed.has('KeyR')) {
    truck.axes();
    if (truck.up.y < 0.6 || truck.speed < 2) {
      const yaw = Math.atan2(-truck.fwd.z, truck.fwd.x);
      const h = ground(truck.pos.x, truck.pos.z).h;
      truck.place(truck.pos.x, h + 1.4, truck.pos.z, yaw); toast('Back on four wheels');
    }
  }
}
function interaction(dt) {
  const it = !INVMODE ? findInteraction() : null;
  AIM.it = it;
  const pr = $('prompt'), xh = $('xhair');
  xh.classList.toggle('hide', !!INVMODE || (FOOT.on ? FOOT.fly : camMode !== 2 || ENTER.t < 1));
  xh.classList.toggle('on', !!(it && it.label));   // a ring around the dot: right-click does something here
  if (!it || (!it.label && !it.note)) { pr.classList.add('hide'); G.interactT = 0; G.interact = null; return; }
  pr.classList.remove('hide');
  $('pinfo').textContent = it.info || '';
  if (!it.label) { $('ptext').textContent = it.note; pr.querySelector('kbd').style.display = 'none'; $('prog').style.width = '0%'; G.interactT = 0; return; }
  const kb = pr.querySelector('kbd'); kb.style.display = ''; kb.textContent = it.need < 0.3 ? 'Right-click' : 'Hold right-click';
  $('ptext').textContent = it.label;
  const holding = keys.has('Mouse2') || keys.has('PadUse');
  if (!holding) G.useLock = false;   // one action per press: let go to do the next one
  if (G.interact !== it.key) { G.interact = it.key; G.interactT = 0; }
  G.interactT = holding && !G.useLock ? G.interactT + dt : Math.max(0, G.interactT - dt * 2);
  const need = it.need ?? 1.3;
  if (need === 0) {   // instant (doors, containers): on the click, no bar
    $('prog').style.width = '0%';
    if (holding && !G.useLock) { G.useLock = true; G.interactT = 0; it.run(); }
    return;
  }
  $('prog').style.width = Math.min(100, G.interactT / need * 100) + '%';
  if (G.interactT >= need) { G.interactT = 0; G.useLock = true; it.run(); }
}

/* ---------------- raiders ---------------- */
function spawnRaider() {
  truck.axes();
  const wx = wxOf(truck.pos.x), wy = wyOf(truck.pos.z);
  const r = C.roadAt(wx, wy, 25);
  if (!r) return false;
  const L = C.lineById(r.line), d = C.dense(L);
  const fwdDot = truck.fwd.x * r.tx + (-truck.fwd.z) * r.ty;
  const back = fwdDot > 0 ? -1 : 1;
  const i = clamp(r.i + back * 45, 0, d.n - 1);
  const sx = d.x[i], sy = d.y[i], h = C.hAt(L, d, i);
  const m = buildBuggy(); scene.add(m.group);
  const v = new Vehicle({ dim: [4.2, 1.4, 1.8], wheels: [[1.4, -0.1, 0.85], [1.4, -0.1, -0.85], [-1.3, -0.1, 0.85], [-1.3, -0.1, -0.85]], mesh: m, mass: 1300, power: 1.12, radius: 0.45 });
  v.radius = 0.45; v.ai = true; v.hp = 100; v.lootId = 'r' + Date.now(); v.life = 0;
  const p = toScene(sx, sy, new THREE.Vector3()); v.place(p.x, h + 1.2, p.z, Math.atan2(-back * r.ty, -back * r.tx) + (fwdDot > 0 ? 0 : 0));
  vehicles.push(v);
  toast('Engine noise behind you. Raiders.', 'warn', 4000);
  return true;
}
function updateRaiders(dt) {
  if (SET.raid && (G.raiderT -= dt) <= 0) {
    G.raiderT = 120 + Math.random() * 240;
    const active = vehicles.some(v => v.ai && !v.dead);
    const near = C.placeNear(wxOf(truck.pos.x), wyOf(truck.pos.z));
    const big = near && near.pop > 20000 && Math.hypot(near.x - wxOf(truck.pos.x), near.y - wyOf(truck.pos.z)) < 25000;
    if (!active && truck.speed > 8 && Math.random() < (big ? 0.35 : 0.14)) spawnRaider();
  }
  let warn = false;
  for (let i = vehicles.length - 1; i >= 0; i--) {
    const v = vehicles[i]; if (!v.ai) continue;
    v.life += dt;
    const d = v.pos.distanceTo(truck.pos);
    if (d > 1500 || (v.dead && d > 600) || v.life > 300 && !v.dead && d > 300) { scene.remove(v.mesh.group); vehicles.splice(i, 1); continue; }
    if (v.dead) { v.ctl.thr = 0; v.ctl.brk = 1; continue; }
    warn = warn || d < 400;
    v.axes();
    const lead = Math.min(1.2, d / 30);
    const tx = truck.pos.x + truck.v.x * lead - v.pos.x, tz = truck.pos.z + truck.v.z * lead - v.pos.z;
    const ang = Math.atan2(tx * v.right.x + tz * v.right.z, tx * v.fwd.x + tz * v.fwd.z);
    v.ctl.steer = clamp(ang * 2.2, -1, 1);
    v.ctl.thr = Math.abs(ang) > 1.6 && d < 25 ? 0.4 : 1; v.ctl.brk = 0; v.ctl.hb = Math.abs(ang) > 1.2 && v.speed > 12 ? 1 : 0;
    if (v.life < 3) v.ctl.thr = 0.6;
    if (v.up.y < 0.3) { v.flipT = (v.flipT || 0) + dt; if (v.flipT > 4) { v.hp = 0; } }
    if (v.hp <= 0) { v.dead = true; toast('The raider buggy is wrecked. Strip it with E.', '', 4000); }
  }
  $('raider').classList.toggle('hide', !warn);
}

/* ---------------- HUD ---------------- */
const compassCtx = $('compass').getContext('2d');
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
function drawCompass(bearing, wpBearing, raiderB) {
  const c = compassCtx, W = 920, H = 68; c.clearRect(0, 0, W, H);
  const ppd = W / 180;
  c.font = '600 22px Overpass, sans-serif'; c.textAlign = 'center'; c.fillStyle = '#efe6d6'; c.strokeStyle = 'rgba(239,230,214,.6)';
  for (let a = -100; a <= 100; a += 5) {
    const deg = Math.round(bearing + a), dd = ((deg % 360) + 360) % 360;
    if (dd % 5) continue;
    const x = W / 2 + (deg - bearing) * ppd;
    c.lineWidth = 2;
    if (dd % 45 === 0) { c.font = (dd % 90 === 0 ? '800 26px' : '600 20px') + ' Overpass, sans-serif'; c.fillStyle = dd === 0 ? '#e8a33a' : '#efe6d6'; c.fillText(DIRS[dd / 45], x, 30); }
    else { c.beginPath(); c.moveTo(x, dd % 15 ? 40 : 34); c.lineTo(x, 50); c.stroke(); }
  }
  c.fillStyle = '#e8a33a'; c.beginPath(); c.moveTo(W / 2 - 8, 66); c.lineTo(W / 2 + 8, 66); c.lineTo(W / 2, 56); c.fill();
  const mark = (b, col) => { let d = ((b - bearing + 540) % 360) - 180; d = clamp(d, -88, 88); const x = W / 2 + d * ppd; c.fillStyle = col; c.beginPath(); c.arc(x, 56, 7, 0, 7); c.fill(); };
  if (wpBearing != null) mark(wpBearing, '#e8a33a');
  if (raiderB != null) mark(raiderB, '#ff6a4a');
}
function shieldFor(name, cls) {
  if (!name) return ['sh3', cls === 0 ? 'INTERSTATE' : cls === 4 ? 'DIRT ROAD' : cls === 5 || cls === 2 ? 'ROAD' : 'HIGHWAY'];
  if (name.startsWith('I-')) return ['sh0', name.slice(2)];
  if (name.startsWith('US ')) return ['sh1', name.slice(3)];
  if (name.startsWith('SR ')) return ['sh2', name.slice(3)];
  return ['sh2', name];
}
const fmtDist = (m) => SET.units === 'mph' ? (m / 1609.34 < 10 ? (m / 1609.34).toFixed(1) : Math.round(m / 1609.34)) + ' mi' : (m / 1000 < 10 ? (m / 1000).toFixed(1) : Math.round(m / 1000)) + ' km';
const fmtElev = (m) => SET.units === 'mph' ? Math.round(m * 3.281).toLocaleString() + ' ft' : Math.round(m).toLocaleString() + ' m';
let hudT = 0, regionT = 0, lastShield = '';
function updateHUD(dt) {
  const sp = FOOT.on ? FOOT.speed : truck.v.dot(truck.fwd || _v1.set(1, 0, 0));
  $('spd').textContent = Math.round(Math.abs(sp) * (SET.units === 'mph' ? 2.237 : 3.6));
  hudT -= dt; if (hudT > 0) return; hudT = 0.12;
  $('unit').textContent = SET.units === 'mph' ? 'mph' : 'km/h';
  $('gear').textContent = FOOT.on ? (FOOT.fly ? 'FLY' : 'FOOT') : !truck.engineOn ? '—' : truck.gear === 0 ? 'R' : truck.speed < 0.3 && truck.ctl.thr < 0.05 ? 'N' : truck.gear;
  $('rpm').firstChild.style.width = clamp(truck.rpm / 6300 * 100, 0, 100) + '%';
  $('pow').classList.toggle('hide', !truck.boost);
  $('park').classList.toggle('hide', !truck.parked);
  $('god').classList.toggle('hide', !G.god);
  const meter = (id, v, max, txt) => { const el = $(id); el.querySelector('i').style.width = clamp(v / max * 100, 0, 100) + '%'; el.querySelector('span').textContent = txt; el.classList.toggle('low', v / max < 0.18); };
  meter('mfuel', G.fuel, G.tank, Math.round(G.fuel) + ' L'); meter('mwater', G.water, 100, Math.round(G.water) + '%'); meter('mcond', G.cond, 100, Math.round(G.cond) + '%');
  meter('mfood', G.food, 100, Math.round(G.food) + '%'); meter('mhealth', G.health, 100, Math.round(G.health) + '%');
  // the truck's meters show in the cab; outside only while you look at it with a jerry can (fuel) or a wrench (structure)
  $('mfuel').classList.toggle('hide', FOOT.on && !(AIM.it && AIM.it.showFuel)); $('mcond').classList.toggle('hide', FOOT.on && !(AIM.it && AIM.it.showCond));
  $('mhealth').classList.toggle('hide', G.health > 99.5);
  if (INV.dirty || frameN % 20 === 0) drawHotbar();
  const hh = Math.floor(G.time), mm = Math.floor((G.time - hh) * 60);
  $('clock').innerHTML = `<b>${((hh + 11) % 12 + 1)}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'am' : 'pm'}</b>Day ${G.day} · ${G.weather.kind}`;
  $('odo').innerHTML = `<b>${fmtDist(G.odo)}</b> driven<br><b>${G.states.size}</b> ${G.states.size === 1 ? 'state' : 'states'} crossed`;
  const FP = focus(), wx = wxOf(FP.x), wy = wyOf(FP.z);
  regionT -= 0.12;
  if (regionT <= 0) {
    regionT = 1.0;
    region = C.regionAt(wx, wy);
    if (region.state && !region.state.includes(',')) {
      if (region.state !== G.lastState) { if (G.lastState) toast('Welcome to ' + region.state, 'big', 4200); G.lastState = region.state; G.states.add(region.state); }
    }
    const p = C.placeNear(wx, wy);
    if (p) {
      const d = Math.hypot(p.x - wx, p.y - wy);
      const st = p.state || region.abbr || '';
      $('place').textContent = (d < p.r ? '' : (d < 3000 ? 'Near ' : fmtDist(d) + ' from ')) + p.name + (st ? ', ' + st : '');
      if (d < p.r && G.lastTown !== p.name) { G.lastTown = p.name; if (G.odo > 50) toast(p.name + (p.ham ? '' : ' · pop. ' + p.pop.toLocaleString() + ' (before)'), '', 3500); }
    }
    $('elev').textContent = '· ' + fmtElev(FP.y) + ' · ' + region.biome;
  }
  const rd = C.roadAt(wx, wy, 22);
  const [cls, txt] = rd ? shieldFor(rd.name, rd.cls) : ['sh3', 'OFF ROAD'];
  if (cls + txt !== lastShield) { lastShield = cls + txt; const s = $('shield'); s.className = 'shield ' + cls; s.textContent = txt; }
  truck.axes();
  const gb = Math.atan2(truck.fwd.x, -truck.fwd.z);
  const bearing = ((gb + (region.conv || 0)) * 180 / Math.PI + 360) % 360;
  let wpB = null;
  if (G.waypoint) { const [tx, ty] = G.waypoint; wpB = ((Math.atan2(tx - wx, ty - wy) + (region.conv || 0)) * 180 / Math.PI + 360) % 360; }
  let rB = null; const rv = vehicles.find(v => v.ai && !v.dead);
  if (rv) rB = ((Math.atan2(wxOf(rv.pos.x) - wx, wyOf(rv.pos.z) - wy) + (region.conv || 0)) * 180 / Math.PI + 360) % 360;
  drawCompass(bearing, wpB, rB);
}

/* ---------------- atlas (map) ----------------
   Web Mercator, like every web map, so one view can show our own relief tiles (rendered by
   the fetcher from Terrarium elevation + OSM vector tiles at the same z/x/y) or standard
   raster tiles (roads, topo, satellite). mapView: centre in Mercator units (0..1 across the
   world) and a fractional zoom z (256 * 2^z CSS px across the world). */
const mapC = $('mapc'), mctx = mapC.getContext('2d');
let atlasImg = null, atlasM = null;
const GRID = { lon0: -125, lon1: -66.5, lat0: 24, lat1: 50 };
/* The baked atlas (data/atlas.jpg, also the title screen) and the climate tint use a lon/lat
   grid: square pixels of ATLAS_D degrees, ATLAS_W x ATLAS_H of them, edges at GRID.lon0 /
   GRID.lat1. Normalised (u, v) are fractions of ATLAS_W / ATLAS_H (title screen clicks). */
const ATLAS_W = 2400, ATLAS_H = 1067;
const ATLAS_D = (GRID.lon1 - GRID.lon0) / ATLAS_W;   // degrees per atlas pixel
const llToN = (lon, lat) => [(lon - GRID.lon0) / (ATLAS_D * ATLAS_W), (GRID.lat1 - lat) / (ATLAS_D * ATLAS_H)];
const nToLL = (u, v) => [GRID.lon0 + u * ATLAS_D * ATLAS_W, GRID.lat1 - v * ATLAS_D * ATLAS_H];
const LLB = [0, 0, 0];
function worldToN(wx, wy) { C.inv(wx, wy, LLB); return llToN(LLB[0], LLB[1]); }
const MDEG = Math.PI / 180;
const mercX = (lon) => (lon + 180) / 360;
const mercY = (lat) => 0.5 - Math.log(Math.tan(Math.PI / 4 + lat * MDEG / 2)) / (2 * Math.PI);
const lonOfM = (x) => x * 360 - 180;
const latOfM = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / MDEG;
function worldToM(wx, wy, out = [0, 0]) { C.inv(wx, wy, LLB); out[0] = mercX(LLB[0]); out[1] = mercY(LLB[1]); return out; }
const mapView = { mx: mercX(-96), my: mercY(38.5), z: 4.6 };
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const MAP_STYLES = {
  atlas: { name: 'Atlas', own: true, max: 14, attr: 'Relief: Terrain Tiles (Mapzen, USGS 3DEP) · water and roads © OpenStreetMap contributors, OpenFreeMap' },
  roads: { name: 'Roads', max: 19, url: (z, x, y) => `${ESRI}World_Street_Map/MapServer/tile/${z}/${y}/${x}`, attr: 'Esri, HERE, Garmin, USGS, EPA, NPS, © OpenStreetMap contributors' },
  topo: { name: 'Topo', max: 18, url: (z, x, y) => `${ESRI}World_Topo_Map/MapServer/tile/${z}/${y}/${x}`, attr: 'Esri, USGS, NPS, HERE, Garmin, FAO, NOAA' },
  sat: { name: 'Satellite', max: 18, labels: true, url: (z, x, y) => `${ESRI}World_Imagery/MapServer/tile/${z}/${y}/${x}`, attr: 'Imagery: Esri, Maxar, Earthstar Geographics, USDA, USGS' },
  satRoads: { overlay: true, max: 18, url: (z, x, y) => `${ESRI}Reference/World_Transportation/MapServer/tile/${z}/${y}/${x}` },
  satPlaces: { overlay: true, max: 18, url: (z, x, y) => `${ESRI}Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}` },
};
if (!MAP_STYLES[SET.mapStyle] || MAP_STYLES[SET.mapStyle].overlay) SET.mapStyle = 'atlas';
if (SET.mapLabels == null) SET.mapLabels = 1;
const mapMaxZ = () => SET.mapStyle === 'atlas' && !(LV.on && LV.f) ? 8.5 : 18.5;   // offline: the built-in atlas is ~3.7 km a pixel
const MAP_MINZ = 3;
/* Tiles: key style/z/x/y -> { b: image or bitmap once loaded, loading, fail }. Raster tiles load as
   <img> (at most 16 at once, off-screen ones are cancelled); own tiles come from the fetcher worker,
   which drops queued tiles the view no longer needs ('mapwant'). New tiles are only requested once
   the view has been still for a moment, so a fast pan or zoom does not queue every level it passes. */
const MT = { tiles: new Map(), tint: false, raf: 0, loads: 0, moveT: 0, settleTO: 0, trail: null, trailN: -1, places: null };
const mapRedraw = () => { if (!MT.raf) MT.raf = requestAnimationFrame(() => { MT.raf = 0; drawMap(); }); };
const mapMoved = () => { MT.moveT = performance.now(); mapRedraw(); };
function mapTint() {   // climate colours without shading or roads, same palette as tools/bake.py
  const w = 1170, h = 520, d = (GRID.lon1 - GRID.lon0) / w, px = new Uint8ClampedArray(w * h * 4), o = [0, 0, 0];
  const pal = C.meta.climCodes.map((c) => c.startsWith('BW') ? [196, 160, 112] : c.startsWith('BS') ? [170, 150, 100] : c.startsWith('Cs') ? [140, 140, 90]
    : c.startsWith('C') ? [96, 118, 70] : ['Dfc', 'Dsc', 'Dwc', 'Dsb'].includes(c) ? [78, 98, 72] : c.startsWith('D') ? [110, 120, 78] : c.startsWith('E') ? [150, 150, 140]
    : c.startsWith('A') ? [80, 110, 70] : [120, 120, 100]);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    C.mapBase(GRID.lon0 + (i + 0.5) * d, GRID.lat1 - (j + 0.5) * d, o);
    const c = pal[o[0]] || [120, 120, 100], q = (j * w + i) * 4;
    px[q] = c[0]; px[q + 1] = c[1]; px[q + 2] = c[2]; px[q + 3] = o[1] > 0.5 || o[2] > 0.45 ? 255 : 0;
  }
  // soften the climate grid's stair steps (separable box blur, 3 passes, rgb only)
  const tmp = new Float32Array(w * h);
  for (let ch = 0; ch < 3; ch++) for (let pass = 0; pass < 3; pass++) for (const horiz of [true, false]) {
    const R = 3, n = horiz ? w : h, m = horiz ? h : w;
    for (let b = 0; b < m; b++) { let acc = 0, cnt = 0; const at = (a) => ((horiz ? b * w + a : a * w + b) * 4 + ch);
      for (let a = -R; a < n + R; a++) { if (a + R < n) { acc += px[at(a + R)]; cnt++; } if (a - R - 1 >= 0) { acc -= px[at(a - R - 1)]; cnt--; } if (a >= 0 && a < n) tmp[horiz ? b * w + a : a * w + b] = acc / cnt; } }
    for (let q = 0; q < w * h; q++) px[q * 4 + ch] = tmp[q];
  }
  LV.f.postMessage({ type: 'tint', tint: { w, h, lon0: GRID.lon0, lat1: GRID.lat1, d, px } }, [px.buffer]);
}
/* the baked atlas warped once into Mercator (only rows move: longitude is linear in both).
   tools/bake.py samples atlas.jpg with pixel centres from edge to edge of GRID. */
function bakeAtlasM() {
  const iw = atlasImg.width, ih = atlasImg.height, dl = (GRID.lon1 - GRID.lon0) / (iw - 1), da = (GRID.lat1 - GRID.lat0) / (ih - 1);
  const lonL = GRID.lon0 - dl / 2, lonR = GRID.lon1 + dl / 2, latT = GRID.lat1 + da / 2, latB = GRID.lat0 - da / 2;
  const x0 = mercX(lonL), x1 = mercX(lonR), y0 = mercY(latT), y1 = mercY(latB);
  const H = Math.round(iw * (y1 - y0) / (x1 - x0)), cv = document.createElement('canvas'); cv.width = iw; cv.height = H;
  const g = cv.getContext('2d');
  for (let r = 0; r < H; r++) {
    const lat = latOfM(y0 + (r + 0.5) / H * (y1 - y0)), sy = clamp((latT - lat) / (latT - latB) * ih, 0, ih - 1);
    g.drawImage(atlasImg, 0, Math.floor(sy), iw, 1, 0, r, iw, 1);
  }
  atlasM = { cv, x0, x1, y0, y1 };
}
function onMapTile(m) {
  const e = MT.tiles.get(m.key);
  if (!e || !e.loading) { if (m.bmp) m.bmp.close(); return; }
  e.loading = false;
  if (m.dropped) { MT.tiles.delete(m.key); return; }
  if (m.bmp) e.b = m.bmp;
  else { e.fail = true; setTimeout(() => { if (MT.tiles.get(m.key) === e) MT.tiles.delete(m.key); }, 30000); }   // retry failed tiles later
  if (!$('map').classList.contains('hide')) mapRedraw();
}
function dropTile(k, e) {
  if (e.img) { e.img.onload = e.img.onerror = null; if (e.loading) { e.img.src = ''; MT.loads--; } }
  else if (e.b && e.b.close) e.b.close();
  MT.tiles.delete(k);
}
function requestTile(st, key, z, x, y, pri, hd) {
  const S = MAP_STYLES[st], e = { loading: true };
  MT.tiles.set(key, e);
  if (S.own) { LV.f.postMessage({ type: 'maptile', key, z, x, y, pri }); return; }
  const img = new Image(); e.img = img; img.decoding = 'async'; MT.loads++;
  img.onload = () => { e.loading = false; e.b = img; MT.loads--; mapRedraw(); };
  img.onerror = () => { e.loading = false; e.fail = true; MT.loads--; setTimeout(() => { if (MT.tiles.get(key) === e) MT.tiles.delete(key); }, 30000); mapRedraw(); };
  img.src = S.url(z, x, y, hd);
}
// one tile layer: loaded tiles, else the nearest loaded ancestor (or children) as a stand-in
function drawTileLayer(c, st, V, want) {
  const S = MAP_STYLES[st], hd = S.hd && V.dpr > 1.2;
  const Z = clamp(Math.round(mapView.z + (V.dpr > 1.2 && !S.hd && !S.own ? 0.35 : 0)), 0, S.max);
  const n = 2 ** Z, ts = V.s / n;
  const x0 = Math.max(0, Math.floor(-V.ox / ts)), x1 = Math.min(n - 1, Math.floor((V.W - V.ox) / ts));
  const y0 = Math.max(0, Math.floor(-V.oy / ts)), y1 = Math.min(n - 1, Math.floor((V.H - V.oy) / ts));
  const cx = (V.W / 2 - V.ox) / ts, cy = (V.H / 2 - V.oy) / ts, pre = st + (hd ? '@' : '/');
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (S.own && !inAtlas(x, y, Z)) continue;
    const key = pre + Z + '/' + x + '/' + y, dx = V.ox + x * ts, dy = V.oy + y * ts;
    const e = MT.tiles.get(key);
    if (e && e.b) { MT.tiles.delete(key); MT.tiles.set(key, e); c.drawImage(e.b, dx, dy, ts + 0.5, ts + 0.5); continue; }
    if (!e) want.push({ st, key, Z, x, y, hd, d: Math.hypot(x + 0.5 - cx, y + 0.5 - cy) });
    else want.push({ key, keep: true });
    let done = false;
    for (let k = 1; k <= 8 && Z - k >= 0 && !done; k++) {
      const f = 2 ** k, pe = MT.tiles.get(pre + (Z - k) + '/' + Math.floor(x / f) + '/' + Math.floor(y / f));
      if (pe && pe.b) { const sz = (pe.b.naturalWidth || pe.b.width) / f; c.drawImage(pe.b, (x % f) * sz, (y % f) * sz, sz, sz, dx, dy, ts + 0.5, ts + 0.5); done = true; }
    }
    if (!done && Z < S.max) for (let q = 0; q < 4; q++) {
      const ce = MT.tiles.get(pre + (Z + 1) + '/' + (x * 2 + (q & 1)) + '/' + (y * 2 + (q >> 1)));
      if (ce && ce.b) c.drawImage(ce.b, dx + (q & 1) * ts / 2, dy + (q >> 1) * ts / 2, ts / 2 + 0.5, ts / 2 + 0.5);
    }
  }
}
// own tiles only over the lower 48 (the climate tint stops at the grid)
function inAtlas(x, y, z) {
  const n = 2 ** z, lonA = lonOfM(x / n), lonB = lonOfM((x + 1) / n), latA = latOfM(y / n), latB = latOfM((y + 1) / n);
  return lonB > GRID.lon0 && lonA < GRID.lon1 && latA > GRID.lat0 && latB < GRID.lat1;
}
function issueTiles(want) {
  const keep = new Set(want.map(w => w.key));
  // cancel what the view no longer shows
  for (const [k, e] of MT.tiles) if (e.loading && !keep.has(k)) { if (e.img) dropTile(k, e); else MT.tiles.delete(k); }
  if (LV.on && LV.f) LV.f.postMessage({ type: 'mapwant', keys: [...keep] });
  const settled = performance.now() - MT.moveT > 140;
  if (!settled) { clearTimeout(MT.settleTO); MT.settleTO = setTimeout(mapRedraw, 160); return; }
  const fresh = want.filter(w => !w.keep).sort((a, b) => a.d - b.d);
  let own = 0; for (const e of MT.tiles.values()) if (e.loading && !e.img) own++;
  for (const w of fresh) {
    const S = MAP_STYLES[w.st];
    if (S.own) { if (!(LV.on && LV.f) || own >= 24) continue; own++; }
    else if (MT.loads >= 16) continue;
    requestTile(w.st, w.key, w.Z, w.x, w.y, -3 + w.d * 0.01, w.hd);
  }
  // keep the cache bounded (oldest first, never what is on screen or loading)
  if (MT.tiles.size > 600) for (const [k, e] of MT.tiles) { if (MT.tiles.size <= 500) break; if (!e.loading && !keep.has(k)) dropTile(k, e); }
}
let bakedMapLines = null;
function drawBakedRoads(V, c) {   // offline: crisp vector highways over the atlas
  if (!bakedMapLines) bakedMapLines = C.lines.filter(l => l.kind === 0).map(l => { const a = new Float64Array(l.n * 2), m = [0, 0]; for (let i = 0; i < l.n; i++) { worldToM(l.px[i], l.py[i], m); a[i * 2] = m[0]; a[i * 2 + 1] = m[1]; } return { cls: l.cls, a }; });
  const k = clamp((mapView.z - 5) / 2, 0.8, 2);
  for (const cls of [2, 1, 0]) {
    c.strokeStyle = ['#e8a33a', '#e8c27a', '#d8ccb0'][cls]; c.lineWidth = [2.6, 1.8, 1.2][cls] * k * V.dpr; c.beginPath();
    for (const l of bakedMapLines) { if (l.cls !== cls) continue; const a = l.a; c.moveTo(V.ox + a[0] * V.s, V.oy + a[1] * V.s); for (let i = 2; i < a.length; i += 2) c.lineTo(V.ox + a[i] * V.s, V.oy + a[i + 1] * V.s); }
    c.stroke();
  }
}
function mapXform() {
  const dpr = Math.min(2, window.devicePixelRatio || 1), W = mapC.width, H = mapC.height, s = 256 * 2 ** mapView.z * dpr;
  return { dpr, W, H, s, ox: W / 2 - mapView.mx * s, oy: H / 2 - mapView.my * s };
}
function drawMap() {
  if (!atlasImg) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.round(mapC.clientWidth * dpr), ch = Math.round(mapC.clientHeight * dpr);
  if (mapC.width !== cw || mapC.height !== ch) { mapC.width = cw; mapC.height = ch; }
  if (!atlasM) bakeAtlasM();
  const V = mapXform(), c = mctx, st = SET.mapStyle, own = LV.on && LV.f;
  c.fillStyle = '#0d0f10'; c.fillRect(0, 0, V.W, V.H);
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
  c.drawImage(atlasM.cv, V.ox + atlasM.x0 * V.s, V.oy + atlasM.y0 * V.s, (atlasM.x1 - atlasM.x0) * V.s, (atlasM.y1 - atlasM.y0) * V.s);
  const want = [];
  if (st === 'atlas') {
    if (own && mapView.z > 5.6) { if (!MT.tint) { MT.tint = true; mapTint(); } drawTileLayer(c, 'atlas', V, want); }
    else if (!own && mapView.z > 5.5) drawBakedRoads(V, c);
  } else {
    drawTileLayer(c, st, V, want);
    if (st === 'sat' && SET.mapLabels) { drawTileLayer(c, 'satRoads', V, want); drawTileLayer(c, 'satPlaces', V, want); }
  }
  issueTiles(want);
  const P = (m) => [V.ox + m[0] * V.s, V.oy + m[1] * V.s];
  // trail (projected once, then extended)
  if (MT.trailN > G.trail.length || !MT.trail) { MT.trail = []; MT.trailN = 0; }
  for (; MT.trailN < G.trail.length; MT.trailN++) MT.trail.push(worldToM(G.trail[MT.trailN][0], G.trail[MT.trailN][1]));
  if (MT.trail.length > 1) {
    c.strokeStyle = 'rgba(232,163,58,.95)'; c.lineWidth = 2.5 * dpr; c.lineJoin = 'round'; c.beginPath();
    let prev = null;
    for (const m of MT.trail) { const p = P(m); if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 60 * dpr) c.moveTo(p[0], p[1]); else c.lineTo(p[0], p[1]); prev = p; }
    c.stroke();
  }
  // town labels: our own style only (the other maps carry their own)
  if (st === 'atlas') {
    if (!MT.places) MT.places = C.places.map(p => ({ p, m: worldToM(p.x, p.y) }));
    c.textAlign = 'left'; c.font = `${600} ${12 * dpr}px Overpass, sans-serif`; c.lineWidth = 3 * dpr; c.strokeStyle = 'rgba(0,0,0,.7)';
    const z = mapView.z, minPop = z < 5 ? 600000 : z < 6 ? 150000 : z < 7 ? 30000 : z < 9.5 ? 2000 : 0;
    for (const { p, m } of MT.places) {
      if (p.pop < minPop) continue;
      const q = P(m);
      if (q[0] < -50 || q[1] < -50 || q[0] > V.W + 50 || q[1] > V.H + 50) continue;
      c.fillStyle = 'rgba(15,17,19,.85)'; c.beginPath(); c.arc(q[0], q[1], 3 * dpr, 0, 7); c.fill();
      c.fillStyle = '#efe6d6'; c.strokeText(p.name, q[0] + 6 * dpr, q[1] + 4 * dpr); c.fillText(p.name, q[0] + 6 * dpr, q[1] + 4 * dpr);
    }
  }
  if (G.waypoint) {
    const q = P(worldToM(G.waypoint[0], G.waypoint[1]));
    for (const [col, w] of [['rgba(0,0,0,.55)', 5.5], ['#e8a33a', 3]]) {
      c.strokeStyle = col; c.lineWidth = w * dpr; c.beginPath(); c.arc(q[0], q[1], 9 * dpr, 0, 7); c.stroke();
      c.beginPath(); c.moveTo(q[0], q[1] - 16 * dpr); c.lineTo(q[0], q[1] + 16 * dpr); c.moveTo(q[0] - 16 * dpr, q[1]); c.lineTo(q[0] + 16 * dpr, q[1]); c.stroke();
    }
  }
  if (G.state === 'drive' || G.state === 'map') {
    const wx = wxOf(focus().x), wy = wyOf(focus().z), q = P(worldToM(wx, wy));
    truck.axes(); const a = Math.atan2(truck.fwd.x, -truck.fwd.z) + (region.conv || 0);
    c.save(); c.translate(q[0], q[1]); c.rotate(a); c.fillStyle = '#fff'; c.strokeStyle = '#111'; c.lineWidth = 2 * dpr;
    c.beginPath(); c.moveTo(0, -11 * dpr); c.lineTo(7 * dpr, 8 * dpr); c.lineTo(0, 4 * dpr); c.lineTo(-7 * dpr, 8 * dpr); c.closePath(); c.fill(); c.stroke(); c.restore();
    let info = `You are near <b>${$('place').textContent}</b>. ${region.biome}, climate ${region.clim}.`;
    if (G.waypoint) info += ` Waypoint ${fmtDist(Math.hypot(G.waypoint[0] - wx, G.waypoint[1] - wy))} away in a straight line.`;
    if ($('mapinfo').dataset.info !== info) { $('mapinfo').dataset.info = info; $('mapinfo').innerHTML = info; }
  }
  $('mattr').textContent = (MAP_STYLES[st].attr || '');
}
// screen (CSS px relative to the canvas) <-> Mercator
function mapAt(px, py) { const s = 256 * 2 ** mapView.z; return [mapView.mx + (px - mapC.clientWidth / 2) / s, mapView.my + (py - mapC.clientHeight / 2) / s]; }
function mapZoomTo(nz, px, py) {   // keep the point under (px, py) fixed
  nz = clamp(nz, MAP_MINZ, mapMaxZ());
  if (px == null) { px = mapC.clientWidth / 2; py = mapC.clientHeight / 2; }
  const m = mapAt(px, py), s = 256 * 2 ** nz;
  mapView.mx = m[0] - (px - mapC.clientWidth / 2) / s; mapView.my = m[1] - (py - mapC.clientHeight / 2) / s; mapView.z = nz;
  mapMoved();
}
let zoomAnim = 0;
function mapZoomBy(d) {   // buttons and keys: a short eased step
  const z0 = mapView.z, z1 = clamp(Math.round((z0 + d) * 2) / 2, MAP_MINZ, mapMaxZ()), t0 = performance.now();
  cancelAnimationFrame(zoomAnim);
  const step = (now) => { const t = Math.min(1, (now - t0) / 200), e = t * (2 - t); mapZoomTo(z0 + (z1 - z0) * e); if (t < 1) zoomAnim = requestAnimationFrame(step); };
  zoomAnim = requestAnimationFrame(step);
}
function mapCenter(mx, my, z) { mapView.mx = mx; mapView.my = my; if (z != null) mapView.z = clamp(z, MAP_MINZ, mapMaxZ()); mapMoved(); }
function setWaypointLL(lon, lat) { G.waypoint = C.fwd(lon, lat); mapRedraw(); }
// pointer input: drag pans (mouse, pen, one finger), two fingers pinch; a click without a drag sets the waypoint
const mapPtrs = new Map(); let mapDrag = null, mapPinch = null;
const relXY = (e) => { const r = mapC.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
mapC.addEventListener('pointerdown', (e) => {
  mapC.setPointerCapture(e.pointerId); mapPtrs.set(e.pointerId, relXY(e));
  if (mapPtrs.size === 1) mapDrag = { p: relXY(e), mx: mapView.mx, my: mapView.my, moved: false };
  else if (mapPtrs.size === 2) { const [a, b] = [...mapPtrs.values()]; mapPinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: mapView.z }; if (mapDrag) mapDrag.moved = true; }
});
mapC.addEventListener('pointermove', (e) => {
  const p = relXY(e);
  const m = mapAt(p[0], p[1]); $('mcur').textContent = `${latOfM(m[1]).toFixed(5)}, ${lonOfM(m[0]).toFixed(5)}`;
  if (!mapPtrs.has(e.pointerId)) return;
  mapPtrs.set(e.pointerId, p);
  if (mapPinch && mapPtrs.size >= 2) {
    const [a, b] = [...mapPtrs.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    mapZoomTo(mapPinch.z + Math.log2(d / Math.max(1, mapPinch.d)), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); return;
  }
  if (!mapDrag) return;
  const dx = p[0] - mapDrag.p[0], dy = p[1] - mapDrag.p[1];
  if (Math.abs(dx) + Math.abs(dy) > 4) mapDrag.moved = true;
  const s = 256 * 2 ** mapView.z; mapView.mx = mapDrag.mx - dx / s; mapView.my = mapDrag.my - dy / s; mapMoved();
});
const mapUp = (e) => {
  if (!mapPtrs.has(e.pointerId)) return;
  mapPtrs.delete(e.pointerId);
  if (mapPtrs.size < 2) mapPinch = null;
  if (mapPtrs.size > 0) { const p = [...mapPtrs.values()][0]; mapDrag = { p, mx: mapView.mx, my: mapView.my, moved: true }; return; }
  const d = mapDrag; mapDrag = null;
  if (!d || d.moved || e.type === 'pointercancel' || $('map').classList.contains('hide')) return;
  const p = relXY(e), m = mapAt(p[0], p[1]); setWaypointLL(lonOfM(m[0]), latOfM(m[1]));
};
mapC.addEventListener('pointerup', mapUp); mapC.addEventListener('pointercancel', mapUp);
mapC.addEventListener('wheel', (e) => {   // smooth for trackpads (pinch arrives as ctrl+wheel), steps for mouse wheels
  e.preventDefault();
  const px = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
  const dz = clamp(-e.deltaY * px * (e.ctrlKey ? 0.012 : 0.003), -1, 1);
  const p = relXY(e); mapZoomTo(mapView.z + dz, p[0], p[1]);
}, { passive: false });
$('mzin').onclick = () => mapZoomBy(1);
$('mzout').onclick = () => mapZoomBy(-1);
$('mme').onclick = () => { const m = worldToM(wxOf(focus().x), wyOf(focus().z)); mapCenter(m[0], m[1], Math.max(mapView.z, 10)); };
// map styles
function setMapStyle(st) {
  SET.mapStyle = st; store.set('settings', SET);
  for (const b of $('mstyles').querySelectorAll('[data-st]')) b.classList.toggle('on', b.dataset.st === st);
  $('mlabels').classList.toggle('hide', !MAP_STYLES[st].labels);
  if (mapView.z > mapMaxZ()) mapView.z = mapMaxZ();
  mapRedraw();
}
$('mstyles').innerHTML = Object.entries(MAP_STYLES).filter(([, S]) => !S.overlay).map(([k, S]) => `<button class="mst" data-st="${k}">${S.name}</button>`).join('') + '<button class="mst" id="mlabels">Labels</button>';
$('mstyles').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'mlabels') { SET.mapLabels = SET.mapLabels ? 0 : 1; store.set('settings', SET); b.classList.toggle('on', !!SET.mapLabels); mapRedraw(); return; }
  setMapStyle(b.dataset.st);
};
$('mlabels').classList.toggle('on', !!SET.mapLabels);
setMapStyle(SET.mapStyle);
/* coordinates box: "36.998, -110.098", "36°59'53"N 110°5'54"W", "N36 59.9 W110 5.9", "-110.1 37"
   (a longitude first is spotted by its range), or a town name from the built-in places. */
function parseCoords(str) {
  const s = str.trim().toUpperCase().replace(/[°º˚]/g, ' ').replace(/[′’']/g, ' ').replace(/[″"]/g, ' ');
  let parts;
  if (s.includes(',')) parts = s.split(',');
  else if (/[NSEW]/.test(s)) parts = s.match(/[NSEW]?\s*[-+]?\d[\d.\s]*[NSEW]?/g);
  else { const n = s.match(/[-+]?\d+(\.\d+)?/g) || []; const h = n.length / 2; parts = n.length % 2 === 0 && n.length >= 2 ? [n.slice(0, h).join(' '), n.slice(h).join(' ')] : null; }
  if (!parts || parts.length !== 2) return null;
  const one = (t) => {
    const hemi = (t.match(/[NSEW]/) || [''])[0], n = (t.match(/[-+]?\d+(\.\d+)?/g) || []).map(Number);
    if (!n.length || n.length > 3) return null;
    let v = Math.abs(n[0]) + (n[1] || 0) / 60 + (n[2] || 0) / 3600;
    if (n[0] < 0 || /^\s*-/.test(t) || hemi === 'S' || hemi === 'W') v = -v;
    return { v, hemi };
  };
  const a = one(parts[0]), b = one(parts[1]);
  if (!a || !b) return null;
  let lat = a.v, lon = b.v;
  if (a.hemi === 'E' || a.hemi === 'W' || b.hemi === 'N' || b.hemi === 'S') [lat, lon] = [b.v, a.v];
  else if (!a.hemi && !b.hemi && Math.abs(lat) > 90) [lat, lon] = [lon, lat];
  else if (!a.hemi && !b.hemi && lat < -60 && lon > 15 && lon < 55) [lat, lon] = [lon, lat];   // "-110, 37"
  if (lon > 60 && lon < 130 && !(a.hemi === 'E' || b.hemi === 'E')) lon = -lon;                 // US longitudes typed without the minus
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
}
function gotoCoords() {
  const raw = $('mcoord').value; if (!raw.trim()) return;
  let ll = parseCoords(raw), label = null;
  if (!ll) {   // a town?
    const q = raw.trim().toLowerCase().split(',')[0];
    const hit = C.places.filter(p => p.name.toLowerCase().startsWith(q)).sort((a, b) => (a.name.toLowerCase() === q ? -1e12 : 0) - (b.name.toLowerCase() === q ? -1e12 : 0) + b.pop - a.pop)[0];
    if (hit) { C.inv(hit.x, hit.y, LLB); ll = [LLB[0], LLB[1]]; label = hit.name + (hit.state ? ', ' + hit.state : ''); }
  }
  if (!ll) { toast('Could not read that. Try 36.998, -110.098 or a town name', 'warn', 3500); return; }
  const [lon, lat] = ll;
  if (lon < GRID.lon0 || lon > GRID.lon1 || lat < GRID.lat0 || lat > GRID.lat1) { toast(`${lat.toFixed(4)}, ${lon.toFixed(4)} is outside the map (the lower 48)`, 'warn', 3500); return; }
  setWaypointLL(lon, lat); mapCenter(mercX(lon), mercY(lat), Math.max(mapView.z, 11));
  $('mcoord').blur();
  toast('Waypoint set: ' + (label || `${lat.toFixed(5)}, ${lon.toFixed(5)}`), '', 2200);
}
$('mgo').addEventListener('submit', (e) => { e.preventDefault(); gotoCoords(); });
new ResizeObserver(() => { if (!$('map').classList.contains('hide')) mapRedraw(); }).observe(mapC);
function openMap(open) {
  if (open) unlockPointer();
  if (open) {
    G.state = 'map'; $('map').classList.remove('hide');
    const m = worldToM(wxOf(focus().x), wyOf(focus().z)); mapView.mx = m[0]; mapView.my = m[1]; mapView.z = clamp(Math.max(mapView.z, 9), MAP_MINZ, mapMaxZ());
    mapMoved();
  } else { G.state = 'drive'; $('map').classList.add('hide'); if (document.activeElement && $('map').contains(document.activeElement)) document.activeElement.blur(); }
}
$('mclose').onclick = () => openMap(false);
$('mclear').onclick = () => { G.waypoint = null; mapRedraw(); };
$('mdrop').onclick = () => { if (!G.waypoint) { toast('Set a waypoint first'); return; } openMap(false); startAt(G.waypoint[0], G.waypoint[1], false, undefined, undefined, true); };
$('mdropx').onclick = () => { if (!G.waypoint) { toast('Set a waypoint first'); return; } openMap(false); startAt(G.waypoint[0], G.waypoint[1], false, undefined, undefined, false, true); };

/* ---------------- start / spawn ---------------- */
const STARTS = [
  ['US 50', 'sh1', '50', 'The Loneliest Road', 'Basin and range, central Nevada', -117.07, 39.49],
  ['I-70', 'sh0', '70', 'Rocky Mountain high country', 'Vail Pass, Colorado', -106.22, 39.53],
  ['I-40', 'sh0', '40', 'Old Route 66 country', 'West of Flagstaff, Arizona', -112.4, 35.25],
  ['US 89', 'sh1', '89', 'Canyon country', 'Near Page, Arizona', -111.55, 36.85],
  ['SR 190', 'sh2', '190', 'Death Valley', 'Below sea level, California', -116.95, 36.45],
  ['US 101', 'sh1', '101', 'Pacific coast', 'Oregon coast', -124.05, 44.6],
  ['I-90', 'sh0', '90', 'Big Sky', 'Bozeman Pass, Montana', -110.75, 45.67],
  ['I-80', 'sh0', '80', 'Great Plains', 'Platte valley, Nebraska', -100.0, 40.9],
  ['I-40', 'sh0', '40', 'Blue Ridge in autumn', 'West of Asheville, North Carolina', -82.85, 35.6],
  ['US 1', 'sh1', '1', 'Overseas Highway', 'Florida Keys', -81.0, 24.75],
];
function nearestRoadPoint(wx, wy, baked, maxR, anyCls) {
  for (const R of [800, 4000, 15000, 40000]) {
    if (maxR && R > maxR) break;
    const seg = C.gather(wx - 1, wy - 1, wx + 1, wy + 1, R, 0, 1, baked);
    let k = -1;
    if (baked || !LV.on || anyCls) k = C.nearestSeg(seg, wx, wy, R);
    else { // live: prefer real highways over side streets and tracks
      let best = 1e9;
      for (let q = 0; q < seg.n; q++) {
        const cls = seg.cls[q];
        const ax = seg.ax[q], ay = seg.ay[q], ex = seg.bx[q] - ax, ey = seg.by[q] - ay, ll = ex * ex + ey * ey;
        const t = ll > 0 ? clamp(((wx - ax) * ex + (wy - ay) * ey) / ll, 0, 1) : 0;
        const d = Math.hypot(wx - ax - ex * t, wy - ay - ey * t) + (cls <= 1 || cls === 3 ? 0 : cls === 2 ? 250 : 600) + (seg.br[q] ? 150 : 0);
        if (d < best && d - (cls <= 1 || cls === 3 ? 0 : cls === 2 ? 250 : 600) - (seg.br[q] ? 150 : 0) < R) { best = d; k = q; C.NR.k = q; C.NR.t = t; C.NR.h = seg.ha[q] + (seg.hb[q] - seg.ha[q]) * t; }
      }
    }
    if (k >= 0) {
      const t = C.NR.t;
      const x = seg.ax[k] + (seg.bx[k] - seg.ax[k]) * t, y = seg.ay[k] + (seg.by[k] - seg.ay[k]) * t;
      const ex = seg.bx[k] - seg.ax[k], ey = seg.by[k] - seg.ay[k], el = Math.hypot(ex, ey) || 1;
      const cls = seg.cls[k];
      // drive on the right
      const off = cls === 0 ? 9.2 + 1.8 : cls === 4 ? 0 : 1.8;
      return { x: x + ey / el * off, y: y - ex / el * off, h: C.NR.h, yaw: Math.atan2(ey, ex) };
    }
  }
  return null;
}
let loadingWorld = false;
let startSeq = 0;
/* exact: a spot picked on the map. Live: the nearest real road of any kind to
   that spot. Otherwise: the nearest highway, then the real road there. */
// offroad: put the truck exactly at (wx, wy) on the ground, facing the way it faced before
async function startAt(wx, wy, keepState, yawOverride, hOverride, exact, offroad) {
  if (FOOT.on) { FOOT.on = false; FOOT.fly = false; unlockPointer(); }
  const resume = keepState && hOverride != null;
  const here = () => ({ x: wx, y: wy, h: C.heightAt(wx, wy), yaw: truck.fwd ? Math.atan2(-truck.fwd.z, truck.fwd.x) : 0 });
  let rp = resume ? { x: wx, y: wy, h: hOverride, yaw: yawOverride } : offroad ? here() : nearestRoadPoint(wx, wy, true);
  if (!rp && !(exact && LV.on)) { toast('No road found near there'); return; }
  if (LV.on) {
    const seq = ++startSeq, prevState = G.state;
    G.state = 'loading'; $('title').classList.remove('hide'); $('loading').classList.remove('hide');
    $('ltext').textContent = 'Fetching real elevation, roads and buildings…';
    let lp = null;
    if (offroad && !resume) {
      await livePrefetch(wx, wy, 1600);   // real elevation under the drop point
      if (seq !== startSeq) return;
      lp = here();
    }
    if (exact && !resume && !lp) {
      await livePrefetch(wx, wy, 1600);
      if (seq !== startSeq) return;
      lp = nearestRoadPoint(wx, wy, false, 4000, true);
    }
    if (!lp && rp && !resume) {
      await livePrefetch(rp.x, rp.y, 1600);
      if (seq !== startSeq) return;
      lp = nearestRoadPoint(rp.x, rp.y, false, 4000);
    }
    if (lp) rp = lp;
    if (!rp) {   // nothing within reach: back to where we were
      G.state = prevState; $('loading').classList.add('hide'); if (prevState === 'drive') $('title').classList.add('hide');
      toast('No road found near there'); return;
    }
  }
  // clear world for a long jump
  if (Math.hypot(rp.x - O.x, rp.y - O.y) > 20000) { for (const n of [...NODES.values()]) disposeNode(n); queue = []; }
  rebase(Math.round(rp.x / 1000) * 1000, Math.round(rp.y / 1000) * 1000);
  const p = toScene(rp.x, rp.y, new THREE.Vector3());
  truck.place(p.x, rp.h + 1.3, p.z, rp.yaw);
  camInit = false;
  for (let i = vehicles.length - 1; i >= 0; i--) if (vehicles[i].ai) { scene.remove(vehicles[i].mesh.group); vehicles.splice(i, 1); }
  carRoadsPos = { x: 1e12, y: 1e12 };
  region = C.regionAt(rp.x, rp.y);
  G.lastState = region.state; if (region.state && !region.state.includes(',')) G.states.add(region.state);
  if (!G.weather.lock) G.weather.kind = pickWeather(region);
  const W = WEATHERS[G.weather.kind]; Object.assign(G.weather, { fog: W.fog, dust: W.dust, cloud: W.cloud, rain: W.rain, mood: W.mood });
  loadingWorld = true; G.state = 'loading';
  $('ltext').textContent = 'Building the world around you…';
  $('title').classList.remove('hide'); $('loading').classList.remove('hide');
  lodDirty = true; lastLodPos = { x: 1e12, y: 1e12 };
}
function beginDrive() {
  loadingWorld = false; G.state = 'drive';
  $('title').classList.add('hide'); $('hud').classList.remove('off');
  const p = $('place').textContent;
  toast(region.state ? region.state + ' · ' + region.biome : 'On the road', 'big', 4200);
  carRoadsPos = { x: 1e12, y: 1e12 }; refreshCarRoads(wxOf(truck.pos.x), wyOf(truck.pos.z));
  truck.pos.y = ground(truck.pos.x, truck.pos.z, truck.pos.y).h + 1.0;
  truck.v.set(0, 0, 0);
}

/* ---------------- title screen ---------------- */
function buildTitle(save) {
  const box = $('starts'); box.innerHTML = '';
  const mk = (sh, st, a, b, fn) => { const bt = document.createElement('button'); bt.className = 'start'; bt.innerHTML = `<span class="shield ${sh}"></span><b></b><i></i>`; bt.querySelector('.shield').textContent = st; bt.querySelector('b').textContent = a; bt.querySelector('i').textContent = b; bt.onclick = fn; box.appendChild(bt); };
  if (save) mk('sh3', 'GO', 'Continue the drive', fmtDist(save.odo || 0) + ' driven so far · day ' + (save.day || 1), () => { audio.init(); restore(save); });
  for (const s of STARTS) mk(s[1], s[2], s[3], s[4], () => { audio.init(); newGame(); const [x, y] = C.fwd(s[5], s[6]); startAt(x, y); });
  mk('sh3', '?', 'Somewhere random', 'Any highway in the lower 48', () => { audio.init(); newGame(); const L = C.lines.filter(l => l.kind === 0); const l = L[Math.floor(Math.random() * L.length)]; const i = Math.floor(Math.random() * l.n); startAt(l.px[i], l.py[i]); });
}
function newGame() {
  newInventory();
  Object.assign(G, { fuel: 55, water: 85, food: 80, health: 100, cond: 100, time: 7.4, day: 1, odo: 0, states: new Set(), trail: [], waypoint: null, raiderT: 90 });
  looted = new Set(); truck.parked = false;
}
function restore(s) {
  loadInv(store.get('inv', null));
  Object.assign(G, { fuel: s.fuel, water: s.water, food: s.food ?? 80, health: s.health ?? 100, cond: s.cond, time: s.time, day: s.day, odo: s.odo, states: new Set(s.states || []), waypoint: s.wp || null });
  audio.station = s.station || 0; truck.parked = !!s.parked;
  startAt(s.wx, s.wy, true, s.yaw, s.h);
}
$('title').addEventListener('click', (e) => {
  if (G.state !== 'title' || e.target.closest('.tpanel')) return;
  const el = $('tatlas'), r = el.getBoundingClientRect();
  const iw = atlasImg.width, ih = atlasImg.height, s = Math.max(r.width / iw, r.height / ih);
  const ox = (r.width - iw * s) / 2, oy = (r.height - ih * s) / 2;
  const u = (e.clientX - r.left - ox) / (iw * s), v = (e.clientY - r.top - oy) / (ih * s);
  if (u < 0 || u > 1 || v < 0 || v > 1) return;
  const pin = $('pin'); pin.style.left = e.clientX + 'px'; pin.style.top = e.clientY + 'px'; pin.classList.remove('hide');
  audio.init(); newGame();
  const [lon, lat] = nToLL(u, v); const [x, y] = C.fwd(lon, lat); startAt(x, y, false, undefined, undefined, true);
});

/* ---------------- pause & settings ---------------- */
function setPause(p) {
  G.paused = p; $('pause').classList.toggle('hide', !p);
  if (p) unlockPointer();
  if (p) {
    $('stats').innerHTML = `<b>${fmtDist(G.odo)}</b> driven over <b>${G.day}</b> ${G.day === 1 ? 'day' : 'days'}.<br>States crossed: <b>${[...G.states].join(', ') || 'none yet'}</b>.<br>Places searched: <b>${looted.size}</b>.`;
    $('sUnits').value = SET.units; $('sQual').value = SET.qual; $('sTime').value = SET.time; $('sAssist').value = SET.assist; $('sRaid').value = SET.raid; $('sVol').value = SET.vol; $('sLive').value = SET.live; $('sRes').value = SET.dynres; $('sVegCol').value = SET.vegcol; $('sPaint').value = SET.paint;
  }
}
const applySettings = () => {
  SET.units = $('sUnits').value; SET.time = +$('sTime').value; SET.assist = +$('sAssist').value; SET.raid = +$('sRaid').value; SET.vol = +$('sVol').value;
  const q = +$('sQual').value;
  if (q !== SET.qual) {
    const aa = (SET.qual >= 1) !== (q >= 1);
    SET.qual = q; Q = QUAL[q]; DR.scale = 1; resize();
    sun.castShadow = Q.shadow > 0; sun.shadow.mapSize.set(Q.shadow || 512, Q.shadow || 512); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    postSetup(); makeSkyCube();
    // vegetation thinning applies to nodes built from now on (as before for Q.veg); the near distance at once
    lodDirty = true; lastLodPos = { x: 1e12, y: 1e12 };
    if (aa) toast('Shadow filtering changes after a reload', '', 3500);
  }
  SET.dynres = +$('sRes').value; SET.vegcol = +$('sVegCol').value;
  SET.paint = +$('sPaint').value; truckModel.setPaint(PAINTS[SET.paint] || PAINTS[0]); truckModel.setUnits(SET.units);
  cabSun.castShadow = Q.shadow > 0;
  truck.assist = !!SET.assist; if (audio.master) audio.master.gain.value = SET.vol;
  if (+$('sLive').value !== SET.live) { SET.live = +$('sLive').value; toast('Map data changes after a reload', '', 3500); }
  store.set('settings', SET);
};
$('sPaint').innerHTML = PAINTS.map((p, i) => `<option value="${i}">${p.name}</option>`).join('');
for (const id of ['sUnits', 'sQual', 'sTime', 'sAssist', 'sRaid', 'sVol', 'sLive', 'sRes', 'sVegCol', 'sPaint']) $(id).addEventListener('input', applySettings);
$('resume').onclick = () => setPause(false);
$('toTitle').onclick = () => { saveGame(); setPause(false); G.state = 'title'; $('hud').classList.add('off'); $('title').classList.remove('hide'); $('loading').classList.add('hide'); $('pin').classList.add('hide'); buildTitle(store.get('save', null)); };
$('skip').onclick = () => { G.time = 6.6; G.day++; G.water = Math.max(0, G.water - 25); setPause(false); toast('You sleep in the cab. Dawn.', '', 3500); };

/* ---------------- quick menu (G) ----------------
   Time, weather, god mode, spawning the truck and a few dev tools. The game keeps running behind it,
   so changes show at once. Picking a weather locks it until "Auto"; god mode is remembered. */
const QM = { open: false, infoT: 0 };
let fps = 60;
function qmOpen(o) {
  QM.open = o; $('qm').classList.toggle('hide', !o);
  if (o) { unlockPointer(); $('qmSpd').value = String(SET.time); $('qmGod').checked = G.god; QM.infoT = 0; qmRefresh(); }
  else if (document.activeElement && $('qm').contains(document.activeElement)) document.activeElement.blur();
}
const fmtTime = (t) => { const hh = Math.floor(t) % 24, mm = Math.floor((t - Math.floor(t)) * 60); return `${(hh + 11) % 12 + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'am' : 'pm'}`; };
function qmRefresh() {
  if (document.activeElement !== $('qmT')) $('qmT').value = G.time;
  $('qmTime').textContent = fmtTime(G.time);
  for (const b of $('qmW').children) b.classList.toggle('on', b.dataset.w === 'auto' ? !G.weather.lock : G.weather.lock && b.dataset.w === G.weather.kind);
  if ((QM.infoT -= 1 / Math.max(fps, 1)) > 0) return; QM.infoT = 0.25;
  const P = focus(), wx = wxOf(P.x), wy = wyOf(P.z); C.inv(wx, wy, LLB);
  const ft = SET.units === 'mph';
  $('qmInfo').textContent =
    `${LLB[1].toFixed(5)}, ${LLB[0].toFixed(5)}\n` +
    `elev ${Math.round(P.y * (ft ? 3.281 : 1))} ${ft ? 'ft' : 'm'} · ${region.biome || '—'}\n` +
    `${Math.round(fps)} fps · ${Math.round(DR.scale * 100)}% res · ${NODES.size} nodes\n` +
    `map tiles pending ${LV.on ? LV.pend.size : '—'} · weather ${G.weather.kind}`;
}
$('qmW').innerHTML = ['auto', ...Object.keys(WEATHERS)].map(k => `<button class="qb" data-w="${k}">${k}</button>`).join('');
$('qmW').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const W = G.weather;
  if (b.dataset.w === 'auto') { W.lock = false; W.t = 0.5 + Math.random(); toast('Weather: natural', '', 1400); return; }
  W.lock = true; W.kind = b.dataset.w;
  const T = WEATHERS[W.kind]; Object.assign(W, { fog: T.fog, dust: T.dust, cloud: T.cloud, rain: T.rain, mood: T.mood });
};
$('qmT').addEventListener('input', () => { G.time = +$('qmT').value % 24; });
$('qmT').addEventListener('change', () => $('qmT').blur());   // give the keys back to driving
for (const b of document.querySelectorAll('#qm [data-t]')) b.onclick = () => { G.time = +b.dataset.t; };
$('qmSpd').addEventListener('change', () => { SET.time = +$('qmSpd').value; store.set('settings', SET); $('qmSpd').blur(); });
$('qmGod').addEventListener('change', () => {
  G.god = $('qmGod').checked; store.set('god', G.god); $('qmGod').blur();
  if (G.god && G.cond > 0) truck.engineOn = true;
  toast(G.god ? 'God mode on: no damage, no fuel use' : 'God mode off', '', 1800);
});
function spawnTruckAt(x, z, h, yaw) {   // scene x/z, ground or road height
  truck.place(x, h + 1.3, z, yaw); truck.boost = false; camInit = false;
}
$('qmBy').onclick = () => {
  if (FOOT.on) {   // in front of the player, facing where they look
    const yaw = FOOT.yaw, fx = Math.cos(yaw), fz = -Math.sin(yaw);
    const x = FOOT.pos.x + fx * 7, z = FOOT.pos.z + fz * 7;
    spawnTruckAt(x, z, ground(x, z, FOOT.fly ? undefined : FOOT.pos.y + 1).h, yaw);
    toast('Truck brought to you', '', 1400);
  } else {         // already in it: set it down upright where it is
    truck.axes(); const yaw = Math.atan2(-truck.fwd.z, truck.fwd.x);
    spawnTruckAt(truck.pos.x, truck.pos.z, ground(truck.pos.x, truck.pos.z, truck.pos.y).h, yaw);
    toast('Truck reset here', '', 1400);
  }
};
$('qmRoad').onclick = () => {
  const P = focus(), wx = wxOf(P.x), wy = wyOf(P.z);
  let rp = LV.on ? nearestRoadPoint(wx, wy, false, 4000, true) : null;   // any real road, tracks included
  if (!rp) rp = nearestRoadPoint(wx, wy, true);
  if (!rp) { toast('No road found nearby'); return; }
  const d = Math.hypot(rp.x - wx, rp.y - wy);
  if (d > 1500 && !FOOT.on) { qmOpen(false); startAt(rp.x, rp.y, true, rp.yaw, rp.h); return; }   // far: load the world there first
  const p = toScene(rp.x, rp.y, new THREE.Vector3());
  spawnTruckAt(p.x, p.z, rp.h, rp.yaw);
  const ft = SET.units === 'mph', near = d < 1000 ? Math.round(d * (ft ? 3.281 : 1)) + (ft ? ' ft' : ' m') : fmtDist(d);
  toast(FOOT.on ? `Truck on the nearest road, ${near} away` : 'On the nearest road', '', 1800);
};
$('qmRefill').onclick = () => {   // dev: top up the meters, fill every can, jug and bottle, a few spares in the bed
  G.fuel = G.tank; G.water = 100; G.food = 100; G.health = 100; G.cond = 100; truck.engineOn = true;
  for (const c of [...INV_PLAYER(), ...INV_CAB(), ...INV_EXT()]) for (const o of I.listItems(c)) { const d = CAT.get(o.id); if (d.resource) o.res = d.resource.max; }
  for (const [id, n] of [['water_bottle', 2], ['scrap_metal', 3], ['batteries', 2]]) I.insert(CAT, INV.bags.bed, I.makeItem(CAT, id, n));
  invChanged(); toast('Topped up', '', 1200);
};
$('qmFly').onclick = () => toggleFly();
$('qmRaid').onclick = () => { if (FOOT.on) toast('Get in the truck first'); else if (!spawnRaider()) toast('Raiders need a road under the truck'); };
$('qmClear').onclick = () => { for (let i = vehicles.length - 1; i >= 0; i--) if (vehicles[i].ai) { scene.remove(vehicles[i].mesh.group); vehicles.splice(i, 1); } toast('Raiders cleared', '', 1200); };
$('qmHud').onclick = () => $('hud').classList.toggle('off');
$('qmCopy').onclick = () => {
  const P = focus(); C.inv(wxOf(P.x), wyOf(P.z), LLB);
  const t = `${LLB[1].toFixed(5)}, ${LLB[0].toFixed(5)}`;
  try { navigator.clipboard.writeText(t).then(() => toast('Copied ' + t, '', 1600), () => toast(t, '', 4000)); } catch (e) { toast(t, '', 4000); }
};
for (const b of document.querySelectorAll('#qm button')) b.addEventListener('click', () => b.blur());

/* ---------------- main loop ---------------- */
let last = performance.now(), acc = 0, saveT = 10, frameN = 0;
const FIXED = 1 / 120;
const wind = new THREE.Vector3(2, 0, 1);
function lodUpdate() {
  const P = focus(), wx = wxOf(P.x), wy = wyOf(P.z);
  if (Math.hypot(wx - lastLodPos.x, wy - lastLodPos.y) > 24 || lodDirty) {
    if (Math.hypot(wx - lastLodPos.x, wy - lastLodPos.y) > 24) { computeDesired(wx, wy); lastLodPos = { x: wx, y: wy }; liveEvict(); }
    lodDirty = false;
    const complete = refreshVisible(wx, wy);
    if (loadingWorld) {
      let need = 0, have = 0;
      for (const k of desLeaf) { need++; const n = NODES.get(k); if (n && n.ready) have++; }
      $('lbar').firstChild.style.width = (have / Math.max(1, need) * 100) + '%';
      $('ltext').textContent = `Building the world around you… ${have} / ${need} tiles` + (LV.pend.size ? ` · downloading ${LV.pend.size} map tiles` : '');
      if (complete && have >= need) beginDrive();
    }
  }
  dispatch();
}
// Dynamic resolution. Every 1.5 s look at the mean frame time while driving: below ~42 fps drop the render
// scale one step (down to DR_MIN); after 6 s of steady ~55+ fps raise it one step. A drop blocks raising
// for 30 s, so a scene that is just over budget does not bounce (each change reallocates the framebuffer).
function dynRes(raw) {
  if (!SET.dynres) { if (DR.scale !== 1) { DR.scale = 1; resize(); } return; }
  if (G.state !== 'drive' || G.paused || raw > 0.5) return; // hidden tab, loading, map: not representative
  DR.sum += raw; DR.n++;
  if (DR.sum < 1.5) return;
  const avg = DR.sum / DR.n; DR.sum = 0; DR.n = 0; DR.lock = Math.max(0, DR.lock - 1.5);
  if (avg > 1 / 42 && DR.scale > DR_MIN) { DR.scale = Math.max(DR_MIN, +(DR.scale - 0.1).toFixed(2)); DR.good = 0; DR.lock = 30; resize(); }
  else if (avg < 1 / 55 && DR.scale < 1) { if (++DR.good >= 4 && DR.lock <= 0) { DR.scale = Math.min(1, +(DR.scale + 0.1).toFixed(2)); DR.good = 0; resize(); } }
  else DR.good = 0;
}
function frame(now) {
  requestAnimationFrame(frame);
  const raw = (now - last) / 1000;
  const dt = Math.min(0.05, raw); last = now;
  dynRes(raw);
  frameN++;
  U.uTime.value += dt;
  if (INVMODE && (pressed.has('Escape') || pressed.has('Tab') || pressed.has('KeyE') || G.state !== 'drive' || G.paused)) { closeInv(); pressed.delete('Escape'); pressed.delete('Tab'); pressed.delete('KeyE'); }
  if (pressed.has('Escape') && (G.state === 'drive' || G.paused)) setPause(!G.paused);
  if (pressed.has('KeyM') && (G.state === 'drive' || G.state === 'map') && !G.paused) openMap(G.state === 'drive');
  if (G.state === 'map') { if (pressed.has('Equal') || pressed.has('NumpadAdd')) mapZoomBy(1); if (pressed.has('Minus') || pressed.has('NumpadSubtract')) mapZoomBy(-1); }
  fps = lerp(fps, 1 / Math.max(raw, 1e-3), 0.05);
  if (pressed.has('KeyG') && G.state === 'drive' && !G.paused) qmOpen(!QM.open);
  if (QM.open) { if (G.state !== 'drive' || G.paused) qmOpen(false); else qmRefresh(); }
  if (G.state === 'title') { pressed.clear(); return; }
  lodUpdate();
  if (frameN % 4 === 0) updateVegLod();
  const wx = wxOf(truck.pos.x), wy = wyOf(truck.pos.z);
  if (G.state === 'drive' && !G.paused && INVMODE) {
    // the world does not pause. Searching stops (and the screen closes) as soon as you move; in the cab you can drive.
    const moving = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].some((k) => pressed.has(k));
    if (moving && (FOOT.on || INVMODE === 'loot')) closeInv();
    else { invUI.update(dt); for (const k of [...pressed]) if (!k.startsWith('Key') || 'WASD'.indexOf(k[3]) < 0) pressed.delete(k); }
  }
  if (G.state === 'drive' && !G.paused && !INVMODE && (pressed.has('KeyE') || pressed.has('Tab'))) openInv(FOOT.on ? (extAccess() ? 'truck' : cabAccess() ? 'cab' : 'self') : 'cab');
  if (G.state === 'drive' && !G.paused && !INVMODE) for (let k = 1; k <= 5; k++) if (pressed.has('Digit' + k)) {
    const u = INV.hot.binds[k - 1], f = u != null ? I.findInst(INV_PLAYER(), u) : null;
    if (!f) toast('Hotbar slot ' + k + ' is empty (E: drag an item onto it)', '', 2000);
    else { INV.hot.hand = INV.hot.hand === u ? null : u; INV.dirty = true; toast(INV.hot.hand === u ? itemName(f.inst) + ' in hand' : 'Hands empty', '', 1200); }
  }
  if (G.state === 'drive' && !G.paused) {
    if (INV.bags) { syncMounts(); syncDrops(); truck.mass = 1750 + INV.cargo; }
    if (!FOOT.on && truck.speed > 5) for (const k of ['doorL', 'doorR', 'tailgate']) if (truckModel.doorOpen(k)) truckModel.setDoor(k, false);
    if (flashOn) {   // the flashlight runs on its batteries: about 2 game hours per set
      const f = flashlightInst();
      if (!f || !FOOT.on) flashOn = false;
      else { f.res = Math.max(0, f.res - dt * SET.time / 3600); if (frameN % 30 === 0) INV.dirty = true; if (f.res <= 0) { flashOn = false; toast('The flashlight died. Put in new batteries (E).', 'warn', 3500); } }
    }
    if (pressed.has('KeyC') && !FOOT.on) { camMode = CAMS[(CAMS.indexOf(camMode) + 1) % CAMS.length]; camYaw = 0; camPitch = 0; toast(CAM_NAME[camMode], '', 1200); }
    if (pressed.has('KeyI') && !FOOT.on) { truckModel.wash(); toast('Washer and wipers', '', 1200); }
    if (pressed.has('KeyL')) {
      if (!FOOT.on) lightsOn = !lightsOn;
      else if (flashOn) { flashOn = false; toast('Flashlight off', '', 1000); }
      else if (flashlightInst()) { flashOn = true; toast('Flashlight on', '', 1000); }
      else toast(itemsOf(INV_PLAYER(), 'flashlight').length ? 'The flashlight is dead. Put in batteries (E).' : 'No flashlight in your backpack', 'warn', 2500);
    }
    if (pressed.has('KeyQ') && !FOOT.on) { truck.boost = !truck.boost; toast(truck.boost ? 'Power mode on' : 'Power mode off', '', 1400); }
    if (pressed.has('KeyX')) toggleFoot();
    if (pressed.has('KeyZ')) toggleFly();
    if (pressed.has('KeyP')) $('hud').classList.toggle('off');
    if (pressed.has('KeyH')) toggleParkBrake();
    if (pressed.has('KeyN')) {
      if (!audio.radioOn) { audio.radioOn = true; audio.nextChord = 0; }
      else if (audio.station < tapeCount()) { audio.station++; audio.nextChord = 0; }
      else { audio.radioOn = false; audio.station = 0; }
      toast(audio.radioOn ? '♪ ' + audio.stations[audio.station].name : 'Radio off', '', 2000);
    }
    useItems();
    // on foot: the truck waits on its handbrake; its physics only run while the player is near
    // (road data is gathered around the player then, so bridges and roads stay solid underfoot)
    let truckLive = true;
    if (FOOT.on) {
      truck.ctl = { thr: 0, brk: 0, steer: 0, hb: 1 };
      updateFoot(dt);
      refreshCarRoads(wxOf(FOOT.pos.x), wyOf(FOOT.pos.z));
      truckLive = Math.hypot(FOOT.pos.x - truck.pos.x, FOOT.pos.z - truck.pos.z) < 45;
      if (!truckLive) truck.v.set(0, 0, 0), truck.w.set(0, 0, 0);
    } else {
      truck.ctl = readControls(dt);
      if (truck.parked && (truck.ctl.thr > 0.3 || (truck.ctl.brk > 0.3 && truck.speed < 0.5 && truck.gear === 0))) setParkBrake(false, 'Handbrake released');
      if (!truck.engineOn) truck.ctl.thr = 0;
      refreshCarRoads(wx, wy);
    }
    truck.surfCache = C.surfaceAt(wx, wy, truck.pos.y);
    truck.waterY = C.waterAt(wx, wy).lvl;
    if (truck.surfCache !== 3 && region.rough > 0.5 && (truck.up && truck.up.y < 0.9)) truck.surfCache = 1;
    acc += dt; let steps = 0;
    while (acc >= FIXED && steps < 8) {
      for (const v of vehicles) {
        if (v !== truck) { const vx = wxOf(v.pos.x), vy = wyOf(v.pos.z); v.surfCache = 1; }
        else if (!truckLive) continue;
        v.step(FIXED);
      }
      const hit = truckLive ? collideObstacles(truck) : 0; if (hit > 4) truck.impact = Math.max(truck.impact, hit);
      for (const v of vehicles) if (v.ai) {
        collideObstacles(v);
        const h = collideCars(truck, v);
        if (h > 3) { truck.impact = Math.max(truck.impact, h * 0.8); v.hp -= h * 6; }
      }
      acc -= FIXED; steps++;
    }
    if (acc > FIXED * 8) acc = 0;
    survival(dt);
    interaction(dt);
    updateRaiders(dt);
    // time
    G.time += dt * SET.time / 3600;
    if (G.time >= 24) { G.time -= 24; G.day++; }
    // floating origin (follows the player on foot)
    const fp = focus();
    if (Math.abs(fp.x) > 2500 || Math.abs(fp.z) > 2500) rebase(Math.round(wxOf(fp.x) / 1000) * 1000, Math.round(wyOf(fp.z) / 1000) * 1000);
    if (truck.pos.y < -500) { const h = ground(truck.pos.x, truck.pos.z).h; truck.place(truck.pos.x, h + 2, truck.pos.z, 0); }
    if ((saveT -= dt) <= 0) { saveT = 10; saveGame(); }
  }
  pressed.clear();
  // sync meshes
  for (const v of vehicles) {
    const m = v.mesh; m.group.position.copy(v.pos); m.group.quaternion.copy(v.q);
    v.axes();
    v.wheels.forEach((w, i) => {
      const wg = m.wheels[i]; const ext = w.contact ? (v.rest - w.comp) : v.rest;
      wg.position.set(w.local.x, w.local.y - ext, w.local.z);
      wg.rotation.set(0, w.front ? -v.steerA : 0, -w.rot, 'YXZ');
    });
  }
  if (truckModel.tl) truckModel.tl.emissiveIntensity = truck.ctl.brk > 0.1 && truck.gear !== 0 ? 6 : (truckModel.hl.emissiveIntensity > 0 ? 1.5 : 0);
  if (G.state === 'drive' || G.state === 'map') {
    const gq2 = GQ.road;
    truckModel.update(G.paused ? 0 : dt, {
      v: truck, t: U.uTime.value, speed: truck.v.dot(truck.fwd || _v1.set(1, 0, 0)), rpm: truck.engineOn ? truck.rpm : 0, gear: truck.gear,
      fuel: G.fuel / G.tank, water: G.water / 100, cond: G.cond, inv: truckShows(), odo: G.odo,
      radioOn: audio.radioOn, station: audio.station, stationName: audio.stations[audio.station] ? audio.stations[audio.station].name : '',
      lights: truckModel.hl.emissiveIntensity > 0, boost: truck.boost, heading: Math.atan2(truck.fwd.x, -truck.fwd.z) + (region.conv || 0),
      rain: G.weather.rain || 0, dust: U.uDust.value, offroad: !gq2, surf: truck.surfCache || 0,
    });
    if (cabView()) updateCabLight(dt);
    $('hud').classList.toggle('cabv', cabView());
    if (audio.on) audio.cabFilter(cabView());
  }
  // dust & smoke
  const gq = ground(truck.pos.x, truck.pos.z);
  const offroad = !gq.road;
  for (const v of vehicles) {
    for (const w of v.wheels) {
      if (!w.contact || w.front) continue;
      const sp = v.speed, slip = w.slip;
      const p = _v3.copy(w.local).applyQuaternion(v.q).add(v.pos);
      const surf = v === truck ? (w.surf) : 1;
      if (surf !== 0 && sp > 4 && Math.random() < 0.35 + sp * 0.01) {
        const c = surf === 2 ? [0.62, 0.48, 0.32] : surf === 3 ? [0.85, 0.87, 0.9] : surf === 4 ? [0.38, 0.33, 0.25] : surf === 5 ? [0.27, 0.23, 0.18] : surf === 6 ? [0.9, 0.89, 0.86] : surf === 7 ? [0.72, 0.66, 0.56] : [0.5, 0.42, 0.32];
        particles.emit(p.x, p.y - 0.3, p.z, -v.v.x * 0.15 + (Math.random() - 0.5), 0.6 + Math.random(), -v.v.z * 0.15 + (Math.random() - 0.5), 1.6 + Math.random() * 1.6, 0.8, 3.5 + sp * 0.06, c[0], c[1], c[2], 0.32 + Math.min(0.3, sp * 0.008));
      } else if (surf === 0 && slip > 4 && Math.random() < 0.5) {
        particles.emit(p.x, p.y - 0.3, p.z, -v.v.x * 0.1, 0.5, -v.v.z * 0.1, 1.4, 0.6, 3.2, 0.7, 0.7, 0.72, 0.28);
      }
    }
  }
  // ambient motes and dust storm streaks
  if (U.uDust.value > 0.3 && Math.random() < U.uDust.value * 0.9) {
    const a = Math.random() * 6.28, r = 6 + Math.random() * 40;
    particles.emit(camera.position.x + Math.cos(a) * r, camera.position.y - 2 + Math.random() * 6, camera.position.z + Math.sin(a) * r, wind.x * 4, 0, wind.z * 4, 3, 2, 6, 0.6, 0.45, 0.3, 0.12 * U.uDust.value);
  }
  wind.set(Math.sin(U.uTime.value * 0.02) * 3, 0, Math.cos(U.uTime.value * 0.017) * 3).multiplyScalar(1 + U.uDust.value * 3);
  particles.update(dt, wind);
  particles.mat.uniforms.uScale.value = window.innerHeight * 0.5 / Math.tan(camera.fov * Math.PI / 360) * DR.scale; // point size is in buffer pixels
  if (G.state === 'drive' || G.state === 'loading' || G.state === 'map') {
    if (!G.paused) updateAtmosphere(dt);
    if (FOOT.on && G.state === 'drive') updateFootCamera(dt); else updateCamera(dt, truck);
    const fq = FOOT.on ? ground(FOOT.pos.x, FOOT.pos.z).h : gq.h;
    U.uFogBase.value = lerp(U.uFogBase.value, fq - 150, 0.02);
    audio.update(truck, dt, offroad);
    audio.radio(dt);
    if (G.state === 'drive') updateHUD(dt);
  }
  sky.position.copy(camera.position);
  if (G.state !== 'loading' && G.state !== 'map') { updateSkyCube(false); renderFrame(); }   // the map is opaque: no 3D behind it
}

/* ---------------- boot ---------------- */
(async function boot() {
  try {
    const bufs = await loadAll((p) => { $('lbar').firstChild.style.width = (p * 100).toFixed(1) + '%'; $('ltext').textContent = 'Loading relief, climate and highway data… ' + Math.round(p * 100) + '%'; });
    meta = JSON.parse(new TextDecoder().decode(bufs[0]));
    const pack = JSON.parse(new TextDecoder().decode(bufs[1]));
    $('ltext').textContent = 'Preparing the continent…';
    await new Promise(r => setTimeout(r, 30));
    const raw = [await unpackPNG(bufs[2], pack.dem), await unpackPNG(bufs[3], pack.layers), await unpackPNG(bufs[4], pack.lines)];
    bufs.splice(1, 4, ...raw);
    C.init(meta, bufs[1], bufs[2], bufs[3]);
    atlasURL = URL.createObjectURL(new Blob([bufs[4]], { type: 'image/jpeg' }));
    atlasImg = new Image(); atlasImg.src = atlasURL; await atlasImg.decode();
    $('tatlas').style.backgroundImage = `url(${atlasURL})`;
    postSetup(); makeSkyCube();
    const nw = clamp((navigator.hardwareConcurrency || 4) - 1, 2, 6);
    for (let i = 0; i < nw; i++) {
      const w = new Worker('js/worker.js');
      w.onmessage = (e) => onWorker(i, e);
      w.onerror = (e) => console.error('worker error', e.message);
      w.postMessage({ type: 'init', meta, dem: bufs[1].slice(0), layers: bufs[2].slice(0), lines: bufs[3].slice(0) });
      workers.push(w); wBusy.push(null);
    }
    if (SET.live) {
      $('ltext').textContent = 'Connecting to live map data…';
      LV.on = await liveInit();
      C.setLive(LV.on);
      for (const w of workers) w.postMessage({ type: 'live', on: LV.on });
      if (!LV.on) setTimeout(() => toast('Live map data unavailable. Using the built-in map.', 'warn', 5000), 500);
    }
    $('loading').classList.add('hide');
    buildTitle(store.get('save', null));
    window.__dl = { openMap, mapView, drawMap, MT, mapCenter, setMapStyle, parseCoords, raid: () => spawnRaider(), frameSim: (secs) => { for (let i = 0; i < secs * 30; i++) { updateRaiders(1 / 30); for (let k = 0; k < 4; k++) { for (const v of vehicles) v.step(FIXED); for (const v of vehicles) if (v.ai) { collideObstacles(v); collideCars(truck, v); } } } return vehicles.map(v => v.ai ? [+v.pos.distanceTo(truck.pos).toFixed(1), +v.speed.toFixed(1), v.hp, !!v.dead] : 'truck'); }, snap: () => { camInit = false; for (let i = 0; i < 90; i++) updateCamera(1 / 30, truck); lodDirty = true; lodUpdate(); }, sim: (secs, ctl) => { const out = []; const n = Math.round(secs / FIXED); for (let i = 0; i < n; i++) { const wx = wxOf(truck.pos.x), wy = wyOf(truck.pos.z); refreshCarRoads(wx, wy); if (i % 60 === 0) { truck.surfCache = C.surfaceAt(wx, wy, truck.pos.y); lodUpdate(); } if (i % 6 === 0) truck.waterY = C.waterAt(wx, wy).lvl; truck.ctl = Object.assign({ thr: 0, brk: 0, steer: 0, hb: 0 }, typeof ctl === 'function' ? ctl(i * FIXED, truck) : ctl); truck.step(FIXED); collideObstacles(truck); if (Math.abs(truck.pos.x) > 2500 || Math.abs(truck.pos.z) > 2500) rebase(Math.round(wxOf(truck.pos.x) / 1000) * 1000, Math.round(wyOf(truck.pos.z) / 1000) * 1000); if (i % 120 === 0) out.push([+(i * FIXED).toFixed(1), +truck.speed.toFixed(1), truck.gear, Math.round(truck.rpm), +truck.up.y.toFixed(2), GQ.road ? 1 : 0, +(truck.pos.y - ground(truck.pos.x, truck.pos.z).h).toFixed(2)]); } return out; }, G, truck, C, NODES, scene, renderer, camera, startAt, STARTS, U, vehicles, setCam: (m) => { camMode = m; }, setView: (yaw, pitch, dist) => { camYaw = yaw; camPitch = pitch; if (dist) camDist = dist; lookIdle = -1e9; }, truckModel, cabView, PAINTS, ground, wxOf, wyOf, region: () => region, sunVector, FOOT, updateFoot, toggleFoot, toggleFly, keys, pressed, findInteraction, OBST, WEATHERS, roomAt, setFlash: (v) => { flashOn = !!v; }, INV, O, openEarthUrl: () => { const o = window.open; window.open = () => null; try { return openEarth(); } finally { window.open = o; } }, truckModel, camera, getCam: () => [camMode, camYaw, ENTER.t], setYaw: (y) => { camYaw = y; }, ICONS, MODELS, AIM, aimTarget, eatItem, CAT, invOpen: (m, g) => openInv(m, g), invClose: () => closeInv(), packInv, loadInv, lootGrid, openLoot, dropItem, skyNow: () => { updateAtmosphere(0); updateSkyCube(true); updateEnv(true); }, postMat, frameRender: () => { updateSkyCube(false); renderFrame(); } };
    requestAnimationFrame(frame);
  } catch (e) {
    console.error(e);
    $('ltext').textContent = 'Could not start: ' + e.message;
  }
})();
