/* =====================================================================
   DUSTLINE live map fetcher (Web Worker).
   Downloads AWS Terrarium elevation tiles and OpenMapTiles vector tiles
   (OpenFreeMap), keeps the raw bytes in IndexedDB, decodes them and posts
   compact typed arrays to the main thread. The main thread installs every
   tile into its own world core and into every build worker (core.addDem /
   core.addVec), so all cores see the same data.

   Vector tile output (z13 or z14), all positions in LCC world metres:
     roads: { n, cls:Uint8Array, br:Uint8Array (1 bridge, 2 tunnel), names:[],
              off:Uint32Array(n+1), xy:Float64Array (x,y pairs),
              cs/ce:Float64Array  neighbour tile key at a piece end on the
              tile border, -1 otherwise }
     bld:  Float64Array  [cx, cy, w, d, yaw, height(0 = unknown)] per building
     fuel: Float64Array  [x, y] per fuel station
   ===================================================================== */
importScripts('core.js');
const C = self.WorldCore;
const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const OFM_JSON = 'https://tiles.openfreemap.org/planet';
let VEC_URL = null;

/* ---------------- raw tile cache (IndexedDB) ---------------- */
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res) => {
    try {
      const r = indexedDB.open('dustline-tiles', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('raw');
      r.onsuccess = () => res(r.result); r.onerror = () => res(null);
    } catch (e) { res(null); }
  });
  return dbp;
}
async function idbGet(k) {
  const d = await db(); if (!d) return null;
  return new Promise((res) => { try { const q = d.transaction('raw').objectStore('raw').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); } catch (e) { res(null); } });
}
async function idbPut(k, v) { const d = await db(); if (!d) return; try { d.transaction('raw', 'readwrite').objectStore('raw').put(v, k); } catch (e) { /* quota: fine */ } }

const EMPTY = new ArrayBuffer(0);
/* bytes for a URL: cache, then network with backoff. EMPTY = no data there, null = failed */
async function getRaw(url, useCache = true, tries = 4) {
  if (useCache) { const c = await idbGet(url); if (c) return c; }
  for (let a = 0; a < tries; a++) {
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), 20000); // a hung request must not stall the world
    try {
      const r = await fetch(url, { signal: ac.signal });
      if (r.status === 204 || r.status === 404) return EMPTY;
      if (r.ok) { const b = await r.arrayBuffer(); if (useCache) idbPut(url, b); return b; }
    } catch (e) { /* network or timeout: retry */ } finally { clearTimeout(to); }
    if (a + 1 < tries) await new Promise(r => setTimeout(r, 500 * Math.pow(2, a)));
  }
  return null;
}

/* ---------------- request queue (lowest priority value first) ---------------- */
const waiting = [];
let active = 0;
const MAXACTIVE = 8;
function pump() {
  while (active < MAXACTIVE && waiting.length) {
    let bi = 0; for (let i = 1; i < waiting.length; i++) if (waiting[i].pri < waiting[bi].pri) bi = i;
    const job = waiting.splice(bi, 1)[0];
    active++;
    job.run().catch((e) => { console.error('fetcher', e); return null; }).then(() => { active--; pump(); });
  }
}

/* ---------------- elevation ---------------- */
async function demTile(z, x, y, tries) {
  const buf = await getRaw(DEM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y), true, tries);
  if (!buf || !buf.byteLength) return null;
  const bmp = await createImageBitmap(new Blob([buf], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const cv = new OffscreenCanvas(256, 256), cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0);
  const d = cx.getImageData(0, 0, 256, 256).data, h = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) h[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  return h;
}

