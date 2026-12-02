/* =====================================================================
   DUSTLINE — the player's truck: a beat-up single-cab 4x4 pickup with a
   full cab interior, built from three.js primitives (no assets to load).

   Truck frame: x forward, y up, z right (the driver sits at -z). At rest the
   ground is ~0.80 m below the origin and the wheel centres are at y ≈ -0.41.
   The physics box (main.js: dim 5.0 x 1.6 x 1.9, wheels at x +1.55 / -1.45,
   track ±0.84, radius 0.39) is unchanged; the model stays inside it.

   Static parts are merged into one mesh per (module, material). Modules can be
   switched on and off (setParts) and the paint changed (setPaint) at runtime,
   which is the hook for customisation later. Moving parts (wheels, steering
   wheel, needles, wipers, compass card, charm, antenna, doors, tailgate, inventory items) are
   separate meshes driven by update().

   Every mesh is on layer L_TRUCK; opaque ones also on L_MASK. main.js draws the
   truck in its own pass in the cab and hood views (near plane 2 cm, own sun
   shadow) and uses L_MASK to keep the cab sharp in the post pass.
   ===================================================================== */
import * as THREE from './three.module.js';

export const L_TRUCK = 2, L_MASK = 3;

// paint presets: base colour, accent, scheme (0 solid, 1 two-tone roof, 2 stripes), wear (rust, primer, scratches)
export const PAINTS = [
  { name: 'Faded teal', base: 0x2f5d62, accent: 0xc9b58c, scheme: 0, wear: 0.55 },
  { name: 'Desert tan', base: 0xa48d66, accent: 0x5c4c36, scheme: 1, wear: 0.5 },
  { name: 'Rust bucket', base: 0x7a3b22, accent: 0x3a3936, scheme: 0, wear: 1.0 },
  { name: 'Olive drab', base: 0x4a5236, accent: 0x23241f, scheme: 2, wear: 0.45 },
  { name: 'Primer grey', base: 0x6a6a66, accent: 0x8a3a28, scheme: 2, wear: 0.75 },
  { name: 'Sky and cream', base: 0x5d7f99, accent: 0xd8cfb4, scheme: 1, wear: 0.6 },
];
export const MODULES = ['bullbar', 'rack', 'rackCargo', 'lightbar', 'snorkel', 'rollbar', 'bedCargo', 'sliders'];

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const TAU = Math.PI * 2;
// windshield geometry (shared with the glass shader): bottom edge, up-the-glass direction, wiper pivots and sweep
const WS0 = V(0.895, 0.445, 0), WSU = V(-0.31, 0.54, 0).normalize(), WSN = V(0.54, 0.31, 0).normalize();
const WIPERS = [V(0.915, 0.432, -0.62), V(0.915, 0.432, -0.02)], WIPE_A = 1.75, WIPE_L = 0.5, WBINS = 64;

