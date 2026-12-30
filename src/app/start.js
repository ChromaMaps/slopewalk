import 'sw/motion';   // keeps the start-up order: this file runs right after motion.js
import * as THREE from 'three';
import { CREW } from '../crew.js';
import { createPOV } from '../pov.js?v=2';
import { $, Q, JUMP, defineEPSG, WORK_EPSG, busy, tick, toast, esc, renderer, scene, camera, orbit, kick, T, mesh, mode, vex } from 'sw/core';
import { INDEX, indexEntries, EPOCHS, tilesIn } from 'sw/tiles';
import { readTileWindow, loadArea, set_loadArea, heightAt } from 'sw/load-terrain';
import { SUN, contourGroup, buildContours, disposeMesh, buildMeshAsync } from 'sw/terrain-mesh';
import { CHG, applyColour, renderInfo } from 'sw/change';
import { SITES, loadKmz, goSite, clearOverlay, buildOverlay } from 'sw/sites-3d';
import { ll, map, miniFit, toggleBig, parseGo, MAP_TOOL, siteLabelsActive, setSiteLabelsOn } from 'sw/map';
import { imgTex, set_imgTex, set_imgFor, set_imgPending } from 'sw/imagery';
import { setMode, keys, pick } from 'sw/view';
import { ME, saveMe, TRK, driveKind, truck, truckGroup, truckModel, groundY, spawnTruck, stepTruck, DCAM } from 'sw/truck';
import { HELI, heli, heliGroup, heliModel, nearestGround, stepHeli, wrapPI, HCAM } from 'sw/heli';
import { STREAM } from 'sw/autoload';
import { TP } from 'sw/gamepad-touch';
import { AREA } from 'sw/area-package';
import { HONK } from 'sw/honk';
import { MP } from 'sw/multiplayer';
import { WATER } from 'sw/water';
import { SNOW } from 'sw/weather';
import { RENDER_BUDGET } from 'sw/loop';
import { LAYOUT } from 'sw/layout';
import { TOW, MYCREW } from 'sw/tow-crew';
import { PINS } from 'sw/pins';
import { PHOTOS } from 'sw/photos';
import { FIGURE } from 'sw/figure';
import { TAPE, WALKS } from 'sw/tape-walks';
import { INSTR } from 'sw/instruments';
import { MAP2D } from 'sw/map2d';
import { SIM } from 'sw/sim';
import { PUB_LIDAR, AB_INFRA, LMAP, PROF2D, BOX2D, MEAS2D, SITES_UI } from 'sw/controls-ui';

// ======================================================================
//  START: the intro plays while your tiles index ("rooting" → "rooted"); START flies you into a random area:
//  the helicopter lifts, the camera rides behind it, then eases into the cockpit.
// ======================================================================
const START = (() => {
  // no start screen: the tool opens on the full map (Load LiDAR is in the bar); the first area you load, you start
  // walking from its middle (nearest real ground for corridors)
  let rejoin = false; try { rejoin = !!sessionStorage.getItem('sw.mproom'); } catch (e) {}
  if (Q.get('room') || Q.get('area') || rejoin) return { open: false, leave() {} };
  let walkNext = true;
  if (Q.get('nostart') !== '1') setTimeout(() => { toggleBig(true); setTimeout(() => { map.invalidateSize(); miniFit(); }, 120); }, 250);
  const la0 = loadArea;
  set_loadArea(async (...args) => {
    const r = await la0(...args);
    if (walkNext && T) {
      walkNext = false;
      if (!document.body.classList.contains('lidarMap')) {
        const q = nearestGround(((T.x0 + T.x1) / 2) - T.cx, T.cy - (T.y0 + T.y1) / 2);
        if (q) { toggleBig(false); setMode('walk', new THREE.Vector3(q[0], 0, q[1])); }
      }
    }
    return r;
  });
  return { open: false, leave() {} };
})();

// POV & Vehicle Cockpit Systems (HEADTRACK, MIRRORS, SLING, RADIO) -> src/pov.js
var { HEADTRACK, MIRRORS, SLING, RADIO } = createPOV({
  $, scene, camera, renderer, DCAM, HCAM, ME, saveMe, keys, kick, toast,
  groundY, wrapPI, truckGroup, heliGroup,
  getT: () => T, getMode: () => mode, getVex: () => vex, getDriveKind: () => driveKind,
  getTruck: () => truck, getTruckModel: () => truckModel,
  getHeli: () => heli, getHeliModel: () => heliModel,
  getSiteLL: () => T ? ll(T.cx, T.cy) : null,
});

