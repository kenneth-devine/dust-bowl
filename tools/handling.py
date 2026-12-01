#!/usr/bin/env python3
"""Handling test bench (serve the game first, see cdp.py).

    python3 tools/handling.py [lon,lat] [test,test,...]

Loads the game once on the built-in map with tree/rock collisions off, then runs each manoeuvre from
the same start and prints max/avg body slip, heading change, roll, speeds, spun/flipped.
Tests: stepsteer swerve overcorrect curve handbrake hbfast accel accelpow climb climbpow (climbs: use a
hilly spot, e.g. -105.95,39.62). Default spot: Kansas plains."""
import os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cdp
url = cdp.URL
spot = sys.argv[1] if len(sys.argv) > 1 else '-101.2,39.25'
only = sys.argv[2].split(',') if len(sys.argv) > 2 else None
JS = r"""
window.__hb = (() => {
  const D = window.__dl, tr = D.truck;
  const start = { x: tr.pos.x, y: tr.pos.y, z: tr.pos.z, yaw: Math.atan2(-tr.fwd.z, tr.fwd.x) };
  const follow = (thr) => (t, tr) => { // road autopilot (from tools/cdp.py)
    const C = D.C, wx = D.wxOf(tr.pos.x), wy = D.wyOf(tr.pos.z); tr.axes(); const fx = tr.fwd.x, fy = -tr.fwd.z;
    const seg = C.gather(wx - 1, wy - 1, wx + 1, wy + 1, 45, 0, 1); let best = 1e9, pick = null;
    for (let k = 0; k < seg.n; k++) { const ax = seg.ax[k], ay = seg.ay[k], ex = seg.bx[k] - ax, ey = seg.by[k] - ay, l = Math.hypot(ex, ey) || 1;
      const tq = Math.max(0, Math.min(1, ((wx - ax) * ex + (wy - ay) * ey) / (l * l))), d = Math.hypot(wx - ax - ex * tq, wy - ay - ey * tq), cos = (fx * ex + fy * ey) / l;
      const score = d + 25 * (1 - Math.abs(cos)); if (score < best) { best = score; pick = { tx: ex / l, ty: ey / l, d, side: ex * (wy - ay) - ey * (wx - ax) > 0 ? 1 : -1, cls: seg.cls[k] }; } }
    let steer = 0; if (pick) { const dir = (fx * pick.tx + fy * pick.ty) >= 0 ? 1 : -1; const tx = pick.tx * dir, ty = pick.ty * dir;
      steer = -(fx * ty - fy * tx) * 2.5 - pick.side * dir * (pick.d - (pick.cls === 0 ? 11 : 1.8)) * 0.05; }
    return { thr, steer: Math.max(-1, Math.min(1, steer)) }; };
  const uphill = () => { // yaw towards the steepest climb around the start (scene: x east, z south)
    let best = -1e9, by = 0; for (let a = 0; a < 24; a++) { const yaw = a / 24 * 2 * Math.PI, dx = Math.cos(yaw), dz = -Math.sin(yaw);
      const h = D.ground(start.x + dx * 40, start.z + dz * 40).h - D.ground(start.x, start.z).h; if (h > best) { best = h; by = yaw; } }
    return { yaw: by, grade: best / 40 }; };
  const reset = (v0, yawOff, yawAbs) => {
    const yaw = yawAbs != null ? yawAbs : start.yaw + (yawOff || 0);
    tr.place(start.x, start.y + 0.6, start.z, yaw);
    tr.axes(); tr.v.copy(tr.fwd).multiplyScalar(v0); tr.gear = v0 > 20 ? 4 : v0 > 10 ? 3 : 1; tr.rpm = 3000;
    tr.power = 1; if ('boost' in tr) tr.boost = false;
    D.sim(0.4, { thr: v0 > 1 ? 0.35 : 0 }); // settle on the suspension
  };
  const run = (name, v0, secs, ctl, opt) => {
    opt = opt || {};
    reset(v0, opt.yaw, opt.yawAbs);
    if (opt.boost) tr.boost = true;
    tr.stab = opt.stab !== false;
    const st0 = D.G.state; D.G.state = 'loading';
    let maxSlip = 0, minUp = 1, yaw0 = Math.atan2(-tr.fwd.z, tr.fwd.x), yawAcc = 0, lastYaw = yaw0, maxSp = 0, sumSlip = 0, n = 0, maxRoll = 0;
    const x0 = tr.pos.x, z0 = tr.pos.z, y0 = tr.pos.y; const trace = [];
    const N = Math.round(secs * 120);
    for (let i = 0; i < N; i++) {
      D.sim(1 / 120, ctl(i / 120, tr));
      tr.axes();
      const vh = Math.hypot(tr.v.x, tr.v.z);
      if (vh > 3) { const sl = Math.abs(Math.atan2(tr.v.dot(tr.right), tr.v.dot(tr.fwd))) * 57.3; maxSlip = Math.max(maxSlip, sl); sumSlip += sl; n++; }
      minUp = Math.min(minUp, tr.up.y); maxRoll = Math.max(maxRoll, Math.abs(Math.asin(Math.max(-1, Math.min(1, tr.right.y)))) * 57.3);
      const yw = Math.atan2(-tr.fwd.z, tr.fwd.x); let dy = yw - lastYaw; if (dy > Math.PI) dy -= 2 * Math.PI; if (dy < -Math.PI) dy += 2 * Math.PI; yawAcc += dy; lastYaw = yw;
      maxSp = Math.max(maxSp, tr.speed);
      if (opt.fine && i >= opt.fine[0] * 120 && i <= opt.fine[1] * 120 && i % 6 === 0) { const g = D.ground(tr.pos.x, tr.pos.z, tr.pos.y); const wx = D.wxOf(tr.pos.x), wy = D.wyOf(tr.pos.z); const rd = D.C.roadAt(wx, wy, 40); trace.push(['f', +(i / 120).toFixed(2), +tr.pos.y.toFixed(2), +g.h.toFixed(2), g.road ? 1 : 0, +D.C.heightAt(wx, wy).toFixed(2), rd ? [rd.name, rd.cls, +rd.d.toFixed(1), +rd.h.toFixed(2), rd.bridge] : null, +tr.v.y.toFixed(1)]); }
      if (i % (opt.tstep || 60) === 0 && !opt.fine) trace.push([+(yawAcc * 57.3).toFixed(0), +(Math.atan2(tr.v.dot(tr.right), tr.v.dot(tr.fwd)) * 57.3).toFixed(0), +tr.steerA.toFixed(2), +tr.speed.toFixed(0), tr.wheels.map(w => w.surf).join(''), +tr.up.y.toFixed(2), tr.grounded, +(tr.pos.y - D.ground(tr.pos.x, tr.pos.z).h).toFixed(1)]);
    }
    D.G.state = st0;
    const dist = Math.hypot(tr.pos.x - x0, tr.pos.z - z0);
    return { name, maxSlip: +maxSlip.toFixed(1), avgSlip: +(sumSlip / Math.max(1, n)).toFixed(1), heading: +(yawAcc * 57.3).toFixed(0), maxRoll: +maxRoll.toFixed(1), minUp: +minUp.toFixed(2), endV: +tr.speed.toFixed(1), maxV: +maxSp.toFixed(1), dist: +dist.toFixed(0), climb: +(tr.pos.y - y0).toFixed(1), spun: maxSlip > 100, flipped: minUp < 0.3, trace: opt.trace ? trace : undefined };
  };
  const T = {
    // full lock at 25 m/s for 1.5 s, then straighten
    stepsteer: () => run('stepsteer', 25, 4, (t) => ({ thr: 0.4, steer: t < 1.5 ? 1 : 0 })),
    // hard left/right swerve every 0.9 s at 25 m/s (overcorrection)
    swerve: () => run('swerve', 25, 5, (t) => ({ thr: 0.5, steer: t < 4.5 ? (Math.floor(t / 0.9) % 2 ? -1 : 1) : 0 })),
    // panic: full lock one way, then full opposite lock for 1.5 s
    overcorrect: () => run('overcorrect', 28, 4.5, (t) => ({ thr: 0.6, steer: t < 1.2 ? 1 : t < 2.7 ? -1 : 0 })),
    // sustained curve with throttle: should slide a bit, not spin
    curve: () => run('curve', 22, 5, (t) => ({ thr: 1, steer: 0.55 })),
    // handbrake turn from 16 m/s: hb + full lock for 1 s, then release and drive
    handbrake: () => run('handbrake', 16, 3, (t) => ({ thr: t > 1.0 ? 0.6 : 0, hb: t < 1.0 ? 1 : 0, steer: t < 1.3 ? 1 : 0 })),
    hbtr: () => run('hbtr', 16, 3, (t) => ({ thr: t > 1.0 ? 0.6 : 0, hb: t < 1.0 ? 1 : 0, steer: t < 1.3 ? 1 : 0 }), { trace: 1, tstep: 12 }),
    // handbrake at highway speed: must not roll
    hbfast: () => run('hbfast', 30, 3, (t) => ({ thr: 0, hb: t < 1.2 ? 1 : 0, steer: t < 1.5 ? 1 : 0 })),
    // acceleration and top speed, straight
    gentle0: () => run('gentle0', 15, 3, () => ({ thr: 0.3, steer: 0.3 }), { stab: false }),
    gentle1: () => run('gentle1', 15, 3, () => ({ thr: 0.3, steer: 0.3 })),
    step0: () => run('step0', 25, 4, (t) => ({ thr: 0.4, steer: t < 1.5 ? 1 : 0 }), { stab: false, trace: 1 }),
    step1: () => run('step1', 25, 4, (t) => ({ thr: 0.4, steer: t < 1.5 ? 1 : 0 }), { trace: 1, tstep: 12 }),
    accel: () => run('accel', 0, 30, follow(1)),
    acceltr: () => run('acceltr', 0, 11, follow(1), { trace: 1, fine: [9.6, 10.8] }),
    accelpow: () => run('accelpow', 0, 30, follow(1), { boost: true }),
    climb: () => { const u = uphill(); const r = run('climb', 0, 15, () => ({ thr: 1, steer: 0 }), { yawAbs: u.yaw }); r.grade = +(u.grade * 100).toFixed(0); return r; },
    climbpow: () => { const u = uphill(); const r = run('climbpow', 0, 15, () => ({ thr: 1, steer: 0 }), { yawAbs: u.yaw, boost: true }); r.grade = +(u.grade * 100).toFixed(0); return r; },
  };
  return { T, run, reset, start };
})();
"""
b = cdp.Browser()
try:
    b.call('Page.addScriptToEvaluateOnNewDocument', source="localStorage.setItem('dustline_settings', JSON.stringify({live:0, qual:0, dynres:0, raid:0, vegcol:0}));")
    b.goto(url)
    b.wait("document.querySelectorAll('.start').length > 0 && window.__dl", 180)
    lon, lat = map(float, spot.split(','))
    b.eval(f"(() => {{ const D = window.__dl; const [x, y] = D.C.fwd({lon}, {lat}); D.startAt(x, y); }})()")
    b.wait("window.__dl.G.state === 'drive'", 400)
    time.sleep(2)
    b.eval("window.__dl.truck.axes()")
    b.eval(JS)
    names = json.loads(b.eval("JSON.stringify(Object.keys(window.__hb.T))"))
    for nm in names:
        if only and nm not in only: continue
        r = json.loads(b.eval(f"JSON.stringify(window.__hb.T.{nm}())", 600))
        print(json.dumps(r), flush=True)
finally:
    for l in b.logs[:8]: print('log:', l, flush=True)
    b.close()
