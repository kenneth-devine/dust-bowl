# Next: live ground cover and real water

Status (Dec 2026): **Part A is done** (OSM ground cover, see "Part A result"). **Part B is done** (real water and the
retro tropical shader, see "Part B result"). The shader waits for the owner's review before more polish
(screenshots: `shots/water_*.png`).

## Why

Vegetation and ground colour come only from Köppen climate group, elevation, slope and noise
(`vegDensity()` and the terrain colour loop in `js/core.js`). Nothing knows what the ground really
is, so natural features get covered:

- Bonneville / other salt flats: sagebrush on the salt (cold desert climate).
- Oregon Dunes: forest on the sand (oceanic climate).
- Florida Keys: trees and palms right to the water, on islands narrower than the DEM resolves.

The OpenMapTiles vector tiles we already download (OpenFreeMap, z14/z13) carry `landcover`,
`landuse`, `water` and `waterway` layers. `js/fetcher.js` `vecTile()` reads only
`transportation`, `transportation_name`, `building` and `poi`; the atlas (`mapVec()`) already
reads `water`/`waterway` for drawing. No new downloads are needed.

## Part A result (done)

What was built, and where it differs from the plan below:

- `js/fetcher.js` `vecTile()` reads `landcover` (z14 only) into `out.cov` (`coverClass()` maps class/subclass).
  The class enum differs from the plan, to match what the tiles really contain:
  `1 grass, 2 farmland, 3 scrub (grass/heath, scrub), 4 wood, 5 wetland, 6 rock, 7 sand, 8 ice`.
  A higher number wins where polygons overlap. `landuse` has no ground type, so it is not read.
- `js/core.js`: `C.addVec()` keeps `cov` plus a bounding box per polygon. `coverGrid()` fills a half-cell
  grid (`2 * RESN + 1` samples a side) per node, levels 0..2 only, with an even-odd scanline fill. Polygons are
  sorted by (class, tile key, index), so every core gives the same grid. No change to `C.liveNeeds()`: levels 0..2
  already need the z14 tiles (+40 m) for buildings, which also covers the grid.
  `coverAt(x, y)` gives the same answer for one point (physics, one-point cache).
- Use: `coverVeg()` changes plant density (none on sand/ice, rocks only on rock, more trees in wood, scrub, thin
  in grass, almost none on farmland, swamp snags in wetland); vertex colours blend 3 x 3 around each vertex
  (sand, rock, wetland, ice, farmland patches, darker wood); `C.surfaceAt()` returns sand/dirt/snow/grass, and a
  new `mud` surface (`SURF[5]` in `js/main.js`) for wetland.
- Tests: synthetic sand polygon with a hole in `test_core.js` (point lookup, surface, no plants, sandy colour).
- Checked by screenshot: White Sands, Great Sand Dunes, Oregon Dunes (sand, no plants; forest stops at the sand).

Known gaps:

- ~~Bonneville salt flats are not in OSM landcover.~~ Fixed by baking: see "Baked salt flats" below.
- Far levels (3+) have no cover: no plants there, and colours stay climate-only. z13 tiles are not mixed in.
- Plants snap to the nearest half-cell sample, so a plant can sit up to ~1.6 m inside a polygon edge.
- Keys: trees to the water are real `wood` polygons. The islands-too-narrow-for-the-DEM problem is Part B (shoreline).

## Baked salt flats and playas (done, Dec 2026)

OSM has no landcover polygon for most playas, so the 17 big US salt flats and dry lakes are baked in:
Bonneville / Great Salt Lake Desert (one flat), Pilot Valley, Sevier Lake, Black Rock, Smoke Creek,
Carson Sink, Alvord, Badwater, Racetrack, Soda Lake, Bristol, Cadiz, Rogers, Owens, Searles, Salt Basin (TX), Willcox.

- `tools/salt_flats.py` traces each outline from Terrarium elevation: a hand-picked seed, the floor height
  (most common height of the flat ground near the seed, or given), a flood fill within a height band around
  the floor, clean-up, edge trace, smoothing and simplification (~70 m). It rewrites the `SALT_FLATS` block in
  `js/core.js` (delta-coded 1e-4 degree points, ~26 KB) and writes previews to `/tmp/saltflats`.
  To add a flat: add a line to `FLATS`, run it, check the preview, run `node test_core.js`.
