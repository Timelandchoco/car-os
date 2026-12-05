// Источники видео на телефоне. Каждый возвращает { stream, stop }.

export const TARGET_HEIGHT = 720; // 1080p на экране Tesla заикается (research/vehicle-test-003), поэтому потолок — 720p
export const MAX_BITRATE = 2_500_000;
export const MAX_FPS = 30;

// Мобильные браузеры объявляют getDisplayMedia, но захват экрана не дают: в iOS Safari запрос просто зависает.
const isMobile = () =>
  navigator.userAgentData?.mobile === true ||
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export const canShareScreen = () => typeof navigator.mediaDevices?.getDisplayMedia === 'function' && !isMobile();
export const canUseCamera = () => typeof navigator.mediaDevices?.getUserMedia === 'function';

export async function openCamera(facingMode = 'environment') {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: MAX_FPS } },
  });
  const [track] = stream.getVideoTracks();
  if (track) track.contentHint = 'motion';
  return wrap(stream);
}

export async function openScreen() {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: MAX_FPS } },
    audio: true,
  });
  const [track] = stream.getVideoTracks();
  if (track) track.contentHint = 'detail';
  return wrap(stream);
}

/** Движущаяся тестовая картинка 1280×720: проверка связи без камеры и разрешений. */
export function openPattern() {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  // Safari отдаёт кадры только с холста, который находится в документе.
  Object.assign(canvas.style, { position: 'fixed', left: '0', top: '0', width: '2px', height: '2px', opacity: '0.01', pointerEvents: 'none' });
  document.body.append(canvas);

  const ctx = canvas.getContext('2d');
  const started = performance.now();
  let frame = 0;
  let raf = 0;

  const draw = () => {
    const t = (performance.now() - started) / 1000;
    frame += 1;
    ctx.fillStyle = '#0b0d10';
    ctx.fillRect(0, 0, 1280, 720);

    const colors = ['#f2f4f7', '#ffd479', '#3ddc97', '#3e9bff', '#b388ff', '#ff5d5d', '#151920'];
    colors.forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.fillRect(i * (1280 / colors.length), 0, 1280 / colors.length + 1, 150);
    });

    const x = 80 + ((t * 260) % 1040);
    ctx.fillStyle = '#3e9bff';
    ctx.fillRect(x, 470, 80, 80);
    ctx.beginPath();
    ctx.arc(640 + Math.cos(t * 2) * 420, 610 + Math.sin(t * 2) * 50, 26, 0, Math.PI * 2);
    ctx.fillStyle = '#3ddc97';
    ctx.fill();

    ctx.fillStyle = '#f2f4f7';
    ctx.textAlign = 'center';
    ctx.font = '700 104px system-ui, sans-serif';
    ctx.fillText('CAR OS', 640, 300);
    ctx.font = '500 44px ui-monospace, Menlo, monospace';
    ctx.fillText(`${new Date().toLocaleTimeString('ru-RU')} · кадр ${frame}`, 640, 390);
    ctx.font = '400 30px system-ui, sans-serif';
    ctx.fillStyle = '#9aa4b2';
    ctx.fillText('Тестовая картинка: связь телефона и экрана работает', 640, 440);

    raf = requestAnimationFrame(draw);
  };
  draw();

  const stream = canvas.captureStream(MAX_FPS);
  const [track] = stream.getVideoTracks();
  if (track) track.contentHint = 'detail';
  return wrap(stream, () => {
    cancelAnimationFrame(raf);
    canvas.remove();
  });
}

function wrap(stream, cleanup) {
  return {
    stream,
    stop() {
      for (const track of stream.getTracks()) track.stop();
      cleanup?.();
    },
  };
}

/** Ограничивает отправку: не выше 720p по короткой стороне, 30 к/с, 2.5 Мбит/с. Остальное подстраивает сам WebRTC. */
export async function tuneSender(sender) {
  const track = sender?.track;
  if (!track) return;
  const { width, height } = track.getSettings();
  const params = sender.getParameters();
  if (!params.encodings?.length) params.encodings = [{}];
  const encoding = params.encodings[0];
  encoding.maxBitrate = MAX_BITRATE;
  encoding.maxFramerate = MAX_FPS;
  encoding.scaleResolutionDownBy = width && height ? Math.max(1, Math.min(width, height) / TARGET_HEIGHT) : 1;
  try {
    await sender.setParameters(params);
  } catch (error) {
    console.warn('setParameters rejected', error);
  }
}

export function explainMediaError(error, kind) {
  const what = kind === 'screen' ? 'экрану' : 'камере';
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return `Нет доступа к ${what}. Разрешите его в настройках браузера и попробуйте снова.`;
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'Подходящая камера не найдена.';
    case 'NotReadableError':
    case 'AbortError':
      return 'Камера занята другим приложением.';
    default:
      return 'Не удалось запустить источник. Попробуйте другой.';
  }
}
