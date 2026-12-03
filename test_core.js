/* World core tests. Runs in Node (`node test_core.js`) or in JavaScriptCore
   (`jsc test_core.js -- <dir with dem.bin layers.bin lines.bin>`).
   1. baked data: builds nodes at known places and prints timings and counts
   2. live data, offline: synthetic elevation + vector tiles exercise the live
      path (tile cuts, bridges, buildings, fuel, determinism, overpass physics) */
const isNode = typeof require === 'function';
let C, meta, bins;
if (isNode) {
  const fs = require('fs'), zlib = require('zlib');
  C = require('./js/core.js').WorldCore;
  meta = JSON.parse(fs.readFileSync('data/meta.json'));
  const pack = JSON.parse(fs.readFileSync('data/pack.json'));
  const unpng = (name) => { // binary layers ship as lossless RGB(A) PNGs: 3 data bytes per pixel
    if (fs.existsSync('data/' + name + '.bin')) { const x = fs.readFileSync('data/' + name + '.bin'); return x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength); }
    const b = fs.readFileSync('data/' + name + '.png'); let p = 8, W = 0, H = 0, bpp = 4; const idat = [];
    while (p < b.length) { const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8); if (t === 'IHDR') { W = b.readUInt32BE(p + 8); H = b.readUInt32BE(p + 12); bpp = b[p + 17] === 6 ? 4 : 3; } else if (t === 'IDAT') idat.push(b.subarray(p + 8, p + 8 + n)); p += 12 + n; }
    const raw = zlib.inflateSync(Buffer.concat(idat)), st = W * bpp, px = new Uint8Array(W * H * bpp); let prev = new Uint8Array(st);
    for (let y = 0, i = 0; y < H; y++) {
      const f = raw[i++], line = new Uint8Array(raw.subarray(i, i + st)); i += st;
      for (let x = 0; x < st; x++) { const a = x >= bpp ? line[x - bpp] : 0, c = x >= bpp ? prev[x - bpp] : 0, u = prev[x];
        if (f === 1) line[x] += a; else if (f === 2) line[x] += u; else if (f === 3) line[x] += (a + u) >> 1;
        else if (f === 4) { const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); line[x] += pa <= pb && pa <= pc ? a : pb <= pc ? u : c; } }
      px.set(line, y * st); prev = line;
    }
    const len = pack[name].len, out = new Uint8Array(len);
    for (let i = 0, j = 0; j < len; i += bpp) { out[j++] = px[i]; if (j < len) out[j++] = px[i + 1]; if (j < len) out[j++] = px[i + 2]; }
    let A = 1, B = 0; for (let i = 0; i < len; i++) { A = (A + out[i]) % 65521; B = (B + A) % 65521; }
    if ((((B << 16) | A) >>> 0) !== pack[name].adler >>> 0) throw new Error(name + ' checksum');
    return out.buffer;
  };
  bins = ['dem', 'layers', 'lines'].map(unpng);
} else { // jsc
  load('js/core.js'); C = this.WorldCore; print('(jsc)');
  meta = JSON.parse(read('data/meta.json'));
  const dir = arguments[0] || 'data';
  bins = ['dem', 'layers', 'lines'].map((n) => { const u = readFile(dir + '/' + n + '.bin', 'binary'); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); });
}
const log = isNode ? console.log : print;
let fails = 0;
const check = (ok, what) => { log((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) fails++; };

let t = Date.now(); C.init(meta, bins[0], bins[1], bins[2]); log('init ms', Date.now() - t);

/* ---------------- 1. baked ---------------- */
const spots = { ely: [-114.89, 39.25], loneliest: [-117.07, 39.49], glenwood: [-107.25, 39.57], flagstaff: [-111.65, 35.2], nyc: [-74.0, 40.72], denver: [-104.99, 39.74] };
for (const [k, [lo, la]] of Object.entries(spots)) {
  const [x, y] = C.fwd(lo, la); const r = C.roadAt(x, y, 3000); const reg = C.regionAt(x, y);
  log(k, Math.round(x), Math.round(y), 'h', C.natural(x, y).toFixed(0), 'road', r && [r.name, r.cls, r.d.toFixed(0)], reg.state, reg.biome, reg.clim, 'near', C.placeNear(x, y).name);
  for (const lv of [0, 1, 2, 3, 5, 7]) {
    const S = 256 * 2 ** lv; const ix = Math.floor(x / S), iy = Math.floor(y / S); t = Date.now(); const n = C.buildNode(lv, ix, iy);
    log('  L' + lv, (Date.now() - t) + 'ms', 'h', n.hmin.toFixed(0), n.hmax.toFixed(0), 'veg', (n.veg || []).map(v => v.type + ':' + v.n).join(','), 'bld', n.bld ? n.bld.length / 9 : 0, 'wr', n.wrecks ? n.wrecks.length / 8 : 0, 'road', n.road ? n.road.pos.length / 3 : 0, 'water', !!n.water, 'poles', n.poles ? n.poles.length / 6 : 0);
  }
}

/* ---------------- 2. live, offline (synthetic tiles) ---------------- */
log('\nroad surface under the wheels');
{ // physics (roadUnder) must follow the drawn surface (nearest segment) on a grade: no 10 m staircase
  let worst = 0, steps = 0, grade = 0;
  for (const [lo, la] of [spots.glenwood, spots.flagstaff, spots.ely, spots.loneliest]) {
    const [qx, qy] = C.fwd(lo, la), r = C.roadAt(qx, qy, 3000); if (!r) continue;
    const L = C.lineById(r.line), d = C.dense(L); let prev = NaN;
    for (let i = Math.max(1, r.i - 60); i < Math.min(d.n - 2, r.i + 60); i++) for (let f = 0; f < 0.99; f += 0.1) {
      const off = L.cls === 0 ? 7 : 1.8;   // in the right-hand lane (interstates: beside the median)
      const x = d.x[i] + (d.x[i + 1] - d.x[i]) * f + d.ty[i] * off, y = d.y[i] + (d.y[i + 1] - d.y[i]) * f - d.tx[i] * off;
      const seg = C.gather(x - 1, y - 1, x + 1, y + 1, 30, 0, 1);
      if (C.nearestSeg(seg, x, y, 30) < 0) { prev = NaN; continue; }
      const k = C.NR.k, hn = C.NR.h, g = Math.abs(seg.hb[k] - seg.ha[k]) / (Math.hypot(seg.bx[k] - seg.ax[k], seg.by[k] - seg.ay[k]) || 1);
      grade = Math.max(grade, g);
      if (C.roadUnder(seg, x, y, 1e9) < 0) { prev = NaN; continue; }
      worst = Math.max(worst, Math.abs(C.NR.h - hn));
      if (prev === prev && Math.abs(C.NR.h - prev) > g * 1.2 + 0.02) steps++;
      prev = C.NR.h;
    }
  }
  log('  steepest grade ' + (grade * 100).toFixed(1) + '%, physics vs drawn surface max ' + worst.toFixed(3) + ' m, steps ' + steps);
  check(grade > 0.03 && worst < 0.01 && steps === 0, 'road under the wheels has no steps on a grade');
}

log('\nlive data (synthetic tiles)');
C.setLive(true);
const D2R = Math.PI / 180, lon0 = -114.89, lat0 = 39.25;
const merc = (lon, lat, z) => { const n = 256 * 2 ** z, s = Math.sin(lat * D2R); return [(lon + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]; };
const pxLon = (px, z) => px / (256 * 2 ** z) * 360 - 180;
const pyLat = (py, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * py / (256 * 2 ** z)))) / D2R;
const [mx] = merc(lon0, lat0, 14), tx = Math.floor(mx / 256), ty = Math.floor(merc(lon0, lat0, 14)[1] / 256);
const LAKE = { h: 1990, half: 200 };
[LAKE.x, LAKE.y] = C.fwd(pxLon((tx + 0.5) * 256, 14) - 0.005, pyLat((ty + 0.5) * 256, 14));
const lonB = pxLon((tx + 1) * 256, 14);                     // east edge of tile A = west edge of tile B
const [bx0, by0] = C.fwd(lonB, lat0);
// terrain: gentle slope with a 25 m deep, ~200 m wide valley along the tile border
// plus a lake in the west of tile A: flat at LAKE.h out to 190 m (the polygon reaches 200 m: real DEMs and OSM
// shorelines disagree by a few metres), banks rising to the plain outside
const demBase = (z, gx, gy) => { const lon = pxLon(gx + 0.5, z), dxm = (lon - lonB) * 111320 * Math.cos(lat0 * D2R); return 2000 + 0.004 * dxm - 25 * Math.exp(-((dxm / 110) ** 2)); };
const demH = (z, gx, gy) => {
  const b = demBase(z, gx, gy), [wx, wy] = C.fwd(pxLon(gx + 0.5, z), pyLat(gy + 0.5, z));
  const e = Math.max(Math.abs(wx - LAKE.x), Math.abs(wy - LAKE.y));
  return e < 190 ? LAKE.h : Math.min(b, LAKE.h + (e - 190) * 0.1);
};
const demTile = (z, x, y) => { const h = new Float32Array(65536); for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) h[j * 256 + i] = demH(z, x * 256 + i, y * 256 + j); return h; };
// one east-west road crossing the border on a 360 m bridge; the two tiles cut it 0.6 m apart (as real tiles do)
const P = (dxm, jit) => [bx0 + dxm, by0 + (jit || 0)];
const kA = C.tk(14, tx, ty), kB = C.tk(14, tx + 1, ty);
const roads = (pieces) => {
  const xy = [], off = [0], cls = [], br = [], names = [], cs = [], ce = [];
  for (const p of pieces) { for (const q of p.pts) xy.push(q[0], q[1]); off.push(xy.length / 2); cls.push(p.cls); br.push(p.br); names.push(p.name); cs.push(p.cs); ce.push(p.ce); }
  return { n: pieces.length, cls: Uint8Array.from(cls), br: Uint8Array.from(br), names, off: Uint32Array.from(off), xy: Float64Array.from(xy), cs: Float64Array.from(cs), ce: Float64Array.from(ce) };
};
const tileA = { roads: roads([
  { pts: [P(-600), P(-180)], cls: 1, br: 0, name: 'US 50', cs: -1, ce: -1 },
  { pts: [P(-180), P(0)], cls: 1, br: 1, name: 'US 50', cs: -1, ce: kB },
  { pts: [P(-40, -120), P(-40, 120)], cls: 5, br: 0, name: 'Under Street', cs: -1, ce: -1 }]),   // passes under the bridge
  bld: Float64Array.from([bx0 - 300, by0 + 60, 14, 10, 0.3, 0, bx0 - 260, by0 - 70, 30, 20, 0, 40]),
  fuel: Float64Array.from([bx0 - 420, by0 + 30]) };
