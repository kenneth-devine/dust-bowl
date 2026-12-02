/* =====================================================================
   DUSTLINE world core.
   Real data (ETOPO2 relief, Koppen-Geiger climate, Natural Earth roads,
   rivers, lakes, towns) + procedural detail = a 1:1 continental US.
   Runs inside Web Workers (mesh building) and on the main thread
   (physics queries). Everything here is deterministic.
   Coordinates: Lambert Conformal Conic metres. x east, y north.
   Three.js space: X = x - originX, Y = height, Z = -(y - originY).
   ===================================================================== */
(function (G) {
'use strict';
const C = {};
const D2R = Math.PI / 180;

/* ---------------- projection ---------------- */
const R = 6371000, p1 = 33 * D2R, p2 = 45 * D2R, p0 = 39 * D2R, LM0 = -96 * D2R;
const NN = Math.log(Math.cos(p1) / Math.cos(p2)) / Math.log(Math.tan(Math.PI / 4 + p2 / 2) / Math.tan(Math.PI / 4 + p1 / 2));
const FF = Math.cos(p1) * Math.pow(Math.tan(Math.PI / 4 + p1 / 2), NN) / NN;
const RHO0 = R * FF / Math.pow(Math.tan(Math.PI / 4 + p0 / 2), NN);
const INVN = 1 / NN, RF = R * FF;
C.fwd = function (lon, lat) {
  const rho = RF / Math.pow(Math.tan(Math.PI / 4 + lat * D2R / 2), NN);
  const th = NN * (lon * D2R - LM0);
  return [rho * Math.sin(th), RHO0 - rho * Math.cos(th)];
};
C.inv = function (x, y, out) {
  const ry = RHO0 - y, rho = Math.sqrt(x * x + ry * ry), th = Math.atan2(x, ry);
  out[1] = (2 * Math.atan(Math.pow(RF / rho, INVN)) - Math.PI / 2) / D2R;
  out[0] = (LM0 + th / NN) / D2R;
  out[2] = th; // grid convergence (true north = grid north rotated CCW by th)
  return out;
};

/* ---------------- noise ---------------- */
function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function hash2(i, j, s) { let h = (i * 374761393 + j * 668265263 + s * 2147483647) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h >>> 0) / 4294967296; }
function hash1(i, s) { return hash2(i, i * 31 + 7, s); }
C.hash2 = hash2; C.hash1 = hash1; C.rng = mulberry;
function makeSimplex(seed) {
  const rnd = mulberry(seed), p = new Uint8Array(512), perm = new Uint8Array(256);
  for (let i = 0; i < 256; i++) perm[i] = i;
  for (let i = 255; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
  for (let i = 0; i < 512; i++) p[i] = perm[i & 255];
  const gx = [1, -1, 1, -1, 1, -1, 0, 0, .7071, -.7071, .7071, -.7071], gy = [1, 1, -1, -1, 0, 0, 1, -1, .7071, .7071, -.7071, -.7071];
  const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;
  return function (x, y) {
    const s = (x + y) * F2, i = Math.floor(x + s), j = Math.floor(y + s), t = (i + j) * G2;
    const x0 = x - (i - t), y0 = y - (j - t);
    const i1 = x0 > y0 ? 1 : 0, j1 = 1 - i1;
    const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2, x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
    const ii = i & 255, jj = j & 255;
    let n = 0, tt;
    tt = 0.5 - x0 * x0 - y0 * y0; if (tt > 0) { const g = p[ii + p[jj]] % 12; tt *= tt; n += tt * tt * (gx[g] * x0 + gy[g] * y0); }
    tt = 0.5 - x1 * x1 - y1 * y1; if (tt > 0) { const g = p[ii + i1 + p[jj + j1]] % 12; tt *= tt; n += tt * tt * (gx[g] * x1 + gy[g] * y1); }
    tt = 0.5 - x2 * x2 - y2 * y2; if (tt > 0) { const g = p[ii + 1 + p[jj + 1]] % 12; tt *= tt; n += tt * tt * (gx[g] * x2 + gy[g] * y2); }
    return 70 * n; // ~[-1,1]
  };
}
const nA = makeSimplex(1337), nB = makeSimplex(7331), nC = makeSimplex(4242), nD = makeSimplex(9001);
C.noise = nA; C.noiseB = nB;
function fbm(n, x, y, oct) { let a = 1, f = 1, s = 0, t = 0; for (let o = 0; o < oct; o++) { s += a * n(x * f, y * f); t += a; a *= 0.5; f *= 2.03; } return s / t; }
function ridged(x, y, oct) { let a = 0.5, f = 1, s = 0, w = 1; for (let o = 0; o < oct; o++) { let v = 1 - Math.abs(nB(x * f + o * 17.1, y * f - o * 9.3)); v *= v; v *= w; w = Math.min(1, v * 2); s += v * a; a *= 0.5; f *= 2.07; } return s; }
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;
C.clamp = clamp; C.sstep = sstep; C.mix = mix;

/* ---------------- data ---------------- */
let META, W, H, WH, LON0, LAT1, RES, dem, lay, relief;
C.lines = [];
const CIDX = new Map(); const CCELL = 4000;
const ckey = (cx, cy) => (cx + 2048) * 4096 + (cy + 2048);

C.init = function (meta, demBuf, layBuf, linesBuf) {
  META = C.meta = meta; const g = meta.grid;
  W = g.W; H = g.H; WH = W * H; LON0 = g.lon0; LAT1 = g.lat1; RES = g.res;
  dem = new Int16Array(demBuf); lay = new Uint8Array(layBuf);
  // local relief (max-min over 5x5 cells, ~18 km), drives procedural roughness
  const mx = new Float32Array(WH), mn = new Float32Array(WH), t1 = new Float32Array(WH), t2 = new Float32Array(WH);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let a = -1e9, b = 1e9;
    for (let k = -2; k <= 2; k++) { const xx = clamp(x + k, 0, W - 1); const v = dem[y * W + xx]; if (v > a) a = v; if (v < b) b = v; }
    t1[y * W + x] = a; t2[y * W + x] = b;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let a = -1e9, b = 1e9;
    for (let k = -2; k <= 2; k++) { const yy = clamp(y + k, 0, H - 1); const i = yy * W + x; if (t1[i] > a) a = t1[i]; if (t2[i] < b) b = t2[i]; }
    mx[y * W + x] = a; mn[y * W + x] = b;
  }
  relief = new Float32Array(WH);
  for (let i = 0; i < WH; i++) relief[i] = Math.max(0, mx[i] - Math.max(mn[i], -50));
  // polylines
  const dv = new DataView(linesBuf);
  C.lines = meta.lines.map((m, id) => {
    const [kind, cls, name, n, off] = m;
    const px = new Float64Array(n), py = new Float64Array(n);
    let x = dv.getInt32(off, true), y = dv.getInt32(off + 4, true); px[0] = x; py[0] = y;
    for (let i = 1; i < n; i++) { x += dv.getInt16(off + 8 + (i - 1) * 4, true); y += dv.getInt16(off + 10 + (i - 1) * 4, true); px[i] = x; py[i] = y; }
    return { id, kind, cls, name, n, px, py, d: null };
  });
  for (const L of C.lines) {
    for (let i = 0; i < L.n - 1; i++) {
      const m = 300;
      const ax = Math.floor((Math.min(L.px[i], L.px[i + 1]) - m) / CCELL), bx = Math.floor((Math.max(L.px[i], L.px[i + 1]) + m) / CCELL);
      const ay = Math.floor((Math.min(L.py[i], L.py[i + 1]) - m) / CCELL), by = Math.floor((Math.max(L.py[i], L.py[i + 1]) + m) / CCELL);
      for (let cx = ax; cx <= bx; cx++) for (let cy = ay; cy <= by; cy++) {
        const k = ckey(cx, cy); let a = CIDX.get(k); if (!a) { a = []; CIDX.set(k, a); }
        if (a[a.length - 1] !== L.id) a.push(L.id);
      }
    }
  }
  C.places = meta.places.map((p, i) => ({ i, name: p[0], state: p[1], x: p[2], y: p[3], pop: p[4], r: 350 + Math.sqrt(p[4]) * 3.2 }));
  C.ready = true;
};

function linesIn(x0, y0, x1, y1) {
  const out = new Set();
  for (let cx = Math.floor(x0 / CCELL); cx <= Math.floor(x1 / CCELL); cx++)
    for (let cy = Math.floor(y0 / CCELL); cy <= Math.floor(y1 / CCELL); cy++) {
      const a = CIDX.get(ckey(cx, cy)); if (a) for (const id of a) out.add(id);
    }
  return out;
}
C.linesIn = linesIn;

/* ---------------- raster sampling ---------------- */
function cr(p0, p1, p2, p3, t) { return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0))); }
function demCubic(fx, fy) {
  const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  const r = [0, 0, 0, 0];
  for (let k = -1; k <= 2; k++) {
    const yy = clamp(iy + k, 0, H - 1) * W;
    const a = dem[yy + clamp(ix - 1, 0, W - 1)], b = dem[yy + clamp(ix, 0, W - 1)], c = dem[yy + clamp(ix + 1, 0, W - 1)], d = dem[yy + clamp(ix + 2, 0, W - 1)];
    r[k + 1] = cr(a, b, c, d, tx);
  }
  return cr(r[0], r[1], r[2], r[3], ty);
}
function bil(arr, off, fx, fy) {
  const ix = clamp(Math.floor(fx), 0, W - 2), iy = clamp(Math.floor(fy), 0, H - 2);
  const tx = clamp(fx - ix, 0, 1), ty = clamp(fy - iy, 0, 1), i = off + iy * W + ix;
  return (arr[i] * (1 - tx) + arr[i + 1] * tx) * (1 - ty) + (arr[i + W] * (1 - tx) + arr[i + W + 1] * tx) * ty;
}
function near(off, fx, fy) { return lay[off + clamp(Math.round(fy), 0, H - 1) * W + clamp(Math.round(fx), 0, W - 1)]; }

/* climate groups */
const HOTDES = 1, COLDDES = 2, STEPPE = 3, MED = 4, HUMID = 5, OCEANIC = 6, CONT = 7, SUBARC = 8, TUNDRA = 9;
const CG = new Uint8Array(40);
[[7, HOTDES], [8, COLDDES], [5, STEPPE], [6, STEPPE], [12, MED], [13, MED], [14, MED], [9, HUMID], [15, HUMID], [1, HUMID], [2, HUMID], [3, HUMID], [4, HUMID],
 [10, OCEANIC], [11, OCEANIC], [16, OCEANIC], [17, OCEANIC], [18, CONT], [19, CONT], [22, CONT], [23, CONT], [26, CONT], [27, CONT],
 [20, SUBARC], [21, SUBARC], [24, SUBARC], [25, SUBARC], [28, SUBARC], [29, SUBARC], [30, TUNDRA], [31, TUNDRA], [32, HUMID], [0, HUMID]].forEach(([a, b]) => CG[a] = b);
C.CG = CG;
C.GROUP_NAMES = ['', 'Hot desert', 'Cold desert', 'Steppe', 'Dry woodland', 'Humid forest', 'Temperate rainforest', 'Continental woodland', 'Boreal forest', 'Alpine tundra'];

/* sample state, filled by natural() */
const S = { lon: 0, lat: 0, conv: 0, fx: 0, fy: 0, clim: 0, grp: 0, rough: 0, ocean: 0, lakecov: 0, lakeLevel: -1e9, water: -1e9, dem: 0, state: 0, live: 0 };
C.S = S;
const LL = [0, 0, 0];

/* =====================================================================
   LIVE DATA. Elevation from AWS Terrarium tiles (Web Mercator PNG),
   roads / buildings / fuel stations from OpenMapTiles vector tiles
   (OpenFreeMap, z14). js/fetcher.js downloads and decodes them; the main
   thread installs every tile with addDem / addVec into its own core and
   into every worker, so all cores hold the same data.
   Tile state: loaded (object), absent (null: failed, baked fallback),
   unknown (not in the map). A node is only built once every tile it needs
   (liveNeeds) is loaded or absent, so all cores build identical nodes.
   ===================================================================== */
const LIVE = C.LIVE = { on: false, dem: new Map(), vec: new Map(), lines: new Map(), bend: new Map() };
const ZV = 14, ZROAD = 13;
let cvLast = null;                               // coverAt() one-point cache
const ZT = [13, 13, 12, 11, 10, 9, 8, 7];        // terrain elevation zoom per LOD level
const ZVL = [14, 14, 13, 13];                    // vector tile zoom per LOD level (z13: 1/4 the bytes)
let VZ = ZV;                                     // vector zoom in use (buildNode sets it; physics = z14)
C.ZV = ZV; C.ZT = ZT; C.ZROAD = ZROAD; C.ZVL = ZVL;
const tk = (z, x, y) => (z * 16384 + x) * 16384 + y;
C.tk = tk;
const LID0 = 16777216;                             // live road ids start here (baked ids are below)
let ZQ = -1;           // elevation zoom natural() samples; -1 = baked relief only
let dmiss = 0;         // bit 1: touched an unknown tile, bit 2: touched an absent tile
let dkL = -1, dtL = null;
C.setLive = function (on) { LIVE.on = !!on; };
const MP = [0, 0];
function mercPx(lon, lat, z, out) {
  const n = 256 * Math.pow(2, z), s = Math.sin(lat * D2R);
  out[0] = (lon + 180) / 360 * n; out[1] = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  return out;
}
function demPix(z, gx, gy) {
  const k = tk(z, gx >> 8, gy >> 8);
  if (k !== dkL) {
    const t = LIVE.dem.get(k);
    if (t === undefined) { dmiss |= 1; return NaN; }
    if (t === null) { dmiss |= 2; return NaN; }
    dkL = k; dtL = t;
  }
  return dtL[((gy & 255) << 8) | (gx & 255)];
}
/* bicubic (Catmull-Rom) height from the Terrarium pyramid at zoom z; NaN if a tile is missing */
function demLive(z, lon, lat) {
  mercPx(lon, lat, z, MP);
  const fx = MP[0] - 0.5, fy = MP[1] - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  const r = [0, 0, 0, 0];
  for (let k = 0; k < 4; k++) {
    const yy = iy + k - 1;
    r[k] = cr(demPix(z, ix - 1, yy), demPix(z, ix, yy), demPix(z, ix + 1, yy), demPix(z, ix + 2, yy), tx);
  }
  return cr(r[0], r[1], r[2], r[3], ty);
}
C.demLive = demLive;
/* vector tile state at a world point: object, null (absent) or undefined */
function vecAt(x, y, z) {
  z = z || VZ;
  C.inv(x, y, LL); mercPx(LL[0], LL[1], z, MP);
  return LIVE.vec.get(tk(z, Math.floor(MP[0] / 256), Math.floor(MP[1] / 256)));
}
C.vecAt = vecAt;
/* tile keys at zoom z covering a world box */
function tilesFor(z, x0, y0, x1, y1, out) {
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
  for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) {
    C.inv(x0 + (x1 - x0) * i / 4, y0 + (y1 - y0) * j / 4, LL); mercPx(LL[0], LL[1], z, MP);
    a = Math.min(a, MP[0]); c = Math.max(c, MP[0]); b = Math.min(b, MP[1]); d = Math.max(d, MP[1]);
  }
  for (let ty = Math.floor((b - 2) / 256); ty <= Math.floor((d + 2) / 256); ty++)
    for (let tx = Math.floor((a - 2) / 256); tx <= Math.floor((c + 2) / 256); tx++) out.add(tk(z, tx, ty));
  return out;
}
C.tilesFor = tilesFor;
/* z13 vector tiles merge all buildings into one feature, so footprints always
   come from z14. Far nodes (level 3) only load z14 inside big-city cores, where
   towers are tall enough to show at that range. */
