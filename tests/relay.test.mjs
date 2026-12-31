// Join limit on the multiplayer relay. Run: node --test tests/relay.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import relay, { clientKey, Room } from '../relay/src/index.js';

const ORIGIN = 'https://chromamaps.github.io';
const config = JSON.parse(readFileSync(new URL('../relay/wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
const limitOf = name => config.ratelimits.find(r => r.name === name).simple.limit;

// Node's Response refuses status 101, and WebSocketPair only exists on Cloudflare.
const closed = [];
globalThis.WebSocketPair = class { constructor() { this[0] = {}; this[1] = { accept() {}, close: (code, reason) => closed.push({ code, reason }) }; } };
globalThis.Response = class { constructor(body, init = {}) { this.body = body; this.status = init.status ?? 200; this.webSocket = init.webSocket; } };

function setup(over = {}) {
  const counts = {}, opened = [];
  const limiter = name => ({ async limit({ key }) { const k = `${name}|${key}`; counts[k] = (counts[k] || 0) + 1; return { success: counts[k] <= limitOf(name) }; } });
  const env = { ALLOWED_ORIGINS: ORIGIN, JOINS: limiter('JOINS'),
    ROOMS: { idFromName: n => n, get: n => ({ fetch: async () => { opened.push(n); return { status: 101, room: n }; } }) }, ...over };
  const join = (code, ip = '203.0.113.7', origin = ORIGIN) => relay.fetch(
    { url: `https://relay.example/room/${code}`, headers: new Headers({ Upgrade: 'websocket', Origin: origin, 'CF-Connecting-IP': ip }) }, env);
  closed.length = 0;
  return { join, opened, counts };
}

test('a full room on one Wi-Fi can join and reconnect twice within a minute', async () => {
  const { join, opened } = setup();
  for (let i = 0; i < 120; i++) assert.equal((await join('ABCD')).room, 'ABCD');
  assert.equal(opened.length, 120);
  assert.equal(closed.length, 0);
});

test('guessing is stopped before it reaches a room, and other networks still join', async () => {
  const { join, opened } = setup(), max = limitOf('JOINS');
  for (let i = 0; i < max + 5; i++) await join('A' + String(100 + i));
  assert.equal(opened.length, max);
  assert.deepEqual(closed, Array(5).fill({ code: 4029, reason: 'too many joins' }));
  assert.equal((await join('ABCD', '198.51.100.9')).room, 'ABCD');
});

test('blocked sites do not use up the limit', async () => {
  const { join, counts } = setup();
  assert.equal((await join('ABCD', '203.0.113.7', 'https://elsewhere.example')).status, 403);
  assert.deepEqual(counts, {});
});

test('a missing or failing limiter lets people in', async () => {
  const error = console.error; console.error = () => {};
  try {
    for (const JOINS of [undefined, { limit: async () => { throw new Error('down'); } }]) assert.equal((await setup({ JOINS }).join('ABCD')).room, 'ABCD');
  } finally { console.error = error; }
});

test('IPv6 addresses on one network count together', () => {
  const key = ip => clientKey({ headers: new Headers({ 'CF-Connecting-IP': ip }) });
  assert.equal(key('2001:db8:1:2:aaaa::1'), '2001:db8:1:2');
  assert.equal(key('2001:0db8:0001:0002:bbbb:cccc:dddd:eeee'), '2001:db8:1:2');
  assert.equal(key('2001:db8::1'), '2001:db8:0:0');
  assert.notEqual(key('2001:db8:1:3::1'), key('2001:db8:1:2::1'));
  assert.equal(key('203.0.113.7'), '203.0.113.7');
});

// ---- seats in a room ----
async function room() {
  const { Room } = await import('../relay/src/index.js');
  const r = new Room({}, {}), WSP = globalThis.WebSocketPair;
  const enter = async hello => {
    const got = [], on = {}; let shut = null;
    globalThis.WebSocketPair = class { constructor() { this[0] = {}; this[1] = { accept() {}, send: s => got.push(JSON.parse(s)), close: code => { shut ??= code; }, addEventListener: (k, f) => { on[k] = f; } }; } };
    await r.fetch({}); globalThis.WebSocketPair = WSP;
    const say = async m => { on.message({ data: JSON.stringify(m) }); await new Promise(f => setTimeout(f, 5)); };
    await say({ t: 'hello', ...hello });
    return { got, say, get shut() { return shut; }, leave: () => on.close() };
  };
  return { r, enter };
}

test('a guest cannot take the place of the host or of another guest', async () => {
  const { r, enter } = await room();
  const host = await enter({ id: 'H', key: 'hk', role: 'host', name: 'Host' }), guest = await enter({ id: 'G', key: 'gk', role: 'guest' });
  assert.ok(!JSON.stringify([host.got, guest.got]).includes('hk'), 'the private key must never be sent out');
  for (const key of ['wrong', undefined]) {
    const fake = await enter({ id: 'H', key, role: 'host' });
    assert.equal(fake.shut, 4005); assert.ok(!fake.got.some(m => m.t === 'welcome'));
    await fake.say({ t: 'lock', on: true }); assert.equal(r.locked, false);
  }
  assert.equal(host.shut, null); assert.equal(r.hostOnline(), true);
  // The host away for a moment: still nobody else, and the host gets the room back
  host.leave(); assert.equal((await enter({ id: 'H', key: 'wrong', role: 'host' })).shut, 4005);
  const back = await enter({ id: 'H', key: 'hk', role: 'host' });
  assert.equal(back.got[0].t, 'welcome'); assert.equal(back.got[0].host, 'H');
});

test('a page from before keys existed can still join and reconnect', async () => {
  const { enter } = await room();
  await enter({ id: 'A', role: 'host' });
  assert.equal((await enter({ id: 'A', role: 'host' })).got[0].t, 'welcome');
});

test('a shared GPS position keeps its fields, and a quiet hidden tab is not dropped after a minute', () => {
  const room = new Room({}, {}), sent = [], peer = () => ({ ws: { send: x => sent.push(JSON.parse(x)), close() {} }, id: null, last: Date.now(), lastPing: 0 });
  const host = peer();
  room.peers.add(host);
  room.onMessage(host, JSON.stringify({ t: 'hello', id: 'h', key: 'k', role: 'host' }));
  room.onMessage(host, JSON.stringify({ t: 's', m: 'walk', E: 1, N: 2, z: 0, gps: 1, acc: 5, lat: 55.1, lon: -115.2 }));
  assert.deepEqual(room.pending.h, { m: 'walk', E: 1, N: 2, z: 0, gps: 1, acc: 5, lat: 55.1, lon: -115.2 });
  host.last = Date.now() - 90000; room.sweep();
  assert.equal(room.roster().length, 1);
  clearTimeout(room.timer);
});
