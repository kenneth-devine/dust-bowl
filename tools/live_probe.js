/* Build nodes from REAL live tiles in Node (no browser), to check the live data path.
   node tools/live_probe.js <lon,lat> [levels=0,1,2,3] [--dump file.json]
   Downloads the Terrarium and OpenFreeMap tiles each node needs (C.liveNeeds), caches them in
   $PROBE_CACHE (default: <tmp>/dustline-probe), decodes vector tiles with js/fetcher.js itself,
   installs them and prints what each node holds (water, plants, roads, timings). Node 18+ (fetch). */
const fs = require('fs'), path = require('path'), zlib = require('zlib'), vm = require('vm'), os = require('os');
const ROOT = path.join(__dirname, '..');
const CACHE = process.env.PROBE_CACHE || path.join(os.tmpdir(), 'dustline-probe');
fs.mkdirSync(CACHE, { recursive: true });

/* ---- world core with the baked data (same loader as test_core.js) ---- */
function pngRaw(b) {
  let p = 8, W = 0, H = 0, bpp = 4; const idat = [];
  while (p < b.length) { const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8); if (t === 'IHDR') { W = b.readUInt32BE(p + 8); H = b.readUInt32BE(p + 12); bpp = b[p + 17] === 6 ? 4 : 3; } else if (t === 'IDAT') idat.push(b.subarray(p + 8, p + 8 + n)); p += 12 + n; }
  const raw = zlib.inflateSync(Buffer.concat(idat)), st = W * bpp, px = new Uint8Array(W * H * bpp); let prev = new Uint8Array(st);
  for (let y = 0, i = 0; y < H; y++) {
    const f = raw[i++], line = new Uint8Array(raw.subarray(i, i + st)); i += st;
    for (let x = 0; x < st; x++) { const a = x >= bpp ? line[x - bpp] : 0, c = x >= bpp ? prev[x - bpp] : 0, u = prev[x];
      if (f === 1) line[x] += a; else if (f === 2) line[x] += u; else if (f === 3) line[x] += (a + u) >> 1;
      else if (f === 4) { const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); line[x] += pa <= pb && pa <= pc ? a : pb <= pc ? u : c; } }
    px.set(line, y * st); prev = line;
  }
  return { W, H, bpp, px };
}
const C = require(path.join(ROOT, 'js/core.js')).WorldCore;
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/meta.json')));
const pack = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/pack.json')));
const bins = ['dem', 'layers', 'lines'].map((name) => {
  const { bpp, px } = pngRaw(fs.readFileSync(path.join(ROOT, 'data', name + '.png')));
  const len = pack[name].len, out = new Uint8Array(len);
  for (let i = 0, j = 0; j < len; i += bpp) { out[j++] = px[i]; if (j < len) out[j++] = px[i + 1]; if (j < len) out[j++] = px[i + 2]; }
  return out.buffer;
});
C.init(meta, bins[0], bins[1], bins[2]);
C.setLive(true);

/* ---- the fetcher's own vector tile decoder, in a sandbox ---- */
const ctx = { self: {}, console, Math, fetch, AbortController, setTimeout, clearTimeout, TextDecoder, Map, Set, Promise };
ctx.importScripts = (f) => vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), ctx);
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/fetcher.js'), 'utf8') + ';self.__vec = vecTile; self.__setUrl = (u) => { VEC_URL = u; };', ctx);

