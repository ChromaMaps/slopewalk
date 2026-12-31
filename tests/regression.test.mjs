// Run with Node 22+ from a checkout: node --test tests/regression.test.mjs
// Exercise production functions with synthetic data. No network, DOM or real site storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Text, shapefile, geojson, kml } from '../src/export-core.js';
import { packGeom, unpackGeom, validGeom, parseFlat, splitKml, SiteLine } from '../src/site-geom.js';

const read = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
// The app's own code: every src/app file in start-up order, without its import and export lines.
const html = [...read('index.html').matchAll(/"\.\/(src\/app\/[\w-]+\.js)\?v=\w+"/g)]
  .map(m => read(m[1]).replace(/\r\n/g, '\n').replace(/^(?:import|export \{)[^;]*;.*\n/gm, '').replace(/^export /gm, '')).join('\n');
const infra = read('src/ab-infra.js');
const sites = read('src/sites.js');
const worker = read('src/stream-worker.js');

// Limit the browser dependencies to the functions under test.
function section(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start+from.length);
  assert.ok(start >= 0 && end > start, 'Missing source section '+from);
  return source.slice(start,end);
}
function fixture(source, names, deps={}) {
  return new Function(...Object.keys(deps), '"use strict";\n'+source+'\nreturn {'+names+'};')(...Object.values(deps));
}
const crs = {
  defineEPSG: n => [26911,26912,4326].includes(n),
  proj4: {defs: code => code === 'EPSG:4326' ? {projName:'longlat'} : {projName:'utm',units:'m'}}
};
const crsSource = section(html,'function elevationCrs(', 'function withPrj(');

test('A picture and a ZSTD file are named instead of read as ground', async () => {
  const { isElevation } = fixture(section(html,'async function isElevation(', '// Verify each tile'), 'isElevation', {});
  const { geotiff } = await import('../src/export-core.js'), g = {nx:4,ny:4,x0:0,y1:4,cx:1,cy:1,epsg:26912,data:new Float32Array(16)}, file = async b => new File([await b.arrayBuffer()],'t.tif');
  await isElevation(await file(await geotiff(g))); await assert.rejects(isElevation(await file(await geotiff(g,{byte:new Uint8Array(16)}))), /is a picture/);
  const b = new Uint8Array(await (await geotiff(g)).arrayBuffer()), v = new DataView(b.buffer); for (let p = 10; ; p += 12) if (v.getUint16(p, true) === 259) { v.setUint16(p + 8, 50000, true); break; }
  await assert.rejects(isElevation(new File([b],'z.tif')), /ZSTD/); await isElevation(new File(['junk'],'j.tif'));
});
test('CRS scan reuses identical headers, checks replacements and rejects mixed or geographic data', async () => {
  const cache = new Map();
  let reads = 0;
  const api = fixture(section(html,'async function runPool(', '// A few workers that take')+
    section(html,'function elevationCrs(', 'async function indexEntries('),
    'verifiedHeaders,elevationCrs', {
      ...crs, PHONE:false, kv:{get:k=>cache.get(k),set:(k,v)=>cache.set(k,v)}, isElevation:async()=>{},
      readHeader:async entry => {
        reads++;
        return {x0:1,x1:2,y0:3,y1:4,epsg:(await entry.getFile()).epsg};
      }
    });
  const inputs = ['a','b'].map(name => ({name,size:10,lastModified:1,epsg:26912}));
  const scan = () => api.verifiedHeaders(inputs,'folder');
  assert.equal((await scan()).epsg,26912);
  await scan();
  assert.equal(reads,2);
  inputs[0].lastModified++;
  inputs[0].epsg = 26911;
  await assert.rejects(scan(),/Mixed/);
  assert.equal(reads,3);
  assert.throws(()=>api.elevationCrs([4326]),/projected/);
  assert.throws(()=>api.elevationCrs([99999]),/Unsupported/);
});

