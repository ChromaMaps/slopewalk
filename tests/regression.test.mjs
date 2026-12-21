// Run with Node 22+ from a checkout: node --test tests/regression.test.mjs
// Exercise production functions with synthetic data. No network, DOM or real site storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
const html = read('index.html');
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

test('CRS scan reuses identical headers, checks replacements and rejects mixed or geographic data', async () => {
  const cache = new Map();
  let reads = 0;
  const api = fixture(section(html,'async function runPool(', 'let _tiffPool')+
    section(html,'function elevationCrs(', 'async function indexEntries('),
    'verifiedHeaders,elevationCrs', {
      ...crs, PHONE:false, kv:{get:k=>cache.get(k),set:(k,v)=>cache.set(k,v)},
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

test('site save confirms the last edit, tolerates late restore, retries failed writes and clears',async () => {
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
    section(sites,'  async function restoreSaved()', '  function detectDelimiter('),
    'saveSites,restoreSaved',{kv,sourceName:'fixture', getSITES:()=>list,
      $:id=>id==='siteSaveStatus'?status:retry,toast(){},console:{warn(){}},
      addEventListener(){dirty=true},removeEventListener(){dirty=false}});
  const restoring = api.restoreSaved();
  list = [{name:'one'}];
  const writing = api.saveSites();
  list[0].name='two'; api.saveSites();
  list[0].name='three'; api.saveSites();
  read.resolve({items:[]});
  assert.equal(await restoring,false);
  assert.equal(dirty,true);
  first.resolve(); await writing;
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
  const {mergeCells,cached} = fixture(section(infra,'  function lruPut(', '  async function loadDeps(')+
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
  const {osmForView} = fixture(section(infra,'  function lruPut(', '  async function loadDeps(')+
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
