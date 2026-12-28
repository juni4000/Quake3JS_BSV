import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config, isLocalMode } from './config.js';

import { getDb } from './db.js';
import { issueChallenge, verifyChallenge } from './auth.js';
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
import { acceptBuyIn, getSession, listTimedOutSessions, recoverUnsettled, settleSession } from './escrow.js';
import { gameStatus, startGameServer, stopGameServer } from './game.js';
import { startGateway } from './gateway.js';
import { Transaction } from '@bsv/sdk';

const app = express();
app.use(express.json({ limit: '2mb' }));

function asyncHandler(fn) {
  return (req, res) => {
    Promise.resolve(fn(req, res)).catch((err) => {
      res.status(400).json({ error: err.message || String(err) });
    });
  };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    mode: config.networkMode,
    localSpv: isLocalMode(),
    buyInSats: config.buyInSats,
    fragBountySats: config.fragBountySats,
    escrowAddress: escrowAddress(),
    game: gameStatus(),
  });
});

app.post('/api/challenge', (_req, res) => {
  res.json(issueChallenge());
});

app.post('/api/auth', asyncHandler(async (req, res) => {
  const identity = verifyChallenge(req.body || {});
  res.json(identity);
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

app.post('/api/buyin', asyncHandler(async (req, res) => {
  const { nonce, pubkey, signature, beef } = req.body || {};
  const identity = verifyChallenge({ nonce, pubkey, signature });
  const tx = Transaction.fromHexBEEF(beef);
  const spendsOwnOutput = tx.inputs.some((input) => {
    const output = input.sourceTransaction?.outputs?.[input.sourceOutputIndex];
    return Boolean(output && outputPaysAddress(output, identity.address));
  });
  if (!spendsOwnOutput) {
    throw new Error('Buy-in must spend an output locked to the authenticated address');
  }
  const session = await acceptBuyIn({
    address: identity.address,
    pubkey: identity.pubkey,
    beefHex: beef,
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
  const session = await settleSession(req.params.id, 'cashout');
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

app.use('/assets', express.static(config.dataDir, { fallthrough: false, index: false }));
app.use('/engine', express.static(config.engineDir, { fallthrough: false, index: false }));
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
  console.log(`gateway ws://0.0.0.0:${gateway.port}`);
  console.log(`game server: ${game.started ? `${game.assets} ${game.mapName}` : game.reason}`);
  console.log(`escrow ${escrowAddress()} mode=${config.networkMode} buy-in=${config.buyInSats} bounty=${config.fragBountySats}`);

  const server = app.listen(config.httpPort, '0.0.0.0', () => {
    console.log(`arena http://127.0.0.1:${config.httpPort}`);
  });

  const shutdown = () => {
    stopGameServer();
    server.close();
    gateway.close();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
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