/* ---------------- Mapbox vector tile decoding ---------------- */
const TD = new TextDecoder();
class Pbf {
  constructor(buf) { this.b = new Uint8Array(buf); this.p = 0; this.dv = new DataView(buf); }
  varint() { let r = 0, m = 1, b; do { b = this.b[this.p++]; r += (b & 0x7f) * m; m *= 128; } while (b & 0x80); return r; }
  skip(w) { if (w === 0) this.varint(); else if (w === 1) this.p += 8; else if (w === 2) { const l = this.varint(); this.p += l; } else if (w === 5) this.p += 4; else throw new Error('pbf wire type ' + w); }
  string() { const l = this.varint(), s = TD.decode(this.b.subarray(this.p, this.p + l)); this.p += l; return s; }
  packed() { const l = this.varint(), e = this.p + l, a = []; while (this.p < e) a.push(this.varint()); return a; }
  value(end) {
    let v = null;
    while (this.p < end) {
      const t = this.varint(), f = t >> 3;
      if (f === 1) v = this.string();
      else if (f === 2) { v = this.dv.getFloat32(this.p, true); this.p += 4; }
      else if (f === 3) { v = this.dv.getFloat64(this.p, true); this.p += 8; }
      else if (f === 4 || f === 5) v = this.varint();
      else if (f === 6) { const n = this.varint(); v = n % 2 ? -(n + 1) / 2 : n / 2; }
      else if (f === 7) v = !!this.varint();
      else this.skip(t & 7);
    }
    return v;
  }
}
function parseTile(buf) {
  const pb = new Pbf(buf), layers = {};
  while (pb.p < pb.b.length) {
    const t = pb.varint();
    if ((t >> 3) === 3 && (t & 7) === 2) {
      const l = pb.varint(), end = pb.p + l;
      const L = { pb, name: '', extent: 4096, keys: [], vals: [], feats: [] };
      while (pb.p < end) {
        const u = pb.varint(), f = u >> 3;
        if (f === 1) L.name = pb.string();
        else if (f === 2) { const n = pb.varint(); L.feats.push(pb.p, pb.p + n); pb.p += n; }
        else if (f === 3) L.keys.push(pb.string());
        else if (f === 4) { const n = pb.varint(), e = pb.p + n; L.vals.push(pb.value(e)); pb.p = e; }
        else if (f === 5) L.extent = pb.varint();
        else pb.skip(u & 7);
      }
      layers[L.name] = L; pb.p = end;
    } else pb.skip(t & 7);
  }
  return layers;
}
function* features(L) {
  const pb = L.pb;
  for (let q = 0; q < L.feats.length; q += 2) {
    pb.p = L.feats[q]; const e = L.feats[q + 1];
    let type = 0, tags = null, geom = null;
    while (pb.p < e) {
      const t = pb.varint(), f = t >> 3;
      if (f === 2) tags = pb.packed(); else if (f === 3) type = pb.varint(); else if (f === 4) geom = pb.packed(); else pb.skip(t & 7);
    }
    const props = {};
    if (tags) for (let i = 0; i + 1 < tags.length; i += 2) props[L.keys[tags[i]]] = L.vals[tags[i + 1]];
    yield { type, props, geom: geom || [] };
  }
}
/* geometry -> parts, each a flat [x, y, ...] array in tile-local integer units */
function parts(geom) {
  const out = []; let x = 0, y = 0, cur = null;
  const zz = (n) => n % 2 ? -(n + 1) / 2 : n / 2;
  for (let i = 0; i < geom.length;) {
    const c = geom[i++], id = c & 7, cnt = Math.floor(c / 8);
    if (id === 1 || id === 2) {
      for (let k = 0; k < cnt; k++) { x += zz(geom[i++]); y += zz(geom[i++]); if (id === 1) { cur = [x, y]; out.push(cur); } else if (cur) cur.push(x, y); }
    } else if (id === 7 && cur) cur.push(cur[0], cur[1]);
  }
  return out;
}

/* ---------------- projection helpers ---------------- */
let GN = 4096 * 16384;     // global integer grid at the tile's zoom (extent normalised to 4096)
function toWorld(gx, gy) {
  const lon = gx / GN * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * gy / GN))) * 180 / Math.PI;
  return C.fwd(lon, lat);
}

/* clip a polyline (global integer units) to the tile box. Each segment is clipped
   in a canonical order so both neighbouring tiles compute identical cut points. */
