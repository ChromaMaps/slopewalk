// The five sections of SlopeWalk, for reviews and tests. Files and how to ask for a review: REVIEW.md.
// Every browser check belongs to one section: a check counts when its name starts with one of these. tests/sections.test.mjs makes sure.
export const SECTIONS = {
  1: ['Layers and files', ['Layers panel', 'The Layers panel', 'Attribute table', 'Sites from a table', 'Two-way sync', 'Georeferenced PDF', 'Package', 'Dropping files', 'Dropping a large KMZ', 'Shapefile and DXF', 'LiDAR exports', 'Tables load', 'Exported zips', 'Several LiDAR files', 'A large site export', 'Terrain exports']],
  2: ['LiDAR and 3D ground', ['3D terrain', 'Imagery (Esri)', 'A chunk that arrives', 'Streaming continues', 'Streamed', 'A sun change repaints', 'The 3D view comes back', 'More than 16', 'LiDAR headers', 'When NRCan', 'Ground ends', 'A big lake', 'Crop LiDAR', 'Change detection', 'LiDAR sets']],
  3: ['2D map', ['2D LiDAR map', 'Turning the 2D', 'A sun change in 2D', 'The 2D LiDAR map', 'A wide 2D view', 'A 2D profile', 'Map tools', 'Two clicks', 'The space around', 'An empty identify', 'The wheel glides', 'Pipeline tiles', 'Watercourses', 'A watercourse', 'Identify', 'Draw', 'Crop: a layer']],
  4: ['Moving around', ['The main address', 'The 3D tape', 'Walk and fly', 'A patrol', 'Settings has']],
  5: ['Multiplayer, photos and instruments', ['Pins', 'Room codes', 'Room:', 'The QR card', 'Photos', 'Instruments', 'Mark up', 'Figure']],
};
export const sectionOf = name => Object.keys(SECTIONS).filter(k => SECTIONS[k][1].some(s => name.startsWith(s)));

// Seconds of the slow checks, so that parallel machines get about the same work. Checks that are not here count as 8.
const SLOW = [['A patrol flies', 77], ['Dropping a large KMZ', 68], ['The 3D view comes back', 45], ['A sun change repaints', 48], ['Streamed LiDAR', 32], ['Imagery (Esri) covers every', 31], ['A big lake', 31], ['A patrol follows', 30], ['Ground ends', 29], ['3D terrain streams', 26]];
export function shardOf(names, n) {
  const load = Array(n).fill(0), out = new Map(), secs = name => SLOW.find(s => name.startsWith(s[0]))?.[1] ?? 8;
  for (const name of [...names].sort((a, b) => secs(b) - secs(a) || (a < b ? -1 : 1))) { const k = load.indexOf(Math.min(...load)); load[k] += secs(name); out.set(name, k + 1); }
  return out;
}
// The names in smoke.mjs, with the loops written out
export function namesIn(text) {
  return [...text.matchAll(/^(?:for \(const (\w+) of \[([^\]]*)\]\) )?await check\((?:'((?:[^'\\]|\\.)*)'|`([^`]*)`|"([^"]*)")/gm)].flatMap(m => {
    const name = (m[3] ?? m[4] ?? m[5]).replace(/\\(.)/g, '$1'); if (!m[1]) return [name];
    return m[2].split(',').map(v => v.trim().replace(/^'|'$/g, '')).map(v => name.replace(/\$\{(\w+)(?: \? '([^']*)' : '([^']*)')?\}/, (_, k, a, b) => a === undefined ? v : v === 'true' ? a : b));
  });
}
