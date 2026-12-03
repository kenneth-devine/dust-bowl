# CLAUDE.md – Dustline

Read README.md first. This file is the working brief for coding agents.

## Product intent

A meditative driving game. Priority order: driving feel > scenery and atmosphere > scale > light survival > enemies. The fun is empty highways, drifting mountain roads, offroading, and the feeling of a whole continent. Never make the survival layer punishing.

## Rules for changes

- `js/core.js` must stay deterministic and must run in both a Worker and the main thread (no DOM, no three.js). Every worker and the main thread build identical results from identical data.
- World coordinates are LCC metres (x east, y north). Scene: X = x − originX, Y = height, Z = −(y − originY). Never put raw world coordinates into float32 buffers; make them node-local.
- Physics must sample what is rendered (level-0 height grids + road profile). If you change mesh resolution or triangulation, change `terrainH()` in main.js too.
- Keep the page loadable from a static server with no build step. three.js is vendored in `js/three.module.js` (r170).
- Live data must stay deterministic too: anything a node build reads from live tiles must be covered by `C.liveNeeds()` for that node (the main thread holds the node until those tiles are settled). Cache derived values (road heights, bridge chains) only when every tile involved is settled. Never mix z13 and z14 vector data in one computation.
- Local dev server: `python3 tools/serve.py` (caching off, so reloads pick up edits).
- After changes run `node test_core.js` (or `jsc`, see README), then `python3 tools/cdp.py look …` at a few places, and look at the screenshots.

## Roadmap

### 1. Live data provider

Goal: true 1:1 detail where the player is, baked data everywhere else as fallback.

**Done (Nov 2026):** Terrarium elevation pyramid (z13 near → z7 far), OSM roads (5 live classes incl. one-way carriageways and dirt tracks, names/shields, real bridges incl. overpasses), OSM building footprints as husks, OSM fuel stations, IndexedDB cache, offline fallback. Source: OpenFreeMap (Overpass was at capacity; one vector tile carries roads, buildings, POIs, water and land cover). z13 vector tiles are used for far roads; z13 buildings are merged into one feature, so footprints always come from z14.

**Done (Dec 2026):** live ground cover (OSM landcover: sand, rock, wetland, wood, scrub, grass, farmland, ice) plus 17 baked salt flats and playas (`tools/salt_flats.py`), and real water: OSM water polygons and waterway lines, levels from the hydro-flattened DEM, terrain carve shared with physics, retro tropical water shader, wading/floating, water collection. Details, code pointers and known gaps: `docs/NEXT-ground-cover-water.md`.

**Next:** land cover for far levels (z13 `landcover`, or ESA WorldCover), tunnels (terrain holes or portals), rail lines (`class=rail`), provider split into `providers/` if it grows. Approach for big natural features that OSM does not tag: research the main ones and bake them in, do not chase every detail.

Original notes:

- **Elevation:** AWS Terrain Tiles (Mapzen/Tilezen, public, CORS-enabled).
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`, height = R·256 + G + B/256 − 32768.
  Zoom 12–13 gives ~20–38 m in the US (from USGS 3DEP). Fetch in workers, decode with OffscreenCanvas or a PNG decoder, cache in IndexedDB.
  Blend: `h = tileH` where tiles are loaded, else ETOPO2. Reduce procedural detail amplitude as data resolution rises (keep only wavelengths below the data resolution).
- **Roads:** OpenStreetMap. Options: Overpass API per region (simple, rate-limited), or a Protomaps PMTiles planet/US extract (vector tiles, range requests, self-hostable). Classify `highway=*` into the 3 existing classes plus `track`/`unclassified` for dirt roads (offroad heaven). Real `bridge=yes`/`tunnel=yes` tags replace the guessed bridges.
- **Land cover:** ESA WorldCover 10 m (COGs on AWS, `s3://esa-worldcover`) or NLCD. Drive tree/shrub/grass density from real cover instead of noise.
- **Buildings:** Microsoft US Building Footprints (per-state GeoJSON, CC-BY/ODbL). Real footprints become husks; keep the procedural lot grid as fallback.
- **Water:** NHDPlus HR or OSM water polygons for real shorelines and rivers.
- Refactor suggestion: `providers/baked.js` and `providers/live.js` behind one interface used by `natural()`, `gather()`, `townsNear()`. Version the provider in node cache keys.

### 2. Driving feel

- Tyre model: load sensitivity, combined slip from a proper slip ratio (wheel inertia), and camber. Keep the arcade drift assist as an option.
- Vehicle choice: wagon, pickup, 4x4, motorcycle. Upgrades from scrap.
- Skid marks (decals on the road ribbon), mud/snow tracks, deformable sand ruts near the player.
- Force feedback / gamepad rumble.

### 2b. Buildings (Dec 2026: concrete boxes, walkable ground floor)

