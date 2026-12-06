// WebSocket-канал к серверу сопряжения: переподключение, возобновление сессии по токену и очередь сигналов.

const PING_MS = 25_000;
const MAX_OUTBOX = 100;

export class Signaling {
  constructor() {
    this.handlers = new Map();
    this.token = null;
    this.ws = null;
    this.ready = false; // можно ли слать сигналы: сессия создана или возобновлена
    this.stopped = false;
    this.attempt = 0;
    this.outbox = [];
    this.pingTimer = null;
    this.retryTimer = null;

    const wake = () => {
      if (document.visibilityState === 'visible' && !this.stopped && !this.isOpen()) this.connect();
    };
    addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
  }

  on(type, handler) {
    this.handlers.set(type, handler);
    return this;
  }

  emit(type, message) {
    this.handlers.get(type)?.(message);
  }

  isOpen() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect() {
    clearTimeout(this.retryTimer);
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    this.stopped = false;

    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = (this.ws = new WebSocket(`${scheme}://${location.host}/ws`));

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.pingTimer = setInterval(() => this.raw({ t: 'ping' }), PING_MS);
      if (this.token) this.raw({ t: 'resume', token: this.token });
      else this.emit('open');
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.t === 'pong') return;
      if (message.t === 'error' && message.re === 'resume') {
        // Сервер перезапустился или сессия истекла: токен больше не действует.
        this.reset();
        this.emit('lost');
        return;
      }
      this.emit(message.t, message);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      clearInterval(this.pingTimer);
      this.ws = null;
      this.ready = false;
      if (this.stopped) return;
      this.emit('down');
      const delay = Math.min(8000, 500 * 2 ** this.attempt++);
      this.retryTimer = setTimeout(() => this.connect(), delay);
    };
  }

  /** Вызывается после сообщений room / joined / resumed. */
  begin(token) {
    if (token) this.token = token;
    this.ready = true;
    const pending = this.outbox;
    this.outbox = [];
    for (const data of pending) this.signal(data);
  }

  /** Забыть сессию (комната закрыта), оставив соединение с сервером. */
  reset() {
    this.token = null;
    this.ready = false;
    this.outbox = [];
  }

  raw(message) {
    if (this.isOpen()) this.ws.send(JSON.stringify(message));
  }

  signal(data) {
    if (this.ready && this.isOpen()) this.raw({ t: 'signal', data });
    else if (this.outbox.push(data) > MAX_OUTBOX) this.outbox.shift();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.ws?.close();
  }
}
