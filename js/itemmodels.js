/* =====================================================================
   DUSTLINE item models and icons (docs/INVENTORY.md section 9).
   Loads the .glb named by `model` in data/items.json (Y up, front +Z,
   origin at the bottom centre, real size in metres) and renders one
   inventory icon per model, offscreen, at the item's grid aspect.
   Items without a model keep the purple-black checker look.
   ===================================================================== */
import * as THREE from './three.module.js';
import { GLTFLoader } from './GLTFLoader.js';

export const MODELS = new Map();   // id -> THREE.Object3D (as loaded; clone it for use)
export const ICONS = new Map();    // id -> PNG data URL, drawn for rot 0 (gridW x gridH)

export async function loadItemModels(cat) {
  const loader = new GLTFLoader();
  const list = [...cat.items.values()].filter((d) => d.model);
  await Promise.all(list.map((d) => loader.loadAsync(d.model).then((g) => {
    g.scene.traverse((m) => { if (m.isMesh && m.material.map) { m.material.map.magFilter = THREE.NearestFilter; m.material.map.minFilter = THREE.NearestFilter; m.material.map.generateMipmaps = false; } });
    MODELS.set(d.id, g.scene);
  }).catch((e) => console.warn('item model ' + d.id + ':', e.message || e))));
  return MODELS.size;
}

/* the view of a model that fits its grid cells best: each face of the box toward the camera,
   turned 0 or 90 degrees in the picture (45 for square cells), then tipped a little for depth */
const BASES = [new THREE.Euler(0, 0, 0), new THREE.Euler(Math.PI / 2, 0, 0), new THREE.Euler(0, Math.PI / 2, 0)];
const TILT = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.32, -0.42, 0, 'XYZ'));

export function renderIcons(cat, cs) {
  if (!MODELS.size) return 0;
  const cv = document.createElement('canvas');
  const r = new THREE.WebGLRenderer({ canvas: cv, alpha: true, antialias: true, preserveDrawingBuffer: true });
  r.outputColorSpace = THREE.SRGBColorSpace; r.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  // a soft sky-over-ground room so metal reads as metal
  const env = new THREE.Scene(), eg = new THREE.SphereGeometry(10, 24, 12), col = [];
  for (let i = 0; i < eg.attributes.position.count; i++) { const y = eg.attributes.position.getY(i) / 10, c = new THREE.Color().lerpColors(new THREE.Color(0x3b3530), new THREE.Color(0xf4efe6), THREE.MathUtils.smoothstep(y, -0.3, 0.6)); col.push(c.r, c.g, c.b); }
  eg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  env.add(new THREE.Mesh(eg, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const pm = new THREE.PMREMGenerator(r), envRT = pm.fromScene(env, 0.02);
  scene.environment = envRT.texture;
  scene.add(new THREE.AmbientLight(0xffffff, 0.35));
  const sun = new THREE.DirectionalLight(0xfff4e0, 2.2); sun.position.set(-2, 3, 4); scene.add(sun);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
  cam.position.set(0, 0, 20); cam.lookAt(0, 0, 0);
  const pivot = new THREE.Group(); scene.add(pivot);
  const box = new THREE.Box3(), sz = new THREE.Vector3(), ctr = new THREE.Vector3(), q = new THREE.Quaternion(), qr = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
  for (const [id, src] of MODELS) {
    const d = cat.get(id), W = d.gridW * cs * 2, H = d.gridH * cs * 2, want = W / H;
    const m = src.clone(); pivot.add(m);
    // pick the view: closest picture aspect to the cells, bigger faces win ties
    let best = null;
    for (let b = 0; b < BASES.length; b++) for (const roll of want > 0.99 && want < 1.01 ? [0, Math.PI / 2, Math.PI / 4] : [0, Math.PI / 2]) {
      q.setFromEuler(BASES[b]); qr.setFromAxisAngle(Z, roll); pivot.quaternion.copy(TILT).multiply(qr).multiply(q);
      pivot.updateMatrixWorld(true); box.setFromObject(m, true); box.getSize(sz);
      const score = Math.abs(Math.log(sz.x / sz.y / want)) - 0.25 * (sz.x * sz.y) / Math.max(sz.x * sz.x, sz.y * sz.y) + (roll === Math.PI / 4 ? 0.15 : 0) + b * 0.04;
      if (!best || score < best.score) best = { score, q: pivot.quaternion.clone() };
    }
    pivot.quaternion.copy(best.q); pivot.updateMatrixWorld(true);
    box.setFromObject(m, true); box.getSize(sz); box.getCenter(ctr);
    const pad = 1.12, hw = Math.max(sz.x / 2, sz.y / 2 * want) * pad, hh = hw / want;
    cam.left = ctr.x - hw; cam.right = ctr.x + hw; cam.top = ctr.y + hh; cam.bottom = ctr.y - hh; cam.updateProjectionMatrix();
    r.setSize(W, H, false); r.render(scene, cam);
    ICONS.set(id, cv.toDataURL('image/png'));
    pivot.remove(m);
  }
  envRT.dispose(); pm.dispose(); eg.dispose(); r.dispose(); r.forceContextLoss();
  return ICONS.size;
}
