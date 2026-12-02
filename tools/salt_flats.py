#!/usr/bin/env python3
"""Trace the outlines of the big US salt flats and playas from elevation data, and
bake them into js/core.js (between the BEGIN/END SALT FLATS markers).

OSM does not tag most playas as land cover, so the outline comes from the ground
itself: a playa is the flattest, lowest floor of a closed basin. For each entry we
take a hand-picked seed point on the playa, read the floor height there from AWS
Terrarium tiles, flood-fill every connected pixel within the tolerance band around the floor inside
a search radius, clean the mask, trace its outer edge and simplify it.

    python3 tools/salt_flats.py               # trace all, write core.js, previews in /tmp/saltflats
    python3 tools/salt_flats.py --only Sevier # one entry, previews only (no write)
    python3 tools/salt_flats.py --dry         # all entries, previews only

Needs Pillow and numpy. Tiles are cached in ~/.cache/dustline-terrarium.
"""
import io, math, os, sys, time, urllib.request
import numpy as np
from PIL import Image, ImageDraw

# name, kind (0 = salt crust, white; 1 = clay playa, tan), seed lon, lat, search radius km, tolerance m, zoom
# [, floor m]: give the floor where the automatic pick (biggest flat near the seed) gets it wrong
# tolerance: m either side of the floor, or (below, above)
FLATS = [
    ('Bonneville / Great Salt Lake Desert', 0, -113.85, 40.77, 60, (3, 1.0), 11, 1285.5),   # one flat, 1285-1286 m
    ('Pilot Valley Playa',      0, -113.97, 41.07, 14, 0.8, 12),
    ('Sevier Lake',             0, -113.13, 38.90, 28, 1.6, 12),
    ('Black Rock Desert',       1, -119.10, 40.85, 45, 1.6, 11),
    ('Smoke Creek Desert',      1, -119.68, 40.52, 22, 1.2, 12, 1174.0),
    ('Carson Sink',             0, -118.40, 39.80, 30, 1.4, 12),
    ('Alvord Desert',           1, -118.53, 42.47, 12, 0.9, 12),
    ('Badwater Basin',          0, -116.86, 36.30, 30, 4.0, 12),
    ('Racetrack Playa',         1, -117.565, 36.68, 5, 1.2, 13),
    ('Soda Lake',               0, -116.10, 35.15, 16, 1.6, 12),
    ('Bristol Dry Lake',        0, -115.62, 34.47, 16, 1.6, 12),
    ('Cadiz Dry Lake',          0, -115.38, 34.30, 14, 1.6, 12),
    ('Rogers Dry Lake',         1, -117.85, 34.93, 14, 1.4, 12),
    ('Owens Lake',              0, -117.95, 36.40, 20, 2.0, 12),
    ('Searles Lake',            0, -117.36, 35.72, 14, 1.6, 12),
    ('Salt Basin (Texas)',      0, -105.02, 31.85, 40, 1.6, 11, 1103.8),
    ('Willcox Playa',           1, -109.84, 32.14, 16, 1.4, 12),
]

URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
CACHE = os.path.expanduser('~/.cache/dustline-terrarium')
OUT = '/tmp/saltflats'


def tile(z, x, y):
    p = os.path.join(CACHE, f'{z}_{x}_{y}.png')
    if not os.path.exists(p):
        os.makedirs(CACHE, exist_ok=True)
        for a in range(5):
            try:
                with urllib.request.urlopen(URL.format(z=z, x=x, y=y), timeout=30) as r: b = r.read()
                open(p + '.part', 'wb').write(b); os.replace(p + '.part', p); break
            except Exception:
                if a == 4: raise
                time.sleep(1 + 2 * a)
    a = np.asarray(Image.open(p).convert('RGB')).astype(np.float64)
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def merc(lon, lat, z):
    n, s = 256 * 2 ** z, math.sin(math.radians(lat))
    return (lon + 180) / 360 * n, (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n


def unmerc(px, py, z):
    n = 256 * 2 ** z
    return px / n * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * py / n))))


