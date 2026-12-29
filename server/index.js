import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { advertisedBuyInSats, advertisedFragSats, config, isLocalMode } from './config.js';

import { getDb } from './db.js';
import { authenticateRequest, issueChallenge, resolveIdentity } from './auth.js';
import {
  beefForTxid,
  escrowAddress,
  chainHeight,
  chainRootValid,
  faucetTo,
  getChainTracker,
  initChain,
  liveAddressUtxos,
  liveParentBeef,
  localUtxos,
  outputPaysAddress,
} from './chain.js';
import {
  acceptBuyIn,
  acceptJoin,
  getSession,
  listActiveSessions,
  listTimedOutSessions,
  recoverUnsettled,
  sessionAuthMatches,
  settleSession,
} from './escrow.js';
import { gameStatus, kickClient, livePlayerCount, startGameServer, stopGameServer } from './game.js';
import { startGateway } from './gateway.js';
import { resolveEngineAsset, resolveGameAsset, sendAllowedFile } from './assets.js';
import { Transaction } from '@bsv/sdk';
import { computeBuildHash, serverPubKey } from './identity.js';
import { issueHandshake } from './handshake.js';
import {
  announceLobby,
  getLobbyRegistryAddress,
  listLobbyServers,
  startLobbyAnnouncer,
  stopLobbyAnnouncer,
} from './lobby.js';

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.text({ type: ['text/plain', 'application/octet-stream'], limit: '1mb' }));

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

function asyncHandler(fn) {
  return (req, res) => {
    Promise.resolve(fn(req, res)).catch((err) => {
      res.status(400).json({ error: err.message || String(err) });
    });
  };
}

function requestBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

async function statusPayload() {
  const game = gameStatus();
  let players = listActiveSessions().filter((row) => row.client_num != null).length;
  if (game.running) {
    try {
      players = await livePlayerCount();
    } catch {
      // Keep session-derived count.
    }
  }
  return {
    ok: true,
    name: config.serverName,
    mode: config.gameMode,
    networkMode: config.networkMode,
    localSpv: isLocalMode(),
    map: game.mapName,
    players,
    maxPlayers: config.maxPlayers,
    buyInSats: advertisedBuyInSats(),
    fragBountySats: advertisedFragSats(),
    serverPubKey: serverPubKey(),
    buildHash: computeBuildHash(),
    httpUrl: config.publicHttpUrl || `http://127.0.0.1:${config.httpPort}`,
    wsUrl: config.publicWsUrl || `ws://127.0.0.1:${config.gameWsPort}`,
    registryAddress: getLobbyRegistryAddress(),
    game,
    now: Date.now(),
  };
}

app.get('/status', asyncHandler(async (_req, res) => {
  res.json(await statusPayload());
}));

app.get('/api/health', asyncHandler(async (_req, res) => {
  const status = await statusPayload();
  res.json({
    ...status,
    escrowAddress: escrowAddress(),
    faucetFragSats: config.faucetFragSats,
    faucetPayBotFrags: config.faucetPayBotFrags,
    faucetSessionCapSats: config.faucetSessionCapSats,
    faucetAntispamSats: config.faucetAntispamSats,
  });
}));

app.get('/api/handshake', (_req, res) => {
  res.json(issueHandshake());
});

app.get('/api/lobby/servers', asyncHandler(async (_req, res) => {
  res.json(await listLobbyServers());
}));

app.post('/api/challenge', (_req, res) => {
  res.json(issueChallenge());
});

app.post('/api/auth', asyncHandler(async (req, res) => {
  res.json(authenticateRequest(req.body || {}));
}));

app.get('/api/wallet/:address', asyncHandler(async (req, res) => {
  const address = req.params.address;
  if (isLocalMode()) {
    const utxos = localUtxos(address);
    const balance = utxos.reduce((sum, u) => sum + u.satoshis, 0);
    res.json({ address, balance, utxos, mode: 'local' });
    return;
  }
  const utxos = await liveAddressUtxos(address);
  const balance = utxos.reduce((sum, u) => sum + u.satoshis, 0);
  res.json({ address, balance, utxos, mode: config.networkMode });
}));

app.get('/api/beef/:txid', asyncHandler(async (req, res) => {
  if (isLocalMode()) {
    res.json({ txid: req.params.txid, beef: beefForTxid(req.params.txid) });
    return;
  }
  res.json({ txid: req.params.txid, beef: await liveParentBeef(req.params.txid) });
}));

app.post('/api/faucet', asyncHandler(async (req, res) => {
  if (!isLocalMode()) {
    res.status(400).json({ error: 'Faucet is only available in local SPV mode' });
    return;
  }
  const address = String(req.body?.address || '');
  if (!address) throw new Error('address required');
  const paid = await faucetTo(address, config.faucetSats);
  res.json({ ...paid, sats: config.faucetSats });
}));

function assertBuyInSpendsIdentity(tx, address) {
  const spendsOwnOutput = tx.inputs.some((input) => {
    const output = input.sourceTransaction?.outputs?.[input.sourceOutputIndex];
    return Boolean(output && outputPaysAddress(output, address));
  });
  if (!spendsOwnOutput) {
    throw new Error('Buy-in must spend an output locked to the authenticated address');
  }
}

