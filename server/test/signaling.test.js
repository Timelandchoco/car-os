import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import WebSocket from 'ws';
import { connect, sleep, startServer } from './helpers.js';

let srv;
before(async () => (srv = await startServer()));
after(() => srv.close());

const offer = { description: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n' } };

async function pair() {
  const host = await connect(srv.origin);
  const room = await host.ask({ t: 'create' });
  const code = new URL(room.joinUrl).hash.slice(3);
  const guest = await connect(srv.origin);
  const joined = await guest.ask({ t: 'join', code });
  assert.deepEqual(await host.next(), { t: 'peer', state: 'joined' });
  return { host, guest, room, joined, code };
}

test('HTTP: здоровье, статика, заголовки безопасности', async () => {
  const health = await fetch(srv.origin + '/health');
  assert.deepEqual(await health.json(), { ok: true, version: '1.1.0', commit: null, relay: false, rooms: srv.app.rooms.size });

  const page = await fetch(srv.origin + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>CAR OS<\/title>/);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');

  for (const path of ['/js/main.js', '/js/host.js', '/js/guest.js', '/js/peer.js', '/js/signaling.js', '/js/sources.js', '/js/stats.js', '/app.css', '/icon.svg']) {
    assert.equal((await fetch(srv.origin + path)).status, 200, path);
  }
  assert.equal((await fetch(srv.origin + '/../package.json')).status, 404);
  assert.equal((await fetch(srv.origin + '/js/%2e%2e/%2e%2e/package.json')).status, 404);
  assert.equal((await fetch(srv.origin + '/health', { method: 'POST' })).status, 405);
});

test('WebSocket принимает только свой origin', async () => {
  for (const originHeader of ['https://evil.example', null]) {
    const ws = new WebSocket(srv.origin.replace('http', 'ws') + '/ws', { headers: originHeader ? { Origin: originHeader } : {} });
    const [error] = await once(ws, 'error');
    assert.match(error.message, /403/);
  }
  const ws = new WebSocket(srv.origin.replace('http', 'ws') + '/other', { headers: { Origin: srv.origin } });
  assert.match((await once(ws, 'error'))[0].message, /403/);
});

test('создание комнаты: QR содержит ту же ссылку, код не равен токену', async () => {
  const host = await connect(srv.origin);
  const room = await host.ask({ t: 'create' });
  assert.equal(room.t, 'room');
  assert.match(room.joinUrl, new RegExp(`^${srv.origin}/#j=[A-Za-z0-9_-]{22}$`));
  assert.ok(!room.joinUrl.includes(room.token));
  assert.deepEqual(room.ice, []);
  assert.deepEqual(room.server, { version: '1.1.0', commit: null, relay: false });

  const png = PNG.sync.read(Buffer.from(room.qr.split(',')[1], 'base64'));
  const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  assert.equal(decoded?.data, room.joinUrl);

  assert.equal((await host.ask({ t: 'create' })).code, 'state', 'вторая комната на том же соединении запрещена');
  host.close();
});

test('сопряжение, пересылка сигналов в обе стороны и изоляция комнат', async () => {
  const a = await pair();
  const b = await pair();
  assert.notEqual(a.joined.token, a.room.token);

  a.guest.send({ t: 'signal', data: { hello: 'one' } });
  a.guest.send({ t: 'signal', data: offer });
  assert.deepEqual(await a.host.next(), { t: 'signal', data: { hello: 'one' } });
  assert.deepEqual(await a.host.next(), { t: 'signal', data: offer });

  a.host.send({ t: 'signal', data: { candidate: { candidate: 'candidate:1 1 udp 1 x.local 9 typ host', sdpMid: '0', junk: true } } });
  assert.deepEqual(await a.guest.next(), {
    t: 'signal',
    data: { candidate: { candidate: 'candidate:1 1 udp 1 x.local 9 typ host', sdpMid: '0' } },
  });
  assert.ok(await b.host.quiet(), 'чужая комната ничего не получает');
  assert.ok(await b.guest.quiet());
  for (const c of [a.host, a.guest, b.host, b.guest]) c.close();
});

test('отказы: чужой код, занятое место, сигнал без сессии, мусор', async () => {
  const { host, guest, code } = await pair();
  const intruder = await connect(srv.origin);
  assert.deepEqual(await intruder.ask({ t: 'join', code }), { t: 'error', code: 'taken', re: 'join' });
  assert.deepEqual(await intruder.ask({ t: 'join', code: 'A'.repeat(22) }), { t: 'error', code: 'not_found', re: 'join' });
  assert.deepEqual(await intruder.ask({ t: 'join' }), { t: 'error', code: 'not_found', re: 'join' });
  assert.deepEqual(await intruder.ask({ t: 'signal', data: offer }), { t: 'error', code: 'auth', re: 'signal' });
  assert.deepEqual(await intruder.ask({ t: 'resume', token: 'nope' }), { t: 'error', code: 'auth', re: 'resume' });
  assert.deepEqual(await intruder.ask('not json'), { t: 'error', code: 'bad_message' });
  assert.deepEqual(await intruder.ask({ t: 'whatever' }), { t: 'error', code: 'unknown', re: 'whatever' });
  assert.deepEqual(await guest.ask({ t: 'signal', data: { token: 'x' } }), { t: 'error', code: 'bad_signal', re: 'signal' });
  assert.deepEqual(await intruder.ask({ t: 'ping' }), { t: 'pong' });
  assert.ok(await host.quiet(), 'экран не получает чужих и некорректных сообщений');

  const lonely = await connect(srv.origin);
  await lonely.ask({ t: 'create' });
  assert.deepEqual(await lonely.ask({ t: 'signal', data: offer }), { t: 'error', code: 'state', re: 'signal' });
  for (const c of [host, guest, intruder, lonely]) c.close();
});

test('обрыв и возобновление: уведомления, очередь сигналов, замена соединения', async () => {
  const { host, guest, room, joined } = await pair();
  guest.ws.terminate();
  assert.deepEqual(await host.next(), { t: 'peer', state: 'offline' });

  host.send({ t: 'signal', data: offer });
  await sleep(50);
  const guest2 = await connect(srv.origin);
  const resumed = await guest2.ask({ t: 'resume', token: joined.token });
  assert.deepEqual(resumed, { t: 'resumed', role: 'guest', joined: true, peer: true, ice: [], server: room.server });
  assert.deepEqual(await guest2.next(), { t: 'signal', data: offer }, 'сигнал, отправленный во время обрыва, доставлен');
  assert.deepEqual(await host.next(), { t: 'peer', state: 'online' });

  // Вторая вкладка с тем же токеном вытесняет первую, а не подслушивает её.
  const guest3 = await connect(srv.origin);
  await guest3.ask({ t: 'resume', token: joined.token });
  const [closeCode] = await once(guest2.ws, 'close');
  assert.equal(closeCode, 4001);
  assert.deepEqual(await host.next(), { t: 'peer', state: 'online' });
  assert.ok(await host.quiet(), 'вытеснение не выглядит как потеря телефона');

  const hostToken = room.token;
  host.ws.terminate();
  assert.deepEqual(await guest3.next(), { t: 'peer', state: 'offline' });
  const host2 = await connect(srv.origin);
  assert.equal((await host2.ask({ t: 'resume', token: hostToken })).role, 'host');
  assert.deepEqual(await guest3.next(), { t: 'peer', state: 'online' });
  for (const c of [host2, guest3]) c.close();
});

test('завершение сеанса: вторая сторона уведомлена, токены и код больше не действуют', async () => {
  const { host, guest, room, joined, code } = await pair();
  guest.send({ t: 'bye' });
  assert.deepEqual(await host.next(), { t: 'peer', state: 'left' });
  assert.equal((await guest.ask({ t: 'signal', data: offer })).code, 'auth');
  const probe = await connect(srv.origin);
  assert.equal((await probe.ask({ t: 'resume', token: room.token })).code, 'auth');
  assert.equal((await probe.ask({ t: 'resume', token: joined.token })).code, 'auth');
  assert.equal((await probe.ask({ t: 'join', code })).code, 'not_found');

  const again = await host.ask({ t: 'create' });
  assert.equal(again.t, 'room', 'экран создаёт новую комнату на том же соединении');
  assert.notEqual(again.joinUrl, room.joinUrl);
  for (const c of [host, guest, probe]) c.close();
});

test('истечение кода и покинутая сессия', async () => {
  const fast = await startServer({ PENDING_TTL_MS: '200', GRACE_MS: '200' });
  try {
    const host = await connect(fast.origin);
    const room = await host.ask({ t: 'create' });
    assert.deepEqual(await host.next(), { t: 'expired' });
    const late = await connect(fast.origin);
    assert.equal((await late.ask({ t: 'join', code: new URL(room.joinUrl).hash.slice(3) })).code, 'not_found');

    const room2 = await host.ask({ t: 'create' });
    const guest = await connect(fast.origin);
    const joined = await guest.ask({ t: 'join', code: new URL(room2.joinUrl).hash.slice(3) });
    await host.next();
    await sleep(500);
    assert.equal((await guest.ask({ t: 'ping' })).t, 'pong', 'активная сессия переживает TTL кода');
    host.ws.terminate();
    guest.ws.terminate();
    await sleep(500);
    const probe = await connect(fast.origin);
    assert.equal((await probe.ask({ t: 'resume', token: joined.token })).code, 'auth');
    for (const c of [late, probe]) c.close();
  } finally {
    await fast.close();
  }
});

test('ограничения: частота сопряжений и объём сообщений', async () => {
  const limited = await startServer();
  try {
    const c = await connect(limited.origin);
    let last;
    for (let i = 0; i < 31; i += 1) last = await c.ask({ t: 'join', code: 'x' });
    assert.deepEqual(last, { t: 'error', code: 'rate', re: 'join' });

    const flood = await connect(limited.origin);
    for (let i = 0; i < 320; i += 1) flood.send({ t: 'ping' });
    assert.equal((await once(flood.ws, 'close'))[0], 4008);

    const big = await connect(limited.origin);
    big.send({ t: 'signal', data: { hello: 'x'.repeat(300_000) } });
    assert.equal((await once(big.ws, 'close'))[0], 1009);
    c.close();
  } finally {
    await limited.close();
  }
});

test('TURN из окружения попадает клиентам, адрес для QR берётся из PUBLIC_URL', async () => {
  const turn = await startServer({
    STUN_URLS: 'stun:s.example:3478',
    TURN_URLS: 'turns:t.example:5349',
    TURN_USERNAME: 'u',
    TURN_CREDENTIAL: 'p',
    PUBLIC_URL: 'https://car.example',
    GIT_COMMIT: 'deadbeef',
  });
  try {
    const host = await connect(turn.origin, { originHeader: 'https://car.example' });
    const room = await host.ask({ t: 'create' });
    assert.match(room.joinUrl, /^https:\/\/car\.example\/#j=/);
    assert.deepEqual(room.ice, [{ urls: ['stun:s.example:3478'] }, { urls: ['turns:t.example:5349'], username: 'u', credential: 'p' }]);
    assert.deepEqual(room.server, { version: '1.1.0', commit: 'deadbeef', relay: true });
    const health = await (await fetch(turn.origin + '/health')).json();
    assert.equal(health.relay, true);
    assert.ok(!JSON.stringify(health).includes('"p"'), 'учётные данные TURN не видны в /health');
    host.close();
  } finally {
    await turn.close();
  }
});
