// ======================================================================
//  Smooth 2D map: the wheel glides instead of stepping, and lines are
//  redrawn during a pan only when the view nears the edge of what is drawn.
// ======================================================================
export function smoothMap(map, L, { zoomSpeed = () => 1 } = {}) {
  // ---- wheel zoom: every tick moves a target, and the map eases toward it under the cursor ----
  // Leaflet's own wheel zoom plays a 250 ms step and ignores the wheel until that step has finished.
  const wheel = map.scrollWheelZoom, half = () => map.getSize().divideBy(2);
  let target = 0, at = null, geo = null, raf = 0, last = 0, tilesAt = 0, tilesZ = 0;
  function finish() {
    raf = 0;
    map._wheelGliding = false;
    map._moveEnd(true);
  }
  function step(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000)); last = now;
    let z = map.getZoom(); const left = target - z, done = Math.abs(left) < 0.004;
    z = done ? target : z + left * (1 - Math.exp(-dt * 13));
    const center = map.unproject(map.project(geo, z).subtract(at.subtract(half())), z);
    // Fetch tiles for the new scale now and then on the way, and always at the end. In between only scale what is there.
    const load = done || (Math.abs(z - tilesZ) > 1.35 && now - tilesAt > 320);
    if (load) { tilesAt = now; tilesZ = z; }
    const same = z === map.getZoom();
    map._move(center, z, load ? undefined : { pinch: true });
    if (done && same) map.fire('zoom');
    if (done) finish(); else raf = requestAnimationFrame(step);
  }
  const was = wheel.enabled(); wheel.disable();
  wheel._onWheelScroll = e => {
    L.DomEvent.stop(e);
    if (map._animatingZoom) return;
    if (!raf) {
      map._stop();
      target = tilesZ = map.getZoom(); last = tilesAt = performance.now();
      map._wheelGliding = true;
      map._moveStart(true, false);
      raf = requestAnimationFrame(step);
    }
    // One mouse-wheel notch is half a zoom level. Trackpads send many small amounts.
    const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1), dz = -px / 200 * zoomSpeed();
    target = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), target + Math.max(-1, Math.min(1, dz))));
    at = map.mouseEventToContainerPoint(e); geo = map.containerPointToLatLng(at);
  };
  if (was) wheel.enable();
  // Anything else that moves the map (a drag, a button, a search) ends the glide first.
  const stop = map._stop;
  map._stop = function () { if (raf) { cancelAnimationFrame(raf); const z = map.getZoom(); map._move(map.getCenter(), z); map.fire('zoom'); finish(); } return stop.call(this); };
  map.getContainer().addEventListener('pointerdown', () => { if (raf) map._stop(); }, true);

  // ---- line canvases: keep the drawing while it still covers the view ----
  const { getEvents } = L.Canvas.prototype;
  L.Canvas.mergeOptions({ padding: 0.45 });
  L.Canvas.include({
    getEvents() { return { ...getEvents.call(this), move: this._onPan, moveend: this._onPanEnd }; },
    // True while the drawn area reaches at least `margin` px past every side of the view
    _covers(margin) {
      const m = this._map, b = this._bounds;
      if (!b || this._zoom !== m.getZoom() || !this._size || !this._size.equals(m.getSize())) return false;
      const a = m.containerPointToLayerPoint([-margin, -margin]), c = m.containerPointToLayerPoint(m.getSize().add([margin, margin]));
      return a.x >= b.min.x && a.y >= b.min.y && c.x <= b.max.x && c.y <= b.max.y;
    },
    _repaint() { this._size = this._map.getSize().clone(); this._update(); },
    _onPan() {
      if (this._postponeUpdatePaths || this._map._animatingZoom || this._map._wheelGliding || this._zoom !== this._map.getZoom()) return;
      if (!this._covers(8)) this._repaint();
    },
    _onPanEnd() { if (this._postponeUpdatePaths || !this._covers(0)) this._repaint(); },
  });
}
