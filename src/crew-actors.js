// Field crew characters, boarding pose & geotechnical monitoring instruments (src/crew-actors.js)
import * as THREE from 'three';
import { paintGeo, mergeDispose, vox, plain, strap, cyl, tube, canvasTex, decal, bodyMat, bodyMatI, screenMat, cached, rng, sm, mesh } from './crew-vox.js';

const HATS = ['#f2c300', '#f07a1f', '#d63a2f', '#2f7de1', '#3aa65a', '#8a5cd6', '#e65a9a', '#f4f6f7'];
const SKIN = ['#f0c6a0', '#d79e72', '#a8714a', '#6c482e'], SHIRT = ['#3d5a80', '#5b6d4e', '#7a4b3a', '#4a4f57', '#2f6f73'], PANTS = ['#353d4c', '#4a3f35', '#2d3644', '#575049'];
const HAIR = ['#2b211b', '#6b4a2d', '#b88a4a', '#1d1d1f', '#8a3b22'], VEST = '#d4ef2f', STRIPE = '#e3e9ec', BOOT = '#3a2b20', MUD = '#5b4632';
const OUTFIT = { rain: { body: '#f2d22e', trim: '#e3e9ec', low: '#f2d22e' }, winter: { body: '#e8692b', trim: '#e3e9ec', low: '#28344a', fur: '#cdbb9b', toque: '#7a2f3a' } };
const HIP = 0.78, SEAT_DROP = 0.72, GESTURES = ['wave', 'point', 'thumbs', 'shrug', 'clap', 'laugh', 'look'];
function makeCharacter({ hat = HATS[0], seed = 1, variety = false, body: kind = 'm', gear = 'none', outfit = 'none' } = {}) {
  const r = rng(seed * 7919 + 13), pick = a => variety ? a[Math.floor(r() * a.length)] : a[0];
  const skin = pick(SKIN), shirt = pick(SHIRT), pants = pick(PANTS), hair = pick(HAIR), beard = variety && r() < 0.4, tall = variety ? 0.94 + r() * 0.12 : 1;
  const F = kind === 'f', key = [skin, shirt, pants, hair, beard && !F, kind].join(), sw = F ? .5 : .56, ax = F ? .35 : .38;
  const G = cached(key, () => ({
    leg: vox([[.22, .62, .24, 0, -.31, 0, pants], [.25, .16, .34, 0, -.70, .04, BOOT]]),
    torso: vox(F ? [[.5, .32, .3, 0, .46, 0, shirt], [.44, .32, .28, 0, .16, 0, shirt], [.54, .26, .34, 0, .45, 0, VEST], [.48, .2, .32, 0, .22, 0, VEST], [.55, .05, .35, 0, .41, 0, STRIPE], [.49, .05, .33, 0, .24, 0, STRIPE], [.48, .07, .32, 0, .03, 0, '#2a2420'], [.18, .06, .35, 0, .57, .01, shirt]]
                 : [[sw, .62, .32, 0, .31, 0, shirt], [sw + .04, .44, .36, 0, .36, 0, VEST], [sw + .05, .05, .37, 0, .27, 0, STRIPE], [sw + .05, .05, .37, 0, .45, 0, STRIPE], [sw + .02, .07, .34, 0, .03, 0, '#2a2420'], [.2, .06, .37, 0, .55, .01, shirt]]),
    arm: vox(F ? [[.16, .32, .18, 0, -.16, 0, shirt], [.15, .26, .17, 0, -.44, 0, shirt], [.14, .12, .16, 0, -.62, 0, skin]] : [[.18, .32, .2, 0, -.16, 0, shirt], [.17, .26, .19, 0, -.44, 0, shirt], [.16, .13, .18, 0, -.63, 0, skin]]),
    head: vox([[.44, .42, .42, 0, .23, 0, skin], [.48, .11, .47, 0, .475, -.01, hair], [.48, .08, .06, 0, .4, .21, hair],
      ...(F ? [[.06, .44, .4, -.24, .22, -.02, hair], [.06, .44, .4, .24, .22, -.02, hair], [.48, .56, .08, 0, .18, -.22, hair], [.3, .08, .05, -.08, .395, .22, hair], [.14, .05, .05, .15, .41, .22, hair],
              [.075, .11, .02, -.1, .25, .216, '#16191c'], [.075, .11, .02, .1, .25, .216, '#16191c'], [.025, .025, .01, -.115, .28, .228, '#ffffff'], [.025, .025, .01, .085, .28, .228, '#ffffff'],
              [.04, .03, .02, -.155, .3, .216, '#16191c'], [.04, .03, .02, .155, .3, .216, '#16191c'], [.07, .035, .01, -.14, .15, .217, '#e7a596'], [.07, .035, .01, .14, .15, .217, '#e7a596'], [.09, .03, .02, 0, .09, .215, '#b5675c']]
            : [[.05, .2, .38, -.235, .36, -.03, hair], [.05, .2, .38, .235, .36, -.03, hair], [.48, .34, .07, 0, .31, -.215, hair], [.06, .08, .02, -.1, .25, .215, '#16191c'], [.06, .08, .02, .1, .25, .215, '#16191c']]),
      [.08, .07, .05, 0, .17, .225, skin],
      ...(beard && !F ? [[.42, .14, .06, 0, .07, .2, hair], [.44, .2, .1, 0, .1, .15, hair]] : [])]),
    lids: vox(F ? [[.085, .12, .02, -.1, .25, .228, skin], [.085, .12, .02, .1, .25, .228, skin]] : [[.07, .09, .02, -.1, .25, .228, skin], [.07, .09, .02, .1, .25, .228, skin]]),
    tail: F ? vox([[.18, .06, .14, 0, 0, -.02, '#c94a6a'], [.17, .2, .14, 0, -.12, -.04, hair], [.14, .18, .12, 0, -.3, -.06, hair], [.1, .1, .09, 0, -.43, -.07, hair]]) : null,
  }));
  // ---- shared bits ----
  const C = {
    hat: cached('hat', () => plain([[.52, .19, .52, 0, .53, 0], [.6, .045, .66, 0, .45, .04], [.09, .05, .54, 0, .64, 0]])),
    set: cached('set', () => vox([[.52, .06, .12, 0, .54, 0, '#1d2124'], [.05, .24, .1, -.262, .42, 0, '#1d2124'], [.05, .24, .1, .262, .42, 0, '#1d2124'], [.09, .19, .19, -.28, .24, 0, '#55703f'], [.09, .19, .19, .28, .24, 0, '#55703f'],
      [.03, .03, .22, -.27, .13, .12, '#1d2124'], [.13, .03, .03, -.21, .13, .22, '#1d2124'], [.06, .05, .05, -.13, .13, .23, '#2b3136']])),
    helm: cached('helm', () => plain([[.56, .2, .56, 0, .5, -.01], [.07, .4, .5, -.265, .22, -.02], [.07, .4, .5, .265, .22, -.02], [.54, .42, .07, 0, .22, -.26], [.5, .08, .1, 0, .015, .22]])),
    visor: cached('visor', () => vox([[.5, .14, .05, 0, .31, .255, '#1b2228'], [.46, .03, .03, 0, .39, .27, '#e3e9ec']])),
    tab: cached('tab', () => vox([[.36, .26, .03, 0, 0, 0, '#22272b']])),
    stake: cached('stake', () => vox([[.03, .55, .03, 0, -.27, 0, '#c9cfd3']])), flag: cached('flag', () => plain([[.014, .2, .3, 0, -.09, .15]])),
    belt: cached('belt', () => mergeDispose([strap(new THREE.Vector3(-.2, .62, .19), new THREE.Vector3(.24, .06, .19), .09, .022, '#2a2f33'), vox([[.6, .07, .03, 0, .06, .2, '#2a2f33'], [.08, .08, .03, .24, .07, .215, '#b9c0c4']])])),
    thumb: cached('thumb', () => vox([[.05, .11, .05, -.05, -.56, .1, '#d79e72']])),
    camera: cached('camera', () => mergeDispose([vox([[.2, .13, .09, 0, .4, .22, '#1d2124'], [.09, .09, .07, .02, .4, .29, '#3b4146'], [.05, .05, .02, .02, .4, .33, '#5d8fb0'], [.05, .03, .04, -.06, .48, .22, '#1d2124']]),
      strap(new THREE.Vector3(-.15, .6, .12), new THREE.Vector3(-.08, .42, .22), .03, .02, '#1d2124'), strap(new THREE.Vector3(.15, .6, .12), new THREE.Vector3(.08, .42, .22), .03, .02, '#1d2124')])),
    clip: cached('clip', () => vox([[.04, .32, .24, 0, -.66, .1, '#8a6a45'], [.045, .28, .2, .005, -.67, .1, '#f4f2ea'], [.05, .04, .1, .006, -.5, .1, '#9aa3a8']])),
    pack: cached('pack', () => mergeDispose([vox([[.42, .46, .18, 0, .34, -.26, '#3f5a3a'], [.44, .1, .2, 0, .6, -.26, '#344a30'], [.3, .16, .06, 0, .22, -.36, '#344a30'], [.04, .5, .06, -.17, .32, -.2, '#2a3a28'], [.04, .5, .06, .17, .32, -.2, '#2a3a28']])])),
    mud1: cached('mud1', () => vox([[.27, .12, .37, 0, -.72, .04, MUD], [.26, .05, .27, 0, -.6, .03, '#6a5440']])),
    mud2: cached('mud2', () => vox([[.235, .2, .255, 0, -.48, 0, '#6a5440'], [.1, .08, .02, .04, -.3, .125, MUD], [.08, .06, .02, -.06, -.2, .125, MUD]])),
  };
  const jk = o => cached('jk' + o + F + sw, () => {
    const O = OUTFIT[o], w = F ? .52 : sw + .08;
    return { torso: vox([...(F ? [[.56, .34, .38, 0, .45, 0, O.body], [.5, .3, .36, 0, .16, 0, O.body]] : [[w, .64, .4, 0, .31, 0, O.body]]), [(F ? .57 : w + .01), .05, .41, 0, .26, 0, O.trim], [(F ? .57 : w + .01), .05, .41, 0, .44, 0, O.trim],
                       [.08, .3, .41, -.12, .36, 0, O.trim], [.08, .3, .41, .12, .36, 0, O.trim], [(F ? .46 : w - .04), .12, .34, 0, -.04, 0, O.low],
                       ...(o === 'rain' ? [[.42, .14, .18, 0, .62, -.17, O.body]] : [[.46, .12, .3, 0, .62, -.04, O.fur]])]),
             arm: vox([[F ? .18 : .2, .62, F ? .2 : .22, 0, -.3, 0, O.body], [F ? .19 : .21, .05, F ? .21 : .23, 0, -.38, 0, O.trim], ...(o === 'winter' ? [[F ? .16 : .18, .14, F ? .18 : .2, 0, -.63, 0, '#2b3136']] : [])]),
             toque: o === 'winter' ? vox([[.47, .08, .47, 0, .43, -.01, O.toque]]) : null, toqueFull: o === 'winter' ? vox([[.48, .2, .48, 0, .5, -.01, O.toque], [.12, .1, .12, 0, .65, -.01, '#e6e1d6'], [.49, .06, .49, 0, .41, -.01, '#5e2430']]) : null };
  });
  const hatMat = new THREE.MeshLambertMaterial({ color: hat });
  const M = (g, m = bodyMat) => { const o = new THREE.Mesh(g, m); o.castShadow = true; o.receiveShadow = true; return o; };   // same flags as mesh(): a shared material used with mixed flags makes three re-pick its program every draw
  const root = new THREE.Group(), body = new THREE.Group(), upper = new THREE.Group(), head = new THREE.Group();
  root.add(body); body.scale.setScalar(tall * (F ? .97 : 1));
  const legL = new THREE.Group(), legR = new THREE.Group(); legL.position.set(-.13, HIP, 0); legR.position.set(.13, HIP, 0);
  const mudL = [M(C.mud1), M(C.mud2)], mudR = [M(C.mud1), M(C.mud2)];
  legL.add(M(G.leg), ...mudL); legR.add(M(G.leg), ...mudR);
  upper.position.y = HIP; const torsoM = M(G.torso); upper.add(torsoM);
  const armL = new THREE.Group(), armR = new THREE.Group(); armL.add(M(G.arm)); armR.add(M(G.arm)); armL.position.set(-ax, .58, 0); armR.position.set(ax, .58, 0);
  const hatM = M(C.hat, hatMat), setM = M(C.set), helmM = new THREE.Group(); helmM.add(M(C.helm, hatMat), M(C.visor));
  const lids = M(G.lids); lids.visible = false;
  head.position.y = .62; head.add(M(G.head), hatM, setM, helmM, lids);
  let tail = null; if (G.tail) { tail = new THREE.Group(); tail.position.set(0, .36, -.27); tail.add(M(G.tail)); head.add(tail); }
  const tab = new THREE.Group(), scr = new THREE.Mesh(cached('tabScr', () => new THREE.PlaneGeometry(.31, .21)), screenMat); scr.position.z = -.016; scr.rotation.y = Math.PI; tab.add(M(C.tab), scr);
  tab.position.set(0, .3, .44); tab.rotation.x = .6;
  const inHand = new THREE.Group(); inHand.add(M(C.stake), M(C.flag, hatMat)); inHand.position.set(0, -.66, .04);
  const capeG = cached('cape', () => plain([[.52, .38, .035, 0, -.19, 0], [.56, .04, .05, 0, -.37, 0]]));
  const cape = [0, 1, 2].map(() => new THREE.Group()); cape.forEach((g, i) => { g.add(M(capeG, hatMat)); if (i) { g.position.y = -.37; cape[i - 1].add(g); } });
  cape[0].position.set(0, .6, -.19); cape[0].visible = false;
  const belt = M(C.belt), thumb = M(C.thumb), camM = M(C.camera), clipM = M(C.clip), packM = M(C.pack);
  const jacket = { torso: null, armL: null, armR: null, toque: null, toqueFull: null };
  // measuring tape: a yellow case in the right hand, the blade running out from it toward where you're measuring
  const tapeM = M(cached('tapeCase', () => vox([[.13, .13, .07, 0, -.66, .05, '#f2c300'], [.06, .06, .075, 0, -.66, .05, '#1f2326'], [.03, .015, .12, 0, -.72, .14, '#d9dde0']]))); tapeM.visible = false;
  armR.add(inHand, thumb, tapeM); armL.add(clipM); upper.add(armL, armR, head, tab, belt, camM, packM, cape[0]); body.add(legL, legR, upper);
  for (const o of [setM, helmM, tab, inHand, belt, thumb, ...mudL, ...mudR]) o.visible = false;
  // far stand-in: one mesh, one draw call, hat colour baked in
  let low = null;
  function buildLow() {
    if (low) { root.remove(low); low.geometry.dispose(); }
    const O = OUTFIT[outfit], top = O ? O.body : VEST;
    low = new THREE.Mesh(vox([[.42, .78, .26, 0, .39, 0, pants], [sw + .04, .62, .36, 0, 1.09, 0, top], [.16, .6, .18, -ax, 1.08, 0, O ? O.body : shirt], [.16, .6, .18, ax, 1.08, 0, O ? O.body : shirt], [.44, .42, .42, 0, 1.63, 0, skin], [.54, .2, .54, 0, 1.92, 0, '#' + hatMat.color.getHexString()]]), bodyMat);
    low.visible = false; low.scale.copy(body.scale); root.add(low);
  }
  function setGear(g) { gear = g; camM.visible = g === 'camera'; clipM.visible = g === 'clipboard'; packM.visible = g === 'pack'; }
  function setOutfit(o) {
    outfit = OUTFIT[o] ? o : 'none';
    for (const k of ['torso', 'armL', 'armR', 'toque', 'toqueFull']) if (jacket[k]) { jacket[k].parent.remove(jacket[k]); jacket[k] = null; }
    if (outfit !== 'none') { const J = jk(outfit); jacket.torso = M(J.torso); upper.add(jacket.torso); jacket.armL = M(J.arm); armL.add(jacket.armL); jacket.armR = M(J.arm); armR.add(jacket.armR);
      if (J.toque) { jacket.toque = M(J.toque); jacket.toqueFull = M(J.toqueFull); head.add(jacket.toque, jacket.toqueFull); } }
    torsoM.visible = outfit === 'none'; buildLow();
  }
  let mud = 0; function setMud(v) { mud = Math.max(0, Math.min(1, v)); mudL[0].visible = mudR[0].visible = mud > .25; mudL[1].visible = mudR[1].visible = mud > .65; }
  setGear(gear); setOutfit(outfit);
  const s = { ph: r() * 6, spd: 0, sit: 0, photo: 0, lap: 0, t: r() * 50, pin: -1, blink: 1 + r() * 4, sway: 0, swayV: 0, g: null, gt: 0, fly: 0, tape: 0 };
  const ease = (v, to, k, dt) => v + (to - v) * Math.min(1, dt * k);
  function update(dt, { speed = 0, action = 'idle', ride = null, role = 'drive', sit, far = false } = {}) {
    s.t += dt;
    if (far) { body.visible = false; low.visible = !(ride && (sit != null ? sit > .5 : action === 'sit')); return; }   // far: one-mesh stand-in; seated and far: the vehicle carries the look
    body.visible = true; low.visible = false;
    s.spd = ease(s.spd, speed, 6, dt); s.photo = ease(s.photo, action === 'photo' ? 1 : 0, 7, dt);
    s.sit = sit != null ? sit : ease(s.sit, action === 'sit' ? 1 : 0, 7, dt);
    s.lap = ease(s.lap, action === 'sit' && role === 'ride' ? 1 : 0, 7, dt);
    s.fly = ease(s.fly, action === 'fly' ? 1 : 0, 4, dt);
    s.tape = ease(s.tape, action === 'tape' ? 1 : 0, 6, dt);
    const seated = s.sit > .5 && ride;
    hatM.visible = !seated; setM.visible = seated && ride === 'heli'; helmM.visible = seated && ride === 'argo'; belt.visible = seated && (ride === 'truck' || ride === 'argo');
    if (jacket.toque) { jacket.toque.visible = !seated || ride === 'heli'; jacket.toqueFull.visible = seated && ride === 'truck'; if (seated && ride !== 'truck') jacket.toque.visible = false; }
    packM.visible = gear === 'pack' && s.sit < .3;
    s.ph += dt * s.spd * 3.4;
    const go = (1 - s.sit) * (1 - s.fly), amp = Math.min(.95, s.spd * .42) * go, sw = Math.sin(s.ph) * amp, run = Math.min(1, Math.max(0, (s.spd - 2) / 2));
    legL.rotation.set(sw - 1.5 * s.sit, 0, 0); legR.rotation.set(-sw - 1.5 * s.sit, 0, 0);
    const hold = Math.max(s.photo, s.sit), reach = 1.0 - .55 * s.lap;
    const inHeli = seated && ride === 'heli';
    armL.position.x = inHeli ? -ax + .055 : -ax;
    armR.position.x = inHeli ? ax - .055 : ax;
    armL.rotation.set(-sw * .85 * (1 - hold) - (inHeli ? .82 : reach) * s.sit - 1.15 * s.photo - run * .35 * go, 0, (inHeli ? .26 : -.04) + .22 * s.photo);
    armR.rotation.set(sw * .85 * (1 - hold) * (1 - s.tape) - (inHeli ? .72 : reach) * s.sit - 1.15 * s.photo - .75 * s.tape - run * .35 * go, 0, (inHeli ? -.16 : .04) - .22 * s.photo - .12 * s.tape);
    tapeM.visible = s.tape > .05;
    body.position.y = Math.abs(Math.sin(s.ph)) * .06 * Math.min(1, s.spd) * go - SEAT_DROP * s.sit * tall;
    upper.rotation.set((.05 * Math.min(1, s.spd) + .18 * run) * go + .06 * s.photo, 0, 0);
    upper.scale.y = 1 + Math.sin(s.t * 2.1) * .008 * (1 - Math.min(1, s.spd));
    head.rotation.set(.4 * s.photo - .08 * run, Math.sin(s.t * .37) * Math.sin(s.t * .11) * .45 * (1 - Math.min(1, s.spd)) * (1 - s.photo), 0);
    tab.visible = s.photo > .04; tab.scale.setScalar(Math.max(.001, s.photo));
    thumb.visible = false;
    // ---- measuring tape: crouched down on one knee holding the case to the ground while still; a quick crouch to mark each point ----
    s.tt = Math.max(0, (s.tt || 0) - dt);
    s.cr = ease(s.cr || 0, s.tape * Math.max(1 - Math.min(1, s.spd / 1.2), s.tt > 0 ? 1 : 0), 7, dt);
    if (s.cr > .01) {
      const c = s.cr, mx = (o, v) => o + (v - o) * c;
      body.position.y -= .44 * c * tall; legL.rotation.x = mx(legL.rotation.x, -1.45); legR.rotation.x = mx(legR.rotation.x, .3);
      upper.rotation.x += .5 * c; head.rotation.x += .2 * c; armR.rotation.x = mx(armR.rotation.x, -.55); armR.rotation.z = mx(armR.rotation.z, .05);
      armL.rotation.x = mx(armL.rotation.x, -.9); armL.rotation.z = mx(armL.rotation.z, -.15);       // left hand on the knee
    }
    // walking with the tape: bent over, tape case low in the right hand, so it reads as one continuous action
    s.stp = ease(s.stp || 0, s.tape * (1 - Math.min(1, s.cr * 1.4)), 6, dt);
    if (s.stp > .01) { const k = s.stp, mk = (o, v) => o + (v - o) * k;
      upper.rotation.x += .7 * k; head.rotation.x -= .3 * k; body.position.y -= .12 * k * tall;
      legL.rotation.x = mk(legL.rotation.x, legL.rotation.x * .6 - .25); legR.rotation.x = mk(legR.rotation.x, legR.rotation.x * .6 - .25);
      armR.rotation.x = mk(armR.rotation.x, -.35); armL.rotation.x = mk(armL.rotation.x, -.25); }
    // ---- flying: hover upright with the cape hanging; at speed, lie out flat, fist forward, cape streaming and flapping ----
    body.rotation.x = 0; body.position.z = 0; cape[0].visible = s.fly > .02;
    if (s.fly > .01) {
      const f = s.fly; s.sup = ease(s.sup || 0, f * Math.min(1, s.spd / 5), 2.5, dt); s.cph = ((s.cph || 0) + dt * (3.5 + 4.5 * s.sup)) % 628;   // eased: no snapping when speed jitters
      const sup = s.sup, A = 1.35 * sup, mix = (o, v, k) => o + (v - o) * k;
      body.rotation.x = A; body.position.z = -.9 * Math.sin(A); body.position.y += .9 * (1 - Math.cos(A)) + Math.sin(s.t * 2.2) * .05 * f;
      armR.rotation.x = mix(armR.rotation.x, -2.95, sup); armR.rotation.z = mix(armR.rotation.z, .3 * (1 - sup), f);
      armL.rotation.x = mix(armL.rotation.x, -.25 * sup, f); armL.rotation.z = mix(armL.rotation.z, -.3 * (1 - sup), f);
      legL.rotation.x = mix(legL.rotation.x, .06 + Math.sin(s.t * 2.6) * .1 * (1 - sup), f); legR.rotation.x = mix(legR.rotation.x, -.02 - Math.sin(s.t * 2.6) * .1 * (1 - sup), f);
      head.rotation.x = mix(head.rotation.x, -.95 * sup, f);
      for (let i = 0; i < 3; i++) cape[i].rotation.x = (i ? .1 * sup : .14 + .3 * sup) + Math.sin(s.cph - i * .9) * (.04 + .09 * sup) * (1 + .35 * i);   // a ripple running down the cape
    }
    // ---- gestures: one-shot poses layered on top, faded in and out ----
    if (s.g) {
      s.gt += dt; const T = s.gt, a = sm(0, .25, T) * (1 - sm(1.5, 1.8, T)), mixA = (o, v) => o * (1 - a) + v * a;
      switch (s.g) {
        case 'wave': armR.rotation.x = mixA(armR.rotation.x, -2.75); armR.rotation.z = mixA(armR.rotation.z, .25 + Math.sin(T * 11) * .4); head.rotation.z = .08 * a; break;
        case 'point': armR.rotation.x = mixA(armR.rotation.x, -1.55); upper.rotation.y = -.15 * a; head.rotation.y = mixA(head.rotation.y, -.1); break;
        case 'thumbs': armR.rotation.x = mixA(armR.rotation.x, -1.25 + Math.sin(T * 3) * .05); armR.rotation.z = mixA(armR.rotation.z, -.2); thumb.visible = a > .3; head.rotation.x -= .08 * a; break;
        case 'shrug': for (const [A, k] of [[armL, -1], [armR, 1]]) { A.rotation.x = mixA(A.rotation.x, -.55); A.rotation.z = mixA(A.rotation.z, k * .7); }
          head.rotation.z = .22 * a; upper.position.y = HIP + .05 * a; break;
        case 'clap': { const c = Math.abs(Math.sin(T * 9)); for (const [A, k] of [[armL, -1], [armR, 1]]) { A.rotation.x = mixA(A.rotation.x, -1.3); A.rotation.z = mixA(A.rotation.z, -k * (.1 + .22 * c)); } break; }
        case 'laugh': upper.rotation.x = mixA(upper.rotation.x, -.18 + Math.sin(T * 16) * .06); head.rotation.x = mixA(head.rotation.x, -.32); body.position.y += Math.abs(Math.sin(T * 16)) * .03 * a;
          for (const [A, k] of [[armL, -1], [armR, 1]]) A.rotation.x = mixA(A.rotation.x, -.35); break;
        case 'look': armR.rotation.x = mixA(armR.rotation.x, -2.55); armR.rotation.z = mixA(armR.rotation.z, .62); head.rotation.y = mixA(head.rotation.y, Math.sin(T * 1.8) * .6); break;
      }
      if (T > 1.8) { s.g = null; upper.position.y = HIP; }
    }
    s.blink -= dt; lids.visible = s.blink < .12; if (s.blink < 0) s.blink = 2.5 + Math.random() * 4;
    if (tail) {                                         // ponytail: a damped spring pushed by each step and by leaning
      const push = Math.cos(s.ph * 2) * Math.min(1, s.spd) * .9 + upper.rotation.x * 1.5;
      s.swayV += (push - s.sway * 9) * dt * 4; s.swayV *= Math.exp(-dt * 3); s.sway += s.swayV * dt * 4;
      tail.rotation.set(.25 + s.sway * .35 - head.rotation.x * .6 - s.sit * .2, 0, Math.sin(s.ph) * .18 * Math.min(1, s.spd));
    }
    // ---- drop a pin: lunge, bend at the hips, push the flag into the ground in front, straighten up (≈ 1.6 s) ----
    if (s.pin >= 0) {
      s.pin += dt; const P = s.pin, b = sm(0, .45, P) * (1 - sm(1.0, 1.5, P)), push = Math.sin(Math.min(1, Math.max(0, (P - .42) / .4)) * Math.PI);
      upper.rotation.x += 1.15 * b; body.position.y -= .2 * b; legL.rotation.x += -.6 * b; legR.rotation.x += .6 * b; head.rotation.x += .25 * b;
      armR.rotation.x = armR.rotation.x * (1 - b) + (-1.15 - .25 + .12 * push) * b; armL.rotation.x = armL.rotation.x * (1 - b) + (-.75) * b;
      if (!s.planted && P > .62) { s.planted = true; inHand.updateWorldMatrix(true, false); const w = new THREE.Vector3(0, -.55, 0).applyMatrix4(inHand.matrixWorld); inHand.visible = false; if (s.cb) s.cb(w); }
      if (P > 1.6) s.pin = -1;
    }
  }
  function tapeMark() { s.tt = .7; }
  function dropPin(cb) { if (s.pin >= 0) return false; s.pin = 0; s.planted = false; s.cb = cb; s.g = null; inHand.visible = true; return true; }
  function gesture(g) { if (!GESTURES.includes(g) || s.pin >= 0) return false; s.g = g; s.gt = 0; return true; }
  return { root, update, dropPin, gesture, tapeMark, kind, armL, armR, upper, head, get busy() { return s.pin >= 0 || !!s.g; }, get hat() { return '#' + hatMat.color.getHexString(); }, get gear() { return gear; }, get outfit() { return outfit; }, get mud() { return mud; },
    setHat(c) { hatMat.color.set(c); buildLow(); }, setGear, setOutfit, setMud,
    dispose() { hatMat.dispose(); if (low) low.geometry.dispose(); },
    tris: () => { let n = 0; body.traverse(o => { if (o.isMesh && o.visible) n += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; }); return n; } };
}

