# **Dustline: Inventory System & Item Catalog**

Dec 2, 2026 · Specification for Milestones 2 & 3

# **1\. Overview & Design Alignment**

This document specifies Dustline's spatial inventory architecture, vehicle storage layout, progressive looting flow, and v1 item catalog. It updates the Inventory and Items sections of the core Gameplay Design Document while staying aligned with Dustline's five pillars:

* **Menus that feel physical:** Resident Evil-style spatial grid packing turns every supply run into a tactile puzzle rather than an abstract list.  
* **The truck is your horse:** Bulk storage lives in the truck bed, while high-use gear mounts visually onto exterior racks so you see your loadout while driving.  
* **Quiet danger:** Escape from Tarkov-style delayed container searching keeps the world live and ties rummaging noise directly into indoor mutant wake checks.

# **2\. Spatial Grid Inventory Rules (RE-Style Tetris)**

Every container in the game (player backpack, glovebox, truck bed, lootable cabinets) is a 2D cell grid.

* **Item Footprint & Rotation:** Each item defines a width and height in grid cells (gridW × gridH). Pressing R while dragging an item rotates it 90 degrees.  
* **Placement Validation:** Hovering an item over a grid highlights valid cells in green and overlapping/out-of-bounds cells in red. Dropping an item onto an identical stackable item merges the stack up to maxStack (leftovers stay on the cursor).  
* **Stack Splitting & Quick Actions:** Shift-dragging splits a stack in half. Ctrl-clicking quick-transfers an item between the player's backpack and the currently open container or truck grid. Right-clicking opens a compact context menu (Use, Eat, Drink, Unpack, Equip, Drop).  
* **Resource Bars:** Items with internal quantities (jerry cans, water jugs, water bottles, flashlights, cameras, lighters, spray paint cans) display a small fill bar along the bottom edge of their grid icon.  
* **Proportions Scale:**  
  * **1×1:** Small pocket items, loose ammo, batteries, snacks, bandages, sponge, lighter.  
  * **1×2:** Handheld gear and standard cans (flashlight, water bottle, spray paint, camera, binoculars, wire brush, food cans, boxed ammo).  
  * **1×3:** Long hand tools (hatchet, crowbar).  
  * **2×2:** Compact bulk gear (toolkit, firewood bundle, bedroll, first aid kit, road atlas).  
  * **2×3:** Heavy liquid containers (20 L jerry can, 10 L water jug).  
  * **1×4 / 1×5:** Long guns (double-barrel shotgun, bolt-action rifle).  
  * **3×3:** Oversized vehicle parts (spare tyre).

# **3\. Player Inventory & Hotbar**

The player carries limited personal gear to encourage planning before stepping away from the truck.

* **Backpack Grid (6 × 5 \= 30 cells):** Primary personal storage.  
* **Dedicated Shoulder / Sling Slot (1 slot):** Holds one long gun (bolt-action rifle or double-barrel shotgun) outside the backpack grid so a primary weapon does not swallow backpack space while scavenging.  
* **Active Hands:** Displays whichever item is currently equipped from the hotbar or physically carried in-hand.  
* **Hotbar (Slots 1–5 — Pointer System):**  
  * While the inventory is open, dragging any usable item from the backpack onto a hotbar slot assigns a shortcut pointer to that item.  
  * Items remain physically inside the backpack grid; hotbar slots do not grant free extra storage.  
  * If a bound item is moved to the truck, dropped, or fully consumed, its hotbar bind clears automatically.  
  * Slot 1 can be bound directly to the Shoulder slot for quick weapon draw.  
* **Carrying & Weight Rules:**  
  * The player has no hard kg weight limit beyond backpack grid space.  
  * Carrying a full jerry can or water jug physically in-hand reduces walk speed by 30% and disables sprinting and shooting until placed down or stowed.

# **4\. Truck Storage Architecture**

