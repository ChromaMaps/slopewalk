// ======================================================================
//  Which attributes of a site are the user's own (src/own-data.js)
//    A file that SlopeWalk exported earlier carries columns that every export writes fresh: Easting, EPSG, Kind, Elevation_m...
//    They are not shown or written twice. A file from elsewhere can have a Kind or an Elevation_m of its own: those stay.
// ======================================================================
const PLACE = /^(latitude|longitude|easting|northing|epsg)$/i, MAYBE = /^(kind|elevation_m|color)$/i, TAKEN = /^(name|folder|kind|description|elevation_m|color)$/i;
const type = new Map(), typeOf = k => { let t = type.get(k); if (t === undefined) { if (type.size > 5000) type.clear(); type.set(k, t = PLACE.test(k) ? 2 : MAYBE.test(k) ? 1 : 0); } return t; };
// Written by SlopeWalk: a table with Kind and EPSG, or a KML with easting and epsg
const ours = d => 'EPSG' in d && /^(point|line|poly)$/.test(d.Kind) || 'epsg' in d && 'easting' in d;
export const isOwn = (k, data) => { const t = typeOf(k); return !t || t === 1 && !ours(data); };
// The name in an export, where Name, Kind and the like already mean something
export const outName = k => TAKEN.test(k) ? k + ' (file)' : k;