function area(nx,ny,cell,gzip=true) {
  const T = {nx,ny,cell,x0:500000,y1:5900000,tiles:['fixture'],epsg:26912,
    H:Float32Array.from({length:nx*ny},(_,i)=>i===0 ? NaN : 100+(i%150)/10)};
  return fixture(crsSource+section(html,"  const MAGIC = 'SWA1'",'  async function openBuffer('),
    'pack,unpack',{T,SITES:[],WORK_EPSG:26912,...crs,
      CompressionStream:gzip ? globalThis.CompressionStream : undefined});
}
test('phone sharing respects both grid and resolution budgets',async () => {
  for (const [nx,ny,cell] of [[1200,24,1],[24,2200,1],[24,24,.8],[1000,1000,1],[2000,40,.5]]) {
    const api = area(nx,ny,cell);
    const p = await api.pack('phone');
    const {h,H} = await api.unpack(p.bytes);
    assert.ok(h.nx<=1000 && h.ny<=1000 && h.cell>=1, JSON.stringify([h.nx,h.ny,h.cell]));
    assert.equal(H.length,h.nx*h.ny);
    assert.equal(h.sites,'');
  }
});
test('raw and gzip area round trips preserve elevations and NoData',async () => {
  for (const gzip of [true,false]) {
    const {pack,unpack} = area(12,16,.5,gzip);
    const {bytes} = await pack('full');
    const {h,H} = await unpack(bytes);
    assert.equal(h.cell,.5);
    assert.ok(Number.isNaN(H[0]));
    assert.ok(Math.abs(H[1]-100.1)<.005);
    await assert.rejects(unpack(bytes.slice(0,-2)));
    if (!gzip) {
      const bad = bytes.slice(); bad[0] = 0;
      await assert.rejects(unpack(bad),/Not a Slope/);
      const empty = bytes.slice(); empty.fill(255,-H.length*2);
      await assert.rejects(unpack(empty),/no valid elevations/);
    }
  }
});

test('site save waits for the saved sites, confirms the last edit, retries failed writes and clears',async () => {
  let list = [], fail = false, dirty = false;
  const record = [], status = {style:{}}, retry = {classList:{toggle(){}}};
  const read = Promise.withResolvers(), first = Promise.withResolvers();
  const kv = {
    readSites:()=>read.promise,
    async writeSites(data) {
      record.push(data);
      if (fail) throw Object.assign(Error('full'),{name:'QuotaExceededError'});
      if (record.length===1) await first.promise;
    }
  };
  const api = fixture(section(sites,'  function serializeSites()', '  function syncStat(')+
    section(sites,'  // While the saved sites are being read', '  function resolveEpsgVal('),
    'saveSites,restoreSaved',{kv,packGeom,unpackGeom,validGeom,sourceName:()=>'fixture',SETS:[],addSet(){},pruneSets(){}, getSITES:()=>list,
      $:id=>id==='siteSaveStatus'?status:retry,toast(){},console:{warn(){}},
      addEventListener(){dirty=true},removeEventListener(){dirty=false}});
  const restoring = api.restoreSaved();
  list = [{name:'one'}];
  api.saveSites();
  assert.equal(record.length,0,'nothing is written over the saved sites before they are read');
  read.resolve({items:[]});
  assert.equal(await restoring,false);
  assert.equal(dirty,true);
  list[0].name='two'; api.saveSites();
  list[0].name='three'; api.saveSites();
  first.resolve(); while(dirty) await new Promise(r=>setTimeout(r));
  assert.deepEqual(record.map(r=>r.items[0].name),['one','three']);
  assert.equal(dirty,false);
  fail=true; await api.saveSites();
  assert.match(status.textContent,/Storage full/);
  assert.equal(dirty,true);
  fail=false; await retry.onclick();
  assert.equal(dirty,false);
  list=[]; fail=true; await api.saveSites();
  assert.match(status.textContent,/Clear not saved/);
  fail=false; await retry.onclick();
  assert.equal(record.at(-1),null);
  assert.equal(dirty,false);
});

test('overlapping pipeline cells merge once, failed requests can retry',async () => {
  const {mergeCells,cached} = fixture(section(infra,'  function lruPut(', '  async function openPipes(')+
    section(infra,'  function cached(', '  async function fetchHydroCell('),'mergeCells,cached');
  const a = {_id:'SK:12.0'}, b = {_id:'SK:12.1'}, c = {_id:'SKFL:12.0'};
  assert.deepEqual(mergeCells([[a,b],[{...a},c]],x=>x,()=>true),[a,b,c]);
  const cache = new Map();
  await assert.rejects(cached(cache,'cell',2,async()=>{throw Error('timeout')}));
  assert.equal(cache.size,0);
  const hit = cached(cache,'cell',2,async()=>[a]);
  assert.equal(cached(cache,'cell',2,()=>assert.fail('duplicate fetch')),hit);
  assert.deepEqual(await hit,[a]);
});

test('water detection respects channel width, tile boundaries, islands and disabled layers',() => {
  const state = {hydro:true};
  const {addWet,waterHeight,lakes} = fixture(section(infra,'  const wetCells','  function rebuild3D')+
    section(infra,'  function pointInRing','  function clearIdentify('),
    'addWet,waterHeight,lakes',{state,rendered:true,heightAt:()=>10});
  addWet(31,10,33,10,2,10,12);
  assert.equal(waterHeight(32,11),11);
  assert.ok(Number.isNaN(waterHeight(32,13)));
  lakes.push({minE:0,minN:0,maxE:9,maxN:9,
    rings:[[[0,0],[9,0],[9,9],[0,9]],[[3,3],[6,3],[6,6],[3,6]]]});
  assert.equal(waterHeight(1,1),10);
  assert.ok(Number.isNaN(waterHeight(4,4)));
  state.hydro=false;
  assert.ok(Number.isNaN(waterHeight(32,11)));
});

