import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

function boolEnv(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).toLowerCase());
}

function strEnv(name, fallback = '') {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  return String(raw);
}

const GAME_MODES = new Set(['pvp', 'faucet', 'free']);
let generatedRconPassword = '';

function gameMode() {
  const mode = strEnv('GAME_MODE', 'pvp').toLowerCase();
  if (!GAME_MODES.has(mode)) throw new Error('GAME_MODE must be pvp, faucet, or free');
  return mode;
}

export const config = {
  root,
  get httpPort() { return intEnv('PORT', 8080); },
  get gameUdpPort() { return intEnv('GAME_UDP_PORT', 27960); },
  get gameWsPort() { return intEnv('GAME_WS_PORT', 27960); },
  get gameBindAddress() { return strEnv('GAME_BIND_ADDRESS', '127.0.0.1'); },
  get networkMode() { return strEnv('NETWORK_MODE', 'local').toLowerCase(); },
  get gameMode() { return gameMode(); },
  get serverName() { return strEnv('SERVER_NAME', 'BSV Arena'); },
  get publicHttpUrl() { return strEnv('PUBLIC_HTTP_URL', ''); },
  get publicWsUrl() { return strEnv('PUBLIC_WS_URL', ''); },
  get buyInSats() { return intEnv('BUY_IN_SATS', 1000); },
  get fragBountySats() { return intEnv('FRAG_BOUNTY_SATS', 100); },
  get faucetSats() { return intEnv('FAUCET_SATS', 20000); },
  get feeSats() { return intEnv('TX_FEE_SATS', 50); },
  get serverWif() { return strEnv('SERVER_WIF', ''); },
  get serverIdentityWif() { return strEnv('SERVER_IDENTITY_WIF', ''); },
  get buildHash() { return strEnv('BUILD_HASH', ''); },
  get arcUrl() { return strEnv('ARC_URL', ''); },
  get arcApiKey() { return strEnv('ARC_API_KEY', ''); },
  get rconPassword() {
    const configured = strEnv('RCON_PASSWORD', '');
    if (configured) return configured;
    if (!generatedRconPassword) generatedRconPassword = crypto.randomBytes(18).toString('hex');
    return generatedRconPassword;
  },
  get dataDir() { return strEnv('DATA_DIR', path.join(root, 'data')); },
  get engineDir() { return strEnv('ENGINE_DIR', path.join(root, 'engine')); },
  get dbPath() { return strEnv('DB_PATH', path.join(root, 'data', 'arena.sqlite')); },
  publicDir: path.join(root, 'public'),
  get mapName() { return strEnv('MAP_NAME', ''); },
  get botMinPlayers() { return intEnv('BOT_MINPLAYERS', 3); },
  get maxPlayers() { return intEnv('MAX_PLAYERS', 8); },
  get joinTimeoutMs() { return intEnv('JOIN_TIMEOUT_MS', 120000); },
  get bindGraceMs() { return intEnv('BIND_GRACE_MS', 20000); },
  get challengeTtlMs() { return intEnv('CHALLENGE_TTL_MS', 5 * 60 * 1000); },
  get authTokenTtlMs() { return intEnv('AUTH_TOKEN_TTL_MS', 10 * 60 * 1000); },
  get lobbyRegistryAddress() { return strEnv('LOBBY_REGISTRY_ADDRESS', ''); },
  get lobbyTtlMs() { return intEnv('LOBBY_TTL_MS', 15 * 60 * 1000); },
  get lobbyDustSats() { return intEnv('LOBBY_DUST_SATS', 1); },
  get lobbyAnnounce() { return boolEnv('LOBBY_ANNOUNCE', true); },
  get lobbyRefreshMs() { return intEnv('LOBBY_REFRESH_MS', 5 * 60 * 1000); },
  get faucetFragSats() { return intEnv('FAUCET_FRAG_SATS', 5); },
  get faucetPayBotFrags() { return boolEnv('FAUCET_PAY_BOT_FRAGS', false); },
  get faucetSessionCapSats() { return intEnv('FAUCET_SESSION_CAP_SATS', 50); },
  get faucetWalletDailyCapSats() { return intEnv('FAUCET_WALLET_DAILY_CAP_SATS', 200); },
  get faucetWalletCooldownMs() { return intEnv('FAUCET_WALLET_COOLDOWN_MS', 60_000); },
  get faucetPoolFloorSats() { return intEnv('FAUCET_POOL_FLOOR_SATS', 1000); },
  get faucetAntispamSats() { return intEnv('FAUCET_ANTISPAM_SATS', 0); },
  get faucetSameVictimMax() { return intEnv('FAUCET_SAME_VICTIM_MAX', 3); },
};

export function isLocalMode() {
  return config.networkMode === 'local';
}

export function addressNetwork() {
  return config.networkMode === 'main' ? 'mainnet' : 'testnet';
}

export function advertisedBuyInSats() {
  if (config.gameMode === 'pvp') return config.buyInSats;
  if (config.gameMode === 'faucet') return config.faucetAntispamSats;
  return 0;
}

export function advertisedFragSats() {
  if (config.gameMode === 'pvp') return config.fragBountySats;
  if (config.gameMode === 'faucet') return config.faucetFragSats;
  return 0;
}
