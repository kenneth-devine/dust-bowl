"""Bake real public geodata into compact binary files for the game.

Sources:
  ETOPO2v2g (NOAA, 2 arc-minute global relief)          -> dem.bin
  Koppen-Geiger 1/36 deg raster (kgcpy)                 -> clim.bin
  Natural Earth 10m roads / places / lakes / rivers / states
Projection: spherical Lambert Conformal Conic, std parallels 33N/45N,
origin 39N 96W. Same math lives in core.js.
"""
import json, math, struct, sys, os
import numpy as np
from scipy.ndimage import map_coordinates, label, gaussian_filter
from PIL import Image, ImageDraw

RAW = 'raw'
OUT = sys.argv[1] if len(sys.argv) > 1 else 'out'
os.makedirs(OUT, exist_ok=True)

# ---------------- projection ----------------
R = 6371000.0
p1, p2, p0, l0 = map(math.radians, (33.0, 45.0, 39.0, -96.0))
N = math.log(math.cos(p1) / math.cos(p2)) / math.log(math.tan(math.pi/4+p2/2) / math.tan(math.pi/4+p1/2))
F = math.cos(p1) * math.tan(math.pi/4+p1/2)**N / N
RHO0 = R * F / math.tan(math.pi/4+p0/2)**N

def fwd(lon, lat):
    lon = np.radians(np.asarray(lon, float)); lat = np.radians(np.asarray(lat, float))
    rho = R * F / np.tan(np.pi/4+lat/2)**N
    th = N * (lon - l0)
    return rho*np.sin(th), RHO0 - rho*np.cos(th)

def inv(x, y):
    x = np.asarray(x, float); y = np.asarray(y, float)
    ry = RHO0 - y
    rho = np.sign(N) * np.sqrt(x*x + ry*ry)
    th = np.arctan2(x, ry)
    lat = 2*np.arctan((R*F/rho)**(1/N)) - np.pi/2
    lon = l0 + th/N
    return np.degrees(lon), np.degrees(lat)

# ---------------- DEM ----------------
LAT0, LAT1 = 24.0, 50.0       # south, north
LON0, LON1 = -125.0, -66.5    # west, east
RES = 30                      # cells per degree
NC, NR = 10801, 5401
flt = np.memmap(f'{RAW}/ETOPO2v2g_f4_LSB.flt', dtype='<f4', mode='r', shape=(NR, NC))
r0 = int(round((90-LAT1)*RES)); r1 = int(round((90-LAT0)*RES))
c0 = int(round((LON0+180)*RES)); c1 = int(round((LON1+180)*RES))
dem = np.array(flt[r0:r1+1, c0:c1+1], dtype=np.float32)   # row 0 = north
H, W = dem.shape
print('dem', W, H, dem.min(), dem.max())

def dem_at(lon, lat):
    c = (np.asarray(lon) - LON0) * RES
    r = (LAT1 - np.asarray(lat)) * RES
    return map_coordinates(dem, [r, c], order=1, mode='nearest')

# ocean: below 0 and connected to the grid border
low = dem <= 0.5
lab, n = label(low)
border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
ocean = np.isin(lab, list(border))
print('ocean cells', ocean.sum())

# ---------------- climate ----------------
kg = np.array(Image.open('kg/kgcpy/kmz_int_reshape.png'))
KH, KW = kg.shape
lons = LON0 + np.arange(W) / RES
lats = LAT1 - np.arange(H) / RES
LO, LA = np.meshgrid(lons, lats)
kx = np.clip(np.round((LO+180)*KW/360 - 0.5).astype(int), 0, KW-1)
ky = np.clip(np.round(-(LA-90)*KH/180 - 0.5).astype(int), 0, KH-1)
clim = kg[ky, kx].astype(np.uint8)
# fill ocean/unknown climate (32 or 0) on land from nearest land value
bad = (clim == 0) | (clim == 32)
if bad.any():
    from scipy.ndimage import distance_transform_edt
    idx = distance_transform_edt(bad, return_distances=False, return_indices=True)
    clim = clim[tuple(idx)]