/* ---------------- geometry helpers ---------------- */
const _e = new THREE.Euler(), _q = new THREE.Quaternion();
function M(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1) {
  return new THREE.Matrix4().compose(V(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), V(s, s, s));
}
const basis = (o, X, Y, Z) => new THREE.Matrix4().makeBasis(X, Y, Z).setPosition(o);
function box(w, h, d) { return new THREE.BoxGeometry(w, h, d); }
// rounded box: w (x), h (y), d (z), edge radius r
function rbox(w, h, d, r = 0.02) {
  r = Math.min(r, w / 2 - 0.002, h / 2 - 0.002, d / 2 - 0.002);
  const iw = w / 2 - r, ih = h / 2 - r, c = Math.min(r, iw, ih) * 0.9, s = new THREE.Shape();
  s.moveTo(-iw + c, -ih); s.lineTo(iw - c, -ih); s.quadraticCurveTo(iw, -ih, iw, -ih + c); s.lineTo(iw, ih - c); s.quadraticCurveTo(iw, ih, iw - c, ih);
  s.lineTo(-iw + c, ih); s.quadraticCurveTo(-iw, ih, -iw, ih - c); s.lineTo(-iw, -ih + c); s.quadraticCurveTo(-iw, -ih, -iw + c, -ih);
  const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(0.001, d - 2 * r), bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelSegments: 2, curveSegments: 3 });
  g.translate(0, 0, -Math.max(0.001, d - 2 * r) / 2);
  return g;
}
function cyl(r, len, seg = 12, r2 = r) { return new THREE.CylinderGeometry(r2, r, len, seg); }     // along y
const cylX = (r, len, seg) => cyl(r, len, seg).rotateZ(Math.PI / 2);
const cylZ = (r, len, seg) => cyl(r, len, seg).rotateX(Math.PI / 2);
// a box whose long axis runs from a to b
function beam(a, b, w, h, up = V(0, 1, 0)) {
  const d = b.clone().sub(a), len = d.length(), X = d.normalize();
  let Z = new THREE.Vector3().crossVectors(X, up); if (Z.lengthSq() < 1e-6) Z = new THREE.Vector3().crossVectors(X, V(1, 0, 0));
  Z.normalize(); const Y = new THREE.Vector3().crossVectors(Z, X);
  return box(len, h, w).applyMatrix4(basis(a.clone().add(b).multiplyScalar(0.5), X, Y, Z));
}
// bent tubing through the given points (corner radius rad)
function tube(pts, r, rad = 0.07, radial = 8) {
  const path = new THREE.CurvePath(); let prev = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (i < pts.length - 1) {
      const n = pts[i + 1], a = p.clone().sub(prev), b = n.clone().sub(p);
      const ra = Math.min(rad, a.length() * 0.45, b.length() * 0.45);
      const p1 = p.clone().addScaledVector(a.normalize(), -ra), p2 = p.clone().addScaledVector(b.normalize(), ra);
      path.add(new THREE.LineCurve3(prev, p1)); path.add(new THREE.QuadraticBezierCurve3(p1, p.clone(), p2)); prev = p2;
    } else path.add(new THREE.LineCurve3(prev, p));
  }
  return new THREE.TubeGeometry(path, Math.max(8, pts.length * 12), r, radial, false);
}
// smooth cable through points
const cable = (pts, r, seg = 40) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), seg, r, 5, false);
// coiled cord (telephone cord) around a smooth path
function coil(pts, R, r, turns) {
  const base = new THREE.CatmullRomCurve3(pts), n = turns * 10, out = [];
  const fr = base.computeFrenetFrames(n, false);
  for (let i = 0; i <= n; i++) {
    const t = i / n, p = base.getPointAt(t), a = t * turns * TAU;
    out.push(p.addScaledVector(fr.normals[i], Math.cos(a) * R).addScaledVector(fr.binormals[i], Math.sin(a) * R));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(out), n * 2, r, 4, false);
}
function quad(a, b, c, d) {   // a b c d counter-clockwise seen from the front
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([...a.toArray(), ...b.toArray(), ...c.toArray(), ...a.toArray(), ...c.toArray(), ...d.toArray()], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], 2));
  g.computeVertexNormals(); return g;
}
// side profile (x, y) extruded across z from z0 to z1
function profile(pts, z0, z1, bevel = 0) {
  const s = new THREE.Shape(); s.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) { const p = pts[i]; if (p.length > 2) s.absarc(p[0], p[1], p[2], p[3], p[4], p[5]); else s.lineTo(p[0], p[1]); }
  const g = new THREE.ExtrudeGeometry(s, { depth: z1 - z0 - 2 * bevel, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 18 });
  g.translate(0, 0, z0 + bevel); return g;
}
// fender flare: an arc band around a wheel arch
function flare(cx, cy, r0, r1, z0, z1) {
  const s = new THREE.Shape(), a0 = 0.16, a1 = Math.PI - 0.16;
  s.absarc(0, 0, r1, a0, a1, false); s.absarc(0, 0, r0, a1, a0, true);
  const g = new THREE.ExtrudeGeometry(s, { depth: z1 - z0 - 0.02, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.01, bevelSegments: 2, curveSegments: 20 });
  g.translate(cx, cy, z0 + 0.01); return g;
}
function lumpy(g, amt, seed = 1) {   // crumple a sphere-ish geometry (rags, tarps)
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 1 + amt * (Math.sin(x * 37 + seed) * Math.sin(y * 29 + seed * 2) * Math.sin(z * 31 + seed * 3)); p.setXYZ(i, x * k, y * k, z * k); }
  g.computeVertexNormals(); return g;
}
function merge(geos) {
  let nv = 0, ni = 0;
  for (const g of geos) { nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let ov = 0, oi = 0;
  for (const g of geos) {
    const P = g.attributes.position, N = g.attributes.normal, T = g.attributes.uv, n = P.count;
    for (let i = 0; i < n; i++) {
      pos[(ov + i) * 3] = P.getX(i); pos[(ov + i) * 3 + 1] = P.getY(i); pos[(ov + i) * 3 + 2] = P.getZ(i);
      if (N) { nor[(ov + i) * 3] = N.getX(i); nor[(ov + i) * 3 + 1] = N.getY(i); nor[(ov + i) * 3 + 2] = N.getZ(i); }
      if (T) { uv[(ov + i) * 2] = T.getX(i); uv[(ov + i) * 2 + 1] = T.getY(i); }
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx[oi++] = g.index.getX(i) + ov;
    else for (let i = 0; i < n; i++) idx[oi++] = i + ov;
    ov += n; g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1)); out.computeBoundingSphere();
  return out;
}

/* ---------------- canvas textures ---------------- */
function canvasTex(w, h, draw) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d'); if (draw) draw(g, w, h);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return { cv, g, tex };
}
const FONT = 'Overpass, "Arial Narrow", Arial, sans-serif';
// dial: angles in degrees clockwise from 12 o'clock
function drawDial(g, cx, cy, R, o) {
  g.save(); g.translate(cx, cy);
  const grd = g.createRadialGradient(0, -R * 0.35, R * 0.1, 0, 0, R);
  grd.addColorStop(0, '#2a2621'); grd.addColorStop(1, '#0d0c0a');
  g.fillStyle = grd; g.beginPath(); g.arc(0, 0, R, 0, TAU); g.fill();
  const ang = (f) => (o.a0 + o.sweep * f) * Math.PI / 180;
  if (o.red) { g.strokeStyle = '#b5341f'; g.lineWidth = R * 0.08; g.beginPath(); g.arc(0, 0, R * 0.845, ang(o.red[0]) - Math.PI / 2, ang(o.red[1]) - Math.PI / 2); g.stroke(); }
  g.lineCap = 'butt';
  for (let i = 0; i <= o.n; i++) {
    const a = ang(i / o.n), major = i % o.major === 0, s = Math.sin(a), c = -Math.cos(a);
    const r0 = R * (major ? 0.72 : 0.8), r1 = R * 0.89;
    g.strokeStyle = '#ece3cf'; g.lineWidth = R * (major ? 0.034 : 0.014);
    g.beginPath(); g.moveTo(s * r0, c * r0); g.lineTo(s * r1, c * r1); g.stroke();
    if (major && o.labels) { const t = o.labels[i / o.major]; if (t != null) { g.fillStyle = '#ece3cf'; g.font = `800 ${R * (o.small ? 0.26 : 0.16)}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, s * R * (o.small ? 0.5 : 0.56), c * R * (o.small ? 0.5 : 0.56)); } }
  }
  if (o.title) { g.fillStyle = '#a89f8c'; g.font = `600 ${R * (o.small ? 0.2 : 0.1)}px ${FONT}`; g.textAlign = 'center'; g.fillText(o.title, 0, R * (o.small ? 0.42 : 0.36)); }
  if (o.sub) { g.fillStyle = '#7d7566'; g.font = `600 ${R * 0.075}px ${FONT}`; g.textAlign = 'center'; g.fillText(o.sub, 0, R * 0.5); }
  g.strokeStyle = '#5d564b'; g.lineWidth = R * 0.06; g.beginPath(); g.arc(0, 0, R * 0.97, 0, TAU); g.stroke();
  g.restore();
}
function drawGauges(g, units) {
  g.fillStyle = '#0d0c0a'; g.fillRect(0, 0, 1024, 768);
  const kmh = units !== 'mph', top = kmh ? 200 : 120, step = 20;
  const lab = []; for (let v = 0; v <= top; v += step) lab.push(String(v));
  drawDial(g, 256, 256, 244, { a0: -135, sweep: 270, n: top / 5, major: step / 5, labels: lab, title: kmh ? 'km/h' : 'MPH', sub: kmh ? '' : 'km/h ×1.6' });
  drawDial(g, 768, 256, 244, { a0: -135, sweep: 270, n: 35, major: 5, labels: ['0', '1', '2', '3', '4', '5', '6', '7'], red: [5.6 / 7, 1], title: 'RPM ×1000' });
  drawDial(g, 256, 640, 120, { a0: -50, sweep: 100, n: 4, major: 2, labels: ['E', '½', 'F'], title: 'FUEL', small: true, red: [0, 0.18] });
  drawDial(g, 768, 640, 120, { a0: -50, sweep: 100, n: 4, major: 2, labels: ['C', '', 'H'], title: 'TEMP', small: true, red: [0.8, 1] });
}
function drawMap(g, w, h) {
  g.fillStyle = '#d9ccaa'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 2200; i++) { g.fillStyle = `rgba(90,70,40,${Math.random() * 0.06})`; g.fillRect(Math.random() * w, Math.random() * h, 3, 3); }
  g.strokeStyle = '#8fa7b0'; g.lineWidth = 5; g.beginPath(); g.moveTo(0, h * 0.7); g.bezierCurveTo(w * 0.3, h * 0.6, w * 0.4, h * 0.9, w, h * 0.8); g.stroke();
  g.strokeStyle = '#b0563a'; g.lineWidth = 4; g.beginPath(); g.moveTo(w * 0.1, 0); g.lineTo(w * 0.25, h * 0.4); g.lineTo(w * 0.7, h * 0.55); g.lineTo(w * 0.85, h); g.stroke();
  g.strokeStyle = '#6b5a44'; g.lineWidth = 2; for (let i = 0; i < 9; i++) { g.beginPath(); g.moveTo(Math.random() * w, Math.random() * h); g.lineTo(Math.random() * w, Math.random() * h); g.stroke(); }
  g.strokeStyle = '#c0281c'; g.lineWidth = 4; g.setLineDash([10, 6]); g.beginPath(); g.moveTo(w * 0.2, h * 0.95); g.bezierCurveTo(w * 0.3, h * 0.5, w * 0.6, h * 0.45, w * 0.75, h * 0.1); g.stroke(); g.setLineDash([]);
  g.beginPath(); g.arc(w * 0.75, h * 0.1, 12, 0, TAU); g.stroke();
  g.fillStyle = '#3a2f22'; g.font = `700 22px ${FONT}`; g.fillText('WATER?', w * 0.55, h * 0.2);
  g.strokeStyle = 'rgba(60,45,25,.35)'; g.lineWidth = 2; g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
}
function drawPhoto(g, w, h) {
  g.fillStyle = '#ebe5d6'; g.fillRect(0, 0, w, h);
  const s = g.createLinearGradient(0, 10, 0, h * 0.75); s.addColorStop(0, '#9fb3bd'); s.addColorStop(1, '#e0bf8f');
  g.fillStyle = s; g.fillRect(9, 9, w - 18, h * 0.72);
  g.fillStyle = '#6d5a43'; g.fillRect(9, h * 0.6, w - 18, h * 0.12 + 9 - 9);
  g.fillStyle = '#3c3128'; g.beginPath(); g.ellipse(w * 0.4, h * 0.42, 9, 11, 0, 0, TAU); g.fill(); g.fillRect(w * 0.4 - 10, h * 0.48, 20, 26);
  g.beginPath(); g.ellipse(w * 0.62, h * 0.46, 7, 9, 0, 0, TAU); g.fill(); g.fillRect(w * 0.62 - 8, h * 0.51, 16, 20);
  g.fillStyle = 'rgba(255,220,160,.25)'; g.fillRect(9, 9, w - 18, h * 0.72);
  g.fillStyle = '#5a4b3a'; g.font = `italic 600 14px ${FONT}`; g.fillText('home, before', 16, h - 16);
}
function drawBlanket(g, w, h) {
  const cols = ['#7a2a1c', '#c98b3a', '#2e4a56', '#e6d6b0', '#9a3b22', '#3b3a2c', '#c4682a'];
  let y = 0, i = 0;
  while (y < h) { const t = 6 + ((i * 7) % 5) * 7; g.fillStyle = cols[i % cols.length]; g.fillRect(0, y, w, t); y += t; i++; }
  for (let k = 0; k < 4000; k++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.12})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 1); }
}
function drawPlate(g, w, h) {
  g.fillStyle = '#d8d0b8'; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(120,60,30,.35)'; for (let i = 0; i < 40; i++) g.fillRect(Math.random() * w, Math.random() * h, 6 + Math.random() * 18, 3 + Math.random() * 8);
  g.fillStyle = '#2a2622'; g.font = `800 64px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('DSTLN', w / 2, h * 0.56);
  g.font = `600 18px ${FONT}`; g.fillText('NO MORE STATES', w / 2, h * 0.16);
}
function drawCompassCard(g, w, h) {
  g.fillStyle = '#e6dcc4'; g.beginPath(); g.arc(w / 2, h / 2, w / 2 - 1, 0, TAU); g.fill();
  g.translate(w / 2, h / 2);
  for (let i = 0; i < 36; i++) { g.rotate(TAU / 36); g.fillStyle = '#2a2622'; g.fillRect(-1, -w / 2 + 3, 2, i % 9 === 8 ? 14 : 7); }
  g.font = `800 26px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  [['N', '#b5341f'], ['E', '#2a2622'], ['S', '#2a2622'], ['W', '#2a2622']].forEach(([t, c], i) => { g.save(); g.rotate(i * Math.PI / 2); g.fillStyle = c; g.fillText(t, 0, -w / 2 + 30); g.restore(); });
}
// windshield crack: r = growth order (0 at the impact), a = line
function drawCrack(g, w, h) {
  g.clearRect(0, 0, w, h);
  const cx = w * 0.77, cy = h * 0.74, maxD = w * 0.55;
  const seg = (x0, y0, x1, y1) => { const d = Math.hypot((x0 + x1) / 2 - cx, (y0 + y1) / 2 - cy) / maxD; g.strokeStyle = `rgba(${Math.round(clamp(d, 0, 1) * 255)},0,0,1)`; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
  g.lineWidth = 1.4; g.lineCap = 'round';
  let rnd = 7; const R = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647; };
  for (let k = 0; k < 11; k++) {
    let a = k / 11 * TAU + R() * 0.4, x = cx, y = cy; const n = 10 + R() * 26;
    for (let i = 0; i < n; i++) { const l = 6 + R() * 16; a += (R() - 0.5) * 0.55; const nx = x + Math.cos(a) * l, ny = y + Math.sin(a) * l; seg(x, y, nx, ny); x = nx; y = ny; if (R() < 0.12) { let bx = x, by = y, ba = a + (R() < 0.5 ? 1 : -1) * 0.9; for (let j = 0; j < 4; j++) { const bl = 5 + R() * 10; const nx2 = bx + Math.cos(ba) * bl, ny2 = by + Math.sin(ba) * bl; seg(bx, by, nx2, ny2); bx = nx2; by = ny2; } } }
  }
  for (let r = 5; r < 22; r += 6) for (let k = 0; k < 9; k++) { const a0 = k / 9 * TAU + R(), a1 = a0 + 0.5; seg(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, cx + Math.cos(a1) * r, cy + Math.sin(a1) * r); }
}

/* ---------------- materials ---------------- */
const PAINT_V = { vhead: 'varying vec3 vObjP; varying vec3 vObjN;', vbody: 'vObjP = transformed; vObjN = objectNormal;' };
const PAINT_F = `
varying vec3 vObjP; varying vec3 vObjN;
uniform vec3 uBase, uAccent; uniform float uScheme, uWear, uTDirt, uTDust;
float vn3(vec3 p){ return vn(p.xy + p.z * 1.73, 1e4) * 0.5 + vn(p.zy * 1.31 + p.x * 2.11 + 17.0, 1e4) * 0.5; }`;
const PAINT_FRAG = (fs) => fs.replace('#include <color_fragment>', `#include <color_fragment>
  vec3 P = vObjP, Nn = normalize(vObjN);
  vec3 col = uBase;
  if (uScheme > 0.5 && uScheme < 1.5) col = mix(col, uAccent, step(0.47, P.y));
  if (uScheme > 1.5) { float st = step(abs(P.y - 0.25), 0.03) * step(0.86, abs(P.z)) * step(P.x, 0.95);
    float hs = step(abs(abs(P.z) - 0.16), 0.045) * step(0.36, P.y) * step(0.93, P.x); col = mix(col, uAccent, max(st, hs)); }
  float n1 = vn3(P * 5.3), n2 = vn3(P * 21.0), n3 = vn3(P * 1.9 + 3.0);
  col = mix(col, col * 1.12 + 0.02, smoothstep(0.3, 0.95, Nn.y) * 0.4 * uWear);                    // sun-bleached tops
  float prim = smoothstep(0.86 - uWear * 0.08, 0.89 - uWear * 0.08, n3 * 0.8 + n1 * 0.2) * step(0.01, uWear);
  col = mix(col, mix(col, vec3(0.36, 0.36, 0.34), 0.75), prim);                                     // primer patches
  float low = smoothstep(0.35, -0.3, P.y);
  float rustM = smoothstep(0.80, 0.9, n1 * 0.5 + n2 * 0.5 + low * 0.25 * uWear + uWear * 0.06) * step(0.01, uWear);
  col = mix(col, mix(vec3(0.17, 0.075, 0.035), vec3(0.32, 0.15, 0.06), n2), rustM);                  // rust
  float scr = smoothstep(0.9, 0.96, vn(vec2(P.x * 2.5 + P.y, P.y * 90.0 + P.z * 40.0), 1e4)) * uWear * (1.0 - rustM);
  col = mix(col, vec3(0.5, 0.48, 0.45), scr * 0.4);                                               // scratches
  float mud = uTDirt * smoothstep(0.2, -0.5, P.y + (n1 - 0.5) * 0.4);
  col = mix(col, vec3(0.29, 0.23, 0.16), mud * 0.88);                                               // mud from below
  float dst = uTDust * smoothstep(0.45, 0.95, Nn.y) * (0.55 + 0.45 * n2);
  col = mix(col, vec3(0.6, 0.53, 0.42), dst * 0.45);                                               // dust on top
  diffuseColor.rgb *= col;
  float roughAdd = rustM * 0.5 + mud * 0.6 + dst * 0.5 + prim * 0.45 + scr * 0.2;
  float bare = max(rustM, max(mud, max(prim, dst)));`)
  .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + roughAdd, 0.0, 1.0);')
  .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - bare;');

const GLASS_F = `
varying vec3 vObjP; varying vec3 vObjN;
uniform sampler2D tWipe, tCrack; uniform float uIsWS, uDirtW, uRain, uCrackA;
const vec3 WSU = vec3(${WSU.x.toFixed(5)}, ${WSU.y.toFixed(5)}, 0.0);
void wipe(vec3 P, vec3 piv, float row, inout float age, inout float since){
  vec3 r = P - piv; float px = r.z, py = dot(r, WSU), rr = length(vec2(px, py)), a = atan(py, px);
  if (rr < 0.07 || rr > ${(WIPE_L + 0.02).toFixed(3)} || a < -0.02 || a > ${(WIPE_A + 0.02).toFixed(3)}) return;
  vec4 t = texture2D(tWipe, vec2(clamp(a / ${WIPE_A.toFixed(3)}, 0.0, 1.0) * ${((WBINS - 1) / WBINS).toFixed(5)} + ${(0.5 / WBINS).toFixed(5)}, row * 0.5 + 0.25));
  age = min(age, t.r * 8.0); since = min(since, t.g);
}`;
const GLASS_FRAG = (fs) => fs.replace('#include <color_fragment>', `#include <color_fragment>
  vec3 P = vObjP;
  vec2 wc = vec2(P.z, dot(P - vec3(${WS0.x}, ${WS0.y}, 0.0), WSU));
  vec2 nc = uIsWS > 0.5 ? wc : vec2(P.x + P.z, P.y);
  float age = 99.0, since = 1.0;
  if (uIsWS > 0.5) { wipe(P, vec3(${WIPERS[0].x}, ${WIPERS[0].y}, ${WIPERS[0].z}), 0.0, age, since); wipe(P, vec3(${WIPERS[1].x}, ${WIPERS[1].y}, ${WIPERS[1].z}), 1.0, age, since); }
  float dn = vn(nc * 6.0, 1e4) * 0.5 + vn(nc * 17.0 + 3.0, 1e4) * 0.32 + vn(nc * 55.0, 1e4) * 0.18;
  float edge = uIsWS > 0.5 ? smoothstep(0.14, 0.0, min(min(wc.y, 0.62 - wc.y), 0.82 - abs(wc.x))) : smoothstep(0.55, 0.42, P.y) * 0.6;
  float amt = min(uDirtW, since);
  float dirt = clamp(amt * (0.35 + 1.5 * (dn - 0.35)) + edge * uDirtW * 0.7, 0.0, 0.92) * (uIsWS > 0.5 ? 1.0 : 0.5);
  float drop = 0.0;
  if (uRain > 0.01) {
    vec2 gq = nc * vec2(46.0, 52.0); vec2 id = floor(gq), f = fract(gq) - 0.5;
    float ep = age > 90.0 ? floor(uTime / 5.0 + h21(id) * 5.0) : 0.0;
    float hh = h21(id + ep * 3.17), h2 = h21(id + 11.3 + ep);
    float vis = step(hh, uRain * (uIsWS > 0.5 ? 0.7 : 0.35) * clamp(age / 3.5, 0.0, 1.0));
    vec2 c = (vec2(h2, h21(id + 5.1)) - 0.5) * 0.5;
    float d = length((f - c) * vec2(1.0, 0.8)) / (0.07 + 0.17 * h2 * h2);
    drop = smoothstep(1.0, 0.7, d) * vis * (0.55 + 0.45 * smoothstep(0.2, 0.9, d));   // clear centre, darker rim
  }
  float crackM = 0.0;
  if (uIsWS > 0.5 && uCrackA > 0.001) { vec4 ck = texture2D(tCrack, vec2(wc.x / 1.68 + 0.5, wc.y / 0.623)); crackM = ck.a * step(ck.r, uCrackA); }
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.56, 0.48, 0.38), dirt);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.23, 0.26), drop * 0.8);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9), crackM);
  diffuseColor.a = clamp(diffuseColor.a + dirt * 0.62 + drop * 0.32 + crackM * 0.55, 0.0, 0.92);
  float scatter = dirt + crackM * 0.6 + drop * 0.35;`)
  .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.85, dirt);')
  // forward scattering: dirt, drops and cracks light up when you look toward the sun through them
  .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += uSunCol * scatter * (pow(max(dot(normalize(vW - cameraPosition), uSunDir), 0.0), 7.0) * 1.6 * step(0.0, uSunDir.y));');

/* ---------------- the truck ---------------- */
export function buildTruck({ patch, paint = PAINTS[0], units = 'mph' }) {
  const group = new THREE.Group(); group.name = 'truck';
  const SH = { uTDirt: { value: 0.35 }, uTDust: { value: 0.3 } };            // shared by all exterior paint
  const paintMats = [];
  function paintMat(base, rough, metal, o = {}) {
    const mt = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: rough, metalness: metal, envMapIntensity: o.env ?? 1 });
    const u = { uBase: { value: new THREE.Color(base) }, uAccent: { value: new THREE.Color(o.accent ?? base) }, uScheme: { value: o.scheme || 0 }, uWear: { value: o.wear ?? 0.5 },
      uTDirt: o.inside ? { value: 0 } : SH.uTDirt, uTDust: o.inside ? { value: 0.05 } : SH.uTDust };
    patch(mt, { key: 'tpaint', vhead: PAINT_V.vhead, vbody: PAINT_V.vbody, fhead: PAINT_F, frag: PAINT_FRAG });
    const ob = mt.onBeforeCompile; mt.onBeforeCompile = (sh, r) => { ob(sh, r); Object.assign(sh.uniforms, u); };
    mt.userData.u = u; paintMats.push(mt); return mt;
  }
  const std = (c, r, m = 0, o = {}) => patch(new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: r, metalness: m }, o)), { key: 'car' });
  const lamp = (c, e) => { const mt = std(c, 0.3, 0, { emissive: new THREE.Color(e) }); mt.emissiveIntensity = 0; return mt; };
  const IN = { envMapIntensity: 0.4 };

  // glass: dust, rain drops and cracks in the shader; the windshield is wiped
  const wipeData = new Uint8Array(WBINS * 2 * 4), wipeTex = new THREE.DataTexture(wipeData, WBINS, 2, THREE.RGBAFormat);
  wipeTex.magFilter = wipeTex.minFilter = THREE.LinearFilter; wipeTex.needsUpdate = true;
  const crack = canvasTex(512, 256, drawCrack); crack.tex.colorSpace = THREE.NoColorSpace;
  const GU = { tWipe: { value: wipeTex }, tCrack: { value: crack.tex }, uDirtW: { value: 0.3 }, uRain: { value: 0 }, uCrackA: { value: 0 } };
  function glassMat(ws) {
    const mt = new THREE.MeshStandardMaterial({ color: 0x1b2326, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false });
    patch(mt, { key: 'tglass', vhead: PAINT_V.vhead, vbody: PAINT_V.vbody, fhead: GLASS_F, frag: GLASS_FRAG });
    const u = Object.assign({ uIsWS: { value: ws ? 1 : 0 } }, GU);
    const ob = mt.onBeforeCompile; mt.onBeforeCompile = (sh, r) => { ob(sh, r); Object.assign(sh.uniforms, u); };
    return mt;
  }

  const gauges = canvasTex(1024, 768, (g) => drawGauges(g, units));
  const radio = canvasTex(256, 64), lcd = canvasTex(128, 40);
  const mk = (w, h, f) => canvasTex(w, h, f).tex;
  const MAT = {
    paint: paintMat(paint.base, 0.5, 0.15, { accent: paint.accent, scheme: paint.scheme, wear: paint.wear }),
    paintIn: paintMat(paint.base, 0.5, 0.25, { wear: paint.wear * 0.6, inside: true, env: 0.45 }),
    steel: paintMat(0x2a2825, 0.5, 0.55, { wear: 0.75 }),
    frame: paintMat(0x171615, 0.75, 0.3, { wear: 0.5 }),
    rubber: paintMat(0x151413, 0.88, 0, { wear: 0 }),
    bare: std(0x9a968c, 0.35, 0.85),
    tire: std(0x1a1917, 0.93), rim: std(0x8f8370, 0.55, 0.35),
    glassWS: glassMat(true), glass: glassMat(false),
    hl: lamp(0xfff2d0, 0xfff2d0), tl: lamp(0x5a0a06, 0xff2010), amber: std(0x7a4a10, 0.3, 0, { emissive: new THREE.Color(0x3a1c02) }),
    dash: std(0x23201d, 0.82, 0, IN), trim: std(0x3b3530, 0.8, 0, IN), vinyl: std(0x4c3322, 0.55, 0, IN), fabric: std(0x6a6356, 1, 0, IN), floor: std(0x1b1a18, 1, 0, IN),
    blanket: std(0xffffff, 1, 0, Object.assign({ map: mk(256, 256, drawBlanket) }, IN)),
    tape: std(0x8e8f8c, 0.5, 0.2, IN), wireR: std(0x8a1a12, 0.5), wireK: std(0x111111, 0.5), wireY: std(0xb89020, 0.5), black: std(0x0c0c0c, 0.6),
    tarp: std(0x5a583c, 1), olive: std(0x4b5a2a, 0.6, 0.2), redcan: std(0x7a2218, 0.55, 0.2), drum: std(0x2c4f7a, 0.5, 0.3),
    wood: std(0x7a5a3a, 0.9), woodD: std(0x4e3a26, 0.95), strap: std(0xc86414, 0.8), leather: std(0x5a3a22, 0.7), rag: std(0x8a3a2a, 1),
    jug: std(0xd8e2e6, 0.25, 0, { transparent: true, opacity: 0.35, depthWrite: false }), water: std(0x4f8aa3, 0.1, 0, { transparent: true, opacity: 0.55, depthWrite: false }),
    needle: std(0xff5a1e, 0.4, 0, { emissive: new THREE.Color(0xff4a10), emissiveIntensity: 0.5 }),
    face: std(0xffffff, 0.55, 0, { map: gauges.tex, emissiveMap: gauges.tex, emissive: new THREE.Color(0xffd9a0) }),
    radio: std(0x000000, 0.4, 0, { emissiveMap: radio.tex, emissive: new THREE.Color(0xffffff), emissiveIntensity: 1.4 }),
    lcd: std(0xffffff, 0.5, 0, { map: lcd.tex, emissiveMap: lcd.tex, emissive: new THREE.Color(0x9fd0a0) }),
    mirror: std(0x7d868c, 0.08, 1), brass: std(0xb08a3a, 0.35, 0.9), feather: std(0xd9d2c0, 0.9),
    paper: std(0xffffff, 0.95, 0, { map: mk(256, 384, drawMap) }), photo: std(0xffffff, 0.9, 0, { map: mk(128, 160, drawPhoto) }),
    plate: std(0xffffff, 0.7, 0.2, { map: mk(256, 128, drawPlate) }), card: std(0xffffff, 0.8, 0, { map: mk(128, 128, drawCompassCard) }),
    flag: std(0xc0561c, 0.95, 0, { side: THREE.DoubleSide }), cassette: std(0x2a2724, 0.5), label: std(0xc9b48a, 0.8),
    lampP: lamp(0x3a2200, 0xffa020), lampB: lamp(0x001030, 0x3070ff), lampF: lamp(0x300400, 0xff3010),
  };
  MAT.face.emissiveIntensity = 0; MAT.lcd.emissiveIntensity = 0.15;

  /* buckets: module -> material key -> geometries (truck-local) */
  const B = new Map();
  const add = (mod, mat, geo, m) => { if (m) geo.applyMatrix4(m); if (!B.has(mod)) B.set(mod, new Map()); const b = B.get(mod); if (!b.has(mat)) b.set(mat, []); b.get(mat).push(geo); };
  const S2 = [-1, 1];

  /* ===== chassis: frame, axles, springs, tank, exhaust ===== */
  for (const s of S2) {
    add('chassis', 'frame', box(4.85, 0.15, 0.08), M(-0.03, -0.37, s * 0.42));
    for (const ax of [1.55, -1.45]) {
      add('chassis', 'frame', box(1.2, 0.035, 0.07), M(ax, -0.48, s * 0.5, 0, 0, 0));                    // leaf spring pack
      add('chassis', 'frame', box(0.9, 0.035, 0.07), M(ax, -0.455, s * 0.5));
      add('chassis', 'bare', beam(V(ax + 0.12 * s, -0.33, s * 0.6), V(ax + 0.2 * s, -0.44, s * 0.66), 0.045, 0.045));   // shock
    }
  }
  for (const x of [2.3, 1.0, -0.2, -1.2, -2.4]) add('chassis', 'frame', box(0.07, 0.1, 0.84), M(x, -0.37, 0));
  for (const ax of [1.55, -1.45]) {
    add('chassis', 'frame', cylZ(0.045, 1.42, 10), M(ax, -0.41, 0));
    add('chassis', 'frame', new THREE.SphereGeometry(0.13, 14, 10).scale(1, 1, 0.8), M(ax, -0.42, ax > 0 ? 0.16 : 0));
  }
  add('chassis', 'frame', box(0.7, 0.24, 0.5), M(-0.45, -0.42, 0));                                                    // transfer case / gearbox
  add('chassis', 'steel', rbox(0.6, 0.22, 0.5, 0.04), M(-1.2, -0.42, -0.62 + 0.18));                                // fuel tank
  add('chassis', 'frame', tube([V(0.9, -0.48, 0.25), V(-0.4, -0.5, 0.3), V(-2.0, -0.48, 0.58), V(-2.62, -0.46, 0.58)], 0.03, 0.15));
  add('chassis', 'frame', rbox(0.5, 0.14, 0.18, 0.05), M(-0.95, -0.5, 0.3));                                        // muffler

  /* ===== body ===== */
  // front clip: hood, fenders and grille surround, with the front wheel arch cut out across the full width
  const fa = Math.asin(0.08 / 0.56), ra = Math.asin(0.08 / 0.56);
  add('body', 'paint', profile([[0.93, -0.3], [1.55 - 0.56 * Math.cos(fa), -0.33 + 0.0], [1.55, -0.41, 0.56, Math.PI - fa, fa, true], [2.41, -0.33], [2.43, -0.27], [2.43, 0.29], [2.39, 0.36], [0.93, 0.40]], -0.9, 0.9, 0.03));
  add('body', 'paint', rbox(1.3, 0.035, 0.62, 0.012), M(1.7, 0.412, 0, 0, 0, -0.027));                               // hood bulge
  for (const s of S2) {
    // cab + bed side skin with the rear arch
    const DOOR = s > 0 ? 'doorR' : 'doorL', z0 = s > 0 ? 0.88 : -0.93, z1 = s > 0 ? 0.93 : -0.88;
    add('body', 'paint', profile([[0.95, -0.33], [0.895, -0.33], [0.895, 0.43], [0.95, 0.43]], z0, z1));
    add(DOOR, 'paint', profile([[0.885, -0.33], [-0.695, -0.33], [-0.695, 0.43], [0.885, 0.43]], z0, z1));
    add('body', 'paint', profile([[-0.705, -0.33], [-1.45 + 0.56 * Math.cos(ra), -0.33], [-1.45, -0.41, 0.56, ra, Math.PI - ra, false], [-2.58, -0.33], [-2.58, 0.4], [-0.8, 0.4], [-0.78, 0.43], [-0.705, 0.43]], z0, z1));
    add('body', 'rubber', flare(1.55, -0.41, 0.555, 0.655, s > 0 ? 0.88 : -1.0, s > 0 ? 1.0 : -0.88));
    add('body', 'rubber', flare(-1.45, -0.41, 0.555, 0.655, s > 0 ? 0.9 : -1.0, s > 0 ? 1.0 : -0.9));
    for (const [x, y, h] of [[0.89, 0.06, 0.74], [-0.7, 0.06, 0.74], [-0.8, 0.04, 0.72]]) add('body', 'black', box(0.012, h, 0.006), M(x, y, s * 0.933));   // door and bed seams
    add(DOOR, 'black', box(1.58, 0.012, 0.006), M(0.095, -0.3, s * 0.933));
    add(DOOR, 'bare', rbox(0.11, 0.025, 0.025, 0.008), M(-0.56, 0.3, s * 0.94));                                  // door handle
    for (const y of [0.25, -0.1]) add('body', 'frame', box(0.06, 0.07, 0.015), M(0.86, y, s * 0.937));             // hinges
    add(DOOR, 'black', box(1.6, 0.02, 0.03), M(0.09, 0.435, s * 0.915));                                           // window seal
    add('body', 'paint', beam(V(0.9, 0.43, s * 0.86), V(0.585, 0.995, s * 0.79), 0.06, 0.06));                      // A pillar
    add('body', 'paint', beam(V(-0.735, 0.43, s * 0.865), V(-0.725, 0.995, s * 0.8), 0.06, 0.11, V(1, 0, 0)));     // rear pillar
    add('body', 'black', box(0.03, 0.4, 0.3), M(-2.0, -0.6, s * 0.84));                                              // mud flap
    // side mirror
    add('body', 'steel', beam(V(0.84, 0.45, s * 0.91), V(0.8, 0.56, s * 1.06), 0.022, 0.022));
    add('body', 'black', rbox(0.05, 0.2, 0.13, 0.015), M(0.785, 0.58, s * 1.08));
    add('body', 'mirror', new THREE.PlaneGeometry(0.11, 0.18).rotateY(-Math.PI / 2), M(0.758, 0.58, s * 1.08));
    // bed: wheel tubs, rail caps, taillights
    add('body', 'paintIn', box(1.0, 0.22, 0.26), M(-1.45, 0.13, s * 0.75));
    add('body', 'black', box(1.8, 0.02, 0.07), M(-1.69, 0.41, s * 0.905));
    add('body', 'tl', box(0.02, 0.26, 0.07), M(-2.592, 0.2, s * 0.885));
    add('body', 'black', box(0.03, 0.3, 0.09), M(-2.582, 0.2, s * 0.885));
    // front lamps and signals
    add('body', 'paint', box(0.025, 0.21, 0.23), M(2.468, 0.1, s * 0.66));
    add('body', 'hl', cylX(0.08, 0.02, 20), M(2.485, 0.1, s * 0.66));
    add('body', 'bare', new THREE.TorusGeometry(0.083, 0.008, 6, 20).rotateY(Math.PI / 2), M(2.49, 0.1, s * 0.66));
    add('body', 'amber', box(0.02, 0.05, 0.12), M(2.47, -0.12, s * 0.68));
    add('body', 'black', box(0.06, 0.02, 0.04), M(2.36, 0.39, s * 0.74));                                           // hood latches
  }
  add('body', 'black', box(0.03, 0.31, 1.0), M(2.462, 0.07, 0));                                                     // grille recess
  for (let i = -3; i <= 3; i++) add('body', 'steel', box(0.02, 0.29, 0.025), M(2.475, 0.07, i * 0.13));
  add('body', 'steel', box(0.025, 0.03, 1.02), M(2.476, 0.23, 0));
  // cab: floor, firewall, rear wall, rear window frame, roof, cowl
  add('body', 'floor', box(1.68, 0.04, 1.74), M(0.08, -0.23, 0));
  add('body', 'paintIn', box(0.04, 0.68, 1.74), M(0.935, 0.09, 0));
  add('body', 'paint', box(0.04, 0.78, 1.74), M(-0.76, 0.14, 0));
  for (const s of S2) add('body', 'paint', box(0.05, 0.48, 0.26), M(-0.755, 0.76, s * 0.75));
  add('body', 'paint', box(0.05, 0.06, 1.62), M(-0.755, 0.97, 0));
  add('body', 'paint', rbox(1.42, 0.05, 1.66, 0.025), M(-0.09, 1.025, 0));
  for (const s of S2) add('body', 'black', box(1.4, 0.02, 0.02), M(-0.09, 1.005, s * 0.835));                        // drip rails
  add('body', 'black', box(0.06, 0.025, 1.76), M(0.91, 0.43, 0));                                                    // cowl seal
  add('body', 'paint', box(0.06, 0.05, 1.6), M(0.6, 0.985, 0));                                                      // windshield header
  // glass
  add('glass', 'glassWS', quad(V(0.895, 0.445, -0.835), V(0.895, 0.445, 0.835), V(0.585, 0.985, 0.77), V(0.585, 0.985, -0.77)));
  for (const s of S2) {
    const a = V(0.86, 0.445, s * 0.875), b = V(-0.7, 0.445, s * 0.875), c = V(-0.7, 0.985, s * 0.805), d = V(0.6, 0.985, s * 0.805);
    add(s > 0 ? 'doorR' : 'doorL', 'glass', s > 0 ? quad(a, b, c, d) : quad(b, a, d, c));
  }
  add('glass', 'glass', quad(V(-0.742, 0.52, 0.62), V(-0.742, 0.52, -0.62), V(-0.742, 0.94, -0.62), V(-0.742, 0.94, 0.62)));
  // bed: floor, front wall, tailgate, plate, rear bumper, hitch
  add('body', 'steel', box(1.76, 0.04, 1.76), M(-1.69, 0.0, 0));
  for (let i = 0; i < 6; i++) add('body', 'steel', box(1.74, 0.015, 0.05), M(-1.69, 0.025, -0.75 + i * 0.3));
  add('body', 'paint', box(0.04, 0.42, 1.76), M(-0.8, 0.19, 0));
  add('tailgate', 'paint', box(0.04, 0.68, 1.76), M(-2.56, 0.06, 0));
  add('tailgate', 'plate', new THREE.PlaneGeometry(0.3, 0.15).rotateY(-Math.PI / 2), M(-2.583, -0.05, 0));
  add('body', 'steel', box(0.18, 0.2, 1.84), M(-2.66, -0.36, 0));
  add('body', 'frame', box(0.25, 0.06, 0.06), M(-2.78, -0.4, 0)); add('body', 'bare', new THREE.SphereGeometry(0.03, 10, 8), M(-2.86, -0.35, 0));
  // front bumper and winch
  add('body', 'steel', box(0.24, 0.26, 1.96), M(2.55, -0.33, 0));
  add('body', 'frame', cylZ(0.085, 0.5, 14), M(2.6, -0.21, 0)); add('body', 'steel', box(0.1, 0.12, 0.62), M(2.6, -0.21, 0));
  add('body', 'bare', box(0.04, 0.05, 0.2), M(2.69, -0.27, 0));
  for (const s of S2) add('body', 'wireR', new THREE.TorusGeometry(0.045, 0.014, 6, 12, Math.PI).rotateY(Math.PI / 2).rotateX(Math.PI / 2), M(2.68, -0.4, s * 0.62));

  /* ===== modules ===== */
  // bull bar with two driving lamps
  const bb = (pts) => add('bullbar', 'steel', tube(pts, 0.03, 0.09));
  bb([V(2.64, -0.22, -0.55), V(2.73, 0.36, -0.55), V(2.73, 0.36, 0.55), V(2.64, -0.22, 0.55)]);
  for (const z of [-0.22, 0.22]) bb([V(2.66, -0.22, z), V(2.73, 0.36, z)]);
  for (const s of S2) { bb([V(2.62, -0.22, s * 0.95), V(2.67, 0.24, s * 0.93), V(2.71, 0.3, s * 0.6)]); add('bullbar', 'steel', box(0.04, 0.14, 0.04), M(2.66, 0.25, s * 0.8)); }
  for (const z of [-0.32, 0.32]) { add('bullbar', 'black', cylX(0.075, 0.1, 18), M(2.78, 0.45, z)); add('bullbar', 'hl', cylX(0.066, 0.01, 18), M(2.83, 0.45, z)); add('bullbar', 'steel', box(0.04, 0.06, 0.03), M(2.75, 0.39, z)); }
  // snorkel up the passenger A pillar
  add('snorkel', 'rubber', tube([V(1.1, 0.05, 0.955), V(0.93, 0.36, 0.955), V(0.875, 0.47, 0.92), V(0.6, 0.99, 0.86), V(0.57, 1.16, 0.85)], 0.045, 0.08));
  add('snorkel', 'rubber', rbox(0.2, 0.11, 0.12, 0.03), M(0.61, 1.19, 0.85, 0, 0, -0.15));
  for (const t of [0.25, 0.7]) add('snorkel', 'bare', box(0.06, 0.02, 0.1), M(0.9 - t * 0.3, 0.43 + t * 0.55, 0.88));
  // rock sliders
  for (const s of S2) { add('sliders', 'steel', tube([V(0.92, -0.38, s * 0.97), V(-0.74, -0.38, s * 0.97)], 0.035)); for (const x of [0.6, -0.4]) add('sliders', 'steel', box(0.05, 0.05, 0.5), M(x, -0.38, s * 0.73)); }
  // roof rack
  const rk = (pts, r = 0.02) => add('rack', 'steel', tube(pts, r, 0.08));
  rk([V(0.6, 1.17, -0.8), V(0.6, 1.17, 0.8), V(-0.76, 1.17, 0.8), V(-0.76, 1.17, -0.8), V(0.6, 1.17, -0.8)]);
  for (const x of [-0.42, -0.08, 0.26]) rk([V(x, 1.17, -0.8), V(x, 1.17, 0.8)], 0.016);
  for (const s of S2) { rk([V(0.6, 1.17, s * 0.8), V(0.58, 1.28, s * 0.8), V(-0.74, 1.28, s * 0.8), V(-0.76, 1.17, s * 0.8)]); for (const x of [0.5, -0.1, -0.66]) { add('rack', 'steel', box(0.04, 0.13, 0.04), M(x, 1.105, s * 0.8)); rk([V(x, 1.17, s * 0.8), V(x, 1.28, s * 0.8)], 0.014); } }
  add('rack', 'black', box(0.03, 0.1, 1.5), M(0.66, 1.2, 0, 0, 0, -0.5));                                            // wind deflector
  // light bar on the rack
  add('lightbar', 'black', box(0.08, 0.05, 1.34), M(0.66, 1.3, 0));
  for (const z of [-0.48, -0.16, 0.16, 0.48]) { add('lightbar', 'black', cylX(0.06, 0.08, 18), M(0.7, 1.36, z)); add('lightbar', 'hl', cylX(0.052, 0.01, 18), M(0.745, 1.36, z)); }
  // rack cargo: spare tyre, cans, tarp roll, shovel
  const tireG = () => tireGeometry(), rimG = () => rimGeometry();
  add('rackCargo', 'tire', tireG(), M(-0.36, 1.33, 0.32));
  add('rackCargo', 'rim', rimG(), M(-0.36, 1.33, 0.32));
  add('rackCargo', 'olive', rbox(0.47, 0.16, 0.34, 0.025), M(0.28, 1.27, -0.55));
  add('rackCargo', 'redcan', rbox(0.47, 0.16, 0.34, 0.025), M(0.28, 1.27, -0.18));
  add('rackCargo', 'tarp', cylX(0.12, 0.62, 14), M(-0.38, 1.31, -0.48));
  for (const x of [-0.58, -0.18]) add('rackCargo', 'strap', cylX(0.124, 0.03, 14).rotateZ(Math.PI / 2).rotateY(Math.PI / 2), M(x, 1.31, -0.48));
  add('rackCargo', 'wood', cylX(0.016, 0.95, 8), M(0.05, 1.2, 0.72)); add('rackCargo', 'bare', box(0.26, 0.012, 0.2), M(-0.52, 1.2, 0.72));
  for (const x of [-0.56, -0.16]) add('rackCargo', 'strap', box(0.04, 0.012, 0.8), M(x, 1.385, 0.32));
  // headache rack / roll bar behind the cab
  const rb = (pts) => add('rollbar', 'steel', tube(pts, 0.035, 0.12));
  rb([V(-0.95, 0.42, -0.82), V(-0.95, 1.2, -0.7), V(-0.95, 1.2, 0.7), V(-0.95, 0.42, 0.82)]);
  for (const s of S2) rb([V(-0.95, 1.08, s * 0.72), V(-1.55, 0.42, s * 0.84)]);
  for (const z of [-0.35, 0.35]) { add('rollbar', 'black', cylX(0.06, 0.09, 16), M(-0.95, 1.29, z)); add('rollbar', 'steel', box(0.03, 0.06, 0.03), M(-0.95, 1.23, z)); }
  // bed cargo: water drum, crate, tarp lump, ratchet straps
  add('bedCargo', 'drum', cyl(0.27, 0.82, 20), M(-1.12, 0.43, -0.5));
  for (const y of [0.2, 0.62]) add('bedCargo', 'drum', new THREE.TorusGeometry(0.27, 0.012, 6, 20).rotateX(Math.PI / 2), M(-1.12, y, -0.5));
  add('bedCargo', 'wood', box(0.56, 0.44, 0.5), M(-2.2, 0.24, 0.4));
  for (const y of [0.1, 0.24, 0.38]) add('bedCargo', 'woodD', box(0.57, 0.03, 0.51), M(-2.2, y, 0.4));
  add('bedCargo', 'tarp', lumpy(new THREE.SphereGeometry(0.4, 16, 10).scale(1.2, 0.55, 0.9), 0.08, 3), M(-2.12, 0.18, -0.38));
  add('bedCargo', 'strap', box(0.04, 0.015, 1.7), M(-2.12, 0.475, 0, 0.0)); add('bedCargo', 'strap', box(0.04, 0.015, 1.7), M(-1.12, 0.85, 0));

  /* ===== cab interior ===== */
  // seat
  add('interior', 'vinyl', rbox(0.5, 0.24, 1.6, 0.05), M(-0.45, -0.08, 0));
  add('interior', 'vinyl', rbox(0.14, 0.58, 1.6, 0.05), M(-0.62, 0.33, 0, 0, 0, 0.24));
  add('interior', 'blanket', box(0.52, 0.012, 0.76), M(-0.44, 0.046, 0.4));
  add('interior', 'blanket', box(0.012, 0.56, 0.76), M(-0.545, 0.33, 0.4, 0, 0, 0.24));
  add('interior', 'blanket', box(0.012, 0.15, 0.76), M(-0.193, -0.02, 0.4));
  for (const r of [0.6, -0.6]) add('interior', 'tape', box(0.2, 0.004, 0.048), M(-0.36, 0.043, -0.5, 0, r, 0));
  add('interior', 'trim', beam(V(-0.73, 0.95, -0.8), V(-0.69, -0.05, -0.79), 0.005, 0.045, V(0, 0, 1)));               // seat belt
  // dash
  add('interior', 'dash', box(0.3, 0.32, 1.74), M(0.77, 0.28, 0));
  add('interior', 'dash', rbox(0.4, 0.07, 0.2, 0.03), M(0.71, 0.465, -0.76));
  add('interior', 'dash', rbox(0.4, 0.07, 1.0, 0.03), M(0.71, 0.465, 0.36));
  add('interior', 'dash', box(0.3, 0.05, 0.52), M(0.77, 0.415, -0.4));
  add('interior', 'tape', box(0.17, 0.004, 0.05), M(0.66, 0.501, 0.16, 0, 0.35, 0));
  add('interior', 'tape', box(0.12, 0.004, 0.05), M(0.7, 0.501, 0.62, 0, -0.2, 0));
  add('interior', 'trim', box(0.02, 0.12, 0.34), M(0.615, 0.24, 0.45)); add('interior', 'bare', box(0.012, 0.02, 0.05), M(0.604, 0.29, 0.45));
  add('interior', 'black', box(0.012, 0.06, 0.19), M(0.617, 0.31, 0.02));                                            // empty radio slot
  for (const z of [-0.78, 0.8]) add('interior', 'black', box(0.012, 0.06, 0.1), M(0.617, 0.37, z));                // vents
  add('interior', 'wireR', cable([V(0.63, 0.31, -0.02), V(0.6, 0.29, -0.03), V(0.585, 0.25, 0.0)], 0.004, 8));
  add('interior', 'wireY', cable([V(0.63, 0.31, 0.06), V(0.598, 0.3, 0.07), V(0.59, 0.27, 0.1)], 0.004, 8));
  // instrument cluster (plate coords: A right, B up the plate, N toward the driver)
  const CA = V(0, 0, 1), CB = V(0.43, 0.9, 0).normalize(), CN = V(-0.9, 0.43, 0).normalize(), CO = V(0.585, 0.36, -0.4);
  const CM = basis(CO, CA, CB, CN), cAt = (a, b, c) => new THREE.Matrix4().multiplyMatrices(CM, M(a, b, c));
  add('interior', 'dash', rbox(0.54, 0.22, 0.04, 0.012), cAt(0, 0, -0.02));
  add('interior', 'dash', rbox(0.56, 0.03, 0.12, 0.012), cAt(0, 0.12, 0.04));
  const face = (cx, cy, R, px, py, ps) => { const g = new THREE.CircleGeometry(R, 48), uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, (px + uv.getX(i) * ps) / 1024, 1 - (py + (1 - uv.getY(i)) * ps) / 768); add('interior', 'face', g, cAt(cx, cy, 0.002)); add('interior', 'bare', new THREE.TorusGeometry(R, 0.004, 6, 40), cAt(cx, cy, 0.004)); };
  const G1 = [[-0.09, 0, 0.072, 12, 12, 488], [0.09, 0, 0.072, 524, 12, 488], [-0.205, 0.015, 0.036, 136, 520, 240], [0.205, 0.015, 0.036, 648, 520, 240]];
  for (const [a, b, R, px, py, ps] of G1) face(a, b, R, px, py, ps);
  add('interior', 'lcd', new THREE.PlaneGeometry(0.06, 0.019), cAt(0, -0.078, 0.003));
  const lampAt = (mat, a, b) => add('interior', mat, new THREE.CircleGeometry(0.006, 12), cAt(a, b, 0.003));
  lampAt('lampP', -0.05, -0.08); lampAt('lampB', 0.05, -0.08); lampAt('lampF', -0.205, -0.03);
  // column, pedals, levers
  const W0 = V(0.25, 0.44, -0.4), colBase = V(0.6, 0.29, -0.4), COL = W0.clone().sub(colBase).normalize();
  add('interior', 'dash', beam(colBase, W0.clone().addScaledVector(COL, -0.05), 0.07, 0.07));
  add('interior', 'dash', rbox(0.16, 0.09, 0.1, 0.02), basis(W0.clone().addScaledVector(COL, -0.12), COL.clone().negate(), new THREE.Vector3().crossVectors(V(0, 0, 1), COL.clone().negate()), V(0, 0, 1)));
  add('interior', 'bare', beam(V(0.33, 0.43, -0.36), V(0.3, 0.4, -0.2), 0.01, 0.01)); add('interior', 'black', new THREE.SphereGeometry(0.016, 10, 8), M(0.3, 0.4, -0.2));
  add('interior', 'bare', beam(V(0.33, 0.45, -0.44), V(0.3, 0.47, -0.58), 0.008, 0.008));
  add('interior', 'black', beam(V(0.42, -0.17, -0.07), V(0.26, 0.12, -0.1), 0.018, 0.018)); add('interior', 'black', new THREE.SphereGeometry(0.028, 12, 10), M(0.26, 0.13, -0.1));
  add('interior', 'tape', beam(V(0.32, 0.02, -0.088), V(0.29, 0.075, -0.094), 0.042, 0.042));
  add('interior', 'black', box(0.02, 0.07, 0.08), M(0.7, -0.03, -0.33, 0, 0, 0.5)); add('interior', 'black', box(0.02, 0.11, 0.05), M(0.73, -0.06, -0.48, 0, 0, 0.45));
  add('interior', 'floor', cylX(0.15, 1.1, 14), M(0.3, -0.22, 0));
  add('interior', 'floor', box(0.36, 0.03, 1.7), M(0.8, -0.1, 0, 0, 0, 0.75));
  // doors
  for (const s of S2) {
    add(s > 0 ? 'doorR' : 'doorL', 'trim', box(1.56, 0.62, 0.03), M(0.09, 0.11, s * 0.855));
    add(s > 0 ? 'doorR' : 'doorL', 'dash', box(0.6, 0.15, 0.02), M(0.25, -0.06, s * 0.838));
    add(s > 0 ? 'doorR' : 'doorL', 'dash', rbox(0.3, 0.05, 0.07, 0.015), M(-0.3, 0.18, s * 0.825));
    add(s > 0 ? 'doorR' : 'doorL', 'bare', cylZ(0.016, 0.02, 10), M(-0.05, 0.28, s * 0.835)); add(s > 0 ? 'doorR' : 'doorL', 'bare', box(0.08, 0.012, 0.012), M(-0.01, 0.28, s * 0.825));
    add(s > 0 ? 'doorR' : 'doorL', 'bare', box(0.12, 0.025, 0.02), M(0.3, 0.3, s * 0.835));
    add(s > 0 ? 'doorR' : 'doorL', 'paintIn', box(1.58, 0.02, 0.07), M(0.09, 0.432, s * 0.86));
  }
  // headliner, dome light, torn flap, grab handle
  add('interior', 'fabric', box(1.4, 0.012, 1.6), M(-0.09, 0.993, 0));
  add('interior', 'fabric', box(0.28, 0.008, 0.22), M(-0.42, 0.965, 0.5, 0.0, 0.2, 0.32));
  add('interior', 'trim', box(0.15, 0.02, 0.08), M(-0.3, 0.98, 0));
  add('interior', 'black', tube([V(0.82, 0.62, 0.84), V(0.76, 0.66, 0.79), V(0.7, 0.79, 0.79), V(0.68, 0.84, 0.82)], 0.012, 0.04));
  // visors: road map under the driver's, a photo under the passenger's
  for (const s of S2) add('interior', 'trim', rbox(0.18, 0.016, 0.38, 0.006), M(0.47, 0.977, s * 0.42));
  add('interior', 'paper', new THREE.PlaneGeometry(0.15, 0.24).rotateX(Math.PI / 2).rotateY(Math.PI / 2 + 0.08), M(0.47, 0.967, -0.42));
  add('interior', 'photo', new THREE.PlaneGeometry(0.07, 0.087).rotateX(Math.PI / 2).rotateY(Math.PI / 2 - 0.12), M(0.48, 0.967, 0.34));
  add('interior', 'strap', box(0.012, 0.003, 0.38), M(0.43, 0.966, -0.42));
  // rear-view mirror
  add('interior', 'bare', beam(V(0.592, 0.985, 0), V(0.56, 0.92, 0), 0.012, 0.012));
  add('interior', 'dash', rbox(0.03, 0.065, 0.24, 0.01), M(0.555, 0.9, 0));
  add('interior', 'mirror', new THREE.PlaneGeometry(0.22, 0.055).rotateY(-Math.PI / 2), M(0.539, 0.9, 0));
  // dash clutter: compass, rag, flashlight, notebook, cassette tray
  add('interior', 'dash', cyl(0.042, 0.022, 18), M(0.66, 0.511, 0.14));
  add('interior', 'jug', new THREE.SphereGeometry(0.037, 18, 10, 0, TAU, 0, Math.PI / 2), M(0.66, 0.522, 0.14));
  add('interior', 'rag', lumpy(new THREE.SphereGeometry(0.08, 14, 10).scale(1.4, 0.32, 1), 0.18, 5), M(0.74, 0.515, 0.6));
  add('interior', 'black', cylZ(0.019, 0.17, 12), M(0.62, 0.52, 0.76, 0, 0.3, 0)); add('interior', 'bare', cylZ(0.022, 0.03, 12), M(0.65, 0.52, 0.68, 0, 0.3, 0));
  add('interior', 'leather', box(0.12, 0.016, 0.17), M(0.76, 0.51, 0.32, 0, 0.3, 0));
  add('interior', 'black', box(0.09, 0.01, 0.13), M(0.62, 0.502, 0.42));
  // improvised radio under the dash: zip-tied box, tape, loose wiring, CB handset on a hook
  add('radio', 'steel', rbox(0.16, 0.055, 0.21, 0.01), M(0.68, 0.075, 0.03));
  add('radio', 'black', box(0.004, 0.034, 0.12), M(0.599, 0.082, 0.0));
  add('radio', 'radio', new THREE.PlaneGeometry(0.1, 0.025).rotateY(-Math.PI / 2), M(0.5965, 0.083, 0.0));
  for (const z of [-0.06, 0.1]) add('radio', 'bare', box(0.015, 0.045, 0.02), M(0.66, 0.125, z));                 // brackets
  add('radio', 'tape', box(0.165, 0.062, 0.03), M(0.68, 0.075, -0.06));
  for (const z of [0.085, 0.11]) add('radio', 'black', cylX(0.011, 0.016, 12), M(0.594, 0.07, z));
  add('radio', 'black', cylX(0.014, 0.016, 12), M(0.594, 0.07, -0.05));
  add('radio', 'wireR', cable([V(0.74, 0.07, 0.11), V(0.8, 0.0, 0.12), V(0.84, 0.06, 0.2), V(0.82, 0.12, 0.28)], 0.0045));
  add('radio', 'wireK', cable([V(0.62, 0.06, -0.07), V(0.58, -0.06, -0.09), V(0.6, -0.04, -0.2), V(0.65, 0.11, -0.24)], 0.0045));
  add('radio', 'wireY', cable([V(0.66, 0.08, 0.13), V(0.7, 0.1, 0.45), V(0.8, 0.3, 0.8), V(0.82, 0.43, 0.835), V(0.7, 0.7, 0.82), V(0.61, 0.93, 0.79)], 0.004, 60));
  for (const p of [V(0.76, 0.56, 0.83), V(0.65, 0.84, 0.8)]) add('radio', 'tape', box(0.05, 0.05, 0.012), M(p.x, p.y, p.z, 0, 0, 1.0));
  add('radio', 'bare', box(0.02, 0.012, 0.03), M(0.62, 0.17, 0.26));
  add('radio', 'black', rbox(0.035, 0.085, 0.055, 0.012), M(0.6, 0.115, 0.26));
  add('radio', 'black', coil([V(0.6, 0.07, 0.26), V(0.57, -0.02, 0.22), V(0.585, 0.02, 0.15), V(0.6, 0.06, 0.12)], 0.008, 0.0025, 18));
  // passenger seat: water jug (level follows the water), backpack, road atlas
  add('interior', 'jug', cyl(0.085, 0.3, 20), M(-0.42, 0.2, 0.3));
  add('interior', 'redcan', cyl(0.025, 0.03, 10), M(-0.42, 0.365, 0.3));
  add('interior', 'olive', rbox(0.2, 0.36, 0.3, 0.06), M(-0.5, 0.24, 0.62, 0, 0, 0.25));
  add('interior', 'black', box(0.03, 0.3, 0.04), M(-0.4, 0.25, 0.52, 0, 0, 0.25)); add('interior', 'black', box(0.03, 0.3, 0.04), M(-0.4, 0.25, 0.72, 0, 0, 0.25));
  add('interior', 'paper', box(0.22, 0.012, 0.28), M(-0.36, 0.048, 0.02, 0, 0.25, 0));

  /* ===== merge static buckets into meshes ===== */
  const modules = {};
  for (const [mod, mats] of B) {
    const grp = new THREE.Group(); grp.name = mod; modules[mod] = grp; group.add(grp);
    for (const [mk2, geos] of mats) { const m = new THREE.Mesh(merge(geos), MAT[mk2]); m.name = mod + ':' + mk2; grp.add(m); }
  }

  /* ===== moving parts ===== */
  const P = {};
  // doors swing on their front hinges, the tailgate drops on its bottom edge. Geometry stays in truck coordinates
  // (the paint shader reads them): pivot at the hinge, the part offset back by the hinge.
  const HINGES = { doorL: [V(0.89, 0, -0.93), 'y', -1.15], doorR: [V(0.89, 0, 0.93), 'y', 1.15], tailgate: [V(-2.56, -0.28, 0), 'z', 1.52] };
  P.hinges = {};
  for (const [k, [p, axis, open]] of Object.entries(HINGES)) {
    const grp = modules[k], pv = new THREE.Group(); pv.name = k + 'Hinge';
    group.remove(grp); pv.position.copy(p); grp.position.copy(p).negate(); pv.add(grp); group.add(pv);
    P.hinges[k] = { pv, axis, open, a: 0, target: 0 };
  }
  const mesh = (geo, mat, parent = group, m) => { const o = new THREE.Mesh(geo, MAT[mat]); if (m) o.applyMatrix4(m); parent.add(o); return o; };
  // wheels: axis along z, outer face +z on the right
  const wheels = [];
  const wpos = [[1.55, -0.1, 0.84], [1.55, -0.1, -0.84], [-1.45, -0.1, 0.84], [-1.45, -0.1, -0.84]];
  const tGeo = tireGeometry(), rR = rimGeometry().rotateX(Math.PI / 2), rL = rR.clone().rotateY(Math.PI);
  const tireMesh = tGeo.clone().rotateX(Math.PI / 2);
  for (const [, , z] of wpos) { const wg = new THREE.Group(); mesh(tireMesh, 'tire', wg); mesh(z > 0 ? rR : rL, 'rim', wg); group.add(wg); wheels.push(wg); }
  tGeo.dispose();
  // steering wheel: local z toward the driver along the column
  const swX = V(0, 0, 1), swZ = COL.clone(), swY = new THREE.Vector3().crossVectors(swZ, swX);
  const swO = new THREE.Object3D(); swO.applyMatrix4(basis(W0, swX, swY, swZ)); group.add(swO);
  const sw = new THREE.Group(); swO.add(sw); P.steer = sw;
  const swParts = [new THREE.TorusGeometry(0.19, 0.017, 10, 48), cylZ(0.05, 0.05, 18).translate(0, 0, -0.01)];
  for (const a of [0, Math.PI, -Math.PI / 2]) swParts.push(beam(V(Math.cos(a) * 0.045, Math.sin(a) * 0.045, -0.02), V(Math.cos(a) * 0.18, Math.sin(a) * 0.18, 0), 0.03, 0.012, V(0, 0, 1)));
  mesh(merge(swParts), 'dash', sw);
  mesh(new THREE.TorusGeometry(0.19, 0.021, 8, 16, 0.6).rotateZ(Math.PI / 2 - 0.3), 'tape', sw);
  mesh(cylZ(0.03, 0.012, 16).translate(0, 0, 0.018), 'bare', sw);
  // needles
  P.needles = G1.map(([a, b, R], i) => { const o = new THREE.Object3D(); o.applyMatrix4(cAt(a, b, 0.006)); group.add(o); const n = mesh(merge([box(0.004, R * 0.92, 0.002).translate(0, R * 0.38, 0), cylZ(R * 0.1, 0.004, 12)]), 'needle', o); return n; });
  // wipers
  P.wipers = WIPERS.map((pv) => {
    const o = new THREE.Object3D(); o.applyMatrix4(basis(pv, V(0, 0, 1), WSN.clone(), WSU.clone())); group.add(o);
    const arm = new THREE.Group(); o.add(arm);
    mesh(merge([box(WIPE_L, 0.008, 0.012).translate(WIPE_L / 2, 0.02, 0), box(WIPE_L - 0.07, 0.012, 0.008).translate(WIPE_L / 2 + 0.02, 0.008, 0), cyl(0.014, 0.03).translate(0, 0.01, 0)]), 'black', arm);
    return arm;
  });
  // compass card
  P.card = mesh(cyl(0.03, 0.006, 24), 'card', group, M(0.66, 0.527, 0.14));
  // charm under the mirror: string, bead, brass ring and a feather
  P.charm = new THREE.Group(); P.charm.position.set(0.548, 0.866, 0.05); group.add(P.charm);
  mesh(cyl(0.0015, 0.11, 4).translate(0, -0.055, 0), 'black', P.charm);
  mesh(new THREE.SphereGeometry(0.012, 10, 8).translate(0, -0.112, 0), 'wood', P.charm);
  mesh(new THREE.TorusGeometry(0.014, 0.003, 6, 14).translate(0, -0.135, 0), 'brass', P.charm);
  mesh(cyl(0.012, 0.08, 6, 0.001).scale(1, 1, 0.25).translate(0, -0.17, 0), 'feather', P.charm);
  // antenna whip on the passenger front fender, with a rag flag
  P.ant = new THREE.Group(); P.ant.position.set(1.95, 0.38, 0.86); group.add(P.ant);
  mesh(cyl(0.004, 1.15, 5, 0.0025).translate(0, 0.575, 0), 'black', P.ant);
  mesh(new THREE.PlaneGeometry(0.16, 0.08).translate(-0.08, 1.1, 0), 'flag', P.ant);
  mesh(cyl(0.015, 0.04, 8), 'black', P.ant);
  // water level in the jug
  P.water = mesh(cyl(0.079, 0.28, 18).translate(0, 0.14, 0), 'water', group, M(-0.42, 0.055, 0.3));
  // inventory you can see: jerry cans in the bed, bottles in the footwell, scrap in the bed, tapes on the dash
  P.cans = [0, 1, 2, 3].map((i) => mesh(rbox(0.16, 0.47, 0.34, 0.025), i % 2 ? 'redcan' : 'olive', modules.bedCargo || group, M(-0.98 - i * 0.19, 0.255, 0.42)));
  P.bottles = [0, 1, 2, 3].map((i) => mesh(cylX(0.035, 0.22, 10), 'jug', group, M(0.42 + (i % 2) * 0.05, -0.175, 0.2 + i * 0.09, 0, 0.2 * (i - 1.5), 0)));
  P.scrap = [0, 1, 2, 3, 4].map((i) => mesh(i % 2 ? box(0.3, 0.05, 0.2) : cylX(0.04, 0.4, 8), 'frame', group, M(-1.75 - (i % 3) * 0.12, 0.06 + i * 0.04, -0.1 + (i % 2) * 0.12, 0.2 * i, 0.7 * i, 0.15 * i)));
  P.tapes = [0, 1, 2, 3, 4, 5].map((i) => { const t = mesh(box(0.064, 0.012, 0.1), 'cassette', group, M(0.62, 0.513 + i * 0.013, 0.42, 0, (i * 0.37) % 0.3 - 0.15, 0)); mesh(box(0.05, 0.002, 0.07).translate(0, 0.007, 0), 'label', t); return t; });

  // layers: everything on L_TRUCK, opaque things on L_MASK too; all opaque parts cast and receive shadows
  group.traverse((o) => {
    if (!o.isMesh) return;
    o.layers.set(L_TRUCK);
    if (!o.material.transparent) { o.layers.enable(L_MASK); o.castShadow = true; o.receiveShadow = true; }
  });

  /* ===== state and animation ===== */
  const ST = {
    dirt: 0.42, mud: 0.35, dirtTotal: 0, temp: 0.3, fuel: 0.6,
    wiping: false, wt: 0, wash: 0, wa: 0, rainAge: new Float32Array(WBINS * 2).fill(99), wipeAt: new Float32Array(WBINS * 2).fill(-0.08),
    pv: new THREE.Vector3(), acc: new THREE.Vector3(), head: new THREE.Vector3(), headV: new THREE.Vector3(),
    charm: [0, 0, 0, 0], ant: [0, 0, 0, 0], radioT: 0, radioKey: '', lcdKey: '', units,
  };
  const qi = new THREE.Quaternion(), _a = new THREE.Vector3(), _g = new THREE.Vector3();

  function drawRadio(on, name, n, t) {
    const g = radio.g; g.fillStyle = '#080605'; g.fillRect(0, 0, 256, 64);
    if (!on) { g.fillStyle = '#1c130b'; g.font = `700 24px ${FONT}`; g.fillText('-- --', 14, 38); radio.tex.needsUpdate = true; return; }
    g.fillStyle = '#ffae4a'; g.shadowColor = '#ff8a20'; g.shadowBlur = 6; g.font = `800 25px ${FONT}`;
    const txt = name.toUpperCase() + '   ', w = g.measureText(txt).width, off = w > 200 ? (t * 30) % w : 0;
    g.save(); g.beginPath(); g.rect(10, 0, 200, 64); g.clip(); g.fillText(txt, 12 - off, 30); if (w > 200) g.fillText(txt, 12 - off + w, 30); g.restore();
    g.font = `700 14px ${FONT}`; g.fillText(n === 0 ? 'FM 88.1' : 'TAPE ' + n, 14, 54);
    for (let i = 0; i < 4; i++) { const h = 4 + Math.abs(Math.sin(t * (3 + i * 1.7) + i)) * 18 * (0.6 + 0.4 * Math.sin(t * 0.7 + i)); g.fillRect(216 + (i % 4) * 9, 58 - h, 6, h); }
    g.shadowBlur = 0; radio.tex.needsUpdate = true;
  }
  function drawLCD(gear, odo, units2) {
    const g = lcd.g; g.fillStyle = '#9fb59a'; g.fillRect(0, 0, 128, 40);
    g.fillStyle = '#1b2418'; g.font = `800 26px ${FONT}`; g.fillText(gear, 6, 31);
    g.font = `700 17px ${FONT}`; g.textAlign = 'right'; g.fillText(odo, 122, 29); g.textAlign = 'left';
    lcd.tex.needsUpdate = true;
  }
  drawRadio(false, '', 0, 0); drawLCD('P', '000000', units);

  const spring = (s, tx, tz, w2, c, dt) => {   // 2-axis damped spring: s = [angleX, angleZ, velX, velZ]
    s[2] += (-w2 * (s[0] - tx) - c * s[2]) * dt; s[3] += (-w2 * (s[1] - tz) - c * s[3]) * dt;
    s[0] += s[2] * dt; s[1] += s[3] * dt;
  };

  const rig = {
    group, wheels, hl: MAT.hl, tl: MAT.tl, mats: MAT, modules, parts: P, state: ST,
    eye: V(-0.26, 0.77, -0.4), hoodEye: V(1.3, 0.82, 0.0),
    setPaint(p) {
      MAT.paint.userData.u.uBase.value.set(p.base); MAT.paint.userData.u.uAccent.value.set(p.accent); MAT.paint.userData.u.uScheme.value = p.scheme; MAT.paint.userData.u.uWear.value = p.wear;
      MAT.paintIn.userData.u.uBase.value.set(p.base); MAT.paintIn.userData.u.uWear.value = p.wear * 0.6;
    },
    /* doors and tailgate: k = 'doorL' (driver), 'doorR', 'tailgate'. open() eases there in update(). */
    setDoor(k, open) { P.hinges[k].target = open ? 1 : 0; },
    doorOpen(k) { return P.hinges[k].target > 0.5; },
    doorAmount(k) { return P.hinges[k].a; },
    setParts(o) { for (const k in o) if (modules[k]) modules[k].visible = !!o[k]; },
    setUnits(u) { if (u === ST.units) return; ST.units = u; drawGauges(gauges.g, u); gauges.tex.needsUpdate = true; },
    redrawGauges() { drawGauges(gauges.g, ST.units); gauges.tex.needsUpdate = true; },
    wash() { ST.wash = 3; },
    /* s: { v (Vehicle), dt, speed (m/s along the truck), rpm, gear, steerA, fuel (0..1), water (0..1), cond (0..100), inv,
            radioOn, station, stationName, lights, boost, heading (rad, 0 = north, clockwise), night (0..1), rain, dust, offroad, surf, odo (m) } */
    update(dt, s) {
      if (dt <= 0) return;
      for (const h of Object.values(P.hinges)) {
        if (h.a === h.target) continue;
        h.a = h.target > h.a ? Math.min(h.target, h.a + dt / 0.45) : Math.max(h.target, h.a - dt / 0.4);
        const e = h.a * h.a * (3 - 2 * h.a); h.pv.rotation[h.axis] = h.open * e;
      }
      const v = s.v;
      // acceleration in the truck frame (with gravity): drives the head, the charm and the antenna
      qi.copy(v.q).invert();
      _a.copy(v.v).sub(ST.pv).divideScalar(Math.max(dt, 1e-3)); ST.pv.copy(v.v);
      if (_a.lengthSq() > 2500) _a.setLength(50);
      _a.applyQuaternion(qi);
      ST.acc.lerp(_a, 1 - Math.exp(-14 * dt));
      _g.set(0, -9.81, 0).applyQuaternion(qi).sub(ST.acc);              // apparent gravity in the cab
      // driver's head: a stiff spring that lags the cab (brake: lean forward, corner: lean out, bumps: bob)
      const tx = clamp(-ST.acc.x * 0.0035, -0.05, 0.05), ty = clamp(-ST.acc.y * 0.0025, -0.035, 0.035), tz = clamp(-ST.acc.z * 0.003, -0.04, 0.04);
      ST.headV.x += (-110 * (ST.head.x - tx) - 14 * ST.headV.x) * dt; ST.headV.y += (-160 * (ST.head.y - ty) - 16 * ST.headV.y) * dt; ST.headV.z += (-110 * (ST.head.z - tz) - 14 * ST.headV.z) * dt;
      ST.head.addScaledVector(ST.headV, dt); ST.head.clampScalar(-0.07, 0.07);
      // charm: a pendulum hanging along the apparent gravity
      const gl = _g.length() || 1;
      spring(ST.charm, Math.atan2(-_g.z, -_g.y), Math.atan2(_g.x, -_g.y), 9.81 / 0.13 * (gl / 9.81), 0.9, Math.min(dt, 0.03));
      P.charm.rotation.set(clamp(ST.charm[0], -1.2, 1.2), 0, clamp(ST.charm[1], -1.2, 1.2));
      // antenna: a springy whip
      spring(ST.ant, clamp(-ST.acc.z * 0.02, -0.5, 0.5), clamp(ST.acc.x * 0.025 + Math.max(0, s.speed) * 0.006, -0.6, 0.6), 70, 2.2, Math.min(dt, 0.03));
      ST.ant[2] += (Math.random() - 0.5) * Math.abs(ST.acc.y) * 0.05 * dt * 60;
      P.ant.rotation.set(ST.ant[0], 0, ST.ant[1]);

      // steering wheel (about 1.2 turns lock to lock each way)
      P.steer.rotation.z = -v.steerA * 12;
      // gauges
      const kmh = ST.units !== 'mph', spd = Math.abs(s.speed) * (kmh ? 3.6 : 2.237), top = kmh ? 200 : 120;
      const jitter = s.offroad ? (Math.random() - 0.5) * 0.01 * Math.min(1, s.speed / 10) : 0;
      const ang = (f, a0, sw) => (-(a0 + sw * clamp(f, -0.01, 1.03))) * Math.PI / 180;
      ST.fuel += (s.fuel - ST.fuel) * Math.min(1, dt * 0.8);
      const heat = 0.45 + 0.12 * (v.ctl.thr || 0) + (s.boost ? 0.18 : 0) + clamp((s.rpm - 4500) / 2000, 0, 1) * 0.15 - (1 - Math.min(1, s.speed / 8)) * 0.05;
      ST.temp += (heat - ST.temp) * Math.min(1, dt * 0.08);
      P.needles[0].rotation.z = ang(spd / top + jitter, -135, 270);
      P.needles[1].rotation.z = ang(s.rpm / 7000 + jitter * 0.5, -135, 270);
      P.needles[2].rotation.z = ang(ST.fuel, -50, 100);
      P.needles[3].rotation.z = ang(ST.temp, -50, 100);
      MAT.face.emissiveIntensity = s.lights ? 0.55 : 0;
      MAT.lcd.emissiveIntensity = s.lights ? 0.6 : 0.12;
      MAT.lampP.emissiveIntensity = s.boost ? 3 : 0; MAT.lampB.emissiveIntensity = s.lights ? 2.5 : 0; MAT.lampF.emissiveIntensity = s.fuel < 0.15 ? 3 * (0.6 + 0.4 * Math.sin(s.t * 6)) : 0;
      const gear = s.gear === 0 ? 'R' : Math.abs(s.speed) < 0.3 && (v.ctl.thr || 0) < 0.05 ? 'N' : 'D' + s.gear;
      const odo = String(Math.floor(s.odo / (kmh ? 1000 : 1609.34)) % 1000000).padStart(6, '0'), lk = gear + odo;
      if (lk !== ST.lcdKey) { ST.lcdKey = lk; drawLCD(gear, odo, ST.units); }
      // radio display (about 8 updates a second while on)
      ST.radioT -= dt;
      const rk2 = s.radioOn + '|' + s.stationName;
      if (rk2 !== ST.radioKey || (s.radioOn && ST.radioT <= 0)) { ST.radioKey = rk2; ST.radioT = 0.12; drawRadio(s.radioOn, s.stationName || '', s.station, s.t); }
      MAT.radio.emissiveIntensity = s.radioOn ? 1.4 : 0.4;
      // compass card points north
      P.card.rotation.y = s.heading;
      // water jug and inventory
      P.water.scale.y = Math.max(0.02, s.water); P.water.visible = s.water > 0.01;
      const inv = s.inv || {};
      P.cans.forEach((m, i) => { m.visible = i < (inv.cans || 0); });
      P.bottles.forEach((m, i) => { m.visible = i < (inv.bottles || 0); });
      P.scrap.forEach((m, i) => { m.visible = i < (inv.scrap || 0); });
      P.tapes.forEach((m, i) => { m.visible = i < (inv.tapes || 0); });

      // dirt: off-road driving and dust storms add, rain washes; the paint gets mud from below
      const sp = Math.abs(s.speed);
      let add2 = 0;
      if (s.offroad && sp > 2) add2 += dt * Math.min(1, sp / 15) * (s.surf === 2 ? 0.006 : s.surf === 3 ? 0.0015 : 0.0035);
      add2 += dt * s.dust * 0.004;
      ST.dirt = clamp(ST.dirt + add2 - dt * s.rain * 0.0015, 0, 1); ST.dirtTotal += add2;
      ST.mud = clamp(ST.mud + (s.offroad && sp > 2 ? add2 * 1.2 : 0) - dt * s.rain * 0.002, 0, 1);
      SH.uTDirt.value = ST.mud; SH.uTDust.value = clamp(ST.dirt * 0.9 + 0.1, 0, 1);
      GU.uDirtW.value = ST.dirt; GU.uRain.value = s.rain; GU.uCrackA.value = clamp((72 - s.cond) / 45, 0, 1);

      // wipers: on while it rains, three sweeps (with washer) on demand
      const auto = s.rain > 0.2;
      if (!ST.wiping && (auto || ST.wash > 0)) { ST.wiping = true; ST.wt = 0; }
      let a = 0;
      if (ST.wiping) {
        ST.wt += dt; const ph = ST.wt / 1.25;
        if (ph >= 1) { ST.wt = 0; if (ST.wash > 0) ST.wash--; if (!auto && ST.wash <= 0) ST.wiping = false; }
        a = ST.wiping ? WIPE_A * (1 - Math.cos(Math.min(ph, 1) * TAU)) / 2 : 0;
      }
      const lo = Math.min(a, ST.wa), hi = Math.max(a, ST.wa);
      for (let i = 0; i < WBINS * 2; i++) ST.rainAge[i] += dt;
      if (hi > 1e-3) {
        const i0 = Math.max(0, Math.floor(lo / WIPE_A * (WBINS - 1))), i1 = Math.min(WBINS - 1, Math.ceil(hi / WIPE_A * (WBINS - 1)));
        for (let r = 0; r < 2; r++) for (let i = i0; i <= i1; i++) { ST.rainAge[r * WBINS + i] = 0; if (ST.wash > 0 || ST.dirtTotal - ST.wipeAt[r * WBINS + i] < 0.05) ST.wipeAt[r * WBINS + i] = ST.dirtTotal; }
      }
      ST.wa = a;
      for (const w of P.wipers) w.rotation.y = -a;
      for (let i = 0; i < WBINS * 2; i++) { wipeData[i * 4] = Math.min(255, ST.rainAge[i] * 32); wipeData[i * 4 + 1] = clamp((ST.dirtTotal - ST.wipeAt[i]) * 255, 0, 255); }
      wipeTex.needsUpdate = true;
    },
  };
  return rig;
}

/* tyre (axis along y, as built by the lathe) with chunky tread blocks */
function tireGeometry() {
  const prof = [[0.21, -0.14], [0.3, -0.155], [0.35, -0.152], [0.376, -0.135], [0.388, -0.1], [0.388, 0.1], [0.376, 0.135], [0.35, 0.152], [0.3, 0.155], [0.21, 0.14]].map(([r, y]) => new THREE.Vector2(r, y));
  const parts = [new THREE.LatheGeometry(prof, 36)];
  const n = 26;
  for (let k = 0; k < n; k++) for (const side of [-1, 1]) {
    const a = (k + (side > 0 ? 0.5 : 0)) / n * TAU;
    parts.push(box(0.03, 0.105, 0.072).applyMatrix4(M(Math.cos(a) * 0.39, side * 0.058, Math.sin(a) * 0.39, 0, -a, 0)));
  }
  for (let k = 0; k < n; k++) for (const side of [-1, 1]) {   // sidewall lugs
    const a = (k + 0.25) / n * TAU;
    parts.push(box(0.05, 0.02, 0.05).applyMatrix4(M(Math.cos(a) * 0.365, side * 0.142, Math.sin(a) * 0.365, 0, -a, 0)));
  }
  return merge(parts);
}
/* steel wheel (axis along y, outer face +y): dish, lip, hub cap, lug nuts, holes */
function rimGeometry() {
  const prof = [[0.0, 0.1], [0.055, 0.1], [0.065, 0.075], [0.09, 0.06], [0.185, 0.06], [0.2, 0.085], [0.215, 0.12], [0.225, 0.135], [0.225, 0.0]].map(([r, y]) => new THREE.Vector2(r, y));
  const parts = [new THREE.LatheGeometry(prof, 28)];
  for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; parts.push(cyl(0.012, 0.022, 6).translate(Math.cos(a) * 0.08, 0.072, Math.sin(a) * 0.08)); }
  return merge(parts);
}
