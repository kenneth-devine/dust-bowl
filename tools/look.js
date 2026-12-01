// node look.js startIdx out time cam simSecs
const puppeteer = require('puppeteer-core');
(async () => {
  const [si, out, tod = '15', cam = '0', simS = '0'] = process.argv.slice(2);
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,720'] });
  const p = await b.newPage(); await p.setViewport({ width: 1280, height: 720 });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if (m.type() === 'error' && !m.text().includes('TUNNEL')) console.log('ERR', m.text().slice(0, 300)); });
  await p.goto('http://localhost:8765/index.html');
  await p.waitForFunction(() => document.querySelectorAll('.start').length > 0, { timeout: 120000 });
  await p.evaluate((i) => { if (i.includes(',')) { const [lo, la] = i.split(',').map(Number); const D = window.__dl; const [x, y] = D.C.fwd(lo, la); D.startAt(x, y); } else document.querySelectorAll('.start')[+i].click(); }, si);
  await p.waitForFunction(() => window.__dl && window.__dl.G.state === 'drive', { timeout: 240000, polling: 500 });
  await p.evaluate((t, c) => { const D = window.__dl; D.G.time = +t; D.setCam(+c); }, tod, cam);
  if (+simS > 0) await p.evaluate((s) => window.__dl.sim(+s, (t, tr) => {
    const D = window.__dl; const C = D.C; const wx = D.wxOf(tr.pos.x), wy = D.wyOf(tr.pos.z); const r = C.roadAt(wx, wy, 40);
    tr.axes(); let steer = 0; if (r) { const fx = tr.fwd.x, fy = -tr.fwd.z; const dir = (fx * r.tx + fy * r.ty) >= 0 ? 1 : -1; const tx = r.tx * dir, ty = r.ty * dir; const cross = fx * ty - fy * tx; steer = -cross * 2.5 - r.side * dir * (r.d - (r.cls === 0 ? 11 : 1.8)) * 0.05; }
    return { thr: tr.speed < 22 ? 0.8 : 0.2, steer: Math.max(-1, Math.min(1, steer)) }; }), simS);
  await p.evaluate(() => window.__dl.snap());
  await new Promise(r => setTimeout(r, 9000));
  await p.screenshot({ path: out + '.png' });
  console.log(await p.evaluate(() => { const D = window.__dl; return D.G.weather.kind + ' ' + D.region().biome + ' ' + D.region().state + ' tris ' + D.renderer.info.render.triangles; }));
  await b.close();
})();
