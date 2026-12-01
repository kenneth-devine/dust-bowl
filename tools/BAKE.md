# Rebuilding data/

1. Get ETOPO2v2g_f4_LSB.flt (NOAA ETOPO2v2, also in github.com/hperantunes/ETOPO2v2gParser Data/) into tools/raw/.
2. Natural Earth 10m GeoJSON into tools/raw/: ne_10m_roads, ne_10m_populated_places_simple, ne_10m_lakes,
   ne_10m_rivers_lake_centerlines, ne_10m_rivers_north_america, ne_10m_admin_1_states_provinces
   (github.com/nvkelso/natural-earth-vector/tree/master/geojson).
3. `pip download kgcpy --no-deps` and unzip into tools/kg/ (Koppen-Geiger raster).
4. From tools/: `python3 bake.py ../data` (needs numpy, scipy, pillow). Then convert atlas.png to atlas.jpg.
5. `python3 pack_png.py ../data` packs dem/layers/lines .bin into lossless PNGs (+ pack.json checksums). The game loads the PNGs; you can delete the .bin files.
