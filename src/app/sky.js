import 'sw/multiplayer';   // keeps the start-up order: this file runs right after multiplayer.js
import * as THREE from 'three';
import { $, PERF, toast, renderer, scene, DARK_BG, SKY, camera, hemi, sun, kick, T, mode } from 'sw/core';
import { set_TOD_ON } from 'sw/terrain-mesh';
import { ll } from 'sw/map';
import { syncSunLight } from 'sw/view';
import { TRK, truckGroup } from 'sw/truck';
import { heliGroup } from 'sw/heli';

// ---------- day & night ----------
// Real sun position (NOAA-style low-precision formulas, ~0.5° — plenty for lighting) for the loaded site.
// Time is your computer's local clock time (so Edmonton = MST/MDT). Moon is decorative, not astronomical.
const D2R = Math.PI / 180;
function sunPos(date, lat, lon) {
  const d = date.getTime() / 86400000 + 2440587.5 - 2451545.0;              // days since J2000
  const g = (357.529 + 0.98560028 * d) * D2R, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * D2R, e = (23.439 - 0.00000036 * d) * D2R;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const H = (gmst * 15 + lon) * D2R - ra, la = lat * D2R;
  const alt = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.cos(dec) * Math.sin(H), Math.sin(dec) * Math.cos(la) - Math.cos(dec) * Math.cos(H) * Math.sin(la));
  return { alt: alt / D2R, az: ((az / D2R) + 360) % 360 };
}
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const dirFrom = (az, alt, v) => v.set(Math.sin(az * D2R) * Math.cos(alt * D2R), Math.sin(alt * D2R), -Math.cos(az * D2R) * Math.cos(alt * D2R));

