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

export const config = {
  root,
  httpPort: intEnv('PORT', 8080),
  gameUdpPort: intEnv('GAME_UDP_PORT', 27960),
  gameWsPort: intEnv('GAME_WS_PORT', 27960),
  networkMode: (process.env.NETWORK_MODE || 'local').toLowerCase(), // local | test | main
  buyInSats: intEnv('BUY_IN_SATS', 1000),
  fragBountySats: intEnv('FRAG_BOUNTY_SATS', 100),
  faucetSats: intEnv('FAUCET_SATS', 20000),
  feeSats: intEnv('TX_FEE_SATS', 50),
  serverWif: process.env.SERVER_WIF || '',
  arcUrl: process.env.ARC_URL || '',
  arcApiKey: process.env.ARC_API_KEY || '',
  rconPassword: process.env.RCON_PASSWORD || 'arena-rcon',
  dataDir: process.env.DATA_DIR || path.join(root, 'data'),
  engineDir: process.env.ENGINE_DIR || path.join(root, 'engine'),
  dbPath: process.env.DB_PATH || path.join(root, 'data', 'arena.sqlite'),
  publicDir: path.join(root, 'public'),
  mapName: process.env.MAP_NAME || '',
  botMinPlayers: intEnv('BOT_MINPLAYERS', 3),
  joinTimeoutMs: intEnv('JOIN_TIMEOUT_MS', 120000),
};

export function isLocalMode() {
  return config.networkMode === 'local';
}

export function addressNetwork() {
  return config.networkMode === 'main' ? 'mainnet' : 'testnet';
}
