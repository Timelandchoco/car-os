import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STATIONS, findStation, parseMediaUrl, parseTwitch, parseYouTube, twitchEmbed, youtubeEmbed } from '../public/js/apps.js';
import { sanitizeSignal } from '../src/protocol.js';

test('YouTube: ссылки всех видов сводятся к идентификатору', () => {
  const id = 'dQw4w9WgXcQ';
  for (const text of [
    id,
    `https://www.youtube.com/watch?v=${id}&t=42s`,
    `https://youtu.be/${id}?si=abc`,
    `youtu.be/${id}`,
    `https://m.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}`,
    `https://www.youtube-nocookie.com/embed/${id}`,
    `  https://music.youtube.com/watch?v=${id}  `,
  ]) {
    assert.deepEqual(parseYouTube(text), { id }, text);
  }
  assert.deepEqual(parseYouTube('https://www.youtube.com/playlist?list=PL1234567890abcdef'), { list: 'PL1234567890abcdef' });
});

test('YouTube: чужие адреса и мусор отклоняются', () => {
  for (const text of ['', 'привет', 'https://example.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com.evil.io/watch?v=dQw4w9WgXcQ', 'javascript:alert(1)', 'https://youtu.be/short', 'a b']) {
    assert.equal(parseYouTube(text), null, text);
  }
});

test('YouTube: адрес плеера ведёт только на youtube-nocookie', () => {
  const url = new URL(youtubeEmbed({ id: 'dQw4w9WgXcQ' }, 'https://car.example'));
  assert.equal(url.origin, 'https://www.youtube-nocookie.com');
  assert.equal(url.pathname, '/embed/dQw4w9WgXcQ');
  assert.equal(url.searchParams.get('origin'), 'https://car.example');
  assert.equal(new URL(youtubeEmbed({ list: 'PL1234567890abcdef' }, 'https://car.example')).pathname, '/embed/videoseries');
});

test('Twitch: имя канала или ссылка', () => {
  assert.equal(parseTwitch('Some_Channel'), 'some_channel');
  assert.equal(parseTwitch('@some_channel'), 'some_channel');
  assert.equal(parseTwitch('https://www.twitch.tv/some_channel/videos'), 'some_channel');
  assert.equal(parseTwitch('twitch.tv/some_channel'), 'some_channel');
  for (const text of ['', 'ab', 'https://example.com/some_channel', 'имя', 'a&parent=evil']) assert.equal(parseTwitch(text), null, text);
  const url = new URL(twitchEmbed('some_channel', 'car.example'));
  assert.equal(url.origin, 'https://player.twitch.tv');
  assert.equal(url.searchParams.get('parent'), 'car.example');
});

test('видео по ссылке: только https', () => {
  assert.equal(parseMediaUrl('https://cdn.example.com/a.mp4'), 'https://cdn.example.com/a.mp4');
  assert.equal(parseMediaUrl('cdn.example.com/a.mp4'), 'https://cdn.example.com/a.mp4');
  for (const text of ['', 'http://cdn.example.com/a.mp4', 'javascript:alert(1)', 'data:video/mp4;base64,AAAA', 'file:///etc/passwd', 'https://localhost/a.mp4']) {
    assert.equal(parseMediaUrl(text), null, text);
  }
});

test('радиостанции: уникальные идентификаторы и https-адреса', () => {
  assert.equal(new Set(STATIONS.map((s) => s.id)).size, STATIONS.length);
  for (const station of STATIONS) {
    assert.match(station.id, /^[a-z]+$/);
    assert.equal(new URL(station.url).protocol, 'https:');
    assert.equal(findStation(station.id), station);
  }
  assert.equal(findStation('nope'), null);
});

test('команды пульта проходят белый список сервера', () => {
  assert.deepEqual(sanitizeSignal({ remote: { a: 'open', v: 'youtube https://youtu.be/dQw4w9WgXcQ', extra: 1 } }), {
    remote: { a: 'open', v: 'youtube https://youtu.be/dQw4w9WgXcQ' },
  });
  assert.deepEqual(sanitizeSignal({ remote: { a: 'toggle' } }), { remote: { a: 'toggle' } });
  for (const bad of [{ a: 'Open' }, { a: 'open', v: 5 }, { a: 'open', v: 'x'.repeat(2049) }, { a: '' }, { v: 'x' }, null, 'open']) {
    assert.equal(sanitizeSignal({ remote: bad }), null, JSON.stringify(bad));
  }
});