function bigCore(x0, y0, x1, y1) {
  for (const p of C.places) {
    if (p.pop <= 150000) continue;
    const r = p.r * 0.6, dx = Math.max(x0 - p.x, 0, p.x - x1), dy = Math.max(y0 - p.y, 0, p.y - y1);
    if (dx * dx + dy * dy < r * r) return true;
  }
  return false;
}
const bldGated = (level, x0, y0, x1, y1) => level <= 2 || (level === 3 && bigCore(x0, y0, x1, y1));
/* the tiles a node needs before it can be built */
C.liveNeeds = function (level, ix, iy) {
  const Sz = 256 * Math.pow(2, level), x0 = ix * Sz, y0 = iy * Sz, x1 = x0 + Sz, y1 = y0 + Sz, m = Sz / RESN * 2;
  const dem = new Set(), vec = new Set();
  tilesFor(ZT[level], x0 - m, y0 - m, x1 + m, y1 + m, dem);
  if (level <= 2) {   // road heights and bridge walks reach this far
    tilesFor(ZROAD, x0 - BRW - 200, y0 - BRW - 200, x1 + BRW + 200, y1 + BRW + 200, dem);
    tilesFor(ZVL[level], x0 - BRW - 200, y0 - BRW - 200, x1 + BRW + 200, y1 + BRW + 200, vec);
  } else if (level === 3) tilesFor(ZVL[3], x0 - 450, y0 - 450, x1 + 450, y1 + 450, vec);
  if (level <= 3 && bldGated(level, x0, y0, x1, y1)) tilesFor(ZV, x0 - 40, y0 - 40, x1 + 40, y1 + 40, vec);
  return { dem: [...dem], vec: [...vec] };
};
C.addDem = function (z, x, y, h) { LIVE.dem.set(tk(z, x, y), h || null); dkL = -1; };
C.dropDem = function (k) { LIVE.dem.delete(k); dkL = -1; };
/* bridge piece ends, on a 2 m grid. Neighbouring tiles clip a shared segment
   with slightly different (grid-snapped) buffer points, so ends that belong
   together can be up to ~1 m apart: match by distance, not by exact key. */
const pk = (x, y) => Math.floor(x / 2) * 4194304 + Math.floor(y / 2);
const bendOf = (z) => { let m = LIVE.bend.get(z); if (!m) { m = new Map(); LIVE.bend.set(z, m); } return m; }; // per zoom: never mix z13 and z14 copies
function addBend(z, x, y, id) { const B = bendOf(z), k = pk(x, y); let a = B.get(k); if (!a) { a = []; B.set(k, a); } a.push(id); }
function bendNear(z, x, y, seen) {
  let best = null; const B = bendOf(z);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const a = B.get(pk(x + i * 2, y + j * 2)); if (!a) continue;
    for (const id of a) {
      if (seen.has(id) || (best && id >= best.id)) continue;
      const P = LIVE.lines.get(id); if (!P) continue;
      const ds = Math.hypot(P.px[0] - x, P.py[0] - y), de = Math.hypot(P.px[P.n - 1] - x, P.py[P.n - 1] - y);
      if (Math.min(ds, de) < 1.5) best = P;
    }
  }
  return best;
}
/* install a decoded vector tile (see fetcher.js for the format) */
C.addVec = function (z, x, y, t) {
  const k = tk(z, x, y); cvLast = null;
  if (LIVE.vec.has(k)) C.dropVec(k);
  if (!t) { LIVE.vec.set(k, null); return; }
  const R = t.roads, ids = [];
  for (let p = 0; p < R.n; p++) {
    const a = R.off[p], n = R.off[p + 1] - a; if (n < 2) continue;
    const px = new Float64Array(n), py = new Float64Array(n);
    let bx0 = 1e12, by0 = 1e12, bx1 = -1e12, by1 = -1e12;
    for (let i = 0; i < n; i++) {
      px[i] = R.xy[(a + i) * 2]; py[i] = R.xy[(a + i) * 2 + 1];
      bx0 = Math.min(bx0, px[i]); bx1 = Math.max(bx1, px[i]); by0 = Math.min(by0, py[i]); by1 = Math.max(by1, py[i]);
    }
    const id = LID0 + (((z - 13) * 16384 + x) * 16384 + y) * 65536 + p;
    const L = { id, z, kind: 0, cls: R.cls[p], name: R.names[p] || '', live: 1, br: R.br[p] === 1 ? 1 : 0, tun: R.br[p] === 2 ? 1 : 0, n, px, py, cutS: R.cs[p], cutE: R.ce[p], box: [bx0, by0, bx1, by1], d: null, ch: null };
    LIVE.lines.set(id, L); ids.push(id);
    if (L.br) { addBend(z, px[0], py[0], id); addBend(z, px[n - 1], py[n - 1], id); }
  }
  let cov = null;
  if (t.cov && t.cov.n) {   // bounding box per polygon, for fast rejection
    const V = t.cov, bb = new Float64Array(V.n * 4);
    for (let f = 0; f < V.n; f++) {
      let a = 1e12, b = 1e12, c = -1e12, d = -1e12;
      for (let q = V.ro[V.fo[f]] * 2, e = V.ro[V.fo[f + 1]] * 2; q < e; q += 2) { a = Math.min(a, V.xy[q]); c = Math.max(c, V.xy[q]); b = Math.min(b, V.xy[q + 1]); d = Math.max(d, V.xy[q + 1]); }
      bb[f * 4] = a; bb[f * 4 + 1] = b; bb[f * 4 + 2] = c; bb[f * 4 + 3] = d;
    }
    cov = { n: V.n, cls: V.cls, fo: V.fo, ro: V.ro, xy: V.xy, bb };
  }
  LIVE.vec.set(k, { z, x, y, ids, bld: t.bld, fuel: t.fuel, cov });
};
/* ---------------- ground cover (live OSM landcover, z14 only) ----------------
   Ground type per point. Later numbers win where polygons overlap. Even-odd fill, so holes work. */
const COV_NONE = 0, COV_GRASS = 1, COV_FARM = 2, COV_SCRUB = 3, COV_WOOD = 4, COV_WET = 5, COV_ROCK = 6, COV_SAND = 7, COV_ICE = 8;
C.COV = { NONE: COV_NONE, GRASS: COV_GRASS, FARM: COV_FARM, SCRUB: COV_SCRUB, WOOD: COV_WOOD, WET: COV_WET, ROCK: COV_ROCK, SAND: COV_SAND, ICE: COV_ICE };
/* fill a (n x n) grid of samples at x0 + i*d, y0 + j*d with the cover class. Returns null when no polygon touches the box. */
function coverGrid(x0, y0, d, n) {
  const x1 = x0 + (n - 1) * d, y1 = y0 + (n - 1) * d;
  const polys = [];
  for (const k of tilesFor(ZV, x0 - 1, y0 - 1, x1 + 1, y1 + 1, new Set())) {
    const t = LIVE.vec.get(k); if (!t || !t.cov) continue;
    const V = t.cov;
    for (let f = 0; f < V.n; f++) {
      const o = f * 4;
      if (V.bb[o + 2] < x0 || V.bb[o] > x1 || V.bb[o + 3] < y0 || V.bb[o + 1] > y1) continue;
      polys.push({ V, f, c: V.cls[f], k });
    }
  }
  if (!polys.length) return null;
  polys.sort((a, b) => a.c - b.c || a.k - b.k || a.f - b.f);    // total order: identical in every core
  const grid = new Uint8Array(n * n), xs = [];
  for (const P of polys) {
    const V = P.V, o = P.f * 4;
    const j0 = Math.max(0, Math.ceil((V.bb[o + 1] - y0) / d)), j1 = Math.min(n - 1, Math.floor((V.bb[o + 3] - y0) / d));
    for (let j = j0; j <= j1; j++) {
      const y = y0 + j * d; xs.length = 0;
      for (let r = V.fo[P.f]; r < V.fo[P.f + 1]; r++) {
        for (let q = V.ro[r], e = V.ro[r + 1] - 1; q < e; q++) {
          const ay = V.xy[q * 2 + 1], by = V.xy[q * 2 + 3];
          if ((ay <= y) === (by <= y)) continue;                   // half-open: a vertex on the row counts once
          const ax = V.xy[q * 2], bx = V.xy[q * 2 + 2];
          xs.push(ax + (y - ay) / (by - ay) * (bx - ax));
        }
      }
      xs.sort((a, b) => a - b);
      for (let m = 0; m + 1 < xs.length; m += 2) {
        const i0 = Math.max(0, Math.ceil((xs[m] - x0) / d)), i1 = Math.min(n - 1, Math.floor((xs[m + 1] - x0) / d));
        for (let i = i0; i <= i1; i++) grid[j * n + i] = P.c;
      }
    }
  }
  return grid;
}
/* the same lookup for one point (physics). Matches coverGrid: highest class among the polygons that hold the point. */
function coverAt(x, y) {
  if (!LIVE.on) return 0;
  if (cvLast && Math.abs(x - cvLast[0]) < 2 && Math.abs(y - cvLast[1]) < 2) return cvLast[2];
  const t = vecAt(x, y, ZV); let best = 0;
  if (t && t.cov) {
    const V = t.cov;
    for (let f = 0; f < V.n; f++) {
      const c = V.cls[f], o = f * 4;
      if (c <= best || x < V.bb[o] || x > V.bb[o + 2] || y < V.bb[o + 1] || y > V.bb[o + 3]) continue;
      let inside = false;
      for (let r = V.fo[f]; r < V.fo[f + 1]; r++) for (let q = V.ro[r], e = V.ro[r + 1] - 1; q < e; q++) {
        const ay = V.xy[q * 2 + 1], by = V.xy[q * 2 + 3];
        if ((ay <= y) === (by <= y)) continue;
        if (x < V.xy[q * 2] + (y - ay) / (by - ay) * (V.xy[q * 2 + 2] - V.xy[q * 2])) inside = !inside;
      }
      if (inside) best = c;
    }
  }
  cvLast = [x, y, best];
  return best;
}
C.coverAt = coverAt;
C.dropVec = function (k) {
  cvLast = null;
  const t = LIVE.vec.get(k); LIVE.vec.delete(k);
  if (!t) return;
  for (const id of t.ids) {
    const L = LIVE.lines.get(id); LIVE.lines.delete(id);
    if (L && L.br) for (const q of [0, L.n - 1]) { const B = bendOf(L.z), bk = pk(L.px[q], L.py[q]), a = B.get(bk); if (a) { const f = a.filter(v => v !== id); if (f.length) B.set(bk, f); else B.delete(bk); } }
  }
};
C.lineById = (id) => id < LID0 ? C.lines[id] : LIVE.lines.get(id);

/* natural terrain height: real relief + procedural detail, no roads */
function natural(x, y) {
  C.inv(x, y, LL);
  const lon = LL[0], lat = LL[1];
  const fx = (lon - LON0) * RES, fy = (LAT1 - lat) * RES;
  S.lon = lon; S.lat = lat; S.conv = LL[2]; S.fx = fx; S.fy = fy;
  const live = ZQ >= 0 && LIVE.on ? demLive(ZQ, lon, lat) : NaN;
  let base = live === live ? live : demCubic(fx, fy);
  const oc0 = bil(lay, 4 * WH, fx, fy);
  // coarse relief smears coastal land below sea level: keep land dry
  if (live !== live && oc0 < 0.5 && base < 3 && base > -25) base = Math.max(base, 1.2 + (0.5 - oc0) * 5);
  // live: offshore bathymetry is coarse (~1-2 km), so shallow flats hover around 0 m.
  // At sea, push anything below 1.2 m down (continuous; real land sits higher).
  if (live === live && oc0 > 0.1 && base < 1.2) base = mix(base, 1.2 - (1.2 - base) * 2.5, sstep(0.1, 0.5, oc0));
  S.dem = base; S.live = live === live ? 1 : 0;
  const rel = bil(relief, 0, fx, fy);
  const cl = near(0, fx, fy); S.clim = cl; let grp = CG[cl];
  if (grp === OCEANIC && lon > -100) grp = CONT;                         // Appalachian highlands: hardwoods
  else if (grp === MED && (lat > 41.8 || (lat > 38.5 && lon < -123.2))) grp = OCEANIC; // Pacific NW coast: rainforest
  S.grp = grp;
  const oc = oc0; S.ocean = oc;
  const lc = bil(lay, 2 * WH, fx, fy) / 255; S.lakecov = lc;
  if (lc > 0.02) { const id = near(3 * WH, fx, fy); S.lakeLevel = id > 0 ? META.lakes[id - 1].level : -1e9; } else S.lakeLevel = -1e9;
  S.water = oc > 0.5 ? 0 : (lc > 0.45 ? S.lakeLevel : -1e9);
  const rough = clamp(rel / 1400, 0, 1); S.rough = rough;
  if (S.live) // real relief: keep only wavelengths the data cannot resolve (wheel-scale lumps)
    return base + (nC(x / 64, y / 64) * (0.2 + 0.5 * rough) + nD(x / 19, y / 19) * (0.08 + 0.22 * rough)) * sstep(-1, 2, base);
  const land = sstep(-60, 15, base);
  let d = 0;
  // broad rolling ground everywhere
  d += fbm(nA, x / 2400, y / 2400, 3) * (3 + 36 * Math.sqrt(rough));
  // ridged mountain detail where the real relief is big
  if (rough > 0.03) d += (ridged(x / 3100, y / 3100, 6) - 0.4) * 320 * Math.pow(rough, 1.25);
  // small scale lumps (wheel scale)
  d += nC(x / 64, y / 64) * (0.45 + 2.6 * rough) + nD(x / 19, y / 19) * (0.12 + 0.5 * rough);
  let h = base + d * land;
  // arid erosion: terraces, mesas, buttes
  if ((grp === HOTDES || grp === COLDDES || grp === STEPPE) && rough > 0.07) {
    const st = 34 + 20 * nA(x / 9000, y / 9000);
    const t = h / st, f = Math.floor(t), fr = t - f;
    const tf = (f + sstep(0.55, 0.8, fr)) * st;
    const w = sstep(0.07, 0.2, rough) * (1 - sstep(0.65, 0.95, rough)) * (0.45 + 0.4 * nB(x / 5000, y / 5000));
    h = mix(h, tf, clamp(w, 0, 0.85));
  }
  // dunes on flat hot deserts
  if (grp === HOTDES && rough < 0.14) {
    const dz = sstep(0.1, 0.5, nA(x / 7000 + 40, y / 7000)) * (1 - rough / 0.14);
    if (dz > 0) {
      const ph = (x * 0.8 + y * 0.35) / 140 + fbm(nC, x / 900, y / 900, 2) * 3;
      const r1 = 1 - Math.abs(Math.sin(ph)); h += r1 * r1 * 9 * dz;
    }
  }
  return h;
}
C.natural = natural;

