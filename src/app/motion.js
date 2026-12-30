import 'sw/theme';   // keeps the start-up order: this file runs right after theme.js
import { THEME } from 'sw/theme';

// ======================================================================
//  SPRING MOTION LAYER (ported from savjo/rust-glass/src/animation.rs)
//  Tier 1:
//  - Gliding + drag-to-scrub pills (#top .seg, .mswitch, #lidTools .lseg)
//  - Bidirectional button-to-menu swell (.pnl, #vmenu, #lyMenu, .lyCtx)
//  - Bidirectional spring drawers (#layers, #attr, #pinCard, #profBox)
//  - Elastic press-lift (Tuning::PRESS) on Layers, Attribute Table, Photo Reel & HUD
//  Tier 2:
//  - Round mini-map (#mini) <-> full 2D map (#mapOv) circular bloom transition
//  - Spring-folding #info card & spring-in #toast notifications
//  Zero idle DOM reads; completely bypassed when THEME.motion === 'reduced'.
// ======================================================================

const TUNING = {
  SNAP:   { response: 0.22, damping: 1.00 },
  SMOOTH: { response: 0.38, damping: 0.86 },
  PRESS:  { response: 0.34, damping: 0.56 },
  BOUNCY: { response: 0.44, damping: 0.72 },
  APPEAR: { response: 0.42, damping: 0.74 },
  LEAVE:  { response: 0.22, damping: 1.00 },
  MAP_IN: { response: 0.46, damping: 0.92 },
  MAP_OUT:{ response: 0.28, damping: 1.00 },
};

class Spring {
  constructor(value = 0) {
    this.value = value;
    this.velocity = 0;
  }
  set(v) { this.value = v; this.velocity = 0; }
  step(target, tuning, dt, precision = 0.002) {
    if (this.value === target && this.velocity === 0) return false;
    const w = (Math.PI * 2) / Math.max(tuning.response, 0.01);
    const z = Math.min(1, Math.max(0.05, tuning.damping));
    const x0 = this.value - target;
    const v0 = this.velocity;
    let x, v, reach;
    if (z > 0.999) {
      const c = v0 + w * x0;
      const e = Math.exp(-w * dt);
      x = (x0 + c * dt) * e;
      v = (v0 - w * c * dt) * e;
      reach = Math.abs(x) + Math.abs(v + w * x) / (Math.E * w);
    } else {
      const wd = w * Math.sqrt(1 - z * z);
      const e = Math.exp(-z * w * dt);
      const s = Math.sin(wd * dt), c = Math.cos(wd * dt);
      const b = (v0 + z * w * x0) / wd;
      x = e * (x0 * c + b * s);
      v = e * (v0 * c - (z * w * b + wd * x0) * s);
      reach = Math.hypot(x, (v + z * w * x) / wd);
    }
    this.value = target + x;
    this.velocity = v;
    if (reach < precision) {
      this.value = target;
      this.velocity = 0;
      return false;
    }
    return true;
  }
}