let atmosHook = () => {}, atmosFog = () => {}, CLOUDS = 0;   // set by WEATHER (overcast tint + rain haze)
const TOD = (() => {
  const C = { day: new THREE.Color(0xbfd3df), dusk: new THREE.Color(0xe7a774), night: new THREE.Color(0x070b14),
              hDay: new THREE.Color(0xffffff), hNight: new THREE.Color(0x5a6f99), gDay: new THREE.Color(0x8a9488), gNight: new THREE.Color(0x10141c),
              sDay: new THREE.Color(0xffffff), sLow: new THREE.Color(0xffb070) };
  const DOME = 3000;                                    // sky objects ride on a sphere around the camera (inside camera.far)
  const sky = new THREE.Group(); sky.userData.land = true; scene.add(sky);
  const starGeo = new THREE.BufferGeometry(), N = 1800, pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const u = Math.random(), th = Math.random() * Math.PI * 2, y = 0.02 + 0.98 * u, r = Math.sqrt(1 - y * y);
    pos.set([Math.cos(th) * r * DOME, y * DOME, Math.sin(th) * r * DOME], i * 3);
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false });
  const stars = new THREE.Points(starGeo, starMat); stars.frustumCulled = false; sky.add(stars);
  const disc = (col, r) => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, col); gr.addColorStop(0.45, col); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const m = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, fog: false, depthWrite: false });
    const sp = new THREE.Sprite(m); sp.scale.setScalar(r); sp.frustumCulled = false; sky.add(sp); return sp;
  };
  const sunDisc = disc('rgba(255,246,214,1)', 260), moonDisc = disc('rgba(222,228,240,1)', 170);
  sky.visible = false;
  const moon = new THREE.DirectionalLight(0x9fb4e0, 0); moon.visible = false; scene.add(moon); scene.add(moon.target);
  const lamp = new THREE.SpotLight(0xfff2dc, 0, 90, 0.55, 0.6, 1);
  lamp.position.set(0, 0, 0); lamp.target.position.set(0, -0.35, -1); lamp.visible = false; camera.add(lamp, lamp.target);
  const heads = [-0.74, 0.74].map(x => {
    const l = new THREE.SpotLight(0xfff6d8, 0, 160, 0.42, 0.5, 1);
    l.position.set(x, -TRK.cgH + 1.14, -3.0); l.target.position.set(x, -TRK.cgH - 0.6, -20);
    l.visible = false; truckGroup.add(l, l.target); return l;
  });
  // helicopter searchlight: forward-down spot + faint beam cone
  const search = new THREE.SpotLight(0xfff4e0, 0, 600, 0.2, 0.45, 1);
  search.position.set(0, -1.1, -1.6); search.target.position.set(0, -58, -34); search.visible = false;
  heliGroup.add(search, search.target);
  const beam = (() => {
    const L = 45, g = new THREE.ConeGeometry(L * Math.tan(0.2), L, 24, 1, true); g.translate(0, -L / 2, 0);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xfff1d0, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
    m.position.copy(search.position);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), search.target.position.clone().sub(search.position).normalize());
    m.visible = false; heliGroup.add(m); return m;
  })();
  const st = { on: false, play: false, min: 720, lampAuto: true, lampOn: false, night: 0 };
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  $('todDate').value = today();
  const when = () => { const [y, m, d] = $('todDate').value.split('-').map(Number); return new Date(y, m - 1, d, Math.floor(st.min / 60), st.min % 60); };
  const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;

  function apply() {
    if (!st.on) return;
    $('todV').textContent = hhmm(st.min);
    if (!T) { $('todSun').textContent = 'load terrain'; return; }
    const [lat, lon] = ll(T.cx, T.cy);
    const p = sunPos(when(), lat, lon);
    const day = sstep(-6, 8, p.alt), low = 1 - sstep(2, 20, p.alt), tw = sstep(-8, 2, p.alt) * (1 - sstep(4, 14, p.alt));
    st.night = 1 - sstep(-10, -2, p.alt);
    SKY.copy(C.night).lerp(C.day, day).lerp(C.dusk, tw * 0.55);
    scene.background = SKY;
    if (scene.fog) scene.fog.color.copy(SKY);
    renderer.setClearColor(SKY);
    dirFrom(p.az, Math.max(p.alt, 0.5), sun.position);
    sun.color.copy(C.sDay).lerp(C.sLow, low);
    sun.intensity = 1.6 * sstep(-1, 6, p.alt);
    hemi.intensity = 0.14 + 1.06 * day;
    hemi.color.copy(C.hNight).lerp(C.hDay, day); hemi.groundColor.copy(C.gNight).lerp(C.gDay, day);
    dirFrom((p.az + 180) % 360, Math.max(20, -p.alt), moon.position);
    moon.intensity = 0.35 * st.night;
    starMat.opacity = st.night;
    dirFrom(p.az, p.alt, sunDisc.position).multiplyScalar(DOME * 0.97); sunDisc.visible = p.alt > -2;
    dirFrom((p.az + 180) % 360, Math.max(20, -p.alt), moonDisc.position).multiplyScalar(DOME * 0.97);
    moonDisc.material.opacity = st.night; moonDisc.visible = st.night > 0.02;
    $('todSun').textContent = p.alt > 0 ? `sun ${p.alt.toFixed(0)}° · ${p.az.toFixed(0)}°` : p.alt > -6 ? 'twilight' : 'night';
    if (st.lampAuto) st.lampOn = st.night > 0.5;
    lights();
    atmosHook();
  }
  // lights at 0 intensity still cost per-pixel shading on the whole terrain; hide them instead
  // (toggling recompiles shaders once, only when lights change state)
  let lastLightKey = '';
  function lights() {
    const on = st.on && st.lampOn && PERF.spot;   // phones: spotlights cost too much per pixel
    const mv = moon.intensity > 0;
    const key = `${on ? 1 : 0}:${mode}:${mv ? 1 : 0}`;
    if (key === lastLightKey) return;
    lastLightKey = key;
    lamp.intensity = on && (mode === 'walk' || mode === 'fly') ? 14 : 0;
    for (const h of heads) h.intensity = on && mode === 'drive' ? 40 : 0;    // drive only: each spotlight shades every terrain pixel
    search.intensity = on && mode === 'heli' ? 150 : 0;
    const sv = search.intensity > 0;
    if (search.visible !== sv) { search.visible = sv; beam.visible = sv; kick(); }
    const lv = lamp.intensity > 0, hv = heads[0].intensity > 0;
    if (lamp.visible !== lv) { lamp.visible = lv; kick(); }
    if (heads[0].visible !== hv) { heads.forEach(h => h.visible = hv); kick(); }
    if (moon.visible !== mv) { moon.visible = mv; kick(); }
  }
  function restore() {
    if (!T) { scene.background = DARK_BG; renderer.setClearColor(DARK_BG); if (scene.fog) scene.fog.color.copy(DARK_BG); }
    else { SKY.setHex(0xbfd3df); scene.background = SKY; renderer.setClearColor(SKY); if (scene.fog) scene.fog.color.copy(SKY); }
    hemi.intensity = 1.7; hemi.color.copy(C.hDay); hemi.groundColor.copy(C.gDay);
    sun.color.copy(C.sDay); sun.intensity = 0.7; moon.intensity = 0; starMat.opacity = 0;
    lamp.intensity = 0; heads.forEach(h => h.intensity = 0);
    lights();
    syncSunLight();
    atmosHook();
  }
  function setOn(v) {
    st.on = v; set_TOD_ON(v); sky.visible = v;
    $('todBtn').classList.toggle('on', v); $('todGrp').classList.toggle('hidden', !v);
    if (!v) { st.play = false; $('todPlay').textContent = '▶'; restore(); }
    else { const d = new Date(); if ($('todDate').value === today()) { st.min = Math.round((d.getHours() * 60 + d.getMinutes()) / 5) * 5 % 1440; $('tod').value = st.min; } apply(); }
  }
  $('todBtn').onclick = e => { e.currentTarget.blur(); setOn(!st.on); };
  $('tod').oninput = e => { st.min = +e.target.value; apply(); };
  $('todDate').onchange = apply;
  $('todPlay').onclick = e => { e.currentTarget.blur(); st.play = !st.play; e.currentTarget.textContent = st.play ? '❚❚' : '▶'; };
  return {
    get on() { return st.on; },
    get playing() { return st.on && st.play; },
    get night() { return st.night; },
    refresh() { if (st.on) apply(); else restore(); },
    fogFix() { if (scene.fog) scene.fog.color.copy(SKY); atmosFog(); },
    reapply() { if (st.on) apply(); else restore(); },
    env() { return { on: st.on, min: Math.round(st.min), date: $('todDate').value }; },
    setEnv(e) {                                          // multiplayer: the host's clock
      if (!!e.on !== st.on) setOn(!!e.on);
      if (!st.on) return;
      st.play = false; $('todPlay').textContent = '▶';
      if (e.date && /^\d{4}-\d\d-\d\d$/.test(e.date)) $('todDate').value = e.date;
      if (Number.isFinite(e.min)) { st.min = Math.max(0, Math.min(1435, e.min)); $('tod').value = st.min; }
      apply();
    },   // rebuild sky/light from scratch (weather changed)
    lampToggle() {
      if (!st.on) { toast('Turn on 🌗 day & night first', 1500); return; }
      if (!PERF.spot) return;
      st.lampAuto = false; st.lampOn = !st.lampOn; lights();
      toast(st.lampOn ? (mode === 'drive' ? 'Headlights on' : mode === 'heli' ? 'Searchlight on' : 'Headlamp on') : 'Lights off', 1000);
    },
    frame(dt) {
      if (!st.on) return;
      sky.position.copy(camera.position);
      if (st.play) {
        st.min += dt * 60;
        if (st.min >= 1440) {
          st.min -= 1440; const d = when(); d.setDate(d.getDate() + 1);
          $('todDate').value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        }
        $('tod').value = Math.floor(st.min / 5) * 5; apply();
      } else lights();
    },
  };
})();
const lampToggle = () => TOD.lampToggle();

// Other files change these through a setter: an import is read-only.
export function set_atmosHook(v) { return atmosHook = v; }
export function set_atmosFog(v) { return atmosFog = v; }
export function set_CLOUDS(v) { return CLOUDS = v; }

export { sunPos, atmosHook, atmosFog, CLOUDS, TOD, lampToggle };
