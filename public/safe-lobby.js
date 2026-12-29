const ALLOWED_MODES = new Set(['pvp', 'faucet', 'free']);
const HTTP_PROTOCOLS = new Set(['http:', 'https:']);
const WS_PROTOCOLS = new Set(['ws:', 'wss:']);

function parseAbsoluteUrl(value) {
  try {
    return new URL(String(value || ''));
  } catch {
    return null;
  }
}

export function parseSafeHttpUrl(value) {
  const url = parseAbsoluteUrl(value);
  if (!url || !HTTP_PROTOCOLS.has(url.protocol) || !url.hostname) return null;
  if (url.username || url.password) return null;
  return url;
}

export function parseSafeWsUrl(value) {
  const url = parseAbsoluteUrl(value);
  if (!url || !WS_PROTOCOLS.has(url.protocol) || !url.hostname) return null;
  if (url.username || url.password) return null;
  return url;
}

export function allowedMode(mode) {
  const value = String(mode || '');
  return ALLOWED_MODES.has(value) ? value : '';
}

function displayText(value, fallback = '—') {
  if (value == null || value === '') return fallback;
  return String(value);
}

function displayNumber(value, fallback = '—') {
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : fallback;
}

export function lobbyCardModel(server) {
  const live = server?.live && typeof server.live === 'object' ? server.live : {};
  const mode = allowedMode(server?.mode);
  const reachable = Boolean(live.reachable);
  const players = reachable
    ? `${displayNumber(live.players)} / ${displayNumber(server?.maxPlayers)}`
    : 'offline';
  const ping = live.pingMs != null && Number.isFinite(Number(live.pingMs))
    ? `${Number(live.pingMs)} ms`
    : '—';
  return {
    name: displayText(server?.name, 'Unnamed server'),
    mode,
    modeLabel: mode || 'unknown',
    buyInSats: displayNumber(server?.buyInSats, '0'),
    fragBountySats: displayNumber(server?.fragBountySats, '0'),
    map: displayText(live.map || server?.map),
    players,
    ping,
    serverPubKey: displayText(server?.serverPubKey, ''),
    buildHash: displayText(server?.buildHash),
    httpUrl: parseSafeHttpUrl(server?.httpUrl),
    wsUrl: parseSafeWsUrl(server?.wsUrl),
  };
}

export function isJoinableLobbyServer(server) {
  const model = lobbyCardModel(server);
  return Boolean(model.httpUrl && model.wsUrl && model.mode);
}