// ---------- 1. Gliding + Drag-to-Scrub Spring Pills (zero idle DOM reads) ----------
function createSpringPill(getContainer, activeSel, styleClass, allowScrub = true) {
  let pill = null, box = null, boxObs = null;
  let init = false, dirty = true, moving = false;
  let tx = 0, tw = 0, ty = 0, th = 0;
  const sx = new Spring(0), sw = new Spring(0), slift = new Spring(0);
  let scrubbing = false, scrubX = 0, scrubW = 0, scrubBtn = null, pid = null;

  const markDirty = () => { dirty = true; };

  function bindBox(el) {
    if (boxObs) { boxObs.disconnect(); boxObs = null; }
    box = el;
    pill = el.querySelector(':scope > .sw-spring-pill');
    init = false;
    dirty = true;
    // Watch active-class changes inside this segmented bar so we never poll layout when idle
    boxObs = new MutationObserver(markDirty);
    boxObs.observe(el, { subtree: true, attributes: true, attributeFilter: ['class', 'disabled'] });
    if (!allowScrub || el._swScrubBound) return;
    el._swScrubBound = true;
    let startX = 0, moved = false;
    el.addEventListener('pointerdown', e => {
      if (THEME.motion === 'reduced') return;
      const btn = e.target.closest('button:not(:disabled)');
      if (!btn) return;
      startX = e.clientX;
      moved = false;
      pid = e.pointerId;
      scrubBtn = btn;
      scrubX = btn.offsetLeft;
      scrubW = btn.offsetWidth;
      dirty = true;
    });
    addEventListener('pointermove', e => {
      if (pid == null || e.pointerId !== pid) return;
      if (!moved && Math.abs(e.clientX - startX) > 6) {
        moved = true;
        scrubbing = true;
        el.classList.add('sw-scrubbing');
      }
      if (!scrubbing) return;
      const br = el.getBoundingClientRect();
      const btns = [...el.querySelectorAll('button:not(:disabled)')].filter(b => b.offsetWidth > 0);
      if (!btns.length) return;
      const relX = e.clientX - br.left;
      let best = btns[0], bestD = Infinity;
      for (const b of btns) {
        const d = Math.abs(relX - (b.offsetLeft + b.offsetWidth * 0.5));
        if (d < bestD) { bestD = d; best = b; }
      }
      scrubBtn = best;
      scrubW = best.offsetWidth;
      const minX = btns[0].offsetLeft;
      const maxX = btns[btns.length - 1].offsetLeft + btns[btns.length - 1].offsetWidth - scrubW;
      scrubX = Math.max(minX, Math.min(maxX, relX - scrubW * 0.5));
    });
    const end = e => {
      if (pid == null || e.pointerId !== pid) return;
      const was = scrubbing, target = scrubBtn;
      pid = null;
      scrubbing = false;
      dirty = true;
      el.classList.remove('sw-scrubbing');
      if (was && target && !target.classList.contains('on')) target.click();
    };
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  }

  function disable() {
    if (box) box.classList.remove('sw-has-pill', 'sw-scrubbing');
    if (pill) pill.style.opacity = '0';
    init = false;
    moving = false;
    dirty = true;
  }

  return {
    markDirty,
    disable,
    step(dt) {
      if (!dirty && !moving && !scrubbing) return;
      const curBox = getContainer();
      if (!curBox) {
        if (boxObs) { boxObs.disconnect(); boxObs = null; }
        box = null; pill = null; init = false; dirty = false; moving = false;
        return;
      }
      if (curBox !== box) bindBox(curBox);

      if (!pill) {
        pill = document.createElement('div');
        pill.className = `sw-spring-pill ${styleClass}`;
        pill.setAttribute('aria-hidden', 'true');
        box.insertBefore(pill, box.firstChild);
      }

      if (dirty || scrubbing) {
        dirty = false;
        if (box.offsetWidth < 10) { init = false; moving = false; return; }
        const active = box.querySelector(activeSel);
        if (!active || active.offsetWidth < 4) {
          box.classList.remove('sw-has-pill');
          pill.style.opacity = '0';
          moving = false;
          return;
        }
        box.classList.add('sw-has-pill');
        tx = scrubbing ? scrubX : active.offsetLeft;
        tw = scrubbing ? scrubW : active.offsetWidth;
        ty = active.offsetTop;
        th = active.offsetHeight;
        if (!init) {
          sx.set(tx); sw.set(tw); slift.set(0); init = true;
          pill.style.opacity = '1';
          pill.style.top = `${ty}px`;
          pill.style.height = `${th}px`;
          pill.style.width = `${tw.toFixed(2)}px`;
          pill.style.transform = `translate3d(${tx.toFixed(2)}px,0,0)`;
          moving = false;
          return;
        }
      }

      const mx = sx.step(tx, scrubbing ? TUNING.SNAP : TUNING.BOUNCY, dt, 0.15);
      const mw = sw.step(tw, TUNING.SMOOTH, dt, 0.15);
      const ml = slift.step(scrubbing ? 1 : 0, TUNING.PRESS, dt, 0.005);
      moving = mx || mw || ml;
      const stretch = Math.min(0.16, Math.abs(sx.velocity) / 1450);
      const lift = slift.value;
      pill.style.opacity = '1';
      pill.style.top = `${ty}px`;
      pill.style.height = `${th}px`;
      pill.style.width = `${Math.max(16, sw.value).toFixed(2)}px`;
      pill.classList.toggle('lifted', lift > 0.08);
      pill.style.transform = `translate3d(${sx.value.toFixed(2)}px,0,0) scaleX(${((1 + stretch) * (1 + lift * 0.08)).toFixed(3)}) scaleY(${((1 - stretch * 0.40) * (1 + lift * 0.15)).toFixed(3)})`;
    },
  };
}