/* ---------------- dense polylines ---------------- */
const STEP_ROAD = 10, STEP_RIVER = 20, HB = 256, BB = 32;
function dense(L) {
  if (L.d) return L.d;
  const P = L.px, Q = L.py, m = L.n, step = L.kind ? STEP_RIVER : STEP_ROAD;
  const xs = [], ys = [];
  if (L.live) { // OSM geometry is already accurate: straight resampling, no spline
    for (let i = 0; i < m - 1; i++) {
      const k = Math.max(1, Math.ceil(Math.hypot(P[i + 1] - P[i], Q[i + 1] - Q[i]) / step));
      for (let j = 0; j < k; j++) { xs.push(P[i] + (P[i + 1] - P[i]) * j / k); ys.push(Q[i] + (Q[i + 1] - Q[i]) * j / k); }
    }
    xs.push(P[m - 1]); ys.push(Q[m - 1]);
    return (L.d = mkDense(L, xs, ys));
  }
  const dd = (a, b) => Math.max(1e-3, Math.pow(Math.hypot(P[a] - P[b], Q[a] - Q[b]), 0.5));
  for (let i = 0; i < m - 1; i++) {
    let x1 = P[i], y1 = Q[i], x2 = P[i + 1], y2 = Q[i + 1];
    let x0, y0, x3, y3;
    if (i > 0) { x0 = P[i - 1]; y0 = Q[i - 1]; } else { x0 = 2 * x1 - x2; y0 = 2 * y1 - y2; }
    if (i + 2 < m) { x3 = P[i + 2]; y3 = Q[i + 2]; } else { x3 = 2 * x2 - x1; y3 = 2 * y2 - y1; }
    const t0 = 0, t1 = Math.max(1e-3, Math.pow(Math.hypot(x1 - x0, y1 - y0), .5)), t2 = t1 + Math.max(1e-3, Math.pow(Math.hypot(x2 - x1, y2 - y1), .5)), t3 = t2 + Math.max(1e-3, Math.pow(Math.hypot(x3 - x2, y3 - y2), .5));
    const seg = Math.hypot(x2 - x1, y2 - y1), k = Math.max(1, Math.ceil(seg / step));
    for (let j = 0; j < k; j++) {
      const t = t1 + (t2 - t1) * j / k;
      const a1x = (t1 - t) / (t1 - t0) * x0 + (t - t0) / (t1 - t0) * x1, a1y = (t1 - t) / (t1 - t0) * y0 + (t - t0) / (t1 - t0) * y1;
      const a2x = (t2 - t) / (t2 - t1) * x1 + (t - t1) / (t2 - t1) * x2, a2y = (t2 - t) / (t2 - t1) * y1 + (t - t1) / (t2 - t1) * y2;
      const a3x = (t3 - t) / (t3 - t2) * x2 + (t - t2) / (t3 - t2) * x3, a3y = (t3 - t) / (t3 - t2) * y2 + (t - t2) / (t3 - t2) * y3;
      const b1x = (t2 - t) / (t2 - t0) * a1x + (t - t0) / (t2 - t0) * a2x, b1y = (t2 - t) / (t2 - t0) * a1y + (t - t0) / (t2 - t0) * a2y;
      const b2x = (t3 - t) / (t3 - t1) * a2x + (t - t1) / (t3 - t1) * a3x, b2y = (t3 - t) / (t3 - t1) * a2y + (t - t1) / (t3 - t1) * a3y;
      xs.push((t2 - t) / (t2 - t1) * b1x + (t - t1) / (t2 - t1) * b2x); ys.push((t2 - t) / (t2 - t1) * b1y + (t - t1) / (t2 - t1) * b2y);
    }
  }
  xs.push(P[m - 1]); ys.push(Q[m - 1]);
  const d = mkDense(L, xs, ys);
  if (L.kind === 1) { // which way is downstream
    const z0 = ZQ; ZQ = -1;
    const ha = natural(d.x[0], d.y[0]), hb = natural(d.x[d.n - 1], d.y[d.n - 1]);
    ZQ = z0;
    L.down = ha >= hb ? 1 : -1;
  }
  L.d = d;
  return d;
}
function mkDense(L, xs, ys) {
  const n = xs.length;
  const d = { n, x: Float64Array.from(xs), y: Float64Array.from(ys), s: new Float64Array(n), tx: new Float32Array(n), ty: new Float32Array(n), h: new Float32Array(n), hb: new Uint8Array(Math.ceil(n / HB) + 1) };
  if (L.live) d.h.fill(NaN);
  for (let i = 1; i < n; i++) d.s[i] = d.s[i - 1] + Math.hypot(d.x[i] - d.x[i - 1], d.y[i] - d.y[i - 1]);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let tx = d.x[b] - d.x[a], ty = d.y[b] - d.y[a]; const l = Math.hypot(tx, ty) || 1;
    d.tx[i] = tx / l; d.ty[i] = ty / l;
  }
  const nb = Math.ceil(n / BB);
  d.bb = new Float64Array(nb * 4);
  for (let b = 0; b < nb; b++) {
    let x0 = 1e12, y0 = 1e12, x1 = -1e12, y1 = -1e12;
    for (let i = b * BB; i <= Math.min(n - 1, (b + 1) * BB); i++) { x0 = Math.min(x0, d.x[i]); x1 = Math.max(x1, d.x[i]); y0 = Math.min(y0, d.y[i]); y1 = Math.max(y1, d.y[i]); }
    d.bb[b * 4] = x0; d.bb[b * 4 + 1] = y0; d.bb[b * 4 + 2] = x1; d.bb[b * 4 + 3] = y1;
  }
  return d;
}
/* road classes. 0-2 come from the baked Natural Earth data, 3-5 only from OSM.
   0 interstate (both carriageways in one line)   1 two-lane highway   2 minor paved road
   3 one carriageway of a divided road (one-way)  4 dirt road / track  5 residential street */
const RW = [16.6, 5.0, 3.9, 6.6, 2.9, 3.6];       // drivable half width incl. shoulder
const RFLAT = [19, 7.2, 5.8, 8.6, 4.2, 5.2];      // flat zone half width
const LHW = [5.6, 4.9, 3.8, 5.6, 2.6, 3.4];       // ribbon half width per lane
const RVIS = [0, 1, 2, 0, 3, 2];                  // marking style in the road shader
const WRECKP = [0.11, 0.07, 0.045, 0.06, 0.015, 0.02];
const GRADE = [0.055, 0.075, 0.095];
const RIVW = [0, 9, 22, 60];        // river half width by class
C.RW = RW; C.RFLAT = RFLAT; C.RIVW = RIVW;
C.PAVED = (cls) => cls !== 4;

/* live road surface height at a point: the bare-earth DEM smoothed over ~40 m.
   Pointwise, so two tiles that share a cut point, and two roads that meet, agree on its height.
   Uses the DEM only (S.dem), not natural()'s procedural lumps: those are up to ±0.7 m over ~20-60 m
   in rough country, the wavelengths that rock a car's suspension at road speed. */
const RING = [];
for (let a = 0; a < 6; a++) RING.push([Math.cos(a * Math.PI / 3) * 9, Math.sin(a * Math.PI / 3) * 9, 1]);
for (let a = 0; a < 6; a++) RING.push([Math.cos((a + 0.5) * Math.PI / 3) * 20, Math.sin((a + 0.5) * Math.PI / 3) * 20, 0.6]);
RING.push([0, 0, 2]); // centre last: leaves S describing the point itself
function roadF(x, y) {
  const z0 = ZQ; ZQ = ZROAD;
  let s = 0, w = 0;
  for (const [ox, oy, wt] of RING) { natural(x + ox, y + oy); s += S.dem * wt; w += wt; }
  ZQ = z0;
  let h = s / w;
  if (S.water > -1e8 && S.ocean > 0.5) h = Math.max(h, S.water + 0.8);
  return h;
}
/* bridges: deck runs straight between the abutments, found by walking
   along connected bridge pieces (across tile cuts) up to BRW metres */
const BRW = 600;
function polyLen(L) { let s = 0; for (let i = 1; i < L.n; i++) s += Math.hypot(L.px[i] - L.px[i - 1], L.py[i] - L.py[i - 1]); return s; }
/* follow connected bridge pieces from one end of L for at least BRW metres.
   Returns the points beyond that end (arc measured from that end), whether
   the bridge really ends there, and the arc at which an unloaded tile stopped us. */
function walk(L, fwd) {
  let cur = L, atEnd = fwd, len = 0, guard = 0, end = false, unk = Infinity;
  let x = atEnd ? L.px[L.n - 1] : L.px[0], y = atEnd ? L.py[L.n - 1] : L.py[0];
  const pts = [], seen = new Set([L.id]);
  while (len < BRW && guard++ < 64) {
    const cut = atEnd ? cur.cutE : cur.cutS;
    if (cut >= 0 && !LIVE.vec.has(cut)) { unk = len; break; }   // neighbour tile not settled yet
    const nx = bendNear(L.z, x, y, seen);
    if (!nx) { end = true; break; }
    seen.add(nx.id);
    const fromStart = Math.hypot(nx.px[0] - x, nx.py[0] - y) <= Math.hypot(nx.px[nx.n - 1] - x, nx.py[nx.n - 1] - y);
    for (let q = 1; q < nx.n; q++) {
      const a = fromStart ? q - 1 : nx.n - q, b = fromStart ? q : nx.n - 1 - q;
      len += Math.hypot(nx.px[b] - nx.px[a], nx.py[b] - nx.py[a]);
      pts.push(nx.px[b], nx.py[b], len);
    }
    atEnd = fromStart;
    x = atEnd ? nx.px[nx.n - 1] : nx.px[0]; y = atEnd ? nx.py[nx.n - 1] : nx.py[0];
    cur = nx;
  }
  return { pts, len, end, unk };
}
/* the bridge as one polyline in L's arc coordinates (L starts at 0) */
function bridgeChain(L) {
  if (L.ch) return L.ch;
  const b = walk(L, false), f = walk(L, true), len = polyLen(L);
  const X = [], Y = [], A = [];
  for (let q = b.pts.length - 3; q >= 0; q -= 3) { X.push(b.pts[q]); Y.push(b.pts[q + 1]); A.push(-b.pts[q + 2]); }
  let s = 0;
  for (let i = 0; i < L.n; i++) { if (i) s += Math.hypot(L.px[i] - L.px[i - 1], L.py[i] - L.py[i - 1]); X.push(L.px[i]); Y.push(L.py[i]); A.push(s); }
  for (let q = 0; q < f.pts.length; q += 3) { X.push(f.pts[q]); Y.push(f.pts[q + 1]); A.push(len + f.pts[q + 2]); }
  const ch = { X, Y, A, lo: -b.len, hi: len + f.len, endLo: b.end, endHi: f.end, unkLo: -b.unk, unkHi: len + f.unk };
  if (b.unk === Infinity && f.unk === Infinity) L.ch = ch;
  return ch;
}
function chainAt(ch, a, out) {
  let k = 1; while (k < ch.A.length - 1 && ch.A[k] < a) k++;
  const t = clamp((a - ch.A[k - 1]) / ((ch.A[k] - ch.A[k - 1]) || 1), 0, 1);
  out[0] = mix(ch.X[k - 1], ch.X[k], t); out[1] = mix(ch.Y[k - 1], ch.Y[k], t);
  return out;
}
const CP = [0, 0];
/* bridge deck at arc s of L: a straight line between the abutments, or between
   the points BRW metres either way if the bridge is longer than that. Depends
   only on data within BRW of the point, which liveNeeds guarantees is loaded. */
