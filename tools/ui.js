const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,720'] });
  const p = await b.newPage(); await p.setViewport({ width: 1280, height: 720 });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if (m.type() === 'error' && !m.text().includes('TUNNEL')) console.log('ERR', m.text().slice(0, 300)); });
  await p.goto('http://localhost:8765/index.html');
  await p.waitForFunction(() => document.querySelectorAll('.start').length > 0, { timeout: 120000 });
  await p.evaluate(() => { const D = window.__dl; const [x, y] = D.C.fwd(-104.99, 39.74); D.startAt(x, y); });
  await p.waitForFunction(() => window.__dl && window.__dl.G.state === 'drive', { timeout: 240000, polling: 500 });
  await p.evaluate(() => { window.__dl.G.time = 13; });
  // find a loot spot nearby and park next to it
  const info = await p.evaluate(() => {
    const D = window.__dl; const tr = D.truck; let best = null, bd = 1e9; const wx = D.wxOf(tr.pos.x), wy = D.wyOf(tr.pos.z);
    for (const n of D.NODES.values()) if (n.loot) for (const s of n.loot) { const d = Math.hypot(s.x - wx, s.y - wy); if (d < bd) { bd = d; best = s; } }
    if (!best) return 'no loot';
    const sx = best.x - D.wxOf(0), sy = best.y; // scene x
    const px = best.x - (D.wxOf(0)); const pz = -(best.y - D.wyOf(0));
    tr.place(px + best.r + 1, D.ground(px + best.r + 1, pz).h + 1.0, pz, 0);
    D.sim(1.5, {});
    return best.kind + ' ' + best.id + ' at ' + bd.toFixed(0);
  });
  console.log(info);
  await p.evaluate(() => window.__dl.snap());
  await p.keyboard.down('KeyE'); await new Promise(r => setTimeout(r, 7000)); await p.keyboard.up('KeyE');
  await p.screenshot({ path: '/tmp/ui_loot.png' });
  console.log(await p.evaluate(() => JSON.stringify(window.__dl.G.inv) + ' fuel ' + window.__dl.G.fuel.toFixed(1) + ' toasts: ' + [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ')));
  await p.keyboard.press('KeyM'); await new Promise(r => setTimeout(r, 2500));
  await p.screenshot({ path: '/tmp/ui_map.png' });
  await p.keyboard.press('KeyM'); await p.keyboard.press('Escape'); await new Promise(r => setTimeout(r, 1500));
  await p.screenshot({ path: '/tmp/ui_pause.png' });
  await b.close();
})();