// ---------- 2 & 3. Bidirectional Button-to-Menu Swell + Drawers ----------
const PANEL_TRIGGERS = {
  p_view: '#tView',
  p_sites: '#tSites',
  p_photos: '#tPhotos',
  p_mp: '#tMp',
  p_set: '#tSet',
  p_crew: '#tCrew, #tSet',
  vmenu: '#top .vbtn',
};

const panelAnims = new Map();
let lastClickedBtn = null;
let lastPointer = null;

addEventListener('pointerdown', e => {
  lastPointer = { x: e.clientX, y: e.clientY };
  const b = e.target && e.target.closest && e.target.closest('#top button, #layers .lyTop button');
  if (b) lastClickedBtn = b;
}, { passive: true, capture: true });

addEventListener('contextmenu', e => {
  lastPointer = { x: e.clientX, y: e.clientY };
}, { passive: true, capture: true });

function triggerButtonFor(el) {
  if (el.classList.contains('lyCtx') || el.id === 'atFiltPop') return null;
  if (el.id === 'lyMenu') {
    const lyBtn = lastClickedBtn && lastClickedBtn.closest('#layers .lyTop') ? lastClickedBtn : document.querySelector('#layers .lyTop .gb');
    if (lyBtn && lyBtn.offsetWidth > 0) return lyBtn;
  }
  const sel = PANEL_TRIGGERS[el.id];
  if (sel) {
    for (const part of sel.split(',')) {
      const b = document.querySelector(part.trim());
      if (b && b.offsetWidth > 0 && getComputedStyle(b).display !== 'none') return b;
    }
  }
  return lastClickedBtn && lastClickedBtn.isConnected ? lastClickedBtn : null;
}

function measureMenuGeometry(el, btn) {
  const prevT = el.style.transform;
  el.style.transform = 'none';
  const pr = el.getBoundingClientRect();
  el.style.transform = prevT;
  if (pr.width < 10 || pr.height < 10) return null;
  let minSx = 0.28, minSy = 0.14, dx = 0, dy = -20, ox = pr.width * 0.5, oy = 0;
  if (btn) {
    const br = btn.getBoundingClientRect();
    if (br.width > 4 && br.height > 4) {
      const bx = br.left + br.width * 0.5;
      const by = br.top + br.height * 0.5;
      ox = Math.max(16, Math.min(pr.width - 16, bx - pr.left));
      oy = 0;
      minSx = Math.max(0.22, Math.min(0.68, br.width / pr.width));
      minSy = Math.max(0.10, Math.min(0.45, br.height / pr.height));
      dx = bx - (pr.left + ox);
      dy = (by - pr.top) - br.height * 0.5;
    }
  } else if ((el.classList.contains('lyCtx') || el.id === 'atFiltPop') && lastPointer) {
    ox = Math.max(8, Math.min(pr.width - 8, lastPointer.x - pr.left));
    oy = Math.max(8, Math.min(pr.height - 8, lastPointer.y - pr.top));
    minSx = 0.62; minSy = 0.48; dx = 0; dy = -6;
  }
  return { minSx, minSy, dx, dy, ox, oy };
}