Truck inventory is split into two access zones so players have convenient road-trip access in the cab while still stepping outside at stops for heavy gear and refueling.

## **In-Cab Access (Hotkey while seated, e.g., Tab)**

* **Glovebox (4 × 2 grid):** Small road essentials (snacks, batteries, lighter, sponge, bandages, camera, binoculars, cassettes).  
* **Passenger Seat (3 × 3 grid):** Quick-reach items (road atlas, camp thermos, water bottle, flashlight, extra ammo).  
* **Cab Gun Rack (2 dedicated long-gun slots):** Stores rifles or shotguns, visibly rendered through the rear cab window.

## **Exterior & Tailgate Access (Walk to tailgate or racks \+ Interact)**

* **Truck Bed (10 × 8 \= 80 cells):** Primary bulk grid for loot, food, scrap, paint cans, and tools. As total cells filled increase, generic crates and sacks dynamically appear in the bed.  
* **Specialized Exterior Mount Slots (Visible 3D Meshes on the Truck):**  
  * Left Side Rack (2 slots): Jerry cans or Water jugs.  
  * Right Side Rack (2 slots): Jerry cans or Water jugs.  
  * Roof Rack (4 slots): Firewood bundles, Toolkit, Bedroll, Spare tyre, or cargo crates.  
  * Exterior Tool Mounts (2 slots): Hatchet, Crowbar, or Wire brush.  
* **Quick Physical Interaction:** Looking directly at any item mounted on an exterior rack and pressing Interact pulls it straight into your hands (or backpack if it fits) without opening the UI—ideal for grabbing a jerry can and walking straight to the filler cap.

## **Cargo Weight & Driving Physics**

* Every item defines a weight in kg. Liquid containers compute dynamic weight (empty container weight \+ current fuel or water weight).  
* Total cargo weight across the cab, bed, and racks adds to truck mass. At a heavy load (\~300 kg), acceleration slows, braking distance lengthens, and cruise fuel consumption increases by roughly 15%.

# **5\. Progressive Looting System (Tarkov-Style)**

All loot containers (floor clutter, crates, cabinets, lockers, vehicle wrecks) use a real-time delayed search mechanic.

* **No Locked Doors or Crates in v1:** Every container and doorway can be opened directly without keys or forced-entry tools.  
* **Sequential Item Reveal:**  
  * Interacting with a container immediately opens its grid, showing undiscovered items as greyed-out silhouettes with a search spinner.  
  * Items reveal one at a time every 0.8 to 1.5 seconds (larger items take longer to identify).  
  * Players can grab or transfer already-revealed items immediately without waiting for remaining slots to finish searching.  
* **Live World & Mutant Noise Tie-In:**  
  * The game does not pause while looting. Pressing any movement key (WASD) or Esc cancels the search immediately.  
  * Active searching plays a soft rummaging sound loop that triggers the 5 m indoor mutant wake radius (50% wake roll per noise event), forcing tense decisions in dark buildings.  
* **Persistence:** Searched and partially looted container states save per building ID. Looted containers remain visibly open.

# **6\. Truck Care, Customization & Utility Systems**

## **3-Layer Truck Surface System (Grime, Rust, Paint)**

Each swappable exterior panel (hood, doors, bed sides, bumpers, cab roof) stores three material parameters: grime (0–1), rust (0–1), and paintId.

* **Sponge (Grime Removal):** Grime accumulates slowly with distance driven (faster off-road and in rain). Grime on the windshield obscures vision, and grime on the headlights reduces effective beam range. Equipping the sponge and holding Interact on dirty surfaces wipes grime away; pairing it with water cleans faster.  
* **Wire Brush (Rust & Paint Stripping):** Salvaged or weathered panels carry rust. Holding Interact with the wire brush scrubs rust down to clean metal. Continuing to scrub a painted panel strips the paint back to bare metal so a new coat can be applied cleanly.  
* **Spray Paint Cans (6 Base Colors in v1):** Red, White, Black, Blue, Yellow, and Olive Green. Each can holds enough paint for 1 to 2 body panels.  
* **Future Livery Combinations (Post-v1 Hook):** Keep paint definitions data-driven with a reserved liveryRecipes table so future updates can allow combining two base paint cans into custom liveries (such as Red \+ White for Racing Stripes or Black \+ Yellow for Hazard Stripes) without rewriting the truck material system.

