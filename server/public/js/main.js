// Одна страница — две роли. Ссылка из QR (#j=код) открывает роль телефона, всё остальное — экран автомобиля.

import { hasSavedSession, startGuest } from './guest.js';
import { startHost } from './host.js';

const match = location.hash.match(/^#j=([A-Za-z0-9_-]{16,64})$/);
// Код одноразовый, но в адресной строке и истории ему всё равно делать нечего.
if (location.hash) history.replaceState(null, '', location.pathname + location.search);

if (!window.RTCPeerConnection || !window.WebSocket) {
  document.getElementById('guest').hidden = false;
  document.getElementById('guest-status').textContent = 'Этот браузер не поддерживает WebRTC. Откройте страницу в Safari или Chrome.';
  document.body.dataset.phase = 'unsupported';
} else if (match || hasSavedSession()) {
  startGuest(match ? match[1] : null);
} else {
  startHost();
}

// Новый QR, открытый в уже загруженной вкладке, меняет только #-часть адреса и страницу не перезагружает.
addEventListener('hashchange', () => {
  if (/^#j=/.test(location.hash)) location.reload();
});
