<div align="center">

# Dustline

**A quiet road trip across an empty America, at 1:1 scale.**

The whole lower 48, built from real map data. Real roads, real mountains, real lakes, real towns.
No people left. Just you, an old pickup, and a few thousand miles of highway.

<br>

<a href="https://kenneth-devine.github.io/dust-bowl/"><img alt="Play in your browser" src="https://img.shields.io/badge/%E2%96%B6%20%20PLAY%20IN%20YOUR%20BROWSER-free%2C%20no%20install-e8a33a?style=for-the-badge&labelColor=1b1f24" height="56"></a>

<sub>Desktop browser with WebGL (Chrome, Edge, Firefox, Safari). Keyboard or gamepad. Nothing to download.</sub>

<br><br>

<a href="https://kenneth-devine.github.io/dust-bowl/"><img src="docs/img/hero_dusk.jpg" alt="Driving US 163 near Monument Valley at dusk" width="100%"></a>

</div>

## What it is

Dustline is a meditative driving game. Pick a spot on the map and drive. Every road from OpenStreetMap is there,
from interstates to dirt tracks, on real elevation data, so mountain passes climb the way they really do and the
desert is as long as it really is. Drift mountain roads, follow rivers, cross salt flats at full speed, get out
and walk into the empty towns.

- **The real continent.** Live elevation, roads, bridges, buildings, lakes, rivers, coastlines and ground cover
  stream in around you. Offline, a built-in map of the whole country takes over.
- **A truck that feels good.** Grip that changes on asphalt, dirt, sand, snow, mud and salt. Drifts, jumps,
  power mode, cab and hood cameras. In deep water it floats.
- **Weather and light.** Volumetric clouds, golden hours, starry nights, rain in the Pacific Northwest, haze in
  the desert.
- **Light survival.** Fuel, water and repairs. A Resident Evil-style grid inventory: pack your backpack and the truck
  bed, rack jerry cans on the side, search crates, barrels and wrecks item by item. Collect and boil water from lakes
  and rivers. Never punishing.
- **Explore on foot.** Walk into any building's ground floor with a flashlight. Fly (noclip) to look around.

## Gallery

<table>
<tr>
<td width="50%"><img src="docs/img/open_road.jpg" alt="US 163, Utah"><br><sub>US 163, Utah: the long straight</sub></td>
<td width="50%"><img src="docs/img/rockies.jpg" alt="Colorado Rockies"><br><sub>Above the tree line in the Colorado Rockies</sub></td>
</tr>
<tr>
<td><img src="docs/img/keys.jpg" alt="Florida Keys"><br><sub>The Florida Keys</sub></td>
<td><img src="docs/img/tahoe.jpg" alt="Lake Tahoe"><br><sub>Lake Tahoe from Kings Beach</sub></td>
</tr>
<tr>
<td><img src="docs/img/powell.jpg" alt="Lake Powell"><br><sub>Lake Powell</sub></td>
<td><img src="docs/img/salt_flats.jpg" alt="Salt flats"><br><sub>Bonneville, Badwater and other salt flats and dry lakes</sub></td>
</tr>
<tr>
<td><img src="docs/img/river_town.jpg" alt="Steubenville, Ohio"><br><sub>Steubenville, Ohio, and the Ohio River</sub></td>
<td><img src="docs/img/night_drive.jpg" alt="Night drive near Las Vegas"><br><sub>Night drive outside Las Vegas</sub></td>
</tr>
<tr>
<td><img src="docs/img/town_street.jpg" alt="Abandoned town street"><br><sub>Empty main streets</sub></td>
<td><img src="docs/img/flashlight.jpg" alt="Inside a building with a flashlight"><br><sub>Inside, with the flashlight</sub></td>
</tr>
</table>

## How to play

| Key | What it does |
|---|---|
| **W A S D** / arrows | Drive, steer, brake, reverse |
| **Space** | Handbrake (drifts) |
| **Q** | Power mode for steep climbs |
| **M** | Road atlas: click to set a waypoint, or drop the truck anywhere in the US |
| **X** | Get out and walk (L flashlight). To get back in, right-click the driver's door to open it, then X next to it |
| **Right-click** (hold) | On foot: use what the dot in the middle points at (doors and tailgate, crates, wrecks, pumps, items on the ground, water), or the item in your hand (eat, drink, bandage). Jerry can in hand + truck: pour fuel. Wrench in hand + truck: repair with scrap from your backpack |
| **E** | Inventory: backpack, hotbar; the cab (from the seat or at an open door) or the bed and racks (at the open tailgate). Drag an item out to drop it |
| **1 - 5** | Take a hotbar item in hand |
| **O** | Open this place in Google Earth (new tab), facing your view |
| **Z** | Fly (noclip) |
| **C** | Camera: first person, hood, chase (the mouse looks around) |
| **G** | Quick menu: time of day, weather, god mode |
| **Esc** | Pause, settings, all controls |