## **Fuel Siphoning**

* Siphoning requires only an empty or partially full Jerry Can (no separate siphon hose item).  
* Approach a roadside wreck or raider vehicle's fuel cap with a jerry can equipped and hold Interact to siphon available fuel directly into the can.

## **Camera & Photography**

* Powered by standard Batteries (shared with the flashlight; no separate film rolls in v1).  
* Aiming and clicking captures an in-game photo with a shutter audio/visual cue and automatically exports a clean screenshot (HUD hidden) to a local folder (e.g., Documents/Dustline/Photos/).

## **Binoculars**

* Hold Right-Click while equipped for magnified scouting. Useful for checking raider checkpoints (visible from 300 m), spotting bridge ambushes, or surveying towns before driving in.  
* Affected by breathing sway that increases when fatigued, hungry, or injured.

# **7\. Complete Item Catalog (v1)**

## **Weapons & Ammo**

| Item | Grid | Stack | Weight (kg) | Mount / Special Slot | Notes & Behavior |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Bolt-action rifle | 1×5 | 1 | 4.0 | Shoulder, Cab gun rack | .30-06, 5-round mag, 70 body / headshot kill, 0.9 s cycle, 3 s reload, 60 m noise |
| Double-barrel shotgun | 1×4 | 1 | 3.2 | Shoulder, Cab gun rack | 12-gauge, 2 shells, 9×12 pellets, 2.5 s reload, usable one-handed from cab window |
| .30-06 rounds (loose) | 1×1 | 20 | 0.03 ea | Glovebox, Pack | Rifle ammunition |
| 12-gauge shells (loose) | 1×1 | 20 | 0.05 ea | Glovebox, Pack | Shotgun ammunition |
| Ammo box (.30-06) | 1×2 | 1 | 1.2 | Bed, Pack | Sealed loot box; right-click Unpack yields 40 loose .30-06 rounds |
| Ammo box (12-gauge) | 1×2 | 1 | 1.6 | Bed, Pack | Sealed loot box; right-click Unpack yields 30 loose 12-gauge shells |
| Rifle scope (rare) | 1×2 | 1 | 0.5 | Glovebox, Pack | Attachable optics upgrade for the bolt-action rifle |

## **Truck Care & Customization**

| Item | Grid | Stack | Weight (kg) | Mount / Special Slot | Notes & Behavior |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Toolkit | 2×2 | 1 | 4.5 | Roof rack, Bed | Required at the hood to repair truck Structure; not consumed on use |
| Scrap metal | 2×1 | 3 | 2.0 ea | Bed, Pack | Consumed during repair (+20 Structure per piece) |
| Jerry can (20 L) | 2×3 | 1 | 2.5 empty / 18.0 full | Left/Right side racks | Refuels truck at filler cap; refills at pumps/barrels; siphons fuel directly from wrecks |
| Wire brush | 1×2 | 1 | 0.4 | Tool mount, Glovebox | Removes rust from vehicle panels; strips existing paint down to bare metal |
| Sponge | 1×1 | 1 | 0.1 | Glovebox, Pack | Removes accumulated grime from body panels, windshield, and headlights |
| Spray paint — Red | 1×2 | 1 | 0.5 | Bed, Pack | Base paint color; covers 1–2 panels (future livery recipe ingredient) |
| Spray paint — White | 1×2 | 1 | 0.5 | Bed, Pack | Base paint color; covers 1–2 panels (future livery recipe ingredient) |
| Spray paint — Black | 1×2 | 1 | 0.5 | Bed, Pack | Base paint color; covers 1–2 panels (future livery recipe ingredient) |
| Spray paint — Blue | 1×2 | 1 | 0.5 | Bed, Pack | Base paint color; covers 1–2 panels (future livery recipe ingredient) |
| Spray paint — Yellow | 1×2 | 1 | 0.5 | Bed, Pack | Base paint color; covers 1–2 panels (future livery recipe ingredient) |
| Spray paint — Olive Green | 1×2 | 1 | 0.5 | Bed, Pack | Base paint color; covers 1–2 panels (future livery recipe ingredient) |
| Duct tape | 1×1 | 2 | 0.3 | Glovebox, Pack | Emergency field patch (+10 Structure without a toolkit; single-use) |
| Spare tyre | 3×3 | 1 | 16.0 | Roof rack | Visual exterior mount in v1; reserved for future tyre puncture mechanic |