function bridgeDeck(L, s, h) {
  const ch = bridgeChain(L), lo = s - BRW, hi = s + BRW;
  if ((lo < ch.lo && ch.unkLo > -Infinity) || (hi > ch.hi && ch.unkHi < Infinity)) dmiss |= 1;
  const aA = Math.max(lo, ch.lo), aB = Math.min(hi, ch.hi);
  const water = S.water;
  chainAt(ch, aA, CP); const hA = roadF(CP[0], CP[1]);
  chainAt(ch, aB, CP); const hB = roadF(CP[0], CP[1]);
  let deck = mix(hA, hB, aB > aA ? (s - aA) / (aB - aA) : 0);
  if (water > -1e8) { // over open water: clear the waves, ramping up from each real abutment
    const de = Math.min(aA === ch.lo && ch.endLo ? s - aA : 1e9, aB === ch.hi && ch.endHi ? aB - s : 1e9);
    deck = Math.max(deck, Math.min(water + 7, h + de * 0.06));
  }
  return Math.max(deck, h);
}
function liveH(L, d, i) {
  dmiss = 0;
  let h = roadF(d.x[i], d.y[i]);
  if (L.br) h = bridgeDeck(L, d.s[i], h);
  h = Math.fround(h);             // same value whether fresh or read back from the float32 cache
  if (!(dmiss & 1)) d.h[i] = h;   // cache only once every tile involved is settled
  return h;
}

function blockHeights(L, d, b) {
  if (d.hb[b]) return;
  const z0 = ZQ; ZQ = -1; // baked roads/rivers follow the baked relief
  try { blockHeights0(L, d, b); } finally { ZQ = z0; }
}
function blockHeights0(L, d, b) {
  const a = b * HB, e = Math.min(d.n, (b + 1) * HB), pad = 110;
  const a0 = Math.max(0, a - pad), e0 = Math.min(d.n, e + pad), m = e0 - a0;
  const raw = new Float64Array(m), wat = new Float64Array(m);
  for (let k = 0; k < m; k++) { raw[k] = natural(d.x[a0 + k], d.y[a0 + k]); wat[k] = S.water; }
  let h = raw;
  const box = (src, r) => { const out = new Float64Array(m); const ps = new Float64Array(m + 1); for (let k = 0; k < m; k++) ps[k + 1] = ps[k] + src[k]; for (let k = 0; k < m; k++) { const lo = Math.max(0, k - r), hi = Math.min(m, k + r + 1); out[k] = (ps[hi] - ps[lo]) / (hi - lo); } return out; };
  if (L.kind === 0) {
    const r = [26, 15, 9][L.cls];
    h = box(box(raw, r), r);
    for (let k = 0; k < m; k++) {
      const g = a0 + k, w = Math.min(1, g / 25, (d.n - 1 - g) / 25);
      h[k] = mix(raw[k], h[k], clamp(w, 0, 1));
      if (wat[k] > -1e8) h[k] = Math.max(h[k], wat[k] + 2.5);
    }
    const gr = GRADE[L.cls];
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 1; k < m; k++) { const ds = d.s[a0 + k] - d.s[a0 + k - 1]; h[k] = clamp(h[k], h[k - 1] - gr * ds, h[k - 1] + gr * ds); }
      for (let k = m - 2; k >= 0; k--) { const ds = d.s[a0 + k + 1] - d.s[a0 + k]; h[k] = clamp(h[k], h[k + 1] - gr * ds, h[k + 1] + gr * ds); }
    }
  } else {
    const mn = new Float64Array(m);
    for (let k = 0; k < m; k++) { let v = 1e9; for (let j = Math.max(0, k - 6); j <= Math.min(m - 1, k + 6); j++) v = Math.min(v, raw[j]); mn[k] = v; }
    h = box(mn, 5);
    if (L.down > 0) { for (let k = 1; k < m; k++) h[k] = Math.min(h[k], h[k - 1]); }
    else { for (let k = m - 2; k >= 0; k--) h[k] = Math.min(h[k], h[k + 1]); }
  }
  for (let i = a; i < e; i++) d.h[i] = h[i - a0];
  d.hb[b] = 1;
}
function hAt(L, d, i) {
  if (L.live) { const h = d.h[i]; return h === h ? h : liveH(L, d, i); }
  const b = (i / HB) | 0; if (!d.hb[b]) blockHeights(L, d, b); return d.h[i];
}
C.hAt = hAt; C.dense = dense;

/* collect dense segments of lines near a box */
/* baked roads only show where the live road tile failed (absent) */
function neOk(x, y) { return vecAt(x, y) === null; }
function addSegs(seg, L, d, X0, Y0, X1, Y1, stride, liveFilter) {
  const nb = d.bb.length / 4;
  let last = -10;
  for (let b = 0; b < nb; b++) {
    if (d.bb[b * 4] > X1 || d.bb[b * 4 + 2] < X0 || d.bb[b * 4 + 1] > Y1 || d.bb[b * 4 + 3] < Y0) continue;
    const s0 = Math.ceil(b * BB / stride) * stride;
    for (let i = s0; i < Math.min(d.n - 1, (b + 1) * BB); i += stride) {
      const j = Math.min(d.n - 1, i + stride);
      const xa = d.x[i], ya = d.y[i], xb = d.x[j], yb = d.y[j];
      if (Math.max(xa, xb) < X0 || Math.min(xa, xb) > X1 || Math.max(ya, yb) < Y0 || Math.min(ya, yb) > Y1) continue;
      if (i === last) continue; last = i;
      if (liveFilter && !neOk((xa + xb) / 2, (ya + yb) / 2)) continue;
      seg.ax.push(xa); seg.ay.push(ya); seg.bx.push(xb); seg.by.push(yb);
      seg.ha.push(hAt(L, d, i)); seg.hb.push(hAt(L, d, j));
      seg.cls.push(L.cls); seg.line.push(L.id); seg.ia.push(i); seg.sa.push(d.s[i]); seg.sb.push(d.s[j]); seg.br.push(L.br ? 1 : 0);
      seg.n++;
    }
  }
}
/* live road pieces from the z14 tiles that cover a box */
function liveLinesIn(X0, Y0, X1, Y1, cb) {
  for (const k of tilesFor(VZ, X0, Y0, X1, Y1, new Set())) {
    const t = LIVE.vec.get(k); if (!t) continue;
    for (const id of t.ids) {
      const L = LIVE.lines.get(id), b = L.box;
      if (b[0] > X1 || b[2] < X0 || b[1] > Y1 || b[3] < Y0) continue;
      cb(L);
    }
  }
}
/* collect dense segments of lines near a box. baked=true ignores live data (spawn search) */
function gather(x0, y0, x1, y1, margin, kind, stride, baked) {
  const seg = { n: 0, ax: [], ay: [], bx: [], by: [], ha: [], hb: [], cls: [], line: [], ia: [], sa: [], sb: [], br: [] };
  const live = LIVE.on && !baked;
  if (live && kind === 1) return seg; // baked rivers follow the baked relief: off with real terrain
  const ids = linesIn(x0 - margin, y0 - margin, x1 + margin, y1 + margin);
  const X0 = x0 - margin, Y0 = y0 - margin, X1 = x1 + margin, Y1 = y1 + margin;
  for (const id of ids) {
    const L = C.lines[id]; if (L.kind !== kind) continue;
    if (kind === 1 && stride > 2 && L.cls < 2) continue;
    addSegs(seg, L, dense(L), X0, Y0, X1, Y1, stride, live);
  }
  if (live) liveLinesIn(X0, Y0, X1, Y1, (L) => addSegs(seg, L, dense(L), X0, Y0, X1, Y1, stride, false));
  return seg;
}
C.gather = gather;

const NR = { k: -1, d: 1e9, t: 0, h: 0, side: 0 };
function nearestSeg(seg, px, py, maxD, skipBr) {
  NR.k = -1; NR.d = maxD;
  for (let k = 0; k < seg.n; k++) {
    if (skipBr && seg.br[k]) continue;
    const ax = seg.ax[k], ay = seg.ay[k], ex = seg.bx[k] - ax, ey = seg.by[k] - ay;
    const qx = px - ax, qy = py - ay;
    if (Math.abs(qx) > maxD + 60 || Math.abs(qy) > maxD + 60) continue;
    const ll = ex * ex + ey * ey;
    let t = ll > 0 ? (qx * ex + qy * ey) / ll : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = qx - ex * t, dy = qy - ey * t, dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < NR.d) { NR.d = dist; NR.k = k; NR.t = t; NR.side = ex * qy - ey * qx > 0 ? 1 : -1; }
  }
  if (NR.k >= 0) NR.h = mix(seg.ha[NR.k], seg.hb[NR.k], NR.t);
  return NR.k;
}

/* apply lakes, roads, rivers to a natural height (needs natural() just called) */
function lakeCarve(h) {
  const lc = S.lakecov;
  if (lc > 0.02 && S.lakeLevel > -1e8) {
    if (S.live) { // real relief already has the basin: only sink the shore just under the water line
      const k = sstep(0.25, 0.6, lc) * (1 - sstep(S.lakeLevel - 0.5, S.lakeLevel + 2, h));
      return mix(h, Math.min(h, S.lakeLevel - 0.6 - 5 * lc), k);
    }
    const tgt = S.lakeLevel - 1.2 - 14 * lc;
    h = mix(h, Math.min(h, tgt), sstep(0.08, 0.5, lc));
  }
  return h;
}
function roadBlend(h, roads, px, py) {
  if (!roads || !roads.n) return h;
  if (nearestSeg(roads, px, py, 140, true) < 0) return h; // ground under bridges stays
  const cls = roads.cls[NR.k], flat = RFLAT[cls], hr = NR.h;
  const bw = Math.min(110, 6 + Math.abs(h - hr) * 1.6);
  return mix(hr, h, sstep(flat, flat + bw, NR.d));
}
function riverCarve(h, rivers, px, py) {
  if (!rivers || !rivers.n) return h;
  if (nearestSeg(rivers, px, py, 320) < 0) return h;
  const w = RIVW[rivers.cls[NR.k]], hs = NR.h - 0.6, depth = 1.2 + w * 0.06;
  const bank = w * 2.5 + 24;
  if (NR.d < w) { const t = NR.d / w; return Math.min(h, hs - depth * (1 - t * t)); }
  if (NR.d < w + bank) return Math.min(h, mix(hs + 0.3, Math.max(h, hs + 0.3), sstep(w, w + bank, NR.d)));
  return h;
}

/* full analytic height, used by physics fallback, spawning, AI */
C.heightAt = function (x, y) {
  const z0 = ZQ; ZQ = LIVE.on ? ZT[0] : -1;
  let h = natural(x, y); h = lakeCarve(h);
  ZQ = z0;
  const r = gather(x - 1, y - 1, x + 1, y + 1, 160, 0, 1); h = roadBlend(h, r, x, y);
  const v = gather(x - 1, y - 1, x + 1, y + 1, 340, 1, 1); h = riverCarve(h, v, x, y);
  return h;
};

/* drivable road surface under a point: the highest deck at or below yMax
   (so a car under an overpass stays on the lower road). Each line counts once, with its
   NEAREST segment (the one the ribbon draws there): the next segment's clamped end point is
   also within the road width, and on a grade it is higher or lower than the surface, which
   made a 10 m staircase under the wheels on every hill. Segments of a line are contiguous
   in seg (gather adds them line by line). */
const RU_H = [], RU_M = [];
C.roadUnder = function (seg, px, py, yMax) {
  NR.k = -1; let best = -1e9, nc = 0;
  let line = -1, lk = -1, ld = 1e9, lt = 0, lside = 0;
  const flush = () => {
    if (lk < 0) return;
    const h = mix(seg.ha[lk], seg.hb[lk], lt);
    if (h > yMax) return;
    RU_H[nc] = h; RU_M[nc] = RW[seg.cls[lk]] + 0.4 - ld; nc++;   // height, depth inside the road edge
    if (h > best) { best = h; NR.k = lk; NR.d = ld; NR.t = lt; NR.h = h; NR.side = lside; }
  };
  for (let k = 0; k < seg.n; k++) {
    if (seg.line[k] !== line) { flush(); line = seg.line[k]; lk = -1; ld = 1e9; }
    const cls = seg.cls[k], w = RW[cls] + 0.4;
    const ax = seg.ax[k], ay = seg.ay[k], ex = seg.bx[k] - ax, ey = seg.by[k] - ay;
    const qx = px - ax, qy = py - ay;
    if (Math.abs(qx) > w + 40 || Math.abs(qy) > w + 40) continue;
    const ll = ex * ex + ey * ey;
    let t = ll > 0 ? (qx * ex + qy * ey) / ll : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = qx - ex * t, dy = qy - ey * t, dist = Math.sqrt(dx * dx + dy * dy);
    if (dist >= w || (cls === 0 && dist < 3.6) || dist >= ld) continue;
    lk = k; ld = dist; lt = t; lside = ex * qy - ey * qx > 0 ? 1 : -1;
  }
  flush();
  // roads that meet at grade (within 2 m: not an overpass) rarely agree on their height (baked
  // profiles are smoothed line by line): blend them by how far inside each road the point is,
  // so a junction is a ramp, not a step. A road fades in from its edge over 6 m.
  if (nc > 1) {
    let sw = 0, sh = 0;
    for (let i = 0; i < nc; i++) if (best - RU_H[i] < 2) { const w = clamp(RU_M[i] / 6, 0, 1); sw += w; sh += w * RU_H[i]; }
    if (sw > 1e-6) NR.h = sh / sw;
  }
  return NR.k;
};

/* nearest road with surface info (main thread physics + HUD) */
C.roadAt = function (x, y, maxD) {
  const r = gather(x - 1, y - 1, x + 1, y + 1, maxD + 10, 0, 1);
  if (nearestSeg(r, x, y, maxD) < 0) return null;
  const k = NR.k, L = C.lineById(r.line[k]), cls = r.cls[k];
  const ex = r.bx[k] - r.ax[k], ey = r.by[k] - r.ay[k], l = Math.hypot(ex, ey) || 1;
  return { d: NR.d, side: NR.side, h: NR.h, cls, name: L.name, line: L.id, live: !!L.live, bridge: !!L.br, tx: ex / l, ty: ey / l, i: r.ia[k], paved: cls !== 4 && NR.d < RW[cls] && !(cls === 0 && NR.d < 3.6) };
};

