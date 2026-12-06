import { once } from 'node:events';
import WebSocket from 'ws';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/server.js';

export async function startServer(env = {}, options = {}) {
  const config = loadConfig({ STUN_URLS: '', SWEEP_MS: '50', ...env });
  const app = createApp(config, options);
  const port = await app.listen(0, '127.0.0.1');
  return { app, port, origin: `http://127.0.0.1:${port}`, close: () => app.close() };
}

/** WebSocket-клиент с очередью входящих сообщений. */
export async function connect(origin, { originHeader = origin } = {}) {
  const ws = new WebSocket(origin.replace('http', 'ws') + '/ws', { headers: originHeader ? { Origin: originHeader } : {} });
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else inbox.push(message);
  });
  await once(ws, 'open');
  return {
    ws,
    send: (message) => ws.send(typeof message === 'string' ? message : JSON.stringify(message)),
    next: (timeoutMs = 2000) =>
      inbox.length
        ? Promise.resolve(inbox.shift())
        : new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('нет ответа от сервера')), timeoutMs);
            waiters.push((message) => {
              clearTimeout(timer);
              resolve(message);
            });
          }),
    async ask(message) {
      this.send(message);
      return this.next();
    },
    quiet: (ms = 150) => new Promise((resolve) => setTimeout(() => resolve(inbox.length === 0), ms)),
    close: () => ws.close(),
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
