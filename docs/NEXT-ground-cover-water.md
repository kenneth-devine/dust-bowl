# Next: live ground cover and real water

Status (Dec 2026): **Part A is done** (OSM ground cover, see "Part A result" below). Part B is not started.
Show the Part A screenshots to the owner before starting Part B.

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
