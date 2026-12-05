const list = (value) =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const number = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const VERSION = '1.0.0';

export function loadConfig(env = process.env) {
  // STUN_URLS="" отключает STUN (нужно в тестах), отсутствие переменной — значение по умолчанию.
  const stun = env.STUN_URLS === undefined ? ['stun:stun.cloudflare.com:3478'] : list(env.STUN_URLS);
  const turn = list(env.TURN_URLS);
  const relay = turn.length > 0 && Boolean(env.TURN_USERNAME) && Boolean(env.TURN_CREDENTIAL);

  const iceServers = [];
  if (stun.length) iceServers.push({ urls: stun });
  if (relay) iceServers.push({ urls: turn, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL });

  return {
    version: VERSION,
    commit: (env.RENDER_GIT_COMMIT || env.GIT_COMMIT || '').slice(0, 40) || null,
    port: number(env.PORT, 8080),
    publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),
    // За обратным прокси (Render) адрес клиента приходит в X-Forwarded-For.
    trustProxy: env.TRUST_PROXY ? env.TRUST_PROXY === '1' : env.RENDER === 'true',
    iceServers,
    relay,
    maxRooms: number(env.MAX_ROOMS, 200),
    maxSockets: number(env.MAX_SOCKETS, 600),
    pendingTtlMs: number(env.PENDING_TTL_MS, 10 * 60_000),
    graceMs: number(env.GRACE_MS, 90_000),
    maxSessionMs: number(env.MAX_SESSION_MS, 12 * 3_600_000),
    sweepMs: number(env.SWEEP_MS, 10_000),
  };
}