// a 900 x 900 m sand polygon with a 160 m square hole (even-odd), west of the bridge
const sq = (cx, cy, h) => [cx - h, cy - h, cx + h, cy - h, cx + h, cy + h, cx - h, cy + h, cx - h, cy - h];
const SAND = { cx: bx0 - 350, cy: by0 + 520 }, HOLE = 80, HALF = 450;
const ringsA = [sq(SAND.cx, SAND.cy, HALF), sq(SAND.cx, SAND.cy, HOLE)];
tileA.cov = { n: 1, cls: Uint8Array.from([C.COV.SAND]), fo: Uint32Array.from([0, 2]), ro: Uint32Array.from([0, 5, 10]), xy: Float64Array.from(ringsA.flat()) };
{ // lake: a square ring, counter-clockwise; edge q runs from point q to q+1. The east edge (index 1) is a "clip" edge.
  const L = LAKE, h = L.half, ring = [L.x - h, L.y - h, L.x + h, L.y - h, L.x + h, L.y + h, L.x - h, L.y + h, L.x - h, L.y - h];
  tileA.wat = { n: 1, cls: Uint8Array.from([C.WAT.LAKE]), fo: Uint32Array.from([0, 1]), ro: Uint32Array.from([0, 5]), xy: Float64Array.from(ring), sh: Uint8Array.from([1, 0, 1, 1, 0]) };
  tileA.ways = { n: 1, cls: Uint8Array.from([3]), off: Uint32Array.from([0, 2]), xy: Float64Array.from([L.x + 40, L.y + 330, L.x + 40, L.y + 700]) };
}
const tileB = { roads: roads([
  { pts: [P(0, 0.6), P(180)], cls: 1, br: 1, name: 'US 50', cs: kA, ce: -1 },
  { pts: [P(180), P(600)], cls: 1, br: 0, name: 'US 50', cs: -1, ce: -1 }]), bld: new Float64Array(0), fuel: new Float64Array(0) };