/* ---------------- towns & hamlets ---------------- */
const HAM_CELL = 7000;
const HA = ['Dry', 'Cedar', 'Lone', 'Copper', 'Red', 'Willow', 'Dust', 'Iron', 'Pine', 'Rattlesnake', 'Coyote', 'Eagle', 'Salt', 'Silver', 'Hollow', 'Bitter', 'Antelope', 'Crow', 'Sunset', 'Broken', 'Tin', 'Juniper', 'Mesa', 'Last', 'Buffalo', 'Hickory', 'Maple', 'Prairie', 'Black', 'White'];
const HB2 = ['Creek', 'Springs', 'Junction', 'Gap', 'Flats', 'Wells', 'Ridge', 'Crossing', 'Hollow', 'Fork', 'Station', 'Bend', 'Corners', 'Mill', 'Butte', 'Valley', 'Point', 'Rest'];
const hamCache = new Map();
function hamlet(cx, cy) {
  const k = ckey(cx, cy);
  if (hamCache.has(k)) return hamCache.get(k);
  let res = null;
  if (hash2(cx, cy, 77) < 0.34) {
    const mx = (cx + 0.5) * HAM_CELL, my = (cy + 0.5) * HAM_CELL;
    const ids = linesIn(mx - HAM_CELL / 2, my - HAM_CELL / 2, mx + HAM_CELL / 2, my + HAM_CELL / 2);
    let best = 1e9, bx = 0, by = 0, bl = -1, bi = 0;
    for (const id of ids) {
      const L = C.lines[id]; if (L.kind !== 0) continue;
      for (let i = 0; i < L.n; i++) { const dd = Math.hypot(L.px[i] - mx, L.py[i] - my); if (dd < best) { best = dd; bx = L.px[i]; by = L.py[i]; bl = id; bi = i; } }
    }
    if (bl >= 0 && best < HAM_CELL * 0.45) {
      let close = false; for (const p of C.places) if (Math.abs(p.x - bx) < p.r + 3000 && Math.abs(p.y - by) < p.r + 3000 && Math.hypot(p.x - bx, p.y - by) < p.r + 2500) { close = true; break; }
      if (!close) {
        const L = C.lines[bl];
        const j = Math.min(L.n - 1, bi + 1), i0 = j === bi ? bi - 1 : bi;
        const tx = L.px[j] - L.px[i0], ty = L.py[j] - L.py[i0], tl = Math.hypot(tx, ty) || 1;
        const nm = HA[(hash2(cx, cy, 5) * HA.length) | 0] + ' ' + HB2[(hash2(cx, cy, 6) * HB2.length) | 0];
        res = { i: 100000 + k, name: nm, state: '', x: bx, y: by, pop: 300 + hash2(cx, cy, 8) * 1500, r: 260, ham: true, line: bl, tx: tx / tl, ty: ty / tl, cls: L.cls };
      }
    }
  }
  hamCache.set(k, res);
  return res;
}
function townsNear(x0, y0, x1, y1) {
  const out = [];
  for (const p of C.places) if (p.x + p.r > x0 && p.x - p.r < x1 && p.y + p.r > y0 && p.y - p.r < y1) out.push(p);
  if (LIVE.on) return out;
  for (let cx = Math.floor((x0 - 400) / HAM_CELL); cx <= Math.floor((x1 + 400) / HAM_CELL); cx++)
    for (let cy = Math.floor((y0 - 400) / HAM_CELL); cy <= Math.floor((y1 + 400) / HAM_CELL); cy++) {
      const h = hamlet(cx, cy); if (h && h.x + h.r > x0 && h.x - h.r < x1 && h.y + h.r > y0 && h.y - h.r < y1) out.push(h);
    }
  return out;
}
C.townsNear = townsNear;
C.placeNear = function (x, y) {
  let best = null, bd = 1e12;
  for (const p of C.places) { const d = Math.hypot(p.x - x, p.y - y) - Math.sqrt(p.pop) * 6; if (d < bd) { bd = d; best = p; } }
  const cx = Math.floor(x / HAM_CELL), cy = Math.floor(y / HAM_CELL);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const h = hamlet(cx + i, cy + j); if (h) { const d = Math.hypot(h.x - x, h.y - y); if (d < bd) { bd = d; best = h; } } }
  return best;
};
/* atlas base: [climate code, ocean 0-1, lake cover 0-1] at lon/lat (no terrain work) */
C.mapBase = function (lon, lat, out) {
  const fx = (lon - LON0) * RES, fy = (LAT1 - lat) * RES;
  out[0] = near(0, fx, fy); out[1] = bil(lay, 4 * WH, fx, fy); out[2] = bil(lay, 2 * WH, fx, fy) / 255;
  return out;
};
C.regionAt = function (x, y) {
  natural(x, y);
  const st = near(1 * WH, S.fx, S.fy);
  return { state: st > 0 ? META.states[st - 1].name : '', abbr: st > 0 ? META.states[st - 1].abbr : '', clim: META.climCodes[S.clim] || '', grp: S.grp, biome: prairie(S.lon, S.lat, S.grp) > 0.5 ? 'Prairie' : C.GROUP_NAMES[S.grp] || '', lat: S.lat, lon: S.lon, conv: S.conv, ocean: S.ocean, rough: S.rough, lake: S.lakecov };
};
function townInfluence(towns, x, y) {
  let t = 0, tp = null;
  for (const p of towns) { const v = 1 - Math.hypot(p.x - x, p.y - y) / p.r; if (v > t) { t = v; tp = p; } }
  return [t, tp];
}
function ctrlSegs(ids, x0, y0, x1, y1, m) {
  const out = [];
  const push = (L) => {
    for (let i = 0; i < L.n - 1; i++) {
      const ax = L.px[i], ay = L.py[i], bx = L.px[i + 1], by = L.py[i + 1];
      if (Math.max(ax, bx) < x0 - m || Math.min(ax, bx) > x1 + m || Math.max(ay, by) < y0 - m || Math.min(ay, by) > y1 + m) continue;
      if (!L.live && LIVE.on && !neOk((ax + bx) / 2, (ay + by) / 2)) continue;
      out.push(ax, ay, bx - ax, by - ay, L.cls);
    }
  };
  for (const id of ids) { const L = C.lines[id]; if (L.kind === 0) push(L); }
  if (LIVE.on) liveLinesIn(x0 - m, y0 - m, x1 + m, y1 + m, (L) => { if (L.cls <= 1 || L.cls === 3) push(L); });
  return out;
}
function ctrlRoadDist(segs, x, y) {
  // distance to the control polyline (identical result at every LOD)
  let best = 1e9, ang = 0, cls = 2;
  for (let k = 0; k < segs.length; k += 5) {
    const ax = segs[k], ay = segs[k + 1], ex = segs[k + 2], ey = segs[k + 3];
    const qx = x - ax, qy = y - ay; const ll = ex * ex + ey * ey;
    let t = ll > 0 ? (qx * ex + qy * ey) / ll : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = qx - ex * t, dy = qy - ey * t, d = dx * dx + dy * dy;
    if (d < best) { best = d; ang = Math.atan2(ey, ex); cls = segs[k + 4]; }
  }
  return [Math.sqrt(best), ang, cls];
}

/* ---------------- colours ---------------- */
const lin = c => Math.pow(c / 255, 2.2);
const GCOL = {
  [HOTDES]: [214, 160, 104], [COLDDES]: [180, 154, 114], [STEPPE]: [170, 146, 98], [MED]: [178, 148, 86], [HUMID]: [124, 106, 58],
  [OCEANIC]: [76, 92, 50], [CONT]: [134, 114, 68], [SUBARC]: [88, 88, 56], [TUNDRA]: [136, 126, 102]
};
const GCOL2 = { // alternate patch colour
  [HOTDES]: [186, 118, 74], [COLDDES]: [150, 134, 100], [STEPPE]: [138, 128, 84], [MED]: [120, 110, 62], [HUMID]: [92, 90, 46],
  [OCEANIC]: [58, 76, 44], [CONT]: [100, 98, 60], [SUBARC]: [70, 78, 52], [TUNDRA]: [104, 106, 92]
};
const FORESTY = { [HUMID]: .8, [OCEANIC]: 1, [CONT]: .7, [SUBARC]: .9, [MED]: .25 };
function snowline(lat) { return 4250 - (lat - 32) * 100; }
C.snowline = snowline;

/* Great Plains prairie: Koppen alone puts forest here, reality is grassland */
function prairie(lon, lat, grp) {
  if (lon < -105 || lon > -88 || lat < 28) return 0;
  if (!(grp === HUMID || grp === CONT || grp === STEPPE || grp === OCEANIC)) return 0;
  const east = -95.5 + (lat - 40) * 0.25;            // forest-prairie border
  return (1 - sstep(east - 2.5, east + 0.5, lon)) * sstep(-105, -103, lon);
}
C.prairie = prairie;
/* ---------------- vegetation ---------------- */
const T_CON = 0, T_BRD = 1, T_DEAD = 2, T_SHR = 3, T_SAG = 4, T_JOS = 5, T_ROCK = 6, T_JUN = 7, T_PALM = 8, NTYPES = 9;
C.NTYPES = NTYPES;
const dens = new Float32Array(NTYPES);
function vegDensity(grp, h, lat, lon, slope, forest, rough, cv) {
  dens.fill(0);
  const pr = prairie(lon, lat, grp);
  const sl = snowline(lat), tl = sl - 150;
  const arid = grp === HOTDES || grp === COLDDES || grp === STEPPE;
  const m0 = (arid ? 2350 : 1650) - (lat - 35) * 70;
  const mtn = sstep(m0, m0 + 600, h) * (h < tl ? 1 : 0) * (arid ? 0.55 : 1);
  switch (grp) {
    case HOTDES:
      dens[T_SHR] = .010; dens[T_ROCK] = .0015; dens[T_DEAD] = .0004;
      if (lon > -114.2 && lon < -109.5 && lat > 31.3 && lat < 34.6 && h < 1300) dens[T_SAG] = .0022;
      if (lon > -118.6 && lon < -113.4 && lat > 33.8 && lat < 37.6 && h > 600 && h < 1900) dens[T_JOS] = .0018;
      if (lat < 34.2 && lon > -118.6 && lon < -116.4) dens[T_PALM] = .0003;
      break;
    case COLDDES: dens[T_SHR] = .028; dens[T_JUN] = .0018 + .008 * sstep(1600, 2100, h); dens[T_ROCK] = .0015; break;
    case STEPPE: dens[T_SHR] = .022; dens[T_JUN] = .002 + .012 * sstep(1500, 2100, h) * (lon < -100 ? 1 : 0.2); dens[T_ROCK] = .0008; dens[T_BRD] = lon > -100 ? .0015 * forest : 0; break;
    case MED: dens[T_BRD] = .002 + .008 * forest; dens[T_SHR] = .012; if (lat < 34.6) dens[T_PALM] = .00035; break;
    case HUMID: dens[T_BRD] = .004 + .022 * forest; dens[T_CON] = (lat < 34 ? .016 : .005) * (0.3 + forest); dens[T_DEAD] = .0008; if (lat < 29.5) dens[T_PALM] = .0025;
      if (lat < 26.2) { dens[T_CON] = 0; dens[T_PALM] = .006; dens[T_BRD] = .006 + .01 * forest; } break;
    case OCEANIC: dens[T_CON] = .012 + .03 * forest; dens[T_BRD] = .003; dens[T_DEAD] = .0006; break;
    case CONT: dens[T_BRD] = .004 + .022 * forest; dens[T_CON] = lat > 43 ? (.004 + .02 * forest) : (.0008 + .003 * forest); dens[T_DEAD] = .0009; break;
    case SUBARC: dens[T_CON] = .008 + .028 * forest; dens[T_DEAD] = .0012; dens[T_BRD] = .002 * forest; break;
    case TUNDRA: dens[T_ROCK] = .003; dens[T_SHR] = .004; break;
  }
  dens[T_CON] += .03 * mtn * (0.35 + 0.65 * forest);
  if (pr > 0) { const k = 1 - pr * 0.985; dens[T_BRD] *= k; dens[T_CON] *= k * k; dens[T_DEAD] *= k; dens[T_JUN] *= k; dens[T_SHR] = Math.max(dens[T_SHR], .004 * pr); }
  if (grp === HOTDES) dens[T_DEAD] *= 0.4;
  if (h > tl) { for (let i = 0; i < NTYPES; i++) if (i !== T_ROCK && i !== T_SHR) dens[i] *= Math.max(0, 1 - (h - tl) / 200); dens[T_ROCK] += .002; }
  // steep ground (slope = rise / run): bushes and small plants thin out from ~27 deg and are gone
  // past ~40 deg; trees hold on a little longer (gone past ~45 deg). Rocks stay (cliffs get more).
  const steepS = 1 - sstep(0.5, 0.85, slope), steepT = 1 - sstep(0.65, 1.0, slope);
  for (let i = 0; i < NTYPES; i++) if (i !== T_ROCK) dens[i] *= (i === T_CON || i === T_BRD || i === T_DEAD || i === T_PALM) ? steepT : steepS;
  dens[T_ROCK] += .004 * sstep(0.35, 0.9, slope) + .0012 * rough;
  if (cv) coverVeg(dens, cv, grp, h);
  return dens;
}
/* share of each ground type in the 3 x 3 samples around (ci, cj), kernel 1 2 1 */
const CW = new Float32Array(9);
function cvShare(g, n, ci, cj, w) {
  w.fill(0);
  for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
    const u = ci + a, v = cj + b; if (u < 0 || v < 0 || u >= n || v >= n) continue;
    w[g[v * n + u]] += (2 - Math.abs(a)) * (2 - Math.abs(b)) / 16;
  }
}
/* real ground type overrides the climate guess (live OSM landcover) */
function coverVeg(d, cv, grp, h) {
  switch (cv) {
    case COV_SAND: case COV_ICE: d.fill(0); break;                         // dunes, beaches, glaciers: bare
    case COV_ROCK: { const r = d[T_ROCK]; d.fill(0); d[T_ROCK] = r * 3 + .003; d[T_SHR] = .0008; break; }
    case COV_WET:
      for (let i = 0; i < NTYPES; i++) d[i] *= i === T_DEAD ? 1.6 : i === T_ROCK ? 0 : 0.35;
      d[T_SHR] = Math.max(d[T_SHR], .006); break;
    case COV_WOOD:
      for (const i of [T_CON, T_BRD, T_JUN, T_PALM]) d[i] *= 2.2;
      if (d[T_CON] + d[T_BRD] + d[T_JUN] + d[T_PALM] < .012) {            // desert or steppe with a real wood: pick by height
        if (grp === HOTDES || grp === COLDDES || grp === STEPPE) d[T_JUN] += .012; else if (h > 1400) d[T_CON] += .012; else d[T_BRD] += .012;
      }
      d[T_SHR] *= 0.5; break;
    case COV_SCRUB:
      for (const i of [T_CON, T_BRD, T_DEAD, T_PALM]) d[i] *= 0.2;
      d[T_SHR] = Math.max(d[T_SHR], .024); break;
    case COV_GRASS:
      for (let i = 0; i < NTYPES; i++) if (i !== T_ROCK) d[i] *= 0.45; break;
    case COV_FARM:
      for (let i = 0; i < NTYPES; i++) d[i] *= i === T_ROCK ? 0.2 : 0.1; break;
  }
}
const AUTUMN = [[0.78, 0.36, 0.1], [0.62, 0.17, 0.08], [0.84, 0.6, 0.16], [0.48, 0.3, 0.14], [0.36, 0.38, 0.14], [0.7, 0.48, 0.12]];

