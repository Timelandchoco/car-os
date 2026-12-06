// Сквозные проверки в двух изолированных контекстах Chromium: «экран автомобиля» и «телефон».
// Здесь нет NAT, Safari и настоящей Tesla — только логика приложения и реальная передача видеокадров.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import jsQR from 'jsqr';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { sleep, startServer } from '../helpers.js';

let srv;
let browser;
const contexts = [];

before(async () => {
  srv = await startServer({ GRACE_MS: '60000' });
  browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
});
after(async () => {
  await browser?.close();
  await srv?.close();
});

async function waitFor(check, message, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(150);
  }
  assert.fail(`не дождались: ${message}`);
}

// Во время перезагрузки страницы контекст исчезает — это «ещё не готово», а не ошибка.
const phase = (page) => page.evaluate(() => document.body.dataset.phase).catch(() => null);
const untilPhase = (page, wanted, who) => waitFor(async () => (await phase(page)) === wanted, `${who}: фаза ${wanted}`);
const frame = (page) =>
  page.evaluate(() => {
    const v = document.getElementById('screen');
    return { w: v.videoWidth, h: v.videoHeight, t: v.currentTime, muted: v.muted };
  });

/** Видео действительно идёт: размер известен и время воспроизведения растёт. */
async function untilPlaying(page, size) {
  return waitFor(async () => {
    const a = await frame(page);
    await sleep(400);
    const b = await frame(page);
    const sizeOk = size ? b.w === size[0] && b.h === size[1] : b.w > 0;
    return sizeOk && b.t > a.t ? b : null;
  }, `видео на экране${size ? ` ${size.join('×')}` : ''}`);
}

async function openHost() {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  contexts.push(context);
  const page = await context.newPage();
  page.on('pageerror', (error) => assert.fail(`ошибка на экране: ${error.message}`));
  await page.goto(srv.origin);
  await untilPhase(page, 'pairing', 'экран');
  return page;
}

/** Читает ссылку так же, как камера телефона: декодирует показанный QR. */
async function scan(hostPage) {
  const src = await hostPage.getAttribute('#qr', 'src');
  const png = PNG.sync.read(Buffer.from(src.split(',')[1], 'base64'));
  const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  assert.ok(decoded, 'QR на экране читается');
  return decoded.data;
}

async function openGuest(url) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  contexts.push(context);
  const page = await context.newPage();
  page.on('pageerror', (error) => assert.fail(`ошибка на телефоне: ${error.message}`));
  await page.goto(url);
  return page;
}

async function pairUp() {
  const host = await openHost();
  const joinUrl = await scan(host);
  const guest = await openGuest(joinUrl);
  await untilPhase(guest, 'ready', 'телефон');
  await untilPhase(host, 'ready', 'экран');
  return { host, guest, joinUrl };
}

test('QR → телефон → тестовая картинка 1280×720 на экране', async () => {
  const host = await openHost();
  assert.equal(await host.isVisible('#qr'), true);
  const joinUrl = await scan(host);
  assert.match(joinUrl, new RegExp(`^${srv.origin}/#j=[A-Za-z0-9_-]{22}$`));

  const guest = await openGuest(joinUrl);
  await untilPhase(guest, 'ready', 'телефон');
  assert.equal(new URL(guest.url()).hash, '', 'код убран из адресной строки');
  await untilPhase(host, 'ready', 'экран');
  assert.equal(await host.isVisible('#qr'), false, 'после подключения QR скрыт');
  assert.equal(await host.isVisible('#src-camera'), false);

  await guest.click('#src-pattern');
  await untilPhase(guest, 'live', 'телефон');
  await untilPhase(host, 'live', 'экран');
  const playing = await untilPlaying(host, [1280, 720]);
  assert.equal(playing.muted, true, 'автозапуск без жеста возможен только без звука');

  const stats = await waitFor(() => host.textContent('#stats'), 'строка статистики');
  assert.match(stats, /1280×720/);
  assert.match(stats, /напрямую/);

  await host.click('#btn-report');
  const report = JSON.parse(await host.textContent('#report'));
  assert.equal(report.source, 'pattern');
  assert.equal(report.app.version, '1.1.0');
  assert.ok(report.video.framesDecoded > 0);
  const { userAgent, ...rest } = report;
  assert.ok(userAgent);
  assert.doesNotMatch(JSON.stringify(rest), /\d+\.\d+\.\d+\.\d+|\.local|candidate:|a=fingerprint/, 'в отчёте нет адресов и SDP');
});