function applyPanelFrame(el, a) {
  const p = Math.max(0, a.sp.value);
  if (a.kind === 'menu' && a.geom) {
    const g = a.geom;
    const sx = g.minSx + (1 - g.minSx) * p;
    const sy = g.minSy + (1 - g.minSy) * p;
    const tx = g.dx * (1 - p);
    const ty = g.dy * (1 - p);
    el.style.transform = `translate3d(${tx.toFixed(2)}px,${ty.toFixed(2)}px,0) scale(${sx.toFixed(4)},${sy.toFixed(4)})`;
    const baseRad = el.classList.contains('lyCtx') ? 16 : 20;
    const rad = baseRad + Math.max(0, 1 - p) * 20;
    el.style.borderRadius = `${rad.toFixed(1)}px`;
    el.style.opacity = `${Math.max(0, Math.min(1, p * 1.85)).toFixed(3)}`;
  } else if (a.kind === 'drawer') {
    const tx = -34 * (1 - p);
    const sc = 0.94 + 0.06 * p;
    el.style.transform = `translate3d(${tx.toFixed(2)}px,0,0) scale(${sc.toFixed(4)})`;
    el.style.opacity = `${Math.max(0, Math.min(1, p * 1.55)).toFixed(3)}`;
  } else {
    const ty = 34 * (1 - p);
    const sc = 0.95 + 0.05 * p;
    el.style.transform = `translate3d(0,${ty.toFixed(2)}px,0) scale(${sc.toFixed(4)})`;
    el.style.opacity = `${Math.max(0, Math.min(1, p * 1.55)).toFixed(3)}`;
  }
}

function clearPanelStyle(el) {
  el.classList.remove('sw-closing');
  el.style.transform = '';
  el.style.opacity = '';
  el.style.borderRadius = '';
}

function startSurfaceTransition(el, opening, kind) {
  if (THEME.motion === 'reduced') {
    clearPanelStyle(el);
    panelAnims.delete(el);
    return;
  }

  let a = panelAnims.get(el);
  if (opening) {
    el.classList.remove('sw-closing');
    const btn = kind === 'menu' ? triggerButtonFor(el) : null;
    const geom = kind === 'menu' ? measureMenuGeometry(el, btn) : null;
    if (!a) {
      const sp = new Spring(0);
      sp.velocity = kind === 'menu' ? 1.4 : 1.5;
      a = { sp, target: 1, kind, geom, btn };
      panelAnims.set(el, a);
    } else {
      a.target = 1;
      if (geom) a.geom = geom;
      if (btn) a.btn = btn;
    }
    if (kind === 'menu' && a.geom) el.style.transformOrigin = `${a.geom.ox.toFixed(1)}px ${a.geom.oy.toFixed(1)}px`;
    else if (kind === 'drawer') el.style.transformOrigin = '0% 25%';
    else el.style.transformOrigin = '50% 100%';
    applyPanelFrame(el, a);
    if (kind === 'menu' && btn) kickElastic(btn, 0.92, 2.2);
  } else {
    el.classList.add('sw-closing');
    const btn = (a && a.btn) || (kind === 'menu' ? triggerButtonFor(el) : null);
    const geom = (a && a.geom) || (kind === 'menu' ? measureMenuGeometry(el, btn) : null);
    if (!a) {
      a = { sp: new Spring(1), target: 0, kind, geom, btn };
      panelAnims.set(el, a);
    } else {
      a.target = 0;
      if (geom && !a.geom) a.geom = geom;
    }
    if (kind === 'menu' && a.geom) el.style.transformOrigin = `${a.geom.ox.toFixed(1)}px ${a.geom.oy.toFixed(1)}px`;
  }
}

