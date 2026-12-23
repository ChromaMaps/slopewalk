// Join limit on the multiplayer relay. Run: node --test tests/relay.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import relay, { clientKey } from '../relay/src/index.js';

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
  const env = { ALLOWED_ORIGINS: ORIGIN, JOINS: limiter('JOINS'), JOINS_SHORT: limiter('JOINS_SHORT'),
    ROOMS: { idFromName: n => n, get: n => ({ fetch: async () => { opened.push(n); return { status: 101, room: n }; } }) }, ...over };
  const join = (code, ip = '203.0.113.7', origin = ORIGIN) => relay.fetch(
    { url: `https://relay.example/room/${code}`, headers: new Headers({ Upgrade: 'websocket', Origin: origin, 'CF-Connecting-IP': ip }) }, env);
  closed.length = 0;
  return { join, opened, counts };
}

test('a full room on one Wi-Fi can join, for long and short codes', async () => {
  for (const code of ['ABCDEFGH', 'ABCD']) {
    const { join, opened } = setup();
    for (let i = 0; i < 40; i++) assert.equal((await join(code)).room, code);
    assert.equal(opened.length, 40);
    assert.equal(closed.length, 0);
  }
});

test('guessing is stopped before it reaches a room, and other networks still join', async () => {
  for (const [code, name] of [['ABCDEFGH', 'JOINS'], ['ABCD', 'JOINS_SHORT']]) {
    const { join, opened } = setup(), max = limitOf(name);
    for (let i = 0; i < max + 5; i++) await join(code);
    assert.equal(opened.length, max);
    assert.deepEqual(closed, Array(5).fill({ code: 4029, reason: 'too many joins' }));
    assert.equal((await join(code, '198.51.100.9')).room, code);
  }
});

test('blocked sites do not use up the limit', async () => {
  const { join, counts } = setup();
  assert.equal((await join('ABCDEFGH', '203.0.113.7', 'https://elsewhere.example')).status, 403);
  assert.deepEqual(counts, {});
});

test('a missing or failing limiter lets people in', async () => {
  const error = console.error; console.error = () => {};
  try {
    for (const JOINS of [undefined, { limit: async () => { throw new Error('down'); } }]) assert.equal((await setup({ JOINS }).join('ABCDEFGH')).room, 'ABCDEFGH');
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