function clipLine(pts, X0, Y0, X1, Y1, out) {
  let cur = null;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], ay = pts[i + 1], bx = pts[i + 2], by = pts[i + 3];
    const sw = ax > bx || (ax === bx && ay > by);
    const px = sw ? bx : ax, py = sw ? by : ay, qx = sw ? ax : bx, qy = sw ? ay : by, dx = qx - px, dy = qy - py;
    let t0 = 0, t1 = 1, ok = !(dx === 0 && dy === 0);
    const P = [-dx, dx, -dy, dy], Q = [px - X0, X1 - px, py - Y0, Y1 - py];
    for (let k = 0; k < 4 && ok; k++) {
      if (P[k] === 0) { if (Q[k] < 0) ok = false; }
      else { const r = Q[k] / P[k]; if (P[k] < 0) { if (r > t1) ok = false; else if (r > t0) t0 = r; } else { if (r < t0) ok = false; else if (r < t1) t1 = r; } }
    }
    if (!ok || t1 - t0 < 1e-9) { if (cur) { out.push(cur); cur = null; } continue; }
    const pt = (t) => t === 0 ? [px, py] : t === 1 ? [qx, qy] : [px + dx * t, py + dy * t];
    const S = pt(sw ? t1 : t0), Ep = pt(sw ? t0 : t1);
    const startCut = sw ? t1 < 1 : t0 > 0, endCut = sw ? t0 > 0 : t1 < 1;
    if (!cur || startCut) { if (cur) out.push(cur); cur = [S[0], S[1]]; }
    cur.push(Ep[0], Ep[1]);
    if (endCut) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
}

/* minimum-area oriented rectangle of a point set (rotating calipers on the hull) */
function obb(xs, ys) {
  const idx = xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b] || ys[a] - ys[b]);
  const cross = (o, a, b) => (xs[a] - xs[o]) * (ys[b] - ys[o]) - (ys[a] - ys[o]) * (xs[b] - xs[o]);
  const lo = [], hi = [];
  for (const i of idx) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], i) <= 0) lo.pop(); lo.push(i); }
  for (let k = idx.length - 1; k >= 0; k--) { const i = idx[k]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], i) <= 0) hi.pop(); hi.push(i); }
  const hull = lo.slice(0, -1).concat(hi.slice(0, -1));
  if (hull.length < 3) return null;
  let best = null;
  for (let e = 0; e < hull.length; e++) {
    const a = hull[e], b = hull[(e + 1) % hull.length];
    const ang = Math.atan2(ys[b] - ys[a], xs[b] - xs[a]), c = Math.cos(ang), s = Math.sin(ang);
    let u0 = 1e18, u1 = -1e18, v0 = 1e18, v1 = -1e18;
    for (const i of hull) { const u = xs[i] * c + ys[i] * s, v = -xs[i] * s + ys[i] * c; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) { const um = (u0 + u1) / 2, vm = (v0 + v1) / 2; best = { area, cx: um * c - vm * s, cy: um * s + vm * c, w: u1 - u0, d: v1 - v0, yaw: ang }; }
  }
  return best;
}

/* ---------------- road classes (see core.js RW) ---------------- */
const SKIP_SERVICE = new Set(['driveway', 'parking_aisle', 'drive-through', 'emergency_access']);
function roadClass(p) {
  const c = String(p.class || ''), oneway = p.oneway === 1 || p.oneway === -1, ramp = p.ramp === 1;
  const unpaved = p.surface === 'unpaved';
  if (c === 'motorway' || c === 'trunk' || c === 'primary') return ramp ? 2 : oneway ? 3 : unpaved ? 4 : 1;
  if (c === 'secondary') return unpaved ? 4 : ramp ? 2 : 1;
  if (c === 'tertiary') return unpaved ? 4 : 2;
  if (c === 'minor') return unpaved ? 4 : 5;
  if (c === 'service') return SKIP_SERVICE.has(p.service) ? -1 : unpaved ? 4 : 5;
  if (c === 'track') return 4;
  return -1; // paths, rail, ferries, construction, ...
}
function fmtName(p) {
  const net = String(p.network || ''), ref = String(p.ref || '').split(';')[0].trim();
  const num = ref.replace(/^[A-Za-z]+[ -]?/, '');
  if (num && /^\d/.test(num)) {
    if (net === 'us-interstate' || /^I[ -]?\d/.test(ref)) return 'I-' + num;
    if (net === 'us-highway' || /^US[ -]?\d/.test(ref)) return 'US ' + num;
    if (net === 'us-state') return 'SR ' + num;
  }
  return String(p['name:en'] || p.name || ref || '');
}