test('streamed detail upgrades match a fresh build at every terrain detail level',async () => {
  let result;
  const self = {postMessage(data,transfer){result=structuredClone(data,{transfer})}};
  new Function('self','importScripts',worker)(self,()=>{});
  async function send(job) {
    result=null;
    await self.onmessage({data:structuredClone(job)});
    assert.ok(result?.idx?.length,result?.error || 'Expected a terrain mesh');
    return result;
  }
  const w=68;
  const tile={cached:true,cacheKey:'t',w,h:w,rx:2,ry:2,x0:-4,y0:-4,x1:132,y1:132,
    data:Float32Array.from({length:w*w},(_,i)=>i%43 ? 500+20*Math.sin(i/45) : NaN)};
  const job={op:'chunk',id:1,key:'0,0',ix:0,iy:0,x0:0,y0:0,size:128,cell:2,
    z0:510,zmin:440,zmax:570,sun:{az:325,alt:30},tiles:[tile]};
  const {H,GX,GY}=await send({...job,kind:'hill',step:4,lod:2});
  for (const lod of [0,1,2]) for (const kind of ['curv','hill','img','elev','slope']) {
    const full = {...job,kind,lod,step:2**lod};
    const a=await send(full);
    const b=await send({...full,tiles:undefined,reuse:{H,GX,GY}});
    for (const field of ['pos','norm','uv','idx']) assert.deepEqual(b[field],a[field]);
    assert.ok(b.pos.every((v,i)=>i%3===1 ? v>=b.minY && v<=b.maxY : Math.abs(v)<=64));
    assert.equal(b.rgba,undefined);
  }
});

test('Manitoba retries one transient outage, never a rate limit or obsolete view',async () => {
  let calls=0, failure='HTTP 502', recover=true;
  const {osmForView} = fixture(section(infra,'  function lruPut(', '  async function openPipes(')+
    section(infra,'  function cached(', '  async function getJSON(')+
    section(infra,'  async function osmForView(', '  async function mbPipelines('),
    'osmForView',{runGen:1,prairieCache:new Map(),setTimeout:fn=>fn(),
      mbPipelines:async () => {
        calls++;
        if (!recover || calls===1) throw Error(failure);
        return [{_id:'osm:1'}];
      }});
  const box=[-100,49,-99,50];
  assert.equal((await osmForView(box,1)).length,1);
  assert.equal(calls,2);
  await osmForView(box,1);
  assert.equal(calls,2);
  recover=false; calls=0;
  await assert.rejects(osmForView([-101,49,-100,50],1),/502/);
  assert.equal(calls,2);
  calls=0;
  await assert.rejects(osmForView([-101,49,-100,50],0),/502/);
  assert.equal(calls,1);
  calls=0; failure='HTTP 429';
  await assert.rejects(osmForView([-101,49,-100,50],1),/429/);
  assert.equal(calls,1);
});

function roomFixture() {
  const nil = () => {}, timers = new Map(), sockets = [], stats = { samples:0, identify:true };
  const el = { value:'', classList:{ add:nil, remove:nil, toggle:nil, contains:()=>false },
    querySelectorAll:()=>[], querySelector:()=>null, replaceChildren:nil, addEventListener:nil };
  class Socket {
    bufferedAmount = 0;
    readyState = 0;
    sent = [];
    constructor() { sockets.push(this); }
    close() { this.readyState = 3; }
    send(data) { this.sent.push(typeof data === 'string' ? JSON.parse(data) : data); }
    welcome() {
      this.readyState = 1;
      this.onopen();
      this.onmessage({ data:JSON.stringify({ t:'welcome', players:[], hasArea:true }) });
    }
  }
  const area = {}, T = { cx:0, cy:0, z0:0 };
  const source = section(html,'const MP = (() => {','// ---------- day & night')
    .replace('get active() {','st, connect, leave, shareArea, receiveArea, snap, avatars, get active() {');
  const { MP } = fixture(source,'MP',{
    localStorage:{getItem:nil}, sessionStorage:{getItem:nil,setItem:nil,removeItem:nil},
    WebSocket:Socket, RELAY:'wss://example.invalid', Q:new URLSearchParams(),
    setTimeout:(fn,ms)=>{ timers.set(fn,ms); return fn; }, clearTimeout:fn=>timers.delete(fn),
    setInterval:nil, clearInterval:nil,
    document:{body:el,addEventListener:nil}, $:()=>({...el}), renderer:{domElement:el},
    addEventListener:nil, dispatchEvent:nil, kick:nil, toast:nil, esc:String, busy:nil,
    THREE:new Proxy({}, {get:()=>class { scale={}; }}), scene:{add:nil}, SVGI:{},
    TOUCHUI:{applyMode:nil}, ID3D:{set:v=>stats.identify=v}, AB_INFRA:{},
    mode:'walk', T, AREA:area, loading:false, vex:1, EYE:1, tf:{x:0,y:0,z:-1},
    camera:{position:{x:1,y:1,z:1},getWorldDirection:nil},
    MYCREW:{profile:()=>{stats.samples++; return {}; }}, wrapPI:x=>x
  });
  return { MP, timers, sockets, stats, area, T };
}

