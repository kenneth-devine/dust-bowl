// usage: node shot.js <startIndex> <outprefix> [driveSeconds] [time]
const puppeteer = require('puppeteer-core');
(async () => {
  const [si, out, drive = '0', tod = ''] = process.argv.slice(2);
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--window-size=1280,720'] });
  const p = await b.newPage(); await p.setViewport({ width: 1280, height: 720 });
  const logs = [];
  p.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', e => logs.push('PAGEERROR ' + e.message));
  await p.goto('http://localhost:8765/index.html');
  await p.waitForFunction(() => document.querySelectorAll('.start').length > 0, { timeout: 120000 });
  await p.screenshot({ path: out + '_title.png' });
  const t0 = Date.now();
  await p.evaluate((i) => document.querySelectorAll('.start')[+i].click(), si);
  try { await p.waitForFunction(() => window.__dl && window.__dl.G.state === 'drive', { timeout: 240000, polling: 500 }); }
  catch (e) { logs.push('TIMEOUT waiting for drive: ' + await p.evaluate(() => document.getElementById('ltext').textContent)); }
  console.log('load s', (Date.now() - t0) / 1000);
  if (tod) await p.evaluate((t) => { window.__dl.G.time = +t; window.__dl.U.uTime.value += 0; }, tod); await new Promise(r => setTimeout(r, 4000));
  await new Promise(r => setTimeout(r, 2500));
  await p.screenshot({ path: out + '_0.png' });
  const d = +drive;
  if (d > 0) {
    await p.keyboard.down('KeyW');
    for (let i = 0; i < 3; i++) {
      await new Promise(r => setTimeout(r, d * 1000 / 3));
      await p.screenshot({ path: out + '_' + (i + 1) + '.png' });
    }
    await p.keyboard.up('KeyW');
  }
  const st = await p.evaluate(() => { const D = window.__dl; return { spd: D.truck.speed.toFixed(1), pos: [D.truck.pos.x, D.truck.pos.y, D.truck.pos.z].map(v => v.toFixed(1)), nodes: D.NODES.size, fuel: D.G.fuel.toFixed(1), region: D.region().state, calls: D.renderer.info.render.calls, tris: D.renderer.info.render.triangles }; });
  console.log(JSON.stringify(st));
  console.log(logs.slice(0, 25).join('\n'));
  await b.close();
})();