/* ---------------- vector tile -> game data ---------------- */
async function vecTile(z, x, y) {
  if (!VEC_URL) return null;
  const buf = await getRaw(VEC_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y));
  if (!buf) return null;
  const layers = buf.byteLength ? parseTile(buf) : {};
  GN = 4096 * Math.pow(2, z);
  const out = { roads: null, bld: null, fuel: null };
  const X0 = x * 4096, Y0 = y * 4096, X1 = X0 + 4096, Y1 = Y0 + 4096;
  const nbr = (px, py) => {
    const dxn = px <= X0 ? -1 : px >= X1 ? 1 : 0, dyn = py <= Y0 ? -1 : py >= Y1 ? 1 : 0;
    return dxn || dyn ? C.tk(z, x + dxn, y + dyn) : -1;
  };

  /* names: transportation_name lines share vertices with the road lines */
  const nameGrid = new Map(), names = [];
  const NL = layers.transportation_name;
  if (NL) {
    const sc = 4096 / NL.extent;
    for (const f of features(NL)) {
      const nm = fmtName(f.props); if (!nm) continue;
      const id = names.push(nm) - 1;
      for (const pt of parts(f.geom)) for (let i = 0; i < pt.length; i += 2) {
        const k = Math.floor(pt[i] * sc / 32) * 4096 + Math.floor(pt[i + 1] * sc / 32);
        let a = nameGrid.get(k); if (!a) { a = []; nameGrid.set(k, a); } a.push(pt[i] * sc, pt[i + 1] * sc, id);
      }
    }
  }
  const nameAt = (lx, ly) => {
    let best = 9, nm = '';
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const a = nameGrid.get((Math.floor(lx / 32) + i) * 4096 + Math.floor(ly / 32) + j); if (!a) continue;
      for (let q = 0; q < a.length; q += 3) { const d = Math.abs(a[q] - lx) + Math.abs(a[q + 1] - ly); if (d < best) { best = d; nm = names[a[q + 2]]; } }
    }
    return nm;
  };

  /* roads */
  const cls = [], br = [], nms = [], off = [0], xy = [], cs = [], ce = [];
  const TL = layers.transportation;
  if (TL) {
    const sc = 4096 / TL.extent;
    for (const f of features(TL)) {
      if (f.type !== 2) continue;
      const c = roadClass(f.props); if (c < 0) continue;
      const b = f.props.brunnel === 'bridge' ? 1 : f.props.brunnel === 'tunnel' ? 2 : 0;
      for (const pt of parts(f.geom)) {
        if (pt.length < 4) continue;
        const mid = (pt.length >> 2) << 1, nm = nameAt(pt[mid] * sc, pt[mid + 1] * sc);
        const g = new Array(pt.length);
        for (let i = 0; i < pt.length; i += 2) { g[i] = X0 + Math.round(pt[i] * sc); g[i + 1] = Y0 + Math.round(pt[i + 1] * sc); }
        if (f.props.oneway === -1) for (let i = 0, j = g.length - 2; i < j; i += 2, j -= 2) { [g[i], g[j]] = [g[j], g[i]]; [g[i + 1], g[j + 1]] = [g[j + 1], g[i + 1]]; }
        const pieces = []; clipLine(g, X0, Y0, X1, Y1, pieces);
        for (const P of pieces) {
          if (P.length < 4) continue;
          for (let i = 0; i < P.length; i += 2) { const w = toWorld(P[i], P[i + 1]); xy.push(w[0], w[1]); }
          cls.push(c); br.push(b); nms.push(nm); off.push(xy.length / 2);
          cs.push(nbr(P[0], P[1])); ce.push(nbr(P[P.length - 2], P[P.length - 1]));
        }
      }
    }
  }
  out.roads = { n: cls.length, cls: Uint8Array.from(cls), br: Uint8Array.from(br), names: nms, off: Uint32Array.from(off), xy: Float64Array.from(xy), cs: Float64Array.from(cs), ce: Float64Array.from(ce) };

  /* buildings: each footprint belongs to the tile holding its centroid */
  const B = [];
  const BL = layers.building;
  if (BL) {
    const sc = 4096 / BL.extent;
    for (const f of features(BL)) {
      if (f.type !== 3 || f.props.hide_3d || (f.props.render_min_height || 0) > 0) continue;
      let ext = 0;
      for (const ring of parts(f.geom)) {
        let a = 0;
        for (let i = 0; i + 3 < ring.length; i += 2) a += ring[i] * ring[i + 3] - ring[i + 2] * ring[i + 1];
        if (!ext) ext = Math.sign(a);
        if (Math.sign(a) !== ext || ring.length < 8) continue;    // holes
        let mx = 0, my = 0; const n = ring.length / 2 - 1;
        for (let i = 0; i < n * 2; i += 2) { mx += ring[i]; my += ring[i + 1]; }
        mx = X0 + mx / n * sc; my = Y0 + my / n * sc;
        if (mx < X0 || mx >= X1 || my < Y0 || my >= Y1) continue;
        const xs = [], ys = [];
        for (let i = 0; i < n * 2; i += 2) { const w = toWorld(X0 + ring[i] * sc, Y0 + ring[i + 1] * sc); xs.push(w[0]); ys.push(w[1]); }
        const o = obb(xs, ys);
        if (!o || o.w * o.d < 12 || o.w < 2.5 || o.d < 2.5) continue;
        B.push(o.cx, o.cy, o.w, o.d, o.yaw, +f.props.render_height || 0);
      }
    }
  }
  out.bld = Float64Array.from(B);

  /* fuel stations */
  const F = [];
  const PL = layers.poi;
  if (PL) {
    const sc = 4096 / PL.extent;
    for (const f of features(PL)) {
      if (f.type !== 1 || f.props.class !== 'fuel') continue;
      for (const pt of parts(f.geom)) {
        const gx = X0 + pt[0] * sc, gy = Y0 + pt[1] * sc;
        if (gx < X0 || gx >= X1 || gy < Y0 || gy >= Y1) continue;
        const w = toWorld(gx, gy); F.push(w[0], w[1]);
      }
    }
  }
  out.fuel = Float64Array.from(F);
  return out;
}