test('room timeout retries, ignores stale sockets and clears timers on exit',()=>{
  const {MP,timers,sockets,stats} = roomFixture();
  MP.connect('TEST','guest');
  assert.equal(stats.identify,false);
  const late = sockets[0].onmessage;
  const [deadline,ms] = [...timers][0];
  assert.equal(ms,15000);
  deadline();
  assert.equal(MP.active,true);
  timers.delete(MP.st.retryT);
  MP.st.retryT();
  sockets[1].welcome();
  late({data:'{"t":"kicked"}'});
  assert.equal(MP.st.ready,true);
  MP.leave(true);
  assert.equal(MP.active,false);
  assert.equal(timers.size,0);
  assert.equal(sockets[1].onmessage,null);
});

test('stationary sampling stays bounded and slow sockets skip obsolete movement',()=>{
  const {MP,sockets,stats} = roomFixture();
  MP.connect('TEST','guest');
  const ws = sockets[0]; ws.welcome(); MP.st.placed = true;
  for (let i=0;i<600;i++) MP.frame(1000+i*1000/60);
  assert.ok(stats.samples > 0 && stats.samples <= 67);
  assert.ok(ws.sent.filter(p=>p.t==='s').length <= 6);
  const count = stats.samples;
  ws.bufferedAmount = 100000; MP.force(); MP.frame(12000);
  assert.equal(stats.samples,count);
  ws.bufferedAmount = 0; MP.frame(12016);
  assert.equal(stats.samples,count+1);
  ws.bufferedAmount = 100000; MP.frame(13000); MP.frame(44000);
  assert.equal(ws.readyState,3);
  MP.leave(true);
});

test('leaving during terrain transfer releases grids and prevents cross-room uploads',async()=>{
  const { MP, area, sockets, T } = roomFixture();
  let finish, packs = 0;
  area.pack = () => { packs++; return new Promise(resolve=>finish=resolve); };
  MP.connect('TEST','host');
  const ws = sockets[0]; ws.readyState = 1; MP.st.ready = true;
  const pending = MP.shareArea(true);
  await MP.shareArea(true);
  assert.equal(packs,1);
  Object.assign(MP.st,{areaT:T,sentFor:T,queue:{buf:new ArrayBuffer(1024)}});
  MP.leave(true);
  for (const key of ['areaT','sentFor','queue','packing']) assert.equal(MP.st[key],null);
  MP.connect('NEXT','guest'); sockets[1].welcome();
  finish({name:'old',bytes:new Uint8Array(10)});
  await pending;
  assert.deepEqual(sockets[1].sent.map(p=>p.t),['hello']);
  let valid;
  area.openBuffer = async (buf,label,remember,current)=>{ valid=current; return true; };
  const opening = MP.receiveArea(new ArrayBuffer(10),'old');
  MP.leave(true); await opening;
  assert.equal(valid(),false);
  assert.equal(MP.st.areaT,null);
});

test('remote movement resumes smoothly after idle and resets on teleport',()=>{
  const { MP } = roomFixture();
  const a = { snaps:[{t:-5000,E:0,N:0,z:0,m:'walk'}] };
  MP.st.players.set('a',{}); MP.avatars.set('a',a);
  MP.snap('a',{E:2,N:0,z:0});
  assert.ok(Math.abs(a.snaps[1].t-a.snaps[0].t-150)<0.001);
  MP.snap('a',{E:500,N:0,z:0});
  assert.equal(a.snaps.length,1);
  for(let i=0;i<100;i++) MP.snap('a',{E:501+i,N:0,z:0});
  assert.equal(a.snaps.length,8);
});

test('a missing binary terrain frame times out without freezing the room',()=>{
  const {MP,sockets,timers} = roomFixture();
  MP.connect('TEST','guest');
  const ws = sockets[0]; ws.welcome();
  ws.onmessage({data:JSON.stringify({t:'area',name:'new',size:500,from:'host'})});
  assert.equal(timers.get(MP.st.areaDeadline),60000);
  MP.st.areaDeadline();
  assert.equal(MP.st.expect,null);
  assert.equal(ws.readyState,3);
  MP.leave(true);
  assert.equal(timers.size,0);
});