def mosaic(lon, lat, rkm, z):
    mpp = 40075016.686 * math.cos(math.radians(lat)) / (256 * 2 ** z)
    cx, cy = merc(lon, lat, z)
    rp = rkm * 1000 / mpp
    tx0, tx1 = int((cx - rp) // 256), int((cx + rp) // 256)
    ty0, ty1 = int((cy - rp) // 256), int((cy + rp) // 256)
    H = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256))
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            H[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = tile(z, tx, ty)
    return H, tx0 * 256, ty0 * 256, cx, cy, rp, mpp


def flood(m, sy, sx):
    out = np.zeros_like(m, dtype=bool)
    if not m[sy, sx]: return out
    st = [(sy, sx)]; out[sy, sx] = True
    H, W = m.shape
    while st:
        y, x = st.pop()
        for yy, xx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
            if 0 <= yy < H and 0 <= xx < W and m[yy, xx] and not out[yy, xx]:
                out[yy, xx] = True; st.append((yy, xx))
    return out


def dilate(m, k=1):
    o = m.copy()
    for _ in range(k):
        p = np.pad(o, 1)
        o = p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
    return o


def erode(m, k=1): return ~dilate(~m, k)


def fill_holes(m):
    outside = flood(np.pad(~m, 1, constant_values=True), 0, 0)[1:-1, 1:-1]
    return ~outside


def trace(m):
    """outer boundary of a filled blob, as pixel-corner points (square tracing on the corner grid)"""
    H, W = m.shape
    p = np.pad(m, 1)
    ys, xs = np.nonzero(p)
    y0, x0 = ys[0], xs[0]               # first row, leftmost: its top-left corner is on the boundary
    # walk corners; cell (r,c) in padded grid. Direction: 0 E, 1 S, 2 W, 3 N. Keep the blob on the right.
    def cell(r, c): return p[r, c] if 0 <= r < H + 2 and 0 <= c < W + 2 else False
    pts = []; r, c, d = y0, x0, 0       # at corner (r, c), heading east along the top of cell (r, c)
    start = (r, c, d)
    for _ in range(4 * (H + 2) * (W + 2)):
        pts.append((c - 1, r - 1))
        # cells around corner (r,c): a = (r-1,c-1) NW, b = (r-1,c) NE, cc = (r,c-1) SW, dd = (r,c) SE
        dr, dc = [(0, 1), (1, 0), (0, -1), (-1, 0)][d]
        r, c = r + dr, c + dc
        # choose next direction: try turn left, straight, right (blob on the right side)
        for nd in ((d + 3) % 4, d, (d + 1) % 4, (d + 2) % 4):
            # the cell on the right of edge leaving (r,c) in direction nd must be in, the left one out
            if nd == 0: right, left = cell(r, c), cell(r - 1, c)
            elif nd == 1: right, left = cell(r, c - 1), cell(r, c)
            elif nd == 2: right, left = cell(r - 1, c - 1), cell(r, c - 1)
            else: right, left = cell(r - 1, c), cell(r - 1, c - 1)
            if right and not left: d = nd; break
        if (r, c, d) == start: break
    return pts


def dp(pts, eps):
    if len(pts) < 3: return pts
    a, b = np.array(pts[0], float), np.array(pts[-1], float)
    ab = b - a; L = np.hypot(*ab) or 1e-9
    best, bi = -1, 0
    for i in range(1, len(pts) - 1):
        q = np.array(pts[i], float) - a
        d = abs(ab[0] * q[1] - ab[1] * q[0]) / L if L > 1e-9 else np.hypot(*q)
        if d > best: best, bi = d, i
    if best <= eps: return [pts[0], pts[-1]]
    return dp(pts[:bi + 1], eps)[:-1] + dp(pts[bi:], eps)


def run(entry):
    name, kind, lon, lat, rkm, tol, z = entry[:7]
    tlo, thi = tol if isinstance(tol, tuple) else (tol, tol)
    tol = min(tlo, thi)
    given = entry[7] if len(entry) > 7 else None
    H, ox, oy, cx, cy, rp, mpp = mosaic(lon, lat, rkm, z)
    sy, sx = int(cy - oy), int(cx - ox)
    # the hand-picked seed is only roughly right. The playa is the biggest flat surface near it:
    # floor = most common height (0.5 m bins) of the flat pixels within 4 km; start from the
    # nearest flat pixel at that height.
    gy, gx = np.gradient(H)
    slope = np.hypot(gx, gy) / mpp
    sr = int(4000 / mpp)
    win = H[sy - sr:sy + sr + 1, sx - sr:sx + sr + 1]
    jj, ii = np.mgrid[-sr:sr + 1, -sr:sr + 1]
    ok = (slope[sy - sr:sy + sr + 1, sx - sr:sx + sr + 1] < 0.003) & (jj * jj + ii * ii <= sr * sr)
    hv = win[ok]
    bins = np.floor(hv * 2)
    vals, cnt = np.unique(bins, return_counts=True)
    c = cnt.astype(float); c[1:] += cnt[:-1] * (vals[1:] - vals[:-1] == 1); c[:-1] += cnt[1:] * (vals[1:] - vals[:-1] == 1)
    fb = vals[np.argmax(c)]
    floor = float(np.median(hv[(bins >= fb - 1) & (bins <= fb + 1)])) if given is None else given
    near = (ok if given is None else True) & (np.abs(win - floor) <= tol * 0.5)
    if given is not None: near = near & (jj * jj + ii * ii <= sr * sr)
    d = np.where(near, jj * jj + ii * ii, 1 << 40)
    k = np.unravel_index(np.argmin(d), d.shape)
    sy, sx = sy - sr + int(k[0]), sx - sr + int(k[1])
    yy, xx = np.mgrid[0:H.shape[0], 0:H.shape[1]]
    inR = (xx - (cx - ox)) ** 2 + (yy - (cy - oy)) ** 2 < rp * rp
    m = flood((H >= floor - tlo) & (H <= floor + thi) & inR, sy, sx)   # a band: stop at rising ground and at lower basins next door
    raw = m
    m = erode(dilate(m, 2), 2)          # close small gaps
    m = dilate(erode(m, 1), 1)          # drop one-pixel spurs
    if not m.any(): m = raw             # a thin playa: keep the raw fill
    if not m[sy, sx]:                   # the seed fell in a spur: restart from the nearest kept pixel
        ys, xs = np.nonzero(m); k = np.argmin((ys - sy) ** 2 + (xs - sx) ** 2); sy, sx = int(ys[k]), int(xs[k])
    m = flood(m, sy, sx)
    m = fill_holes(m)
    area = m.sum() * mpp * mpp / 1e6
    pts = trace(m)
    # smooth the pixel staircase (circular moving average, 5 corners), then simplify to ~70 m
    P = np.array(pts, float); k = 2
    P = sum(np.roll(P, i, axis=0) for i in range(-k, k + 1)) / (2 * k + 1)
    pts = [tuple(q) for q in P[::2]]
    simp = dp(pts + [pts[0]], max(1.6, 70 / mpp))[:-1]   # invisible at these sizes, keeps core.js small
    ll = [unmerc(ox + px, oy + py, z) for px, py in simp]
    touches = bool((m & ~erode(inR, 1)).any())
    # preview: hillshade, playa tint, outline
    gy, gx = np.gradient(H)
    shade = np.clip(0.75 + (gx - gy) / (mpp * 0.6), 0, 1)
    img = np.stack([shade * 200] * 3, -1)
    img[m] = img[m] * 0.4 + np.array([255, 240, 160]) * 0.6
    im = Image.fromarray(img.astype(np.uint8))
    d = ImageDraw.Draw(im)
    d.line([(px, py) for px, py in simp] + [simp[0]], fill=(220, 40, 40), width=2)
    d.ellipse([sx - 4, sy - 4, sx + 4, sy + 4], outline=(0, 90, 255), width=2)
    d.ellipse([cx - ox - rp, cy - oy - rp, cx - ox + rp, cy - oy + rp], outline=(0, 160, 0))
    d.text((6, 6), f'{name}  floor {floor:.0f} m  tol {tol} m  area {area:.0f} km2  pts {len(simp)}' + ('  TOUCHES RADIUS' if touches else ''), fill=(0, 0, 0))
    os.makedirs(OUT, exist_ok=True)
    s = 900 / max(im.size)
    if s < 1: im = im.resize((int(im.size[0] * s), int(im.size[1] * s)))
    im.save(os.path.join(OUT, name.split(' (')[0].split(' /')[0].replace(' ', '_') + '.png'))
    print(f'{name:24s} floor {floor:7.1f} m  area {area:7.1f} km2  pts {len(simp):4d}' + ('  TOUCHES RADIUS' if touches else ''))
    return name, kind, floor, ll


def to_js(res):
    """points as 1e-4 degree integers (~10 m), first absolute, then deltas: compact and exact to decode"""
    lines = ['/* BEGIN SALT FLATS (generated by tools/salt_flats.py; do not edit by hand)',
             '   [name, kind (0 salt crust, 1 clay playa), floor m, "lon,lat,dlon,dlat,..." in 1e-4 degrees] */',
             'const SALT_FLATS = [']
    for name, kind, floor, ll in res:
        q = [(round(lo * 1e4), round(la * 1e4)) for lo, la in ll]
        q = [p for i, p in enumerate(q) if i == 0 or p != q[i - 1]]
        out = [q[0][0], q[0][1]] + [v for i in range(1, len(q)) for v in (q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1])]
        lines.append(f"  ['{name}', {kind}, {floor:.0f}, '{','.join(map(str, out))}'],")
    lines.append('];')
    lines.append('/* END SALT FLATS */')
    return '\n'.join(lines)


if __name__ == '__main__':
    only = sys.argv[sys.argv.index('--only') + 1] if '--only' in sys.argv else None
    res = [run(e) for e in FLATS if not only or only.lower() in e[0].lower()]
    if not only and '--dry' not in sys.argv:
        p = os.path.join(os.path.dirname(__file__), '..', 'js', 'core.js')
        s = open(p).read()
        a, b = s.index('/* BEGIN SALT FLATS'), s.index('/* END SALT FLATS */') + len('/* END SALT FLATS */')
        open(p, 'w').write(s[:a] + to_js(res) + s[b:])
        print('wrote', p)
