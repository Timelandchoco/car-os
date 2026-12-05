import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeSignal } from '../src/protocol.js';
import { RoomError, Rooms } from '../src/rooms.js';
import { loadConfig } from '../src/config.js';

const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, tick: (ms) => (t += ms) };
};
const code = (fn) => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof RoomError);
    return error.code;
  }
  return null;
};

test('код и токены случайны и не совпадают', () => {
  const rooms = new Rooms();
  const a = rooms.create();
  const b = rooms.create();
  assert.notEqual(a.code, b.code);
  assert.ok(a.code.length >= 22);
  assert.ok(a.tokens.host.length >= 32);
  assert.notEqual(a.tokens.host, a.code);
  assert.equal(a.tokens.guest, null);
});

test('гостевое место одноразовое, роли разделены токенами', () => {
  const rooms = new Rooms();
  const room = rooms.create();
  rooms.join(room.code);
  assert.equal(rooms.auth(room.tokens.host).role, 'host');
  assert.equal(rooms.auth(room.tokens.guest).role, 'guest');
  assert.equal(code(() => rooms.join(room.code)), 'taken');
  assert.equal(code(() => rooms.join('nope')), 'not_found');
  assert.equal(code(() => rooms.join(undefined)), 'not_found');
  assert.equal(rooms.auth('nope'), null);
  assert.equal(rooms.auth(room.code), null);
});

test('неиспользованный код истекает, действующая сессия — нет', () => {
  const c = clock();
  const rooms = new Rooms({ now: c.now, pendingTtlMs: 1000, graceMs: 500 });
  const stale = rooms.create();
  const live = rooms.create();
  rooms.attach(stale, 'host', {});
  rooms.join(live.code);
  rooms.attach(live, 'host', {});
  rooms.attach(live, 'guest', {});
  c.tick(1001);
  assert.equal(code(() => rooms.join(stale.code)), 'not_found');
  const removed = rooms.sweep();
  assert.deepEqual(removed.map((r) => [r.room.code, r.reason]), [[stale.code, 'expired']]);
  c.tick(3_600_000);
  assert.equal(rooms.sweep().length, 0, 'сессия с подключёнными сторонами живёт дольше TTL кода');
  assert.ok(rooms.auth(live.tokens.guest));
});

test('покинутая комната удаляется после паузы, возврат её сохраняет', () => {
  const c = clock();
  const rooms = new Rooms({ now: c.now, graceMs: 500 });
  const room = rooms.create();
  rooms.join(room.code);
  const host = {};
  const guest = {};
  rooms.attach(room, 'host', host);
  rooms.attach(room, 'guest', guest);
  rooms.detach(room, 'host', host);
  c.tick(10_000);
  assert.equal(rooms.sweep().length, 0, 'одна сторона на связи');
  rooms.detach(room, 'guest', guest);
  c.tick(400);
  assert.equal(rooms.sweep().length, 0);
  rooms.attach(room, 'guest', guest);
  c.tick(10_000);
  assert.equal(rooms.sweep().length, 0, 'возврат сбрасывает отсчёт');
  rooms.detach(room, 'guest', guest);
  assert.equal(rooms.detach(room, 'guest', {}), false, 'чужое соединение не отсоединяет роль');
  c.tick(501);
  assert.deepEqual(rooms.sweep().map((r) => r.reason), ['abandoned']);
  assert.equal(rooms.auth(room.tokens.host), null);
  assert.equal(rooms.auth(room.tokens.guest), null);
});

test('предельный возраст сессии и лимит числа комнат', () => {
  const c = clock();
  const rooms = new Rooms({ now: c.now, maxRooms: 2, maxSessionMs: 5000, pendingTtlMs: 1000 });
  const a = rooms.create();
  rooms.join(a.code);
  rooms.attach(a, 'host', {});
  rooms.create();
  assert.equal(code(() => rooms.create()), 'capacity');
  c.tick(1001);
  assert.ok(rooms.create(), 'истёкшая комната освобождает место');
  c.tick(5000);
  assert.ok(rooms.sweep().some((r) => r.room === a && r.reason === 'max_age'));
});

test('очередь сигналов ограничена и опустошается', () => {
  const rooms = new Rooms({ maxQueue: 3 });
  const room = rooms.create();
  for (let i = 0; i < 5; i += 1) rooms.enqueue(room, 'guest', i);
  assert.deepEqual(rooms.drain(room, 'guest'), [2, 3, 4]);
  assert.deepEqual(rooms.drain(room, 'guest'), []);
});

test('sanitizeSignal пропускает только известные поля', () => {
  assert.deepEqual(sanitizeSignal({ hello: 'abc' }), { hello: 'abc' });
  assert.deepEqual(sanitizeSignal({ description: { type: 'offer', sdp: 'v=0\r\n', extra: 1 } }), {
    description: { type: 'offer', sdp: 'v=0\r\n' },
  });
  assert.deepEqual(sanitizeSignal({ description: { type: 'rollback', sdp: 'x' } }), { description: { type: 'rollback' } });
  assert.deepEqual(
    sanitizeSignal({ candidate: { candidate: 'candidate:1 1 udp 1 a.local 9 typ host', sdpMid: '0', sdpMLineIndex: 0, evil: {} } }),
    { candidate: { candidate: 'candidate:1 1 udp 1 a.local 9 typ host', sdpMid: '0', sdpMLineIndex: 0 } },
  );
  for (const bad of [
    null,
    'x',
    [],
    {},
    { hello: '' },
    { hello: 'x'.repeat(65) },
    { hello: 'a', description: { type: 'offer', sdp: 'v=0' } },
    { description: { type: 'evil', sdp: 'v=0' } },
    { description: { type: 'offer', sdp: 'not sdp' } },
    { description: { type: 'offer', sdp: 'v=0' + 'x'.repeat(200_000) } },
    { candidate: null },
    { candidate: { candidate: 'x'.repeat(2001) } },
    { token: 'secret' },
  ]) {
    assert.equal(sanitizeSignal(bad), null, JSON.stringify(bad)?.slice(0, 60));
  }
});

test('конфигурация: STUN по умолчанию, TURN только с полными данными', () => {
  const base = loadConfig({});
  assert.deepEqual(base.iceServers, [{ urls: ['stun:stun.cloudflare.com:3478'] }]);
  assert.equal(base.relay, false);
  assert.equal(base.commit, null);
  assert.deepEqual(loadConfig({ STUN_URLS: '' }).iceServers, []);
  assert.equal(loadConfig({ TURN_URLS: 'turn:t.example:3478' }).relay, false);
  const turn = loadConfig({ TURN_URLS: 'turn:t.example:3478, turns:t.example:5349', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'p' });
  assert.equal(turn.relay, true);
  assert.deepEqual(turn.iceServers[1], { urls: ['turn:t.example:3478', 'turns:t.example:5349'], username: 'u', credential: 'p' });
  const render = loadConfig({ RENDER: 'true', RENDER_EXTERNAL_URL: 'https://x.onrender.com/', RENDER_GIT_COMMIT: 'abc123', PORT: '10000' });
  assert.deepEqual([render.trustProxy, render.publicUrl, render.commit, render.port], [true, 'https://x.onrender.com', 'abc123', 10000]);
});