function stepPanelAnims(dt) {
  if (!panelAnims.size) return;
  for (const [el, a] of panelAnims) {
    if (!el.isConnected) { panelAnims.delete(el); continue; }
    const opening = a.target === 1;
    const tuning = opening ? (a.kind === 'menu' ? TUNING.BOUNCY : TUNING.APPEAR) : TUNING.LEAVE;
    const moving = a.sp.step(a.target, tuning, dt, 0.003);
    applyPanelFrame(el, a);
    if (!moving) {
      el.style.transform = '';
      el.style.opacity = '';
      el.style.borderRadius = '';
      if (!opening) el.classList.remove('sw-closing');
      panelAnims.delete(el);
    }
  }
}

function observeSurfaces(onDynamicChange) {
  const prevOpen = new WeakMap();
  const check = el => {
    const isOpen = (el.classList.contains('pnl') || el.id === 'shapes')
      ? el.classList.contains('on')
      : !el.classList.contains('hidden');
    const hadState = prevOpen.has(el);
    const wasOpen = !!prevOpen.get(el);
    prevOpen.set(el, isOpen);
    if (!hadState) return;
    if (isOpen !== wasOpen) {
      if (el.id === 'figBar') {
        const side = el.querySelector('.muSide');
        if (side && isOpen) startSurfaceTransition(side, true, 'drawer');
        onDynamicChange?.();
        return;
      }
      const kind = el.id === 'layers' ? 'drawer' : (el.id === 'attr' || el.id === 'pinCard' || el.id === 'profBox' || el.id === 'shapes') ? 'sheet' : 'menu';
      startSurfaceTransition(el, isOpen, kind);
    }
  };
  const mo = new MutationObserver(muts => {
    for (const m of muts) if (m.target instanceof Element) check(m.target);
  });
  const sel = '.pnl, #vmenu, #lyMenu, #layers, #attr, #atFiltPop, #pinCard, #shapes, #figBar';
  const watch = el => {
    if (!el || el._swMotionWatched) return;
    el._swMotionWatched = true;
    check(el);
    mo.observe(el, { attributes: true, attributeFilter: ['class'] });
  };
  document.querySelectorAll(sel).forEach(watch);

  // Watch floating popovers inside Photo Markup (#markUp) & Figure Preview (#figPreview)
  const POP_SEL = '.muFly, .muPenCard, .muPick, .muMenu, .muPop, .fpTblDock';
  function popSpring(el) {
    if (THEME.motion === 'reduced' || el.hidden || el.classList.contains('hidden')) return;
    el.classList.remove('sw-pop-in');
    void el.offsetWidth;
    el.classList.add('sw-pop-in');
  }
  function watchEditorRoot(root) {
    if (!root || root._swEdWatched) return;
    root._swEdWatched = true;
    const side = root.querySelector('.muSide');
    if (side) startSurfaceTransition(side, true, 'drawer');
    const railTools = root.querySelector(':is(.muRail, .fpRail) .muTools');
    if (railTools) startSurfaceTransition(railTools, true, 'drawer');
    const edObs = new MutationObserver(muts => {
      for (const m of muts) {
        if (m.type === 'attributes' && m.target instanceof Element && m.target.matches(POP_SEL)) {
          if (!m.target.hidden && !m.target.classList.contains('hidden')) popSpring(m.target);
        } else if (m.type === 'childList') {
          for (const n of m.addedNodes) {
            if (!(n instanceof Element)) continue;
            if (n.matches(POP_SEL)) popSpring(n);
            else n.querySelectorAll?.(POP_SEL).forEach(popSpring);
          }
        }
      }
    });
    edObs.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class'] });
    onDynamicChange?.();
  }

  // Watch dynamically appended panels (#profBox, .lyCtx, #markUp, #figPage, #figPreview, .fgMod)
  new MutationObserver(muts => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (!(n instanceof Element)) continue;
        if (n.matches(sel)) watch(n);
        if (n.id === 'profBox') startSurfaceTransition(n, true, 'sheet');
        else if (n.classList.contains('lyCtx')) startSurfaceTransition(n, true, 'menu');
        else if (n.id === 'markUp' || n.id === 'figPreview' || n.id === 'figPage') watchEditorRoot(n);
        else if (n.classList.contains('fgMod')) {
          const card = n.querySelector('.fgModCard');
          if (card) popSpring(card);
        }
      }
    }
  }).observe(document.body, { childList: true });
}