# ---------------- states ----------------
st = json.load(open(f'{RAW}/ne_10m_admin_1_states_provinces.geojson'))['features']
states = []
SS = 2  # supersample for rasters
def to_px(lon, lat, ss=SS):
    return ((lon - LON0) * RES * ss, (LAT1 - lat) * RES * ss)
img = Image.new('L', (W*SS, H*SS), 0)
dr = ImageDraw.Draw(img)
for f in st:
    p = f['properties']
    if p.get('iso_a2') not in ('US', 'CA', 'MX'):
        continue
    nm = (p['name'] or '') if p.get('iso_a2') == 'US' else ((p['name'] or '') + (', Canada' if p['iso_a2'] == 'CA' else ', Mexico'))
    states.append({'name': nm, 'abbr': (p.get('postal') or '')})
    sid = len(states)
    g = f['geometry']
    polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    for poly in polys:
        ring = [to_px(x, y) for x, y in poly[0]]
        if len(ring) > 2:
            dr.polygon(ring, fill=sid)
stateg = np.array(img.resize((W, H), Image.NEAREST), dtype=np.uint8)
print('states', len(states))

# ---------------- lakes ----------------
lk = json.load(open(f'{RAW}/ne_10m_lakes.geojson'))['features']
lakes = []
cov = Image.new('L', (W*4, H*4), 0)
lid = Image.new('L', (W, H), 0)
dc = ImageDraw.Draw(cov); dl = ImageDraw.Draw(lid)
for f in lk:
    g = f['geometry']
    polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    allpts = np.concatenate([np.array(p[0]) for p in polys])
    if allpts[:, 0].max() < LON0 or allpts[:, 0].min() > LON1 or allpts[:, 1].max() < LAT0 or allpts[:, 1].min() > LAT1:
        continue
    # level = median DEM along the shoreline, sampled slightly inland
    hs = dem_at(allpts[:, 0], allpts[:, 1])
    level = float(np.percentile(hs, 35))
    if len(lakes) >= 250: break
    lakes.append({'name': f['properties'].get('name') or '', 'level': round(level, 1)})
    k = len(lakes)
    for poly in polys:
        ring4 = [to_px(x, y, 4) for x, y in poly[0]]
        ring1 = [to_px(x, y, 1) for x, y in poly[0]]
        if len(ring4) > 2:
            dc.polygon(ring4, fill=255); dl.polygon(ring1, fill=k)
            for hole in poly[1:]:
                dc.polygon([to_px(x, y, 4) for x, y in hole], fill=0)
lakecov = np.array(cov.resize((W, H), Image.BOX), dtype=np.uint8)
lakeid = np.array(lid, dtype=np.uint8)
# spread lake id 2 cells so carved edges find a level
from scipy.ndimage import grey_dilation
lakeid = np.where(lakeid > 0, lakeid, grey_dilation(lakeid, size=5))
print('lakes', len(lakes))

# ---------------- polylines (roads + rivers) ----------------
def resample(xy, step):
    d = np.hypot(*np.diff(xy, axis=0).T)
    s = np.concatenate([[0], np.cumsum(d)])
    if s[-1] < 1: return xy[:1]
    n = max(2, int(math.ceil(s[-1] / step)) + 1)
    t = np.linspace(0, s[-1], n)
    return np.stack([np.interp(t, s, xy[:, 0]), np.interp(t, s, xy[:, 1])], 1)

def h_xy(xy):
    lon, lat = inv(xy[:, 0], xy[:, 1])
    return dem_at(lon, lat)

def normals(xy):
    t = np.gradient(xy, axis=0)
    t /= np.maximum(np.hypot(*t.T), 1e-6)[:, None]
    return np.stack([-t[:, 1], t[:, 0]], 1)