app.post('/api/buyin', asyncHandler(async (req, res) => {
  const body = req.body || {};
  const identity = resolveIdentity(body);
  if (!body.beef) throw new Error('BEEF buy-in required');
  const tx = Transaction.fromHexBEEF(body.beef);
  assertBuyInSpendsIdentity(tx, identity.address);
  const session = await acceptBuyIn({
    address: identity.address,
    pubkey: identity.pubkey,
    beefHex: body.beef,
  });
  res.json({ session, connect: connectInfo(req) });
}));

app.post('/api/join', asyncHandler(async (req, res) => {
  const body = req.body || {};
  const identity = resolveIdentity(body);
  if (body.beef) {
    const tx = Transaction.fromHexBEEF(body.beef);
    assertBuyInSpendsIdentity(tx, identity.address);
  }
  const session = await acceptJoin({
    address: identity.address,
    pubkey: identity.pubkey,
    beefHex: body.beef,
  });
  res.json({ session, connect: connectInfo(req) });
}));

app.get('/api/session/:id', asyncHandler(async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Unknown session' });
    return;
  }
  res.json({ session, connect: connectInfo(req) });
}));

app.post('/api/session/:id/cashout', asyncHandler(async (req, res) => {
  const body = requestBody(req);
  const current = getSession(req.params.id);
  if (!current) throw new Error('Unknown session');
  if (current.status === 'active' && !sessionAuthMatches(req.params.id, body.connectToken)) {
    throw new Error('connectToken required to cash out an active session');
  }
  const clientNum = current.clientNum;
  const session = await settleSession(req.params.id, body.reason || 'cashout');
  if (clientNum != null) await kickClient(clientNum);
  res.json({ session });
}));

app.get('/api/chain/height', asyncHandler(async (_req, res) => {
  res.json({ height: await chainHeight() });
}));

app.get('/api/chain/root', asyncHandler(async (req, res) => {
  const height = Number(req.query.height);
  const root = String(req.query.root || '');
  if (!Number.isInteger(height) || height < 0 || !/^[0-9a-f]{64}$/i.test(root)) {
    throw new Error('height and 64-hex merkle root are required');
  }
  res.json({ valid: await chainRootValid(root, height) });
}));

app.get('/api/assets', (_req, res) => {
  const game = gameStatus();
  const base = game.basegame;
  if (!base) {
    res.json({ ready: false, files: [] });
    return;
  }
  const dir = path.join(config.dataDir, base);
  const files = [];
  if (fs.existsSync(dir)) {
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith('.pk3')) files.push({ src: `assets/${base}/${name}`, dst: `/${base}` });
    }
    const vm = path.join(dir, 'vm');
    if (fs.existsSync(vm)) {
      for (const name of fs.readdirSync(vm)) {
        if (name.endsWith('.qvm')) files.push({ src: `assets/${base}/vm/${name}`, dst: `/${base}/vm` });
      }
    }
  }
  res.json({ ready: files.some((f) => f.src.endsWith('.pk3')), basegame: base, files, mapName: game.mapName });
});

function connectInfo(req) {
  const host = req.hostname || '127.0.0.1';
  return {
    host,
    port: config.gameWsPort,
    wsUrl: `ws://${host}:${config.gameWsPort}`,
  };
}

app.use('/assets', (req, res) => {
  sendAllowedFile(res, resolveGameAsset(config.dataDir, req.path));
});
app.use('/engine', (req, res) => {
  sendAllowedFile(res, resolveEngineAsset(config.engineDir, req.path));
});
app.use(express.static(config.publicDir));

async function main() {
  getDb();
  await initChain();
  if (process.env.SETTLE_ON_BOOT !== '0') {
    try {
      const recovered = await recoverUnsettled();
      if (recovered.length) console.log(`settled ${recovered.length} leftover sessions`);
    } catch (err) {
      console.error('session recovery failed', err);
    }
  }

  const gateway = startGateway();
  const game = startGameServer();
  setInterval(() => {
    const timedOut = listTimedOutSessions(Date.now(), config.joinTimeoutMs);
    for (const row of timedOut) {
      settleSession(row.id, 'timeout').catch((err) => console.error('timeout settle failed', err));
    }
  }, 5000);

  try {
    const announced = await announceLobby('online');
    if (announced?.txid) {
      console.log(`lobby announced ${announced.txid} registry=${announced.registryAddress}`);
    }
  } catch (err) {
    console.error('lobby announce failed', err);
  }
  startLobbyAnnouncer();

  console.log(`gateway ws://0.0.0.0:${gateway.port}`);
  console.log(`game server: ${game.started ? `${game.assets} ${game.mapName}` : game.reason}`);
  console.log(`escrow ${escrowAddress()} network=${config.networkMode} game=${config.gameMode} buy-in=${advertisedBuyInSats()} bounty=${advertisedFragSats()}`);

  const server = app.listen(config.httpPort, '0.0.0.0', () => {
    console.log(`arena http://127.0.0.1:${config.httpPort}`);
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopLobbyAnnouncer();
    try {
      await announceLobby('offline');
    } catch (err) {
      console.error('offline lobby announce failed', err);
    }
    try {
      const leftover = listActiveSessions();
      for (const row of leftover) {
        await settleSession(row.id, 'shutdown');
      }
    } catch (err) {
      console.error('shutdown settle failed', err);
    }
    stopGameServer();
    server.close();
    gateway.close();
  };
  process.on('SIGINT', () => { shutdown().finally(() => process.exit(0)); });
  process.on('SIGTERM', () => { shutdown().finally(() => process.exit(0)); });
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isDirect) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export { app, main };
export { getChainTracker };
