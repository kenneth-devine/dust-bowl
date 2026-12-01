const puppeteer = require('puppeteer-core');
(async () => {
  const [si, out] = process.argv.slice(2);
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,720'] });
  const p = await b.newPage(); await p.setViewport({ width: 1280, height: 720 });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if (m.type() === 'error' && !m.text().includes('TUNNEL')) console.log('ERR', m.text().slice(0, 300)); });
  await p.goto('http://localhost:8765/index.html');
  await p.waitForFunction(() => document.querySelectorAll('.start').length > 0, { timeout: 120000 });
  await p.evaluate((i) => document.querySelectorAll('.start')[+i].click(), si);
  await p.waitForFunction(() => window.__dl && window.__dl.G.state === 'drive', { timeout: 240000, polling: 500 });
  await p.evaluate(() => { window.__dl.G.time = 15.5; });
  // settle
  console.log('settle', JSON.stringify(await p.evaluate(() => window.__dl.sim(2, {}))));
  console.log('accel', JSON.stringify(await p.evaluate(() => window.__dl.sim(14, { thr: 1 }))));
  // follow road with simple steering controller
  console.log('cruise', JSON.stringify(await p.evaluate(() => window.__dl.sim(20, (t, tr) => {
    const D = window.__dl; const C = D.C; const wx = D.wxOf(tr.pos.x), wy = D.wyOf(tr.pos.z); const r = C.roadAt(wx, wy, 40);
    tr.axes(); let steer = 0; if (r) { const fx = tr.fwd.x, fy = -tr.fwd.z; const dir = (fx * r.tx + fy * r.ty) >= 0 ? 1 : -1; const tx = r.tx * dir, ty = r.ty * dir; const cross = fx * ty - fy * tx; const lat = r.side * r.d * dir; steer = -cross * 3 + (lat + (r.cls === 0 ? 11 : 1.8)) * -0.04; }
    return { thr: tr.speed < 27 ? 1 : 0.3, steer: Math.max(-1, Math.min(1, steer)) }; }))));
  await new Promise(r => setTimeout(r, 1500));
  await p.screenshot({ path: out + '_a.png' });
  console.log('drift', JSON.stringify(await p.evaluate(() => window.__dl.sim(4, (t) => ({ thr: 1, steer: t < 2.5 ? 1 : -0.4, hb: t > 0.3 && t < 1.0 ? 1 : 0 })))));
  await new Promise(r => setTimeout(r, 1500));
  await p.screenshot({ path: out + '_b.png' });
  console.log('brake', JSON.stringify(await p.evaluate(() => window.__dl.sim(5, { brk: 1 }))));
  console.log('fuel', await p.evaluate(() => window.__dl.G.fuel));
  await b.close();
})();
