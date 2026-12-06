import http from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import { sanitizeSignal } from './protocol.js';
import { RoomError, Rooms, other } from './rooms.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};
const HOST_PATTERN = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(:\d{1,5})?$/i;
const MAX_MESSAGE_BYTES = 256 * 1024;
const MESSAGES_PER_WINDOW = 300; // на одно соединение за 10 секунд
const PAIRINGS_PER_MINUTE = 30; // create + join с одного адреса

/** Статика читается в память один раз: нет обращений к диску по пути из запроса. */
function loadStatic(dir) {
  const files = new Map();
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (TYPES[extname(entry.name)]) {
        const url = '/' + relative(dir, full).split(sep).join('/');
        files.set(url, { body: readFileSync(full), type: TYPES[extname(entry.name)] });
      }
    }
  };
  walk(dir);
  if (files.has('/index.html')) files.set('/', files.get('/index.html'));
  return files;
}

class Limiter {
  constructor(limit, windowMs, now) {
    Object.assign(this, { limit, windowMs, now });
    this.hits = new Map();
  }
  allow(key) {
    const now = this.now();
    let entry = this.hits.get(key);
    if (!entry || now - entry.start >= this.windowMs) {
      if (this.hits.size > 5000) this.hits.clear();
      entry = { start: now, count: 0 };
      this.hits.set(key, entry);
    }
    return ++entry.count <= this.limit;
  }
}

