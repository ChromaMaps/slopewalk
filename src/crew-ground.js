// Ground vehicles & trailer: 4x4 pickup truck, Argo 8x8, tandem deck trailer (src/crew-ground.js)
import * as THREE from 'three';
import { paintGeo, mergeDispose, vox, plain, strap, bodyMat, bodyMatI, glassMat, lampMat, redMat, amberMat, greenMat, scrMat, cached, mesh, paintable, lit, disposeObj, vehicle } from './crew-vox.js';

const TRK_D = { cgH: .9, wheelR: .42, wheelbase: 3.7, track: 1.75 }, ARGO_D = { cgH: .6, wheelR: .28, half: 1.1, track: 1.44 };
function makeTruck({ paint = '#f1f2ee', stripe = '#3aa0e0' } = {}) {
  const root = new THREE.Group(), g = new THREE.Group(); g.position.y = -TRK_D.cgH; root.add(g);
  const paintMat = new THREE.MeshLambertMaterial({ color: paint });
  const W = 'P', K = '#24292d', S = '#a3abb0', I = '#3d454b', D = '#2c3237';
  const fl = z => [[2.05, .09, 1.14, 0, .99, z, K], [2.05, .32, .09, 0, .82, z - .57, K], [2.05, .32, .09, 0, .82, z + .57, K]];
  g.add(paintable([
    // ---- hollow pickup chassis, engine bay, bed, and open cab shell (NO solid blocks inside the cab!) ----
    [.95, .22, 5.4, 0, .52, .05, K],
    [1.96, .66, 1.60, 0, 1.00, -2.10, W],                                                                                // engine bay front body
    [1.96, .66, 2.34, 0, 1.00, 1.75, W],                                                                                 // truck bed lower body
    [1.84, .06, 1.92, 0, .75, -.36, D], [.34, .14, 1.90, 0, .85, -.36, '#23282d'],                                       // cab floor pan + centre transmission tunnel
    [1.84, .78, .06, 0, 1.17, -1.30, '#23282d'],                                                                         // front firewall (below dash)
    [1.84, .78, .06, 0, 1.17, .58, W], [1.78, .74, .03, 0, 1.17, .54, '#32383e'],                                        // rear cab lower bulkhead (rear window above stays open!)
    ...[-1, 1].flatMap(sx => [
      [.07, .88, 1.92, sx * .945, 1.12, -.36, W],                                                                        // hollow left & right door lower outer skins
      [.025, .07, 5.77, sx * .985, 1.02, .05, stripe],                                                                   // thin exterior body stripe (doesn't cut through cab!)
      [.085, .62, .085, sx * .93, 1.88, -.34, W], [.085, .62, .085, sx * .93, 1.88, .58, W],                             // B-pillars & C-pillars
      [.06, .06, 1.66, sx * .92, 2.20, -.21, W],                                                                         // side roof drip rails
      // pickup tow mirrors mounted cleanly outside front door windows (visible when glancing left/right!)
      [.16, .24, .08, sx * 1.14, 1.73, -1.04, K], [.16, .035, .04, sx * 1.00, 1.79, -1.04, K], [.16, .035, .04, sx * 1.00, 1.67, -1.04, K],
      [.03, .05, .16, sx * .995, 1.50, -.74, K], [.03, .05, .16, sx * .995, 1.50, .20, K], [.02, .32, .02, sx * .985, 1.17, -.39, D],
    ]),
    ...fl(-1.85), ...fl(1.85),
    // sculpted hood, raised fender shoulders (visible from driver seat to judge width!), & black cowl grille
    [1.90, .12, 1.58, 0, 1.39, -2.12, W], [1.14, .06, 1.34, 0, 1.47, -2.16, '#e4e6e2'],
    ...[-1, 1].map(sx => [.16, .05, 1.48, sx * .85, 1.47, -2.12, W]), [1.86, .05, .16, 0, 1.51, -1.36, '#1c2024'],
    [1.72, .44, .08, 0, 1.06, -2.93, K], [1.5, .05, .09, 0, .96, -2.95, S], [1.5, .05, .09, 0, 1.08, -2.95, S], [1.5, .05, .09, 0, 1.2, -2.95, S],
    [2.08, .24, .3, 0, .6, -2.98, K], [2.06, .2, .24, 0, .6, 3.0, K], [.9, .06, .3, 0, .72, 3.06, S],
    [1.92, .10, 1.68, 0, 2.24, -.21, W],                                                                                 // cab roof (meets raked windshield header at z = -1.05)
    [1.2, .10, .26, 0, 2.34, -.78, K],                                                                                   // roof lightbar base
    [1.84, .05, 2.25, 0, 1.33, 1.72, I], ...[-1, 1].map(sx => [.08, .34, 2.3, sx * .94, 1.5, 1.72, W]), ...[-1, 1].map(sx => [.1, .05, 2.32, sx * .94, 1.69, 1.72, K]),
    [1.96, .36, .08, 0, 1.5, 2.87, W], [1.84, .34, .06, 0, 1.5, .6, W], [1.8, .3, .46, 0, 1.68, .88, S], [1.82, .03, .48, 0, 1.84, .88, '#c3c9cd'],
    [.5, .3, .36, .45, 1.5, 2.3, '#d9483b'], [.52, .06, .38, .45, 1.68, 2.3, '#f1f2ee'],
    [.09, .09, .34, 0, .56, 3.18, K], [.12, .12, .12, 0, .64, 3.32, S], [.04, .06, .04, 0, .58, 3.32, S],               // receiver + hitch ball
    ...[-1, 1].flatMap(sx => [[.26, .3, .03, sx * .86, .5, -1.3, K], [.26, .3, .03, sx * .86, .5, 2.42, K]]),
    [1.82, .22, .32, 0, 1.44, -1.16, '#2d3338'],                                                                         // lower dash core (recessed behind screens)
    // bolstered front bucket seats, headrests, & B-pillar seatbelts
    ...[-1, 1].flatMap(sx => [
      [.56, .13, .52, sx * .45, .94, -.20, I], [.56, .68, .13, sx * .45, 1.32, .14, I], [.30, .16, .11, sx * .45, 1.76, .16, '#2d3439'],
      [.06, .15, .48, sx * .45 - .25, .99, -.20, '#32393f'], [.06, .15, .48, sx * .45 + .25, .99, -.20, '#32393f'],      // seat bolsters
      [.03, .44, .03, sx * .87, 1.72, -.30, '#181c20'],                                                                  // B-pillar seatbelt strap
    ]),
  ], paintMat));
  // raked A-pillars (~25° pickup windshield rake from cowl z=-1.34 to roof header z=-1.04) + raked A-pillar grab handles
  const aPillarGeo = cached('truckAPillar', () => new THREE.BoxGeometry(.08, .72, .085));
  const aGrabGeo = cached('truckAGrab', () => new THREE.BoxGeometry(.032, .30, .032));
  const grabMat = new THREE.MeshLambertMaterial({ color: '#262b30' });
  for (const sx of [-1, 1]) {
    const ap = mesh(aPillarGeo, paintMat); ap.position.set(sx * .92, 1.88, -1.19); ap.rotation.x = .44; ap.userData.paint = true; g.add(ap);
    const ag = mesh(aGrabGeo, grabMat); ag.position.set(sx * .855, 1.86, -1.14); ag.rotation.x = .44; g.add(ag);
  }
  // clean separate glass panes: raked windshield (+ top sun-strip), left/right door glass, rear cab window
  const glass = glassMat.clone(); glass.side = THREE.DoubleSide;
  const wsGlass = mesh(cached('truckWsG', () => new THREE.PlaneGeometry(1.80, .70)), glass, false);
  wsGlass.position.set(0, 1.88, -1.19); wsGlass.rotation.x = .44; g.add(wsGlass);
  const sunStrip = mesh(cached('truckSunG', () => new THREE.PlaneGeometry(1.78, .11)), new THREE.MeshBasicMaterial({ color: '#0c1824', transparent: true, opacity: .38, depthWrite: false, side: THREE.DoubleSide }), false);
  sunStrip.position.set(0, 2.14, -1.07); sunStrip.rotation.x = .44; g.add(sunStrip);
  g.add(mesh(plain([
    [.016, .60, 1.62, -.92, 1.88, -.23], [.016, .60, 1.62, .92, 1.88, -.23],                                             // L & R door windows
    [1.76, .58, .016, 0, 1.88, .58],                                                                                     // unobstructed rear cab window!
  ]), glass, false));
  g.add(lit(lampMat, [[.36, .16, .05, -.74, 1.15, -2.96], [.36, .16, .05, .74, 1.15, -2.96]]), lit(amberMat, [[.12, .08, .05, -.96, .98, -2.94], [.12, .08, .05, .96, .98, -2.94]]),
        lit(redMat, [[.12, .34, .05, -.92, 1.5, 2.93], [.12, .34, .05, .92, 1.5, 2.93]]));
  const swl = mesh(new THREE.TorusGeometry(.19, .03, 6, 18), new THREE.MeshLambertMaterial({ color: '#1d2124' })); swl.position.set(-.45, 1.50, -.76); swl.rotation.x = -.36; g.add(swl);
  swl.add(mesh(cached('swSpk', () => vox([[.34, .03, .03, 0, 0, 0, '#1d2124'], [.03, .2, .03, 0, -.09, 0, '#1d2124'], [.1, .1, .05, 0, 0, .01, '#2e3438']]))));   // spokes + hub
  // cab interior: sculpted dash, footwell pedals, centre stack + 4x4 dial + trailer brake controller, console + cupholders + travel mug, VHF field radio, door cards + switches, overhead map console, visors, mirrors, passenger hard hat & clipboard
  g.add(mesh(cached('truckCab5', () => vox([
    [1.84, .055, .38, 0, 1.56, -1.15, '#2a2f33'], [.48, .04, .14, -.45, 1.675, -1.01, '#23272b'],                        // dash top + gauge hood (recessed cleanly behind live displays)
    [.44, .34, .06, 0, 1.35, -.99, '#23282d'], [.30, .022, .012, 0, 1.33, -.958, '#4fd1c5'],                             // centre stack bezel + climate bar (cleanly below floating screen)
    ...[-.09, 0, .09].map(x => [.038, .038, .03, x, 1.255, -.952, '#8d969b']),                                           // climate knobs
    [.048, .048, .03, -.175, 1.26, -.955, '#b9bec2'], [.075, .04, .04, -.275, 1.26, -.96, '#1a1e22'], [.045, .016, .01, -.275, 1.265, -.938, '#4fd1c5'],   // 4x4 selector dial + trailer brake controller
    ...[-.76, .76, -.26, .28].map(x => [.10, .05, .022, x, 1.44, -.955, '#16191c']),                                     // dash air vents (clear of center display)
    [.44, .20, .04, .54, 1.28, -1.00, '#33393e'], [.12, .025, .02, .54, 1.36, -.975, '#8d969b'],                         // passenger glovebox + latch
    [.34, .26, .96, 0, 1.00, -.40, '#2c3135'], [.31, .06, .36, 0, 1.15, -.05, '#3d454b'],                                // centre console + padded armrest
    [.088, .015, .088, -.075, 1.135, -.42, '#14171a'], [.088, .015, .088, .075, 1.135, -.42, '#14171a'],                 // twin cupholders
    [.072, .16, .072, -.075, 1.21, -.42, '#aeb7bd'], [.078, .028, .078, -.075, 1.295, -.42, '#1c2024'],                  // stainless field travel mug
    // 2-way VHF field radio + speaker-mic handset clipped beside centre stack
    [.15, .06, .14, .29, 1.25, -.96, '#1c2024'], [.085, .026, .01, .29, 1.255, -.888, '#2aff6a'],
    [.048, .088, .036, .25, 1.39, -.94, '#171a1d'], [.02, .02, .02, .25, 1.44, -.94, '#d8261d'],
    // steering column + turn-signal & wiper stalks + footwell gas / brake / dead pedals
    [.06, .06, .26, -.45, 1.50, -.88, '#1d2124'], [.16, .018, .018, -.58, 1.52, -.83, '#16191c'], [.14, .018, .018, -.32, 1.52, -.83, '#16191c'],
    [.11, .07, .025, -.43, .97, -1.16, '#1a1e22'], [.025, .24, .025, -.43, 1.10, -1.18, '#6a7278'],                      // hanging brake pedal
    [.055, .14, .02, -.28, .94, -1.18, '#1a1e22'], [.10, .18, .03, -.76, .91, -1.18, '#23282d'],                         // accelerator pedal + left dead-pedal footrest
    // door cards, padded armrests, silver latches, window switch pods, speaker grilles
    ...[-1, 1].flatMap(sx => [
      [.05, .52, 1.44, sx * .90, 1.28, -.35, '#3a4146'], [.085, .055, .66, sx * .86, 1.36, -.30, '#2c3135'],
      [.04, .04, .10, sx * .87, 1.45, -.55, '#b9bec2'], [.045, .025, .14, sx * .855, 1.395, -.46, '#16191c'],
      [.02, .18, .20, sx * .875, 1.06, -.64, '#1c2024'],
    ]),
    // headliner, overhead map-light console, sun visors, rearview mirror + reflective tow-mirror glass
    [1.78, .02, 1.62, 0, 2.185, -.21, '#cfcbc0'], [.22, .045, .36, 0, 2.16, -.78, '#2c3237'],
    ...[-.05, .05].map(x => [.04, .015, .04, x, 2.135, -.84, '#fff0c2']),
    ...[-.45, .45].map(x => [.46, .02, .18, x, 2.165, -.96, '#cfc8b5']),
    [.22, .06, .022, 0, 2.08, -1.04, '#16191c'], [.025, .08, .025, 0, 2.14, -1.04, '#16191c'],
    ...[-1, 1].map(sx => [.13, .055, .014, sx * 1.14, 1.64, -.994, '#87a8be']),                                          // lower convex blind-spot mirror strips
    // rubber floor mats, dash notebook, passenger-seat hard hat + wooden field clipboard
    ...[-.45, .45].map(x => [.62, .016, .74, x, .79, -.76, '#1a1d20']), [.13, .02, .28, -.20, 1.59, -1.18, '#f2c300'],
    [.22, .04, .26, .46, 1.03, -.24, '#f2c300'], [.18, .10, .20, .46, 1.09, -.24, '#f2c300'],                            // yellow hard hat on passenger seat
    [.22, .018, .28, .44, 1.02, -.46, '#8b5e34'], [.18, .01, .23, .44, 1.031, -.46, '#eef2f5'],                          // field clipboard + notes
  ]))));
  // animated console shifter + flush raked windshield wipers (sweeping in the raked glass plane when Rain is on)
  const shifter = new THREE.Group(); shifter.position.set(0, 1.13, -.62); g.add(shifter);
  shifter.add(mesh(cached('truckShift', () => vox([[.10, .03, .14, 0, .01, 0, '#181c20'], [.028, .20, .028, 0, .10, 0, '#16191c'], [.062, .062, .085, 0, .21, 0, '#b9bec2']]))));
  const wiperFrame = new THREE.Group(); wiperFrame.position.set(0, 1.56, -1.35); wiperFrame.rotation.x = .44; g.add(wiperFrame);
  const wiperGeo = cached('truckWiper', () => vox([[.018, .46, .016, 0, .23, 0, '#14171a'], [.014, .36, .012, .018, .27, 0, '#23282d']]));
  const wiperL = new THREE.Group(); wiperL.position.set(-.72, .02, 0); wiperL.rotation.z = -1.38; wiperL.add(mesh(wiperGeo));
  const wiperR = new THREE.Group(); wiperR.position.set(-.04, .02, 0); wiperR.rotation.z = -1.38; wiperR.add(mesh(wiperGeo));
  wiperFrame.add(wiperL, wiperR);
  // live instrument cluster (speedo + tach + gear/4WD) + raised widescreen center infotainment display (radio + clock + reverse cam)
  const gc = document.createElement('canvas'); gc.width = 384; gc.height = 112; const gg = gc.getContext('2d');
  const gtex = new THREE.CanvasTexture(gc); gtex.colorSpace = THREE.SRGBColorSpace;
  const gauges = new THREE.Mesh(cached('truckGaugeG', () => new THREE.PlaneGeometry(.45, .135)), new THREE.MeshBasicMaterial({ map: gtex, toneMapped: false }));
  gauges.position.set(-.45, 1.585, -.944); gauges.rotation.x = -.15; g.add(gauges);
  // raised tablet-style center infotainment unit, angled slightly toward the driver with zero dash clipping
  const screenGroup = new THREE.Group();
  screenGroup.position.set(.03, 1.525, -.908);
  screenGroup.rotation.order = 'YXZ';
  screenGroup.rotation.set(-.12, -.11, 0);
  g.add(screenGroup);
  screenGroup.add(mesh(cached('truckScrBezel', () => vox([
    [.408, .242, .020, 0, 0, -.012, '#14181c'],                                                                           // slim matte black tablet bezel
    [.414, .248, .010, 0, 0, -.018, '#465059'],                                                                           // brushed metallic outer trim ring
    [.13, .085, .075, 0, -.035, -.052, '#1d2227'],                                                                        // rear dash mount pedestal
  ]))));
  const scrGeo = cached('truckScrG4', () => new THREE.PlaneGeometry(.382, .215));
  const sc = document.createElement('canvas'); sc.width = 512; sc.height = 288; const sg = sc.getContext('2d');
  const stex = new THREE.CanvasTexture(sc); stex.colorSpace = THREE.SRGBColorSpace;
  const screen = new THREE.Mesh(scrGeo, new THREE.MeshBasicMaterial({ map: stex, toneMapped: false }));
  screenGroup.add(screen);
  // real-time working mirrors (rearview + L/R tow mirrors) and live reverse / trailer backup camera PIP on center screen
  const mirRear = new THREE.Mesh(cached('trkMirR', () => new THREE.PlaneGeometry(.20, .052)), new THREE.MeshBasicMaterial({ color: '#9cb6c7' }));
  mirRear.position.set(0, 2.08, -1.024); g.add(mirRear);
  const mirSideG = cached('trkMirS', () => new THREE.PlaneGeometry(.145, .185));
  const mirLeft = new THREE.Mesh(mirSideG, new THREE.MeshBasicMaterial({ color: '#a8c2d4' }));
  mirLeft.position.set(-1.14, 1.75, -.993); g.add(mirLeft);
  const mirRight = new THREE.Mesh(mirSideG, new THREE.MeshBasicMaterial({ color: '#a8c2d4' }));
  mirRight.position.set(1.14, 1.75, -.993); g.add(mirRight);
  const backCam = new THREE.Mesh(scrGeo, new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  backCam.position.set(0, 0, .002); backCam.visible = false; screenGroup.add(backCam);
  const bhc = document.createElement('canvas'); bhc.width = 512; bhc.height = 288; const bhg = bhc.getContext('2d');
  const bhtex = new THREE.CanvasTexture(bhc); bhtex.colorSpace = THREE.SRGBColorSpace;
  const backHud = new THREE.Mesh(scrGeo, new THREE.MeshBasicMaterial({ map: bhtex, transparent: true, depthWrite: false, toneMapped: false }));
  backHud.position.set(0, 0, .004); backHud.visible = false; screenGroup.add(backHud);
  const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const MOS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  function fmtClock() {
    const d = new Date(), h24 = d.getHours(), h12 = h24 % 12 || 12, mm = String(d.getMinutes()).padStart(2, '0'), ap = h24 >= 12 ? 'PM' : 'AM';
    return { hm: `${h12}:${mm}`, ap, full: `${h12}:${mm} ${ap}`, date: `${DAYS[d.getDay()]} · ${MOS[d.getMonth()]} ${d.getDate()}` };
  }
  function rrect(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath();
  }
  let lastBhKey = null;
  function drawBackHud(rad) {
    const ck = fmtClock();
    const key = `${ck.full}|${rad && rad.active ? `${rad.freq}|${rad.station}|${rad.song}` : ''}`;
    if (key === lastBhKey) return;
    lastBhKey = key;
    bhg.clearRect(0, 0, 512, 288);
    bhg.fillStyle = 'rgba(7,12,18,.74)'; bhg.fillRect(0, 0, 512, 34);
    bhg.fillStyle = '#ff5a3a'; bhg.beginPath(); bhg.arc(18, 17, 5, 0, Math.PI * 2); bhg.fill();
    bhg.fillStyle = '#eef5f8'; bhg.font = '700 14px system-ui,sans-serif'; bhg.textAlign = 'left'; bhg.fillText('REVERSE CAMERA', 30, 22);
    bhg.fillStyle = '#ffd27a'; bhg.font = '700 13px monospace'; bhg.textAlign = 'right'; bhg.fillText(`${ck.full}  ·  B CAM`, 498, 22);
    const guide = (y0, y1, w0, w1, col) => {
      bhg.strokeStyle = col; bhg.lineWidth = 3.5;
      bhg.beginPath(); bhg.moveTo(256 - w0, y0); bhg.lineTo(256 - w1, y1); bhg.moveTo(256 + w0, y0); bhg.lineTo(256 + w1, y1); bhg.stroke();
      bhg.lineWidth = 2.5; bhg.beginPath(); bhg.moveTo(256 - w1, y1); bhg.lineTo(256 - w1 + 28, y1); bhg.moveTo(256 + w1, y1); bhg.lineTo(256 + w1 - 28, y1); bhg.stroke();
    };
    guide(248, 206, 178, 144, 'rgba(255,90,58,.92)');
    guide(200, 154, 140, 108, 'rgba(255,210,122,.88)');
    guide(148, 102, 104, 74, 'rgba(79,209,197,.82)');
    bhg.strokeStyle = 'rgba(255,255,255,.38)'; bhg.lineWidth = 1.5; bhg.setLineDash([6, 6]);
    bhg.beginPath(); bhg.moveTo(256, 246); bhg.lineTo(256, 104); bhg.stroke(); bhg.setLineDash([]);
    bhg.fillStyle = 'rgba(7,12,18,.78)'; bhg.fillRect(0, 254, 512, 34);
    if (rad && rad.active) {
      bhg.fillStyle = '#4fd1c5'; bhg.font = '700 13px monospace'; bhg.textAlign = 'left';
      const txt = `♫ ${rad.freq || 'FM'} · ${rad.song || rad.station || ''}`;
      bhg.fillText(txt.slice(0, 52), 14, 276);
    } else {
      bhg.fillStyle = '#9db3c2'; bhg.font = '600 13px system-ui,sans-serif'; bhg.textAlign = 'center';
      bhg.fillText('Check surroundings while backing up', 256, 276);
    }
    bhtex.needsUpdate = true;
  }
  drawBackHud(null);
  const mirrors = { rear: mirRear, left: mirLeft, right: mirRight, back: backCam, backHud };
  function drawTruckGauges(st) {
    const kmh = Math.abs(st.speed || 0) * 3.6, v = st.speed || 0, gear = Math.abs(v) < 0.25 ? 'P' : v < 0 ? 'R' : 'D';
    const rpm = Math.min(6, 0.8 + (kmh / 18) % 3.2 + (kmh > 60 ? 1.4 : 0));
    const hdg = (((st.hdg || 0) % 360) + 360) % 360;
    // 1. Instrument cluster (384 × 112)
    gg.fillStyle = '#090d11'; gg.fillRect(0, 0, 384, 112);
    const dial = (cx, val, max, lab) => {
      gg.strokeStyle = '#253038'; gg.lineWidth = 6; gg.beginPath(); gg.arc(cx, 60, 40, Math.PI * .75, Math.PI * 2.25); gg.stroke();
      gg.strokeStyle = '#4fd1c5'; gg.lineWidth = 3; gg.beginPath(); gg.arc(cx, 60, 40, Math.PI * .75, Math.PI * .75 + Math.min(1, val / max) * Math.PI * 1.5); gg.stroke();
      const ang = Math.PI * .75 + Math.min(1, val / max) * Math.PI * 1.5;
      gg.strokeStyle = '#ff5a3a'; gg.lineWidth = 3; gg.beginPath(); gg.moveTo(cx, 60); gg.lineTo(cx + Math.cos(ang) * 34, 60 + Math.sin(ang) * 34); gg.stroke();
      gg.fillStyle = '#eef5f8'; gg.font = '700 18px monospace'; gg.textAlign = 'center'; gg.fillText(Math.round(val), cx, 84);
      gg.fillStyle = '#7f93a0'; gg.font = '600 10px monospace'; gg.fillText(lab, cx, 100);
    };
    dial(78, kmh, 120, 'KM/H');
    dial(306, rpm * 1000, 6000, 'RPM');
    gg.fillStyle = '#141b22'; gg.fillRect(142, 16, 100, 80);
    gg.fillStyle = gear === 'R' ? '#ff9f43' : '#4fd1c5'; gg.font = '700 32px monospace'; gg.textAlign = 'center'; gg.fillText(gear, 192, 54);
    gg.fillStyle = '#ffd27a'; gg.font = '700 12px monospace'; gg.fillText('4×4 HI', 192, 76);
    gg.fillStyle = '#8fa3ae'; gg.font = '600 11px monospace'; gg.fillText(`${String(Math.round(hdg)).padStart(3, '0')}°`, 192, 91);
    gtex.needsUpdate = true;
  }
  function drawTruckScreen(st) {
    const v = st.speed || 0, kmh = Math.abs(v) * 3.6, gear = Math.abs(v) < 0.25 ? 'P' : v < 0 ? 'R' : 'D';
    const pDeg = Math.round((st.pitch || 0) * 57.2958), rDeg = Math.round((st.roll || 0) * 57.2958);
    const hdg = (((st.hdg || 0) % 360) + 360) % 360;
    const ck = fmtClock(), rad = st.radio || {};
    const now = performance.now();
    // 2. Modern automotive widescreen infotainment display: FM Radio + Digital Clock + compact telemetry (512 × 288)
    sg.fillStyle = '#070e16'; sg.fillRect(0, 0, 512, 288);
    // Top status bar
    sg.fillStyle = '#0d1926'; sg.fillRect(0, 0, 512, 36);
    sg.strokeStyle = 'rgba(255,255,255,.08)'; sg.lineWidth = 1; sg.beginPath(); sg.moveTo(0, 36.5); sg.lineTo(512, 36.5); sg.stroke();
    // Signal bars icon + 4x4 / TOW badges
    for (let i = 0; i < 4; i++) {
      sg.fillStyle = i < 3 ? '#4fd1c5' : 'rgba(79,209,197,.35)';
      sg.fillRect(14 + i * 5, 22 - i * 3, 3.5, 5 + i * 3);
    }
    rrect(sg, 42, 9, 44, 18, 5); sg.fillStyle = 'rgba(79,209,197,.18)'; sg.fill();
    sg.fillStyle = '#4fd1c5'; sg.font = '700 11px monospace'; sg.textAlign = 'center'; sg.fillText('4×4', 64, 22);
    if (st.towing) {
      rrect(sg, 92, 9, 54, 18, 5); sg.fillStyle = 'rgba(255,210,122,.22)'; sg.fill();
      sg.fillStyle = '#ffd27a'; sg.fillText('TOW', 119, 22);
    }
    sg.fillStyle = '#9db5c4'; sg.font = '600 12px monospace'; sg.textAlign = 'right';
    sg.fillText(`HDG ${String(Math.round(hdg)).padStart(3, '0')}°  ·  ${Math.round(st.alt || 0)} m`, 498, 22);

    // ---- Left Main Card: Live FM Radio / Media Player (x=14, y=46, w=314, h=196) ----
    rrect(sg, 14, 46, 314, 196, 12);
    sg.fillStyle = '#0d1824'; sg.fill();
    sg.strokeStyle = rad.active ? 'rgba(79,209,197,.42)' : 'rgba(255,255,255,.10)'; sg.lineWidth = 1.5; sg.stroke();

    if (rad.active) {
      // Frequency pill + live dot + region label
      rrect(sg, 26, 58, 92, 26, 7); sg.fillStyle = '#4fd1c5'; sg.fill();
      sg.fillStyle = '#061119'; sg.font = '800 14px monospace'; sg.textAlign = 'center';
      sg.fillText(String(rad.freq || 'FM').slice(0, 9), 72, 76);
      sg.fillStyle = '#3ef08a'; sg.beginPath(); sg.arc(132, 71, 4, 0, Math.PI * 2); sg.fill();
      sg.fillStyle = '#7cdbb8'; sg.font = '700 11px monospace'; sg.textAlign = 'left'; sg.fillText('LIVE', 141, 75);
      if (rad.region) {
        sg.fillStyle = '#8ec5e6'; sg.font = '600 11px system-ui,sans-serif'; sg.textAlign = 'right';
        sg.fillText(String(rad.region).slice(0, 20), 316, 75);
      }
      // Station title (big, bright, readable from driver seat)
      sg.save(); sg.beginPath(); sg.rect(26, 94, 290, 34); sg.clip();
      sg.fillStyle = '#ffffff'; sg.font = '700 22px system-ui,sans-serif'; sg.textAlign = 'left';
      sg.fillText(String(rad.station || 'FM Radio'), 26, 120);
      sg.restore();
      // Now playing track / subtitle with smooth marquee scroll
      const song = rad.song || (rad.region ? `Local broadcast · ${rad.region}` : 'Live FM Stereo');
      sg.save(); sg.beginPath(); sg.rect(26, 134, 290, 28); sg.clip();
      sg.fillStyle = '#ffd27a'; sg.font = '600 14px system-ui,sans-serif'; sg.textAlign = 'left';
      const sw = sg.measureText(song).width;
      if (sw <= 272) sg.fillText(`♫ ${song}`, 26, 154);
      else {
        const gap = 52, span = sw + gap, ox = (now * 0.036) % span;
        sg.fillText(song, 26 - ox, 154);
        sg.fillText(song, 26 - ox + span, 154);
      }
      sg.restore();
      // Subtle animated audio spectrum equalizer bars
      const eqT = now * 0.005;
      for (let i = 0; i < 20; i++) {
        const bx = 26 + i * 14.5;
        const lv = 0.22 + 0.78 * Math.abs(Math.sin(eqT * (1.2 + (i % 5) * 0.35) + i * 0.9) * Math.cos(eqT * 0.7 + i * 0.4));
        const bh = Math.max(5, Math.round(lv * 38));
        sg.fillStyle = i % 3 === 0 ? '#4fd1c5' : 'rgba(79,209,197,.48)';
        sg.fillRect(bx, 224 - bh, 9, bh);
      }
    } else {
      // Standby Radio Off card
      sg.fillStyle = 'rgba(79,209,197,.12)'; sg.beginPath(); sg.arc(171, 102, 26, 0, Math.PI * 2); sg.fill();
      sg.fillStyle = '#4fd1c5'; sg.font = '700 26px system-ui,sans-serif'; sg.textAlign = 'center'; sg.fillText('♫', 171, 111);
      sg.fillStyle = '#dbe8f0'; sg.font = '700 19px system-ui,sans-serif'; sg.fillText('RADIO OFF', 171, 152);
      if (rad.region) {
        sg.fillStyle = '#7db9d9'; sg.font = '600 12px system-ui,sans-serif';
        sg.fillText(`Local stations · ${String(rad.region).slice(0, 26)}`, 171, 174);
      }
      rrect(sg, 84, 192, 174, 30, 8); sg.fillStyle = 'rgba(79,209,197,.22)'; sg.fill();
      sg.strokeStyle = 'rgba(79,209,197,.55)'; sg.lineWidth = 1.2; sg.stroke();
      sg.fillStyle = '#4fd1c5'; sg.font = '700 13px monospace'; sg.fillText('PRESS R TO TUNE', 171, 212);
    }

    // ---- Right Card: Big Digital Clock + Compact Vehicle Status (x=340, y=46, w=158, h=196) ----
    rrect(sg, 340, 46, 158, 196, 12);
    sg.fillStyle = '#0d1824'; sg.fill();
    sg.strokeStyle = 'rgba(255,255,255,.10)'; sg.lineWidth = 1.5; sg.stroke();

    sg.fillStyle = '#ffffff'; sg.font = '700 38px monospace'; sg.textAlign = 'center';
    sg.fillText(ck.hm, 419, 104);
    sg.fillStyle = '#4fd1c5'; sg.font = '700 13px monospace';
    sg.fillText(ck.ap, 419, 123);
    sg.fillStyle = '#8fa7b8'; sg.font = '600 11px monospace';
    sg.fillText(ck.date, 419, 143);

    sg.strokeStyle = 'rgba(255,255,255,.09)'; sg.lineWidth = 1;
    sg.beginPath(); sg.moveTo(354, 158); sg.lineTo(484, 158); sg.stroke();

    // Compact gear + speed + slope readout
    rrect(sg, 354, 168, 34, 32, 6); sg.fillStyle = gear === 'R' ? 'rgba(255,159,67,.22)' : 'rgba(79,209,197,.16)'; sg.fill();
    sg.fillStyle = gear === 'R' ? '#ff9f43' : '#4fd1c5'; sg.font = '800 20px monospace'; sg.textAlign = 'center'; sg.fillText(gear, 371, 191);
    sg.fillStyle = '#eef5f8'; sg.font = '700 22px monospace'; sg.textAlign = 'right'; sg.fillText(String(Math.round(kmh)), 448, 191);
    sg.fillStyle = '#7f93a0'; sg.font = '600 10px monospace'; sg.textAlign = 'left'; sg.fillText('KM/H', 453, 191);

    const pCol = Math.abs(pDeg) > 22 ? '#ff5a3a' : Math.abs(pDeg) > 12 ? '#ffd27a' : '#8fa7b8';
    const rCol = Math.abs(rDeg) > 22 ? '#ff5a3a' : Math.abs(rDeg) > 12 ? '#ffd27a' : '#8fa7b8';
    sg.font = '700 11px monospace';
    sg.fillStyle = pCol; sg.textAlign = 'left'; sg.fillText(`SLP ${pDeg >= 0 ? '+' : ''}${pDeg}°`, 354, 224);
    sg.fillStyle = rCol; sg.textAlign = 'right'; sg.fillText(`BNK ${rDeg >= 0 ? '+' : ''}${rDeg}°`, 484, 224);

    // ---- Bottom Automotive Control Dock (y=252..288) ----
    sg.fillStyle = '#09111a'; sg.fillRect(0, 252, 512, 36);
    sg.strokeStyle = 'rgba(255,255,255,.08)'; sg.lineWidth = 1; sg.beginPath(); sg.moveTo(0, 252.5); sg.lineTo(512, 252.5); sg.stroke();
    const dock = ['◀  [ PREV', 'R  RADIO', 'NEXT ]  ▶', 'B  REAR CAM'];
    sg.font = '700 11px monospace'; sg.textAlign = 'center';
    dock.forEach((lbl, i) => {
      const cx = 64 + i * 128;
      sg.fillStyle = i === 1 && rad.active ? '#4fd1c5' : '#8da3b2';
      sg.fillText(lbl, cx, 274);
    });
    stex.needsUpdate = true;
  }
  drawTruckGauges({}); drawTruckScreen({});
  const whip = mesh(new THREE.CylinderGeometry(.012, .02, 2.6, 5)); whip.position.set(.95, 2.8, 2.95);
  const flag = mesh(new THREE.BoxGeometry(.02, .22, .34).translate(0, 0, .17), new THREE.MeshLambertMaterial({ color: '#ff7a1a' })); flag.position.set(.95, 3.98, 2.95); g.add(whip, flag);
  // wheels live in the body frame (as in Slope Walk's physics: steer group y = suspension, steer.rotation.y, spin.rotation.x)
  const tyre = cached('tyreT', () => new THREE.CylinderGeometry(TRK_D.wheelR, TRK_D.wheelR, .3, 22).rotateZ(Math.PI / 2)), rimG = cached('rimT', () => new THREE.CylinderGeometry(.25, .25, .31, 12).rotateZ(Math.PI / 2)), hubG = cached('hubT', () => new THREE.BoxGeometry(.33, .07, .36));
  const tyreM = new THREE.MeshLambertMaterial({ color: '#17191b' }), rimM = new THREE.MeshLambertMaterial({ color: '#9aa3a8' });
  const steer = [], spin = [];
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const st = new THREE.Group(), sp = new THREE.Group(); sp.add(mesh(tyre, tyreM), mesh(rimG, rimM), mesh(hubG, tyreM)); st.add(sp);
    st.position.set(x * TRK_D.track / 2 * 1.02, TRK_D.wheelR - TRK_D.cgH, z * TRK_D.wheelbase / 2); root.add(st); steer.push(st); spin.push(sp); }
  const y0 = 1.0 - TRK_D.cgH, seats = [{ p: new THREE.Vector3(-.45, y0, -.22), role: 'drive' }, { p: new THREE.Vector3(.45, y0, -.22), role: 'ride' }];
  const doors = [new THREE.Vector3(-1.4, -TRK_D.cgH, -.22), new THREE.Vector3(1.4, -TRK_D.cgH, -.22)];
  let roll = 0, t = 0, dashT = 0;
  // amber light bar on the roof: its own material so it can flash (beacon.at = glow anchors in the body frame)
  const barMat = new THREE.MeshBasicMaterial({ color: '#ffb020' }); g.add(lit(barMat, [-.42, -.14, .14, .42].map(x => [.24, .08, .2, x, 2.41, -.78])));
  const beacon = { mat: barMat, at: [-.42, -.14, .14, .42].map(x => [x, 2.45 - TRK_D.cgH, -.78]) };
  return vehicle(root, -TRK_D.cgH, seats, doors, paintMat, { steer, spin, swl, flag, beacon, glass, mirrors }, (dt, st = {}) => {
    const { speed = 0, steer: a = 0, wheels = true, rain = false, inCab = false } = st;
    t += dt; if (wheels) { roll -= speed * dt / TRK_D.wheelR; spin.forEach(s => { s.rotation.x = roll; }); steer[0].rotation.y = steer[1].rotation.y = -a * .47; }
    swl.rotation.z = a * 1.6;
    shifter.rotation.x = Math.abs(speed) < 0.25 ? -.22 : speed < 0 ? -.08 : .18;
    const wip = rain ? -1.38 + (Math.sin(t * 4.5) * .5 + .5) * 1.25 : -1.38;
    wiperL.rotation.z = wiperR.rotation.z = wip;
    flag.rotation.y = Math.sin(t * 3.3) * .3 + Math.min(.8, Math.abs(speed) * .05);
    if (inCab && (dashT -= dt) <= 0) {
      dashT = 0.1;
      drawTruckGauges(st);
      if (!backHud.visible) drawTruckScreen(st);
      else drawBackHud(st.radio);
    }
  });
}