- Two kinds: salt crust (`COV_SALT`, white) and clay playa (`COV_PLAYA`, tan). They beat every live class, apply
  at every node level (they are tens of km wide) and work without live data.
- No plants; vertex colour; `aux.z`/`aux.w` (salt / clay share) drive the shader texture `GL_PLAYA` in
  `js/main.js` (polygon pressure ridges for salt, mud cracks for clay, faded by pixel size).
  `node tools/texture_preview.js` renders it to `shots/texture_*.png`.
- Physics: `SURF[6]` salt and `SURF[7]` playa (hard, fast, slide a little), salt/tan dust.
- Outlines follow the elevation data the game renders, so they include the flat mudflats around a crust,
  and DEM fill artefacts (Pilot Valley and Alvord have straight edges in the source data).

## Part B result (done)

What was built, and where it differs from the plan below:

- **Fetcher** (`vecTile()` in `js/fetcher.js`): `out.wat` = water polygons (`waterClass()`: 1 sea, 2 lake, 3 river,
  4 pond; swimming pools and dry (intermittent) lakes and ponds are left out) with a per-point flag `sh`: 1 if the
  edge to the next point is a real shore. MVT clips polygons 64 units outside the tile; edges on that clip line get 0.
  `out.ways` = waterway lines (river, canal, stream; not intermittent, not in culverts), clipped to the tile like roads.
- **Water level, no cache** (`waterLevel()` in `js/core.js`): the plan said "minimum DEM along the ring, cached per
  polygon id". That does not work: big lakes are cut per tile, and in the middle of Lake Tahoe a z14 tile's polygon is
  only the tile square (no shore points). But the Terrarium DEM is hydro-flattened in the US: Tahoe reads 1897.55 m
  everywhere, Great Salt Lake 1281.1, Lake Michigan 176.4, the Mississippi at St. Louis 116.5. So the level is
  pointwise: the lowest DEM on rings of 12, 30 and 60 m around the point, where a sample lower than the centre only
  counts if it is in the water too (land below a dam or behind a levee cannot pull the lake down). Same value in every
  core, no seams at tile or node edges, nothing to cache. The sea is 0 m. Waterway lines: lowest DEM within 7 m.
- **Wet test** (`wetAt()`): a point is water if a polygon of the vector tile that HOLDS the point contains it. Tile
  buffers overlap; ownership keeps the node grid and physics (`C.waterAt()`) identical.
- **Depth and carve** (`waterGrid()`, `waterCarve()`): distance to the nearest real shore edge (bucketed per tile at
  install, `watIndex()`), capped at `WSMAX` = 24 m (below the z14 buffer, so the neighbour tile's edges are always
  known). Terrain inside water: `min(h, level - (0.5 .. 4 m by shore distance))`. Land within 24 m of a shore is
  lifted to 0.2..0.8 m above the water (fading out), so thin Keys islands and spits stay dry. Waterway lines carve a
  channel with banks one grid cell wide. Applied in `buildNode0()` before roads (roads cross on causeways and
  culverts), so the level-0 height grid that physics samples has it; `C.heightAt()` runs the same code on a 1 x 1 grid.
- **Zoom per node**: levels 0..2 read z14 (they load it for buildings anyway), level 3 reads z13, levels 4+ keep the
  baked lakes and sea quads. If a vector tile failed, the node falls back to baked water. `C.liveNeeds()` margins grew
  for the 60 m ring (DEM) and the shore distance (vector tiles).
- **Mesh**: the node's grid cells that touch water. Wet vertices sit at their level; dry ones take the mean level of
  their wet neighbours, sunk 0.3 m under the bank where the bank is lower, so the terrain draws the shoreline.
  Waterway lines become 3-vertex-wide ribbons (each node draws the runs that start inside it). Vertex data `waux`:
  kind (0 sea, 1 lake/pond, 2 river), depth (1/20 m), river flow, tropical strength (from latitude: full south of
  ~28.5 deg, 0.55 in dry climates, 0.25 elsewhere).
- **Lake bed colour**: pale sand in the shallows, darker silt deeper (shows through the transparent shallows).
- **Plants and husks**: none where a corner of the cell is wet and the point is inside a polygon or below the water
  line + 0.6 m, or within ~2.5 m of a waterway (`wetNear()`).