// ---------- graphics reset ----------
// Browsers can drop the WebGL context (phone in the background, sleep, driver restart). three.js uploads again
// whatever still has its CPU copy. Terrain, imagery, contours, overlays and water released theirs, so build them again.
renderer.domElement.addEventListener('webglcontextlost', () => {
  toast('The browser paused the 3D graphics. Reload the page if the view stays blank.', 6000);
});
renderer.domElement.addEventListener('webglcontextrestored', async () => {
  const t = T, hadMesh = !!mesh;
  disposeMesh();
  for (const o of [...contourGroup.children]) { contourGroup.remove(o); o.geometry.dispose(); o.material.dispose(); }
  clearOverlay(); WATER.clear(); MIRRORS?.reset?.();
  if (imgTex) imgTex.dispose();
  set_imgTex(set_imgFor(set_imgPending(null)));
  if (!t) { kick(); return; }
  t.imgMeta = null;
  STREAM.onTerrainLoaded();
  buildOverlay();
  if (hadMesh) await buildMeshAsync();
  if (T !== t) return;
  await buildContours(); WATER.refresh(); AB_INFRA.onCoverage(); renderInfo(); kick();
});
// Convert & export: LiDAR and sites to other formats and coordinate systems -> src/convert.js (lazy-loaded on first use)
let _conv = null, _convP = null;
const loadConv = () => _convP ||= import('../convert.js?v=6').then(({ createConverter }) => _conv = createConverter({
  getT: () => T, getEPSG: () => WORK_EPSG, getSun: () => ({ az: SUN.az, alt: SUN.alt }), sites: SITES_UI.exporter,
  proj4, defineEPSG, JSZip, esc, toast, busy, tick,
  readDem: async (file, all) => {
    const t = await readTileWindow(file, file.name, null, 0.001, file.name, { noCache: true });
    if (t.epsg) return t;
    const base = file.name.replace(/\.[^.]+$/, '').toLowerCase(), prj = all.find(f => /\.prj$/i.test(f.name) && f.name.replace(/\.[^.]+$/, '').toLowerCase() === base);
    const code = prj && DEM_ASCII.parsePrjEpsg(await prj.text());
    if (!code) throw new Error(`${file.name} does not say which coordinate system it uses. Choose its .prj file together with it.`);
    return { ...t, epsg: code };
  },
}));
const CONVERT = {
  open: (...a) => loadConv().then(c => c.open(...a)),
  run: (...a) => loadConv().then(c => c.run(...a)),
  get isOpen() { return !!_conv?.isOpen; },
};
$('convSites').onclick = e => { e.currentTarget.blur(); LAYOUT.close?.(); CONVERT.open('sites'); };
window.__slopeWalk = { FIGURE, CONVERT, map, MAP_TOOL, siteLabelsActive, setSiteLabelsOn, get SITES() { return SITES; }, get SITES_UI() { return SITES_UI; }, ll, EPOCHS, AB_INFRA, PUB_LIDAR, DCAM, TAPE, CHG, SIM, LMAP, STREAM, PROF2D, BOX2D, MEAS2D, HEADTRACK, MIRRORS, SLING, RADIO, RENDER_BUDGET, HONK, tilesIn: (...a) => tilesIn(...a), SNOW, WALKS, INSTR, MAP2D, applyColour: k => applyColour(k), busy: m => busy(m), CREW, TOW, MYCREW, PINS, ME, get truckModel() { return truckModel; }, get heliModel() { return heliModel; }, get driveKind() { return driveKind; }, orbit, PHOTOS, MP, AREA, JUMP, TP, get mode() { return mode; }, get truck() { return truck; }, get heli() { return heli; }, HELI, stepHeli, TRK, stepTruck, spawnTruck, groundY: (x, z) => groundY(x, z), setMode, renderer, pick, scene, cam: camera, parseGo, contourGroup, heightAt, get mesh() { return mesh; }, get T() { return T; }, get INDEX() { return INDEX; }, indexEntries, goSite, loadArea, loadKmz };

export { HEADTRACK, MIRRORS, SLING, RADIO, CONVERT };
