import { randomBytes } from 'node:crypto';

const secret = (bytes) => randomBytes(bytes).toString('base64url');

export const other = (role) => (role === 'host' ? 'guest' : 'host');

export class RoomError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * Комнаты сопряжения в памяти процесса. Комната — это пара «экран (host) + телефон (guest)».
 * Класс ничего не знает о сети: соединения — непрозрачные объекты, которые хранит вызывающий код.
 */
export class Rooms {
  constructor({
    now = Date.now,
    maxRooms = 200,
    pendingTtlMs = 600_000,
    graceMs = 90_000,
    maxSessionMs = 12 * 3_600_000,
    maxQueue = 64,
  } = {}) {
    Object.assign(this, { now, maxRooms, pendingTtlMs, graceMs, maxSessionMs, maxQueue });
    this.byCode = new Map();
    this.byToken = new Map();
  }

  get size() {
    return this.byCode.size;
  }

  create() {
    if (this.size >= this.maxRooms) {
      this.sweep();
      if (this.size >= this.maxRooms) throw new RoomError('capacity');
    }
    const now = this.now();
    const room = {
      code: secret(16),
      tokens: { host: secret(24), guest: null },
      joined: false,
      createdAt: now,
      expiresAt: now + this.pendingTtlMs,
      conns: { host: null, guest: null },
      queue: { host: [], guest: [] },
      emptySince: now,
    };
    this.byCode.set(room.code, room);
    this.byToken.set(room.tokens.host, { room, role: 'host' });
    return room;
  }

  /** Телефон занимает единственное гостевое место. Код одноразовый. */
  join(code) {
    const room = typeof code === 'string' ? this.byCode.get(code) : undefined;
    if (!room || (!room.joined && this.now() > room.expiresAt)) throw new RoomError('not_found');
    if (room.joined) throw new RoomError('taken');
    room.joined = true;
    room.tokens.guest = secret(24);
    this.byToken.set(room.tokens.guest, { room, role: 'guest' });
    return room;
  }

  auth(token) {
    return (typeof token === 'string' && this.byToken.get(token)) || null;
  }

  /** Возвращает прежнее соединение этой роли, если оно было. */
  attach(room, role, conn) {
    const previous = room.conns[role];
    room.conns[role] = conn;
    room.emptySince = null;
    return previous;
  }

  detach(room, role, conn) {
    if (room.conns[role] !== conn) return false;
    room.conns[role] = null;
    if (!room.conns.host && !room.conns.guest) room.emptySince = this.now();
    return true;
  }

  /** Сообщение для роли, которая сейчас не на связи. Очередь ограничена, старое вытесняется. */
  enqueue(room, role, message) {
    const queue = room.queue[role];
    queue.push(message);
    if (queue.length > this.maxQueue) queue.shift();
  }

  drain(room, role) {
    const queue = room.queue[role];
    room.queue[role] = [];
    return queue;
  }

  remove(room) {
    if (!this.byCode.delete(room.code)) return false;
    this.byToken.delete(room.tokens.host);
    if (room.tokens.guest) this.byToken.delete(room.tokens.guest);
    return true;
  }

  /** Удаляет отжившие комнаты и возвращает их вместе с причиной. */
  sweep() {
    const now = this.now();
    const removed = [];
    for (const room of this.byCode.values()) {
      let reason = null;
      if (!room.joined && now > room.expiresAt) reason = 'expired';
      else if (room.emptySince !== null && now - room.emptySince > this.graceMs) reason = 'abandoned';
      else if (now - room.createdAt > this.maxSessionMs) reason = 'max_age';
      if (reason) removed.push({ room, reason });
    }
    for (const { room } of removed) this.remove(room);
    return removed;
  }
}