- **Shader** (`GL_WATER` / `waterMat` in `js/main.js`): depth colour in hard bands (turquoise -> blue -> ultramarine;
  open water is the 4 m carve plateau, so it reads deep, and the shore strip reads turquoise), band edges wobble with a
  big slow noise; wave shading in 3 steps from a travelling wave; scrolling highlight stripes on its crests; a caustic
  net in the shallows; sky tint at grazing angles; a breathing foam line where depth -> 0 and a thin wave line rolling
  in (not on rivers); thresholded sun glints. Two noise lookups, no extra passes, three's own light and shadows,
  fog from `patch()`. Every pattern repeats every 8192 m (the `uOrg` wrap), so there is no seam on re-centre.
- **Physics** (`Vehicle.step()`): drag on the wet part of the truck, lift on the body (floats with water at mid-door),
  a slow paddle with throttle and steering, and a righting turn so it does not capsize. `C.surfaceAt()` returns mud on a
  lake or river bed. `truck.waterY` comes from `C.waterAt()` every frame.
- **Water collection** (`findInteraction()`): live water (lake, pond, river, stream) at your feet or within ~6 m;
  the sea is "not drinkable". Baked lakes and rivers still count where there is no live data.
- **Tests** (`test_core.js`): a synthetic lake whose flat DEM stops 10 m inside the polygon and whose east edge is a
  tile clip edge, plus a stream: level from the DEM, flat to the shore, clip edge not a shore, carve under the water,
  `heightAt` = level-0 grid, no plants in the lake, mud bed, stream ribbon and channel, identical nodes across install
  order. `node tools/live_probe.js <lon,lat>` checks real places without a browser.
- **Cost**: +10..30 ms per node where water is (DEM samples for the level); none elsewhere.

Known gaps:

- Lake Powell side canyons: the DEM is not flat there (an older, lower lake), so the water slopes a little.
- Streams are carved on the terrain grid (6.4 m at level 0), so they look ~6 m wide.
- Baked lakes (level 4+) have no depth data: no shore foam far away; their level can differ a little from the DEM.
- The Köppen raster has no value over lakes, so islands in them (Antelope Island in the Great Salt Lake) default to
  "Humid forest" with autumn trees. Fix idea: use the nearest land climate cell for water cells (bake step).
- Ocean polygons over real bathymetry (SF Bay) carve deeper, which is right, but there is no wave/swell change offshore.

## Part A: ground cover, original plan (est. 1 to 1.5 h)

1. **Fetcher** (`js/fetcher.js`, `vecTile()`): read `landcover` (class + subclass) and the useful
   bits of `landuse`/`park` if needed. Map to a small class enum, e.g.
   `0 none, 1 sand (sand, beach, dune), 2 bare/salt (bare_rock, scree, mud, salt_pond, desert),
   3 rock, 4 wetland (wetland, bog, swamp, marsh, saltmarsh, reedbed, tidalflat),
   5 wood/forest, 6 scrub/heath, 7 grass/meadow, 8 farmland, 9 ice`.
   Check real subclass values in a few tiles first (Bonneville, White Sands, Oregon Dunes,
   Keys): salt flats may be tagged `natural=bare_rock`, `sand`, `salt_pond` or not at all.
   Post polygons in LCC world metres (same `toWorld()` path as building footprints), as flat
   typed arrays with ring offsets (transferable), like `bld`.
2. **Core** (`js/core.js`): store them in `C.addVec()` with the tile (`LIVE.vec` entry gets
   `cover`). Keep determinism rules from CLAUDE.md: only z14 for this (never mix z13/z14 in one
   computation); add whatever tiles a node reads to `C.liveNeeds()` (levels 0..2 already need
   z14/z13 vec tiles around the node; buildings use `ZV` = z14 with a 40 m margin, reuse that).
   Decide: z14 only for levels 0..1, z13 for level 2+ (one zoom per node), or skip far levels.
3. **Rasterize per node** in `buildNode` (`js/core.js`): a `cover` grid at the node's vertex
   resolution (`res + 1` squared, `RESN = 40`), point-in-polygon or scanline fill. Polygons are
   in world metres, so results are identical in every worker.