// ---------- Argo 8×8 (Frontier class, ≈ 3.3 m × 1.6 m): plastic tub on eight wheels inside rubber tracks, roll cage, tiller steering ----------
function makeArgo({ paint = '#5c625f' } = {}) {
  const root = new THREE.Group(), g = new THREE.Group(); g.position.y = -ARGO_D.cgH; root.add(g);
  const paintMat = new THREE.MeshLambertMaterial({ color: paint }), P = 'P', K = '#1f2326', I = '#3a3f43';
  const cage = [], tube = (x0, y0, z0, x1, y1, z1) => { const A = new THREE.Vector3(x0, y0, z0), B = new THREE.Vector3(x1, y1, z1), L = A.distanceTo(B);
    cage.push(new THREE.BoxGeometry(.07, .07, L).applyMatrix4(new THREE.Matrix4().lookAt(A, B, Math.abs(y1 - y0) > L * .9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0))).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)); };
  for (const sx of [-1, 1]) {
    const x = sx * .84;
    tube(x, 1.12, -1.62, x, 2.22, -.88);                                                                            // raked front ROPS A-pillar down to front fender corner
    tube(x, 1.1, -.95, x, 2.25, -.88); tube(x, 1.1, 1.3, x, 2.25, 1.25);                                            // mid & rear ROPS uprights
    tube(x, 2.25, -.88, x, 2.25, 1.25); tube(x, 1.6, -.9, x, 1.6, 1.28);                                            // top & side rails
    tube(sx * .78, .96, -1.96, sx * .78, 1.12, -1.78);                                                              // front brush guard corner braces
  }
  tube(-.84, 2.25, -.88, .84, 2.25, -.88); tube(-.84, 2.25, 1.25, .84, 2.25, 1.25); tube(-.84, 2.25, .2, .84, 2.25, .2);
  tube(-.82, 1.06, -1.98, .82, 1.06, -1.98); tube(-.52, .86, -2.04, .52, .86, -2.04);                               // front tubular brush guard & winch bar
  tube(-.52, .86, -2.04, -.52, 1.06, -1.98); tube(.52, .86, -2.04, .52, 1.06, -1.98);
  g.add(mesh(mergeDispose(cage), new THREE.MeshLambertMaterial({ color: '#17191b' })));
  g.add(paintable([
    [1.84, .1, 3.2, 0, .74, 0, P], [1.6, .3, 3.0, 0, .6, 0, I], ...[-1, 1].map(sx => [.1, .4, 3.2, sx * .9, .99, 0, P]), [1.84, .4, .1, 0, .99, 1.58, P],
    [1.84, .34, .42, 0, .94, -1.72, P], [1.64, .24, .26, 0, .78, -1.94, P], [1.84, .14, .72, 0, 1.14, -1.52, P],    // full front tub & upper cowl deck
    // sculpted raised Argo center hood, louver vents, & raised fender humps (clearly visible in driver POV!)
    [.86, .12, .68, 0, 1.24, -1.56, P], [.68, .08, .54, 0, 1.29, -1.62, P],
    ...[-.22, 0, .22].map(x => [.12, .025, .26, x, 1.335, -1.58, '#1b1f23']),                                       // hood cooling louver slots
    ...[-1, 1].flatMap(sx => [[.38, .12, .66, sx * .68, 1.21, -1.56, P], [.26, .06, .36, sx * .68, 1.27, -1.64, '#24292e']]), // front fender humps + recessed light pods
    ...[-1, 1].map(sx => [.4, .06, 3.3, sx * .75, .82, 0, P]),
    [.6, .12, .55, 0, .9, -.55, I], [.6, .55, .12, 0, 1.17, -.25, I], ...[-1, 1].flatMap(sx => [[.5, .12, .5, sx * .42, .9, .62, I], [.5, .5, .12, sx * .42, 1.15, .93, I]]),
    [.72, .16, .22, 0, 1.12, -1.24, K],                                                                             // compact ATV/UTV dash pod housing forward of handlebars
    ...[-1, 1].map(sx => [.04, .22, .04, sx * .79, 1.85, -.90, '#2a2f34']),                                         // front ROPS cage grab handles
    [.44, .2, .22, 0, .82, -2.06, K], [.06, .06, .14, 0, .80, -2.18, '#a3abb0'], [.12, .3, .12, .78, 1.55, 1.35, '#d8261d'], [.06, .06, .06, .78, 1.73, 1.35, '#17191b'],
    [.03, .9, .03, -.84, 2.7, 1.25, K], [1.5, .06, .5, 0, 1.24, 1.42, K],
  ], paintMat));
  // animated ATV/quad handlebars (steer column + swept bars + grips + handguards + controls) + live digital dash
  const stem = mesh(vox([[.055, .26, .055, 0, .13, 0, '#22262a'], [.11, .05, .07, 0, .25, 0, '#363c42']]));
  stem.position.set(0, 1.00, -1.04); stem.rotation.x = .24; g.add(stem);
  const hbar = new THREE.Group(); hbar.position.set(0, 1.24, -.98); hbar.rotation.x = .20;
  hbar.add(mesh(vox([
    [.14, .055, .065, 0, .02, 0, '#181c20'], [.10, .035, .05, 0, .048, 0, '#4fd1c5'],                               // center clamp & pad
    [.44, .032, .032, 0, .045, .01, '#262b30'],                                                                     // main steel center bar
    // left & right swept-back ATV bars + knurled grips
    [.18, .032, .032, -.28, .065, .055, '#262b30'], [.18, .032, .032, .28, .065, .055, '#262b30'],
    [.15, .044, .044, -.40, .072, .105, '#14171a'], [.15, .044, .044, .40, .072, .105, '#14171a'],                  // left & right rubber grips
    // left brake lever + switch pod (with red kill switch) & right thumb throttle
    [.055, .052, .058, -.30, .076, .085, '#1e2226'], [.022, .022, .022, -.30, .104, .085, '#d8261d'],
    [.10, .014, .022, -.38, .062, .052, '#8b949a'],                                                                 // left brake lever
    [.05, .046, .052, .30, .076, .085, '#1e2226'], [.055, .016, .024, .34, .064, .128, '#2b3136'],                  // right thumb throttle
    // rugged black ATV brush handguards in front of each grip
    [.16, .095, .025, -.40, .082, .015, '#1c2024'], [.16, .095, .025, .40, .082, .015, '#1c2024'],
    [.025, .075, .095, -.48, .078, .06, '#1c2024'], [.025, .075, .095, .48, .078, .06, '#1c2024'],
  ])));
  g.add(hbar);
  const ac = document.createElement('canvas'); ac.width = 256; ac.height = 112; const ag = ac.getContext('2d');
  const atex = new THREE.CanvasTexture(ac); atex.colorSpace = THREE.SRGBColorSpace;
  const argoDash = new THREE.Mesh(cached('argoDashG', () => new THREE.PlaneGeometry(.46, .125)), new THREE.MeshBasicMaterial({ map: atex, toneMapped: false }));
  argoDash.position.set(0, 1.215, -1.16); argoDash.rotation.x = -.42; g.add(argoDash);
  function drawArgoDash(st) {
    const kmh = Math.abs(st.speed || 0) * 3.6, pDeg = Math.round((st.pitch || 0) * 57.2958), rDeg = Math.round((st.roll || 0) * 57.2958);
    const hdg = (((st.hdg || 0) % 360) + 360) % 360;
    ag.fillStyle = '#081014'; ag.fillRect(0, 0, 256, 112);
    ag.strokeStyle = '#2c3d47'; ag.lineWidth = 2; ag.strokeRect(3, 3, 250, 106);
    ag.fillStyle = '#4fd1c5'; ag.font = '700 11px monospace'; ag.textAlign = 'left'; ag.fillText('ARGO 8×8 TRACK', 12, 20);
    ag.fillStyle = '#ffd27a'; ag.textAlign = 'right'; ag.fillText(`HDG ${String(Math.round(hdg)).padStart(3, '0')}°`, 244, 20);
    ag.fillStyle = '#eef5f8'; ag.font = '700 32px monospace'; ag.textAlign = 'left'; ag.fillText(String(Math.round(kmh)).padStart(2, '0'), 14, 62);
    ag.fillStyle = '#7f93a0'; ag.font = '600 11px monospace'; ag.fillText('KM/H', 58, 62);
    const col = Math.max(Math.abs(pDeg), Math.abs(rDeg)) > 24 ? '#ff5a3a' : '#5dff8f';
    ag.fillStyle = col; ag.font = '700 15px monospace'; ag.textAlign = 'right';
    ag.fillText(`SLOPE ${pDeg >= 0 ? '+' : ''}${pDeg}°`, 244, 48);
    ag.fillText(`BANK  ${rDeg >= 0 ? '+' : ''}${rDeg}°`, 244, 68);
    ag.fillStyle = '#9fd4ef'; ag.font = '600 11px monospace'; ag.textAlign = 'left';
    ag.fillText(`E ${Math.round(st.E || 0)}  N ${Math.round(st.N || 0)}`, 12, 98);
    atex.needsUpdate = true;
  }
  drawArgoDash({});
  const fl = mesh(new THREE.BoxGeometry(.02, .3, .42).translate(0, 0, .21), new THREE.MeshLambertMaterial({ color: '#ff5a3a' })); fl.position.set(-.84, 3.0, 1.25); g.add(fl);
  g.add(lit(lampMat, [[.2, .14, .04, -.55, .95, -1.89], [.2, .14, .04, .55, .95, -1.89]]));
  const beaMat = new THREE.MeshBasicMaterial({ color: '#ffb020' }), bea = mesh(new THREE.BoxGeometry(.14, .12, .14), beaMat, false); bea.position.set(.3, 2.33, -.85); g.add(bea);
  const wg = cached('wheelA', () => new THREE.CylinderGeometry(ARGO_D.wheelR, ARGO_D.wheelR, .26, 14).rotateZ(Math.PI / 2)), hg = cached('hubA', () => new THREE.CylinderGeometry(.12, .12, .27, 8).rotateZ(Math.PI / 2));
  const wm = new THREE.MeshLambertMaterial({ color: '#2b2f32' }), hub = new THREE.MeshLambertMaterial({ color: '#8d969b' }), wheels = [];
  for (const sx of [-1, 1]) for (const z of [-1.1, -.37, .37, 1.1]) { const w = new THREE.Group(); w.add(mesh(wg, wm), mesh(hg, hub)); w.position.set(sx * ARGO_D.track / 2, .34, z); g.add(w); wheels.push(w); }
  const loopR = .34, straight = ARGO_D.half * 2, per = 2 * straight + 2 * Math.PI * loopR, nL = 34;
  const lugs = new THREE.InstancedMesh(cached('lug', () => vox([[.34, .07, .1, 0, 0, 0, '#1c1e20'], [.36, .03, .04, 0, .045, 0, '#2a2d30']])), bodyMatI, nL * 2); lugs.castShadow = true; g.add(lugs);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1), pv = new THREE.Vector3();
  let offL = 0, offR = 0;
  function placeSide(sideOff, sx, baseIdx) {
    for (let k = 0; k < nL; k++) {
      let u = ((k / nL) * per + sideOff) % per; if (u < 0) u += per; let y, z, an;
      if (u < straight) { z = -ARGO_D.half + u; y = .035; an = 0; }
      else if ((u -= straight) < Math.PI * loopR) { an = u / loopR; z = ARGO_D.half + Math.sin(an) * loopR; y = .34 - Math.cos(an) * (loopR - .035); }
      else if ((u -= Math.PI * loopR) < straight) { z = ARGO_D.half - u; y = .645; an = Math.PI; }
      else { u -= straight; an = Math.PI + u / loopR; z = -ARGO_D.half + Math.sin(an) * loopR; y = .34 - Math.cos(an) * (loopR - .035); }
      q.setFromEuler(e.set(-an, 0, 0));
      m4.compose(pv.set(sx * ARGO_D.track / 2, y, z), q, one); lugs.setMatrixAt(baseIdx + k, m4);
    }
  }
  function layLugs() {
    placeSide(offL, -1, 0);
    placeSide(offR, 1, nL);
    lugs.instanceMatrix.needsUpdate = true;
  }
  layLugs();
  const y0 = .96 - ARGO_D.cgH, seats = [{ p: new THREE.Vector3(0, y0, -.62), role: 'drive' }, { p: new THREE.Vector3(-.42, y0, .55), role: 'ride' }, { p: new THREE.Vector3(.42, y0, .55), role: 'ride' }];
  const doors = [new THREE.Vector3(-1.4, -ARGO_D.cgH, -.62), new THREE.Vector3(-1.4, -ARGO_D.cgH, .55), new THREE.Vector3(1.4, -ARGO_D.cgH, .55)];
  let t = 0, dashT = 0;
  return vehicle(root, -ARGO_D.cgH, seats, doors, paintMat, { wheels, lugs, flag: fl, beacon: { mat: beaMat, at: [[.3, 2.36 - ARGO_D.cgH, -.85]], mesh: bea } }, (dt, st = {}) => {
    const { speed = 0, steer = 0 } = st;
    t += dt;
    const turnV = steer * Math.min(1.4, Math.abs(speed) * 0.4), vL = speed + turnV, vR = speed - turnV;
    if (Math.abs(vL) > 1e-4 || Math.abs(vR) > 1e-4) {
      offL -= vL * dt; offR -= vR * dt; layLugs();
      for (let i = 0; i < wheels.length; i++) wheels[i].rotation.x -= (i < 4 ? vL : vR) * dt / ARGO_D.wheelR;
    }
    hbar.rotation.y = -steer * .52;
    fl.rotation.y = Math.sin(t * 3.1) * .35 + Math.sin(t * 7.3) * .08; bea.visible = (t * 1.4) % 1 < .5;
    if (st.inCab && (dashT -= dt) <= 0) { dashT = 0.12; drawArgoDash(st); }
  });
}
// ---------- tandem-axle deck trailer with an Argo strapped on (towed by the truck) ----------
//  local frame: origin = the coupler on the truck's hitch ball, forward −Z (toward the truck), the trailer trails along +Z.
//  TRAILER.L = coupler → axle centre (the no-slip point the trailer pivots about); TRAILER.h = ball height above ground.
const TRAILER_D = { L: 3.4, h: .58, wheelR: .33, half: 1.08, axles: [3.05, 3.75], deckTop: .62 };
function makeTrailer({ paint = '#3b4248', argoPaint = '#5c625f', cargo = true } = {}) {
  const root = new THREE.Group(), g = new THREE.Group(); g.position.y = -TRAILER_D.h; root.add(g);      // author in ground units
  const paintMat = new THREE.MeshLambertMaterial({ color: paint }), P = 'P', K = '#1f2326', S = '#a3abb0', Y = '#f2c300', D = TRAILER_D.deckTop;
  g.add(paintable([
    [.12, .1, .12, 0, .58, 0, S], [.16, .14, .34, 0, .58, .2, K],                                        // coupler on the ball
    [.08, .1, 1.5, -.42, .55, .9, P], [.08, .1, 1.5, .42, .55, .9, P], [.9, .1, .1, 0, .55, 1.25, P],    // A-frame tongue
    [.06, .42, .06, -.25, .34, .55, K], [.16, .04, .16, -.25, .12, .55, K], [.1, .08, .1, -.25, .6, .55, S],   // jack
    [.03, .03, .55, -.12, .5, .3, '#5b6166'], [.03, .03, .55, .12, .5, .3, '#5b6166'],                   // safety chains
    [2.0, .1, 4.4, 0, D - .05, 3.4, '#4a3a28'], ...Array.from({ length: 11 }, (_, i) => [2.0, .012, .03, 0, D + .002, 1.3 + i * .42, '#3a2c1d']),   // wood deck
    ...[-1, 1].map(sx => [.1, .16, 4.4, sx * 1.0, D - .08, 3.4, P]), [2.0, .16, .1, 0, D - .08, 1.2, P], [2.0, .16, .1, 0, D - .08, 5.6, P],     // frame
    ...[-1, 1].flatMap(sx => [[.32, .05, 1.5, sx * 1.15, .82, 3.4, P], [.32, .22, .05, sx * 1.15, .72, 2.66, P], [.32, .22, .05, sx * 1.15, .72, 4.14, P]]),   // fenders
    ...[-1, 1].map(sx => [.06, .06, 4.4, sx * .99, D + .2, 3.4, K]), ...[1.4, 2.5, 3.6, 4.7].flatMap(z => [[.06, .22, .06, -.99, D + .1, z, K], [.06, .22, .06, .99, D + .1, z, K]]),   // side rail
    [.08, .26, .05, -.95, D - .05, 5.72, K], [.08, .26, .05, .95, D - .05, 5.72, K],
    ...[-1, 1].map(sx => [.5, .03, .9, sx * .55, .35, 3.4, '#2b3136']),                                    // leaf springs
  ], paintMat));
  // ramp gate on a hinge at the deck's back edge: up for travel, down to the ground to load / unload
  const ramp = new THREE.Group(); ramp.position.set(0, D, 5.64); g.add(ramp);
  const RL = 1.6;                                                                            // ramp length: ~23° down to the ground
  ramp.add(mesh(vox([[2.0, RL, .05, 0, RL / 2, .02, '#2c3237'], ...Array.from({ length: 8 }, (_, i) => [1.9, .03, .06, 0, .1 + i * .2, .04, S]), [.08, RL, .07, -.96, RL / 2, .03, K], [.08, RL, .07, .96, RL / 2, .03, K]])));
  const RA = Math.asin(Math.min(.95, D / RL)), RAMP_DOWN = Math.PI / 2 + RA, Z_EDGE = 5.64, Z_FOOT = Z_EDGE + RL * Math.cos(RA);
  g.add(lit(redMat, [[.14, .08, .04, -.92, D - .1, 5.74], [.14, .08, .04, .92, D - .1, 5.74]]), lit(amberMat, [[.07, .05, .04, -1.28, .86, 2.64], [.07, .05, .04, 1.28, .86, 2.64]]));
  const tyre = cached('tyreTr', () => new THREE.CylinderGeometry(TRAILER_D.wheelR, TRAILER_D.wheelR, .22, 18).rotateZ(Math.PI / 2)), rim = cached('rimTr', () => new THREE.CylinderGeometry(.18, .18, .23, 10).rotateZ(Math.PI / 2)), hub = cached('hubTr', () => new THREE.BoxGeometry(.24, .05, .26));
  const tm = new THREE.MeshLambertMaterial({ color: '#17191b' }), rm = new THREE.MeshLambertMaterial({ color: '#c3c9cd' }), wheels = [];
  for (const z of TRAILER_D.axles) for (const sx of [-1, 1]) { const w = new THREE.Group(); w.add(mesh(tyre, tm), mesh(rim, rm), mesh(hub, tm)); w.position.set(sx * TRAILER_D.half, TRAILER_D.wheelR, z); g.add(w); wheels.push(w); }
  // the Argo, strapped down: four ratchet straps from the deck edge to the tub, chocks at the tracks
  let argo = null, strapsM = null;
  if (cargo) {
    argo = makeArgo({ paint: argoPaint }); argo.root.position.set(0, D + ARGO_D.cgH, 3.3); g.add(argo.root);
    const st = [];
    for (const [sx, z, tz] of [[-1, 1.9, 2.15], [1, 1.9, 2.15], [-1, 4.7, 4.45], [1, 4.7, 4.45]]) {
      st.push(strap(new THREE.Vector3(sx * .98, D + .02, z), new THREE.Vector3(sx * .78, D + .55, tz), .05, .012, Y));
      st.push(paintGeo(new THREE.BoxGeometry(.07, .05, .1).translate(sx * .9, D + .25, (z + tz) / 2), '#8d969b'));   // ratchet
    }
    st.push(vox([[.5, .1, .14, -.72, D + .05, 1.95, K], [.5, .1, .14, .72, D + .05, 1.95, K], [.5, .1, .14, -.72, D + .05, 4.62, K], [.5, .1, .14, .72, D + .05, 4.62, K]]));
    strapsM = mesh(mergeDispose(st)); g.add(strapsM);
  }
  let roll = 0;
  // the tracks ride the deck, then the ramp, then the ground: height under the front and back ends sets height and pitch
  const surf = z => z <= Z_EDGE ? D : z >= Z_FOOT ? 0 : D * (Z_FOOT - z) / (Z_FOOT - Z_EDGE), AH = 1.25;   // AH: half the track contact length
  function cargoAt(u) {
    if (!argo) return; const r = argo.root, z0 = 3.3, z1 = Z_FOOT + AH + 1.2, z = z0 + (z1 - z0) * u;
    const yf = surf(z - AH), yb = surf(z + AH);
    r.position.set(0, (yf + yb) / 2 + ARGO_D.cgH / Math.cos(Math.atan2(yf - yb, 2 * AH)), z);
    r.rotation.set(Math.atan2(yf - yb, 2 * AH), 0, 0);                                      // front higher → nose up
    if (strapsM) strapsM.visible = u < .02;
  }
  return { root, wheels, argo, paintMat, ramp, cargoAt, dispose() { disposeObj(root); }, setRamp: k => { ramp.rotation.x = RAMP_DOWN * k; }, setPaint: c => paintMat.color.set(c),
    update(dt, { speed = 0 } = {}) { roll -= speed * dt / TRAILER_D.wheelR; for (const w of wheels) w.rotation.x = roll; } };
}
// trailer kinematics: the axle can't slide sideways, so each step it is pulled straight toward the hitch (a tractrix).
// st: { x, z } axle position (world) — pass null to start straight behind. H: hitch (world), F: truck forward (world, unit).
// Returns the new state with yaw (heading the trailer faces), the hitch angle and whether it jackknifed (clamped at ~80°).
function towStep(st, H, F) {
  const L = TRAILER_D.L;
  if (!st) st = { x: H.x - F.x * L, z: H.z - F.z * L, jack: false };
  let dx = H.x - st.x, dz = H.z - st.z, d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
  const fl = Math.hypot(F.x, F.z) || 1, fx = F.x / fl, fz = F.z / fl;
  let ang = Math.atan2(fx * dz - fz * dx, fx * dx + fz * dz);          // hitch angle: trailer vs truck
  st.jack = Math.abs(ang) > 1.4;
  if (st.jack) { const a = Math.sign(ang) * 1.4, c = Math.cos(a), s = Math.sin(a); dx = fx * c - fz * s; dz = fx * s + fz * c; ang = a; }
  st.x = H.x - dx * L; st.z = H.z - dz * L; st.dx = dx; st.dz = dz; st.ang = ang;
  return st;
}
// place a trailer: coupler on H, axle on the ground at st (gL / gR: ground heights under the left / right wheels)
function poseTrailer(tr, st, H, gL, gR) {
  const r = tr.root, R = TRAILER_D, ay = (gL + gR) / 2 + R.wheelR;
  r.position.copy(H); r.up.set(0, 1, 0);
  r.lookAt(st.x, ay + (R.h - R.wheelR), st.z);           // +Z toward the axle; lifted by (ball − axle height) so a level ball and axle give a level deck
  r.rotateZ(Math.atan2(gR - gL, R.half * 2));
}

export { TRK_D, ARGO_D, TRAILER_D, makeTruck, makeArgo, makeTrailer, towStep, poseTrailer };