export function createApp(config, { now = Date.now } = {}) {
  const files = loadStatic(PUBLIC_DIR);
  const rooms = new Rooms({
    now,
    maxRooms: config.maxRooms,
    pendingTtlMs: config.pendingTtlMs,
    graceMs: config.graceMs,
    maxSessionMs: config.maxSessionMs,
  });
  const pairings = new Limiter(PAIRINGS_PER_MINUTE, 60_000, now);
  const info = { version: config.version, commit: config.commit, relay: config.relay };

  // ---------- HTTP ----------

  const requestHost = (req) => (HOST_PATTERN.test(req.headers.host ?? '') ? req.headers.host : null);

  const baseUrl = (req) => {
    if (config.publicUrl) return config.publicUrl;
    const host = requestHost(req);
    if (!host) return null;
    const forwarded = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
    return `${forwarded === 'https' ? 'https' : 'http'}://${host}`;
  };

  const securityHeaders = (req) => {
    const host = requestHost(req);
    const sockets = host ? ` ws://${host} wss://${host}` : '';
    return {
      'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        // Радио и видео по ссылке играют с чужих адресов; плееры YouTube и Twitch — только во фреймах.
        "media-src 'self' blob: mediastream: https:",
        "frame-src https://www.youtube-nocookie.com https://player.twitch.tv",
        `connect-src 'self'${sockets}`,
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
      'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self), geolocation=()',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    };
  };

  const server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const headers = securityHeaders(req);

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, Allow: 'GET, HEAD' }).end();
      return;
    }
    if (path === '/health') {
      const body = JSON.stringify({ ok: true, ...info, rooms: rooms.size });
      res.writeHead(200, { ...headers, 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    const file = files.get(path);
    if (!file) {
      res.writeHead(404, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': file.type, 'Content-Length': file.body.length });
    res.end(req.method === 'HEAD' ? undefined : file.body);
  });

  // ---------- WebSocket-сигналинг ----------

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  const send = (ws, message) => {
    if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  };

  const clientAddress = (req) => {
    if (config.trustProxy) {
      const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
      if (forwarded) return forwarded;
    }
    return req.socket.remoteAddress ?? 'unknown';
  };

  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    if (!origin) return false;
    try {
      const { host, origin: normalized } = new URL(origin);
      return normalized === config.publicUrl || host === requestHost(req);
    } catch {
      return false;
    }
  };

  server.on('upgrade', (req, socket, head) => {
    const path = (req.url ?? '').split('?')[0];
    if (path !== '/ws' || !sameOrigin(req) || wss.clients.size >= config.maxSockets) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.ctx = { session: null, address: clientAddress(req), base: baseUrl(req), windowStart: now(), count: 0 };
      ws.isAlive = true;
      ws.on('pong', () => (ws.isAlive = true));
      ws.on('message', (raw, isBinary) => onMessage(ws, raw, isBinary).catch(() => send(ws, { t: 'error', code: 'internal' })));
      ws.on('close', () => onClose(ws));
      ws.on('error', () => ws.terminate());
    });
  });

  const bind = (ws, room, role) => {
    const previous = rooms.attach(room, role, ws);
    if (previous && previous !== ws) {
      previous.ctx.session = null;
      previous.close(4001, 'replaced');
    }
    ws.ctx.session = { room, role };
  };

  const dropRoom = (room, notify, exceptWs = null) => {
    rooms.remove(room);
    for (const ws of Object.values(room.conns)) {
      if (!ws) continue;
      ws.ctx.session = null;
      if (ws !== exceptWs) send(ws, notify);
    }
  };

  async function onMessage(ws, raw, isBinary) {
    const ctx = ws.ctx;
    if (now() - ctx.windowStart >= 10_000) Object.assign(ctx, { windowStart: now(), count: 0 });
    if (++ctx.count > MESSAGES_PER_WINDOW) return ws.close(4008, 'rate');

    let msg;
    try {
      msg = isBinary ? null : JSON.parse(raw.toString());
    } catch {
      msg = null;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return send(ws, { t: 'error', code: 'bad_message' });

    const fail = (code) => send(ws, { t: 'error', code, re: msg.t });

    switch (msg.t) {
      case 'ping':
        return send(ws, { t: 'pong' });

      case 'create': {
        if (ctx.session) return fail('state');
        if (!ctx.base) return fail('bad_host');
        if (!pairings.allow(ctx.address)) return fail('rate');
        let room;
        try {
          room = rooms.create();
        } catch (error) {
          if (error instanceof RoomError) return fail(error.code);
          throw error;
        }
        bind(ws, room, 'host');
        const joinUrl = `${ctx.base}/#j=${room.code}`;
        const qr = await QRCode.toDataURL(joinUrl, { errorCorrectionLevel: 'M', margin: 2, width: 640 });
        return send(ws, {
          t: 'room',
          token: room.tokens.host,
          joinUrl,
          qr,
          expiresAt: room.expiresAt,
          ice: config.iceServers,
          server: info,
        });
      }

      case 'join': {
        if (ctx.session) return fail('state');
        if (!pairings.allow(ctx.address)) return fail('rate');
        let room;
        try {
          room = rooms.join(msg.code);
        } catch (error) {
          if (error instanceof RoomError) return fail(error.code);
          throw error;
        }
        bind(ws, room, 'guest');
        send(ws, { t: 'joined', token: room.tokens.guest, ice: config.iceServers, peer: Boolean(room.conns.host), server: info });
        return send(room.conns.host, { t: 'peer', state: 'joined' });
      }

      case 'resume': {
        if (ctx.session) return fail('state');
        const found = rooms.auth(msg.token);
        if (!found) return fail('auth');
        const { room, role } = found;
        bind(ws, room, role);
        send(ws, {
          t: 'resumed',
          role,
          joined: room.joined,
          peer: Boolean(room.conns[other(role)]),
          ice: config.iceServers,
          server: info,
        });
        for (const queued of rooms.drain(room, role)) send(ws, queued);
        return send(room.conns[other(role)], { t: 'peer', state: 'online' });
      }

      case 'signal': {
        if (!ctx.session) return fail('auth');
        const { room, role } = ctx.session;
        if (!room.joined) return fail('state');
        const data = sanitizeSignal(msg.data);
        if (!data) return fail('bad_signal');
        const target = room.conns[other(role)];
        const out = { t: 'signal', data };
        if (target) return send(target, out);
        return rooms.enqueue(room, other(role), out);
      }

      case 'bye': {
        if (!ctx.session) return;
        return dropRoom(ctx.session.room, { t: 'peer', state: 'left' }, ws);
      }

      default:
        return fail('unknown');
    }
  }

  function onClose(ws) {
    const session = ws.ctx?.session;
    if (!session) return;
    ws.ctx.session = null;
    const { room, role } = session;
    if (rooms.detach(room, role, ws)) send(room.conns[other(role)], { t: 'peer', state: 'offline' });
  }

  const sweeper = setInterval(() => {
    for (const { room, reason } of rooms.sweep()) {
      for (const ws of Object.values(room.conns)) {
        if (!ws) continue;
        ws.ctx.session = null;
        send(ws, reason === 'expired' ? { t: 'expired' } : { t: 'peer', state: 'left' });
      }
    }
  }, config.sweepMs);
  sweeper.unref();

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);
  heartbeat.unref();

  return {
    server,
    rooms,
    listen: (port = config.port, host) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address().port));
      }),
    /** Обрывает все сокеты, не трогая комнаты: имитация сетевого сбоя для тестов. */
    dropSockets: () => {
      for (const ws of wss.clients) ws.terminate();
    },
    close: () =>
      new Promise((resolve) => {
        clearInterval(sweeper);
        clearInterval(heartbeat);
        for (const ws of wss.clients) ws.terminate();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
