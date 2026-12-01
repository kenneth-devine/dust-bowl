/* Terrain worker: builds quadtree nodes off the main thread.
   Live map tiles arrive from the main thread in the same order as the main
   thread installs them, before any build that needs them. */
importScripts('core.js');
const C = self.WorldCore;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    C.init(m.meta, m.dem, m.layers, m.lines);
    self.postMessage({ type: 'ready' });
  } else if (m.type === 'live') C.setLive(m.on);
  else if (m.type === 'dem') C.addDem(m.z, m.x, m.y, m.h);
  else if (m.type === 'vec') C.addVec(m.z, m.x, m.y, m.data);
  else if (m.type === 'drop') { for (const k of m.dem) C.dropDem(k); for (const k of m.vec) C.dropVec(k); }
  else if (m.type === 'build') {
    let out;
    try { out = C.buildNode(m.level, m.ix, m.iy); }
    catch (err) { self.postMessage({ type: 'error', key: m.key, msg: String(err && err.stack || err) }); return; }
    const tr = out.transfer; delete out.transfer;
    out.type = 'node'; out.key = m.key;
    self.postMessage(out, tr);
  }
};