## **Exploration, Stealth & Utility Tools**

| Item | Grid | Stack | Weight (kg) | Mount / Special Slot | Notes & Behavior |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Hatchet | 1×3 | 1 | 1.4 | Tool mount, Pack | Chops trees into firewood (2–8 hits); weak emergency melee weapon |
| Crowbar | 1×3 | 1 | 2.0 | Tool mount, Pack | Sturdy melee weapon for close-quarters defense (no locked crates in v1) |
| Flashlight | 1×2 | 1 | 0.4 | Glovebox, Pack | Illuminates dark interiors (\~2 game h per battery); attracts night-roaming mutants |
| Batteries | 1×1 | 4 | 0.1 ea | Glovebox, Pack | Powers both the Flashlight and the Camera |
| Lighter | 1×1 | 1 | 0.05 | Glovebox, Pack | Lights campfires; has internal fuel meter |
| Lighter fluid | 1×1 | 2 | 0.2 | Glovebox, Pack | Refills lighter fuel |
| Binoculars | 1×2 | 1 | 0.8 | Glovebox, Passenger seat | Long-range scouting zoom for checkpoints, ambushes, and towns |
| Camera | 1×2 | 1 | 0.6 | Glovebox, Passenger seat | Battery-powered; snaps photos and auto-exports clean screenshots to disk |
| Road flare | 1×1 | 3 | 0.2 ea | Glovebox, Pack | Toss to distract/lure night mutants away from doors or temporarily light a dark room |
| Road atlas | 2×2 | 1 | 0.5 | Passenger seat, Pack | Physical highway map of the 1:1 US for route planning and hazard notes |
| Cassette tape | 1×1 | 1 | 0.1 | Glovebox, Pack | Collectible music or audio logs playable in the cab stereo |

## **Camp & Survival Gear**

| Item | Grid | Stack | Weight (kg) | Mount / Special Slot | Notes & Behavior |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Bedroll | 2×2 | 1 | 2.0 | Roof rack, Pack | Lay beside a lit campfire to sleep for 100% Rest recovery |
| Firewood bundle | 2×2 | 2 | 3.0 ea | Roof rack, Bed | Contains 4 logs (1 game hour of campfire burn per log; fire holds up to 8 logs) |
| Water jug (10 L) | 2×3 | 1 | 1.0 empty / 11.0 full | Left/Right side racks | Bulk camp water storage; boil near campfire to purify rainwater/river water; refills bottles |
| Water bottle | 1×2 | 2 | 0.8 full | Glovebox, Passenger seat | \+30 Thirst; refillable from water jug or boiled natural water |
| Camp thermos | 1×2 | 1 | 0.6 | Passenger seat, Glovebox | Holds brewed camp coffee to delay fatigue buildup once per day |

## **Food & Drink**

