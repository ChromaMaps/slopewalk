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
  let pill = null, box = null, boxObs = null, scrubAC = null;
  let init = false, dirty = true, moving = false;
  let tx = 0, tw = 0, ty = 0, th = 0;
  const sx = new Spring(0), sw = new Spring(0), slift = new Spring(0);
  let scrubbing = false, scrubX = 0, scrubW = 0, scrubBtn = null, pid = null;

  const markDirty = () => { dirty = true; };

  function unbindBox() {
    if (boxObs) { boxObs.disconnect(); boxObs = null; }
    if (scrubAC) { scrubAC.abort(); scrubAC = null; }
    if (box) box.classList.remove('sw-scrubbing');
    scrubbing = false;
    pid = null;
    scrubBtn = null;
  }

  function bindBox(el) {
    unbindBox();
    box = el;
    pill = el.querySelector(':scope > .sw-spring-pill');
    init = false;
    dirty = true;
    // Watch active-class and childList changes (e.g. .fgViewSeg innerHTML rebuilds), ignoring mutations on our own pill
    boxObs = new MutationObserver(muts => {
      for (const m of muts) if (m.target !== pill) { dirty = true; break; }
    });
    boxObs.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'disabled'] });
    if (!allowScrub) return;
    scrubAC = new AbortController();
    const { signal } = scrubAC;
    let startX = 0, moved = false;
    el.addEventListener('pointerdown', e => {
      if (THEME.motion === 'reduced' || e.button !== 0) return;
      const btn = e.target.closest('button:not(:disabled)');
      if (!btn) return;
      startX = e.clientX;
      moved = false;
      pid = e.pointerId;
      scrubBtn = btn;
      scrubX = btn.offsetLeft;
      scrubW = btn.offsetWidth;
      dirty = true;
    }, { signal });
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
    }, { signal });
    const end = e => {
      if (pid == null || e.pointerId !== pid) return;
      const was = scrubbing, target = scrubBtn;
      pid = null;
      scrubbing = false;
      dirty = true;
      el.classList.remove('sw-scrubbing');
      if (!was || e.type === 'pointercancel') return;      // the browser took the drag to scroll the bar: choose nothing
      if (target && !target.classList.contains('on')) target.click();
      // the browser's own click follows when the finger ends on the button it began on: a second click would undo the first
      const once = ev => { ev.stopImmediatePropagation(); ev.preventDefault(); };
      el.addEventListener('click', once, true); setTimeout(() => el.removeEventListener('click', once, true), 0);
    };
    addEventListener('pointerup', end, { signal });
    addEventListener('pointercancel', end, { signal });
  }

  function disable() {
    if (box) box.classList.remove('sw-has-pill', 'sw-scrubbing');
    if (pill) { pill.style.opacity = '0'; pill.style.willChange = ''; }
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
        unbindBox();
        box = null; pill = null; init = false; dirty = false; moving = false;
        return;
      }
      if (curBox !== box) bindBox(curBox);

      if (!pill || !pill.isConnected || pill.parentElement !== box) {
        pill = document.createElement('div');
        pill.className = `sw-spring-pill ${styleClass}`;
        pill.setAttribute('aria-hidden', 'true');
        box.insertBefore(pill, box.firstChild);
        init = false;
        dirty = true;
      }

      if (dirty || scrubbing) {
        dirty = false;
        if (box.offsetWidth < 10) { init = false; moving = false; return; }
        const active = box.querySelector(activeSel);
        if (!active || active.offsetWidth < 4) {
          box.classList.remove('sw-has-pill');
          pill.style.opacity = '0';
          pill.style.willChange = '';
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
          pill.style.willChange = '';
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
      pill.style.willChange = (moving || scrubbing) ? 'transform, width' : '';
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
let lastLayersTap = 0;

addEventListener('pointerdown', e => {
  lastPointer = { x: e.clientX, y: e.clientY };
  const b = e.target && e.target.closest && e.target.closest('#top button, #layers .lyTop button');
  if (b) lastClickedBtn = b;
  if (e.target && e.target.closest && e.target.closest('#tLidar, #lyClose')) lastLayersTap = performance.now();
}, { passive: true, capture: true });

addEventListener('click', e => {
  if (e.target && e.target.closest && e.target.closest('#tLidar, #lyClose')) lastLayersTap = performance.now();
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
  const compact = el.id === 'vmenu' || el.id === 'lyMenu' || el.id === 'atFiltPop' || el.classList.contains('lyCtx');
  let minSx = compact ? 0.90 : 0.78, minSy = compact ? 0.86 : 0.74, dx = 0, dy = compact ? -8 : -14, ox = pr.width * 0.5, oy = 0;
  if (btn && !compact) {
    const br = btn.getBoundingClientRect();
    if (br.width > 4 && br.height > 4) {
      const bx = br.left + br.width * 0.5;
      ox = Math.max(18, Math.min(pr.width - 18, bx - pr.left));
      oy = 0;
      minSx = Math.max(0.76, Math.min(0.90, br.width / pr.width));
      minSy = Math.max(0.74, Math.min(0.88, br.height / pr.height));
      dx = Math.max(-18, Math.min(18, (bx - (pr.left + ox)) * 0.35));
      dy = -12;
    }
  } else if (btn && compact) {
    const br = btn.getBoundingClientRect();
    if (br.width > 4) ox = Math.max(14, Math.min(pr.width - 14, (br.left + br.width * 0.5) - pr.left));
  } else if ((el.classList.contains('lyCtx') || el.id === 'atFiltPop') && lastPointer) {
    ox = Math.max(8, Math.min(pr.width - 8, lastPointer.x - pr.left));
    oy = Math.max(8, Math.min(pr.height - 8, lastPointer.y - pr.top));
    minSx = 0.90; minSy = 0.86; dx = 0; dy = -6;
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
  el.style.transformOrigin = '';
  el.style.opacity = '';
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
      el.style.transformOrigin = '';
      el.style.opacity = '';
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
      if (el.id === 'layers' && performance.now() - lastLayersTap > 350) return;
      if (el.id === 'figBar') {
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

  function popSpring(el) {
    if (THEME.motion === 'reduced' || el.hidden || el.classList.contains('hidden')) return;
    el.classList.remove('sw-pop-in');
    void el.offsetWidth;
    el.classList.add('sw-pop-in');
  }
  function watchEditorRoot(root) {
    if (!root || root._swEdWatched) return;
    root._swEdWatched = true;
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

// ---------- 5. Spring-Folding #info & Spring-In #toast ----------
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
    INFO_AND_TOAST.step(dt);
  }

  return { step };
})();

export { MOTION, Spring, TUNING };
