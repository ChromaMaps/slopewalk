// Which loaded KMZ / CSV features lie at a point, for the Identify tool.
const inRing = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};
export function lineDistance(E, N, pts) {
  if (pts.length === 1) return Math.hypot(E - pts[0][0], N - pts[0][1]);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], dx = pts[i][0] - ax, dy = pts[i][1] - ay, l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((E - ax) * dx + (N - ay) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(E - ax - t * dx, N - ay - t * dy));
  }
  return best;
}
// E, N and tol in metres; lonlat is the same point. near: the lon/lat box within tol of it, for long lines.
// Returns [{ s, g, d }], nearest first, one per site. Points and lines come before the polygons around them.
export function sitesAt(sites, E, N, tol, lonlat, near) {
  const hits = [];
  for (const s of sites) {
    const b = s.box;
    if (b && (E < b[0] - tol || E > b[2] + tol || N < b[1] - tol || N > b[3] + tol)) continue;
    let hit = null;
    for (const g of s.geoms) {
      let d = Infinity;
      if (!g.flat) d = lineDistance(E, N, g.type === 'poly' && g.pts.length > 2 ? [...g.pts, g.pts[0]] : g.pts);
      else for (const [i, j] of g.near(near)) d = Math.min(d, lineDistance(E, N, g.slice(i, j)));
      if (g.type === 'poly' && d > tol && inRing(...lonlat, g.lonlat) && !(g.holes || []).some(h => inRing(...lonlat, h))) d = tol;
      if (d <= tol && (!hit || d < hit.d)) hit = { s, g, d };
    }
    if (hit) hits.push(hit);
  }
  return hits.sort((a, b) => (a.g.type === 'poly') - (b.g.type === 'poly') || a.d - b.d);
}
