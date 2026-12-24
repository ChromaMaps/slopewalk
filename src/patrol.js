// Patrol routes: joins the pieces of a pipeline into one line and rounds it for flying. No page or map code here.

// pieces: [[[x, y], …], …] in metres, in any order and direction. Returns the longest way through the network they
// form, as one list of points. Ends within `snap` metres are the same place; a gap up to `bridge` metres (a station,
// a missing piece) is crossed in a straight line. `at` picks the network to use when the pieces form several.
export function chainRoute(pieces, at, { snap = 40, bridge = 1500 } = {}) {
  const nodes = [], cells = new Map(), edges = [];
  const cell = (x, y) => Math.floor(x / snap) + ',' + Math.floor(y / snap);
  const nodeAt = ([x, y]) => {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++)
      for (const n of cells.get(cell(x + i * snap, y + j * snap)) || []) if (Math.hypot(nodes[n].x - x, nodes[n].y - y) <= snap) return n;
    const n = nodes.push({ x, y, out: [] }) - 1, k = cell(x, y);
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(n);
    return n;
  };
  const link = (a, b, pts, len) => { const e = edges.push({ a, b, pts, len }) - 1; nodes[a].out.push(e); nodes[b].out.push(e); };
  const lengthOf = p => { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return s; };
  for (const p of pieces) {
    if (p.length < 2) continue;
    const a = nodeAt(p[0]), b = nodeAt(p[p.length - 1]);
    if (a !== b) link(a, b, p, lengthOf(p));
  }
  if (!edges.length) return [];
  // Networks, then straight links between the loose ends of different ones, nearest first
  const root = nodes.map((_, i) => i), find = i => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  for (const e of edges) root[find(e.a)] = find(e.b);
  const loose = nodes.map((_, i) => i).filter(i => nodes[i].out.length === 1), gaps = [];
  for (let i = 0; i < loose.length; i++) for (let j = i + 1; j < loose.length; j++) {
    const a = nodes[loose[i]], b = nodes[loose[j]], d = Math.hypot(a.x - b.x, a.y - b.y);
    if (d <= bridge && find(loose[i]) !== find(loose[j])) gaps.push([d, loose[i], loose[j]]);
  }
  for (const [d, a, b] of gaps.sort((p, q) => p[0] - q[0])) if (find(a) !== find(b)) {
    root[find(a)] = find(b);
    link(a, b, [[nodes[a].x, nodes[a].y], [nodes[b].x, nodes[b].y]], d);
  }
  // Farthest end from the start, then farthest from there
  let start = 0, near = Infinity;
  for (const e of edges) for (const [x, y] of e.pts) {
    const d = at ? (x - at[0]) ** 2 + (y - at[1]) ** 2 : 0;
    if (d < near) { near = d; start = e.a; }
  }
  const sweep = from => {
    const dist = new Float64Array(nodes.length).fill(Infinity), via = new Int32Array(nodes.length).fill(-1), open = new Set([from]);
    dist[from] = 0;
    let far = from;
    while (open.size) {
      let n = -1;
      for (const o of open) if (n < 0 || dist[o] < dist[n]) n = o;
      open.delete(n);
      if (dist[n] > dist[far]) far = n;
      for (const k of nodes[n].out) {
        const e = edges[k], m = e.a === n ? e.b : e.a, d = dist[n] + e.len;
        if (d < dist[m]) { dist[m] = d; via[m] = k; open.add(m); }
      }
    }
    return { far, via };
  };
  const from = sweep(start).far, { far, via } = sweep(from), out = [];
  for (let n = far; via[n] >= 0;) {
    const e = edges[via[n]];
    out.push(...(e.b === n ? [...e.pts].reverse() : e.pts));
    n = e.a === n ? e.b : e.a;
  }
  return out.reverse();
}

// The line a helicopter can fly: a point every `step` metres, with bends rounded over about `reach` metres each side.
// Straight stretches and both ends stay where they are.
export function flightLine(pts, { step = 10, reach = 120 } = {}) {
  const line = [];
  for (const p of pts) { const q = line[line.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1) line.push(p); }
  if (line.length < 2) return null;
  const even = [line[0]];
  let left = step;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i], len = Math.hypot(bx - ax, by - ay);
    let d = left;
    for (; d <= len; d += step) even.push([ax + (bx - ax) * d / len, ay + (by - ay) * d / len]);
    left = d - len;
  }
  even.push(line[line.length - 1]);
  let cur = even;
  const n = cur.length, half = Math.max(1, Math.round(reach / step / 2));
  for (let pass = 0; pass < 2; pass++) {
    const sx = new Float64Array(n + 1), sy = new Float64Array(n + 1), [ox, oy] = cur[0];
    for (let i = 0; i < n; i++) { sx[i + 1] = sx[i] + cur[i][0] - ox; sy[i + 1] = sy[i] + cur[i][1] - oy; }
    cur = cur.map((_, i) => {
      const h = Math.min(half, i, n - 1 - i), a = i - h, b = i + h + 1;
      return [ox + (sx[b] - sx[a]) / (b - a), oy + (sy[b] - sy[a]) / (b - a)];
    });
  }
  const x = Float64Array.from(cur, p => p[0]), y = Float64Array.from(cur, p => p[1]), cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]);
  return { x, y, cum, len: cum[n - 1] };
}