/* ---------------- node builder ---------------- */
const RESN = 40;
C.RESN = RESN;
function compose(m, o, yaw, pitch, roll, sx, sy, sz, px, py, pz) {
  const cy = Math.cos(yaw), sy_ = Math.sin(yaw), cx = Math.cos(pitch), sx_ = Math.sin(pitch), cz = Math.cos(roll), sz_ = Math.sin(roll);
  m[o] = (cy * cz + sy_ * sx_ * sz_) * sx; m[o + 1] = cx * sz_ * sx; m[o + 2] = (-sy_ * cz + cy * sx_ * sz_) * sx; m[o + 3] = 0;
  m[o + 4] = (-cy * sz_ + sy_ * sx_ * cz) * sy; m[o + 5] = cx * cz * sy; m[o + 6] = (sy_ * sz_ + cy * sx_ * cz) * sy; m[o + 7] = 0;
  m[o + 8] = sy_ * cx * sz; m[o + 9] = -sx_ * sz; m[o + 10] = cy * cx * sz; m[o + 11] = 0;
  m[o + 12] = px; m[o + 13] = py; m[o + 14] = pz; m[o + 15] = 1;
}
C.compose = compose;

C.buildNode = function (level, ix, iy) {
  const z0 = ZQ, v0 = VZ; ZQ = LIVE.on ? ZT[level] : -1; VZ = ZVL[Math.min(level, 3)];
  try { return buildNode0(level, ix, iy); } finally { ZQ = z0; VZ = v0; }
};
function buildNode0(level, ix, iy) {
  const Sz = 256 * Math.pow(2, level), res = RESN, dx = Sz / res;
  const x0 = ix * Sz, y0 = iy * Sz, x1 = x0 + Sz, y1 = y0 + Sz;
  const near = level <= 2;
  const roads = near ? gather(x0, y0, x1, y1, 200, 0, 1 << level) : null;
  const rivers = near && !LIVE.on ? gather(x0, y0, x1, y1, 420, 1, 1 << level) : null;
  const ctrlIds = level <= 3 ? linesIn(x0 - 300, y0 - 300, x1 + 300, y1 + 300) : null;
  const csegs = ctrlIds ? ctrlSegs(ctrlIds, x0, y0, x1, y1, 400) : null;
  const towns = level <= 4 ? townsNear(x0 - 50, y0 - 50, x1 + 50, y1 + 50) : [];
  const G1 = res + 3, NG = G1 * G1;
  const hg = new Float32Array(NG);
  const nv = (res + 1) * (res + 1);
  const clim = new Uint8Array(nv), latA = new Float32Array(nv), roughA = new Float32Array(nv), rdist = new Float32Array(nv).fill(1e4), hnat = new Float32Array(nv), lonA = new Float32Array(nv);
  let lakeLvl = -1e9, lakeHits = 0, oceanHits = 0;
  for (let j = -1; j <= res + 1; j++) for (let i = -1; i <= res + 1; i++) {
    const x = x0 + i * dx, y = y0 + j * dx;
    let h = natural(x, y);
    const inner = i >= 0 && j >= 0 && i <= res && j <= res, vi = j * (res + 1) + i;
    if (inner) {
      clim[vi] = S.grp; latA[vi] = S.lat; lonA[vi] = S.lon; roughA[vi] = S.rough; hnat[vi] = h;
      if (S.lakecov > 0.3 && S.lakeLevel > -1e8) { lakeLvl = Math.max(lakeLvl, S.lakeLevel); lakeHits++; }
      if (S.ocean > 0.25) oceanHits++;
    }
    h = lakeCarve(h);
    if (roads) { h = roadBlend(h, roads, x, y); if (inner && NR.k >= 0) rdist[vi] = NR.d - RW[roads.cls[NR.k]]; }
    else if (csegs && inner && level <= 3) { const [dd, , cl] = ctrlRoadDist(csegs, x, y); rdist[vi] = dd - RW[cl] * 0.5; }
    if (rivers) h = riverCarve(h, rivers, x, y);
    hg[(j + 1) * G1 + (i + 1)] = h;
  }
  // live ground cover on a half-cell grid (2 res + 1 samples a side), levels 0..2 only
  const CN = res * 2 + 1;
  const cover = LIVE.on && near ? coverGrid(x0, y0, dx / 2, CN) : null;
  // vertices
  const skirtN = res * 4, NV = nv + skirtN;
  const pos = new Float32Array(NV * 3), nor = new Int8Array(NV * 3), col = new Uint8Array(NV * 4), aux = new Uint8Array(NV * 2);
  const heights = level === 0 ? new Float32Array(nv) : null;
  let hmin = 1e9, hmax = -1e9;
  for (let j = 0; j <= res; j++) for (let i = 0; i <= res; i++) {
    const vi = j * (res + 1) + i, g = (j + 1) * G1 + (i + 1), h = hg[g];
    if (heights) heights[vi] = h;
    hmin = Math.min(hmin, h); hmax = Math.max(hmax, h);
    pos[vi * 3] = i * dx; pos[vi * 3 + 1] = h; pos[vi * 3 + 2] = -j * dx;
    const ddx = (hg[g + 1] - hg[g - 1]) / (2 * dx), ddy = (hg[g + G1] - hg[g - G1]) / (2 * dx);
    const nx = -ddx, ny = 1, nz = ddy, nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    nor[vi * 3] = nx / nl * 127; nor[vi * 3 + 1] = ny / nl * 127; nor[vi * 3 + 2] = nz / nl * 127;
    // colour
    const x = x0 + i * dx, y = y0 + j * dx, grp = clim[vi] || HUMID;
    const c1 = GCOL[grp], c2 = GCOL2[grp];
    const pt = sstep(-0.35, 0.45, fbm(nC, x / 1400, y / 1400, 3) + 0.3 * nA(x / 180, y / 180));
    const forest = sstep(-0.1, 0.5, fbm(nD, x / 2600, y / 2600, 3)) * (FORESTY[grp] || 0) * (1 - prairie(lonA[vi], latA[vi], grp));
    const fdark = 1 - forest * (level >= 2 ? 0.45 : level === 1 ? 0.25 : 0.08);
    let r = mix(c1[0], c2[0], pt), gg = mix(c1[1], c2[1], pt), b = mix(c1[2], c2[2], pt);
    const prv = prairie(lonA[vi], latA[vi], grp);
    if (towns.length) { const [ti] = townInfluence(towns, x, y); if (ti > 0) { const k = sstep(0, 0.4, ti) * (0.55 + 0.35 * nA(x / 90, y / 90)); r = mix(r, 92, k); gg = mix(gg, 88, k); b = mix(b, 82, k); } }
    if (prv > 0) { r = mix(r, 180 - 26 * pt, prv); gg = mix(gg, 152 - 20 * pt, prv); b = mix(b, 92 - 10 * pt, prv); }
    // greener near water, browner when steep
    let cr = r * fdark, cg = gg * fdark * (1 + forest * 0.06), cb = b * fdark;
    if (cover) {                      // real ground type: 3 x 3 weighted share around the vertex, so edges blend
      cvShare(cover, CN, i * 2, j * 2, CW);
      if (CW[COV_WOOD] > 0) { const k = CW[COV_WOOD] * 0.14; cr *= 1 - k; cg *= 1 - k * 0.6; cb *= 1 - k; }
      if (CW[COV_FARM] > 0) { const q = nA(x / 60, y / 60) > 0 ? 1 : 0, k = CW[COV_FARM] * 0.8; cr = mix(cr, q ? 150 : 106, k); cg = mix(cg, q ? 138 : 128, k); cb = mix(cb, q ? 72 : 58, k); }
      if (CW[COV_WET] > 0) { const k = CW[COV_WET] * 0.85; cr = mix(cr, 62, k); cg = mix(cg, 72, k); cb = mix(cb, 46, k); }
      if (CW[COV_ROCK] > 0) { const k = CW[COV_ROCK] * 0.7; cr = mix(cr, 132 - 20 * pt, k); cg = mix(cg, 120 - 18 * pt, k); cb = mix(cb, 108 - 16 * pt, k); }
      if (CW[COV_SAND] > 0) { const k = CW[COV_SAND] * 0.92; cr = mix(cr, 222 - 14 * pt, k); cg = mix(cg, 202 - 14 * pt, k); cb = mix(cb, 148 - 14 * pt, k); }
      if (CW[COV_ICE] > 0) { const k = CW[COV_ICE]; cr = mix(cr, 238, k); cg = mix(cg, 242, k); cb = mix(cb, 246, k); }
    }
    col[vi * 4] = clamp(cr, 0, 255); col[vi * 4 + 1] = clamp(cg, 0, 255); col[vi * 4 + 2] = clamp(cb, 0, 255);
    col[vi * 4 + 3] = clamp(roughA[vi] * 255, 0, 255);
    const sl = snowline(latA[vi]);
    const snow = clamp((h - sl + 160 * nA(x / 700, y / 700) + 90) / 260, 0, 1);
    aux[vi * 2] = snow * 255;
    const rw = Math.max(0, 1 - Math.max(0, rdist[vi]) / Math.max(4, dx * 0.7));
    aux[vi * 2 + 1] = level === 0 ? 0 : clamp(rw * 255 * (level >= 3 ? 0.85 : 1), 0, 255);
  }
  // skirts
  const sk = Math.max(2, Sz * 0.012);
  const edge = [];
  for (let i = 0; i < res; i++) edge.push(i);                               // south edge j=0
  for (let j = 0; j < res; j++) edge.push(j * (res + 1) + res);             // east
  for (let i = res; i > 0; i--) edge.push(res * (res + 1) + i);             // north
  for (let j = res; j > 0; j--) edge.push(j * (res + 1));                   // west
  for (let k = 0; k < skirtN; k++) {
    const s = edge[k], d = nv + k;
    pos[d * 3] = pos[s * 3]; pos[d * 3 + 1] = pos[s * 3 + 1] - sk; pos[d * 3 + 2] = pos[s * 3 + 2];
    nor[d * 3] = nor[s * 3]; nor[d * 3 + 1] = nor[s * 3 + 1]; nor[d * 3 + 2] = nor[s * 3 + 2];
    for (let c = 0; c < 4; c++) col[d * 4 + c] = col[s * 4 + c];
    aux[d * 2] = aux[s * 2]; aux[d * 2 + 1] = aux[s * 2 + 1];
  }
  const idx = new Uint16Array(res * res * 6 + skirtN * 6);
  let p = 0;
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const a = j * (res + 1) + i, b = a + 1, c = a + res + 1, d = c + 1;
    idx[p++] = a; idx[p++] = b; idx[p++] = c; idx[p++] = b; idx[p++] = d; idx[p++] = c;
  }
  for (let k = 0; k < skirtN; k++) {
    const a = edge[k], b = edge[(k + 1) % skirtN], sa = nv + k, sb = nv + (k + 1) % skirtN;
    idx[p++] = a; idx[p++] = sa; idx[p++] = b; idx[p++] = b; idx[p++] = sa; idx[p++] = sb;
  }
  const out = { level, ix, iy, x0, y0, size: Sz, pos, nor, col, aux, idx, heights, hmin, hmax, transfer: [] };
  out.transfer.push(pos.buffer, nor.buffer, col.buffer, aux.buffer, idx.buffer);
  if (heights) out.transfer.push(heights.buffer);

  const gridH = (x, y) => { // bilinear on final grid (triangle exact not needed here)
    const fi = clamp((x - x0) / dx, 0, res - 1e-6), fj = clamp((y - y0) / dx, 0, res - 1e-6);
    const i = Math.floor(fi), j = Math.floor(fj), u = fi - i, v = fj - j;
    const g = (j + 1) * G1 + (i + 1);
    return (hg[g] * (1 - u) + hg[g + 1] * u) * (1 - v) + (hg[g + G1] * (1 - u) + hg[g + G1 + 1] * u) * v;
  };
  const gridSlope = (x, y) => { const e = dx; return Math.hypot(gridH(x + e, y) - gridH(x - e, y), gridH(x, y + e) - gridH(x, y - e)) / (2 * e); };

  /* ---- water ---- */
  const wp = [], wi = [], wa = [];
  const quad = (lvl, kind) => { const b = wp.length / 3; wp.push(0, lvl, 0, Sz, lvl, 0, 0, lvl, -Sz, Sz, lvl, -Sz); wa.push(kind, 0, kind, 0, kind, 0, kind, 0); wi.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); };
  if (oceanHits > 0 && hmin < 1) quad(0, 0);
  if (lakeHits > 0 && hmin < lakeLvl) quad(lakeLvl, 1);
  if (rivers && rivers.n) {
    // river ribbons, by contiguous runs
    let k = 0;
    while (k < rivers.n) {
      let e = k; while (e + 1 < rivers.n && rivers.line[e + 1] === rivers.line[k] && rivers.ia[e + 1] === rivers.ia[e] + (1 << level)) e++;
      const w = RIVW[rivers.cls[k]];
      const pts = [];
      for (let q = k; q <= e; q++) pts.push([rivers.ax[q], rivers.ay[q], rivers.ha[q], rivers.sa[q]]);
      pts.push([rivers.bx[e], rivers.by[e], rivers.hb[e], rivers.sb[e]]);
      for (let q = 0; q < pts.length; q++) {
        const a = pts[Math.max(0, q - 1)], c = pts[Math.min(pts.length - 1, q + 1)];
        let tx = c[0] - a[0], ty = c[1] - a[1]; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
        const [x, y, hh, s] = pts[q];
        const lift = level * 0.25;
        const b = wp.length / 3;
        wp.push(x - ty * -w - x0, hh - 0.6 + lift, -(y + tx * -w - y0), x - ty * w - x0, hh - 0.6 + lift, -(y + tx * w - y0));
        wa.push(2, s / 4 & 255, 2, s / 4 & 255);
        if (q > 0) wi.push(b - 2, b, b - 1, b - 1, b, b + 1);
      }
      k = e + 1;
    }
  }
  if (wp.length) {
    out.water = { pos: new Float32Array(wp), idx: new Uint32Array(wi), aux: new Uint8Array(wa) };
    out.transfer.push(out.water.pos.buffer, out.water.idx.buffer, out.water.aux.buffer);
  }

  /* ---- road ribbons + bridges ---- */
  if (roads && roads.n) {
    const rp = [], rn = [], ru = [], ra = [], ri = [];
    const bp = [], bn = [], bi = [];
    const lift = [0.12, 0.5, 1.7][level];
    const box = (cx, cy, cz, hx, hy, hz, yaw) => { // oriented pillar
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [cx + a * hx * c - b * hz * s, cz + a * hx * s + b * hz * c]);
      for (let f = 0; f < 4; f++) {
        const A = corners[f], B = corners[(f + 1) % 4], base = bp.length / 3;
        const nx = (B[1] - A[1]), nz = -(B[0] - A[0]), l = Math.hypot(nx, nz) || 1;
        bp.push(A[0], cy - hy, A[1], B[0], cy - hy, B[1], A[0], cy + hy, A[1], B[0], cy + hy, B[1]);
        for (let q = 0; q < 4; q++) bn.push(-nx / l, 0, -nz / l);
        bi.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
      }
    };
    const inside = (x, y) => x >= x0 && x < x1 && y >= y0 && y < y1;
    // group runs per line
    let k = 0;
    while (k < roads.n) {
      let e = k; while (e + 1 < roads.n && roads.line[e + 1] === roads.line[k] && roads.ia[e + 1] === roads.ia[e] + (1 << level)) e++;
      // trim to node interior (keep one sample beyond for continuity)
      let a = k, z = e;
      while (a <= z && !inside(roads.ax[a], roads.ay[a])) a++;
      while (z >= a && !inside(roads.ax[z], roads.ay[z])) z--;
      if (a <= z) {
        const cls = roads.cls[k];
        const pts = [];
        for (let q = a; q <= z; q++) pts.push([roads.ax[q], roads.ay[q], roads.ha[q], roads.sa[q]]);
        pts.push([roads.bx[z], roads.by[z], roads.hb[z], roads.sb[z]]);
        const lanes = cls === 0 ? [[-9.2, 5.6, -1], [9.2, 5.6, 1]] : [[0, LHW[cls], cls === 3 ? 1 : 0]];
        const vis = RVIS[cls];
        const des = clim[0] === HOTDES || clim[0] === COLDDES ? 1 : 0;
        for (const [off, hw, dir] of lanes) {
          const prof = [[-hw - 1.7, -0.9, -1.35], [-hw, 0, -1], [-hw * 0.5, 0.04, -0.5], [0, 0.07, 0], [hw * 0.5, 0.04, 0.5], [hw, 0, 1], [hw + 1.7, -0.9, 1.35]];
          const NPF = prof.length;
          const base0 = rp.length / 3;
          for (let q = 0; q < pts.length; q++) {
            const pa = pts[Math.max(0, q - 1)], pc = pts[Math.min(pts.length - 1, q + 1)];
            let tx = pc[0] - pa[0], ty = pc[1] - pa[1]; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
            const gr = (pc[2] - pa[2]) / tl;
            const nx = -gr * tx, nz = gr * ty, nl = Math.sqrt(nx * nx + 1 + nz * nz);
            const [x, y, hh, s] = pts[q];
            const cx = x + ty * off, cy = y - tx * off;   // right side = +off
            const terr = gridH(cx, cy);
            const gap = hh - terr;
            for (const [u, dy, uu] of prof) {
              const px = cx + ty * u, py = cy - tx * u;
              let yy = hh + lift + dy;
              if (dy < 0 && gap > 1.5) yy = hh + lift - 0.25; // no skirts on bridges
              rp.push(px - x0, yy, -(py - y0)); rn.push(nx / nl, 1 / nl, nz / nl);
              ru.push(uu, s);
              ra.push(vis * 60 + (dir + 1) * 10, des ? 160 + (hash1(Math.round(s / 40), 3) * 95) : hash1(Math.round(s / 40), 3) * 70);
            }
            if (q > 0) {
              const b = base0 + q * NPF, pb = b - NPF;
              for (let f = 0; f < NPF - 1; f++) ri.push(pb + f, pb + f + 1, b + f, pb + f + 1, b + f + 1, b + f);
            }
            // bridge structure
            if (level <= 1 && gap > 2.2 && q < pts.length - 1) {
              const nxp = pts[q + 1]; const ex = nxp[0] + ty * off, ey = nxp[1] - tx * off;
              for (const sd of [-1, 1]) {
                const ux = ty * (hw + 0.2) * sd, uy = -tx * (hw + 0.2) * sd;
                const A = [cx + ux - x0, -(cy + uy - y0)], B = [ex + ux - x0, -(ey + uy - y0)];
                const h0 = hh + lift, h1 = nxp[2] + lift, bs = bp.length / 3;
                // girder face + parapet
                bp.push(A[0], h0 - 1.6, A[1], B[0], h1 - 1.6, B[1], A[0], h0 + 0.9, A[1], B[0], h1 + 0.9, B[1]);
                for (let r = 0; r < 4; r++) bn.push(ty * sd, 0, tx * sd);
                if (sd > 0) bi.push(bs, bs + 2, bs + 1, bs + 1, bs + 2, bs + 3); else bi.push(bs, bs + 1, bs + 2, bs + 1, bs + 3, bs + 2);
              }
              if (gap > 3.5 && Math.floor(s / 36) !== Math.floor(nxp[3] / 36)) {
                const ph = (hh + terr) / 2;
                box(cx - x0, ph - 1, -(cy - y0), 1.1, (hh - terr) / 2 + 1, 1.1, Math.atan2(-ty, tx));
              }
            }
          }
        }
      }
      k = e + 1;
    }
    if (rp.length) {
      out.road = { pos: new Float32Array(rp), nor: new Float32Array(rn), uv: new Float32Array(ru), aux: new Uint8Array(ra), idx: new Uint32Array(ri) };
      out.transfer.push(out.road.pos.buffer, out.road.nor.buffer, out.road.uv.buffer, out.road.aux.buffer, out.road.idx.buffer);
    }
    if (bp.length) {
      out.bridge = { pos: new Float32Array(bp), nor: new Float32Array(bn), idx: new Uint32Array(bi) };
      out.transfer.push(out.bridge.pos.buffer, out.bridge.nor.buffer, out.bridge.idx.buffer);
    }
  }

  /* ---- live buildings (OSM footprints as oriented boxes) ---- */
  const LB = [], bgrid = new Map();
  const bgate = LIVE.on && level <= 3 && bldGated(level, x0, y0, x1, y1);
  if (bgate) {
    const minH = [0, 0, 12, 40][level]; // real cities are dense: far LODs keep only what reads on the skyline
    for (const k of tilesFor(ZV, x0 - 30, y0 - 30, x1 + 30, y1 + 30, new Set())) {
      const t = LIVE.vec.get(k); if (!t || !t.bld) continue;
      const A = t.bld, nb = A.length / 6;
      for (let q = 0; q < nb; q++) {
        const o = q * 6, cx = A[o], cy = A[o + 1];
        if (cx < x0 - 30 || cx >= x1 + 30 || cy < y0 - 30 || cy >= y1 + 30) continue;
        const id = (hash2(t.x * 65536 + q, t.y, 131) * 16777216) | 0;
        let ht = A[o + 5];
        if (!(ht > 5.5)) ht = (1 + Math.floor(hash2(t.x + q, t.y, 132) * 2.2)) * 3.4 + 1.5; // height not mapped
        if (ht < minH) continue;
        LB.push(cx, cy, A[o + 2], A[o + 3], A[o + 4], ht, id, cx >= x0 && cx < x1 && cy >= y0 && cy < y1 ? 1 : 0);
      }
    }
    for (let q = 0; q < LB.length; q += 8) {
      const r = Math.hypot(LB[q + 2], LB[q + 3]) / 2 + 2;
      for (let gx = Math.floor((LB[q] - r) / 16); gx <= Math.floor((LB[q] + r) / 16); gx++)
        for (let gy = Math.floor((LB[q + 1] - r) / 16); gy <= Math.floor((LB[q + 1] + r) / 16); gy++) {
          const k = gx * 1000003 + gy; let a = bgrid.get(k); if (!a) { a = []; bgrid.set(k, a); } a.push(q);
        }
    }
  }
  const inBuilding = (x, y, pad) => {
    const a = bgrid.get(Math.floor(x / 16) * 1000003 + Math.floor(y / 16)); if (!a) return false;
    for (const q of a) {
      const c = Math.cos(LB[q + 4]), s = Math.sin(LB[q + 4]), ex = x - LB[q], ey = y - LB[q + 1];
      if (Math.abs(ex * c + ey * s) < LB[q + 2] / 2 + pad && Math.abs(-ex * s + ey * c) < LB[q + 3] / 2 + pad) return true;
    }
    return false;
  };

  /* ---- vegetation scatter ---- */
  if (level <= 2) {
    const spacing = [6.5, 11, 18][level], dmul = [1, 0.5, 0.2][level];
    const area = spacing * spacing;
    const lists = []; for (let t = 0; t < NTYPES; t++) lists.push([]);
    const gx0 = Math.floor(x0 / spacing), gy0 = Math.floor(y0 / spacing), gn = Math.ceil(Sz / spacing);
    for (let gj = 0; gj < gn; gj++) for (let gi = 0; gi < gn; gi++) {
      const GX = gx0 + gi, GY = gy0 + gj;
      const r1 = hash2(GX, GY, 11 + level);
      const x = (GX + hash2(GX, GY, 21)) * spacing, y = (GY + hash2(GX, GY, 31)) * spacing;
      if (x < x0 || x >= x1 || y < y0 || y >= y1) continue;
      const fi = (x - x0) / dx, fj = (y - y0) / dx, vi = Math.round(fj) * (res + 1) + Math.round(fi);
      if (rdist[vi] < 6 + dx * 0.3) continue;
      if (LB.length && inBuilding(x, y, 1.5)) continue;
      const h = gridH(x, y);
      if ((oceanHits > 0 && h < 0.6) || (lakeHits > 0 && h < lakeLvl + 0.4)) continue; // under water
      const grp = clim[vi];
      const slope = gridSlope(x, y);
      const forest = sstep(-0.1, 0.5, fbm(nD, x / 2600, y / 2600, 3));
      const cv = cover ? cover[Math.round(fj * 2) * CN + Math.round(fi * 2)] : 0;
      const dn = vegDensity(grp, h, latA[vi], lonA[vi], slope, forest, roughA[vi], cv);
      // keep towns, water clear
      if (towns.length) { const [ti] = townInfluence(towns, x, y); if (ti > 0.15 && hash2(GX, GY, 44) > 0.06) continue; }
      if (hnat[vi] - h > 3) continue; // carved riverbed
      let acc = 0, pick = -1;
      for (let t = 0; t < NTYPES; t++) { acc += dn[t] * area * dmul * (t === T_SHR || t === T_ROCK ? (level === 0 ? 1 : 0.35) : 1); if (r1 < acc) { pick = t; break; } }
      if (pick < 0) continue;
      if (level > 0 && (pick === T_SHR) && hash2(GX, GY, 41) > 0.3) continue;
      const r2 = hash2(GX, GY, 51), r3 = hash2(GX, GY, 61), yaw = r3 * 6.283;
      let sc = 1, sxz = 1, pitch = 0, roll = 0, cr_ = 1, cg = 1, cb = 1;
      switch (pick) {
        case T_CON: sc = 8 + r2 * 16; sxz = sc * (0.3 + 0.1 * r3); cr_ = 0.16 + r3 * 0.06; cg = 0.24 + r2 * 0.08; cb = 0.14; break;
        case T_BRD: {
          sc = 6 + r2 * 9; sxz = sc * (0.75 + 0.3 * r3);
          let c = [0.3, 0.34, 0.16];
          if ((grp === CONT || grp === HUMID || (grp === STEPPE && lonA[vi] > -100)) && latA[vi] > 32.5) c = AUTUMN[(hash2(GX, GY, 71) * AUTUMN.length) | 0];
          else if (grp === MED) c = [0.26, 0.28, 0.14];
          const v = 0.8 + 0.4 * hash2(GX, GY, 81); cr_ = c[0] * v; cg = c[1] * v; cb = c[2] * v; break;
        }
        case T_DEAD: sc = 5 + r2 * 7; sxz = sc * 0.6; pitch = (r3 - 0.5) * 0.25; cr_ = .35; cg = .3; cb = .26; break;
        case T_SHR: sc = 0.6 + r2 * 1.2; sxz = sc * (1.2 + r3 * 0.5); if (grp === COLDDES || grp === STEPPE) { cr_ = .46; cg = .5; cb = .4; } else { cr_ = .42; cg = .4; cb = .24; } break;
        case T_SAG: sc = 4 + r2 * 6; sxz = sc * 0.75; cr_ = .3; cg = .38; cb = .22; break;
        case T_JOS: sc = 3 + r2 * 4; sxz = sc * 0.9; cr_ = .32; cg = .36; cb = .2; break;
        case T_ROCK: sc = 0.5 + r2 * r2 * 3.5; sxz = sc * (1 + r3 * 0.6); pitch = r3; roll = r2 * 2; { const v = 0.5 + 0.4 * r3; cr_ = v; cg = v * 0.95; cb = v * 0.88; if (grp === HOTDES || grp === COLDDES) { cr_ *= 1.15; cb *= 0.8; } } break;
        case T_JUN: sc = 2.5 + r2 * 3.5; sxz = sc * (0.9 + 0.3 * r3); cr_ = .2; cg = .26; cb = .17; break;
        case T_PALM: sc = 9 + r2 * 8; sxz = sc; pitch = (r3 - 0.5) * 0.12; cr_ = .3; cg = .34; cb = .16; break;
      }
      if (pick !== T_ROCK && pick !== T_PALM && hash2(GX, GY, 91) < 0.07 && pick !== T_SHR) { pick = T_DEAD; cr_ = .33; cg = .29; cb = .25; }
      // on a slope sink the plant by its downhill overhang, so it does not hover on the low side
      lists[pick].push(x - x0, h - (pick === T_ROCK ? sc * 0.35 : 0.2 + Math.min(slope, 1) * Math.min(sxz, 3) * 0.35), -(y - y0), yaw, pitch, roll, sxz, sc, cr_, cg, cb);
    }
    out.veg = [];
    for (let t = 0; t < NTYPES; t++) {
      const L = lists[t]; if (!L.length) continue;
      const n = L.length / 11, m = new Float32Array(n * 16), c = new Float32Array(n * 3);
      for (let q = 0; q < n; q++) {
        const o = q * 11;
        compose(m, q * 16, L[o + 3], L[o + 4], L[o + 5], L[o + 6], L[o + 7], L[o + 6], L[o], L[o + 1], L[o + 2]);
        c[q * 3] = L[o + 8]; c[q * 3 + 1] = L[o + 9]; c[q * 3 + 2] = L[o + 10];
      }
      out.veg.push({ type: t, n, m, c }); out.transfer.push(m.buffer, c.buffer);
    }
  }

  /* ---- buildings (husks) ---- */
  const B = [];
  if (towns.length && level <= 3) {
    const minH = [0, 0, 7, 22][level];
    const LOT = 40;
    const segs = csegs || ctrlSegs(linesIn(x0 - 300, y0 - 300, x1 + 300, y1 + 300), x0, y0, x1, y1, 400);
    for (let gy = Math.floor(y0 / LOT); gy < Math.ceil(y1 / LOT); gy++) for (let gx = Math.floor(x0 / LOT); gx < Math.ceil(x1 / LOT); gx++) {
      const x = (gx + 0.2 + 0.6 * hash2(gx, gy, 101)) * LOT, y = (gy + 0.2 + 0.6 * hash2(gx, gy, 102)) * LOT;
      if (x < x0 || x >= x1 || y < y0 || y >= y1) continue;
      const [t, tp] = townInfluence(towns, x, y);
      if (t <= 0) continue;
      if (LIVE.on && (!bgate || vecAt(x, y, ZV) !== null)) continue; // real footprints here (or not loaded at this range)
      const big = tp.pop > 150000;
      const prob = sstep(0, 0.3, t) * (tp.ham ? 0.5 : big ? 0.8 : 0.65);
      if (hash2(gx, gy, 103) > prob) continue;
      const c = t;
      let floors = 1 + Math.floor(hash2(gx, gy, 104) * 2.6);
      if (big) floors += Math.floor(Math.pow(c, 3.2) * hash2(gx, gy, 105) * Math.min(48, 5 + tp.pop / 35000));
      else if (tp.pop > 20000) floors += Math.floor(c * c * hash2(gx, gy, 105) * 4);
      const ht = floors * 3.4 + 1.5;
      if (ht < minH) continue;
      const [rd, ang, rcls] = ctrlRoadDist(segs, x, y);
      let w = 10 + hash2(gx, gy, 106) * 16, dd = 10 + hash2(gx, gy, 107) * 14;
      if (floors > 6) { w = 20 + hash2(gx, gy, 108) * 16; dd = 20 + hash2(gx, gy, 109) * 14; }
      if (rd < RFLAT[rcls] + 10 + Math.max(w, dd) * 0.6) continue;
      const hn = natural(x, y);
      if (S.water > -1e8 && hn < S.water + 1.5) continue;
      const yaw = rd < 260 ? ang : hash2(gx, gy, 110) * 6.28;
      B.push(x - x0, hn - 2, -(y - y0), yaw, w, dd, ht + 2, floors > 8 ? 1 : 0, gx * 7919 + gy * 104729 & 0x7fffffff);
    }
    // gas station per town (on its main road)
    if (level <= 2) for (const tp of towns) {
      let sx, sy, ang;
      if (tp.ham) { sx = tp.x + tp.ty * (RFLAT[tp.cls] + 20) * -1; sy = tp.y - tp.tx * (RFLAT[tp.cls] + 20) * -1; ang = Math.atan2(tp.ty, tp.tx); }
      else {
        const ids2 = linesIn(tp.x - 3000, tp.y - 3000, tp.x + 3000, tp.y + 3000);
        let best = 1e9; sx = tp.x; sy = tp.y; ang = 0;
        for (const id of ids2) { const L = C.lines[id]; if (L.kind) continue; for (let i = 0; i < L.n - 1; i++) { const dd = Math.hypot(L.px[i] - tp.x, L.py[i] - tp.y); if (dd < best && dd > tp.r * 0.35) { best = dd; const ex = L.px[i + 1] - L.px[i], ey = L.py[i + 1] - L.py[i], el = Math.hypot(ex, ey) || 1; sx = L.px[i] + ey / el * (RFLAT[L.cls] + 22); sy = L.py[i] - ex / el * (RFLAT[L.cls] + 22); ang = Math.atan2(ey, ex); } } }
      }
      if (sx < x0 || sx >= x1 || sy < y0 || sy >= y1) continue;
      if (LIVE.on && (!bgate || vecAt(sx, sy, ZV) !== null)) continue; // real fuel stations here
      const hn = natural(sx, sy);
      B.push(sx - x0, hn - 0.3, -(sy - y0), ang, 16, 10, 5.4, 2, tp.i * 31 + 7);
      const ox = sx - Math.sin(ang) * 0 + Math.cos(ang + Math.PI / 2) * 16, oy = sy + Math.sin(ang + Math.PI / 2) * 16;
      B.push(ox - x0, natural(ox, oy) - 1.5, -(oy - y0), ang, 12, 9, 5, 0, tp.i * 31 + 8);
    }
  }
  if (LB.length) {
    for (let q = 0; q < LB.length; q += 8) {
      if (!LB[q + 7]) continue; // neighbour's building: only for keeping trees out
      const cx = LB[q], cy = LB[q + 1], w = LB[q + 2], d = LB[q + 3], yaw = LB[q + 4], ht = LB[q + 5];
      const c = Math.cos(yaw), s = Math.sin(yaw);
      let hb = 1e9;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]]) hb = Math.min(hb, gridH(cx + a * w / 2 * c - b * d / 2 * s, cy + a * w / 2 * s + b * d / 2 * c));
      natural(cx, cy);
      if (S.water > -1e8 && hb < S.water + 0.5) continue;
      B.push(cx - x0, hb - 1, -(cy - y0), yaw, w, d, ht + 1, ht > 30 ? 1 : 0, LB[q + 6]);
    }
  }
  // live fuel stations: a pump canopy beside the nearest road
  if (bgate && level <= 2) for (const k of tilesFor(ZV, x0, y0, x1, y1, new Set())) {
    const t = LIVE.vec.get(k); if (!t || !t.fuel) continue;
    for (let q = 0; q < t.fuel.length; q += 2) {
      const fx = t.fuel[q], fy = t.fuel[q + 1];
      if (fx < x0 || fx >= x1 || fy < y0 || fy >= y1) continue;
      let sx = fx, sy = fy, ang = 0;
      if (roads && nearestSeg(roads, fx, fy, 90, true) >= 0) {
        const k2 = NR.k, ex = roads.bx[k2] - roads.ax[k2], ey = roads.by[k2] - roads.ay[k2], el = Math.hypot(ex, ey) || 1;
        const off = (RFLAT[roads.cls[k2]] + 9) * NR.side;
        const rx = roads.ax[k2] + ex * NR.t, ry = roads.ay[k2] + ey * NR.t;
        sx = rx - ey / el * off; sy = ry + ex / el * off; ang = Math.atan2(ey, ex);
        if (Math.hypot(sx - rx, sy - ry) > Math.hypot(fx - rx, fy - ry) + 6) { sx = fx; sy = fy; }
      }
      if (sx < x0 || sx >= x1 || sy < y0 || sy >= y1 || inBuilding(sx, sy, 0)) continue;
      B.push(sx - x0, gridH(sx, sy) - 0.3, -(sy - y0), ang, 16, 10, 5.4, 2, (hash2(t.x * 64 + q, t.y, 133) * 16777216) | 0);
    }
  }
  if (B.length) { out.bld = new Float32Array(B); out.transfer.push(out.bld.buffer); }

  /* ---- wrecks, poles, wires (near) ---- */
  if (roads && roads.n && level <= 1) {
    const Wk = [], P = [], wires = [];
    let lastLine = -1, prevTop = null;
    for (let k = 0; k < roads.n; k++) {
      const id = roads.line[k], i = roads.ia[k], cls = roads.cls[k];
      const x = roads.ax[k], y = roads.ay[k];
      if (x < x0 || x >= x1 || y < y0 || y >= y1) { if (id !== lastLine) prevTop = null; continue; }
      const ex = roads.bx[k] - x, ey = roads.by[k] - y, el = Math.hypot(ex, ey) || 1, tx = ex / el, ty = ey / el;
      const ang = Math.atan2(ty, tx);
      if (id !== lastLine) { prevTop = null; lastLine = id; }
      // wrecks
      if (level === 0 && i % 12 === 0) {
        const [ti] = towns.length ? townInfluence(towns, x, y) : [0];
        const pw = WRECKP[cls] * (1 + 4 * ti);
        let n = hash2(id, i, 201) < pw ? 1 : 0;
        if (n && hash2(id, i, 202) < 0.25 + ti * 0.5) n = 2 + Math.floor(hash2(id, i, 203) * 4);
        for (let q = 0; q < n; q++) {
          const r = hash2(id, i * 10 + q, 204);
          const dir = cls === 0 ? (r < 0.5 ? -1 : 1) : (r < 0.5 ? -1 : 1);
          let lat = cls === 0 ? dir * (9.2 + (hash2(id, i + q, 205) - 0.5) * 7) : dir * (0.6 + hash2(id, i + q, 205) * (LHW[cls] - 1.2));
          if (hash2(id, i + q, 206) < 0.2) lat = dir * (RW[cls] + 2 + hash2(id, i + q, 207) * 6); // in the ditch
          const along = q * (7 + hash2(id, i + q, 208) * 5);
          const wx = x + tx * along + ty * lat, wy = y + ty * along - tx * lat;
          let yaw = ang + (dir < 0 ? Math.PI : 0) + (hash2(id, i + q, 209) - 0.5) * 0.5;
          if (hash2(id, i + q, 210) < 0.15) yaw += Math.PI / 2;
          let roll = 0; const rr = hash2(id, i + q, 211); if (rr < 0.06) roll = Math.PI; else if (rr < 0.12) roll = Math.PI / 2;
          const gh = Math.abs(lat) < RW[cls] ? mix(roads.ha[k], roads.hb[k], clamp(along / el, 0, 1)) + 0.12 : gridH(wx, wy);
          Wk.push(wx - x0, gh, -(wy - y0), yaw, roll, Math.floor(hash2(id, i + q, 212) * 3), Math.floor(hash2(id, i + q, 213) * 8), id * 100003 + i * 10 + q);
        }
      }
      // telephone poles
      if ((cls === 1 || cls === 2) && i % 5 === 0 && hash1(id, 301) < 0.75 && !(LIVE.on && towns.length && townInfluence(towns, x, y)[0] > 0)) {
        const side = hash1(id, 302) < 0.5 ? -1 : 1, off = RW[cls] + 7.5;
        const px = x + ty * off * side, py = y - tx * off * side;
        const gh = gridH(px, py);
        const fallen = hash2(id, i, 303) < 0.04;
        const lean = (hash2(id, i, 304) - 0.5) * 0.14;
        if (!fallen) {
          P.push(px - x0, gh - 0.5, -(py - y0), ang, lean, 0);
          const top = [px - x0 + Math.sin(lean) * 0, gh + 8.2, -(py - y0)];
          if (prevTop && Math.hypot(prevTop[0] - top[0], prevTop[2] - top[2]) < 80) {
            for (const wo of [-1.1, 0, 1.1]) {
              const ax = prevTop[0] + Math.sin(prevTop[3]) * wo, az = prevTop[2] + Math.cos(prevTop[3]) * wo;
              const bx = top[0] + Math.sin(ang) * wo, bz = top[2] + Math.cos(ang) * wo;
              for (let sgm = 0; sgm < 4; sgm++) {
                const t0 = sgm / 4, t1 = (sgm + 1) / 4, sag = (t) => -1.3 * 4 * t * (1 - t);
                wires.push(mix(ax, bx, t0), mix(prevTop[1], top[1], t0) + sag(t0), mix(az, bz, t0), mix(ax, bx, t1), mix(prevTop[1], top[1], t1) + sag(t1), mix(az, bz, t1));
              }
            }
          }
          prevTop = [top[0], top[1], top[2], ang];
        } else { P.push(px - x0, gh + 0.3, -(py - y0), ang, 0, 1); prevTop = null; }
      }
    }
    if (Wk.length) { out.wrecks = new Float32Array(Wk); out.transfer.push(out.wrecks.buffer); }
    if (P.length) { out.poles = new Float32Array(P); out.transfer.push(out.poles.buffer); }
    if (wires.length) { out.wires = new Float32Array(wires); out.transfer.push(out.wires.buffer); }
  }
  return out;
};

/* surface under a point, for tyre grip and sounds */
C.surfaceAt = function (x, y, h) {
  natural(x, y);
  const g = S.grp;
  const snow = h > snowline(S.lat) - 60 ? 1 : 0;
  if (snow) return 3;
  const cv = coverAt(x, y);          // real ground type (live data) beats the climate guess
  if (cv === COV_SAND) return 2;
  if (cv === COV_ICE) return 3;
  if (cv === COV_WET) return 5;      // mud
  if (cv === COV_ROCK) return 1;
  if (cv === COV_FARM || cv === COV_GRASS || cv === COV_WOOD) return 4;
  if (g === HOTDES) return 2;        // sand
  if (g === COLDDES || g === STEPPE || g === MED) return 1; // dirt
  return 4;                           // grass / soil
};

C.nearestSeg = nearestSeg; C.NR = NR;
G.WorldCore = C;
})(typeof self !== 'undefined' ? self : this);