def snap_to_valleys(xy, cls):
    """Pull road control points sideways into valleys and passes, like real
    surveyors did, so coarse lines from Natural Earth follow real terrain."""
    if len(xy) < 4: return xy
    orig = xy.copy()
    maxoff = [600, 1200, 1600][cls]
    offs = np.arange(-maxoff, maxoff+1, 150.0)
    for it in range(6):
        nrm = normals(xy)
        h0 = h_xy(xy)
        tgt = h0.copy(); tgt[1:-1] = 0.5*(h0[:-2] + h0[2:])
        best = np.zeros(len(xy)); bc = np.full(len(xy), np.inf)
        for o in offs:
            c = xy + nrm*o
            hc = h_xy(c)
            cost = np.abs(hc - tgt)*1.0 + 0.25*hc + 0.00025*o*o*(1+(cls==0))
            m = cost < bc; bc[m] = cost[m]; best[m] = o
        move = nrm * best[:, None] * 0.5
        move[0] = move[-1] = 0; move[1] *= .3; move[-2] *= .3
        xy = xy + move
        # laplacian smoothing keeps curve radii sane
        for _ in range(3 if cls == 0 else 2):
            xy[1:-1] = 0.25*xy[:-2] + 0.5*xy[1:-1] + 0.25*xy[2:]
        dv = xy - orig; dl = np.hypot(*dv.T)
        lim = np.minimum(1, maxoff*1.2 / np.maximum(dl, 1))
        xy = orig + dv*lim[:, None]
    return xy

def serpentine(xy, cls):
    """Where the grade is too steep for a real road, replace the segment
    with a winding mountain road that gains height gradually."""
    if cls == 0 or len(xy) < 3: return xy
    hs = gaussian_filter(h_xy(xy), 1.0)
    out = [xy[0]]
    maxg = 0.075 if cls == 1 else 0.09
    for i in range(len(xy)-1):
        a, b = xy[i], xy[i+1]
        L = float(np.hypot(*(b-a)))
        dh = abs(hs[i+1]-hs[i])
        need = dh / maxg
        if need > L*1.08 and L > 50:
            ratio = min(need / L, 3.2)
            lam = 420.0 if cls == 2 else 650.0
            # sinusoid length factor ~ sqrt(1+(2piA/lam)^2) averaged; solve approx
            A = lam/(2*math.pi) * math.sqrt(max(ratio**2-1, 0)) * 0.8
            A = min(A, 380.0)
            k = max(6, int(L/35))
            dirv = (b-a)/L; nv = np.array([-dirv[1], dirv[0]])
            ph = (hash((round(a[0]), round(a[1]))) % 628)/100.0
            nwav = max(1, round(L/lam))
            for j in range(1, k):
                t = j/k
                env = math.sin(math.pi*t)**0.5
                off = A*env*math.sin(2*math.pi*nwav*t + ph*0)
                out.append(a + (b-a)*t + nv*off)
        out.append(b)
    return np.array(out)

def dp(xy, tol):
    """Douglas-Peucker with max-gap guard."""
    keep = np.zeros(len(xy), bool); keep[0] = keep[-1] = True
    stack = [(0, len(xy)-1)]
    while stack:
        i, j = stack.pop()
        if j <= i+1: continue
        a, b = xy[i], xy[j]; ab = b-a; L = np.hypot(*ab)
        seg = xy[i+1:j]
        if L < 1e-6: d = np.hypot(*(seg-a).T)
        else: d = np.abs(ab[0]*(seg[:, 1]-a[1]) - ab[1]*(seg[:, 0]-a[0]))/L
        k = int(np.argmax(d))
        if d[k] > tol or L > 1800:
            m = i+1+k; keep[m] = True; stack += [(i, m), (m, j)]
    return xy[keep]

lines = []   # dict(kind, cls, name, pts)
rd = json.load(open(f'{RAW}/ne_10m_roads.geojson'))['features']
for f in rd:
    p = f['properties']
    if p['sov_a3'] != 'USA' or p['type'] in ('Ferry Route', 'Unknown'): continue
    lvl = p.get('level'); typ = p['type']
    if lvl == 'Interstate' and typ in ('Major Highway', 'Beltway'): cls = 0
    elif typ in ('Major Highway', 'Beltway'): cls = 1
    else: cls = 2
    nm = p.get('name') or ''
    if nm:
        nm = {'Interstate': 'I-', 'Federal': 'US ', 'State': 'SR '}.get(lvl, '') + nm
    g = f['geometry']
    cs = g['coordinates'] if g['type'] == 'MultiLineString' else [g['coordinates']]
    for c in cs:
        c = np.array(c)
        x, y = fwd(c[:, 0], c[:, 1])
        xy = resample(np.stack([x, y], 1), 250.0)
        if len(xy) < 2: continue
        xy = snap_to_valleys(xy, cls)
        xy = serpentine(xy, cls)
        xy = dp(xy, 3.0)
        lines.append({'kind': 0, 'cls': cls, 'name': nm, 'pts': xy})