// getting in and out: walk from the door to beside the seat, then step / climb up and turn to face forward while sitting down
function boardPose(veh, i, u) {
  const st = veh.seats[i], d = veh.doors[i], side = Math.sign(d.x) || 1, gy = veh.groundY;
  const bx = st.p.x + side * .62, a = sm(0, .5, u), b = sm(.5, 1, u);
  const climb = veh.groundY > -.8 ? .55 : .25;                                   // the Argo: a leg over the side
  const x = u < .5 ? d.x + (bx - d.x) * a : bx + (st.p.x - bx) * b;
  const y = u < .5 ? gy : gy + (st.p.y - gy) * b + Math.sin(b * Math.PI) * climb;
  const y0 = side > 0 ? -Math.PI / 2 : Math.PI / 2, y1 = side > 0 ? -Math.PI : Math.PI;   // face the vehicle, then turn to face forward (the short way round)
  const yaw = u < .5 ? y0 : y0 + (y1 - y0) * b;
  return { x, y, z: st.p.z, yaw, sit: sm(.55, 1, u), speed: u < .5 ? 1.3 : 0 };
}

// =====================================================================================================
//  INSTRUMENTS — what sits at a monitoring site. Ground origin at the borehole, +Y up, metres.
//    makeInstrument(type) → { root, type, update(dt), toggle(), setOpen(b), get open }   (only the SAA station opens)
//    types: 'SI' red casing, silver cap · 'SAA' station: SAA casing with a green cap + pole, whip antenna, solar panel,
//    white enclosure (door opens: logger, charge controller, modem, interface, battery) · 'Water level' white PVC casing
//    and cap · 'Survey Pin'. No concrete pads. (VWPs aren't drawn: they sit in SI casings.)
// =====================================================================================================
const INSTR_TYPES = ['SAA', 'SI', 'Water level', 'Survey Pin'];
const RED = '#c62828', ALU = '#c9ced2', GALV = '#a7adb1', DARK = '#2a2f33';
const stat = (root, type) => ({ root, type, update() { return false; }, toggle() {}, setOpen() {}, get open() { return false; } });
const vwpLead = (top, r) => [new THREE.Vector3(0, top - .02, 0), new THREE.Vector3(r + .02, top + .03, 0), new THREE.Vector3(r + .035, top - .12, -.01), new THREE.Vector3(r + .03, top * .55, -.03), new THREE.Vector3(r + .06, .1, -.05), new THREE.Vector3(r + .2, .02, -.12), new THREE.Vector3(r + .34, .02, .02)];
const leadGeo = (P, r = .009, hex = DARK) => P.slice(1).map((B, i) => tube(P[i], B, r, hex));
// SI: red casing, flat-top silver locking cap. opts.vwp: a VWP lead hangs from under the cap (VWPs sit in the SI casing)
function makeSI(opts = {}) {
  const root = new THREE.Group();
  root.add(mesh(cached(opts.vwp ? 'inSIv3' : 'inSI3', () => mergeDispose([
    cyl(.085, .92, 0, .44, 0, RED, 16), cyl(.102, .12, 0, .94, 0, ALU, 16),
    paintGeo(new THREE.BoxGeometry(.05, .07, .05).translate(.1, .93, 0), '#8d969b'),
    ...(opts.vwp ? leadGeo(vwpLead(.9, .1)) : []),
  ]))));
  return stat(root, opts.vwp ? 'VWP' : 'SI');
}
// water level standpipe: white PVC casing with a white PVC cap
function makeWell() {
  const root = new THREE.Group();
  root.add(mesh(cached('inWL3', () => mergeDispose([cyl(.055, .86, 0, .41, 0, '#f1f1ea', 14), cyl(.064, .07, 0, .87, 0, '#fbfbf6', 14), cyl(.05, .012, 0, .91, 0, '#e8e8e0', 14)]))));
  return stat(root, 'Water level');
}
function makeSurveyPin() {
  const root = new THREE.Group();
  root.add(mesh(cached('inSP', () => mergeDispose([
    cyl(.012, .14, 0, .05, 0, '#7a4a2a', 8), cyl(.03, .035, 0, .125, 0, '#ff7a1a', 10),
    paintGeo(new THREE.BoxGeometry(.04, .9, .012).translate(.18, .45, 0), '#e2cc9a'), paintGeo(new THREE.BoxGeometry(.012, .2, .05).translate(.18, .82, .03), '#ff4fa3'),
  ]))));
  return stat(root, 'Survey Pin');
}
// SAA station (after the AR-ARS-01 photos): SAA casing with a green cap at the origin; galvanised pole beside it with a whip
// antenna on top, solar panel on a side arm, a white enclosure on the pole and a black battery box under it, corrugated
// conduit down to the casing. Inside: white perforated backplate, datalogger with green terminal strips, solar charge
// controller, SAA-to-RS232 interface, humidity card, red / black looms, a coil of cable, desiccant packs; on the door a
// wiring sheet in a clear pocket and a mesh pouch. The front faces −Z.
function makeSAA() {
  const root = new THREE.Group(), PX = .8, EW = .4, EH = .5, ED = .2, EY = 1.35, EX = PX - .27, EZ = -.06 - ED / 2, front = EZ - ED / 2;
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  root.add(mesh(cached('inSAA10', () => mergeDispose([
    cyl(.085, .92, 0, .44, 0, RED, 16), cyl(.1, .1, 0, .95, 0, '#2f8f3a', 16), cyl(.06, .015, 0, 1.005, 0, '#3aa846', 16),          // the SI's red casing, now with the SAA's green cap
    cyl(.03, 3.0, PX, 1.5, 0, GALV, 12), cyl(.034, .04, PX, 3.0, 0, '#8d969b', 12),                                                        // pole
    cyl(.012, .75, PX, 3.42, 0, '#7d8489', 8), cyl(.022, .14, PX, 3.08, 0, '#b9bec2', 8),                                                   // whip antenna + clamp
    paintGeo(new THREE.BoxGeometry(.06, .05, .05).translate(PX, EY + .2, -.04), '#b9bec2'), paintGeo(new THREE.BoxGeometry(.06, .05, .05).translate(PX, EY - .2, -.04), '#b9bec2'),   // pole clamps
    paintGeo(new THREE.BoxGeometry(.32, .03, .03).translate(PX - .16, EY + .2, -.05), '#b9bec2'), paintGeo(new THREE.BoxGeometry(.32, .03, .03).translate(PX - .16, EY - .2, -.05), '#b9bec2'),  // mounting rails
    // enclosure shell: back, sides, top, bottom (the door is the front), latches on the right
    paintGeo(new THREE.BoxGeometry(EW, EH, .012).translate(EX, EY, EZ + ED / 2 - .006), '#efefe9'), paintGeo(new THREE.BoxGeometry(.012, EH, ED).translate(EX + EW / 2 + .006, EY, EZ), '#efefe9'),
    paintGeo(new THREE.BoxGeometry(.012, EH, ED).translate(EX - EW / 2 - .006, EY, EZ), '#efefe9'), paintGeo(new THREE.BoxGeometry(EW, .012, ED).translate(EX, EY + EH / 2 - .006, EZ), '#efefe9'),
    paintGeo(new THREE.BoxGeometry(EW, .012, ED).translate(EX, EY - EH / 2 + .006, EZ), '#efefe9'),
    ...[.16, -.16].map(y => paintGeo(new THREE.BoxGeometry(.03, .05, .02).translate(EX - EW / 2 + .008, EY + y, front + .02), '#c4c9cd')),
    // inside: detailed field hardware (Campbell-style datalogger, Morningstar-style solar controller, Measurand SAA-232 interface)
    // 1) Datalogger (top-left): brushed aluminum housing, dark end-caps, Phoenix green terminal blocks, brass ground lug
    paintGeo(new THREE.BoxGeometry(.214, .092, .036).translate(EX + .06, EY + .15, EZ + .056), '#c4cbd0'),
    paintGeo(new THREE.BoxGeometry(.206, .084, .006).translate(EX + .06, EY + .15, EZ + .038), '#23282d'),
    paintGeo(new THREE.BoxGeometry(.188, .018, .018).translate(EX + .064, EY + .192, EZ + .037), '#2a9d4e'),
    paintGeo(new THREE.BoxGeometry(.030, .026, .016).translate(EX + .152, EY + .122, EZ + .036), '#2a9d4e'),
    cyl(.006, .018, EX - .022, EY + .122, EZ + .034, '#d4af37', 8),
    paintGeo(new THREE.BoxGeometry(.034, .014, .010).translate(EX + .04, EY + .118, EZ + .036), '#9aa4ac'),
    // 2) Solar charge controller (top-right): ribbed aluminum heatsink + dark body + 6-screw terminal strip
    paintGeo(new THREE.BoxGeometry(.124, .064, .030).translate(EX - .12, EY + .142, EZ + .058), '#1c2126'),
    ...[-.048, -.032, -.016, 0, .016, .032, .048].map(dx => paintGeo(new THREE.BoxGeometry(.005, .068, .008).translate(EX - .12 + dx, EY + .142, EZ + .072), '#98a2aa')),
    paintGeo(new THREE.BoxGeometry(.108, .017, .016).translate(EX - .12, EY + .108, EZ + .046), '#2b3238'),
    ...[-.042, -.025, -.008, .009, .026, .043].map(dx => cyl(.0035, .006, EX - .12 + dx, EY + .108, EZ + .039, '#cfd6dc', 6)),
    // 3) SAA-to-RS232 interface (mid-left): DIN rail + slate converter module + dual green Phoenix blocks
    paintGeo(new THREE.BoxGeometry(.068, .016, .006).translate(EX + .14, EY - .07, EZ + .074), '#b0b8be'),
    paintGeo(new THREE.BoxGeometry(.044, .104, .032).translate(EX + .14, EY - .07, EZ + .058), '#232930'),
    paintGeo(new THREE.BoxGeometry(.016, .032, .016).translate(EX + .156, EY - .046, EZ + .040), '#2a9d4e'),
    paintGeo(new THREE.BoxGeometry(.016, .032, .016).translate(EX + .156, EY - .094, EZ + .040), '#2a9d4e'),
    // wiring, dressed like the real panel: square runs with red / black pairs side by side, one horizontal loom across
    // the middle, cable ties on it, a spare-cable coil by the gland. All on one plane just proud of the backplate.
    ...(() => { const z = EZ + .064, R = '#d8263a', B = '#17191b', w = .0032, out = [];
      const run = (pts, hex, r = w) => out.push(...leadGeo(pts.map(([x, y]) => V(EX + x, EY + y, z)), r, hex));
      const pair = (pts, d = .007) => { run(pts, R); run(pts.map(([x, y]) => [x + d, y - d]), B); };   // black runs alongside the red
      run([[-.1, .108], [-.1, .03], [.06, .03], [.06, -.128]], R); run([[-.093, .108], [-.093, .023], [.1, .023], [.1, -.128]], B);   // controller → battery (down, along the loom, down to each post)
      pair([[-.07, .108], [-.07, .075], [.15, .075], [.15, .11]]);                      // controller → logger power
      pair([[-.14, .108], [-.14, .003]]);                                               // controller load → modem
      run([[.135, -.02], [.135, .105]], '#7a8187', .003); run([[.145, -.02], [.145, .105]], '#2e9e4f', .003);   // interface ↔ logger COM (grey / green)
      run([[.165, -.1], [.18, -.1], [.18, -EH / 2 + .01]], DARK, .006);                 // SAA cable down the left wall to its gland
      run([[-.165, -.04], [-.185, -.04], [-.185, -EH / 2 + .01]], DARK, .004);          // modem coax down to a bottom gland
      for (const x of [-.05, .02, .1]) out.push(paintGeo(new THREE.BoxGeometry(.006, .03, .012).translate(EX + x, EY + .03, z + .004), '#f2f2ee'));    // cable ties on the loom
      return out; })(),
    cyl(.018, .03, EX + .18, EY - EH / 2 - .015, EZ + .04, '#5b6166', 8),                                                                       // SAA cable gland
    // battery box under the enclosure, conduit down the pole and across to the casing, solar lead
    tube(V(EX + .18, EY - EH / 2 - .03, EZ + .04), V(PX - .03, EY - .4, -.06), .03, '#1d2023'),
    ...leadGeo([V(EX + .18, EY - EH / 2 - .03, EZ + .04), V(PX - .03, EY - .4, -.06), V(PX - .03, .4, -.05), V(PX - .1, .05, -.08), V(.5, .03, -.2), V(.2, .03, -.12), V(.06, .3, -.02)]).map(g => g.scale(1, 1, 1)),
    ...[[PX - .03, EY - .4, -.06], [PX - .03, .4, -.05], [PX - .1, .05, -.08], [.5, .03, -.2], [.2, .03, -.12]].map(([x, y, z], i, A) => i < A.length - 1 ? tube(V(x, y, z), V(...A[i + 1]), .03, '#1d2023') : tube(V(x, y, z), V(.07, .25, -.03), .03, '#1d2023')),
    // 4) 12V SLA AGM Battery (floor, left) with lid seam, red/black terminal boots & brass spade posts
    paintGeo(new THREE.BoxGeometry(.134, .088, .072).translate(EX + .1, EY - EH / 2 + .056, EZ + .02), '#23282d'),
    paintGeo(new THREE.BoxGeometry(.136, .014, .074).translate(EX + .1, EY - EH / 2 + .104, EZ + .02), '#171a1d'),
    paintGeo(new THREE.BoxGeometry(.020, .014, .016).translate(EX + .06, EY - EH / 2 + .115, EZ + .04), '#d8263a'),
    paintGeo(new THREE.BoxGeometry(.020, .014, .016).translate(EX + .10, EY - EH / 2 + .115, EZ + .04), '#17191b'),
    cyl(.004, .010, EX + .06, EY - EH / 2 + .124, EZ + .04, '#d4af37', 6), cyl(.004, .010, EX + .10, EY - EH / 2 + .124, EZ + .04, '#d4af37', 6),
    // 5) Cellular Modem (AirLink-style ribbed aluminum chassis, gold SMA coax jack, status LED bezel)
    paintGeo(new THREE.BoxGeometry(.064, .094, .032).translate(EX - .13, EY - .04, EZ + .058), '#2e3844'),
    ...[-.030, -.015, 0, .015, .030].map(dy => paintGeo(new THREE.BoxGeometry(.068, .005, .024).translate(EX - .13, EY - .04 + dy, EZ + .060), '#475565')),
    cyl(.0055, .014, EX - .166, EY - .04, EZ + .054, '#d4af37', 8),
    cyl(.0045, .010, EX - .114, EY + .008, EZ + .046, '#d4af37', 6),
    // coax out the bottom, a drip loop under the box, across to the pole and up its side to the whip
    ...leadGeo([V(EX - .185, EY - EH / 2 - .02, EZ + .02), V(EX - .185, EY - EH / 2 - .045, EZ + .02), V(PX - .045, EY - EH / 2 - .045, EZ + .02), V(PX - .045, EY - EH / 2 - .045, -.035),
      V(PX - .035, EY - EH / 2, -.035), V(PX - .035, 2.95, -.035), V(PX, 3.05, -.03)], .004),   // coax: down from the gland, square along under the box, up the pole
    cyl(.016, .025, EX - .185, EY - EH / 2 - .005, EZ + .02, '#5b6166', 8),                                                                    // bottom gland for the coax
    // solar side arm + bracket
    paintGeo(new THREE.BoxGeometry(.3, .04, .04).translate(PX + .15, 2.32, -.02), '#c4c9cd'), paintGeo(new THREE.BoxGeometry(.04, .3, .04).translate(PX + .3, 2.2, -.04), '#c4c9cd'),
  ]))));
  // the backplate: white with a diamond perforation, plus the humidity card
  const plate = decal('saaPlate', EW - .04, EH - .04, 256, 320, (g, w, h) => { g.fillStyle = '#f4f4ef'; g.fillRect(0, 0, w, h); g.fillStyle = '#c9c9c0';
    for (let y = 10; y < h; y += 22) for (let x = (y / 22 % 2) * 11 + 8; x < w; x += 22) { g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 5, y); g.lineTo(x, y + 5); g.lineTo(x - 5, y); g.fill(); } });
  plate.position.set(EX, EY, EZ + ED / 2 - .02); plate.rotation.y = Math.PI; root.add(plate);
  const card = decal('saaHum', .045, .08, 64, 112, (g, w, h) => { g.fillStyle = '#f7f7f2'; g.fillRect(0, 0, w, h); for (const y of [28, 58, 88]) { g.fillStyle = '#1b1f22'; g.beginPath(); g.arc(40, y, 12, 0, 7); g.fill(); g.fillStyle = '#5aa9e6'; g.beginPath(); g.arc(40, y, 9, 0, 7); g.fill(); }
    g.fillStyle = '#555'; for (const y of [24, 54, 84]) g.fillRect(6, y, 18, 3); });
  card.position.set(EX - .0, EY - .12, EZ + ED / 2 - .022); card.rotation.y = Math.PI; root.add(card);
  // 1) Datalogger faceplate (CR1000X-style: labeled green Phoenix screw strips, ports, LEDs)
  const face = decal('saaLogger2', .204, .082, 256, 104, (g, w, h) => {
    g.fillStyle = '#1e242a'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#9aa6b0'; g.lineWidth = 3; g.strokeRect(2, 2, w - 4, h - 4);
    // Top green Phoenix terminal strip with individual brass screws
    g.fillStyle = '#258f47'; g.fillRect(10, 6, 236, 18);
    for (let i = 0; i < 16; i++) { g.fillStyle = '#d4af37'; g.beginPath(); g.arc(18 + i * 14.6, 15, 3, 0, 7); g.fill(); }
    // Brand & model header
    g.fillStyle = '#eef4f8'; g.font = '700 15px monospace'; g.fillText('CR1000X', 14, 46);
    g.fillStyle = '#7fa3b8'; g.font = '600 10px monospace'; g.fillText('DATALOGGER · TELEMETRY', 92, 46);
    // Status LEDs (PWR / STAT / COM)
    for (const [x, c, lb] of [[20, '#3ef08a', 'PWR'], [54, '#ffd27a', 'COM'], [88, '#4fd1c5', 'LOG']]) {
      g.fillStyle = c; g.beginPath(); g.arc(x, 66, 4.5, 0, 7); g.fill();
      g.fillStyle = '#9fb2bf'; g.font = '600 9px monospace'; g.fillText(lb, x - 9, 82);
    }
    // CS I/O DB9 + Ethernet + USB-C + 12V terminal block
    g.fillStyle = '#aeb8c0'; g.fillRect(118, 58, 34, 18); g.fillStyle = '#161a1e'; g.fillRect(123, 62, 24, 10);
    g.fillStyle = '#aeb8c0'; g.fillRect(160, 58, 22, 18); g.fillStyle = '#161a1e'; g.fillRect(164, 62, 14, 10);
    g.fillStyle = '#258f47'; g.fillRect(192, 56, 48, 22);
    for (let i = 0; i < 3; i++) { g.fillStyle = '#d4af37'; g.beginPath(); g.arc(202 + i * 14, 67, 3, 0, 7); g.fill(); }
    g.fillStyle = '#8fa3ae'; g.font = '600 8px monospace'; g.fillText('CS I/O   ETH     12V  G', 118, 92);
  });
  face.position.set(EX + .06, EY + .148, EZ + .034); face.rotation.y = Math.PI; root.add(face);
  // 2) Solar Charge Controller faceplate (Morningstar SunSaver-style)
  const ctrl = decal('saaCtrl2', .116, .056, 160, 78, (g, w, h) => {
    g.fillStyle = '#181e24'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#f2c300'; g.fillRect(0, 0, w, 16);
    g.fillStyle = '#11161a'; g.font = '800 10px system-ui,sans-serif'; g.fillText('SUNSAVER 10A · SOLAR', 8, 12);
    for (const [x, c, lb] of [[32, '#3ef08a', 'CHG'], [80, '#4fd1c5', 'BATT'], [128, '#ffd27a', 'LOAD']]) {
      g.fillStyle = c; g.beginPath(); g.arc(x, 34, 5, 0, 7); g.fill();
      g.fillStyle = '#c4d2dc'; g.font = '700 9px monospace'; g.textAlign = 'center'; g.fillText(lb, x, 50);
    }
    g.fillStyle = '#2b343c'; g.fillRect(6, 56, w - 12, 16);
    g.fillStyle = '#9db2c0'; g.font = '600 8px monospace'; g.textAlign = 'center';
    g.fillText('SOL + -   BAT + -   LD + -', w / 2, 67);
  });
  ctrl.position.set(EX - .12, EY + .144, EZ + .041); ctrl.rotation.y = Math.PI; root.add(ctrl);
  // 3) Cellular Modem faceplate (Sierra Wireless AirLink LTE-style)
  const modemDec = decal('saaModem', .058, .086, 96, 144, (g, w, h) => {
    g.fillStyle = '#26313d'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#627487'; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4);
    g.fillStyle = '#eef4f8'; g.font = '700 11px monospace'; g.fillText('AIRLINK', 10, 22);
    g.fillStyle = '#4fd1c5'; g.font = '700 9px monospace'; g.fillText('4G LTE · CELL', 10, 36);
    const leds = [['PWR', '#3ef08a'], ['NET', '#3ef08a'], ['SIG', '#4fd1c5'], ['ACT', '#ffd27a'], ['GPS', '#3ef08a']];
    leds.forEach(([lb, c], i) => {
      const y = 56 + i * 16;
      g.fillStyle = c; g.beginPath(); g.arc(18, y, 4, 0, 7); g.fill();
      g.fillStyle = '#cfdce5'; g.font = '700 10px monospace'; g.fillText(lb, 30, y + 3.5);
    });
    g.fillStyle = '#14191e'; g.fillRect(10, 128, 76, 10);
  });
  modemDec.position.set(EX - .13, EY - .04, EZ + .041); modemDec.rotation.y = Math.PI; root.add(modemDec);
  // 4) SAA-232 Interface faceplate
  const intfDec = decal('saaIntf', .038, .096, 72, 160, (g, w, h) => {
    g.fillStyle = '#1e242b'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#4a5763'; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4);
    g.fillStyle = '#3aa846'; g.fillRect(6, 8, w - 12, 18);
    g.fillStyle = '#ffffff'; g.font = '800 11px monospace'; g.textAlign = 'center'; g.fillText('SAA-232', w / 2, 21);
    for (const [y, c, lb] of [[48, '#3ef08a', 'PWR'], [70, '#ffd27a', 'TX'], [92, '#4fd1c5', 'RX']]) {
      g.fillStyle = c; g.beginPath(); g.arc(18, y, 4, 0, 7); g.fill();
      g.fillStyle = '#c8d6df'; g.font = '700 10px monospace'; g.textAlign = 'left'; g.fillText(lb, 28, y + 3.5);
    }
    g.fillStyle = '#8da0ad'; g.font = '600 9px monospace'; g.textAlign = 'center';
    g.fillText('RS-232', w / 2, 124); g.fillText('INTERF.', w / 2, 138);
  });
  intfDec.position.set(EX + .135, EY - .07, EZ + .041); intfDec.rotation.y = Math.PI; root.add(intfDec);
  // 5) 12V SLA AGM Battery front label
  const batDec = decal('saaBat', .122, .072, 180, 104, (g, w, h) => {
    g.fillStyle = '#21262b'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#d8263a'; g.fillRect(0, 0, w, 20);
    g.fillStyle = '#ffffff'; g.font = '800 12px system-ui,sans-serif'; g.fillText('12V · 12Ah AGM', 10, 14);
    g.fillStyle = '#e5edf2'; g.font = '700 12px monospace'; g.fillText('SEALED LEAD-ACID', 10, 42);
    g.fillStyle = '#9aaab5'; g.font = '600 10px monospace'; g.fillText('FLOAT: 13.5–13.8V', 10, 62);
    g.fillText('CYCLE: 14.4–15.0V', 10, 78);
    g.fillStyle = '#ff6b6b'; g.font = '800 14px monospace'; g.fillText('+', 154, 44);
    g.fillStyle = '#9aaab5'; g.fillText('−', 154, 78);
  });
  batDec.position.set(EX + .10, EY - EH / 2 + .056, EZ - .017); batDec.rotation.y = Math.PI; root.add(batDec);
  // solar panel, portrait, steep tilt, on the side arm
  const panel = new THREE.Group(); panel.position.set(PX + .32, 2.2, -.1); panel.rotation.set(.32, 0, 0); root.add(panel);
  panel.add(mesh(cached('inPanel2', () => mergeDispose([paintGeo(new THREE.BoxGeometry(.46, .6, .03), '#d0d4d7'), paintGeo(new THREE.BoxGeometry(.42, .56, .01).translate(0, 0, -.017), '#1d2a3f'),
    ...[-.07, .07].map(x => paintGeo(new THREE.BoxGeometry(.004, .56, .004).translate(x * 1.5, 0, -.023), '#8a9ab0')), ...[-.21, -.14, -.07, 0, .07, .14, .21].map(y => paintGeo(new THREE.BoxGeometry(.42, .003, .004).translate(0, y, -.023), '#8a9ab0'))]))));
  // the door: hinged on its left edge (as you face it), swings out to the left; laminated wiring schematic, open-top mesh pouch with spare tools, LTE SIM card & silica gel desiccant pack
  const door = new THREE.Group(); door.position.set(EX + EW / 2, EY, front); root.add(door);
  door.add(mesh(cached('inDoor4', () => mergeDispose([
    // Door outer shell, inner gasket frame, latches & hinges
    paintGeo(new THREE.BoxGeometry(EW, EH, .03).translate(-EW / 2, 0, -.015), '#f2f2ec'),
    paintGeo(new THREE.BoxGeometry(EW - .03, EH - .03, .01).translate(-EW / 2, 0, .004), '#e6e6df'),
    ...[.16, -.16].map(y => paintGeo(new THREE.BoxGeometry(.03, .045, .02).translate(-EW + .005, y, -.02), '#c4c9cd')),
    ...[.18, -.18].map(y => paintGeo(new THREE.BoxGeometry(.02, .06, .03).translate(.005, y, -.01), '#b9bec2')),
    // Clear document sleeve frame + top stainless retaining clips around the wiring diagram
    paintGeo(new THREE.BoxGeometry(EW - .086, .248, .003).translate(-EW / 2, .086, .0095), '#cfd6d9'),
    ...[-.28, -.12].map(x => paintGeo(new THREE.BoxGeometry(.026, .012, .009).translate(x, .208, .013), '#adb5bd')),
    // 3D open-top utility pouch (back, bottom, side gussets, front wall + top elastic binding lip)
    paintGeo(new THREE.BoxGeometry(.304, .118, .004).translate(-EW / 2, -.156, .010), '#15181c'),
    paintGeo(new THREE.BoxGeometry(.304, .008, .030).translate(-EW / 2, -.213, .023), '#1d2127'),
    paintGeo(new THREE.BoxGeometry(.008, .118, .028).translate(-EW / 2 - .148, -.156, .022), '#1d2127'),
    paintGeo(new THREE.BoxGeometry(.008, .118, .028).translate(-EW / 2 + .148, -.156, .022), '#1d2127'),
    paintGeo(new THREE.BoxGeometry(.304, .106, .006).translate(-EW / 2, -.162, .036), '#20252b'),
    paintGeo(new THREE.BoxGeometry(.308, .010, .010).translate(-EW / 2, -.109, .036), '#111418'),
    // Spare Tool 1 (far left): Campbell/Wera-style precision flathead terminal screwdriver (yellow/black fluted handle + thin steel shaft)
    cyl(.0095, .062, -.312, -.112, .022, '#f2c200', 10),
    cyl(.0102, .022, -.312, -.092, .022, '#1b1f24', 10),
    cyl(.0078, .010, -.312, -.078, .022, '#f2c200', 10),
    cyl(.0022, .068, -.312, -.166, .022, '#cfd6dc', 8),
    // Spare Tool 2 (mid-left): Red-handled mini needle-nose pliers peeking out of pouch
    paintGeo(new THREE.BoxGeometry(.008, .056, .008).rotateZ(.14).translate(-.276, -.104, .022), '#d62828'),
    paintGeo(new THREE.BoxGeometry(.008, .056, .008).rotateZ(-.14).translate(-.258, -.104, .022), '#d62828'),
    cyl(.0075, .009, -.267, -.134, .022, '#8b959e', 10),
    paintGeo(new THREE.BoxGeometry(.009, .038, .006).translate(-.267, -.156, .022), '#b8c0c8'),
    // Spare Tool 3 (left-center): Roll of black vinyl electrical tape facing viewer, peeking above pouch lip
    paintGeo(new THREE.CylinderGeometry(.024, .024, .014, 16).rotateX(Math.PI / 2).translate(-.215, -.104, .022), '#16181c'),
    paintGeo(new THREE.CylinderGeometry(.012, .012, .015, 12).rotateX(Math.PI / 2).translate(-.215, -.104, .022), '#d8cfb8'),
    // Spare LTE SIM card carrier (center-right): rigid white/teal carrier card peeking cleanly above pouch lip
    paintGeo(new THREE.BoxGeometry(.054, .078, .0035).rotateZ(-.04).translate(-.152, -.096, .023), '#f7f9fa'),
    // Desiccant Pack ("desi pack", far right): puffy Tyvek silica gel pillow pack tucked in right side of pouch
    paintGeo(new THREE.BoxGeometry(.074, .086, .012).rotateZ(.05).translate(-.088, -.098, .022), '#f4f2eb'),
    paintGeo(new THREE.BoxGeometry(.078, .008, .004).rotateZ(.05).translate(-.086, -.055, .022), '#e2dfd5'),
    paintGeo(new THREE.BoxGeometry(.064, .072, .015).rotateZ(.05).translate(-.088, -.098, .022), '#faf8f2'),
  ]))));
  // Woven mesh front texture on the tool pouch (gives authentic stitched pocket look instead of flat black slab)
  const pouchMesh = decal('saaPouch2', .296, .100, 256, 96, (g, w, h) => {
    g.fillStyle = '#1b2026'; g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(255,255,255,0.09)'; g.lineWidth = 1;
    for (let x = 0; x < w; x += 6) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    for (let y = 0; y < h; y += 6) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    // Subtle dark stitched seam & vertical divider pockets
    g.strokeStyle = '#36414d'; g.lineWidth = 2; g.strokeRect(3, 3, w - 6, h - 6);
    g.setLineDash([4, 3]);
    for (const x of [96, 178]) { g.beginPath(); g.moveTo(x, 4); g.lineTo(x, h - 4); g.stroke(); }
    g.setLineDash([]);
    g.fillStyle = 'rgba(210,222,232,0.52)'; g.font = '700 9px monospace'; g.textAlign = 'center';
    g.fillText('SPARE TOOLS', 48, h - 10);
    g.fillText('SIM / FUSES', 137, h - 10);
    g.fillText('DESICCANT', 217, h - 10);
  });
  pouchMesh.position.set(-EW / 2, -.162, .040); door.add(pouchMesh);
  // Crisp printed LTE SIM card carrier decal (gold micro-SIM chip positioned cleanly above pouch lip)
  const simDec = decal('saaSim2', .052, .076, 96, 140, (g, w, h) => {
    g.fillStyle = '#f8fafb'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#0f6c74'; g.fillRect(0, 0, w, 22);
    g.fillStyle = '#ffffff'; g.font = '800 10.5px system-ui,sans-serif'; g.fillText('4G LTE SIM', 7, 15);
    g.fillStyle = '#2a3540'; g.font = '700 8.5px monospace'; g.fillText('SPARE · DATA', 7, 34);
    // Punch-out SIM card frame + metallic gold contact chip (upper half so fully visible above pouch lip)
    g.strokeStyle = '#9aa8b4'; g.lineWidth = 1.4; g.setLineDash([3, 2]);
    g.strokeRect(16, 40, 64, 42); g.setLineDash([]);
    g.fillStyle = '#e2b84c'; g.fillRect(28, 46, 40, 30);
    g.strokeStyle = '#8f6b18'; g.lineWidth = 1.2; g.strokeRect(28, 46, 40, 30);
    g.beginPath();
    g.moveTo(41, 46); g.lineTo(41, 76); g.moveTo(55, 46); g.lineTo(55, 76);
    g.moveTo(28, 57); g.lineTo(68, 57); g.moveTo(28, 65); g.lineTo(68, 65);
    g.stroke();
    g.fillStyle = '#60707d'; g.font = '600 8px monospace';
    g.fillText('ICCID: 89302', 8, 98); g.fillText('APN: m2m.tel', 8, 110);
  });
  simDec.position.set(-.152, -.096, .0255); simDec.rotation.z = -.04; door.add(simDec);
  // Crisp Tyvek Silica Gel Desiccant Pack decal ("SILICA GEL · DESICCANT · DO NOT EAT" + blue DRY dot above pouch lip)
  const desiDec = decal('saaDesi2', .064, .072, 128, 144, (g, w, h) => {
    g.fillStyle = '#f8f6ef'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#2b5ea8'; g.lineWidth = 3; g.strokeRect(5, 5, w - 10, h - 10);
    g.fillStyle = '#2b5ea8'; g.fillRect(8, 9, w - 16, 22);
    g.fillStyle = '#ffffff'; g.font = '800 12.5px system-ui,sans-serif'; g.textAlign = 'center';
    g.fillText('SILICA GEL', w / 2, 24);
    g.fillStyle = '#1e3f73'; g.font = '800 11px system-ui,sans-serif';
    g.fillText('DESICCANT', w / 2, 44);
    g.fillStyle = '#c62828'; g.font = '800 9.5px system-ui,sans-serif';
    g.fillText('DO NOT EAT', w / 2, 59);
    // Moisture indicator bead window (blue = dry, positioned cleanly above pouch lip)
    g.fillStyle = '#2563eb'; g.beginPath(); g.arc(w / 2, 78, 10, 0, 7); g.fill();
    g.strokeStyle = '#1e3a8a'; g.lineWidth = 1.5; g.stroke();
    g.fillStyle = '#ffffff'; g.font = '700 7px monospace'; g.fillText('DRY', w / 2, 81);
    g.fillStyle = '#475569'; g.font = '600 8px monospace';
    g.fillText('50g · NON-TOXIC', w / 2, 106);
    g.fillText('REPLACE IF PINK', w / 2, 120);
  });
  desiDec.position.set(-.088, -.098, .0302); desiDec.rotation.z = .05; door.add(desiDec);
  // High-res color-coded SAA Telemetry Electrical Wiring Schematic in the upper clear sleeve
  const sheet = decal('saaSheet2', EW - .094, .236, 440, 310, (g, w, h) => {
    g.fillStyle = '#f8f8f3'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#27313b'; g.lineWidth = 2.5; g.strokeRect(8, 8, w - 16, h - 16);
    // Title banner
    g.fillStyle = '#1d2731'; g.fillRect(8, 8, w - 16, 30);
    g.fillStyle = '#ffffff'; g.font = '800 13px system-ui,sans-serif'; g.fillText('SAA STATION · ELECTRICAL SCHEMATIC', 18, 28);
    g.fillStyle = '#4fd1c5'; g.font = '700 10px monospace'; g.textAlign = 'right'; g.fillText('12V DC · REV 2.1', w - 18, 27);
    g.textAlign = 'left';
    const box = (x, y, bw, bh, hdr, col, lines) => {
      g.fillStyle = '#ffffff'; g.fillRect(x, y, bw, bh);
      g.fillStyle = col; g.fillRect(x, y, bw, 18);
      g.strokeStyle = '#2b3642'; g.lineWidth = 1.8; g.strokeRect(x, y, bw, bh);
      g.fillStyle = '#ffffff'; g.font = '800 9.5px monospace'; g.fillText(hdr, x + 6, y + 12.5);
      g.fillStyle = '#1e293b'; g.font = '600 8.5px monospace';
      lines.forEach((ln, i) => g.fillText(ln, x + 6, y + 31 + i * 12));
    };
    const wire = (pts, col, lw = 2.4, dash = []) => {
      g.strokeStyle = col; g.lineWidth = lw; g.setLineDash(dash);
      g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke();
      g.setLineDash([]);
    };
    // Components matching the cabinet layout
    box(22, 54, 96, 54, 'SOLAR 20W', '#1e40af', ['PV+  (RED)', 'PV−  (BLK)']);
    box(156, 50, 126, 66, 'SUNSAVER 10A', '#d97706', ['SOLAR  BATT  LOAD', '+  −   +  −  +  −', 'PWM 12V REG.']);
    box(318, 54, 98, 58, '12V 12Ah AGM', '#b91c1c', ['+ POS  (RED)', '− NEG  (BLK)', '10A INLINE FUSE']);
    box(22, 152, 126, 76, 'CR1000X LOGGER', '#2f8f3a', ['12V / G   PWR IN', 'C1/C2     RS-232', 'SW12V     MODEM', 'GND LUG → POLE']);
    box(180, 156, 102, 66, 'SAA-232 INTF', '#334155', ['RS-232 ← LOG', '4-WIRE → SAA', 'PWR / TX / RX']);
    box(314, 154, 102, 68, 'AIRLINK 4G LTE', '#0f766e', ['12V DC  SW12', 'ETH/SER  LOG', 'ANT → WHIP']);
    // Wires: Solar -> SunSaver (Red/Blk)
    wire([[118, 76], [156, 76]], '#dc2626'); wire([[118, 86], [156, 86]], '#1e293b');
    // Wires: SunSaver -> Battery with 10A Fuse symbol
    wire([[282, 74], [318, 74]], '#dc2626'); wire([[282, 86], [318, 86]], '#1e293b');
    g.fillStyle = '#fff'; g.fillRect(292, 69, 16, 10); g.strokeStyle = '#dc2626'; g.lineWidth = 1.6; g.strokeRect(292, 69, 16, 10);
    g.fillStyle = '#b91c1c'; g.font = '700 7.5px monospace'; g.fillText('10A', 293, 66);
    // Wires: SunSaver LOAD -> 12V DC Power Bus -> CR1000X & AirLink
    wire([[248, 116], [248, 132], [68, 132], [68, 152]], '#dc2626');
    wire([[258, 116], [258, 138], [78, 138], [78, 152]], '#1e293b');
    wire([[248, 132], [356, 132], [356, 154]], '#dc2626');
    wire([[258, 138], [366, 138], [366, 154]], '#1e293b');
    // Wires: CR1000X -> SAA-232 (4-color RS-232 bundle)
    wire([[148, 178], [180, 178]], '#16a34a', 2); wire([[148, 185], [180, 185]], '#eab308', 2);
    wire([[148, 192], [180, 192]], '#2563eb', 2); wire([[148, 199], [180, 199]], '#1e293b', 2);
    // Downhole SAA Array callout
    wire([[231, 222], [231, 246]], '#16a34a', 3);
    g.fillStyle = '#166534'; g.font = '800 9.5px monospace'; g.fillText('▼ DOWNHOLE SAA ARRAY', 166, 258);
    // Bottom legend / service box
    g.fillStyle = '#eef2f5'; g.fillRect(18, 268, w - 36, 26);
    g.strokeStyle = '#94a3b8'; g.lineWidth = 1; g.strokeRect(18, 268, w - 36, 26);
    g.fillStyle = '#1e293b'; g.font = '700 9px monospace';
    g.fillText('RED:+12V  BLK:GND  GRN:TX  YEL:RX  BLU:12V-SAA   |   CHECK DESICCANT & SIM', 26, 284);
  });
  sheet.position.set(-EW / 2, .086, .012); door.add(sheet);
  let open = false, k = 0;
  return { root, type: 'SAA', door,
    update(dt) { const t = open ? 1 : 0; if (Math.abs(t - k) < 1e-3) return false; k += (t - k) * Math.min(1, dt * 5); if (Math.abs(t - k) < 1e-3) k = t; door.rotation.y = -1.95 * k; return true; },
    toggle() { open = !open; }, setOpen(b) { open = !!b; }, get open() { return open; } };
}
function makeInstrument(type, opts = {}) {
  const t = String(type || '').toLowerCase();
  if (t.startsWith('saa')) return makeSAA();
  if (t.includes('water') || t.includes('standpipe') || t.includes('well')) return makeWell();
  if (t.includes('survey') || t.includes('pin')) return makeSurveyPin();
  return makeSI(opts);
}

export { HATS, GESTURES, makeCharacter, boardPose, INSTR_TYPES, makeInstrument };