test('imagery for a streamed chunk is returned even though its box is not the active terrain', async () => {
  const zooms = [];
  const api = fixture(section(html,'async function fetchImagery(t','// per-vertex UVs into the mercator mosaic'),
    'fetchImagery',{
      T:{}, IMG_MAX_PX:4096, ll:(e,n)=>[n/111000,e/111000],
      mercPx:(lat,lon,z)=>[(lon+180)/360*256*2**z,(90-lat)/180*256*2**z],
      fetchImageryAtZoom:async (a,b,c,d,z) => { zooms.push(z); return {z}; }
    });
  const chunk = {x0:0,y0:0,x1:250,y1:250,cell:1};
  assert.ok(await api.fetchImagery(chunk,null,()=>false,16));
  assert.ok(zooms.every(z => z <= 16));
  assert.equal(await api.fetchImagery(chunk,null,()=>true),null);
});

test('2D LiDAR draws loaded terrain from a canvas and keeps public HRDEM where local tiles are missing', () => {
  const lidar = read('src/lidar2d.js');
  assert.doesNotMatch(lidar,/cv: tx\.image/);
  const view = (index,hit,background='hrdem') => fixture(section(lidar,'    function wantPublic() {','    // Local tiles with cells without data'),'wantPublic',{
    getBackground:()=>background, getINDEX:()=>index, utm:(a,b)=>[b,a], tilesIn:e=>hit(e) ? [1] : [],
    map:{getSize:()=>({x:80,y:80}),containerPointToLatLng:([x,y])=>({lat:y,lng:x})}
  }).wantPublic();
  assert.equal(view(null,()=>true),true);
  assert.equal(view({},()=>true),true);   // each public tile decides for itself whether local LiDAR hides it
  assert.equal(view({},e=>e<40,'topo'),false);
});

test('public tiles are skipped only under complete local LiDAR', () => {
  const lidar = read('src/lidar2d.js'), tile = {x0:0,y0:0,x1:10,y1:10}, gap = {x0:10,y0:0,x1:20,y1:10};
  const api = fixture(section(lidar,'    const holes = new WeakSet();','    if (PUB_LIDAR) PUB_LIDAR.setCoverage'),'coveredByLocal,noteHoles',{
    PUB_LIDAR:null, setTimeout:()=>1, getINDEX:()=>({}), utm:(lat,lon)=>[lon,lat],
    tilesIn:(x0,y0,x1,y1)=>[tile,gap].filter(t=>t.x0<x1&&t.x1>x0&&t.y0<y1&&t.y1>y0)
  });
  const box = (w,e) => api.coveredByLocal({w,e,s:1,n:9}), ok = v => v === v;
  assert.equal(box(1,9),true); assert.equal(box(12,28),false); assert.equal(box(5,15),true);
  api.noteHoles(gap,{d:[1,NaN],ok});
  assert.equal(box(5,15),false); assert.equal(box(1,9),true);
});

test('streamed chunks use the same slope and elevation colours as the app legend', () => {
  const table = (source, name) => new Function('return '+new RegExp('const '+name+' = (\\[[\\s\\S]*?\\]);').exec(source)[1])();
  assert.deepEqual(table(worker,'ELEV_RAMP'), table(html,'ELEV_RAMP'));
  assert.deepEqual(table(worker,'SLOPE_RGB'), table(html,'SLOPE_CLASSES').map(c => c[2]));
});

test('the 2D map falls back to the LiDAR file when browser storage never answers', async () => {
  let asked = 0;
  const {storedOverview} = fixture(section(html,'let ovStoreStalled', 'async function decodeOvHeights('), 'storedOverview',
    {kv:{get:() => { asked++; return new Promise(() => {}); }}});
  assert.equal(await storedOverview('a'), null);
  assert.equal(await storedOverview('b'), null);
  assert.equal(asked, 1);
});