4. **Use it:**
   - `vegDensity()`: zero plants on sand, bare/salt, ice and rock (rocks only on rock/scree),
     boost wood, light scrub on scrub/heath, grass only on grass/farmland. The vegetation loop
     already samples per point; sample the cover grid there.
   - Terrain colour loop (around `const c1 = GCOL[grp]`): sand colour (pale gold), salt (near
     white, slight blue-grey), wetland (dark olive), farmland (patchy), blend at edges.
   - `C.surfaceAt()` (physics surface: 0 road, 1 dirt, 2 sand, 3 snow, 4 grass; see `SURF` in
     `js/main.js`): sand -> 2, salt -> a fast hard surface (new entry in `SURF`, high grip, low
     rolling resistance), wetland -> soft. `surfaceAt` has no node context; either keep a small
     per-tile lookup in `LIVE` or sample the level-0 node cover grid from main.js (physics must
     sample what is rendered, see CLAUDE.md).
5. **Test:** `node test_core.js` (determinism check covers install order), add a synthetic tile
   with a sand polygon and assert no vegetation inside it. Screenshots with
   `python3 tools/cdp.py look <lon,lat> out.png` at:
   Bonneville `-113.86,40.76`, White Sands `-106.33,32.80`, Oregon Dunes `-124.13,43.65`,
   Great Sand Dunes `-105.57,37.75`, Florida Keys `-81.0,24.75` (Overseas Highway start).

## Part B: real water + retro tropical shader (est. 2 to 3.5 h)

1. **Fetcher:** `water` polygons (class lake, river, ocean, pond; skip `swimming_pool`, see
   `WATER_SKIP`) and `waterway` lines (river, canal, stream) into the tile output.
2. **Core:** per node, clip water polygons to the node, triangulate (ear clipping is enough;
   holes exist, MVT ring winding marks them) into the node's water mesh (`out.water`, today only
   ocean/lake quads at a fixed level plus river ribbons from baked data, see the `---- water ----`
   section near `gridSlope`). Water level per polygon: the hard part. Use the minimum (or a low
   percentile) DEM height along the polygon ring, computed only from settled tiles and cached
   per polygon id like road heights (CLAUDE.md: cache derived values only when every tile
   involved is settled). Carve terrain slightly under the surface inside the polygon so the
   shore meets cleanly; keep the carve in `terrainH()` too (physics samples what is rendered).
   The sea: OSM `ocean` polygons at 0 m.
3. **Vegetation and husks:** no plants inside water or within ~2 m of the shoreline (the cover
   grid from Part A can carry a water class).
4. **Shader** (`waterMat` in `js/main.js`, a `patch()`ed MeshStandardMaterial): retro tropical
   look, think Mario Kart Koopa Beach / Sonic Emerald Coast, kept cheap:
   - saturated turquoise in shallows to deep ultramarine, from water depth (surface height minus
     terrain height, pass it as a vertex attribute at build time)
   - flat cel-ish bands: quantize the lighting into 2 to 3 steps
   - scrolling highlight stripes / caustic-like pattern from 1 to 2 noise lookups
   - a soft white foam line where depth is near 0, slowly pulsing
   - cheap sun sparkle (thresholded noise in the specular direction)
   - no reflections, no refraction, no extra render passes; keep fog applied
   Tropical intensity can scale with climate (full in the Keys / Gulf, muted in the north).
5. **Water collection:** `findInteraction()` in `js/main.js` uses `C.regionAt().lake` and baked
   rivers; switch to the live water polygons (re-enable collection, see CLAUDE.md roadmap).
6. **Test:** core tests plus screenshots at the Keys, Lake Tahoe `-120.04,39.09`, Lake Powell
   `-111.49,37.00`, the Mississippi at St. Louis `-90.18,38.63`, Great Salt Lake `-112.5,41.1`.

## Working notes

- Read `CLAUDE.md` and `README.md` first. `js/core.js` must stay deterministic and DOM-free.
- Tests: `node test_core.js`. On the owner's Mac there is no Node: `jsc test_core.js -- <dir>`
  with unpacked `dem.bin/layers.bin/lines.bin` (see README).
- Screenshots: `python3 tools/serve.py` (no-cache server on :8765), then `tools/cdp.py`.
  `cdp.py` needs Google Chrome or Chromium; in a cloud sandbox without a browser, rely on the
  core tests and say so.
- In-game debug: `window.__dl` exposes most internals; the G quick menu has time, weather,
  god mode, fly and a position readout.
