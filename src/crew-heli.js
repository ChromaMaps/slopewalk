// AS350 utility helicopter & glass cockpit avionics (src/crew-heli.js)
import * as THREE from 'three';
import { paintGeo, mergeDispose, vox, plain, bodyMat, glassMat, lampMat, redMat, amberMat, greenMat, scrMat, cached, mesh, paintable, lit, vehicle } from './crew-vox.js';

const HELI_D = { skidH: 1.35, rotorR: 5.1 };
function makeHeli({ paint = '#d8453c', trim = '#f1f2ee' } = {}) {
  const root = new THREE.Group(), g = new THREE.Group(); g.position.y = -HELI_D.skidH; root.add(g);
  const paintMat = new THREE.MeshLambertMaterial({ color: paint });
  const R = 'P', W = trim, K = '#2b3136', I = '#3d454b', F = '#22272c';
  g.add(paintable([
    // ---- hollow utility fuselage shell (open cockpit, true chin-bubble windows, hollow rear cabin) ----
    [1.76, .24, 3.25, 0, 1.00, .15, R], [1.76, .04, 3.20, 0, 1.13, .12, F],                                              // subfloor belly pan + dark ribbed cabin floor
    [.44, .34, .48, 0, 1.24, -1.72, R], [1.42, .12, .22, 0, 1.09, -1.86, R], [.46, .05, .52, 0, 1.42, -1.72, '#1d2226'], // narrow centre nose keel + lower nose lip (leaves L/R chin bubbles open!)
    ...[-1, 1].flatMap(sx => [
      [.06, .44, 1.22, sx * .91, 1.34, -.86, R], [.05, .06, .34, sx * .90, 1.15, -1.58, R],                               // front lower door sills + lower side-chin sill
      [.06, .52, 2.02, sx * .91, 1.38, .75, R],                                                                          // rear lower cabin sidewalls
      [.025, .07, 3.28, sx * .945, 1.50, .14, W],                                                                        // exterior white trim stripe
      [.075, .82, .085, sx * .90, 2.00, -.26, R],                                                                        // B-pillar door posts
      [.06, .14, 1.26, sx * .91, 2.34, .38, R],                                                                          // rear side-window upper header
      [.06, .76, .74, sx * .91, 2.01, 1.39, R],                                                                          // aft cabin / engine-bay side fairing
      [.05, .74, .05, sx * .88, 2.01, -1.68, R],                                                                         // slim front corner canopy mullions
      [.04, .54, .04, sx * .86, 1.38, -1.66, '#1e2328'],                                                                 // chin-bubble corner frames
    ]),
    [1.82, 1.28, .08, 0, 1.76, 1.72, R], [1.74, 1.18, .03, 0, 1.75, 1.66, '#292f35'],                                    // rear cabin bulkhead (exterior + padded interior)
    [.04, .78, .04, 0, 2.00, -1.76, R], [1.82, .055, .06, 0, 2.40, -1.74, R], [1.80, .06, .08, 0, 2.42, -.24, R],       // center windscreen post + canopy headers
    [1.68, .04, 1.94, 0, 2.41, .75, '#2b3136'], [1.66, .10, 1.92, 0, 2.48, .75, R],                                      // rear cabin headliner + roof shell
    [.96, .5, 1.7, 0, 2.75, .75, W], [.6, .3, .8, 0, 2.65, -.1, R], [.26, .2, .34, 0, 2.86, 1.66, K], [.16, .26, .16, 0, 3.0, .3, K],
    [.7, .6, 1.4, 0, 2.0, 2.4, R], [.5, .45, 2.0, 0, 1.92, 4.0, R], [.34, .32, 2.3, 0, 1.86, 6.1, R], [.36, .06, 5.6, 0, 1.92, 4.6, W],
    [.08, 1.3, .75, 0, 2.3, 7.0, R], [.08, .5, .4, 0, 1.45, 7.05, R], [1.7, .06, .38, 0, 1.82, 6.2, W], ...[-1, 1].map(sx => [.05, .3, .3, sx * .85, 1.86, 6.2, R]),
    ...[-1, 1].flatMap(sx => [[.07, .8, .07, sx * .88, .45, -.6, K], [.07, .8, .07, sx * .88, .45, .85, K]]), [1.82, .07, .07, 0, .82, -.6, K], [1.82, .07, .07, 0, .82, .85, K],
    // ---- authentic narrow Bell 407 / AS350 instrument binnacle (leaves wide L/R chin-bubble visibility!) ----
    [1.08, .30, .14, .04, 1.72, -1.42, '#22272c'], [.96, .24, .28, .04, 1.67, -1.58, '#171b1f'],                         // narrow instrument binnacle + forward shroud
    [1.14, .028, .20, .04, 1.88, -1.41, '#191d21'], [1.10, .016, .018, .04, 1.865, -1.315, '#3a4249'],                   // matte glareshield coaming + brow lip
    [.56, .12, .10, .04, 1.52, -1.39, '#23282e'],                                                                        // lower switch bar under binnacle
    ...Array.from({ length: 8 }, (_, i) => [.02, .036, .024, -.19 + i * .066, 1.52, -1.33, i === 7 ? '#d8261d' : '#cfd6dc']),
    // center pedestal (sloped slightly aft, sits cleanly between pilot & co-pilot knees)
    [.32, .42, .64, 0, 1.36, -1.04, '#262c31'], [.33, .03, .65, 0, 1.585, -1.04, '#181c20'],
    [.30, .28, .32, 0, 1.32, -1.48, '#1d2226'],                                                                          // forward pedestal knee support into nose keel
    ...[[-.12, -.80], [.12, -.80], [-.12, -1.26], [.12, -1.26]].map(([x, z]) => [.026, .02, .026, x, 1.605, z, '#8f989e']),
    // front pilot/co-pilot seats (bolstered cushions, backrests, headrests, 4-pt harnesses) + rear passenger bench
    ...[-1, 1].flatMap(sx => [
      [.54, .11, .50, sx * .45, 1.19, -.55, I], [.54, .58, .11, sx * .45, 1.51, -.26, I],
      [.28, .14, .09, sx * .45, 1.86, -.24, '#2d3439'],
      [.045, .42, .02, sx * .45 - .14, 1.55, -.325, '#1a1e22'], [.045, .42, .02, sx * .45 + .14, 1.55, -.325, '#1a1e22'],
      [.05, .14, .46, sx * .45 + sx * .25, 1.24, -.55, '#31383e'],                                                       // outer thigh bolster
    ]),
    [1.62, .12, .48, 0, 1.19, .74, I], [1.62, .58, .12, 0, 1.51, 1.03, I],
    ...[-.52, 0, .52].map(x => [.28, .13, .09, x, 1.85, 1.05, '#2d3439']),                                               // rear bench headrests
    // door window rails, interior pull handles, red quick-release door latches, vent frames, B-pillar grab handles
    ...[-1, 1].flatMap(sx => [
      [.04, .04, 1.44, sx * .89, 1.58, -.97, '#1d2226'], [.04, .04, 1.44, sx * .89, 2.38, -.97, '#1d2226'],
      [.035, .26, .035, sx * .84, 2.02, -.34, '#24292e'],                                                                // B-pillar grab handles
      [.03, .036, .18, sx * .86, 1.52, -.66, '#1a1e22'], [.032, .032, .085, sx * .85, 1.56, -.86, '#d8261d'],            // door pull bar + red release latch
      [.022, .14, .16, sx * .885, 1.80, -1.14, '#2f373e'],                                                               // sliding vent window bezel
    ]),
    // overhead switch console spine between the two roof skylights + guarded red rotor brake lever
    [.34, .07, 1.42, 0, 2.39, -.98, '#23282d'], [.36, .02, 1.44, 0, 2.35, -.98, '#161a1e'],
    ...Array.from({ length: 6 }, (_, i) => [.02, .028, .02, -.09 + (i % 3) * .09, 2.33, -1.35 + Math.floor(i / 3) * .16, '#cfd6db']),
    [.035, .045, .28, .08, 2.31, -.56, '#262b30'], [.048, .048, .10, .08, 2.28, -.70, '#d8261d'],                        // guarded red rotor-brake lever
    // co-pilot aviation headset on left seat + yellow field clipboard beside pedestal + fire extinguisher on left B-pillar
    [.18, .028, .14, -.45, 1.32, -.55, '#191d21'], [.048, .085, .085, -.54, 1.27, -.55, '#1b2024'], [.048, .085, .085, -.36, 1.27, -.55, '#1b2024'], [.018, .018, .12, -.36, 1.26, -.64, '#111417'],
    [.022, .24, .30, -.18, 1.38, -.82, '#f2c300'], [.014, .20, .25, -.195, 1.38, -.82, '#eef2f5'],                       // yellow clipboard + field sheet
    [.088, .32, .088, -.80, 1.48, -.28, '#c82820'], [.04, .075, .04, -.80, 1.67, -.28, '#171a1d'], [.094, .028, .094, -.80, 1.46, -.28, '#aeb6bc'],   // fire extinguisher
    // rear cabin gear behind bench (yellow Pelican gear case + orange survey tripod bag)
    [.56, .24, .36, -.36, 1.28, 1.32, '#e8b923'], [.58, .04, .38, -.36, 1.41, 1.32, '#c99c14'],
    [.84, .16, .18, .28, 1.23, 1.36, '#e06224'], [.18, .17, .19, .62, 1.23, 1.36, '#1c2024'],
  ], paintMat));
  // ---- animated cockpit controls: S-curved dual cyclics, pilot collective w/ twist throttle, dual anti-torque pedals ----
  const cyclicGeo = cached('heliCyclic2', () => vox([
    [.13, .06, .13, 0, .03, 0, '#161a1e'], [.036, .18, .036, 0, .14, .02, K],                                           // rubber floor boot + lower shaft
    [.034, .22, .034, 0, .32, .06, K], [.032, .12, .032, 0, .45, .03, K],                                               // S-curved upper column
    [.058, .13, .068, 0, .54, .02, '#111417'], [.026, .026, .026, 0, .615, .03, '#d8261d'],                              // utility grip + red PTT/trim hat
    [.022, .022, .022, -.024, .595, -.005, '#f2c300'],                                                                   // yellow force-trim switch
  ]));
  const cyclic = new THREE.Group(); cyclic.position.set(.45, 1.15, -.92); cyclic.add(mesh(cyclicGeo));
  const cyclicCo = new THREE.Group(); cyclicCo.position.set(-.45, 1.15, -.92); cyclicCo.add(mesh(cyclicGeo));
  g.add(cyclic, cyclicCo);
  const collective = new THREE.Group(); collective.position.set(.18, 1.23, -.48); g.add(collective);
  collective.add(mesh(cached('heliColl2', () => vox([
    [.08, .08, .10, 0, 0, 0, '#161a1e'], [.042, .042, .40, 0, .045, -.20, K],                                           // boot + main shaft
    [.058, .058, .04, 0, .065, -.34, '#707a82'], [.064, .064, .14, 0, .082, -.44, '#111417'],                            // friction collar + twist throttle grip
    [.085, .055, .075, -.018, .102, -.52, '#24292e'], [.02, .02, .02, -.018, .135, -.52, '#f2c300'],                     // switch box head
  ]))));
  const pedalGeo = cached('heliPedal2', () => vox([
    [.022, .11, .022, 0, .05, -.03, '#6c767e'], [.095, .03, .16, 0, .015, 0, '#3b4146'], [.08, .07, .022, 0, .065, -.065, '#869098'],
  ]));
  const pedalL = new THREE.Group(); pedalL.position.set(.33, 1.19, -1.32); pedalL.add(mesh(pedalGeo));
  const pedalR = new THREE.Group(); pedalR.position.set(.57, 1.19, -1.32); pedalR.add(mesh(pedalGeo));
  const pedalCL = new THREE.Group(); pedalCL.position.set(-.57, 1.19, -1.32); pedalCL.add(mesh(pedalGeo));
  const pedalCR = new THREE.Group(); pedalCR.position.set(-.33, 1.19, -1.32); pedalCR.add(mesh(pedalGeo));
  g.add(pedalL, pedalR, pedalCL, pedalCR);
  // standby magnetic whiskey compass housing on center windscreen post
  g.add(mesh(cached('heliCompBox', () => vox([[.115, .085, .085, 0, 2.15, -1.70, '#181c20'], [.028, .028, .06, 0, 2.15, -1.75, '#2b3136']]))));
  // clean separate window panes (windscreen, L/R doors, L/R chin bubbles, twin roof skylights, rear cabin windows) — no boxy cube artifacts
  const glass = glassMat.clone(); glass.side = THREE.DoubleSide;
  g.add(mesh(plain([
    [1.76, .76, .016, 0, 2.01, -1.75],                                                                                   // front windscreen
    [.016, .76, 1.44, -.90, 2.01, -.98], [.016, .76, 1.44, .90, 2.01, -.98],                                             // L & R front door windows
    [.58, .44, .016, -.54, 1.38, -1.76], [.58, .44, .016, .54, 1.38, -1.76],                                             // L & R open front chin-bubble windows!
    [.016, .44, .30, -.90, 1.38, -1.60], [.016, .44, .30, .90, 1.38, -1.60],                                             // L & R lower door side-chin windows!
    [.62, .018, 1.44, -.52, 2.41, -.98], [.62, .018, 1.44, .52, 2.41, -.98],                                             // L & R overhead skylights flanking console
    [.016, .58, 1.18, -.91, 1.96, .40], [.016, .58, 1.18, .91, 1.96, .40],                                               // L & R rear cabin windows
  ]), glass, false));
  const sk = cached('skid', () => new THREE.CylinderGeometry(.065, .065, 3.0, 8).rotateX(Math.PI / 2)), tip = cached('skidTip', () => new THREE.CylinderGeometry(.065, .065, .5, 8).rotateX(-(Math.PI / 2 - .6)));
  for (const sx of [-1, 1]) { const a = mesh(sk); a.position.set(sx * .95, .065, .15); const b = mesh(tip); b.position.set(sx * .95, .206, -1.556); g.add(a, b); }
  // glass cockpit: narrow binnacle main panel + glareshield annunciators + center pedestal GPS/radio stack + standby compass + backlit overhead panel
  const pc = document.createElement('canvas'); pc.width = 1024; pc.height = 176; const pg = pc.getContext('2d');
  const ptex = new THREE.CanvasTexture(pc); ptex.colorSpace = THREE.SRGBColorSpace; ptex.anisotropy = 4;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(1.02, .252), new THREE.MeshBasicMaterial({ map: ptex, toneMapped: false })); face.position.set(.04, 1.72, -1.348); g.add(face);
  // live belly / skid-landing PIP camera inset cleanly inside the left MFD bezel (auto on low-AGL approach or press B)
  const bellyPipMesh = new THREE.Mesh(cached('heliBellyG', () => new THREE.PlaneGeometry(.285, .220)), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  bellyPipMesh.position.set(-.315, 1.72, -1.345); bellyPipMesh.visible = false; g.add(bellyPipMesh);
  const bellyPipHud = new THREE.Mesh(cached('heliBellyG', () => new THREE.PlaneGeometry(.285, .220)), cached('heliBellyHudM', () => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256; const x = c.getContext('2d');
    x.fillStyle = 'rgba(6,12,16,.68)'; x.fillRect(0, 0, 256, 26);
    x.fillStyle = '#4fd1c5'; x.font = '700 13px monospace'; x.textAlign = 'left'; x.fillText('BELLY CAM', 10, 18);
    x.fillStyle = '#ffd27a'; x.textAlign = 'right'; x.fillText('B · MAP', 246, 18);
    x.strokeStyle = 'rgba(79,209,197,.82)'; x.lineWidth = 2;
    x.beginPath(); x.arc(128, 134, 34, 0, 7); x.stroke();
    x.beginPath(); x.moveTo(128, 86); x.lineTo(128, 114); x.moveTo(128, 154); x.lineTo(128, 182);
    x.moveTo(80, 134); x.lineTo(108, 134); x.moveTo(148, 134); x.lineTo(176, 134); x.stroke();
    // skid alignment guide rails
    x.strokeStyle = 'rgba(255,210,122,.72)'; x.lineWidth = 2; x.setLineDash([6, 5]);
    x.beginPath(); x.moveTo(46, 54); x.lineTo(46, 224); x.moveTo(210, 54); x.lineTo(210, 224); x.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false });
  }));
  bellyPipHud.position.set(-.315, 1.72, -1.343); bellyPipHud.visible = false; g.add(bellyPipHud);
  const bellyPip = { mesh: bellyPipMesh, hud: bellyPipHud };
  const gc2 = document.createElement('canvas'); gc2.width = 512; gc2.height = 48; const gg2 = gc2.getContext('2d');
  const gtex = new THREE.CanvasTexture(gc2); gtex.colorSpace = THREE.SRGBColorSpace;
  const glareLed = new THREE.Mesh(new THREE.PlaneGeometry(.50, .042), new THREE.MeshBasicMaterial({ map: gtex, toneMapped: false }));
  glareLed.position.set(.28, 1.902, -1.345); glareLed.rotation.x = -.15; g.add(glareLed);
  const cc2 = document.createElement('canvas'); cc2.width = 256; cc2.height = 96; const cg2 = cc2.getContext('2d');
  const ctex = new THREE.CanvasTexture(cc2); ctex.colorSpace = THREE.SRGBColorSpace;
  const compFace = new THREE.Mesh(new THREE.PlaneGeometry(.098, .05), new THREE.MeshBasicMaterial({ map: ctex, toneMapped: false }));
  compFace.position.set(0, 2.15, -1.656); g.add(compFace);
  const pdc = document.createElement('canvas'); pdc.width = 256; pdc.height = 384; const pdg = pdc.getContext('2d');
  const pdtex = new THREE.CanvasTexture(pdc); pdtex.colorSpace = THREE.SRGBColorSpace;
  const pedFace = new THREE.Mesh(new THREE.PlaneGeometry(.26, .54), new THREE.MeshBasicMaterial({ map: pdtex, toneMapped: false }));
  pedFace.position.set(0, 1.603, -1.04); pedFace.rotation.x = -Math.PI / 2; g.add(pedFace);
  const ohFace = new THREE.Mesh(new THREE.PlaneGeometry(.28, .92), cached('heliOhM', () => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 640; const x = c.getContext('2d');
    x.fillStyle = '#12161a'; x.fillRect(0, 0, 256, 640);
    x.strokeStyle = '#39444d'; x.lineWidth = 3; x.strokeRect(6, 6, 244, 628);
    x.fillStyle = '#9fb6c4'; x.font = '700 16px monospace'; x.textAlign = 'center'; x.fillText('OVERHEAD SYSTEM', 128, 34);
    const groups = [['ELECTRICAL', ['BATT', 'GEN', 'BUS1', 'AVION']], ['FUEL / ENG', ['BOOST', 'VALVE', 'IGN', 'PITOT']], ['EXT LIGHTING', ['NAV', 'STROBE', 'BEAC', 'LDG']]];
    groups.forEach(([title, labs], gi) => {
      const y0 = 64 + gi * 145;
      x.fillStyle = '#1b2228'; x.fillRect(16, y0, 224, 128);
      x.fillStyle = '#ffd27a'; x.font = '700 13px monospace'; x.textAlign = 'left'; x.fillText(title, 26, y0 + 22);
      labs.forEach((lb, i) => {
        const sx = 28 + i * 52, sy = y0 + 44;
        x.fillStyle = '#090c0f'; x.fillRect(sx, sy, 38, 52);
        x.fillStyle = i < 3 ? '#24c96b' : '#4a5560'; x.fillRect(sx + 6, sy + 8, 26, 12);
        x.fillStyle = '#d9e4ea'; x.font = '700 11px monospace'; x.textAlign = 'center'; x.fillText(lb, sx + 19, sy + 72);
      });
    });
    x.fillStyle = '#1b2228'; x.fillRect(16, 504, 224, 114);
    x.fillStyle = '#ff6d5a'; x.font = '700 14px monospace'; x.textAlign = 'center'; x.fillText('CIRCUIT BREAKERS', 128, 528);
    for (let r = 0; r < 2; r++) for (let col = 0; col < 7; col++) {
      x.fillStyle = '#2e363d'; x.beginPath(); x.arc(36 + col * 30, 558 + r * 32, 9, 0, 7); x.fill();
      x.fillStyle = '#d4dde3'; x.beginPath(); x.arc(36 + col * 30, 558 + r * 32, 4, 0, 7); x.fill();
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({ map: t, toneMapped: false });
  }));
  ohFace.position.set(0, 2.338, -1.16); ohFace.rotation.x = Math.PI / 2; g.add(ohFace);
  const panel = { tex: ptex, draw(st) {
    const s = st || {};
    drawPanel(pg, s); ptex.needsUpdate = true;
    drawHeliAux(gg2, cg2, pdg, s); gtex.needsUpdate = true; ctex.needsUpdate = true; pdtex.needsUpdate = true;
  } };
  panel.draw({});
  const dot = (m, x, y, z, r = .08) => { const o = new THREE.Mesh(new THREE.BoxGeometry(r, r, r), m); o.position.set(x, y, z); g.add(o); return o; };
  dot(redMat, -.98, 1.45, .1); dot(greenMat, .98, 1.45, .1); dot(lampMat, 0, .9, -1.7, .14);
  const tailLight = dot(new THREE.MeshBasicMaterial({ color: '#ffffff' }), 0, 1.86, 7.42), beacon = dot(new THREE.MeshBasicMaterial({ color: '#ff3020' }), 0, 3.05, 1.45, .12);
  const blades = new THREE.Group(); blades.position.set(0, 3.12, .3); g.add(blades);
  blades.add(mesh(vox([[HELI_D.rotorR * 2, .05, .3, 0, 0, 0, K], [.36, .14, .36, 0, 0, 0, '#3b4146'], [.06, .1, .06, .16, -.1, 0, '#9aa3a8'], [.06, .1, .06, -.16, -.1, 0, '#9aa3a8']])));
  const disc = new THREE.Mesh(new THREE.CircleGeometry(HELI_D.rotorR, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#1a1f24', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
  disc.position.copy(blades.position); g.add(disc);
  const tail = new THREE.Group(); tail.position.set(.14, 2.3, 7.15); g.add(tail); tail.add(mesh(vox([[.04, 1.45, .12, 0, 0, 0, K], [.04, .12, 1.45, 0, 0, 0, K]])));
  const y0 = 1.24 - HELI_D.skidH;
  const seats = [{ p: new THREE.Vector3(.40, y0, -.62), role: 'drive' }, { p: new THREE.Vector3(-.40, y0, -.62), role: 'ride' }, { p: new THREE.Vector3(-.42, y0, .68), role: 'ride' }, { p: new THREE.Vector3(.42, y0, .68), role: 'ride' }];
  const doors = seats.map(s => new THREE.Vector3(Math.sign(s.p.x) * 1.6, -HELI_D.skidH, s.p.z));
  // light anchors in the body frame, for the glow sprites (port, starboard, tail, beacon)
  const lights = [[-.98, .1, .1], [.98, .1, .1], [0, .51, 7.42], [0, 1.7, 1.45]];
  let a = 0, t = 0;
  const controls = { cyclic, cyclicCo, collective, pedalL, pedalR, pedalCL, pedalCR };
  return vehicle(root, -HELI_D.skidH, seats, doors, paintMat, { rotor: blades, disc, tail, tailLight, beacon, lights, glass, panel, controls, bellyPip }, (dt, { rotor = 1 } = {}) => {
    t += dt; a += dt * rotor * 26; blades.rotation.y = -a; tail.rotation.x = a * 4.5; disc.material.opacity = .14 * rotor; beacon.visible = (t * 1.6) % 1 < .15; });
}
// auxiliary cockpit displays: glareshield annunciators, standby whiskey compass, center pedestal GPS/comm stack
function drawHeliAux(gg, cg, pg, st) {
  const n = v => (isFinite(v) ? v : 0);
  const hdg = ((n(st.hdg) % 360) + 360) % 360, agl = n(st.agl), vs = n(st.vs), kt = n(st.kt), slope = st.slope;
  const landed = !!st.landed, rpm = st.rpm == null ? 1 : st.rpm;
  const warnSlope = isFinite(slope) && slope > 7.5 && agl < 6;
  const lowAgl = !landed && agl > 0.5 && agl < 12 && vs < -1.5;
  const caut = warnSlope || lowAgl || vs < -5;
  // 1. Glareshield annunciators (512 × 48)
  gg.fillStyle = '#0d1013'; gg.fillRect(0, 0, 512, 48);
  const pills = [
    ['MASTER CAUT', caut ? '#ff9d1a' : '#252a2f', caut ? '#161005' : '#556068'],
    ['LOW AGL', lowAgl ? '#ff4a3d' : '#252a2f', lowAgl ? '#fff' : '#556068'],
    ['SLOPE', warnSlope ? '#ffb020' : '#252a2f', warnSlope ? '#161005' : '#556068'],
    [landed ? 'SKIDS DN' : 'ROTOR OK', landed ? '#286078' : (rpm > 0.85 ? '#1c5a34' : '#6b221e'), landed ? '#7ce8ff' : (rpm > 0.85 ? '#6dff9b' : '#ffb8b0')],
  ];
  pills.forEach(([lb, bg, fg], i) => {
    const x = 6 + i * 126;
    gg.fillStyle = bg; gg.fillRect(x, 6, 120, 36);
    gg.strokeStyle = 'rgba(255,255,255,.12)'; gg.lineWidth = 1; gg.strokeRect(x, 6, 120, 36);
    gg.fillStyle = fg; gg.font = '700 15px monospace'; gg.textAlign = 'center'; gg.fillText(lb, x + 60, 29);
  });
  // 2. Standby whiskey compass (256 × 96)
  cg.fillStyle = '#070a0d'; cg.fillRect(0, 0, 256, 96);
  cg.strokeStyle = '#33404a'; cg.lineWidth = 3; cg.strokeRect(3, 3, 250, 90);
  const pxPerDeg = 2.6, baseDeg = Math.floor(hdg / 10) * 10;
  cg.save(); cg.beginPath(); cg.rect(8, 8, 240, 80); cg.clip();
  for (let d = baseDeg - 50; d <= baseDeg + 50; d += 5) {
    const dd = ((d % 360) + 360) % 360, off = (d - hdg) * pxPerDeg, x = 128 + off;
    const major = dd % 10 === 0;
    cg.strokeStyle = '#dce8ef'; cg.lineWidth = major ? 2 : 1;
    cg.beginPath(); cg.moveTo(x, 66); cg.lineTo(x, major ? 82 : 76); cg.stroke();
    if (dd % 30 === 0) {
      const lbl = dd === 0 ? 'N' : dd === 90 ? 'E' : dd === 180 ? 'S' : dd === 270 ? 'W' : String(dd / 10);
      cg.fillStyle = dd === 0 ? '#ff684a' : '#eef5f8'; cg.font = '700 22px monospace'; cg.textAlign = 'center'; cg.fillText(lbl, x, 54);
    }
  }
  cg.restore();
  cg.strokeStyle = '#ff9f1a'; cg.lineWidth = 3; cg.beginPath(); cg.moveTo(128, 6); cg.lineTo(128, 88); cg.stroke();
  // 3. Center pedestal GPS / Comm / Transponder stack (256 × 384)
  pg.fillStyle = '#0e1216'; pg.fillRect(0, 0, 256, 384);
  const box = (y, h, title) => {
    pg.fillStyle = '#1b2127'; pg.fillRect(8, y, 240, h);
    pg.fillStyle = '#05080b'; pg.fillRect(14, y + 22, 228, h - 28);
    pg.fillStyle = '#8fa3ae'; pg.font = '700 12px monospace'; pg.textAlign = 'left'; pg.fillText(title, 16, y + 16);
  };
  box(8, 128, 'FIELD GPS · UTM');
  pg.fillStyle = '#5dff8f'; pg.font = '700 18px monospace'; pg.textAlign = 'left';
  pg.fillText(`E ${Math.round(n(st.E))}`, 24, 58);
  pg.fillText(`N ${Math.round(n(st.N))}`, 24, 84);
  pg.fillStyle = '#8fe2ff'; pg.font = '600 15px monospace';
  pg.fillText(`GS ${Math.round(kt)} KT  HDG ${String(Math.round(hdg)).padStart(3, '0')}°`, 24, 114);
  box(146, 110, 'VHF / FM FIELD COMM');
  pg.fillStyle = '#ffb020'; pg.font = '700 20px monospace';
  pg.fillText('AIR  123.450', 24, 198);
  pg.fillStyle = '#7ce8ff'; pg.fillText('FM1  154.680', 24, 232);
  box(266, 110, 'AUDIO / XPDR · ICS');
  ['COM1', 'FM1', 'ICS', 'MKR'].forEach((l, i) => {
    const x = 22 + i * 54;
    pg.fillStyle = i < 3 ? '#185432' : '#252c33'; pg.fillRect(x, 298, 46, 26);
    pg.fillStyle = i < 3 ? '#6dff9b' : '#6c7983'; pg.font = '700 12px monospace'; pg.textAlign = 'center'; pg.fillText(l, x + 23, 315);
  });
  pg.fillStyle = '#5dff8f'; pg.font = '700 17px monospace'; pg.textAlign = 'left';
  pg.fillText('XPDR 1200  ALT', 24, 356);
}
// instruments, drawn on the heli panel canvas (1024 × 176). st: { pitch, roll (rad), kt, alt (m), agl (m), hdg (°), vs (m/s), nr, tq (%), E, N }
function drawPanel(g, st) {
  const W = 1024, H = 176, n = v => (isFinite(v) ? v : 0);
  const pitch = n(st.pitch), roll = n(st.roll), kt = n(st.kt), alt = n(st.alt), agl = n(st.agl), hdg = ((n(st.hdg) % 360) + 360) % 360, vs = n(st.vs), nr = st.nr == null ? 100 : st.nr, tq = n(st.tq);
  g.fillStyle = '#0a0d0f'; g.fillRect(0, 0, W, H);
  const bez = (x, w) => { g.fillStyle = '#1d2226'; g.fillRect(x, 4, w, H - 8); g.fillStyle = '#04070a'; g.fillRect(x + 7, 11, w - 14, H - 22); for (let i = 0; i < 6; i++) { g.fillStyle = '#353c42'; g.fillRect(x + 14 + i * ((w - 40) / 5), H - 8, 12, 4); } };
  const txt = (t, x, y, c = '#e9f2f6', f = '600 15px monospace', a = 'left') => { g.fillStyle = c; g.font = f; g.textAlign = a; g.fillText(t, x, y); };
  // ---- MFD: moving map, north up, track line and range rings ----
  bez(6, 300); g.save(); g.beginPath(); g.rect(13, 11, 286, H - 22); g.clip();
  g.fillStyle = '#0d1a14'; g.fillRect(13, 11, 286, H - 22);
  const cx = 156, cy = 92, e0 = n(st.E), n0 = n(st.N);
  g.strokeStyle = 'rgba(120,200,150,.16)'; g.lineWidth = 1;
  for (let k = -6; k <= 6; k++) { const gx = cx + ((k * 100 - (e0 % 100)) * 0.35), gy = cy + ((k * 100 + (n0 % 100)) * 0.35); g.beginPath(); g.moveTo(gx, 11); g.lineTo(gx, H); g.stroke(); g.beginPath(); g.moveTo(13, gy); g.lineTo(300, gy); g.stroke(); }
  g.strokeStyle = 'rgba(120,220,255,.45)'; for (const r of [30, 60]) { g.beginPath(); g.arc(cx, cy, r, 0, 7); g.stroke(); }
  g.save(); g.translate(cx, cy); g.rotate(hdg * Math.PI / 180);
  g.strokeStyle = '#ff4fd8'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -80); g.stroke();
  g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(0, -9); g.lineTo(7, 7); g.lineTo(0, 3); g.lineTo(-7, 7); g.closePath(); g.fill(); g.restore();
  txt('N', cx, 26, '#9fe6b8', '700 13px monospace', 'center'); txt('MAP  0.25 NM', 20, H - 18, '#9fe6b8', '600 12px monospace');
  txt(`E ${Math.round(e0)}`, 292, 28, '#cfe8ff', '600 12px monospace', 'right'); txt(`N ${Math.round(n0)}`, 292, 43, '#cfe8ff', '600 12px monospace', 'right');
  g.restore();
  // ---- middle: warning lights, rotor / torque dials, fuel, radios ----
  bez(316, 392);
  const ann = [['ENG', 0], ['XMSN', 0], ['FUEL', 0], ['GEN', 1], ['BATT', 1], ['CHIP', 0], ['DOOR', 0], ['LITS', 1]];
  ann.forEach(([t, on], i) => { const x = 328 + i * 46.5; g.fillStyle = on ? '#123d1f' : '#1c1f22'; g.fillRect(x, 16, 42, 20); txt(t, x + 21, 31, on ? '#5dff8f' : '#59626a', '700 11px monospace', 'center'); });
  const dial = (x, y, r, v, lo, hi, lab, unit) => {
    g.lineWidth = 6; g.strokeStyle = '#2b3237'; g.beginPath(); g.arc(x, y, r, Math.PI * .75, Math.PI * 2.25); g.stroke();
    g.strokeStyle = '#2fd16a'; g.beginPath(); g.arc(x, y, r, Math.PI * .75 + (lo / 120) * Math.PI * 1.5, Math.PI * .75 + (hi / 120) * Math.PI * 1.5); g.stroke();
    const a = Math.PI * .75 + Math.min(120, Math.max(0, v)) / 120 * Math.PI * 1.5;
    g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * (r - 4), y + Math.sin(a) * (r - 4)); g.stroke();
    txt(Math.round(v) + unit, x, y + r * .72, '#ffffff', '700 15px monospace', 'center'); txt(lab, x, y + r + 16, '#8fa3ae', '600 11px monospace', 'center');
  };
  dial(378, 92, 34, nr, 95, 104, 'NR', '%'); dial(466, 92, 34, tq, 20, 85, 'TQ', '%');
  g.fillStyle = '#1c1f22'; g.fillRect(522, 50, 18, 92); g.fillStyle = '#2fd16a'; g.fillRect(522, 50 + 92 * .28, 18, 92 * .72); txt('FUEL', 531, 156, '#8fa3ae', '600 10px monospace', 'center');
  g.fillStyle = '#0c0f11'; g.fillRect(556, 48, 140, 92);
  txt('COM1', 564, 66, '#8fa3ae', '600 11px monospace'); txt('123.450', 690, 66, '#ffb020', '700 17px monospace', 'right');
  txt('NAV1', 564, 92, '#8fa3ae', '600 11px monospace'); txt('113.90', 690, 92, '#ffb020', '700 17px monospace', 'right');
  txt('XPDR', 564, 118, '#8fa3ae', '600 11px monospace'); txt('1200', 690, 118, '#5dff8f', '700 17px monospace', 'right');
  txt('ALT', 564, 134, '#59626a', '600 10px monospace');
  // ---- PFD: attitude ball, speed tape, altitude tape, heading ----
  bez(716, 302); g.save(); g.beginPath(); g.rect(723, 11, 288, H - 22); g.clip();
  const ax = 867, ay = 88, ppd = 3.2;
  g.save(); g.translate(ax, ay); g.rotate(-roll); g.translate(0, pitch * 180 / Math.PI * ppd);
  g.fillStyle = '#2f6fcf'; g.fillRect(-400, -400, 800, 400); g.fillStyle = '#7a4f2a'; g.fillRect(-400, 0, 800, 400);
  g.strokeStyle = '#ffffff'; g.lineWidth = 2; g.beginPath(); g.moveTo(-400, 0); g.lineTo(400, 0); g.stroke();
  g.lineWidth = 1.5; for (let d = -30; d <= 30; d += 10) { if (!d) continue; const y = -d * ppd, w = d % 20 ? 18 : 30; g.beginPath(); g.moveTo(-w, y); g.lineTo(w, y); g.stroke(); }
  g.restore();
  g.strokeStyle = '#ffd400'; g.lineWidth = 4; g.beginPath(); g.moveTo(ax - 46, ay); g.lineTo(ax - 14, ay); g.lineTo(ax - 8, ay + 8); g.moveTo(ax + 46, ay); g.lineTo(ax + 14, ay); g.lineTo(ax + 8, ay + 8); g.stroke();
  g.fillStyle = '#ffd400'; g.fillRect(ax - 3, ay - 3, 6, 6);
  const tape = (x, v, lab) => { g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(x, 20, 52, H - 52); g.fillStyle = '#000'; g.fillRect(x - 2, ay - 14, 56, 28); g.strokeStyle = '#ffffff'; g.lineWidth = 1.5; g.strokeRect(x - 2, ay - 14, 56, 28);
    txt(String(Math.round(v)), x + 26, ay + 6, '#ffffff', '700 17px monospace', 'center'); txt(lab, x + 26, 34, '#9fe6ff', '600 11px monospace', 'center'); };
  tape(730, kt, 'KT'); tape(952, alt * 3.281, 'FT');
  txt(`AGL ${Math.round(agl * 3.281)}`, 1004, H - 36, '#5dff8f', '700 12px monospace', 'right');
  txt(`VS ${vs >= 0 ? '+' : ''}${Math.round(vs * 196.85)}`, 730, H - 36, '#cfe8ff', '600 12px monospace');
  g.fillStyle = '#000'; g.fillRect(ax - 34, H - 34, 68, 22); g.strokeStyle = '#ffffff'; g.strokeRect(ax - 34, H - 34, 68, 22);
  txt(String(Math.round(hdg)).padStart(3, '0') + '°', ax, H - 17, '#ffffff', '700 15px monospace', 'center');
  g.restore();
}

export { HELI_D, makeHeli };