const lv0 = [Math.floor((bx0 - 40) / 256), Math.floor(by0 / 256)];
const install = (order) => {
  for (const k of C.LIVE.dem.keys()) C.dropDem(k);
  for (const k of [...C.LIVE.vec.keys()]) C.dropVec(k);
  const need = new Set();
  for (const [px, py] of [[bx0 - 40, by0], [LAKE.x, LAKE.y], [LAKE.x - 200, LAKE.y], [LAKE.x + 200, LAKE.y], [LAKE.x, LAKE.y + 330], [LAKE.x, LAKE.y + 500]])
    for (const lv of [0, 1, 2, 3]) { const S = 256 * 2 ** lv, n = C.liveNeeds(lv, Math.floor(px / S), Math.floor(py / S)); n.dem.forEach(k => need.add('d' + k)); n.vec.forEach(k => need.add('v' + k)); }
  const vecs = [...need].filter(k => k[0] === 'v').map(k => +k.slice(1)), dems = [...need].filter(k => k[0] === 'd').map(k => +k.slice(1));
  if (order) vecs.reverse();
  for (const k of dems) { const z = Math.floor(k / 268435456), x = Math.floor(k / 16384) % 16384, y = k % 16384; C.addDem(z, x, y, demTile(z, x, y)); }
  for (const k of vecs) { const z = Math.floor(k / 268435456), x = Math.floor(k / 16384) % 16384, y = k % 16384;
    C.addVec(z, x, y, z === 14 && x === tx && y === ty ? tileA : z === 14 && x === tx + 1 && y === ty ? tileB : { roads: roads([]), bld: new Float64Array(0), fuel: new Float64Array(0) }); }
  return vecs.length;
};
log('  tiles installed', install(false));
const deckAt = (dxm, jit) => { const r = C.roadAt(bx0 + dxm, by0 + (jit || 0), 5); return r ? r.h : NaN; };
const ground = C.heightAt(bx0, by0 + 30);
const dA = deckAt(-0.3), dB = deckAt(0.3, 0.6), mid = deckAt(0), ab = deckAt(-185), terr = C.heightAt(bx0, by0 + 30);
log('  deck: abutment', ab.toFixed(2), 'centre', mid.toFixed(2), 'either side of the tile cut', dA.toFixed(2), dB.toFixed(2), '| valley floor', ground.toFixed(1));
check(Math.abs(dA - dB) < 0.05, 'bridge deck continuous across the tile cut');
check(mid - terr > 15, 'deck spans the valley (ground stays under the bridge)');
check(C.roadAt(bx0 - 400, by0, 5).name === 'US 50' && C.roadAt(bx0 - 400, by0, 5).live, 'roadAt returns the live road with its name');
const seg = C.gather(bx0 - 41, by0 - 1, bx0 - 39, by0 + 1, 30, 0, 1);
check(C.roadUnder(seg, bx0 - 40, by0, mid - 5) >= 0 && C.NR.h < mid - 5, 'car under the bridge stays on the lower street');
check(C.roadUnder(seg, bx0 - 40, by0, mid + 2) >= 0 && Math.abs(C.NR.h - mid) < 0.5, 'car on the bridge stays on the deck');
const key = (o) => [o.pos, o.road && o.road.pos, o.bld].map(a => a ? Array.prototype.slice.call(a, 0, 4000).join(',') : '-').join('|');
const n1 = C.buildNode(0, lv0[0], lv0[1]), n1b = C.buildNode(1, Math.floor(lv0[0] / 2), Math.floor(lv0[1] / 2));
install(true); // fresh line objects (empty caches), other install order
const n2 = C.buildNode(0, lv0[0], lv0[1]), n2b = C.buildNode(1, Math.floor(lv0[0] / 2), Math.floor(lv0[1] / 2));
check(key(n1) === key(n2) && key(n1b) === key(n2b), 'nodes identical across install order and cold caches');
check(!!n1.road && !!n1.bridge, 'level-0 node has road ribbon and bridge structure');
const nb = C.buildNode(0, Math.floor((bx0 - 260) / 256), Math.floor((by0 - 70) / 256));
check(nb.bld && [...Array(nb.bld.length / 9).keys()].some(i => Math.abs(nb.bld[i * 9 + 6] - 41) < 0.01), 'mapped building height used (40 m tower)');
const nf = C.buildNode(0, Math.floor((bx0 - 420) / 256), Math.floor((by0 + 30) / 256));
check(nf.bld && [...Array(nf.bld.length / 9).keys()].some(i => nf.bld[i * 9 + 7] === 2), 'fuel station becomes a pump canopy');
/* ground cover: sand polygon (with a hole) from a live tile */
{
  check(C.coverAt(SAND.cx + 300, SAND.cy + 300) === C.COV.SAND, 'coverAt: inside the polygon is sand');
  check(C.coverAt(SAND.cx, SAND.cy) === 0, 'coverAt: the hole is not sand');
  check(C.coverAt(SAND.cx + 600, SAND.cy) === 0, 'coverAt: outside the polygon is not sand');
  check(C.surfaceAt(SAND.cx + 300, SAND.cy - 300, 2000) === 2, 'surfaceAt: sand grip inside the polygon');
  check(C.surfaceAt(SAND.cx, SAND.cy, 2000) !== 2, 'surfaceAt: no sand grip in the hole (cold desert = dirt)');
  // plants snap to a half-cell sample (<= 1.6 m): ignore a 2 m band along the polygon edges
  const E = 2, inSand = (x, y) => Math.abs(x - SAND.cx) < HALF - E && Math.abs(y - SAND.cy) < HALF - E && !(Math.abs(x - SAND.cx) < HOLE + E && Math.abs(y - SAND.cy) < HOLE + E);
  const plants = (nd) => { let n = 0, bad = 0; for (const g of nd.veg || []) for (let q = 0; q < g.n; q++) { const x = nd.x0 + g.m[q * 16 + 12], y = nd.y0 - g.m[q * 16 + 14]; if (inSand(x, y)) n++; } return n; };
  const cells = []; for (const dxn of [-1, 0, 1]) for (const dyn of [0, 1, 2]) cells.push([Math.floor((SAND.cx - 100) / 256) + dxn, Math.floor((SAND.cy - 100) / 256) + dyn]);
  const withC = cells.reduce((a, [i, j]) => a + plants(C.buildNode(0, i, j)), 0);
  const kA0 = C.tk(14, tx, ty), keep = tileA.cov; tileA.cov = null; C.addVec(14, tx, ty, tileA);
  const without = cells.reduce((a, [i, j]) => a + plants(C.buildNode(0, i, j)), 0);
  tileA.cov = keep; C.addVec(14, tx, ty, tileA);
  log('  plants inside the sand polygon: with cover', withC, 'without', without);
  check(without > 20, 'control: the same area has plants without ground cover');
  check(withC === 0, 'no plants on sand');
  const nsd = C.buildNode(0, Math.floor((SAND.cx + 200) / 256), Math.floor((SAND.cy + 200) / 256)), cs = nsd.col;
  let sandy = 0; for (let v = 0; v < cs.length / 4; v++) if (cs[v * 4] > 190 && cs[v * 4 + 1] > 170 && cs[v * 4 + 2] < 170) sandy++;
  check(sandy > 200, 'terrain colour turns sandy inside the polygon');
}
/* live water: lake polygon (flat DEM), a clip edge that is not a shore, a stream */
{
  const node0 = (x, y) => C.buildNode(0, Math.floor(x / 256), Math.floor(y / 256));
  const wa = (x, y) => { const w = C.waterAt(x, y); return { lvl: w.lvl, cls: w.cls, live: w.live }; };
  const c = wa(LAKE.x, LAKE.y), e = wa(LAKE.x - 196, LAKE.y), out = wa(LAKE.x - 230, LAKE.y);
  log('  lake level: centre', c.lvl.toFixed(3), 'near the west shore (DEM there', (LAKE.h + 0.6).toFixed(1) + ')', e.lvl.toFixed(3), 'outside', out.lvl);
  check(c.cls === C.WAT.LAKE && Math.abs(c.lvl - LAKE.h) < 0.02, 'waterAt: lake class and level from the flat DEM');
  check(e.cls === C.WAT.LAKE && Math.abs(e.lvl - LAKE.h) < 0.1, 'waterAt: level stays flat where the shoreline overlaps the DEM bank');
  check(out.lvl < -1e8 && out.cls === 0, 'waterAt: dry outside the polygon');
  // water mesh, carve, depth: vertex nearest a point in a level-0 node
  const vAt = (nd, x, y) => { const W = nd.water; let best = -1, bd = 1e9; for (let v = 0; v < W.pos.length / 3; v++) { const d = Math.hypot(nd.x0 + W.pos[v * 3] - x, nd.y0 - W.pos[v * 3 + 2] - y); if (d < bd) { bd = d; best = v; } } return best; };
  const nW = node0(LAKE.x - 190, LAKE.y), nE = node0(LAKE.x + 190, LAKE.y), nC = node0(LAKE.x, LAKE.y);
  check(!!(nW.water && nE.water && nC.water), 'lake nodes have water meshes');
  const dW = nW.water.aux[vAt(nW, LAKE.x - 194, LAKE.y) * 4 + 1] / 20, dE = nE.water.aux[vAt(nE, LAKE.x + 194, LAKE.y) * 4 + 1] / 20;
  log('  depth 6 m inside the west shore', dW.toFixed(2), '| 6 m inside the east (tile clip) edge', dE.toFixed(2));
  check(dW < 1.5 && dE > 3.5, 'tile clip edges are not shores: deep water there, shallow at the real shore');
  const deepIn = (x, y) => Math.max(Math.abs(x - LAKE.x), Math.abs(y - LAKE.y)) < LAKE.half - 15;
  let wet = 0, flat = 0, cells = 0, under = 0;
  for (let v = 0; v < nC.water.pos.length / 3; v++) if (deepIn(nC.x0 + nC.water.pos[v * 3], nC.y0 - nC.water.pos[v * 3 + 2])) { wet++; if (Math.abs(nC.water.pos[v * 3 + 1] - LAKE.h) < 0.15) flat++; }   // bicubic overshoot at DEM kinks: ~0.1 m
  for (let v = 0; v < nC.heights.length; v++) if (deepIn(nC.x0 + (v % (C.RESN + 1)) * 256 / C.RESN, nC.y0 + Math.floor(v / (C.RESN + 1)) * 256 / C.RESN)) { cells++; if (nC.heights[v] < LAKE.h - 0.4) under++; }
  log('  lake node: water verts', wet, 'flat', flat, '| terrain verts', cells, 'under water', under);
  check(wet > 500 && flat === wet && under === cells, 'lake node: flat water at the level, terrain carved under it');
  // physics samples what is rendered: heightAt equals the level-0 grid at its vertices (wet, shore and dry)
  let worst = 0;
  for (const nd of [nW, nE]) for (let j = 0; j <= C.RESN; j += 3) for (let i = 0; i <= C.RESN; i += 3) {
    const x = nd.x0 + i * 256 / C.RESN, y = nd.y0 + j * 256 / C.RESN;
    worst = Math.max(worst, Math.abs(C.heightAt(x, y) - nd.heights[j * (C.RESN + 1) + i]));
  }
  log('  heightAt vs level-0 grid, max difference', worst.toFixed(4), 'm');
  check(worst < 0.01, 'heightAt matches the carved level-0 grid');
  // no plants in the water or at its edge (cell size band)
  let wetPlants = 0, plants = 0;
  for (const nd of [nW, nE, nC]) for (const g of nd.veg || []) for (let q = 0; q < g.n; q++) {
    const x = nd.x0 + g.m[q * 16 + 12], y = nd.y0 - g.m[q * 16 + 14]; plants++;
    if (Math.max(Math.abs(x - LAKE.x), Math.abs(y - LAKE.y)) < LAKE.half - 1) wetPlants++;
  }
  log('  plants around the lake', plants, 'in the water', wetPlants);
  check(plants > 50 && wetPlants === 0, 'no plants in the lake');
  check(C.surfaceAt(LAKE.x + 50, LAKE.y, LAKE.h - 3) === 5, 'surfaceAt: lake bed is mud');
  // stream: ribbon, carved channel, waterAt
  const sx = LAKE.x + 40, sy = LAKE.y + 500, ns = node0(sx, sy), sw = wa(sx, sy);
  let rib = 0; if (ns.water) for (let v = 0; v < ns.water.aux.length / 4; v++) if (ns.water.aux[v * 4] === 2) rib++;
  const vi = Math.round((sy - ns.y0) / (256 / C.RESN)) * (C.RESN + 1) + Math.round((sx - ns.x0) / (256 / C.RESN));
  log('  stream: ribbon verts', rib, 'level', sw.lvl.toFixed(2), 'channel ground', ns.heights[vi].toFixed(2));
  check(rib > 20 && sw.cls === C.WAT.WAY, 'stream has a ribbon and waterAt finds it');
  check(ns.heights[vi] < sw.lvl - 0.2, 'stream channel carved under the water line');
  // determinism with water: other install order, cold caches
  const wkey = (o) => [o.pos, o.water && o.water.pos, o.water && o.water.aux].map(a => a ? Array.prototype.join.call(a, ',') : '-').join('|');
  const k1 = [nW, ns].map(wkey).join('#');
  install(true);
  const k2 = [node0(LAKE.x - 190, LAKE.y), node0(sx, sy)].map(wkey).join('#');
  install(false);
  check(k1 === k2, 'water nodes identical across install order');
}
C.dropVec(kA); C.dropVec(kB); C.addVec(14, tx, ty, tileA);   // tile B unknown again, tile A's lines start cold
const L = [...C.LIVE.lines.values()].find(l => l.br), dl = C.dense(L);
C.hAt(L, dl, dl.n - 1);
check(isNaN(dl.h[dl.n - 1]), 'deck next to an unloaded tile is not cached');
C.setLive(false);

