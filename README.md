# SlopeWalk

Single-page web app for walking, driving and flying over LiDAR DEM slopes (geohazard inspection practice).

**Open it:** https://chromamaps.github.io/slopewalk/

- **Laptop (Chrome / Edge):** open a LiDAR GeoTIFF folder, load a KMZ of sites, click a site.
- **Phone:** tap **Open area file…** and pick a `.swarea` exported from a laptop (side panel → Area package → Export area).
- `?mobile=1` forces the phone layout; `?area=<url>` opens a hosted area file.

## Multiplayer relay

Rooms run on a Cloudflare Worker, `slope-walk-relay`, from the `relay/` folder. Cloudflare deploys it on every push to `main`, which drops anyone in an open room for a moment. Avoid pushing during a live session.

No LiDAR, KMZ or area files are stored in this repository — terrain only travels from the user's own machine at runtime.

Imagery © Esri, Maxar, Earthstar Geographics. Borders: Natural Earth (public domain). Libraries: three.js, Leaflet, geotiff.js, proj4js, JSZip (loaded from jsDelivr).
