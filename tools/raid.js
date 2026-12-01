const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,720'] });
  const p = await b.newPage(); await p.setViewport({ width: 1280, height: 720 });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if (m.type() === 'error' && !m.text().includes('TUNNEL')) console.log('ERR', m.text().slice(0, 300)); });
  await p.goto('http://localhost:8765/index.html');
  await p.waitForFunction(() => document.querySelectorAll('.start').length > 0, { timeout: 120000 });
  await p.evaluate(() => document.querySelectorAll('.start')[7].click());
  await p.waitForFunction(() => window.__dl && window.__dl.G.state === 'drive', { timeout: 240000, polling: 500 });
  console.log('spawn', await p.evaluate(() => { window.__dl.G.time = 16; return window.__dl.raid(); }));
  for (let k = 0; k < 4; k++) console.log(JSON.stringify(await p.evaluate(() => window.__dl.frameSim(4))));
  await p.evaluate(() => { window.__dl.snap(); });
  await new Promise(r => setTimeout(r, 6000));
  await p.screenshot({ path: '/tmp/raid.png' });
  await b.close();
})();