/* ---------------- road atlas tiles ----------------
   The atlas is drawn in its own lon/lat grid (equirectangular). Level L has
   d0 / 2^L degrees per pixel and 256 px tiles. Each tile is rendered here:
   climate tint (from the main thread) x hillshade from Terrarium elevation,
   then OSM water, rivers and roads from the vector tiles. Raw tiles share the
   IndexedDB cache with the world, so places you have driven render offline. */
let TINT = null;                       // { w, h, lon0, lat1, d, px: Uint8ClampedArray RGBA, A = water }
const mDem = new Map(), mVec = new Map();
const lru = (map, k, make, cap) => {
  let v = map.get(k);
  if (v) { map.delete(k); map.set(k, v); return v; }
  v = make(); map.set(k, v);
  if (map.size > cap) map.delete(map.keys().next().value);
  return v;
};
const mapDem = (z, x, y) => lru(mDem, (z * 16384 + x) * 16384 + y, () => demTile(z, x, y, 2).catch(() => null), 96);
const WATER_SKIP = new Set(['swimming_pool']);
const RSTY = {                         // order (draw low first), width px, colour
  rail: [0, 0.8, '#8a8d90'], track: [1, 1.0, '#b48a5a'], path: [1, 0.6, '#a08a6a'], service: [2, 0.7, '#bdb5a4'], minor: [3, 1.0, '#d6cebd'],
  tertiary: [4, 1.3, '#e3d9c2'], secondary: [5, 1.6, '#ecdcb4'], primary: [6, 2.0, '#efcf8c'], trunk: [7, 2.5, '#eab768'], motorway: [8, 3.0, '#e8a33a'],
};
const mapVec = (z, x, y) => lru(mVec, (z * 16384 + x) * 16384 + y, async () => {
  if (!VEC_URL) return null;
  const buf = await getRaw(VEC_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y), true, 2);
  if (!buf) return null;
  const out = { water: [], ways: [], roads: [] };
  if (!buf.byteLength) return out;
  const layers = parseTile(buf), n = Math.pow(2, z);
  const norm = (L, pt) => { const sc = 1 / (L.extent * n), a = new Float64Array(pt.length); for (let i = 0; i < pt.length; i += 2) { a[i] = x / n + pt[i] * sc; a[i + 1] = y / n + pt[i + 1] * sc; } return a; };
  const WL = layers.water;
  if (WL) for (const f of features(WL)) if (f.type === 3 && !WATER_SKIP.has(f.props.class)) out.water.push(parts(f.geom).map(r => norm(WL, r)));
  const RL = layers.waterway;
  if (RL) for (const f of features(RL)) {
    if (f.type !== 2) continue; const c = String(f.props.class || '');
    if (c === 'river' || c === 'canal' || (z >= 12 && c === 'stream')) for (const pt of parts(f.geom)) out.ways.push({ w: c === 'stream' ? 0.6 : 1.2, pts: norm(RL, pt) });
  }
  const TL = layers.transportation;
  if (TL) for (const f of features(TL)) {
    if (f.type !== 2) continue;
    let c = String(f.props.class || ''); if (c === 'transit') continue;
    if (c === 'path' && z < 14) continue;
    if (c === 'service' && (z < 13 || SKIP_SERVICE.has(f.props.service))) continue;
    if ((c === 'minor' || c === 'service') && f.props.surface === 'unpaved') c = 'track';
    const st = RSTY[c]; if (!st) continue;
    for (const pt of parts(f.geom)) out.roads.push({ st, tun: f.props.brunnel === 'tunnel', ramp: f.props.ramp === 1, pts: norm(TL, pt) });
  }
  out.roads.sort((a, b) => a.st[0] - b.st[0]);
  return out;
}, 48);

