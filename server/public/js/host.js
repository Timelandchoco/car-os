// Экран автомобиля: панель приложений, QR для телефона-пульта, плееры и приём видео с телефона.

import { APPS } from './apps.js';
import { Peer } from './peer.js';
import { createPlayer } from './player.js';
import { Signaling } from './signaling.js';
import { VideoStats, describe } from './stats.js';

const LINK_TIMEOUT_MS = 20_000;
const STATS_MS = 2000;
const BAR_IDLE_MS = 4000;

const STATUS = {
  connecting: 'Подключаемся к серверу…',
  pairing: 'Телефон не подключён',
  linking: 'Телефон найден, устанавливаем соединение…',
  ready: 'Телефон подключён',
  live: 'Идёт показ',
  recovering: 'Связь прервалась, восстанавливаем…',
};

export function startHost() {
  const $ = (id) => document.getElementById(id);
  const body = document.body;
  const stage = $('stage');
  const video = $('screen');
  const sig = new Signaling();
  const remote = new MediaStream();
  const codecParam = new URLSearchParams(location.search).get('codec');
  const preferCodec = codecParam === 'auto' ? null : codecParam || 'h264';

  let phase = 'connecting';
  let view = 'home'; // home | phone | youtube | twitch | radio | video
  let sentState = '';
  let ice = [];
  let serverInfo = null;
  let peer = null;
  let stats = null;
  let lastStats = null;
  let source = null;
  let serverDown = false;
  let peerOffline = false;
  let linkTimer = null;
  let barTimer = null;
  let retryTimer = null;

  body.dataset.role = 'host';
  $('host').hidden = false;

  // ---------- отображение ----------

  function render(hint = null) {
    body.dataset.phase = phase;
    body.dataset.view = view;
    const pairing = phase === 'connecting' || phase === 'pairing';
    $('home').hidden = view !== 'home';
    stage.hidden = view !== 'phone';
    $('app').hidden = view === 'home' || view === 'phone';
    $('link-qr').hidden = !pairing;
    $('link-on').hidden = pairing;

    let status = STATUS[phase];
    if (serverDown && phase !== 'live' && phase !== 'ready') status = 'Нет связи с сервером, переподключаемся…';
    else if (peerOffline && phase !== 'live' && phase !== 'ready') status = 'Телефон не на связи, ждём…';
    $('host-status').textContent = status;
    $('stage-status').textContent = phase === 'ready' ? 'Выберите на телефоне, что показать: камеру или тестовую картинку' : status;

    for (const id of ['host-hint', 'stage-hint']) {
      $(id).hidden = !hint;
      $(id).textContent = hint ?? '';
    }
    $('qr').hidden = phase !== 'pairing';
    $('qr-wait').hidden = phase === 'pairing';
  }

  function setPhase(next, hint) {
    phase = next;
    render(hint);
  }

  function armLinkTimer() {
    clearTimeout(linkTimer);
    linkTimer = setTimeout(() => {
      if (peer?.connected) return;
      render(
        serverInfo?.relay
          ? 'Соединение не устанавливается. Проверьте интернет на телефоне и в автомобиле.'
          : 'Пульт работает, но для показа с телефона нужно прямое соединение. Подключите автомобиль и телефон к одной сети — например, включите на телефоне режим модема и подключите автомобиль к его Wi-Fi.',
      );
    }, LINK_TIMEOUT_MS);
  }

  // ---------- WebRTC ----------

  function closePeer() {
    clearTimeout(linkTimer);
    peer?.close();
    peer = null;
    stats = null;
    lastStats = null;
    source = null;
    for (const track of remote.getTracks()) remote.removeTrack(track);
    video.srcObject = null;
    video.muted = true;
    $('btn-sound').hidden = true;
    $('stats').textContent = '';
    $('report').hidden = true;
  }

  function startPeer() {
    closePeer();
    peer = new Peer({
      iceServers: ice,
      polite: true,
      preferCodec,
      send: (data) => sig.signal(data),
      onState(state) {
        if (state === 'connected') {
          clearTimeout(linkTimer);
          setPhase(source ? 'live' : 'ready');
        } else if (state === 'disconnected' || state === 'failed') {
          setPhase('recovering');
          armLinkTimer();
        }
      },
      onTrack({ track }) {
        for (const old of remote.getTracks()) if (old.kind === track.kind) remote.removeTrack(old);
        remote.addTrack(track);
        if (video.srcObject !== remote) video.srcObject = remote;
        video.play().catch(() => {});
        if (track.kind === 'audio') {
          $('btn-sound').hidden = false;
          $('btn-sound').textContent = 'Включить звук';
        }
      },
      onChannel(channel) {
        channel.onmessage = (event) => {
          let message;
          try {
            message = JSON.parse(event.data);
          } catch {
            return;
          }
          if (!('source' in message)) return;
          source = message.source || null;
          if (source && view !== 'phone') setView('phone');
          if (peer?.connected) setPhase(source ? 'live' : 'ready');
          if (source) video.play().catch(() => {});
        };
      },
    });
    stats = new VideoStats(peer.pc);
    setPhase('linking');
    armLinkTimer();
  }

  setInterval(async () => {
    if (!peer?.connected || !stats || phase !== 'live') return;
    try {
      lastStats = await stats.sample();
      $('stats').textContent = describe(lastStats);
      if (!$('report').hidden) $('report').textContent = buildReport();
    } catch {
      /* соединение закрылось между проверкой и запросом */
    }
  }, STATS_MS);

  // ---------- панель и пульт ----------

  const player = createPlayer({ onChange: () => sendState() });
  const paired = () => phase !== 'connecting' && phase !== 'pairing';

  /** Сообщает телефону, что сейчас на экране. */
  function sendState(force = false) {
    if (!paired()) return;
    const state = JSON.stringify({
      app: view,
      title: view === 'phone' || view === 'home' ? '' : player.title,
      control: view !== 'home' && view !== 'phone' && player.canControl,
    });
    if (state === sentState && !force) return;
    sentState = state;
    sig.signal({ remote: { a: 'state', v: state } });
  }

  function setView(next, value) {
    if (!(next in APPS)) return 'Неизвестное приложение.';
    let error = null;
    if (next === 'phone' && !paired()) {
      next = 'home';
      error = 'Сначала подключите телефон: наведите его камеру на QR-код.';
    }
    const media = next !== 'home' && next !== 'phone';
    if (!media) player.close();
    if (document.fullscreenElement && next !== view) document.exitFullscreen?.();
    view = next;
    if (media) error = player.load(next, value);
    render(next === 'home' ? error : null);
    sendState();
    return error;
  }

  function onRemote({ a, v }) {
    if (a === 'open') {
      const [app, ...rest] = String(v ?? '').split(' ');
      const error = setView(app, rest.join(' '));
      if (error) sig.signal({ remote: { a: 'error', v: error } });
    } else if (a === 'hello') sendState(true);
    else player.command(a, v);
  }

  for (const tile of $('tiles').querySelectorAll('button')) tile.onclick = () => setView(tile.dataset.app);
  $('btn-home').onclick = $('app-home').onclick = () => setView('home');

  const tick = () => ($('clock').textContent = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }));
  tick();
  setInterval(tick, 10_000);

  // ---------- сопряжение ----------

  function newRoom() {
    clearTimeout(retryTimer);
    closePeer();
    sig.reset();
    peerOffline = false;
    sentState = '';
    if (view === 'phone') view = 'home';
    setPhase('connecting');
    sig.raw({ t: 'create' });
  }

  sig
    .on('open', () => {
      serverDown = false;
      sig.raw({ t: 'create' });
    })
    .on('room', (m) => {
      ice = m.ice;
      serverInfo = m.server;
      sig.begin(m.token);
      $('qr').src = m.qr;
      setPhase('pairing');
    })
    .on('resumed', (m) => {
      serverDown = false;
      peerOffline = m.joined && !m.peer;
      sig.begin();
      if (peer && !peer.connected) peer.restartIce();
      render();
    })
    .on('down', () => {
      serverDown = true;
      render();
    })
    .on('lost', newRoom)
    .on('expired', newRoom)
    .on('peer', (m) => {
      if (m.state === 'left') return newRoom();
      if (m.state === 'joined') {
        setPhase('linking');
        armLinkTimer();
        sendState(true);
        return;
      }
      peerOffline = m.state === 'offline';
      render();
    })
    .on('signal', ({ data }) => {
      if (data.remote) onRemote(data.remote);
      else if (data.hello) startPeer();
      else peer?.handle(data);
    })
    .on('error', (m) => {
      if (m.re !== 'create') return;
      setPhase('connecting', 'Сервер занят. Повторим через несколько секунд.');
      retryTimer = setTimeout(newRoom, 10_000);
    });

  // ---------- кнопки ----------

  $('btn-drop').onclick = $('btn-unlink').onclick = () => {
    sig.raw({ t: 'bye' });
    if (document.fullscreenElement) document.exitFullscreen?.();
    newRoom();
  };

  $('btn-full').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else (stage.requestFullscreen ?? stage.webkitRequestFullscreen)?.call(stage)?.catch?.(() => {});
  };

  $('btn-sound').onclick = () => {
    video.muted = !video.muted;
    $('btn-sound').textContent = video.muted ? 'Включить звук' : 'Выключить звук';
    video.play().catch(() => {});
  };

  function buildReport() {
    const { at, bytes, ...videoStats } = lastStats ?? {};
    return JSON.stringify(
      {
        app: serverInfo,
        phase,
        source,
        time: new Date().toISOString(),
        viewport: `${innerWidth}x${innerHeight}`,
        element: `${video.videoWidth}x${video.videoHeight}`,
        video: lastStats ? videoStats : null,
        userAgent: navigator.userAgent,
      },
      null,
      1,
    );
  }

  $('btn-report').onclick = () => {
    const box = $('report');
    box.hidden = !box.hidden;
    if (box.hidden) return;
    box.textContent = buildReport();
    navigator.clipboard?.writeText(box.textContent).catch(() => {});
  };

  const wakeBar = () => {
    stage.classList.remove('idle');
    clearTimeout(barTimer);
    barTimer = setTimeout(() => stage.classList.add('idle'), BAR_IDLE_MS);
  };
  for (const type of ['pointermove', 'pointerdown', 'keydown']) {
    stage.addEventListener(type, wakeBar);
  }
  wakeBar();

  render();
  sig.connect();
}