async function cached(url, name) {
  const f = path.join(CACHE, name);
  if (fs.existsSync(f)) return fs.readFileSync(f);
  for (let a = 0; a < 4; a++) {
    try { const r = await fetch(url); if (r.status === 404 || r.status === 204) return Buffer.alloc(0); if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); fs.writeFileSync(f, b); return b; } } catch (e) { /* retry */ }
    await new Promise(r => setTimeout(r, 500 * 2 ** a));
  }
  return null;
}
async function demTile(z, x, y) {
  const b = await cached(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`, `t${z}_${x}_${y}.png`);
  if (!b || !b.length) return null;
  const { bpp, px } = pngRaw(b), h = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) h[i] = px[i * bpp] * 256 + px[i * bpp + 1] + px[i * bpp + 2] / 256 - 32768;
  return h;
}
let VEC = null;
async function vecTile(z, x, y) {
  const b = await cached(VEC.replace('{z}', z).replace('{x}', x).replace('{y}', y), `v${z}_${x}_${y}.pbf`);
  if (!b) return null;
  // hand the bytes to the sandboxed decoder through its own fetch
  ctx.fetch = async () => ({ status: 200, ok: true, arrayBuffer: async () => vm.runInContext('(b) => { const a = new ArrayBuffer(b.length); new Uint8Array(a).set(b); return a; }', ctx)(new Uint8Array(b)) });
  return ctx.self.__vec(z, x, y);
}
const unk = (k) => [Math.floor(k / 268435456), Math.floor(k / 16384) % 16384, k % 16384];

(async () => {
  const [lon, lat] = process.argv[2].split(',').map(Number);
  const levels = (process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : '0,1,2,3').split(',').map(Number);
  const tj = JSON.parse((await cached('https://tiles.openfreemap.org/planet', 'tilejson-' + new Date().toISOString().slice(0, 10) + '.json')).toString());
  VEC = tj.tiles[0]; ctx.self.__setUrl(VEC);
  const [x, y] = C.fwd(lon, lat);
  const dem = new Set(), vec = new Set();
  for (const lv of levels) { const S = 256 * 2 ** lv, n = C.liveNeeds(lv, Math.floor(x / S), Math.floor(y / S)); n.dem.forEach(k => dem.add(k)); n.vec.forEach(k => vec.add(k)); }
  let t = Date.now();
  for (const k of [...dem].sort((a, b) => a - b)) { const [z, tx, ty] = unk(k); C.addDem(z, tx, ty, await demTile(z, tx, ty)); }
  for (const k of [...vec].sort((a, b) => a - b)) { const [z, tx, ty] = unk(k); C.addVec(z, tx, ty, await vecTile(z, tx, ty)); }
  console.log(`${lon},${lat}  tiles: dem ${dem.size}, vec ${vec.size}  (${Date.now() - t} ms)`);
  const wa = C.waterAt ? C.waterAt(x, y) : { lvl: NaN, cls: 0, live: 0 };
  const reg = C.regionAt(x, y);
  console.log('region', reg.state, reg.biome, reg.clim, 'group', reg.grp);
  console.log('waterAt', JSON.stringify({ lvl: +wa.lvl.toFixed(2), cls: wa.cls, live: wa.live }), 'ground', C.heightAt(x, y).toFixed(2), 'cover', C.coverAt(x, y));
  const dump = {};
  for (const lv of levels) {
    const S = 256 * 2 ** lv, ix = Math.floor(x / S), iy = Math.floor(y / S);
    t = Date.now(); const n = C.buildNode(lv, ix, iy); const ms = Date.now() - t;
    const W = n.water; let nv = 0, dmin = 1e9, dmax = -1e9, lmin = 1e9, lmax = -1e9, kinds = new Set();
    if (W) { nv = W.pos.length / 3; for (let v = 0; v < nv; v++) { const d = W.aux[v * 4 + 1] / 20; dmin = Math.min(dmin, d); dmax = Math.max(dmax, d); lmin = Math.min(lmin, W.pos[v * 3 + 1]); lmax = Math.max(lmax, W.pos[v * 3 + 1]); kinds.add(W.aux[v * 4]); } }
    const plants = (n.veg || []).reduce((a, g) => a + g.n, 0);
    console.log(`  L${lv} ${ms}ms  terrain ${n.hmin.toFixed(1)}..${n.hmax.toFixed(1)}  water verts ${nv} tris ${W ? W.idx.length / 3 : 0}` +
      (W ? ` level ${lmin.toFixed(2)}..${lmax.toFixed(2)} depth ${dmin.toFixed(2)}..${dmax.toFixed(2)} kinds ${[...kinds]} trop ${W.aux[3]}` : '') +
      `  plants ${plants}  husks ${n.bld ? n.bld.length / 9 : 0}  road verts ${n.road ? n.road.pos.length / 3 : 0}`);
    dump['L' + lv] = { x0: n.x0, y0: n.y0, size: n.size, pos: Array.from(n.pos), water: W ? { pos: Array.from(W.pos), idx: Array.from(W.idx), aux: Array.from(W.aux) } : null };
  }
  const di = process.argv.indexOf('--dump');
  if (di > 0) fs.writeFileSync(process.argv[di + 1], JSON.stringify(dump));
})();
