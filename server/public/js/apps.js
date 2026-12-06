// Приложения панели: разбор того, что ввёл человек, и адреса плееров. Общий код экрана и пульта, без DOM.

export const APPS = {
  home: 'Главный экран',
  youtube: 'YouTube',
  twitch: 'Twitch',
  radio: 'Радио',
  video: 'Видео по ссылке',
  phone: 'Телефон',
};

export const STATIONS = [
  { id: 'record', name: 'Radio Record', url: 'https://radiorecord.hostingradio.ru/rr_main96.aacp' },
  { id: 'chill', name: 'Record Chill-Out', url: 'https://radiorecord.hostingradio.ru/chil96.aacp' },
  { id: 'europa', name: 'Европа Плюс', url: 'https://ep128.hostingradio.ru:8030/ep128' },
  { id: 'nashe', name: 'Наше Радио', url: 'https://nashe1.hostingradio.ru/nashe-128.mp3' },
  { id: 'dfm', name: 'DFM', url: 'https://dfm.hostingradio.ru/dfm96.aacp' },
  { id: 'rusradio', name: 'Русское Радио', url: 'https://rusradio.hostingradio.ru/rusradio96.aacp' },
  { id: 'maximum', name: 'Maximum', url: 'https://maximum.hostingradio.ru/maximum96.aacp' },
  { id: 'retro', name: 'Ретро FM', url: 'https://retro.hostingradio.ru:8043/retro256.mp3' },
  { id: 'paradise', name: 'Radio Paradise', url: 'https://stream.radioparadise.com/aac-128' },
  { id: 'fip', name: 'FIP', url: 'https://icecast.radiofrance.fr/fip-midfi.mp3' },
  { id: 'jazz', name: 'Jazz Radio', url: 'https://jazz-wr04.ice.infomaniak.ch/jazz-wr04-128.mp3' },
];

export const YOUTUBE_ORIGIN = 'https://www.youtube-nocookie.com';

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const YT_LIST = /^[A-Za-z0-9_-]{12,64}$/;
const YT_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'youtu.be']);

function toUrl(text) {
  const value = String(text ?? '').trim();
  if (!value || value.length > 2048 || /\s/.test(value)) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
}

/** Ссылка YouTube любого вида или голый идентификатор → { id } | { list } | null. */
export function parseYouTube(text) {
  const raw = String(text ?? '').trim();
  if (YT_ID.test(raw)) return { id: raw };
  const url = toUrl(raw);
  if (!url || !/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  if (!YT_HOSTS.has(host)) return null;

  let id = null;
  if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
  else if (url.pathname === '/watch') id = url.searchParams.get('v');
  else {
    const match = url.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/?#]+)/);
    if (match) id = match[1];
  }
  if (id && YT_ID.test(id)) return { id };
  const list = url.searchParams.get('list');
  if (list && YT_LIST.test(list)) return { list };
  return null;
}

export function youtubeEmbed(target, origin) {
  const params = new URLSearchParams({ autoplay: '1', playsinline: '1', rel: '0', enablejsapi: '1', origin });
  if (target.list) params.set('list', target.list);
  return `${YOUTUBE_ORIGIN}/embed/${target.id ?? 'videoseries'}?${params}`;
}

/** Имя канала или ссылка twitch.tv/имя → имя в нижнем регистре | null. */
export function parseTwitch(text) {
  let value = String(text ?? '').trim();
  const url = /[/.]/.test(value) ? toUrl(value) : null;
  if (url) {
    if (!/^(www\.|m\.)?twitch\.tv$/i.test(url.hostname)) return null;
    value = url.pathname.split('/').filter(Boolean)[0] ?? '';
  }
  value = value.replace(/^@/, '').toLowerCase();
  return /^[a-z0-9_]{3,25}$/.test(value) ? value : null;
}

export function twitchEmbed(channel, hostname) {
  return `https://player.twitch.tv/?${new URLSearchParams({ channel, parent: hostname, autoplay: 'true' })}`;
}

/** Прямая ссылка на видео или аудиопоток. Только https: страница сама открыта по https. */
export function parseMediaUrl(text) {
  const url = toUrl(text);
  return url && url.protocol === 'https:' && url.hostname.includes('.') ? url.href : null;
}

export const findStation = (id) => STATIONS.find((station) => station.id === id) ?? null;