// ---------- 4. Elastic Press-Lift (Tuning::PRESS) ----------
const elasticMap = new Map();
const ELASTIC_SEL = [
  '#layers .lyRow',
  '#layers .lyTop .gb',
  '#layers .lyEye',
  '#layers .lyFold',
  '#layers .lyGrp button',
  '#layers #lySel button',
  '#lyMenu button',
  '.lyCtx button',
  '#attr .atTop button',
  '#attr .atH .atC:not(.num)',
  '#attr .atL',
  '#atFiltPop button',
  '#swipeUI .swPill .swX',
  '#phReelS button',
  '#phView .gb',
  '#markUp .muTop button',
  '#markUp .muTools button',
  '#markUp .muFly button:not(.penCol)',
  '#markUp .muPick button',
  '#markUp .muAct .gb',
  '#markUp .muSeg button',
  '#markUp .muIcoBtn',
  '#markUp .muCapBtn',
  '#markUp .muSwapBtn',
  '#markUp .muMore',
  '#markUp .muNoW',
  '#figPreview .muTools button',
  '#figPreview .muFly button:not(.penCol)',
  '#figPreview .muPick button',
  '#figPreview .fpCx button',
  '#figPreview .fpNav button',
  '#figPreview .fpArrow',
  '#figPreview .fpZoom button',
  '#figPreview .gb',
  '#figBar .gb',
  '#figPage .gb',
  '.fgModCard .gb',
  '#pinCard button',
  '#profBox .phd button',
  '#shapes button',
  '#top .gb',
  '#top > button',
  '#mapNav .nbtn',
  '#lidTools .lbtn',
  '.apPal',
  '.apPick',
  '.apSeg button',
].join(',');

function kickElastic(el, startScale = 0.94, vel = 2.1) {
  if (!el || THEME.motion === 'reduced') return;
  let item = elasticMap.get(el);
  if (!item) {
    item = { sp: new Spring(startScale), down: false, pressScale: startScale };
    elasticMap.set(el, item);
  }
  item.down = false;
  item.sp.value = Math.min(item.sp.value, startScale);
  item.sp.velocity = vel;
}

addEventListener('pointerdown', e => {
  if (THEME.motion === 'reduced') return;
  if (e.target.closest && e.target.closest('.lyGrip, .shGrip, .atH .atC i, .atSize, .atE, #atNew')) return;
  const el = e.target && e.target.closest && e.target.closest(ELASTIC_SEL);
  if (!el || el.disabled) return;
  const pressScale = el.classList.contains('atL') ? 0.988
    : (el.classList.contains('lyRow') || el.offsetWidth > 180) ? 0.972 : 0.91;
  let item = elasticMap.get(el);
  if (!item) {
    item = { sp: new Spring(1), down: true, pressScale };
    elasticMap.set(el, item);
  } else {
    item.down = true;
    item.pressScale = pressScale;
  }
}, { passive: true, capture: true });

function releaseElastic() {
  for (const [, item] of elasticMap) {
    if (item.down) {
      item.down = false;
      item.sp.velocity += item.pressScale > 0.95 ? 0.9 : 2.1;
    }
  }
}
addEventListener('pointerup', releaseElastic, { passive: true, capture: true });
addEventListener('pointercancel', releaseElastic, { passive: true, capture: true });

function stepElastics(dt) {
  if (!elasticMap.size) return;
  for (const [el, item] of elasticMap) {
    if (!el.isConnected) { elasticMap.delete(el); continue; }
    const target = item.down ? item.pressScale : 1.0;
    const tuning = item.down ? TUNING.SNAP : TUNING.PRESS;
    const moving = item.sp.step(target, tuning, dt, 0.0012);
    if (moving || item.down) {
      el.style.transform = `scale(${item.sp.value.toFixed(4)})`;
    } else {
      el.style.transform = '';
      elasticMap.delete(el);
    }
  }
}