async function mapTile(m) {
  if (!TINT) return null;
  const { L, i, j } = m, dpx = m.d0 / Math.pow(2, L), lonA = m.lon0 + i * 256 * dpx, latA = m.lat1 - j * 256 * dpx;
  const D2R = Math.PI / 180;
  // elevation zoom: Terrarium pixels a bit larger than ours (bilinear upsampling is invisible under hillshade)
  const zt = Math.max(2, Math.min(13, Math.ceil(Math.log2(360 / (256 * dpx)) - 0.6)));
  const zv = Math.max(4, Math.min(14, Math.ceil(Math.log2(360 / (256 * dpx)))));
  const N = 256 * Math.pow(2, zt), S = 258;
  const mxOf = (lon) => (lon + 180) / 360 * N;
  const myOf = (lat) => { const p = lat * D2R; return (0.5 - Math.log(Math.tan(Math.PI / 4 + p / 2)) / (2 * Math.PI)) * N; };
  const cx = new Float64Array(S), cy = new Float64Array(S);
  for (let k = 0; k < S; k++) { cx[k] = mxOf(lonA + (k - 0.5) * dpx) - 0.5; cy[k] = myOf(latA - (k - 0.5) * dpx) - 0.5; }
  const tx0 = Math.floor((cx[0] - 1) / 256), tx1 = Math.floor((cx[S - 1] + 2) / 256), ty0 = Math.floor((cy[0] - 1) / 256), ty1 = Math.floor((cy[S - 1] + 2) / 256);
  // vector tiles over the same box (fetched in parallel with the elevation)
  const nv = Math.pow(2, zv), gv = (lon) => (lon + 180) / 360 * nv, hv = (lat) => { const p = lat * D2R; return (0.5 - Math.log(Math.tan(Math.PI / 4 + p / 2)) / (2 * Math.PI)) * nv; };
  const vjobs = [];
  for (let vx = Math.floor(gv(lonA)); vx <= Math.floor(gv(lonA + 256 * dpx)); vx++) for (let vy = Math.floor(hv(latA)); vy <= Math.floor(hv(latA - 256 * dpx)); vy++) vjobs.push(mapVec(zv, vx, vy));
  const T = new Map(), djobs = [];
  for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) djobs.push(mapDem(zt, tx, ty).then(h => T.set(tx * 16384 + ty, h)));
  await Promise.all(djobs);
  for (const h of T.values()) if (!h) return null;          // missing elevation: the main thread keeps the baked atlas here
  const vecs = await Promise.all(vjobs);
  const hp = (X, Y) => T.get(Math.floor(X / 256) * 16384 + Math.floor(Y / 256))[(Y & 255) * 256 + (X & 255)];
  const H = new Float32Array(S * S);
  for (let r = 0; r < S; r++) { const y = cy[r], Y = Math.floor(y), fy = y - Y;
    for (let c = 0; c < S; c++) { const x = cx[c], X = Math.floor(x), fx = x - X;
      H[r * S + c] = (hp(X, Y) * (1 - fx) + hp(X + 1, Y) * fx) * (1 - fy) + (hp(X, Y + 1) * (1 - fx) + hp(X + 1, Y + 1) * fx) * fy; } }
  // tint (bilinear), hillshade, altitude haze
  const tp = TINT.px, tw = TINT.w, th = TINT.h, ex = L <= 2 ? 2.6 : L <= 4 ? 1.9 : L <= 6 ? 1.4 : 1.15;
  const vecOk = vecs.length && vecs.every(v => v);
  const img = new ImageData(256, 256), d = img.data, dym = dpx * 110574;
  for (let r = 0; r < 256; r++) {
    const lat = latA - (r + 0.5) * dpx, dxm = dpx * 111320 * Math.cos(lat * D2R);
    const ty = Math.max(0, Math.min(th - 1.001, (TINT.lat1 - lat) / TINT.d - 0.5)), ti = Math.floor(ty), tf = ty - ti;
    for (let c = 0; c < 256; c++) {
      const k = (r + 1) * S + c + 1, h = H[k];
      const gx = (H[k + 1] - H[k - 1]) / (2 * dxm) * ex, gn = (H[k - S] - H[k + S]) / (2 * dym) * ex;
      const lam = (0.5 * gx - 0.5 * gn + 0.7071) / Math.sqrt(gx * gx + gn * gn + 1);   // light from the north-west, 45 deg up
      const sh = Math.max(0.28, Math.min(1.18, lam / 0.7071 * 0.7)) * 0.8 + 0.14;
      const lon = lonA + (c + 0.5) * dpx, tx = Math.max(0, Math.min(tw - 1.001, (lon - TINT.lon0) / TINT.d - 0.5)), tj = Math.floor(tx), tg = tx - tj;
      const o = (ti * tw + tj) * 4, o2 = o + tw * 4, w00 = (1 - tg) * (1 - tf), w10 = tg * (1 - tf), w01 = (1 - tg) * tf, w11 = tg * tf;
      const tc = (q) => tp[o + q] * w00 + tp[o + 4 + q] * w10 + tp[o2 + q] * w01 + tp[o2 + 4 + q] * w11;
      const p = (r * 256 + c) * 4;
      if (!vecOk && tc(3) > 128 && h < 3) { d[p] = 30; d[p + 1] = 44; d[p + 2] = 53; d[p + 3] = 255; continue; }   // coarse sea, no vector data
      const alt = Math.max(0, Math.min(1, h / 3500)) * 0.5;
      d[p] = (tc(0) * (1 - alt) + 200 * alt) * sh; d[p + 1] = (tc(1) * (1 - alt) + 196 * alt) * sh; d[p + 2] = (tc(2) * (1 - alt) + 188 * alt) * sh; d[p + 3] = 255;
    }
  }
  const cv = new OffscreenCanvas(256, 256), g = cv.getContext('2d');
  g.putImageData(img, 0, 0);
  const n2 = (a, q) => [((a[q] * 360 - 180) - lonA) / dpx, (latA - Math.atan(Math.sinh(Math.PI * (1 - 2 * a[q + 1]))) / D2R) / dpx];
  const path = (a) => { let p = n2(a, 0); g.moveTo(p[0], p[1]); for (let q = 2; q < a.length; q += 2) { p = n2(a, q); g.lineTo(p[0], p[1]); } };
  g.lineJoin = 'round'; g.lineCap = 'round';
  const vs = vecs.filter(v => v);
  g.fillStyle = '#1e2c35'; g.beginPath(); for (const v of vs) for (const poly of v.water) for (const ring of poly) path(ring); g.fill('nonzero');
  g.strokeStyle = '#2a3e4a';
  for (const v of vs) for (const w of v.ways) { g.lineWidth = w.w * (L >= 6 ? 1.4 : 1); g.beginPath(); path(w.pts); g.stroke(); }
  const k = L <= 2 ? 0.75 : L <= 4 ? 0.95 : L <= 6 ? 1.25 : 1.7;
  const roads = vs.flatMap(v => v.roads).sort((a, b) => a.st[0] - b.st[0]);
  for (const pass of [0, 1]) for (const rd of roads) {
    const [ord, w, col] = rd.st, casing = pass === 0;
    if (casing && ord < 3) continue;
    g.globalAlpha = rd.tun ? 0.45 : 1;
    g.setLineDash(!casing && (ord <= 1) ? [3 * k, 2.5 * k] : []);
    g.lineWidth = (rd.ramp ? w * 0.6 : w) * k + (casing ? 1.6 : 0);
    g.strokeStyle = casing ? 'rgba(22,20,17,.6)' : col;
    g.beginPath(); path(rd.pts); g.stroke();
  }
  g.globalAlpha = 1; g.setLineDash([]);
  return cv.transferToImageBitmap();
}

