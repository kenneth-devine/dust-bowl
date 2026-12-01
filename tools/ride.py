#!/usr/bin/env python3
"""Ride test on real (live) roads (serve the game first, see cdp.py).

    python3 tools/ride.py "lon,lat;lon,lat" [seconds] [speed m/s]

The truck is held on its lane sideways (position and heading follow the road), everything vertical
is the game's own physics. Prints pitch rate and vertical acceleration (RMS, max) and road profile
roughness. Before the road fixes: US 33 WV (-79.60,38.90) 63 deg/s RMS; after: ~8."""
import os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cdp
url = cdp.URL; spots = sys.argv[1].split(';'); secs = float(sys.argv[2]) if len(sys.argv) > 2 else 12; speed = float(sys.argv[3]) if len(sys.argv) > 3 else 22
MEASURE = """(async (secs, vset) => {
  const D = window.__dl, tr = D.truck, C = D.C, THREE_Q = tr.q.constructor;
  const st0 = D.G.state; D.G.state = 'loading';
  const rec = []; let s = 0, vy0 = tr.v.y, dir = 0, lost = 0;
  const qy = new THREE_Q(), up = tr.up.constructor;
  const yAxis = new up(0, 1, 0);
  const n = Math.round(secs * 120);
  for (let i = 0; i < n; i++) {
    const wx = D.wxOf(tr.pos.x), wy = D.wyOf(tr.pos.z);
    const r = C.roadAt(wx, wy, 25);
    if (!r) { lost++; break; }
    tr.axes();
    const fx = tr.fwd.x, fy = -tr.fwd.z;
    if (!dir) dir = (fx * r.tx + fy * r.ty) >= 0 ? 1 : -1;
    const tx = r.tx * dir, ty = r.ty * dir;
    // lane centre: right of the line by the lane offset (one-way and dirt: on the line)
    const off = r.cls === 0 ? 11 : r.cls === 3 || r.cls === 4 ? 0 : 1.8;
    const sgn = r.side * dir;  // + = we are left of travel direction? correct towards target offset
    const nx = ty, ny = -tx;   // right-hand normal of travel direction in world xy
    // signed lateral position (right +) relative to the line
    const lat = r.d * (r.side > 0 ? -1 : 1) * dir;
    const corr = off - lat;
    tr.pos.x += nx * corr; tr.pos.z -= ny * corr;
    // heading: rotate about world Y so the horizontal forward matches the road
    const a = Math.atan2(-(fy * tx - fx * ty), fx * tx + fy * ty);
    qy.setFromAxisAngle(yAxis, a); tr.q.premultiply(qy);
    tr.w.y = 0;
    const vh = Math.hypot(tr.v.x, tr.v.z);
    tr.v.x = tx * vh; tr.v.z = -ty * vh;
    D.sim(1 / 120, { thr: tr.speed < vset ? 0.9 : 0.1, brk: tr.speed > vset + 2 ? 0.3 : 0, steer: 0 });
    tr.axes();
    s += vh / 120;
    const pr = tr.w.dot(tr.right) * 57.3, az = (tr.v.y - vy0) * 120; vy0 = tr.v.y;
    const g = D.ground(tr.pos.x, tr.pos.z, tr.pos.y);
    rec.push([+s.toFixed(2), pr, az, g.h, g.road ? 1 : 0, tr.speed]);
    if (i % 120 === 119) await new Promise(r => setTimeout(r, 0));
  }
  D.G.state = st0;
  return JSON.stringify({ rec, lost });
})"""
for spot in spots:
    b = cdp.Browser()
    try:
        b.call('Page.addScriptToEvaluateOnNewDocument', source="localStorage.setItem('dustline_settings', JSON.stringify({live:1, qual:0, dynres:0}));")
        b.goto(url)
        b.wait("document.querySelectorAll('.start').length > 0 && window.__dl", 180)
        lon, lat = map(float, spot.split(','))
        b.eval(f"(() => {{ const D = window.__dl; const [x, y] = D.C.fwd({lon}, {lat}); D.startAt(x, y); }})()")
        b.wait("window.__dl.G.state === 'drive'", 400)
        time.sleep(2)
        o = json.loads(b.eval(f"{MEASURE}({secs}, {speed})", 1500))
        r = o['rec']
        rms = lambda a: (sum(v * v for v in a) / max(1, len(a))) ** 0.5
        skip = 360  # first 3 s: speeding up
        rr = r[skip:]
        pr = [x[1] for x in rr]; az = [x[2] for x in rr]
        prof = []; last = -9
        for x in rr:
            if x[0] - last >= 2: prof.append(x[3]); last = x[0]
        res = [prof[i] - sum(prof[i - 10:i + 11]) / 21 for i in range(10, len(prof) - 10)]
        info = b.eval("(() => { const D = window.__dl, L = D.C.LIVE; const rd = D.C.roadAt(D.wxOf(D.truck.pos.x), D.wyOf(D.truck.pos.z), 30); return [L.on, rd ? (rd.name || '-') + '/c' + rd.cls + (rd.live ? '/live' : '/baked') : 'none'].join(' '); })()")
        print(f"{spot:>16} {info} | {rr[-1][0] - rr[0][0]:.0f} m at {sum(x[5] for x in rr) / len(rr):.1f} m/s lost {o['lost']} | pitch rate rms {rms(pr):.2f} max {max(map(abs, pr)):.1f} deg/s | vert acc rms {rms(az):.2f} max {max(map(abs, az)):.1f} m/s2 | profile resid rms {rms(res):.3f} m | on road {sum(x[4] for x in rr) / len(rr):.2f}", flush=True)
    finally:
        for l in b.logs[:5]: print('  log:', l, flush=True)
        b.close()
