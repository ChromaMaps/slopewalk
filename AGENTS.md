# For assistants

Before starting, read `HANDOFF.md` and issue 6 in the private repository [ChromaMaps/command-center](https://github.com/ChromaMaps/command-center). They hold the owner's decisions, the unfinished work and the rules for going live. If you cannot open them, tell the owner before changing anything.

- **Small fix that passes the tests:** push to `main`, then tell the owner.
- **Anything that changes how the app looks or works:** show the owner first.
- **Deleting, privacy, accounts, access, costs, signing or releases:** always ask.

When you finish, update the command center as `HANDOFF.md` describes. Never commit client names, client data, passwords or personal paths.

## This app

- Tests: `node --test tests/*.test.mjs`, and the browser tests in `tests/browser/README.md`.
- Review in sections: `REVIEW.md` lists the five sections with their files. Before a push, run the unit tests and the browser checks of the sections you touched. After it, GitHub runs all checks and compares the speed.
- Every push to `main` redeploys the multiplayer relay and briefly drops open rooms. Do not push during a live session.

## Where the code is

`index.html` holds the page markup and the import map. The app is in `src/app`, one file per feature. Read only the files a task needs.

| To work on | Open |
| --- | --- |
| Shared state, scene, helpers | `core.js` |
| LiDAR folders, survey years | `tiles.js` |
| Loading an area, tile cache | `load-terrain.js` |
| Ground colours, drainage, mesh | `terrain-mesh.js` |
| Change detection | `change.js` |
| Sites from KMZ and CSV | `sites-3d.js`, `../sites.js` |
| Map, basemaps, Go to | `map.js`, `imagery.js` |
| Camera, modes, picking | `view.js`, `loop.js` |
| Truck, Argo, trailer, crew | `truck.js`, `tow-crew.js`, `../crew.js` |
| Helicopter and patrol | `heli.js` |
| Next area while moving | `autoload.js` |
| Controller, phone, key settings | `gamepad-touch.js`, `controls-ui.js` |
| Rooms | `multiplayer.js`, `area-package.js`, `honk.js` |
| Day and night, water, rain, snow | `sky.js`, `water.js`, `weather.js` |
| Top bar and its panels | `layout.js` |
| Layers panel on the left | `layers.js` (phones: `layout.js`) |
| Attribute table of a sites layer | `attr.js` |
| Two-way sync with a CSV or Excel file | `sync.js`, `../site-file.js` |
| Draw, split, combine, crop on the 2D map | `shapes.js`, `../shape-ops.js` |
| One-file packages (.slopewalk) | `package.js`, `../package-core.js`, `../package-worker.js` |
| Georeferenced PDF | `mapmaker.js`, `../geopdf.js` |
| Marks on a photo: drawing them, the window | `../marks.js`, `../mark-editor.js` (opened by `photos.js`) |
| Figures from the 3D view or the 2D map, their list, and the page with a title block | `figure.js`, `../figure-core.js`, `../figure-geom.js`, `../figure-page.js` |
| A section as a figure, from the profile tool | `../figure-section.js`; along a pipe, from a 3D centreline and a depth of cover survey: `../figure-pipe.js` |
| Figures in a PowerPoint template | `../figure-pptx.js` |
| Pins, photos, tape, walks, instruments | `pins.js`, `photos.js`, `tape-walks.js`, `instruments.js` |
| 2D map | `map2d.js` |
| Field work animations | `sim.js` |
| Start-up and wiring | `start.js` |

Rules for `src/app`:

- After changing a file there, run `node tools/stamp.mjs`. It updates that file's version in `index.html`, so browsers do not run an old copy.
- The files start in the order of the import map. Each file's first import is the file before it, which keeps that order. A new file needs a line in the import map and its place in the chain.
- An imported name is read-only. To change a value that another file owns, use its setter, such as `set_loading(true)`.
- `tests/app-files.test.mjs` checks all of this.
