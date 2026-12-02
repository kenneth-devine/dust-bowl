#!/usr/bin/env python3
"""Drive headless Chrome over the DevTools protocol with only the Python standard
library (no Node / puppeteer needed). Serve the game first:

    python3 tools/serve.py                 # or: python3 -m http.server 8765

Then, for example:

    python3 tools/cdp.py look -105.98,39.66 /tmp/shot.png --hour 15 --sim 10
    python3 tools/cdp.py eval "1+1"

`look` starts the game at lon,lat, waits until the world is built, optionally
drives along the road for --sim seconds, and saves a screenshot. --exact 1 drops the truck
off-road at the exact point; --js '<code>' runs code (D = window.__dl) just before the shot,
e.g. --js 'D.setView(2.0, 0.25, 30)'. --view h,yaw,pitch puts a free (fly mode) camera h m above
the point, looking yaw degrees from east (counter-clockwise) and pitch degrees (negative = down). It prints page
errors and a short status line (weather, biome, state, triangles, live tiles).
Set CHROME=/path/to/chrome if Chrome is not in the default macOS/Linux location, and
CHROME_ARGS for extra flags (e.g. --host-resolver-rules=... to simulate being offline).
"""
import base64, json, os, shlex, socket, struct, subprocess, sys, tempfile, time, urllib.request