test('long site lines keep every coordinate, and skip only vertices too small to see',() => {
  assert.deepEqual([...parseFlat('\n -114.5,51.25,0  x,1 200,5 ,3 -114.25,51.5\t-114,52,')],[-114.5,51.25,-114.25,51.5,-114,52]);
  const pts = Array.from({length:400},(_,i)=>[-114+i*1e-4,51+(i===200 ? .01 : 0)]);
  const {text,big} = splitKml('<a><coordinates>'+pts.map(p=>p.join(',')).join(' ')+'</coordinates><coordinates>1,2</coordinates></a>');
  assert.equal(text,'<a><coordinates>#0</coordinates><coordinates>1,2</coordinates></a>');
  const g = new SiteLine('line',big[0].flat,big[0].rank);
  assert.deepEqual(g.lonlat,pts);
  g.project(p=>p,20);
  assert.ok(g.rough.length < 10 && g.rough.some(p=>p[1]===51.01),'The bend must stay in the rough version');
  assert.deepEqual(g.near([-114+100.5e-4,50.9,-114+102.5e-4,51.001]),[[100,103]]);
  assert.deepEqual(unpackGeom(packGeom(g)).lonlat,pts);
  assert.deepEqual(unpackGeom({type:'line',lonlat:pts}).lonlat,pts);
  assert.equal(validGeom(unpackGeom({type:'line',lonlat:[...pts,[-114,95]]})),false);
  assert.equal(validGeom(unpackGeom({type:'line',lonlat:[...pts,[-114,null]]})),false);
});

test('export text writes the same numbers as toFixed',async () => {
  const t = new Text(), want = [];
  const put = (v,dp) => { t.num(v,dp).byte(32); want.push(v.toFixed(dp)); };
  for (const v of [0,-0,1,-1,.5,-.0004,9.9995,-111.4531237,6302500.25,999999999.9,1234567890.123,-8999999.5]) for (const dp of [0,2,3,7]) {
    if (Math.abs(v)*10**dp%1 === .5) continue;                          // exact halves may round the other way
    put(v,dp);
  }
  let seed = 1;
  for (let i=0;i<20000;i++) { seed = seed*16807%2147483647; put((seed/2147483647-.5)*2*10**(i%8),[3,7,2][i%3]); }
  const got = (await t.blob('text/plain').text()).trim().split(' ');
  const off = want.findIndex((w,i) => w !== got[i] && !(+w === 0 && +got[i] === 0) && Math.abs(w-got[i]) > 1.01*10**-(w.split('.')[1]||'').length);
  assert.equal(off,-1,`${want[off]} was written as ${got[off]}`);
  assert.equal(await new Text().num(-111.5,7,true).byte(32).num(50,7,true).byte(32).str('é').blob().text(),'-111.5 50 é');
});

test('site exports keep parts, holes and number columns, and drop stale coordinates',async () => {
  const sq = (a,b) => Float64Array.of(a,a,b,a,b,b,a,b,a,a);
  const f = {name:'A\u0007 & B',folder:'',desc:'',color:'',kind:'poly',data:{KP:'1.5',Code:'007',Easting:'1'},E:5,N:6,z:NaN,geoms:[{type:'poly',flat:sq(0,10),holes:[sq(2,4)]}]};
  const g = JSON.parse(await geojson([f]).text()).features[0];
  assert.equal(g.geometry.coordinates.length,2);
  assert.deepEqual(Object.keys(g.properties),['KP','Code','name']);
  const k = await kml([f],{title:'t',epsg:26912}).text();
  assert.match(k,/<name>A &amp; B<\/name>/);
  assert.equal(k.match(/name="easting"/g).length,1);
  assert.equal(k.match(/innerBoundaryIs>/g).length,2);
  const line = new Float64Array(400000).map((_,i) => i), rec = {parts:[line,sq(0,1)],n:'12.5',c:'007'};
  const s = shapefile('line',[rec,{parts:[sq(0,1)],n:'',c:'x'}],[{name:'Num',get:r=>r.n},{name:'Code',get:r=>r.c}]);
  const v = new DataView(await s.shp.arrayBuffer()), d = new Uint8Array(await s.dbf.arrayBuffer());
  assert.equal(v.byteLength,v.getInt32(24)*2);
  assert.equal(v.getInt32(144,true),2,'Two parts in one record');
  assert.equal(v.getInt32(148,true),200005);
  assert.deepEqual([d[32+11],d[64+11]],[78,67],'A number column and a text column');
});

