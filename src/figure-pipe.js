import { pathAt } from './figure-geom.js?v=6';

// ======================================================================
//  PIPE PROFILE, the files: a 3D centreline (a table of points with heights, such as from an in-line inspection) and a depth of cover
//  survey. This file finds out which is which from the columns, puts the survey on the pipe, and holds the window to choose them.
//  The drawing is a section along a path: src/figure-section.js. The files are only read; nothing leaves the device.
//  readRows(rows, name, { utm, project }) → { kind: 'line' | 'cover', name, lines: Map(line name → points) } · makePipe({...}) → what a section needs
// ======================================================================
const num = v => { if (typeof v === 'number') return Number.isFinite(v) ? v : NaN; const t = String(v ?? '').trim().replace(/,(?=\d{3}\b)/g, ''); return t && /^[-+]?(\d|\.\d)/.test(t) ? parseFloat(t) : NaN; }, feet = h => /\b(ft|feet|foot)\b|_ft\b|_feet\b/i.test(h) ? .3048 : /inch/i.test(h) ? .0254 : 1;
// The UTM zone in the name of a file: “…UTM_NAD83_Z12”, “UTM 12 NAD 83”
export const zoneOf = name => { const m = /z(?:one)?[ _-]?(\d{1,2})(?!\d)/i.exec(name) || /utm[ _-]?(\d{1,2})(?!\d)/i.exec(name), z = m ? +m[1] : 0; return z >= 7 && z <= 22 ? 26900 + z : 0; };
export function readRows(rows, name, { utm, project }) {
  const k = rows.findIndex(r => r.some(v => /^\W*(lat|lon|x|y|east|north)/i.test(String(v ?? '').trim()))); if (k < 0) throw new Error('it has no columns with coordinates'); const head = rows[k].map(v => String(v ?? '').replace(/^\uFEFF/, '').trim()), at = (re, not) => head.findIndex(h => re.test(h) && !not?.test(h));
  const la = at(/^lat/i), lo = at(/^(lon|lng)/i), x = at(/^(x|e|east|easting)([ _(]|$)/i), y = at(/^(y|n|north|northing)([ _(]|$)/i), byLL = la >= 0 && lo >= 0; if (!byLL && (x < 0 || y < 0)) throw new Error('it has no columns with coordinates');
  // Cover: a column of its own, not a height that cover was taken from
  const doc = [/^doc[ _-]?(m|met)/i, /depth[ _]?of[ _]?cover/i, /^(cover|doc)\b/i, /^(doc|cover)/i].map(re => at(re, /ele|lidar|survey|_id\b|\bid\b|inch|feet|date/i)).find(i => i >= 0) ?? at(/^doc[ _-]?(inch|feet|ft)/i), z = [/^(elev|elevation|z|height|ele)$/i, /^elev(ation)?[ _(]*(m|met)/i, /^(ground|surface|survey).*(elev|z\b)/i, /^elev/i].map(re => at(re, /pipe|lidar|feet|ft\b/i)).find(i => i >= 0) ?? at(/elev/i, /pipe|lidar/i), line = at(/^(line|pipeline|pipe)([ _](no|name|id|number))?\.?$/i);
  const more = z < 0 ? [] : [z, ...head.flatMap((h, i) => i !== z && /elev|^z$|height/i.test(h) && !/pipe|doc|cover|feet|ft\b|date/i.test(h) && rows.slice(k + 1).filter(r => num(r[i]) === num(r[i])).length > (rows.length - k) / 2 ? [i] : [])];      // a survey can hold the surveyor's heights and those of the LiDAR
  const zone = zoneOf(name), lines = new Map(); let n = 0;
  for (const r of rows.slice(k + 1)) {
    let p; if (byLL) { const a = num(r[la]), b = num(r[lo]); if (!(Math.abs(a) <= 90 && Math.abs(b) <= 180) || !a) continue; p = utm(a, b); } else { const a = num(r[x]), b = num(r[y]); if (!(a === a && b === b)) continue; p = project([a, b], zone); }
    const h = z >= 0 ? num(r[z]) * feet(head[z]) : NaN, c = doc >= 0 ? num(r[doc]) * feet(head[doc]) : NaN; if (doc >= 0 && !(c >= -1 && c < 100)) continue; if (doc < 0 && !(h === h)) continue; const l = line >= 0 ? String(r[line] ?? '').trim() : ''; if (!lines.has(l)) lines.set(l, []); lines.get(l).push({ E: p[0], N: p[1], z: h, doc: c, ...(more.length > 1 && { h: more.map(i => num(r[i]) * feet(head[i])) }) }); n++;
  }
  if (n < 2) throw new Error(doc >= 0 ? 'no row has coordinates and a cover' : 'no row has coordinates and a height'); return { kind: doc >= 0 ? 'cover' : 'line', name, lines, n, zone: byLL ? 0 : zone, heights: more.map(i => head[i]) };
}
// A workbook can hold one line on each sheet. Sheets of another kind than the first good one, or without coordinates, are left out
export function readBook(doc, name, how) {
  if (!(doc.sheets?.length > 1)) return readRows(doc.rows, name, how); let out = null, bad = null; for (const s of doc.sheets) { let r; try { r = readRows(s.rows, name, how); } catch (e) { bad ||= e; continue; } if (out && (r.kind !== out.kind || r.heights.join() !== out.heights.join())) continue; const l = [...r.lines].map(([k, v]) => [k ? `${s.name}, ${k}` : s.name, v]); if (!out) out = { ...r, lines: new Map(l) }; else { for (const [k, v] of l) out.lines.set(k, v); out.n += r.n; } }
  if (!out) throw bad; return out;
}
// A path of at most 1500 points without the small shakes of a survey, with the metres along it
export function pathOf(pts, tol = .15) {
  const P = []; for (const p of pts) if (!P.length || Math.hypot(p[0] - P.at(-1)[0], p[1] - P.at(-1)[1]) > .02) P.push(p); if (P.length < 2) return null;
  let keep; do { keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1; const go = [[0, P.length - 1]]; while (go.length) { const [a, b] = go.pop(); let far = 0, m = -1; const x = P[b][0] - P[a][0], y = P[b][1] - P[a][1], l = Math.hypot(x, y) || 1; for (let i = a + 1; i < b; i++) { const q = Math.abs((P[i][0] - P[a][0]) * y - (P[i][1] - P[a][1]) * x) / l; if (q > far) { far = q; m = i; } } if (far > tol) { keep[m] = 1; go.push([a, m], [m, b]); } } tol *= 1.6; } while (keep.reduce((a, b) => a + b, 0) > 1500);
  let d = 0, last = null; return P.filter((_, i) => keep[i]).map(p => { if (last) d += Math.hypot(p[0] - last[0], p[1] - last[1]); last = p; return [p[0], p[1], d]; });
}
// Points in the order of the line they lie on: each next one is the nearest, from the end that is farthest away
export function chain(pts) {
  const far = p => pts.reduce((b, q) => { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); return d > b[1] ? [q, d] : b; }, [p, -1])[0], left = new Set(pts), out = []; let at = far(pts[0]); while (at) { out.push(at); left.delete(at); let best = null, near = Infinity; for (const q of left) { const d = Math.hypot(q[0] - at[0], q[1] - at[1]); if (d < near) { near = d; best = q; } } at = best; } return out;
}
// Everything a section needs, before the ground is read. route: points of a line without heights, or null; reach: how far beside the pipe a survey point may be
export function makePipe({ line = null, cover = null, route = null, reach = 60 }) {
  const pts = line ? line.pts : route || (cover && chain(cover.pts.map(p => [p.E, p.N]))), p = pts && pathOf(pts.map(q => Array.isArray(q) ? q : [q.E, q.N])); if (!p) throw new Error('there is no line to follow'); const len = p.at(-1)[2]; if (len < 1) throw new Error('the line is too short');
  const s = { p, a: p[0].slice(0, 2), b: p.at(-1).slice(0, 2), len };
  if (line) s.heights = line.pts.filter(q => q.z === q.z).map(q => [pathAt(p, q.E, q.N)[0], q.z]).sort((a, b) => a[0] - b[0]);
  if (cover) { const l = cover.pts.map(q => { const [d, o] = pathAt(p, q.E, q.N); return { d, o, doc: q.doc, gs: q.z === q.z ? q.z : null }; }).filter(c => Math.abs(c.o) <= reach && c.d >= -1 && c.d <= len + 1).map(c => ({ ...c, d: Math.max(0, Math.min(len, c.d)) })).sort((a, b) => a.d - b.d); s.cover = { name: cover.name, base: 'lidar', pts: l }; if (!l.length && !line) throw new Error('no survey point lies beside that line'); }
  return s;
}
// Heights at n even steps from [metres along, height] pairs; none across a gap of more than 60 m
export function steps(l, len, n) { let k = 1; return Array.from({ length: n }, (_, i) => { const d = i / (n - 1) * len; while (k < l.length - 1 && l[k][0] < d) k++; const a = l[k - 1], b = l[k]; if (!b || d < a[0] - .5 || d > b[0] + .5 || b[0] - a[0] > 60) return null; const t = b[0] - a[0] < 1e-6 ? 0 : Math.max(0, Math.min(1, (d - a[0]) / (b[0] - a[0]))); return Math.round((a[1] + (b[1] - a[1]) * t) * 1000) / 1000; }); }

// ---- the window ----
export function askPipe({ esc, toast, openTable, utm, project, routes, go }) {
  if (document.getElementById('packDlg')) return; let line = null, cover = null, run = false; const el = document.createElement('div'); el.id = 'packDlg'; el.className = 'pxDlg'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Pipe profile'); document.body.append(el); const q = s => el.querySelector(s), key = p => p.name.replace(/\.(csv|xls[xm]|txt|tsv)$/i, '');
  el.innerHTML = `<form class="card"><div class="hd"><b>Pipe profile</b><button type="button" data-a="x" aria-label="Close">✕</button></div><p>Choose a 3D centreline, a depth of cover survey, or both. CSV or Excel.</p>
    <label class="ppDrop"><span>Choose files, or drop them here</span><input type="file" id="ppFile" multiple accept=".csv,.txt,.tsv,.xlsx,.xlsm" aria-label="Pipe files"></label><div class="pkForm pxMore"></div><div class="ft"><span class="stat" role="status">Read on your device. Nothing is uploaded.</span><button type="submit" class="pri" disabled>Next</button></div></form>`;
  const say = (t, bad) => { q('.stat').textContent = t; q('.stat').classList.toggle('bad', !!bad); }, rows = f => [...f.lines].sort((a, b) => b[1].length - a[1].length), pick = (id, f) => { const l = rows(f), v = q('#' + id)?.value; return l[+v] ? l[+v][1] : l[0][1]; };
  const near = () => { if (!cover || !line) return 0; const p = pathOf(pick('ppLine', line).map(v => [v.E, v.N]), 1), l = rows(cover).map(([, v]) => { const d = v.map(c => Math.abs(pathAt(p, c.E, c.N)[1])).sort((a, b) => a - b); return d[d.length >> 2]; }); return l.indexOf(Math.min(...l)); };      // the line of the survey that lies along the centreline
  function show(fresh) {
    const many = (n, t) => `${n.toLocaleString('en-CA')} ${t}${n === 1 ? '' : 's'}`, sel = (id, t, l, at) => `<label for="${id}">${t}</label><select id="${id}">${l.map((n, i) => `<option value="${i}"${i === at ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>`, was = id => +(q('#' + id)?.value || 0), H = was('ppHigh'), L = was('ppLine'), C = fresh ? near() : was('ppCover'), R = was('ppRoute'); let h = '';
    if (line) h += `<span>Centreline</span><div class="ppGot"><b>${esc(line.name)}</b><small>${many(line.n, 'point')} with heights</small><button type="button" data-a="line">Remove</button></div>${line.lines.size > 1 ? sel('ppLine', 'Line', rows(line).map(([n, v]) => `${n || 'No name'}, ${many(v.length, 'point')}`), L) : ''}`;
    if (cover) h += `<span>Cover</span><div class="ppGot"><b>${esc(cover.name)}</b><small>${many(cover.n, 'survey point')}${cover.heights.length ? ', with heights' : ''}</small><button type="button" data-a="cover">Remove</button></div>${cover.lines.size > 1 ? sel('ppCover', 'Line', rows(cover).map(([n, v]) => `${n || 'No name'}, ${many(v.length, 'point')}`), C) : ''}`;
    if (cover?.heights.length > 1) h += sel('ppHigh', 'Heights', cover.heights, fresh ? 0 : H);
    if (cover && !line) { const l = routes(cover.lines.size > 1 ? rows(cover)[C][1] : rows(cover)[0][1]); el.routes = l; h += sel('ppRoute', 'Follow', ['The survey points', ...l.map(r => `${r.name}, from your layers`)], l.length && fresh ? 1 : R); }
    q('.pxMore').innerHTML = h; q('.pri').disabled = !line && !cover;
  }
  async function take(files) {
    for (const f of files) try { say(`Reading ${f.name}…`); const doc = await openTable(f), r = readBook(doc, f.name, { utm, project }); r.name = f.name; if (r.kind === 'line') line = r; else cover = r; say('Read on your device. Nothing is uploaded.'); } catch (e) { console.warn('Pipe file', e); say(`Could not use ${f.name}: ${e.message}.`, true); } show(true);
  }
  const shut = () => { if (run) return; removeEventListener('keydown', keys, true); el.remove(); }, keys = e => { if (e.key === 'Escape') { e.preventDefault(); shut(); } e.stopImmediatePropagation(); }; addEventListener('keydown', keys, true); el.addEventListener('keyup', e => e.stopPropagation());
  el.addEventListener('click', e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'x') shut(); else if (a === 'line') { line = null; show(true); } else if (a === 'cover') { cover = null; show(true); } }); el.addEventListener('pointerdown', e => { if (e.target === el) shut(); });
  el.addEventListener('change', e => { if (e.target.id === 'ppFile') { const f = [...e.target.files]; e.target.value = ''; take(f); } else if (e.target.id === 'ppLine') show(true); else if (e.target.id === 'ppCover') show(false); });
  for (const t of ['dragover', 'drop']) el.addEventListener(t, e => { e.preventDefault(); e.stopPropagation(); if (t === 'drop') take([...e.dataTransfer.files]); });
  q('form').onsubmit = async e => {
    e.preventDefault(); if (run || !line && !cover) return; run = true; q('.pri').disabled = true; say('Reading the ground along the pipe…');
    try { const r = !line && +q('#ppRoute').value ? el.routes[+q('#ppRoute').value - 1].pts : null, s = makePipe({ line: line && { pts: pick('ppLine', line) }, cover: cover && { name: key(cover), pts: pick('ppCover', cover).map(p => p.h ? { ...p, z: p.h[+q('#ppHigh').value] } : p) }, route: r }); await go(s, line ? key(line) : ''); run = false; shut(); }
    catch (err) { console.error(err); run = false; q('.pri').disabled = false; say('Could not make the profile: ' + err.message, true); }
  };
  q('#ppFile').focus();
}