print('roads', len(lines), sum(len(l['pts']) for l in lines))

rv = json.load(open(f'{RAW}/ne_10m_rivers_lake_centerlines.geojson'))['features'] + \
     json.load(open(f'{RAW}/ne_10m_rivers_north_america.geojson'))['features']
seen = set()
for f in rv:
    p = f['properties']
    if p.get('featurecla', '').lower().startswith('lake'): continue
    sr = p.get('scalerank', 9) or 9
    g = f['geometry']
    if g is None: continue
    cs = g['coordinates'] if g['type'] == 'MultiLineString' else [g['coordinates']]
    for c in cs:
        c = np.array(c)
        if c[:, 0].max() < LON0 or c[:, 0].min() > LON1 or c[:, 1].max() < LAT0 or c[:, 1].min() > LAT1: continue
        key = (round(c[0, 0], 3), round(c[0, 1], 3), len(c))
        if key in seen: continue
        seen.add(key)
        x, y = fwd(c[:, 0], c[:, 1])
        xy = resample(np.stack([x, y], 1), 300.0)
        if len(xy) < 2: continue
        # add natural meander
        nrm = normals(xy); s = np.arange(len(xy))
        ph = np.random.default_rng(len(lines)).uniform(0, 6.28)
        xy = xy + nrm*(np.sin(s*0.9+ph)*90 + np.sin(s*0.37+ph*2)*160)[:, None]*np.minimum(1, s/3)[:, None]*np.minimum(1, (len(xy)-1-s)/3)[:, None]
        xy = dp(xy, 4.0)
        w = 3 if sr <= 3 else 2 if sr <= 6 else 1     # width class
        lines.append({'kind': 1, 'cls': w, 'name': p.get('name') or '', 'pts': xy})
print('lines total', len(lines))

# ---------------- places ----------------
pl = json.load(open(f'{RAW}/ne_10m_populated_places_simple.geojson'))['features']
places = []
for f in pl:
    p = f['properties']
    if p['adm0_a3'] != 'USA': continue
    lon, lat = p['longitude'], p['latitude']
    if not (LON0 < lon < LON1 and LAT0 < lat < LAT1): continue
    x, y = fwd(lon, lat)
    places.append([p['name'], p.get('adm1name') or '', round(float(x)), round(float(y)), int(p['pop_max'] or 0)])
print('places', len(places))

# ---------------- write ----------------
def wbin(name, arr):
    arr.tofile(f'{OUT}/{name}')
    print(name, os.path.getsize(f'{OUT}/{name}'))

demi = np.clip(np.round(dem), -32000, 32000).astype('<i2')
wbin('dem.bin', demi)
# layers: clim, state, lakecov, lakeid, flags(bit0 ocean)
flags = ocean.astype(np.uint8)
layers = np.stack([clim, stateg, lakecov, lakeid, flags], 0).astype(np.uint8)
wbin('layers.bin', layers)

# lines: header json + int32 first point + int16 deltas
meta = []
buf = bytearray()
for l in lines:
    q = np.round(l['pts']).astype(np.int64)
    # split long deltas
    out = [q[0]]
    for a in q[1:]:
        while np.abs(a-out[-1]).max() > 30000:
            out.append(out[-1] + np.clip(a-out[-1], -30000, 30000))
        out.append(a)
    q = np.array(out)
    meta.append([l['kind'], l['cls'], l['name'], len(q), len(buf)])
    buf += struct.pack('<ii', int(q[0, 0]), int(q[0, 1]))
    d = np.diff(q, axis=0).astype('<i2')
    buf += d.tobytes()
open(f'{OUT}/lines.bin', 'wb').write(buf)
print('lines.bin', len(buf))

