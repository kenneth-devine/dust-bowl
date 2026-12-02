/* =====================================================================
   DUSTLINE inventory logic (docs/INVENTORY.md). No DOM, no three.js:
   main.js draws it, test_inventory.mjs tests it.

   Item definitions come from data/items.json (gridW x gridH cells,
   maxStack, weightKg, mountTags, resource, ...). A placed item is an
   instance: { uid, id, n (stack), res (resource amount or null),
   x, y, rot (0/1: 90 degrees), found (false while a search hides it) }.

   Containers:
     grid  { kind: 'grid', key, name, w, h, items: [instance] }
     slots { kind: 'slots', key, name, tag, items: [instance | null] }
   A slot takes one item whose mountTags include the slot's tag.
   ===================================================================== */
export class Catalog {
  constructor(json) {
    this.items = new Map(json.items.map((d) => [d.id, d]));
    this.recipes = json.recipes || [];
  }
  get(id) { const d = this.items.get(id); if (!d) throw new Error('unknown item ' + id); return d; }
  has(id) { return this.items.has(id); }
}

let UID = 1;
export const setUid = (n) => { UID = Math.max(UID, n); };
export const nextUid = () => UID;
export function makeItem(cat, id, n = 1, resFrac = 1) {
  const d = cat.get(id);
  const res = d.resource ? Math.round(d.resource.max * (resFrac == null ? (d.resource.start ?? 1) : resFrac) * 100) / 100 : null;
  return { uid: UID++, id, n: Math.max(1, Math.min(n, d.maxStack)), res, x: 0, y: 0, rot: 0, found: true };
}
export const makeGrid = (key, name, w, h) => ({ kind: 'grid', key, name, w, h, items: [] });
export const makeSlots = (key, name, n, tag) => ({ kind: 'slots', key, name, tag, items: new Array(n).fill(null) });

/* footprint in cells, rotated or not */
export function dims(cat, inst, rot = inst.rot) { const d = cat.get(inst.id); return rot ? [d.gridH, d.gridW] : [d.gridW, d.gridH]; }
/* can inst sit at x, y (rot) in grid g? (ignores itself) */
export function fits(cat, g, inst, x, y, rot) {
  const [w, h] = dims(cat, inst, rot);
  if (x < 0 || y < 0 || x + w > g.w || y + h > g.h) return false;
  for (const o of g.items) {
    if (o === inst || o.uid === inst.uid) continue;
    const [ow, oh] = dims(cat, o);
    if (x < o.x + ow && o.x < x + w && y < o.y + oh && o.y < y + h) return false;
  }
  return true;
}
/* the item covering cell (cx, cy), or null */
export function itemAt(cat, g, cx, cy) {
  for (const o of g.items) { const [w, h] = dims(cat, o); if (cx >= o.x && cx < o.x + w && cy >= o.y && cy < o.y + h) return o; }
  return null;
}
/* first free spot (row by row, upright first, then rotated) */
export function findSpot(cat, g, inst) {
  for (const rot of [inst.rot, 1 - inst.rot]) for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) if (fits(cat, g, inst, x, y, rot)) return { x, y, rot };
  return null;
}
/* stacks merge when the ids match and the resources match (two full bottles, not a full and an empty one) */
export const canMerge = (cat, a, b) => a !== b && a.id === b.id && cat.get(a.id).maxStack > 1 && (a.res == null || Math.abs(a.res - b.res) < 1e-6);
/* move as much of src's stack into dst as fits; returns what is left in src */
export function mergeInto(cat, dst, src) {
  const room = cat.get(dst.id).maxStack - dst.n, k = Math.min(room, src.n);
  dst.n += k; src.n -= k;
  return src.n;
}
export function splitHalf(inst) {
  if (inst.n < 2) return null;
  const k = Math.floor(inst.n / 2); inst.n -= k;
  return { ...inst, uid: UID++, n: k };
}

/* put inst into a container: merge into stacks first, then a free spot (grid) or the first slot that takes it.
   Returns true when all of it went in (inst.n is what is left otherwise). */
