// Плееры панели на экране автомобиля: YouTube, Twitch, радио и видео по ссылке.
// Управляются касанием на экране и командами пульта с телефона.

import { APPS, STATIONS, YOUTUBE_ORIGIN, findStation, parseMediaUrl, parseTwitch, parseYouTube, twitchEmbed, youtubeEmbed } from './apps.js';

const HELP = {
  youtube: 'Вставьте ссылку на видео или плейлист YouTube — здесь или с телефона',
  twitch: 'Введите имя канала Twitch — здесь или с телефона',
  video: 'Вставьте прямую ссылку на видео или поток (https) — здесь или с телефона',
  radio: 'Выберите станцию',
};
const BAD_INPUT = {
  youtube: 'Это не похоже на ссылку YouTube.',
  twitch: 'Это не похоже на имя канала Twitch.',
  video: 'Нужна прямая ссылка, начинающаяся с https://',
  radio: 'Такой станции нет.',
};

export function createPlayer({ onChange }) {
  const $ = (id) => document.getElementById(id);
  const section = $('app');
  const bodyEl = $('app-body');
  const input = $('app-input');

  let app = null; // youtube | twitch | radio | video
  let title = '';
  let media = null; // <video> или <audio>
  let frame = null; // <iframe>
  let yt = null; // { state, time, heard, timer }

  for (const station of STATIONS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = station.name;
    button.dataset.station = station.id;
    button.onclick = () => load('radio', station.id);
    $('stations').append(button);
  }

  function clear() {
    clearInterval(yt?.timer);
    yt = null;
    if (media) {
      media.onerror = null;
      media.pause();
      media.removeAttribute('src');
      media.load();
    }
    media = frame = null;
    bodyEl.replaceChildren();
    $('app-unmute').hidden = true;
  }

  function render(error = null) {
    const playing = Boolean(media || frame);
    section.dataset.app = app ?? '';
    section.classList.toggle('playing', playing);
    $('app-empty').hidden = playing;
    $('app-title').textContent = APPS[app] ?? '';
    $('app-help').textContent = HELP[app] ?? '';
    $('app-entry').hidden = app === 'radio';
    $('stations').hidden = app !== 'radio';
    $('app-error').hidden = !error;
    $('app-error').textContent = error ?? '';
    $('app-now').textContent = playing ? title : '';
    $('app-change').hidden = !playing;
    $('app-full').hidden = !playing || app === 'radio';
    for (const button of $('stations').children) button.classList.toggle('active', playing && button.textContent === title);
    onChange();
  }

  function fail(message) {
    clear();
    title = '';
    render(message);
    return message;
  }

  /** Автозапуск со звуком браузер разрешает только после касания страницы — тогда просим коснуться. */
  function start() {
    media
      ?.play()
      .then(() => ($('app-unmute').hidden = true))
      .catch((error) => {
        if (error?.name === 'NotAllowedError' && media) $('app-unmute').hidden = false;
      });
  }

  function mountFrame(src, label) {
    frame = document.createElement('iframe');
    frame.title = label;
    frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
    frame.allowFullscreen = true;
    // Плеер YouTube отказывается работать без адреса страницы-хозяина, а у приложения по умолчанию no-referrer.
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.src = src;
    bodyEl.append(frame);
  }

  function mountMedia(tag, src) {
    media = document.createElement(tag);
    media.controls = tag === 'video';
    media.playsInline = true;
    media.autoplay = true;
    media.src = src;
    const mine = media;
    media.onerror = () => {
      if (media !== mine) return;
      fail(
        app === 'radio'
          ? 'Станция сейчас не отвечает. Выберите другую.'
          : 'Браузер не смог воспроизвести эту ссылку. Подходят прямые ссылки на файлы MP4 и WebM.',
      );
    };
    bodyEl.append(media);
    start();
  }

  function youtubeSend(func, args = []) {
    frame?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), YOUTUBE_ORIGIN);
  }

  addEventListener('message', (event) => {
    if (!yt || event.origin !== YOUTUBE_ORIGIN || event.source !== frame?.contentWindow) return;
    let data;
    try {
      data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
    } catch {
      return;
    }
    yt.heard = true;
    const info = data?.info;
    if (!info || typeof info !== 'object') return;
    if (Number.isFinite(info.playerState)) yt.state = info.playerState;
    if (Number.isFinite(info.currentTime)) yt.time = info.currentTime;
    const name = info.videoData?.title;
    if (typeof name === 'string' && name && name !== title) {
      title = name.slice(0, 120);
      render();
    }
  });

  /** Открывает приложение. Без значения — экран выбора; со значением — сразу воспроизведение. */
  function load(nextApp, value) {
    if (!(nextApp in HELP)) return 'Неизвестное приложение.';
    app = nextApp;
    const text = String(value ?? '').trim();
    if (!text) {
      clear();
      title = '';
      render();
      return null;
    }

    if (app === 'youtube') {
      const target = parseYouTube(text);
      if (!target) return fail(BAD_INPUT.youtube);
      clear();
      title = 'YouTube';
      mountFrame(youtubeEmbed(target, location.origin), 'YouTube');
      const state = (yt = { state: 1, time: 0, heard: false, timer: 0 });
      let tries = 0;
      // Плеер начинает сообщать время и состояние только после просьбы; повторяем, пока он не загрузится.
      state.timer = setInterval(() => {
        if (state.heard || ++tries > 40) return clearInterval(state.timer);
        frame?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 'caros', channel: 'widget' }), YOUTUBE_ORIGIN);
      }, 500);
    } else if (app === 'twitch') {
      const channel = parseTwitch(text);
      if (!channel) return fail(BAD_INPUT.twitch);
      clear();
      title = `Twitch: ${channel}`;
      mountFrame(twitchEmbed(channel, location.hostname), 'Twitch');
    } else if (app === 'radio') {
      const station = findStation(text);
      if (!station) return fail(BAD_INPUT.radio);
      clear();
      title = station.name;
      mountMedia('audio', station.url);
      const name = document.createElement('p');
      name.className = 'radio-name';
      name.textContent = station.name;
      bodyEl.append(name);
    } else {
      const url = parseMediaUrl(text);
      if (!url) return fail(BAD_INPUT.video);
      clear();
      title = new URL(url).hostname;
      mountMedia('video', url);
    }
    render();
    return null;
  }

  function command(action, value) {
    if (action === 'toggle') {
      if (media) media.paused ? start() : media.pause();
      else if (yt) {
        const playing = yt.state === 1 || yt.state === 3;
        youtubeSend(playing ? 'pauseVideo' : 'playVideo');
        yt.state = playing ? 2 : 1;
      }
    } else if (action === 'seek') {
      const delta = Number(value);
      if (!Number.isFinite(delta) || Math.abs(delta) > 600) return;
      if (media && Number.isFinite(media.duration)) media.currentTime = Math.max(0, media.currentTime + delta);
      else if (yt?.heard) {
        yt.time = Math.max(0, yt.time + delta);
        youtubeSend('seekTo', [yt.time, true]);
      }
    }
  }

  const submit = () => load(app, input.value) ?? (input.value = '');
  $('app-go').onclick = submit;
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit();
  });
  $('app-change').onclick = () => load(app);
  $('app-unmute').onclick = start;
  $('app-full').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else (section.requestFullscreen ?? section.webkitRequestFullscreen)?.call(section)?.catch?.(() => {});
  };

  return {
    load,
    command,
    close() {
      clear();
      app = null;
      title = '';
      if (document.fullscreenElement === section) document.exitFullscreen?.();
    },
    get app() {
      return app;
    },
    get title() {
      return media || frame ? title : '';
    },
    get canControl() {
      return Boolean(media || yt);
    },
  };
}