json.dump({
    'proj': {'R': R, 'lat1': 33, 'lat2': 45, 'lat0': 39, 'lon0': -96},
    'grid': {'W': W, 'H': H, 'lon0': LON0, 'lat1': LAT1, 'res': RES},
    'states': states, 'lakes': lakes, 'places': places, 'lines': meta,
    'climCodes': 'x Af Am As Aw BSh BSk BWh BWk Cfa Cfb Cfc Csa Csb Csc Cwa Cwb Cwc Dfa Dfb Dfc Dfd Dsa Dsb Dsc Dsd Dwa Dwb Dwc Dwd EF ET Ocean'.split(),
}, open(f'{OUT}/meta.json', 'w'), separators=(',', ':'))
print('meta', os.path.getsize(f'{OUT}/meta.json'))

# ---------------- map image ----------------
# shaded relief with climate tint, for the in-game atlas
MW = 2400
MH = int(MW * H / W)
hz = map_coordinates(dem, np.mgrid[0:H-1:MH*1j, 0:W-1:MW*1j], order=1)
gy, gx = np.gradient(hz)
shade = np.clip(0.75 + (-gx*0.6 + gy*0.6)/60.0, 0.35, 1.25)
cz = clim[np.clip(np.round(np.linspace(0, H-1, MH)).astype(int), 0, H-1)][:, np.clip(np.round(np.linspace(0, W-1, MW)).astype(int), 0, W-1)]
oc = ocean[np.clip(np.round(np.linspace(0, H-1, MH)).astype(int), 0, H-1)][:, np.clip(np.round(np.linspace(0, W-1, MW)).astype(int), 0, W-1)]
lc = lakecov[np.clip(np.round(np.linspace(0, H-1, MH)).astype(int), 0, H-1)][:, np.clip(np.round(np.linspace(0, W-1, MW)).astype(int), 0, W-1)]
pal = {}
for i, c in enumerate('x Af Am As Aw BSh BSk BWh BWk Cfa Cfb Cfc Csa Csb Csc Cwa Cwb Cwc Dfa Dfb Dfc Dfd Dsa Dsb Dsc Dsd Dwa Dwb Dwc Dwd EF ET Ocean'.split()):
    if c.startswith('BW'): pal[i] = (196, 160, 112)
    elif c.startswith('BS'): pal[i] = (170, 150, 100)
    elif c.startswith('Cs'): pal[i] = (140, 140, 90)
    elif c.startswith('C'): pal[i] = (96, 118, 70)
    elif c in ('Dfc', 'Dsc', 'Dwc', 'Dsb'): pal[i] = (78, 98, 72)
    elif c.startswith('D'): pal[i] = (110, 120, 78)
    elif c.startswith('E'): pal[i] = (150, 150, 140)
    elif c.startswith('A'): pal[i] = (80, 110, 70)
    else: pal[i] = (120, 120, 100)
lut = np.zeros((256, 3)); [lut.__setitem__(k, v) for k, v in pal.items()]
rgb = lut[cz]
alt = np.clip(hz/3500, 0, 1)[..., None]
rgb = rgb*(1-alt*0.5) + np.array([200, 196, 188])*alt*0.5
rgb = rgb*shade[..., None]
rgb = np.where(oc[..., None], np.array([28, 40, 48]), rgb)
lw = (lc > 120)[..., None]
rgb = np.where(lw, np.array([40, 56, 64]), rgb)
mimg = Image.fromarray(np.clip(rgb*0.92, 0, 255).astype(np.uint8))
md = ImageDraw.Draw(mimg)
def mpx(x, y):
    lon, lat = inv(x, y)
    return np.stack([(lon-LON0)/(LON1-LON0)*MW, (LAT1-lat)/(LAT1-LAT0)*MH], 1)
for l in lines:
    pts = [tuple(p) for p in mpx(l['pts'][:, 0], l['pts'][:, 1])]
    if len(pts) < 2: continue
    if l['kind'] == 1:
        if l['cls'] >= 2: md.line(pts, fill=(52, 74, 86), width=1)
    else:
        md.line(pts, fill=[(222, 190, 120), (200, 176, 130), (168, 152, 120)][l['cls']], width=[2, 1, 1][l['cls']])
mimg.save(f'{OUT}/atlas.png', optimize=True)
json.dump({'MW': MW, 'MH': MH}, open(f'{OUT}/atlas.json', 'w'))
print('atlas', os.path.getsize(f'{OUT}/atlas.png'))