test('смена источника без переподключения и остановка показа', async () => {
  const { host, guest } = await pairUp();
  await guest.click('#src-pattern');
  await untilPlaying(host, [1280, 720]);

  await guest.click('#src-camera');
  await waitFor(async () => (await guest.evaluate(() => document.body.dataset.source)) === 'camera', 'телефон переключился на камеру');
  await untilPlaying(host);
  assert.equal(await guest.isVisible('#btn-flip'), true);
  await guest.click('#btn-flip');
  await untilPlaying(host);
  assert.equal(await phase(host), 'live');

  await guest.click('#btn-stop');
  await untilPhase(host, 'ready', 'экран');
  await untilPhase(guest, 'ready', 'телефон');
  assert.equal(await host.isVisible('#stage-wait'), true, 'застывший кадр закрыт заставкой');

  await guest.click('#src-pattern');
  await untilPlaying(host, [1280, 720]);
});

test('обрыв связи с сервером не прерывает видео, сессия возобновляется', async () => {
  const { host, guest } = await pairUp();
  await guest.click('#src-pattern');
  await untilPlaying(host, [1280, 720]);

  const room = [...srv.app.rooms.byCode.values()].at(-1);
  srv.app.dropSockets();
  await waitFor(() => !room.conns.host && !room.conns.guest, 'сокеты оборваны');
  await untilPlaying(host, [1280, 720]);
  await waitFor(() => room.conns.host && room.conns.guest, 'обе стороны вернулись в ту же комнату');
  assert.equal(await phase(host), 'live');
  assert.equal(await phase(guest), 'live');

  // После возврата сигналинг снова рабочий: новая дорожка требует пересогласования через сервер.
  await guest.click('#src-camera');
  await untilPlaying(host);
});

test('перезагрузка страницы телефона: тот же сеанс, новый показ', async () => {
  const { host, guest } = await pairUp();
  await guest.click('#src-pattern');
  await untilPlaying(host, [1280, 720]);

  await guest.reload();
  await untilPhase(guest, 'ready', 'телефон после перезагрузки');
  await untilPhase(host, 'ready', 'экран');
  await guest.click('#src-pattern');
  await untilPlaying(host, [1280, 720]);
});

test('завершение с телефона: новый QR, старая ссылка мертва, второй полный сеанс', async () => {
  const { host, guest, joinUrl } = await pairUp();
  await guest.click('#src-pattern');
  await untilPlaying(host, [1280, 720]);

  await guest.click('#btn-end');
  await untilPhase(guest, 'ended', 'телефон');
  await untilPhase(host, 'pairing', 'экран');
  const nextUrl = await scan(host);
  assert.notEqual(nextUrl, joinUrl);

  const stale = await openGuest(joinUrl);
  await untilPhase(stale, 'ended', 'телефон со старой ссылкой');
  assert.match(await stale.textContent('#guest-status'), /устарел/);
  assert.equal(await phase(host), 'pairing');

  const second = await openGuest(nextUrl);
  await untilPhase(second, 'ready', 'второй телефон');
  await second.click('#src-pattern');
  await untilPlaying(host, [1280, 720]);
});

test('новый QR, открытый в той же вкладке телефона, начинает новый сеанс', async () => {
  const { host, guest } = await pairUp();
  await guest.click('#btn-end');
  await untilPhase(guest, 'ended', 'телефон');
  await untilPhase(host, 'pairing', 'экран');
  const nextUrl = await scan(host);
  // Камера телефона открывает ссылку в уже загруженной вкладке: меняется только #-часть адреса.
  await guest.evaluate((url) => (location.href = url), nextUrl);
  await untilPhase(guest, 'ready', 'телефон после нового QR');
  await guest.click('#src-pattern');
  await untilPlaying(host, [1280, 720]);
});

test('отключение с экрана завершает сеанс на телефоне', async () => {
  const { host, guest } = await pairUp();
  await guest.click('#src-camera');
  await untilPlaying(host);
  await host.click('#btn-drop');
  await untilPhase(guest, 'ended', 'телефон');
  await untilPhase(host, 'pairing', 'экран');
  assert.equal(await guest.isVisible('#sources'), false);
  const cameraLive = await guest.evaluate(() => Boolean(document.getElementById('preview').srcObject));
  assert.equal(cameraLive, false, 'камера отпущена');
});

test('QR одноразовый: второе устройство получает отказ, первое продолжает работать', async () => {
  const { host, guest, joinUrl } = await pairUp();
  const intruder = await openGuest(joinUrl);
  await untilPhase(intruder, 'ended', 'второе устройство');
  assert.match(await intruder.textContent('#guest-status'), /уже использован/);
  await guest.click('#src-pattern');
  await untilPlaying(host, [1280, 720]);
});

test('закрытие вкладки телефона: экран ждёт, затем возвращается к QR', async () => {
  const fast = await startServer({ GRACE_MS: '60000' });
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  try {
    const host = await context.newPage();
    await host.goto(fast.origin);
    await untilPhase(host, 'pairing', 'экран');
    const guestContext = await browser.newContext();
    const guest = await guestContext.newPage();
    await guest.goto(await scan(host));
    await untilPhase(host, 'ready', 'экран');
    await guest.click('#src-pattern');
    await untilPlaying(host, [1280, 720]);

    await guestContext.close();
    await untilPhase(host, 'recovering', 'экран заметил потерю телефона');
    await host.click('#btn-drop');
    await untilPhase(host, 'pairing', 'экран');
  } finally {
    await context.close();
    await fast.close();
  }
});