test('sameCrs treats equivalent NAD83(CSRS) UTM codes as identical and keeps distinct datums or zones separate', () => {
  const store = new Map();
  const parseDef = s => {
    const d = {};
    for (const tok of s.trim().split(/\s+/)) {
      const m = /^\+([^=]+)(?:=(.*))?$/.exec(tok);
      if (!m) continue;
      const [, k, v] = m;
      if (k === 'proj') d.projName = v;
      else if (k === 'zone') d.zone = +v;
      else if (k === 'south') d.utmSouth = true;
      else if (k === 'datum') {
        d.datumCode = v.toLowerCase();
        if (d.datumCode === 'wgs84') { d.a = 6378137; d.rf = 298.257223563; }
        else if (d.datumCode === 'nad83') { d.a = 6378137; d.rf = 298.257222101; d.datum_params = [0, 0, 0]; }
      } else if (k === 'ellps' && v === 'GRS80') { d.a = 6378137; d.rf = 298.257222101; }
      else if (k === 'towgs84') d.datum_params = v.split(',').map(Number);
      else if (k === 'k') d.k0 = +v;
      else if (k === 'x_0') d.x0 = +v;
      else if (k === 'y_0') d.y0 = +v;
      else if (k === 'lon_0') d.long0 = +v;
      else if (k === 'lat_0') d.lat0 = +v;
    }
    return d;
  };
  const proj4 = { defs(k, def) { if (def !== undefined) store.set(k, parseDef(def)); return store.get(k); } };
  const src = section(html, 'const DEFAULT_EPSG =', 'defineEPSG(DEFAULT_EPSG);');
  const { defineEPSG, sameCrs } = fixture(src, 'defineEPSG,sameCrs', { proj4 });
  defineEPSG(2956); defineEPSG(22812); defineEPSG(26912); defineEPSG(2955); defineEPSG(32612);
  assert.equal(sameCrs(2956, 22812), true);
  assert.equal(sameCrs('2956', 22812), true);
  assert.equal(sameCrs(2956, 26912), false);
  assert.equal(sameCrs(2956, 2955), false);
  assert.equal(sameCrs(2956, 32612), false);
  assert.equal(sameCrs(null, 22812), false);
});

test('mesh-worker partitions large grids into 4x4 culled tiles and computes curvature and contours off-thread', () => {
  const mwSrc = read('src/mesh-worker.js');
  let last = null;
  const self = { postMessage(data, transfer) { last = structuredClone(data, { transfer }); } };
  new Function('self', mwSrc)(self);
  const nx = 80, ny = 80, cell = 1, N = nx * ny;
  const H = new Float32Array(N), GX = new Float32Array(N), GY = new Float32Array(N);
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
    const i = r * nx + c;
    H[i] = 100 + c * 0.2 + Math.sin(c * 0.15) * 4 + Math.cos(r * 0.15) * 4;
    GX[i] = 0.2 + Math.cos(c * 0.15) * 0.6;
    GY[i] = -Math.sin(r * 0.15) * 0.6;
  }
  self.onmessage({ data: { op: 'setGrid', gridId: 1, nx, ny, cell, x0: 0, y1: 80, cx: 40, cy: 40, z0: 90, zmin: 90, zmax: 130, H, GX, GY } });
  self.onmessage({ data: { op: 'mesh', reqId: 1, gridId: 1, step: 1, texKind: 'curv', sun: { az: 315, alt: 45, multi: false }, curvScale: 4 } });
  assert.equal(last.tiles.length, 16, '80x80 grid should split into 4x4 culled tiles');
  const triCount = last.tiles.reduce((a, t) => a + t.idx.length / 3, 0);
  assert.equal(triCount, (nx - 1) * (ny - 1) * 2, 'Total triangles must match unpartitioned mesh exactly');
  assert.ok(last.curvLim > 0 && last.curvC?.length === N, 'Curvature array and limit returned off-thread');
  self.onmessage({ data: { op: 'contours', reqId: 2, gridId: 1, iv: 2, lift: 0.1 } });
  assert.ok(last.minor.length > 0 && last.major.length > 0, 'Both minor and major 3D contour segments generated off-thread');
  // H-only setGrid derives GX/GY off-thread with identical shading
  self.onmessage({ data: { op: 'setGrid', gridId: 2, nx, ny, cell, x0: 0, y1: 80, cx: 40, cy: 40, z0: 90, zmin: 90, zmax: 130, H } });
  self.onmessage({ data: { op: 'tex', reqId: 3, gridId: 2, kind: 'hill', sun: { az: 315, alt: 45, multi: false } } });
  assert.equal(last.rgba.length, N * 4);
  assert.ok(last.rgba[3] === 255 && last.rgba[0] > 40, 'H-only setGrid should compute valid hillshade off-thread');
});