Tip: open the atlas (**M**), type coordinates such as `36.998, -110.098` (Monument Valley) or a town name, and drop the truck there.

### All controls

W A S D / arrows drive · Space handbrake · H parking brake · Q power mode · X get out / in (on foot: first person, Shift run, Space jump, E search, L flashlight) · Z fly (noclip; mouse wheel sets speed up to 3 km/s, Space up, Ctrl down) · E search / collect water · F jerry can · B drink · V repair · R recover · C camera · I washer and wipers · L lights · N radio · M atlas · P hide HUD · G quick menu · Esc pause. Gamepad supported (B toggles power mode). In the atlas (M), click to set a waypoint (or type coordinates such as `36.998, -110.098`, `36°59'53"N 110°5'54"W`, or a town name), then drop the truck at the nearest road or exactly at the waypoint for off-road exploring. Zoom with the wheel, a trackpad pinch, the + / − buttons or keys; ◎ centres on you. Map styles: Atlas (our relief, OSM water and roads, works offline for places you have been), Roads (Esri street map: street, town and feature names), Topo (Esri topographic) and Satellite (Esri imagery, with an optional roads-and-places labels overlay). The atlas is Web Mercator; its own tiles are rendered in the fetcher worker from the Terrarium and OpenMapTiles tiles of the same z/x/y. Settings can turn off collisions with trees and rocks. Water slows the truck; in deep water it floats and paddles slowly (an arcade boat). E at a lake, river or stream collects and boils water (sea water is not drinkable).

The quick menu (G) stays open while you drive. It sets the time of day and time speed, locks the weather (Auto hands it back to the biome), toggles God mode (no truck damage, no fuel use; remembered), spawns the truck in front of you or on the nearest road (any real road, tracks included; a road more than 1.5 km away loads the world there first), and has dev tools: refill supplies, fly, spawn or clear raiders, hide the HUD, copy lat/lon, and a readout of position, fps, render scale, nodes and pending map tiles.

## Run it on your own computer

You only need this to change the game. Any static web server works:

```bash
git clone https://github.com/kenneth-devine/dust-bowl.git
cd dust-bowl
python3 tools/serve.py           # then open http://localhost:8765 (caching off, so a reload picks up edits)
```

Any static server works. The page loads ~8 MB of baked data from `data/` (binary layers are packed as lossless PNGs, see tools/BAKE.md).

With an internet connection the game also streams **live map data** around you (on by default, Settings → Map data):
real elevation (AWS Terrain Tiles, ~15–30 m), real roads including dirt tracks, real bridges, real building footprints, fuel stations, ground cover, lakes, rivers and coastlines (OpenStreetMap via OpenFreeMap vector tiles). Tiles are cached in IndexedDB, so places you have visited load offline. If the services can't be reached the game falls back to the built-in map.

## Credits and data

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL), vector tiles by
  [OpenFreeMap](https://openfreemap.org/).
- Elevation: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen / Tilezen; USGS 3DEP,
  SRTM, ETOPO1 and others).