// ---------- 5 (Phase 4): Mini-Map (#mini) <-> Full 2D Map (#mapOv) Bloom ----------
const MAP_BLOOM = (() => {
  const sp = new Spring(0);
  let active = false, target = 0, cx = 0, cy = 0, r0 = 84, rMax = 1600;
  let lastBig = document.body.classList.contains('bigmap');
  let lastMini = null;

  addEventListener('resize', () => { lastMini = null; });

  function miniOrigin() {
    const m = document.getElementById('mini');
    if (m && m.offsetWidth > 20) {
      const r = m.getBoundingClientRect();
      lastMini = { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5, r: r.width * 0.5 };
    }
    if (lastMini) return lastMini;
    if (document.documentElement.classList.contains('phone')) {
      return { x: 62, y: 120, r: 52 };
    }
    const mapBtn = document.getElementById('tMap');
    if (mapBtn && mapBtn.offsetWidth > 10) {
      const r = mapBtn.getBoundingClientRect();
      return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5, r: 24 };
    }
    return { x: innerWidth - 100, y: 164, r: 84 };
  }

  function applyClip(ov) {
    const p = Math.max(0, Math.min(1.02, sp.value));
    const rad = r0 + (rMax - r0) * p;
    ov.style.clipPath = `circle(${rad.toFixed(1)}px at ${cx.toFixed(1)}px ${cy.toFixed(1)}px)`;
  }

  function cancel() {
    const ov = document.getElementById('mapOv');
    if (ov) { ov.classList.remove('sw-map-closing', 'sw-map-anim'); ov.style.clipPath = ''; }
    active = false;
  }

  new MutationObserver(() => {
    const isBig = document.body.classList.contains('bigmap');
    if (isBig === lastBig) return;
    lastBig = isBig;
    const ov = document.getElementById('mapOv');
    if (!ov || THEME.motion === 'reduced' || !document.body.classList.contains('hasT')) {
      cancel();
      return;
    }
    const o = miniOrigin();
    cx = o.x; cy = o.y; r0 = o.r;
    rMax = Math.hypot(Math.max(cx, innerWidth - cx), Math.max(cy, innerHeight - cy)) + 32;
    if (!active) sp.set(isBig ? 0 : 1);
    target = isBig ? 1 : 0;
    active = true;
    ov.classList.add('sw-map-anim');
    ov.classList.toggle('sw-map-closing', !isBig);
    applyClip(ov);
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  return {
    cancel,
    step(dt) {
      if (!active) return;
      const ov = document.getElementById('mapOv');
      if (!ov) { active = false; return; }
      const moving = sp.step(target, target === 1 ? TUNING.MAP_IN : TUNING.MAP_OUT, dt, 0.004);
      applyClip(ov);
      if (!moving) cancel();
    },
  };
})();

// ---------- 8 (Phase 4): Spring-Folding #info & Spring-In #toast ----------
const INFO_AND_TOAST = (() => {
  const spToast = new Spring(1);
  let toastAnim = false, toastWasShown = false;
  const spInfo = new Spring(1);
  let infoAnim = false, infoWasMin = false;

  const toastEl = document.getElementById('toast');
  if (toastEl) {
    new MutationObserver(() => {
      const shown = toastEl.style.display !== 'none' && toastEl.style.display !== '';
      if (shown && !toastWasShown && THEME.motion !== 'reduced') {
        spToast.set(0);
        spToast.velocity = 1.6;
        toastAnim = true;
        toastEl.style.transform = 'translateX(-50%) translateY(-14px) scale(0.92)';
        toastEl.style.opacity = '0';
      }
      toastWasShown = shown;
    }).observe(toastEl, { attributes: true, attributeFilter: ['style'] });
  }

  const infoEl = document.getElementById('info');
  if (infoEl) {
    infoWasMin = infoEl.classList.contains('min');
    new MutationObserver(() => {
      const isMin = infoEl.classList.contains('min');
      if (isMin !== infoWasMin && THEME.motion !== 'reduced') {
        infoWasMin = isMin;
        spInfo.set(0.88);
        spInfo.velocity = isMin ? -1.4 : 2.2;
        infoAnim = true;
        infoEl.style.transformOrigin = 'left bottom';
      } else {
        infoWasMin = isMin;
      }
    }).observe(infoEl, { attributes: true, attributeFilter: ['class'] });
  }

  function cancel() {
    if (toastEl) { toastEl.style.transform = ''; toastEl.style.opacity = ''; }
    if (infoEl) { infoEl.style.transform = ''; }
    toastAnim = false;
    infoAnim = false;
  }

  return {
    cancel,
    step(dt) {
      if (toastAnim && toastEl) {
        if (toastEl.style.display === 'none') {
          toastEl.style.transform = ''; toastEl.style.opacity = ''; toastAnim = false;
        } else {
          const m = spToast.step(1, TUNING.APPEAR, dt, 0.002);
          const p = spToast.value;
          toastEl.style.transform = `translateX(-50%) translateY(${(-14 * (1 - p)).toFixed(2)}px) scale(${(0.92 + 0.08 * p).toFixed(4)})`;
          toastEl.style.opacity = `${Math.max(0, Math.min(1, p * 1.5)).toFixed(3)}`;
          if (!m) { toastEl.style.transform = ''; toastEl.style.opacity = ''; toastAnim = false; }
        }
      }
      if (infoAnim && infoEl) {
        const m = spInfo.step(1, TUNING.PRESS, dt, 0.002);
        infoEl.style.transform = `scale(${spInfo.value.toFixed(4)})`;
        if (!m) { infoEl.style.transform = ''; infoAnim = false; }
      }
    },
  };
})();

const MOTION = (() => {
  const pills = [
    createSpringPill(() => document.querySelector('#top .seg'), 'button.on', 'mode', true),
    createSpringPill(() => document.querySelector('#top2d .mswitch') || document.querySelector('#mapHead .mswitch'), 'button.on', 'accent', true),
    createSpringPill(() => document.querySelector('#lidTools .lseg'), 'button.on', 'accent', true),
    createSpringPill(() => document.querySelector('#figPreview .fpSeg'), 'button.on', 'accent', true),
    createSpringPill(() => document.querySelector('#figBar .fgViewSeg'), 'button.on', 'accent', true),
  ];

  const dirtyAllPills = () => { for (const p of pills) p.markDirty(); };
  addEventListener('resize', dirtyAllPills);
  // Re-measure pills when body switches bigmap/lidarMap/hasT/figOn visibility
  new MutationObserver(dirtyAllPills).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  function resetAll() {
    for (const p of pills) p.disable();
    for (const [el] of panelAnims) clearPanelStyle(el);
    panelAnims.clear();
    for (const [el] of elasticMap) el.style.transform = '';
    elasticMap.clear();
    MAP_BLOOM.cancel();
    INFO_AND_TOAST.cancel();
  }

  let lastT = 0;
  let wasReduced = THEME.motion === 'reduced';
  THEME.onChange(() => {
    if (THEME.motion === 'reduced') { resetAll(); wasReduced = true; }
    else { wasReduced = false; dirtyAllPills(); }
  });

  observeSurfaces(dirtyAllPills);

  function step(now) {
    // True zero-cost bypass when Motion is Reduced
    if (THEME.motion === 'reduced') {
      if (!wasReduced) { resetAll(); wasReduced = true; }
      return;
    }
    wasReduced = false;
    const t = now || performance.now();
    const dt = lastT ? Math.min(0.04, Math.max(0.001, (t - lastT) / 1000)) : 1 / 60;
    lastT = t;
    for (const p of pills) p.step(dt);
    stepPanelAnims(dt);
    stepElastics(dt);
    MAP_BLOOM.step(dt);
    INFO_AND_TOAST.step(dt);
  }

  return { step };
})();

export { MOTION, Spring, TUNING };