test('tiff-raster decodes LZW Predictors 1, 2 and 3 and supports direct downsampled overview reads', async () => {
  const trSrc = read('src/tiff-raster.js');
  const { decodeLzwBlock, unpredictBlock, rasterOf } = fixture(trSrc, 'decodeLzwBlock,unpredictBlock,rasterOf', {});
  // Minimal TIFF MSB-first early-change LZW encoder for exact round-trip verification
  function encodeLzw(bytes) {
    const out = []; let bitBuf = 0, bitCnt = 0;
    const emit = (code, bits) => {
      bitBuf = (bitBuf << bits) | code; bitCnt += bits;
      while (bitCnt >= 8) { bitCnt -= 8; out.push((bitBuf >>> bitCnt) & 0xff); }
    };
    let dict = new Map(), next = 258, codeLen = 9;
    const reset = () => { dict = new Map(); for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i); next = 258; codeLen = 9; };
    reset(); emit(256, codeLen);
    let w = '';
    for (let i = 0; i < bytes.length; i++) {
      const ch = String.fromCharCode(bytes[i]), wc = w + ch;
      if (dict.has(wc)) { w = wc; }
      else {
        emit(dict.get(w), codeLen);
        if (next < 4094) {
          dict.set(wc, next++);
          if (next === 512) codeLen = 10; else if (next === 1024) codeLen = 11; else if (next === 2048) codeLen = 12;
        } else { emit(256, codeLen); reset(); }
        w = ch;
      }
    }
    if (w) emit(dict.get(w), codeLen);
    emit(257, codeLen);
    if (bitCnt > 0) out.push((bitBuf << (8 - bitCnt)) & 0xff);
    return new Uint8Array(out);
  }

  // 1) Predictor 1 (raw Float32)
  const W = 16, H = 12, rawF = new Float32Array(W * H);
  for (let i = 0; i < rawF.length; i++) rawF[i] = 450.25 + Math.sin(i * 0.3) * 12;
  const rawU8 = new Uint8Array(rawF.buffer.slice(0));
  const dec1 = decodeLzwBlock(encodeLzw(rawU8), rawU8.length);
  assert.deepEqual(new Float32Array(dec1.buffer), rawF);

  // 2) Predictor 2 (Int16 horizontal differencing)
  const rawI = new Int16Array(W * H);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) rawI[r * W + c] = 1000 + r * 5 + c * 3;
  const diffI = new Int16Array(rawI);
  for (let r = 0; r < H; r++) for (let c = W - 1; c >= 1; c--) diffI[r * W + c] -= diffI[r * W + c - 1];
  const dec2 = decodeLzwBlock(encodeLzw(new Uint8Array(diffI.buffer)), diffI.byteLength);
  assert.equal(unpredictBlock(dec2, W, H, 2, 2, Int16Array, true), true);
  assert.deepEqual(new Int16Array(dec2.buffer), rawI);

  // 3) Predictor 3 (Float32 IEEE-754 byte-plane horizontal delta)
  const pred3 = new Uint8Array(W * H * 4);
  for (let r = 0; r < H; r++) {
    const ro = r * W * 4;
    for (let b = 0; b < 4; b++) {
      for (let c = 0; c < W; c++) pred3[ro + b * W + c] = rawU8[ro + c * 4 + (3 - b)];
    }
    for (let i = W * 4 - 1; i >= 1; i--) pred3[ro + i] = (pred3[ro + i] - pred3[ro + i - 1]) & 0xff;
  }
  const comp3 = encodeLzw(pred3);
  const dec3 = decodeLzwBlock(comp3, pred3.length);
  assert.equal(unpredictBlock(dec3, W, H, 4, 3, Float32Array, true), true);
  assert.deepEqual(new Float32Array(dec3.buffer), rawF);

  // 4) rasterOf full, windowed, and direct downsampled overview reads on LZW Predictor 3
  const fileBuf = new Uint8Array(16 + comp3.length);
  fileBuf.set(comp3, 16);
  const file = new Blob([fileBuf]);
  const mockImg = {
    littleEndian: true,
    getWidth: () => W,
    getHeight: () => H,
    fileDirectory: { BitsPerSample: [32], SampleFormat: [3], Compression: 5, Predictor: 3, SamplesPerPixel: 1, RowsPerStrip: H, StripOffsets: [16], StripByteCounts: [comp3.length] },
    readRasters: async () => { throw new Error('Should not fall back to geotiff.js'); },
  };
  const full = await rasterOf(mockImg, file);
  assert.deepEqual(full, rawF);
  const win = await rasterOf(mockImg, file, [2, 3, 10, 9]);
  assert.equal(win.length, 8 * 6);
  assert.equal(win[0], rawF[3 * W + 2]);
  const down = await rasterOf(mockImg, file, null, { width: 8, height: 6 });
  assert.equal(down.length, 8 * 6);
  assert.equal(down[0], rawF[Math.floor(0.5 * H / 6) * W + Math.floor(0.5 * W / 8)]);

  // 5) cog-lite decodeTile LZW + Predictor 3 round-trip across repeated calls (hoisted tables reset cleanly)
  const { decodeTile } = await import('../src/cog-lite.js');
  const cogA = await decodeTile({ src: comp3, comp: 5, size: rawU8.length, pred: 3, tw: W, th: H, bpp: 4, le: true });
  const cogB = await decodeTile({ src: comp3, comp: 5, size: rawU8.length, pred: 3, tw: W, th: H, bpp: 4, le: true });
  assert.deepEqual(new Float32Array(cogA.buffer), rawF);
  assert.deepEqual(new Float32Array(cogB.buffer), rawF);
});