- Built-in map: [Natural Earth](https://www.naturalearthdata.com/), NOAA ETOPO2v2, Köppen-Geiger climate (kgcpy).
- Atlas map styles: Esri (street, topographic and satellite tiles).
- Rendering: [three.js](https://threejs.org/) r170.

---

# How it works

## What is real and what is procedural

### Live (online, near the player)

| Layer | Source | Resolution | Notes |
|---|---|---|---|
| Relief | AWS Terrain Tiles (Terrarium PNG; USGS 3DEP, SRTM, ETOPO1 …) | z13 ≈ 15 m near you, coarser zooms for far LODs | Bare-earth DEM, so roads sit on their real grades and bridges span real valleys. Procedural detail shrinks to wheel-scale lumps. |
| Roads | OpenStreetMap (OpenMapTiles schema, OpenFreeMap z14/z13 tiles) | exact | Interstates as two one-way carriageways, highways, streets, dirt tracks. Road height = DEM smoothed over ~40 m (without the procedural lumps); bridges run straight between their abutments; names and shields from route refs. |
| Buildings | OSM footprints | exact | Each footprint becomes a concrete building on its minimum-area rectangle, mapped height where known (see Buildings below). |
| Fuel stations | OSM `amenity=fuel` | exact | Pump canopy beside the nearest road. |
| Ground cover | OSM `landcover` (z14) + 17 baked salt flats and playas | exact | Sand, rock, wetland, wood, scrub, grass, farmland, ice, salt, clay: plants, ground colour, tyre grip. |
| Water | OSM `water` polygons (sea, lakes, rivers, ponds) and `waterway` lines (rivers, canals, streams) | exact | Level from the DEM (lakes and big rivers are flat in it), sea at 0 m. Terrain carved under the water and lifted just above it at the shore (thin Keys islands stay dry). Retro tropical shader. Levels 0..3 of the quadtree; far away the baked lakes and sea. |

### Built-in (always available, everywhere else)

| Layer | Source | Resolution | Procedural on top |
|---|---|---|---|
| Relief | NOAA ETOPO2v2 | 2 arc-min (~3.7 km) | Ridged mountains, rolling hills, mesas/terraces in arid land, dunes, wheel-scale bumps. Amplitude follows the real local relief, so plains stay flat and mountains get rugged. |
| Climate / biome | Köppen-Geiger raster (kgcpy) | 1/36° (~3 km) | Biome groups, plus rules for the Great Plains prairie, Appalachian hardwoods, PNW rainforest, Sonoran saguaros, Mojave Joshua trees, Keys palms. Snow line and tree line from latitude and altitude. |
| Highways | Natural Earth 10m roads | 313,000 km of US Interstates, US and state routes | Bake step pulls each road sideways into valleys and passes (like a surveyor), adds switchbacks where the grade is too steep, then runtime splines, grade-limited profiles, cuts, fills, bridges. |
| Rivers, lakes, coast | Natural Earth 10m, ETOPO ocean mask | – | Carved channels, lake levels, sea level only where connected to the ocean (Death Valley stays dry at −86 m). |
| Towns | Natural Earth populated places (679 US) | – | Concrete buildings on a lot grid, street-aligned, towers in big city cores; gas stations; procedural hamlets every ~7 km cell along roads. |
| States | Natural Earth admin-1 | – | "Welcome to …" signs. |

Projection: spherical Lambert Conformal Conic (33°N/45°N), the standard US map projection; scale error < 2% across the lower 48.

## Architecture

```
data/            baked data: dem/layers/lines as lossless PNG + checksums, meta.json, atlas.jpg
js/core.js       world core, shared by workers and main thread (deterministic)
                 - projection, noise, raster sampling
                 - natural(x,y): real relief + procedural detail
                 - dense road/river splines, block-wise height profiles
                 - buildNode(level, ix, iy): terrain mesh, roads, bridges, water,
                   vegetation, buildings (level 0: walkable ground floors), wrecks, poles/wires
js/worker.js     builds quadtree nodes off the main thread
js/fetcher.js    live map data: downloads + caches tiles, decodes Terrarium PNGs and
                 Mapbox vector tiles into compact arrays for the cores; also renders the
                 zoomed-in road atlas tiles (hillshade + OSM water and roads)
js/inventory.js  inventory logic: grids, mount slots, stacks, weights, loot rolls (no DOM)
js/invui.js      the inventory screen (drag and drop, menus, search reveal)
js/truck.js      the player's truck: procedural model (body, chassis, modules, cab interior),
                 paint presets, animated parts (gauges, steering wheel, wipers, radio display)
js/main.js       renderer, atmosphere, LOD streaming, physics, survival, raiders,
                 audio, HUD, atlas, save
tools/           bake.py (data pipeline), headless test scripts
```

Key ideas:

- **Quadtree LOD.** Node sizes 256 m (level 0) to 32.8 km (level 7). A node splits when the player is within `size × lodk` of it. View radius 42–110 km by quality. Coarser nodes are shown until all finer children are ready (no holes). Skirts hide cracks.
- **Floating origin.** The scene re-centres every 2.5 km, so float32 precision holds anywhere on the continent. Shader noise uses a world offset modulo 8192 m, so textures stay continuous across re-centres.
- **Live tiles, deterministic nodes.** The fetcher worker decodes each tile once; the main thread installs it into its own core and every build worker in the same order. A node is queued until every tile it needs (`C.liveNeeds`) is loaded or has failed, so all cores build identical meshes. Failed tiles fall back to the baked data.
- **Physics on the rendered mesh.** Level-0 nodes return their height grid. The truck samples the same triangles that are drawn, plus the road profile for the paved surface and bridge decks.
- **Truck.** Raycast suspension (damper speed capped, so steps jolt but do not launch), Pacejka-style lateral grip with a gentle fall-off past the peak (slides stay slides), friction circle, traction control, handbrake, AWD 40/60, 6-speed auto, power mode (Q: 2.3× torque), surface grip with separate forward and sideways grip (asphalt, dirt, sand, snow, grass). Arcade stability in `Vehicle.stabilize()`: a slide limiter (~22° body slip, ~66° on the handbrake), gentle yaw help toward the steering, roll damping, and tyre forces applied low so the truck does not tip in corners. Roads that meet at grade blend their heights.
- **Truck model and cab.** `js/truck.js` builds a single-cab 4x4 pickup from three.js primitives inside the physics box. Static parts merge into one mesh per (module, material); modules (`bullbar`, `rack`, `rackCargo`, `lightbar`, `snorkel`, `rollbar`, `bedCargo`, `sliders`) switch with `setParts()`, paint (procedural rust, primer, scratches, mud from below, dust on top) with `setPaint()` and the presets in `PAINTS` (Settings → Truck paint). Working gauges, steering wheel, compass, mirror charm and antenna on springs, a zip-tied radio whose display follows the station, inventory you can see (cans, bottles, scrap, tapes, water level). The windshield shader carries dust (more off-road), rain drops, wiper-swept arcs and a crack that grows as the truck's condition drops. Cameras (C): chase, far chase, cab, hood, roadside. In the cab and hood views the truck is hidden from the world pass (layer `L_TRUCK`, still casting world shadows) and drawn in a second pass with a 2 cm near plane and its own small sun shadow that fades when terrain blocks the sun; a mask pass (`L_MASK`) keeps the cab out of the speed blur. The driver's head rides on a spring driven by the truck's acceleration, and engine and wind sounds are muffled inside.
- **Vegetation LOD.** Level-0 nodes hold each plant type twice over the same instance buffers: full meshes (with shadows) within 90–260 m of the camera by quality, ~3.5× lighter mid meshes beyond. Levels 1–2 use far meshes; level 3+ has none.
- **Atmosphere.** Sky and volumetric cumulus are ray-marched into a cubemap, one face per frame (`GL_CLOUDS`); the dome adds sun, moon and stars through the cloud transmittance, and the cube feeds the PMREM environment. Palette keyframes by sun height (`SKYK`: deep blue day, golden hour, furnace sunset, blood-red and violet dusk), weather by biome (`WODDS`: Pacific Northwest mist and rain, desert haze and dust, plains cumulus) with fog moods (`MOOD`: teal mist, amber haze), rain streaks, height fog with the sun glowing through it, day/night with real sun position for the latitude.
- **Post.** The scene renders into a half-float target with MSAA; one pass does light shafts, radial speed blur, ACES, saturation/vibrance, S-curve, split toning, vignette and dither (`postMat`, values set in `updateAtmosphere`). Very low skips it. Speed also widens the FOV, pulls the camera back, shakes it and draws wind streaks.

## Buildings

Every footprint (live OSM or a procedural town lot) is a plain concrete box of its real size. Near you (quadtree
level 0, `bldPlan()` / `bldEmit()` in `js/core.js`) it is a real building:

- **Ground floor you can walk into:** walls with window holes (some boarded), at least one door (two in big
  buildings) on the side where the ground is highest and no other building stands in the way, a concrete step
  where the floor is above the ground, floor slab, ceiling. Dim inside: take the flashlight (L on foot).
- **Upper floors are solid.** The shader (`GL_BLD` in `js/main.js`) paints their windows on the same columns as
  the real holes below: blacked out, boarded, shuttered or shattered, picked per window.
- **Roof:** gravel inside a small lip; sometimes broken AC units (some knocked over), vents, a roof-access hut.
- **Contents:** 0..4 crates and barrels on the ground floor; E opens them and you search them item by item (loot
  tables in `data/containers.json`). They replace the old "search the husk".
- **Look:** procedural board-formed concrete (joints, tie holes, rain streaks, grime), gravel roofs, moss by
  climate (none in deserts, most in the Pacific Northwest), old paint on the inner walls.
- **Physics:** the truck hits the whole box. On foot the ground floor has walls with door gaps, the floor slab and
  the ceiling (`roomAt()`, `collideFoot()`); containers are obstacles.

Further away the same boxes are instanced with the same shader (no interiors, windows painted on every floor).

## Inventory and items

Specification: `docs/INVENTORY.md` (with an implementation status at the end). Catalog: `data/items.json` (48 items:
grid size, stack, weight, mount tags, resources, food values, real size). Containers, loot tables and the start loadout:
`data/containers.json`. Logic: `js/inventory.js` (no DOM; `node test_inventory.mjs`). Screen: `js/invui.js`. Game
hooks (actions, looting, truck mounts, hotbar, saves): the INVENTORY AND ITEMS section of `js/main.js`.

Item models live in `models/items/<id>.glb` (format and size rules: `docs/INVENTORY.md` section 9; set `model` in
`data/items.json`). `js/itemmodels.js` loads them (three.js GLTFLoader, vendored) and draws the inventory icons from
them at start. Items without a model show as purple-black checker cubes at their real size (racked on the truck,
dropped, in hand) and a checker in the grids.

## Testing

- `node test_inventory.mjs` – inventory logic: grid packing, rotation, stacks, mount slots, weights, loot rolls, save/load.
- `node test_core.js` – builds nodes at known places and prints timings and counts, checks that the road surface under the wheels has no steps on grades, then runs offline checks of the live path with synthetic tiles (bridge across a tile cut, determinism, overpass physics, ground cover, water), and checks buildings (every room has a door that is a real gap, containers inside on the floor, triangle winding, determinism). Without Node, on macOS: `jsc test_core.js -- <dir with dem.bin layers.bin lines.bin>` (`jsc` lives in `/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/`).
- `python3 tools/handling.py [lon,lat] [tests]` – handling manoeuvres (spins, flips, handbrake, top speed, climbs). `python3 tools/ride.py "lon,lat;…"` – ride comfort on real roads.
- `python3 tools/cdp.py look <lon,lat> <out.png> [--sim s] [--cam c] [--hour h] [--clear 1] [--live 0|1] [--exact 1] [--view h,yaw,pitch] [--js code]` – screenshot after a scripted drive. Python standard library only, drives Chrome over the DevTools protocol (no Node needed). `--exact 1` drops the truck off-road at the exact point, `--view` flies a free camera h m above it (yaw in degrees from east, counter-clockwise; pitch negative = down), `--js` runs code (`D = window.__dl`) before the shot and prints its result. `CHROME_ARGS` passes extra flags, e.g. a host-resolver rule to test offline fallback. In a cloud sandbox: `CHROME=/opt/pw-browsers/chromium CHROME_ARGS="--no-sandbox --use-gl=swiftshader --enable-unsafe-swiftshader"`.
- `node tools/live_probe.js <lon,lat> [levels]` – builds nodes from the REAL live tiles in Node (no browser): downloads what `C.liveNeeds` asks for (cached in the temp folder), decodes vector tiles with `js/fetcher.js` itself and prints water levels, depths, plants, roads and build times per level.

`tools/` also has the original puppeteer-core scripts:

- `look.js <start|lon,lat> <out> <hour> <cam> <simSeconds>` – screenshot after a scripted drive.
- `phys.js`, `raid.js`, `ui.js` – physics, raider and UI checks.

`window.__dl` exposes `sim(seconds, controls)`, `snap()`, `startAt(x,y)` and more for scripted tests.

## Known limits (prototype)

- Built-in map: base relief is ~3.7 km and only major highways exist. Live mode fixes both where tiles load.
- Live water: where the DEM is not flat on a lake (e.g. Lake Powell side canyons, where it shows an older, lower lake), the water follows the DEM and slopes a little. Streams are carved on the terrain grid (6.4 m near you), so they look ~6 m wide. Far away (quadtree level 4+) the baked lakes and sea are shown.
- Live ground cover only near you (levels 0..2); far terrain colours come from the climate.
- Tunnels are driven over the top of the mountain (no terrain holes yet).
- Bridges longer than 1.2 km are elevated over water but otherwise follow the DEM away from their ends.
- Where some tiles failed to download, the baked map shows through with visible seams.
- Buildings: only the ground floor is open. OSM footprints that overlap put walls inside each other's rooms; a door more than 1.8 m above the slope outside cannot be climbed. Some shadow acne on inner walls at low sun.
- Dense forests reach ~1.5 M triangles on Medium (shadow pass included). On integrated GPUs use Low or Very low (no shadows, no post pass, smallest cloud cubemap). Resolution → Auto lowers the render scale (down to 60%) when the frame rate falls below ~42 fps.

See `CLAUDE.md` for the roadmap to full-resolution live data.