Done: every footprint is a concrete box; at level 0 the ground floor is walkable (windows, doors, floor, ceiling),
upper windows are painted (blacked out, boarded, shuttered, shattered), gravel roofs with a lip and clutter, moss by
climate, crates and barrels to loot, flashlight on foot. Code: `BUILDINGS` section in `js/core.js` (`BTYPES`,
`bldPlan()`, `bldEmit()`), `GL_BLD` / `bldMat` / `roomAt()` / `LOOT_TABLES` in `js/main.js`.

Keep these in mind (the code is laid out for them):

- **More building types:** add an entry to `BTYPES` (`openings()`, `contents()`, `roof()`), pick the type in
  buildNode0 from OSM tags (the fetcher would need to pass `class`/`subclass` from the `building` layer) or from
  size and town role. Ideas: shop (wide front window, roller shutter), warehouse (big door, high hall), house
  (pitched roof), gas station shop, church, grain elevator.
- **More explorable parts:** stairs and upper floors (a plan gets `floors[]`, each with openings and a slab with a
  stair hole; `roomAt()` becomes a list of slabs; painted windows become real on open floors), inner partition walls
  (plan `partitions[]` -> more wall boxes), basements, rooftops reachable by the hatch.
- **More loot:** add tables to `LOOT_TABLES` and containers to `BITEM` (lockers, desks, fridges, car trunks); pick
  tables by building type and region. Ids come from positions, so looted state survives reloads.
- **Custom baked structures:** a hand-made plan (walls, openings, contents, roof props) given to `bldEmit()`, placed
  from a baked list at real positions like `SALT_FLATS` (landmarks: Golden Gate wreck, arch husk, ...).
- Keep it deterministic (seeds from positions, `mulberry`), node-local float32, and physics from the same plan.
- Plants never touch roads or buildings: the vegetation scatter runs after the buildings and drops a plant whose
  footprint (`VEG_R[type]` x its xz scale, plus lean) reaches any road segment (bridges included, `roadOverlap()`),
  a live footprint (`inBuilding`) or a lot / station box of this node or its neighbours (`HX`, 40 m ring).
  `test_core.js` checks it. Change `VEG_R` if the plant models in main.js change size.

### 2c. Inventory and items (Dec 2026: first pass of docs/INVENTORY.md)

Done: catalog (`data/items.json`), containers and loot (`data/containers.json`), grid inventory with hotbar, shoulder,
truck cab / bed / racks, progressive container search, items wired to fuel, water, repair, flashlight, radio; checker
cubes for items without models. What still waits (hunger/health, weapons, campfires, paint, camera, ...) is listed at
the end of `docs/INVENTORY.md`.

- **Models (Dec 2026):** `js/GLTFLoader.js` + `js/BufferGeometryUtils.js` (r170, imports pointed at `./three.module.js`),
  `js/itemmodels.js` loads `model` from items.json and renders the grid icons offscreen (view picked to fit the cells);
  racked, dropped and held items use the model. New model: drop `models/items/<id>.glb`, set `model` and `size`.
- **Controls (Dec 2026):** on foot only, hold right-click on the aimed target (`aimTarget()`: ray from the eye, 3 m)
  or with the item in hand (`findInteraction()` returns `{key, label | note, need, info, run}`). E opens the inventory.
  Truck meters show in the cab, or outside while aiming at the truck with a jerry can (fuel) or a wrench (structure).
  Doors and tailgate are hinged parts in `js/truck.js` (`setDoor`, `doorOpen`); right-click opens/closes them (also
  from the driver's seat in first person). Storage needs an open door (cab) or the open tailgate (bed, racks) next to
  you (`nearPart()`, `reach()`); X gets in only at the open driver's door (`ENTER` / `EXIT` camera glides). Actions
  with `need: 0` run on the click (doors, containers), others fill a bar while held. Cameras: first person, hood, chase (C);
  the mouse is captured in the truck too.
  Food and health meters: gentle, health only drops while food or water is empty and never below 10.
- Keep item data in the JSON files; game code reads `use` / `needs`, never item ids for rules where a field would do.

### 3. World life (still empty, but alive)

- Weather fronts that move across the map; rain, snow, lightning, tumbleweeds, dust devils.
- Wildlife: pronghorn, elk, crows, coyote howls at night.
- Landmarks list (Monument Valley, Arches, Grand Canyon rim, St. Louis arch husk, Golden Gate wreck) as hand-placed set pieces at real positions.
- Billboards, motel signs, water towers, grain elevators, rusted rail lines from Natural Earth railroads.

### 4. Survival and progression (light)

- Food, fatigue (sleep in the cab), radio tapes as collectibles that unlock music, a journal of states and landmarks, postcards from photo mode.
- Raiders: convoys on interstates near cities, simple formation AI, avoid in back roads.

### 5. Performance

- Merge per-node vegetation into fewer instanced batches; GPU-driven culling; impostors for distant trees.
- Terrain: move to a clipmap or GPU tessellation; compress vertex data.
- Optional WebGPU renderer (three.js WebGPURenderer) once stable.