export function insert(cat, c, inst) {
  if (c.kind === 'slots') {
    if (!slotTakes(cat, c, inst)) return false;
    const i = c.items.indexOf(null); if (i < 0) return false;
    c.items[i] = inst; inst.x = i; inst.y = 0; inst.rot = 0;
    return true;
  }
  for (const o of c.items) if (canMerge(cat, o, inst) && o.found) { if (mergeInto(cat, o, inst) === 0) return true; }
  const p = findSpot(cat, c, inst); if (!p) return false;
  inst.x = p.x; inst.y = p.y; inst.rot = p.rot; c.items.push(inst);
  return true;
}
export const slotTakes = (cat, c, inst) => (cat.get(inst.id).mountTags || []).includes(c.tag);
/* place at an exact spot (drag and drop). Returns 'placed', 'merged' (fully), 'partial' (merge, rest left) or null. */
export function placeAt(cat, c, inst, x, y, rot) {
  if (c.kind === 'slots') {
    if (!slotTakes(cat, c, inst) || x < 0 || x >= c.items.length) return null;
    const o = c.items[x];
    if (o && o !== inst) return null;
    c.items[x] = inst; inst.x = x; inst.y = 0; inst.rot = 0;
    return 'placed';
  }
  const [w, h] = dims(cat, inst, rot);
  // dropped on a matching stack: merge
  for (const o of c.items) {
    if (!canMerge(cat, o, inst) || !o.found) continue;
    const [ow, oh] = dims(cat, o);
    if (x < o.x + ow && o.x < x + w && y < o.y + oh && o.y < y + h) return mergeInto(cat, o, inst) === 0 ? 'merged' : 'partial';
  }
  if (!fits(cat, c, inst, x, y, rot)) return null;
  inst.x = x; inst.y = y; inst.rot = rot; c.items.push(inst);
  return 'placed';
}
export function remove(c, inst) {
  if (c.kind === 'slots') { const i = c.items.indexOf(inst); if (i >= 0) c.items[i] = null; return i >= 0; }
  const i = c.items.indexOf(inst); if (i >= 0) c.items.splice(i, 1); return i >= 0;
}
export const listItems = (c) => c.items.filter(Boolean);
export function findInst(conts, uid) {
  for (const c of conts) for (const o of listItems(c)) if (o.uid === uid) return { c, inst: o };
  return null;
}

/* weights: empty container + its contents (litres of fuel, water) */
export function itemWeight(cat, inst) {
  const d = cat.get(inst.id), r = d.resource;
  return (d.weightKg + (r && inst.res != null ? r.weightPerUnitKg * inst.res : 0)) * inst.n;
}
export const containerWeight = (cat, c) => listItems(c).reduce((a, o) => a + itemWeight(cat, o), 0);
export const count = (conts, id) => conts.reduce((a, c) => a + listItems(c).filter((o) => o.id === id && o.found).reduce((b, o) => b + o.n, 0), 0);
/* take n of an item from a list of containers (stack by stack); returns how many were taken */
export function take(cat, conts, id, n = 1) {
  let got = 0;
  for (const c of conts) for (const o of listItems(c).slice()) {
    if (got >= n) return got;
    if (o.id !== id || !o.found) continue;
    const k = Math.min(o.n, n - got); o.n -= k; got += k;
    if (o.n <= 0) remove(c, o);
  }
  return got;
}

/* loot: deterministic contents for a container kind and a seed (position-based ids, so the same crate
   always holds the same things until you take them) */
export function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function rng(seed) { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
export function rollLoot(cat, spec, key, id) {
  const g = makeGrid(key, spec.name, spec.grid[0], spec.grid[1]), r = rng(hashStr(id));
  const table = spec.table.filter((e) => cat.has(e.id));
  for (let k = 0; k < spec.rolls; k++) {
    if (r() >= (spec.hit ?? 1)) continue;   // an empty roll
    // each roll walks the table in a shuffled order and takes the first entry that passes its chance
    const order = table.map((e) => [r(), e]).sort((a, b) => a[0] - b[0]).map((a) => a[1]);
    for (const e of order) {
      if (r() >= e.p) continue;
      const n = e.n[0] + Math.floor(r() * (e.n[1] - e.n[0] + 1)), res = e.res ? e.res[0] + r() * (e.res[1] - e.res[0]) : null;
      const inst = makeItem(cat, e.id, n, res); inst.found = false;
      if (!insert(cat, g, inst)) UID--;   // no room: that roll comes up empty
      break;
    }
  }
  return g;
}

/* save / load: plain objects (instances are already plain) */
export const pack = (c) => ({ ...c, items: c.items.map((o) => (o ? { ...o } : null)) });
export function unpack(cat, c) {
  const items = c.items.map((o) => (o && cat.has(o.id) ? { ...o } : null));
  for (const o of items) if (o) setUid(o.uid + 1);
  return { ...c, items: c.kind === 'grid' ? items.filter(Boolean) : items };
}