/* ---------------- messages ---------------- */
self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') {
    // current OpenFreeMap tile URL (it changes with each planet build); cached for offline play
    let tj = null;
    try { const r = await fetch(OFM_JSON, { signal: AbortSignal.timeout(8000) }); if (r.ok) { tj = await r.json(); idbPut('tilejson', JSON.stringify(tj)); } } catch (err) { /* offline */ }
    if (!tj) { const c = await idbGet('tilejson'); if (c) try { tj = JSON.parse(c); } catch (err) { /* bad cache */ } }
    VEC_URL = tj && tj.tiles && tj.tiles[0] || null;
    let demOk = false;
    try { demOk = !!(await demTile(0, 0, 0, 1)); } catch (err) { /* offline */ }
    self.postMessage({ type: 'ready', ok: !!VEC_URL && demOk });
  } else if (m.type === 'dem') {
    waiting.push({ key: m.key, pri: m.pri, run: async () => {
      let h = null; try { h = await demTile(m.z, m.x, m.y); } catch (err) { console.error('dem', m.z, m.x, m.y, err); }
      self.postMessage({ type: 'dem', key: m.key, z: m.z, x: m.x, y: m.y, h }, h ? [h.buffer] : []);
    } });
    pump();
  } else if (m.type === 'vec') {
    waiting.push({ key: m.key, pri: m.pri, run: async () => {
      let data = null; try { data = await vecTile(m.z, m.x, m.y); } catch (err) { console.error('vec', m.z, m.x, m.y, err); }
      const tr = data ? [data.roads.cls.buffer, data.roads.br.buffer, data.roads.off.buffer, data.roads.xy.buffer, data.roads.cs.buffer, data.roads.ce.buffer, data.bld.buffer, data.fuel.buffer] : [];
      self.postMessage({ type: 'vec', key: m.key, z: m.z, x: m.x, y: m.y, data }, tr);
    } });
    pump();
  } else if (m.type === 'tint') {
    TINT = m.tint;
  } else if (m.type === 'maptile') {
    waiting.push({ key: m.key, pri: m.pri, map: 1, run: async () => {
      let bmp = null; try { bmp = await mapTile(m); } catch (err) { console.error('maptile', m.key, err); }
      self.postMessage({ type: 'maptile', key: m.key, bmp }, bmp ? [bmp] : []);
    } });
    pump();
  } else if (m.type === 'mapwant') {          // the atlas view moved: forget queued tiles it no longer shows
    const keep = new Set(m.keys);
    for (let q = waiting.length - 1; q >= 0; q--) if (waiting[q].map && !keep.has(waiting[q].key)) { self.postMessage({ type: 'maptile', key: waiting[q].key, bmp: null, dropped: 1 }); waiting.splice(q, 1); }
  } else if (m.type === 'pri') {
    for (const w of waiting) if (w.key === m.key) w.pri = Math.min(w.pri, m.pri);
  }
};