log('\nbaked salt flats and playas');
{
  const at = (lon, lat) => { const [x, y] = C.fwd(lon, lat); return C.coverAt(x, y); };
  log('  flats', C.SALT_FLATS.length, 'points', C.bakedCov().xy.length / 2);
  check(C.SALT_FLATS.length >= 15, 'at least 15 major flats baked in');
  check(at(-113.84, 40.77) === C.COV.SALT, 'Bonneville speedway is salt crust');
  check(at(-116.86, 36.30) === C.COV.SALT, 'Badwater Basin is salt crust');
  check(at(-119.10, 40.85) === C.COV.PLAYA, 'Black Rock Desert is clay playa');
  check(at(-111.89, 40.76) === 0, 'Salt Lake City is not a flat');
  const [bx, by] = C.fwd(-113.84, 40.77);
  check(C.surfaceAt(bx, by, 1287) === 6, 'surfaceAt: salt surface on the flat');
  const nd = C.buildNode(0, Math.floor(bx / 256), Math.floor(by / 256));
  const plants = (nd.veg || []).reduce((a, g) => a + g.n, 0);
  let salt = 0, white = 0; for (let v = 0; v < nd.aux.length / 4; v++) { if (nd.aux[v * 4 + 2] > 200) salt++; if (nd.col[v * 4] > 170 && nd.col[v * 4 + 2] > 150) white++; }
  log('  Bonneville node: plants', plants, 'salt vertices', salt, 'white vertices', white);
  check(plants === 0 && salt > 1000 && white > 1000, 'Bonneville node: no plants, salt share and pale colour');
  const far = C.buildNode(5, Math.floor(bx / 8192), Math.floor(by / 8192));
  let fs = 0; for (let v = 0; v < far.aux.length / 4; v++) if (far.aux[v * 4 + 2] > 128) fs++;
  check(fs > 100, 'far node (level 5) shows the flat too');
}
log('\nbuildings (walkable ground floors)');
{
  const [x, y] = C.fwd(spots.nyc[0], spots.nyc[1]), nd = C.buildNode(0, Math.floor(x / 256), Math.floor(y / 256));
  const B = nd.bld, BI = nd.bint, WB = nd.bwall, DR = nd.bdoor, IT = nd.bitems, M = nd.bmesh;
  let rooms = 0, noDoor = 0, badDoor = 0, badItem = 0, bad = 0;
  const inWall = (px, py) => { for (let k = 0; k < WB.length; k += 6) { const dx = px - (nd.x0 + WB[k]), dy = py - (nd.y0 + WB[k + 1]); if (Math.abs(dx * WB[k + 2] + dy * WB[k + 3]) < WB[k + 4] && Math.abs(-dx * WB[k + 3] + dy * WB[k + 2]) < WB[k + 5]) return true; } return false; };
  for (let q = 0; q < B.length / 9; q++) {
    if (!(BI[q * 4] > -1e8)) continue; rooms++;
    const o = q * 9, cx = nd.x0 + B[o], cy = nd.y0 - B[o + 2], c = Math.cos(B[o + 3]), s = Math.sin(B[o + 3]), hx = B[o + 4] / 2, hy = B[o + 5] / 2;
    const inside = (px, py, m) => Math.abs((px - cx) * c + (py - cy) * s) < hx - m && Math.abs(-(px - cx) * s + (py - cy) * c) < hy - m;
    let doors = 0;
    for (let k = 0; k < DR.length; k += 6) if (DR[k + 5] === q) {
      doors++;
      const dx = nd.x0 + DR[k], dy = nd.y0 + DR[k + 1];
      // the door gap: no wall box on the path from 1 m outside to 1 m inside, and the inside end is in the room
      for (let t = -1; t <= 1; t += 0.1) if (inWall(dx + DR[k + 2] * t, dy + DR[k + 3] * t)) { badDoor++; break; }
      if (!inside(dx - DR[k + 2], dy - DR[k + 3], 0.3)) badDoor++;
    }
    if (!doors) noDoor++;
    for (let k = 0; k < IT.length; k += 6) if (IT[k + 5] === q) {
      const ix = nd.x0 + IT[k], iy = nd.y0 + IT[k + 1];
      if (!inside(ix, iy, 0.3 + 0.3) || C.heightAt(ix, iy) > IT[k + 2] + 0.05) badItem++;
    }
  }
  const P = M.pos, N = M.nor, I = M.idx;
  for (let t = 0; t < I.length; t += 3) { const a = I[t] * 3, b = I[t + 1] * 3, cc = I[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[cc] - P[a], vy = P[cc + 1] - P[a + 1], vz = P[cc + 2] - P[a + 2];
    if ((uy * vz - uz * vy) * N[a] + (uz * vx - ux * vz) * N[a + 1] + (ux * vy - uy * vx) * N[a + 2] < 0) bad++; }
  log('  buildings', B.length / 9, 'rooms', rooms, 'doors', DR.length / 6, 'containers', IT.length / 6, 'mesh verts', P.length / 3);
  check(rooms > 10 && noDoor === 0, 'every walkable building has a door');
  check(badDoor === 0, 'doors are open gaps in the walls, leading into the room');
  check(badItem === 0, 'crates and barrels stand inside, on a floor above the ground');
  check(bad === 0, 'building triangles face the way their normals point');
  const nd2 = C.buildNode(0, Math.floor(x / 256), Math.floor(y / 256));
  check(Array.prototype.join.call(nd2.bmesh.pos, ',') === Array.prototype.join.call(P, ',') && Array.prototype.join.call(nd2.bitems, ',') === Array.prototype.join.call(IT, ','), 'buildings are deterministic');
}
log('\nplants clear of roads and buildings');
{ // no part of a plant (model reach x its scale) may overlap a road (bridges too) or a building of its node
  const RW = C.RW, VR = C.VEG_R;
  let plants = 0, onRoad = 0, inBld = 0, bridges = 0;
  for (const [lo, la] of [spots.nyc, spots.denver, spots.flagstaff, spots.glenwood, [-80.61, 40.36]]) {
    const [px, py] = C.fwd(lo, la);
    for (const lv of [0, 1, 2]) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const S = 256 * 2 ** lv, ix = Math.floor(px / S) + di, iy = Math.floor(py / S) + dj, nd = C.buildNode(lv, ix, iy);
      const x0 = ix * S, y0 = iy * S, seg = C.gather(x0, y0, x0 + S, y0 + S, 200, 0, 1 << lv), B = nd.bld || [];
      for (let k = 0; k < seg.n; k++) if (seg.br[k]) bridges++;
      for (const g of nd.veg || []) for (let q = 0; q < g.n; q++) {
        const m = g.m.subarray(q * 16, q * 16 + 16), x = x0 + m[12], y = y0 - m[14], R = Math.hypot(m[0], m[1], m[2]) * VR[g.type];
        plants++;
        for (let k = 0; k < seg.n; k++) {
          const ax = seg.ax[k], ay = seg.ay[k], ex = seg.bx[k] - ax, ey = seg.by[k] - ay, ll = ex * ex + ey * ey;
          let t = ll > 0 ? ((x - ax) * ex + (y - ay) * ey) / ll : 0; t = Math.max(0, Math.min(1, t));
          if (Math.hypot(x - ax - ex * t, y - ay - ey * t) < RW[seg.cls[k]] + R) { onRoad++; break; }
        }
        for (let o = 0; o < B.length; o += 9) {
          const cx = x0 + B[o], cy = y0 - B[o + 2], c = Math.cos(B[o + 3]), s = Math.sin(B[o + 3]);
          if (Math.abs((x - cx) * c + (y - cy) * s) < B[o + 4] / 2 + R && Math.abs(-(x - cx) * s + (y - cy) * c) < B[o + 5] / 2 + R) { inBld++; break; }
        }
      }
    }
  }
  log('  plants', plants, 'bridge segments seen', bridges, 'over a road', onRoad, 'in a building', inBld);
  check(plants > 1000 && onRoad === 0, 'no plant reaches a road or a bridge deck');
  check(inBld === 0, 'no plant reaches a building');
}
log(fails ? `\n${fails} check(s) FAILED` : '\nall checks passed');
if (isNode && fails) process.exitCode = 1;