CHROME = os.environ.get('CHROME') or next((p for p in [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'] if os.path.exists(p)), 'google-chrome')
URL = os.environ.get('DUSTLINE_URL', 'http://localhost:8765/index.html')


class WS:
    """Minimal blocking WebSocket client (text frames only)."""
    def __init__(self, url):
        assert url.startswith('ws://')
        hostport, path = url[5:].split('/', 1)
        host, port = hostport.split(':')
        self.s = socket.create_connection((host, int(port)))
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall((f'GET /{path} HTTP/1.1\r\nHost: {hostport}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                        f'Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n').encode())
        buf = b''
        while b'\r\n\r\n' not in buf:
            buf += self.s.recv(4096)
        assert b' 101 ' in buf.split(b'\r\n')[0], buf[:200]
        self.rest = buf.split(b'\r\n\r\n', 1)[1]

    def _read(self, n):
        while len(self.rest) < n:
            d = self.s.recv(1 << 20)
            if not d:
                raise EOFError('websocket closed')
            self.rest += d
        out, self.rest = self.rest[:n], self.rest[n:]
        return out

    def send(self, text):
        data = text.encode()
        hdr = bytearray([0x81])
        n = len(data)
        if n < 126: hdr.append(0x80 | n)
        elif n < 65536: hdr += bytes([0x80 | 126]) + struct.pack('>H', n)
        else: hdr += bytes([0x80 | 127]) + struct.pack('>Q', n)
        mask = os.urandom(4)
        self.s.sendall(bytes(hdr) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self):
        msg = b''
        while True:
            b0, b1 = self._read(2)
            n = b1 & 0x7f
            if n == 126: n = struct.unpack('>H', self._read(2))[0]
            elif n == 127: n = struct.unpack('>Q', self._read(8))[0]
            payload = self._read(n)
            op = b0 & 0x0f
            if op == 8: raise EOFError('websocket closed')
            if op in (0, 1, 2): msg += payload
            if b0 & 0x80 and op != 9 and op != 10: return msg.decode('utf-8', 'replace')


class Browser:
    def __init__(self, width=1280, height=720):
        self.dir = tempfile.mkdtemp(prefix='dustline-chrome-')
        port = 9300 + os.getpid() % 500
        self.proc = subprocess.Popen([CHROME, '--headless=new', f'--remote-debugging-port={port}', f'--user-data-dir={self.dir}',
                                      f'--window-size={width},{height}', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
                                      '--no-first-run', '--no-default-browser-check'] + shlex.split(os.environ.get('CHROME_ARGS', '')) + ['about:blank'],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                tabs = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json'))
                page = next(t for t in tabs if t['type'] == 'page')
                break
            except Exception:
                time.sleep(0.2)
        else:
            raise RuntimeError('Chrome did not start')
        self.ws = WS(page['webSocketDebuggerUrl'])
        self.id = 0
        self.logs = []
        self.call('Runtime.enable'); self.call('Page.enable')
        self.call('Emulation.setDeviceMetricsOverride', width=width, height=height, deviceScaleFactor=1, mobile=False)

    def call(self, method, **params):
        self.id += 1
        mid = self.id
        self.ws.send(json.dumps({'id': mid, 'method': method, 'params': params}))
        while True:
            m = json.loads(self.ws.recv())
            if m.get('id') == mid:
                if 'error' in m: raise RuntimeError(f"{method}: {m['error']}")
                return m.get('result', {})
            self._event(m)

    def _event(self, m):
        meth = m.get('method')
        if meth == 'Runtime.exceptionThrown':
            d = m['params']['exceptionDetails']
            self.logs.append('PAGEERROR ' + (d.get('exception', {}).get('description') or d.get('text', ''))[:500])
        elif meth == 'Runtime.consoleAPICalled' and m['params']['type'] in ('error', 'warning'):
            self.logs.append(m['params']['type'] + ': ' + ' '.join(str(a.get('value', a.get('description', ''))) for a in m['params']['args'])[:500])

    def eval(self, expr, timeout=600):
        r = self.call('Runtime.evaluate', expression=expr, awaitPromise=True, returnByValue=True, timeout=timeout * 1000)
        if 'exceptionDetails' in r:
            raise RuntimeError('eval: ' + json.dumps(r['exceptionDetails'])[:800])
        return r['result'].get('value')

    def wait(self, expr, timeout=300, poll=0.5):
        t0 = time.time()
        while time.time() - t0 < timeout:
            if self.eval(f'!!({expr})'): return True
            time.sleep(poll)
        raise TimeoutError(expr)

    def goto(self, url):
        self.call('Page.navigate', url=url)

    def shot(self, path):
        d = self.call('Page.captureScreenshot', format='png')
        open(path, 'wb').write(base64.b64decode(d['data']))

    def close(self):
        try: self.proc.terminate(); self.proc.wait(5)
        except Exception: self.proc.kill()


DRIVE = """(s) => window.__dl.sim(s, (t, tr) => {
  // autopilot: follow the road segment that best matches our heading (divided highways have one line per direction)
  const D = window.__dl, C = D.C; const wx = D.wxOf(tr.pos.x), wy = D.wyOf(tr.pos.z);
  tr.axes(); const fx = tr.fwd.x, fy = -tr.fwd.z;
  const seg = C.gather(wx - 1, wy - 1, wx + 1, wy + 1, 45, 0, 1); let best = 1e9, pick = null;
  for (let k = 0; k < seg.n; k++) {
    const ax = seg.ax[k], ay = seg.ay[k], ex = seg.bx[k] - ax, ey = seg.by[k] - ay, l = Math.hypot(ex, ey) || 1;
    const tq = Math.max(0, Math.min(1, ((wx - ax) * ex + (wy - ay) * ey) / (l * l))), d = Math.hypot(wx - ax - ex * tq, wy - ay - ey * tq);
    const cos = (fx * ex + fy * ey) / l, cls = seg.cls[k];
    if (cls === 3 && cos < 0) continue;                       // wrong-way carriageway
    const score = d + 25 * (1 - Math.abs(cos)) + (cls === 5 || cls === 4 ? 15 : 0);
    if (score < best) { best = score; pick = { tx: ex / l, ty: ey / l, d, side: ex * (wy - ay) - ey * (wx - ax) > 0 ? 1 : -1, cls }; }
  }
  let steer = 0;
  if (pick) { const dir = (fx * pick.tx + fy * pick.ty) >= 0 ? 1 : -1; const tx = pick.tx * dir, ty = pick.ty * dir;
    const cross = fx * ty - fy * tx; steer = -cross * 2.5 - pick.side * dir * (pick.d - (pick.cls === 0 ? 11 : pick.cls === 4 ? 0 : 1.8)) * 0.05; }
  return { thr: tr.speed < 22 ? 0.8 : 0.2, steer: Math.max(-1, Math.min(1, steer)) }; })"""


def look(where, out, hour=15, cam=0, sim=0, live=1, settle=6, clear=0, exact=0, js='', view=''):
    b = Browser()
    try:
        b.call('Page.addScriptToEvaluateOnNewDocument', source=f"localStorage.setItem('dustline_settings', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('dustline_settings')||'{{}}'), {{live:{live}}})));")
        b.goto(URL)
        b.wait("document.querySelectorAll('.start').length > 0 && window.__dl", 180)
        lon, lat = map(float, where.split(','))
        b.eval(f"(() => {{ const D = window.__dl; const [x, y] = D.C.fwd({lon}, {lat}); D.startAt(x, y{', false, undefined, undefined, false, true' if exact else ''}); }})()")
        t0 = time.time()
        b.wait("window.__dl.G.state === 'drive'", 400)
        load_s = time.time() - t0
        b.eval(f"(() => {{ const D = window.__dl; D.G.time = {hour}; D.setCam({cam}); if ({int(clear)}) Object.assign(D.G.weather, {{ kind: 'clear', fog: 1.1e-5, dust: 0, cloud: 0.18 }}); }})()")
        if sim > 0:
            b.eval(f"({DRIVE})({sim})", 600)
        b.eval('window.__dl.snap()')
        if view:   # free camera (fly mode) h metres above the drop point, looking yaw (deg from east, CCW) and pitch (deg)
            h, yaw, pitch = map(float, view.split(','))
            b.eval(f"""(() => {{ const D = window.__dl; if (!D.FOOT.on) D.toggleFly(); else if (!D.FOOT.fly) D.toggleFly();
              const [x, y] = D.C.fwd({lon}, {lat}); D.FOOT.pos.set(x - D.wxOf(0), D.C.heightAt(x, y) + {h}, D.wyOf(0) - y);
              D.FOOT.yaw = {yaw} * Math.PI / 180; D.FOOT.pitch = {pitch} * Math.PI / 180; D.FOOT.v.set(0, 0, 0); D.snap(); }})()""")
        if js: print('js:', json.dumps(b.eval(f"(() => {{ const D = window.__dl; {js} }})()")))
        time.sleep(settle)
        b.shot(out)
        st = b.eval("""(() => { const D = window.__dl, L = D.C.LIVE, r = D.region(); const w = D.wxOf(D.truck.pos.x), v = D.wyOf(D.truck.pos.z); const rd = D.C.roadAt(w, v, 30);
          return [D.G.weather.kind, r.biome, r.state, 'tris', D.renderer.info.render.triangles, 'live', L.on, 'dem', L.dem.size, 'vec', L.vec.size,
                  'road', rd ? (rd.name || '-') + '/c' + rd.cls + '/' + rd.d.toFixed(1) + 'm' : 'none', 'elev', D.truck.pos.y.toFixed(1), 'spd', D.truck.speed.toFixed(1)].join(' '); })()""")
        print(f'load {load_s:.1f}s', st)
    finally:
        for l in b.logs[:30]: print(l)
        b.close()


if __name__ == '__main__':
    a = sys.argv[1:]
    if not a or a[0] not in ('look', 'eval'):
        print(__doc__); sys.exit(1)
    if a[0] == 'eval':
        b = Browser(); b.goto(URL)
        try:
            b.wait('window.__dl', 180); print(json.dumps(b.eval(a[1]), indent=1))
        finally:
            for l in b.logs[:30]: print(l)
            b.close()
    else:
        opts = {'--hour': 15, '--cam': 0, '--sim': 0, '--live': 1, '--settle': 6, '--clear': 0, '--exact': 0, '--js': '', '--view': ''}
        rest = a[3:]
        for i in range(0, len(rest), 2): opts[rest[i]] = rest[i + 1] if rest[i] in ('--js', '--view') else float(rest[i + 1])
        look(a[1], a[2], hour=opts['--hour'], cam=int(opts['--cam']), sim=opts['--sim'], live=int(opts['--live']), settle=opts['--settle'], clear=int(opts['--clear']),
             exact=int(opts['--exact'] or opts['--view'] != ''), js=opts['--js'], view=opts['--view'])