| Item | Grid | Stack | Weight (kg) | Cookable? | Cold / Cooked Effects & Notes |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Granola bar | 1×1 | 4 | 0.1 | No | \+8 Hunger; fast zero-prep road snack |
| Crackers | 1×1 | 3 | 0.2 | No | \+8 Hunger, −5 Thirst |
| Canned tuna | 1×1 | 3 | 0.25 | Yes | Cold: \+12 Hunger, −2 Thirst / Cooked: \+24 Hunger, −2 Thirst, \+3 Health (compact space-saver) |
| Canned beans | 1×2 | 2 | 0.45 | Yes | Cold: \+15 Hunger / Cooked: \+30 Hunger, \+3 Health (Chili ingredient) |
| Canned vegetables | 1×2 | 2 | 0.4 | Yes | Cold: \+10 Hunger, \+5 Thirst / Cooked: \+20 Hunger, \+10 Thirst, \+3 Health (Stew / Hobo soup ingredient) |
| Canned lunch meat | 1×2 | 2 | 0.4 | Yes | Cold: \+15 Hunger, −5 Thirst / Cooked: \+30 Hunger, −5 Thirst, \+5 Health (Chili / Stew ingredient) |
| Canned soup | 1×2 | 2 | 0.45 | Yes | Cold: \+10 Hunger, \+10 Thirst / Cooked: \+20 Hunger, \+20 Thirst, \+5 Health (Hobo soup ingredient) |
| Canned peaches | 1×2 | 2 | 0.45 | No | Cold: \+10 Hunger, \+10 Thirst (eat cold only) |
| Instant coffee tin | 1×1 | 1 | 0.25 | Brew at fire | 5 servings; combine with water at campfire to fill Camp thermos (pauses fatigue for 2 game hours) |

### **Campfire Meal Combinations (Two Cans on the Grate)**

| Meal | Recipe | Effect |
| :---- | :---- | :---- |
| Chili | Canned beans \+ Canned lunch meat | \+60 Hunger, \+10 Health, Warm bonus (+10% Rest from sleep) |
| Stew | Canned vegetables \+ Canned lunch meat | \+50 Hunger, \+15 Thirst, \+10 Health |
| Hobo soup | Canned soup \+ Canned vegetables | \+40 Hunger, \+35 Thirst, \+5 Health |

*Note: Cooking any other pair of cookable cans yields the sum of both cooked values with no extra bonus. Leaving food on the grate past 90 real seconds burns it to half value.*

## **Medical**

| Item | Grid | Stack | Weight (kg) | Mount / Special Slot | Notes & Behavior |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Bandage | 1×1 | 3 | 0.1 | Glovebox, Pack | \+15 Health over 5 s; stops bleeding |
| Painkillers | 1×1 | 2 | 0.1 | Glovebox, Pack | \+10 Health; pauses fatigue effects for 1 game hour |
| First aid kit | 2×2 | 1 | 1.0 | Bed, Pack | \+50 Health over 10 s |

# **8\. Recommended Data Schema (Implementation Notes)**

To keep Milestone 2 & 3 clean and easy to tune, define all items in a single data file (e.g., items.json) and container specs in containers.json:

* **Item definition fields:** `id`, `name`, `category`, `gridW`, `gridH`, `maxStack`, `weightKg`, `mountTags` (array of allowed special slots such as `"side_rack"`, `"roof_rack"`, `"tool_mount"`, `"gun_rack"`, `"shoulder"`), `searchTimeSec` (0.8 to 1.5), `resource` (optional object with `type`, `max`, `weightPerUnitKg`), `consumables` (`hunger`, `thirst`, `health`, `cookable`, `cookedMultiplier`), and `paintColor` (optional hex/material ID for spray cans).  
* **Container instance fields:** `containerId`, `gridW`, `gridH`, `cells` (2D occupancy matrix referencing item instance IDs), `items` (array of placed item instances with `instanceId`, `itemId`, `x`, `y`, `rotated`, `stackCount`, `currentResource`, `discovered` boolean).  
* **Special Mount Slots:** Modeled as single-item slots with an `allowedTag` filter and a bound 3D mesh socket transform on the truck prefab so equipping or unequipping automatically toggles the physical mesh.

