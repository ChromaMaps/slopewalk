# Reviewing SlopeWalk in sections

A review covers one section and one question, for example "Review section 2 for speed" or "Review section 1 for bugs". Read the files of that section, and others only where the code leads there.

- **A change:** review the changed code. Run the unit tests and the browser checks of the sections it touches, then push as `AGENTS.md` says. Do not run the full set and wait for it.
- **After a push to `main`:** GitHub runs every check and compares the speed (`.github/workflows/tests.yml`).
- **A red run:** read the failed check in the run, repeat it with `SW_ONLY`, find the cause, and add a check if none covers it. "Passed only on the second try" can be a slow machine or a real fault that shows now and then.
- **The whole tool:** only before an important day, one section after another.

Checks of one section: `SW_SECTION=1 node tests/browser/smoke.mjs`. A new check needs a line in `tests/browser/sections.mjs`, and a new file needs a place below. The unit tests say so when one is missing.

## 1. Layers and files
Panel, table, sync, import, export, PDF.
`app/layers.js` `app/attr.js` `app/sync.js` `app/package.js` `app/mapmaker.js` `mapmaker-core.js` `app/sites-3d.js` `sites.js` `site-file.js` `site-file-worker.js` `site-geom.js` `site-pick.js` `own-data.js` `table.js` `read-text.js` `vector-files.js` `kml-worker.js` `zip.js` `convert.js` `export-core.js` `export-run.js` `export-worker.js` `package-core.js` `package-worker.js` `geopdf.js` `jpeg-worker.js` `tiff-raster.js`

## 2. LiDAR and 3D ground
Loading, streaming, ground colours, change detection.
`app/tiles.js` `app/load-terrain.js` `app/terrain-mesh.js` `app/change.js` `app/imagery.js` `app/autoload.js` `stream.js` `stream-worker.js` `mesh-worker.js` `decode-worker.js` `dem-ascii.js` `cog-lite.js` `read-range.js` `tiff-worker.js` `overview-worker.js` `hrdem.js` `chg2d.js` `tri-worker.js`

## 3. 2D map
Basemaps, LiDAR map, public maps, measuring, drawing.
`app/map.js` `app/map2d.js` `app/shapes.js` `shape-ops.js` `lidar2d.js` `lidar2d-tools.js` `lidar2d-hi.js` `public-lidar2d.js` `pub-lidar-worker.js` `map-smooth.js` `swipe.js` `ab-infra.js` `pipe-tiles.js` `pipe-worker.js`

## 4. Moving around
Walk, truck, helicopter, controller, phone, weather, top bar and start-up.
`app/core.js` `app/view.js` `app/loop.js` `app/theme.js` `app/motion.js` `app/start.js` `app/layout.js` `app/controls-ui.js` `app/gamepad-touch.js` `app/truck.js` `app/tow-crew.js` `app/heli.js` `app/sim.js` `sim-core.js` `app/sky.js` `app/water.js` `app/weather.js` `app/tape-walks.js` `patrol.js` `crew.js` `crew-vox.js` `crew-actors.js` `crew-ground.js` `crew-heli.js` `pov.js` `pov-headtrack.js` `pov-mirrors.js` `pov-sling.js` `pov-radio.js` `swim.js`

## 5. Multiplayer, photos and instruments
`app/multiplayer.js` `app/area-package.js` `app/honk.js` `app/photos.js` `marks.js` `mark-editor.js` `app/figure.js` `figure-core.js` `figure-geom.js` `figure-page.js` `figure-pptx.js` `figure-section.js` `figure-pipe.js` `app/pins.js` `app/instruments.js`
