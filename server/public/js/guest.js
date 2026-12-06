// Телефон: присоединяется по коду из QR, работает пультом панели и передаёт видео на экран автомобиля.

import { APPS, STATIONS, parseMediaUrl, parseTwitch, parseYouTube } from './apps.js';
import { Peer } from './peer.js';
import { Signaling } from './signaling.js';
import { canShareScreen, canUseCamera, explainMediaError, openCamera, openPattern, openScreen, tuneSender } from './sources.js';

export const SESSION_KEY = 'caros.guest';
const LINK_TIMEOUT_MS = 20_000;
const SOURCE_NAME = { camera: 'камера', screen: 'экран устройства', pattern: 'тестовая картинка' };

const store = {
  get: () => {
    try {
      return sessionStorage.getItem(SESSION_KEY);
    } catch {
      return null;
    }
  },
  set: (value) => {
    try {
      if (value) sessionStorage.setItem(SESSION_KEY, value);
      else sessionStorage.removeItem(SESSION_KEY);
    } catch {
      /* приватный режим: просто не переживём перезагрузку страницы */
    }
  },
};

export const hasSavedSession = () => Boolean(store.get());

export function startGuest(code) {
  const $ = (id) => document.getElementById(id);
  const body = document.body;
  const preview = $('preview');
  const sig = new Signaling();

  let phase = 'joining';
  let ice = [];
  let relay = false;
  let peer = null;
  let channel = null;
  let current = null; // { kind, stream, stop }
  let videoSender = null;
  let audioSender = null;
  let facing = 'environment';
  let request = 0;
  let endMessage = '';
  let serverDown = false;
  let hostOffline = false;
  let wakeLock = null;
  let linkTimer = null;
  let screen = { app: 'home', title: '', control: false }; // что сейчас на экране автомобиля
  let remoteError = null;

  body.dataset.role = 'guest';
  $('guest').hidden = false;
  $('src-screen').hidden = !canShareScreen();
  $('src-camera').hidden = !canUseCamera();

  if (code) store.set(null);
  else sig.token = store.get();

  // ---------- отображение ----------

  function render(hint = null) {
    body.dataset.phase = phase;
    body.dataset.source = current?.kind ?? '';
    const active = phase !== 'joining' && phase !== 'ended';

    let status;
    if (phase === 'ended') status = endMessage;
    else if (serverDown && !peer?.connected) status = 'Нет связи с сервером, переподключаемся…';
    else if (hostOffline && !peer?.connected) status = 'Экран автомобиля не на связи, ждём…';
    else {
      status = {
        joining: 'Подключаемся к экрану…',
        linking: 'Пульт подключён',
        ready: 'Пульт подключён',
        live: `Идёт показ: ${SOURCE_NAME[current?.kind] ?? ''}`,
        recovering: 'Связь прервалась, восстанавливаем…',
      }[phase];
    }
    $('guest-status').textContent = status;
    $('guest-hint').hidden = !hint;
    $('guest-hint').textContent = hint ?? '';

    $('remote').hidden = !active;
    $('now-title').textContent = screen.title || APPS[screen.app] || APPS.home;
    for (const id of ['rc-toggle', 'rc-back', 'rc-fwd']) $(id).disabled = !screen.control;
    $('rc-home').disabled = screen.app === 'home';
    $('remote-error').hidden = !remoteError;
    $('remote-error').textContent = remoteError ?? '';
    for (const chip of $('rc-stations').children) chip.classList.toggle('active', screen.app === 'radio' && chip.textContent === screen.title);
    $('sources').hidden = !active;
    $('live').hidden = !active || !current;
    $('btn-end').hidden = !active;
    $('btn-flip').hidden = current?.kind !== 'camera';
    for (const button of $('sources').querySelectorAll('button')) {
      button.classList.toggle('active', button.dataset.source === current?.kind);
    }
  }

  function syncPhase(hint) {
    if (phase === 'ended' || phase === 'joining') return render(hint);
    if (peer?.connected) phase = current ? 'live' : 'ready';
    else if (phase !== 'recovering') phase = 'linking';
    render(hint);
  }

  function armLinkTimer() {
    clearTimeout(linkTimer);
    linkTimer = setTimeout(() => {
      if (peer?.connected || phase === 'ended') return;
      render(
        relay
          ? 'Соединение не устанавливается. Проверьте интернет на телефоне и в автомобиле.'
          : 'Пульт работает, но для показа камеры нужно прямое соединение. Включите на телефоне режим модема и подключите автомобиль к его Wi-Fi либо подключите оба устройства к одной сети.',
      );
    }, LINK_TIMEOUT_MS);
  }

  // ---------- WebRTC ----------

  function announce() {
    if (channel?.readyState === 'open') channel.send(JSON.stringify({ source: current?.kind ?? null }));
  }

  function startPeer() {
    peer?.close();
    videoSender = audioSender = null;
    peer = new Peer({
      iceServers: ice,
      polite: false,
      send: (data) => sig.signal(data),
      onState(state) {
        if (state === 'connected') {
          clearTimeout(linkTimer);
          tuneSender(videoSender);
          announce();
          syncPhase();
        } else if (state === 'disconnected' || state === 'failed') {
          phase = 'recovering';
          render();
          armLinkTimer();
        }
      },
    });
    // «hello» уходит раньше предложения: экран по нему сбрасывает прежнее соединение.
    sig.signal({ hello: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}` });
    channel = peer.pc.createDataChannel('ctl');
    channel.onopen = announce;
    phase = 'linking';
    armLinkTimer();
    if (current) attach().catch((error) => console.warn('attach failed', error));
    render();
  }

  async function attach() {
    const pc = peer.pc;
    const [video] = current.stream.getVideoTracks();
    const [audio] = current.stream.getAudioTracks();

    if (videoSender) await videoSender.replaceTrack(video);
    else videoSender = pc.addTrack(video, current.stream);

    if (audio) {
      if (audioSender) await audioSender.replaceTrack(audio);
      else audioSender = pc.addTrack(audio, current.stream);
    } else if (audioSender) {
      await audioSender.replaceTrack(null);
    }
    await tuneSender(videoSender);
    announce();
  }

  // ---------- источники ----------

  function release() {
    current?.stop();
    current = null;
    preview.srcObject = null;
    wakeLock?.release?.().catch(() => {});
    wakeLock = null;
  }

  async function keepAwake() {
    if (!current || wakeLock || document.visibilityState !== 'visible') return;
    try {
      wakeLock = await navigator.wakeLock?.request('screen');
      wakeLock?.addEventListener('release', () => (wakeLock = null));
    } catch {
      /* нет поддержки или отказ — не критично */
    }
  }
  document.addEventListener('visibilitychange', keepAwake);

  async function stopSource() {
    request += 1; // отменяет источник, который ещё открывается
    release();
    await videoSender?.replaceTrack(null).catch(() => {});
    await audioSender?.replaceTrack(null).catch(() => {});
    announce();
    syncPhase();
  }

  // Кнопки не блокируются на время запроса разрешения: побеждает последний выбор,
  // а источник, открывшийся с опозданием, сразу закрывается.
  async function choose(kind) {
    if (!peer || phase === 'ended') return;
    const mine = ++request;
    let hint = null;
    try {
      // iOS держит только один захват камеры, поэтому прежнюю отпускаем заранее.
      if (kind === 'camera' && current?.kind === 'camera') release();
      const next = kind === 'camera' ? await openCamera(facing) : kind === 'screen' ? await openScreen() : openPattern();
      if (mine !== request || phase === 'ended') return next.stop();
      release();
      current = { kind, ...next };
      for (const track of next.stream.getTracks()) {
        track.onended = () => {
          if (current?.stream === next.stream) stopSource();
        };
      }
      preview.srcObject = next.stream;
      preview.play().catch(() => {});
      await attach();
      keepAwake();
    } catch (error) {
      if (mine !== request) return;
      console.warn('source failed', error);
      hint = explainMediaError(error, kind);
      if (current && !current.stream.active) release();
      announce();
    }
    if (mine === request) syncPhase(hint);
  }

  function end(message) {
    if (phase === 'ended') return;
    clearTimeout(linkTimer);
    release();
    peer?.close();
    peer = null;
    store.set(null);
    sig.reset();
    sig.stop();
    endMessage = message;
    phase = 'ended';
    render();
  }

  // ---------- сопряжение ----------

  sig
    .on('open', () => {
      serverDown = false;
      if (code) sig.raw({ t: 'join', code });
      else end('Сеанс завершён. Отсканируйте QR-код на экране автомобиля.');
    })
    .on('joined', (m) => {
      ice = m.ice;
      relay = m.server.relay;
      hostOffline = !m.peer;
      store.set(m.token);
      sig.begin(m.token);
      startPeer();
      sig.signal({ remote: { a: 'hello' } });
    })
    .on('resumed', (m) => {
      ice = m.ice;
      relay = m.server.relay;
      serverDown = false;
      hostOffline = !m.peer;
      sig.begin();
      if (!peer) startPeer();
      else if (!peer.connected) peer.restartIce();
      sig.signal({ remote: { a: 'hello' } });
      render();
    })
    .on('down', () => {
      serverDown = true;
      render();
    })
    .on('lost', () => end('Сеанс завершён. Чтобы подключиться снова, отсканируйте новый QR-код на экране автомобиля.'))
    .on('peer', (m) => {
      if (m.state === 'left') return end('Экран автомобиля завершил сеанс. Для нового подключения отсканируйте QR-код ещё раз.');
      hostOffline = m.state === 'offline';
      render();
    })
    .on('signal', ({ data }) => {
      if (!data.remote) return peer?.handle(data);
      const { a, v } = data.remote;
      if (a === 'error') remoteError = String(v ?? '');
      else if (a === 'state') {
        try {
          const next = JSON.parse(v);
          screen = { app: String(next.app), title: String(next.title ?? ''), control: next.control === true };
        } catch {
          return;
        }
      } else return;
      render();
    })
    .on('error', (m) => {
      if (m.re !== 'join') return;
      end(
        m.code === 'taken'
          ? 'Этот QR-код уже использован другим устройством. Обновите QR на экране автомобиля и отсканируйте его снова.'
          : m.code === 'rate'
            ? 'Слишком много попыток. Подождите минуту и отсканируйте QR-код снова.'
            : 'QR-код устарел. Отсканируйте новый с экрана автомобиля.',
      );
    });

  // ---------- пульт ----------

  function remote(a, v) {
    remoteError = null;
    sig.signal({ remote: v === undefined ? { a } : { a, v } });
    render();
  }

  const CHECK = {
    youtube: [parseYouTube, 'Это не похоже на ссылку YouTube.'],
    twitch: [parseTwitch, 'Это не похоже на имя канала Twitch.'],
    video: [parseMediaUrl, 'Нужна прямая ссылка, начинающаяся с https://'],
  };

  function sendEntry(app) {
    const input = $(`in-${app}`);
    const value = input.value.trim();
    const [parse, message] = CHECK[app];
    if (!parse(value)) {
      remoteError = value ? message : 'Сначала вставьте ссылку.';
      return render();
    }
    // Тот, кто показывает что-то другое, камеру на экран больше не ведёт.
    if (current) stopSource();
    remote('open', `${app} ${value}`);
    input.value = '';
    input.blur();
  }

  for (const button of $('remote').querySelectorAll('[data-send]')) {
    const app = button.dataset.send;
    button.onclick = () => sendEntry(app);
    $(`in-${app}`).addEventListener('keydown', (event) => {
      if (event.key === 'Enter') sendEntry(app);
    });
  }
  for (const button of $('remote').querySelectorAll('[data-remote]')) {
    button.onclick = () => remote(button.dataset.remote, button.dataset.value);
  }
  for (const station of STATIONS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.textContent = station.name;
    chip.onclick = () => {
      if (current) stopSource();
      remote('open', `radio ${station.id}`);
    };
    $('rc-stations').append(chip);
  }

  // ---------- кнопки ----------

  for (const button of $('sources').querySelectorAll('button')) {
    button.onclick = () => choose(button.dataset.source);
  }
  $('btn-stop').onclick = () => stopSource();
  $('btn-flip').onclick = () => {
    facing = facing === 'environment' ? 'user' : 'environment';
    choose('camera');
  };
  $('btn-end').onclick = () => {
    sig.raw({ t: 'bye' });
    end('Сеанс завершён. Чтобы подключиться снова, отсканируйте новый QR-код на экране автомобиля.');
  };

  render();
  sig.connect();
}