# **9\. 3D Item Model & Asset Specifications**

## **Format & Loader**

* **File format:** glTF binary (.glb), one item per file, with all textures embedded. Blender, Blockbench, and most 3D tools export this format directly.  
* **Runtime loader:** Add three.js's built-in GLTFLoader (matching the r170 version) to js/ to preserve the "no build step" rule.  
* **Compression:** Do not use Draco or meshopt compression. Each requires an extra decoder library, and small low-poly items gain almost nothing from it.

## **Size & Orientation**

* **Real-world scale (metres):** Model items at real physical dimensions (for example, a jerry can at roughly 0.35 × 0.17 × 0.47 m, a water bottle at roughly 0.25 m tall). Items are placed on floors and shelves at their imported scale, so do not scale them up for visibility.  
* **Axis orientation:** Y up, front facing \+Z (the glTF standard; Blender's glTF exporter converts automatically from Z-up).  
* **Origin point:** Bottom centre of the mesh, so every item sits flush on a surface at height 0 with no vertical offset adjustments.  
* **Optional grip point:** For items that can be held (such as a flashlight or crowbar), include an empty node named grip positioned where the hand holds the item.

## **Style & Budget**

To match the low-poly aesthetic of the trees, truck, and buildings:

* **Triangle budget:** Roughly 50–500 triangles for small items; up to roughly 1,500 triangles for large items (such as a generator or an engine block).  
* **Shading & edges:** Flat shading or hard edges only; avoid a smoothed high-poly look.  
* **Materials:** 1 material per item (at most 2). Use standard PBR (base colour, roughness, metalness) so items receive the same lighting and shadows as the rest of the world.  
* **Textures:** Optional—plain material colours are fine. If textures are used, keep them at 256 px or smaller, store base colour in sRGB, and do not use normal maps. A shared small colour palette texture works well to keep items visually consistent.  
* **Transparency & emissive:** Avoid transparency and emissive materials unless the item truly requires them (such as a glass bottle or a glowing lamp), as transparent objects cost more to render and sort poorly.

## **Naming Conventions**

* **File path:** models/items/\<id\>.glb, where \<id\> is snake\_case and matches the item's inventory id (for example: jerry\_can.glb, water\_bottle.glb, scrap\_metal.glb, cassette\_tape.glb).  
* **Internal hierarchy:** Name the root node identically to \<id\>. Keep one merged mesh by default; only separate and name sub-parts (such as lid, cap, handle) if they need to animate or move later.
---

# **Implementation status (Dec 2026)**

*Added by the coding agent; the specification above is unchanged.*

**In the game now**

* **Data:** all v1 items in `data/items.json` with the schema fields of section 8, plus `size` (real size in metres: the
  placeholder cube now, a check for the model later), `model` (null until a `.glb` exists), `use` (what Use does today)
  and `needs` (the game system an item waits for). `data/containers.json`: player and truck grids, mount slots, loot
  tables per container kind, and the new-game loadout.
* **Spatial grids (section 2):** `js/inventory.js` (logic, tested by `test_inventory.mjs`) and `js/invui.js` (screen):
  footprints, R rotates while dragging, green/red placement cells, merge on drop up to `maxStack` (rest stays on the
  cursor), Shift-drag splits, Ctrl-click quick-transfers, right-click menu, fill bars for resources.
* **Player (section 3):** backpack 6×5, shoulder slot, hotbar 1–5 as pointers (they clear when the item leaves your gear),
  active hands (the item shows in first person). A full jerry can or water jug in hand: 30% slower, no running.
* **Truck (section 4):** Tab in the cab: glovebox 4×2, passenger seat 3×3, gun rack (2). Tab next to the truck: bed 10×8,
  left and right side racks (2 + 2), roof rack (4), tool mounts (2). Racked items show on the truck. Cargo weight adds to
  the truck's mass and up to +15% fuel use at 300 kg.
* **Looting (section 5):** crates and barrels in buildings, wrecks and raider buggies open a grid; items are revealed one
  at a time (their `searchTimeSec`), revealed items can be taken at once, moving (WASD) or Esc stops the search, and
  every container keeps its state in the save. Loot is rolled from the container's position, so it is the same each time.
* **Controls (Dec 2026 rework):** E opens the inventory (Tab too); drag an item out of the panels to drop it. On foot,
  a small dot marks the middle of the screen and right-click (held, with a progress bar) does what fits the target and
  the item in hand: open crates, barrels, wrecks and raider buggies; pick up dropped items; collect water at lakes and
  rivers; jerry can in hand: fill it at a pump (each pump holds 25-60 L), siphon a wreck, pour it into the truck (while
  you look at the truck); wrench in hand, looking at the truck: repair with scrap from your backpack (+20 each); duct
  tape in hand: +10; food, water bottles and medical items in hand: eat, drink, use. Nothing in the world works from
  the cab. F, B and V are gone. Fuel and Truck meters show in the cab; outside only while you look at the truck with a
  jerry can (fuel) or a wrench (structure, with your scrap count).
* **Truck doors (Dec 2026):** the truck's storage opens through its doors: right-click a door or the tailgate to open
  or close it at once (a ring around the dot shows what you can use; doors, the tailgate and containers open on the
  click, with no bar; an open door or tailgate can also be clicked on its own panel, inside face included). E at an open door shows the cab storage, E at the open
  tailgate the bed and racks; the truck's grids also count as "in reach" only there (pick-ups, the jug). X at the open
  driver's door gets in, and the view glides into the seat; getting out, it glides back out through the door. In the driver's seat (first person) you can open and close the doors by looking at them.
  The doors close by themselves when the truck drives off.
* **Food and health (light):** Food (two game days from full to empty) and Health (shown below 100). Food items apply
  their `consumables.cold` values (hunger, thirst, health); medical items add `health`. Health only drops while food or
  water is empty, never below 10, and comes back when both are above 40.
* **Other uses wired to today's game:** flashlight (L on foot; ~2 game hours per set of batteries), batteries, ammo boxes
  (Unpack), road atlas (opens the map), cassettes (each adds a radio station), the water jug (fills bottles).
* **Placeholders:** items without a model are purple-black checker cubes at their real size: on the truck racks, dropped
  on the ground and in hand. In the grids, the checker pattern stands in for the icon.

**Waiting for other systems** (items exist, can be found, carried and stored; Use is shown greyed out with the reason)

* Rest and fatigue: coffee, thermos, bedroll. Cooking (the cooked food values wait for campfires).
* Weapons and mutants: rifle, shotgun, ammo, scope, crowbar and hatchet as weapons, road flares, the indoor wake roll
  for search noise (and the rummaging sound).
* Campfires and cooking (lighter, lighter fluid, firewood, recipes), truck grime / rust / paint (sponge, wire brush,
  spray paint), photo mode (camera), binoculars, tyre punctures (spare tyre), chopping trees (hatchet), bigger repairs
  (toolkit).
* Quick physical grab from the exterior racks (right-click while looking at a racked item), the generic crates that
  fill the bed as it fills, and looted containers that stay visibly open.

**Models (Dec 2026):** bandage, granola bar, jerry can and scrap metal are in `models/items/` and set in
`data/items.json`; `js/itemmodels.js` loads them (three.js GLTFLoader r170, vendored in `js/`) and renders the grid
icons. The water bottle and the new wrench are listed in `models/items/index.json`, but their `.glb` files are not in
the repo yet: they stay checker cubes until the files are added and `model` is set.
