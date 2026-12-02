/* Inventory logic tests: node test_inventory.mjs (no browser). See docs/INVENTORY.md. */
import fs from 'fs';
import * as I from './js/inventory.js';

const cat = new I.Catalog(JSON.parse(fs.readFileSync('data/items.json', 'utf8')));
const conts = JSON.parse(fs.readFileSync('data/containers.json', 'utf8'));
let fails = 0;
const check = (ok, what) => { console.log((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) fails++; };

console.log('catalog');
check(cat.items.size >= 45, 'the v1 catalog is loaded (' + cat.items.size + ' items)');
const bad = [...cat.items.values()].filter((d) => !(d.gridW >= 1 && d.gridH >= 1 && d.maxStack >= 1 && d.weightKg >= 0 && Array.isArray(d.size) && d.size.length === 3));
check(bad.length === 0, 'every item has a footprint, stack size, weight and real size');
check(cat.get('jerry_can').gridW === 2 && cat.get('jerry_can').gridH === 3 && cat.get('bolt_rifle').gridH === 5, 'footprints follow the spec (jerry can 2x3, rifle 1x5)');
const jc = I.makeItem(cat, 'jerry_can', 1, 1), jcE = I.makeItem(cat, 'jerry_can', 1, 0);
check(Math.abs(I.itemWeight(cat, jc) - 18) < 0.01 && Math.abs(I.itemWeight(cat, jcE) - 2.5) < 0.01, 'jerry can weighs 2.5 kg empty, 18 kg full');
for (const k of ['crate', 'barrel', 'wreck', 'raider']) check(conts.loot[k].table.every((e) => cat.has(e.id)), 'loot table ' + k + ' only names real items');

console.log('grid packing');
const bp = I.makeGrid('backpack', 'Backpack', 6, 5);
check(I.insert(cat, bp, I.makeItem(cat, 'jerry_can')), 'a 2x3 jerry can goes into an empty 6x5 backpack');
const r1 = I.makeItem(cat, 'bolt_rifle');
check(I.insert(cat, bp, r1) && r1.x >= 2, 'a 1x5 rifle fits beside it');
const big = I.makeItem(cat, 'spare_tyre');
check(I.insert(cat, bp, big), 'a 3x3 spare tyre still fits');
check(!I.insert(cat, bp, I.makeItem(cat, 'spare_tyre')), 'a second tyre does not');
check(!I.fits(cat, bp, I.makeItem(cat, 'toolkit'), 0, 0, 0), 'overlapping placement is refused');
check(!I.fits(cat, bp, I.makeItem(cat, 'jerry_can'), 5, 3, 0), 'out of bounds placement is refused');
const g2 = I.makeGrid('t', 'T', 3, 2), can2 = I.makeItem(cat, 'jerry_can');
check(!I.fits(cat, g2, can2, 0, 0, 0) && I.fits(cat, g2, can2, 0, 0, 1), 'rotating 90 degrees turns 2x3 into 3x2');

console.log('stacks');
const g = I.makeGrid('g', 'G', 4, 2);
const b1 = I.makeItem(cat, 'batteries', 3), b2 = I.makeItem(cat, 'batteries', 3);
I.insert(cat, g, b1);
check(I.placeAt(cat, g, b2, b1.x, b1.y, 0) === 'partial' && b1.n === 4 && b2.n === 2, 'dropping on a stack merges up to maxStack, the rest stays on the cursor');
const half = I.splitHalf(b1);
check(half && half.n === 2 && b1.n === 2 && half.uid !== b1.uid, 'split takes half into a new stack');
const wf = I.makeItem(cat, 'water_bottle', 1, 1), we = I.makeItem(cat, 'water_bottle', 1, 0);
check(!I.canMerge(cat, wf, we) && I.canMerge(cat, wf, I.makeItem(cat, 'water_bottle', 1, 1)), 'a full and an empty bottle do not stack; two full ones do');
const gt = I.makeGrid('x', 'X', 4, 4);
I.insert(cat, gt, I.makeItem(cat, 'scrap_metal', 3)); I.insert(cat, gt, I.makeItem(cat, 'scrap_metal', 2));
check(I.count([gt], 'scrap_metal') === 5 && I.take(cat, [gt], 'scrap_metal', 4) === 4 && I.count([gt], 'scrap_metal') === 1, 'count and take across stacks');

console.log('mount slots');
const rack = I.makeSlots('side_left', 'Left side rack', 2, 'side_rack');
check(I.insert(cat, rack, I.makeItem(cat, 'jerry_can')) && I.insert(cat, rack, I.makeItem(cat, 'water_jug')), 'side rack takes a jerry can and a water jug');
check(!I.insert(cat, rack, I.makeItem(cat, 'jerry_can')), 'a full rack takes no more');
check(!I.insert(cat, I.makeSlots('tools', 'Tools', 2, 'tool_mount'), I.makeItem(cat, 'jerry_can')), 'a tool mount refuses a jerry can');
check(I.insert(cat, I.makeSlots('sh', 'Shoulder', 1, 'shoulder'), I.makeItem(cat, 'shotgun')), 'the shoulder slot takes a long gun');

console.log('loot');
const a = I.rollLoot(cat, conts.loot.crate, 'c', 'k123_456'), b = I.rollLoot(cat, conts.loot.crate, 'c', 'k123_456');
check(JSON.stringify(a.items.map((o) => [o.id, o.n, o.x, o.y, o.rot, o.res])) === JSON.stringify(b.items.map((o) => [o.id, o.n, o.x, o.y, o.rot, o.res])), 'the same container id always rolls the same loot');
check(a.items.every((o) => o.found === false), 'rolled loot starts hidden (searched one item at a time)');
let n = 0, kinds = new Set();
for (let k = 0; k < 400; k++) { const l = I.rollLoot(cat, conts.loot.crate, 'c', 'k' + k); n += l.items.length; l.items.forEach((o) => kinds.add(o.id)); }
console.log('  400 crates: ' + (n / 400).toFixed(2) + ' items each on average, ' + kinds.size + ' different items');
check(n / 400 > 0.8 && n / 400 < 4.5 && kinds.size > 20, 'crates hold a few things, from a wide table');

console.log('save and load');
const saved = JSON.parse(JSON.stringify(I.pack(bp))), back = I.unpack(cat, saved);
check(back.items.length === bp.items.length && back.items.every((o, i) => o.id === bp.items[i].id && o.x === bp.items[i].x), 'containers survive a save and load');

console.log(fails ? `\n${fails} check(s) FAILED` : '\nall checks passed');
if (fails) process.exitCode = 1;
