// Проверка сообщений сигналинга. Сервер пересылает только известные поля и ничего не хранит дольше очереди.

const MAX_SDP = 200_000;
const MAX_CANDIDATE = 2_000;
const DESCRIPTION_TYPES = new Set(['offer', 'answer', 'pranswer', 'rollback']);

const shortString = (v, max) => typeof v === 'string' && v.length <= max;

/** Возвращает очищенную копию сигнала или null, если он не соответствует протоколу. */
export function sanitizeSignal(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const keys = Object.keys(data);
  if (keys.length !== 1) return null;

  switch (keys[0]) {
    case 'hello':
      // Телефон объявляет новое WebRTC-соединение; экран сбрасывает прежнее.
      return shortString(data.hello, 64) && data.hello ? { hello: data.hello } : null;

    case 'description': {
      const d = data.description;
      if (!d || typeof d !== 'object' || !DESCRIPTION_TYPES.has(d.type)) return null;
      if (d.type === 'rollback') return { description: { type: 'rollback' } };
      if (!shortString(d.sdp, MAX_SDP) || !d.sdp.startsWith('v=0')) return null;
      return { description: { type: d.type, sdp: d.sdp } };
    }

    case 'candidate': {
      const c = data.candidate;
      if (!c || typeof c !== 'object' || !shortString(c.candidate, MAX_CANDIDATE)) return null;
      const out = { candidate: c.candidate };
      if (shortString(c.sdpMid, 64)) out.sdpMid = c.sdpMid;
      if (Number.isInteger(c.sdpMLineIndex) && c.sdpMLineIndex >= 0 && c.sdpMLineIndex < 64) {
        out.sdpMLineIndex = c.sdpMLineIndex;
      }
      if (shortString(c.usernameFragment, 256)) out.usernameFragment = c.usernameFragment;
      return { candidate: out };
    }

    default:
      return null;
  }
}