const view = (page) => page.evaluate(() => document.body.dataset.view);
const untilView = (page, wanted) => waitFor(async () => (await view(page)) === wanted, `экран: раздел ${wanted}`);
const YT = 'dQw4w9WgXcQ';

test('панель без телефона: плитка, ссылка с экрана, возврат домой', async () => {
  const host = await openHost();
  assert.equal(await view(host), 'home');
  assert.equal(await host.locator('#tiles button').count(), 5);

  await host.click('[data-app="phone"]');
  assert.equal(await view(host), 'home', 'без телефона раздел «Телефон» не открывается');
  assert.match(await host.textContent('#host-hint'), /QR/);

  await host.click('[data-app="youtube"]');
  await untilView(host, 'youtube');
  await host.fill('#app-input', 'что-то не то');
  await host.click('#app-go');
  assert.match(await host.textContent('#app-error'), /не похоже/);
  assert.equal(await host.locator('#app-body iframe').count(), 0);

  await host.fill('#app-input', `https://youtu.be/${YT}`);
  await host.press('#app-input', 'Enter');
  const src = await waitFor(() => host.getAttribute('#app-body iframe', 'src').catch(() => null), 'плеер YouTube');
  assert.match(src, new RegExp(`^https://www\\.youtube-nocookie\\.com/embed/${YT}\\?`));

  await host.click('#app-home');
  await untilView(host, 'home');
  assert.equal(await host.locator('#app-body iframe').count(), 0, 'плеер выгружен');
  assert.equal(await phase(host), 'pairing', 'QR остался на месте');
});

test('пульт: телефон открывает YouTube и радио, управляет и возвращает домой', async () => {
  const { host, guest } = await pairUp();
  assert.equal(await view(host), 'home', 'после подключения телефона панель остаётся на месте');
  assert.equal(await guest.isDisabled('#rc-toggle'), true);

  await guest.fill('#in-youtube', 'не ссылка');
  await guest.click('[data-send="youtube"]');
  assert.match(await guest.textContent('#remote-error'), /не похоже/);
  assert.equal(await view(host), 'home');

  await guest.fill('#in-youtube', `https://www.youtube.com/watch?v=${YT}`);
  await guest.click('[data-send="youtube"]');
  await untilView(host, 'youtube');
  assert.match(await host.getAttribute('#app-body iframe', 'src'), new RegExp(`/embed/${YT}\\?`));
  await waitFor(async () => (await guest.textContent('#now-title')).includes('YouTube'), 'телефон узнал, что на экране YouTube');

  await guest.click('#rc-stations button >> nth=0');
  await untilView(host, 'radio');
  assert.equal(await host.locator('#app-body iframe').count(), 0);
  assert.match(await host.getAttribute('#app-body audio', 'src'), /^https:\/\//);
  const station = await host.textContent('.radio-name');
  await waitFor(async () => (await guest.textContent('#now-title')) === station, 'телефон показывает название станции');
  await waitFor(async () => !(await guest.isDisabled('#rc-toggle')), 'кнопки управления активны');

  await guest.click('#rc-home');
  await untilView(host, 'home');
  await waitFor(() => guest.isDisabled('#rc-home'), 'телефон узнал, что экран дома');
  assert.equal(await host.locator('#app-body audio').count(), 0);
});

test('пульт и показ с телефона вытесняют друг друга', async () => {
  const { host, guest } = await pairUp();
  await guest.fill('#in-twitch', 'Some_Channel');
  await guest.click('[data-send="twitch"]');
  await untilView(host, 'twitch');
  assert.match(await host.getAttribute('#app-body iframe', 'src'), /^https:\/\/player\.twitch\.tv\/\?channel=some_channel&parent=127\.0\.0\.1/);

  await guest.click('#src-pattern');
  await untilView(host, 'phone');
  await untilPlaying(host, [1280, 720]);
  assert.equal(await host.locator('#app-body iframe').count(), 0, 'плеер закрыт');

  await guest.fill('#in-video', 'https://cdn.example.com/clip.mp4');
  await guest.click('[data-send="video"]');
  await untilView(host, 'video');
  await untilPhase(guest, 'ready', 'телефон прекратил показ');

  await host.click('#app-home');
  await host.click('#btn-unlink');
  await untilPhase(guest, 'ended', 'телефон');
  await untilPhase(host, 'pairing', 'экран');
});

after(async () => {
  for (const context of contexts) await context.close().catch(() => {});
});
