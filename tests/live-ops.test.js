import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { P2PKH, PrivateKey, Transaction, UnlockingScript } from '@bsv/sdk';
import { useTempDb } from './helpers.js';

useTempDb();
const { getDb, closeDb } = await import('../server/db.js');
const chain = await import('../server/chain.js');
const escrow = await import('../server/escrow.js');
const lobby = await import('../server/lobby.js');
const protocol = await import('../server/lobby-protocol.js');
const { getServerIdentityKey, serverPubKey } = await import('../server/identity.js');
const { config } = await import('../server/config.js');

test.after(() => closeDb());

function headerMap(contentType) {
  return {
    get(name) {
      return String(name || '').toLowerCase() === 'content-type' ? contentType : null;
    },
  };
}

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headerMap('application/json'),
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function textRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headerMap('text/plain'),
    json: async () => body,
    text: async () => String(body),
  };
}

function fundingTx(address, satoshis, salt) {
  const tx = new Transaction();
  tx.addInput({
    sourceTXID: salt.repeat(32).slice(0, 64),
    sourceOutputIndex: 0,
    unlockingScript: new UnlockingScript([]),
    sequence: 0xffffffff,
  });
  tx.addOutput({
    lockingScript: new P2PKH().lock(address),
    satoshis,
  });
  return tx;
}

function insertActiveSession(address, balance = 1000) {
  const id = crypto.randomBytes(12).toString('hex');
  getDb().prepare(`
    INSERT INTO sessions(id, address, pubkey, handle, status, balance, kills, deaths, buyin_txid, created_at, game_mode, connect_token)
    VALUES(?, ?, ?, ?, 'active', ?, 0, 0, ?, ?, 'pvp', ?)
  `).run(
    id,
    address,
    '02' + '11'.repeat(32),
    `P${id}`,
    balance,
    crypto.randomBytes(16).toString('hex'),
    Date.now(),
    crypto.randomBytes(16).toString('hex'),
  );
  return id;
}

async function withLiveMocks(handler, fn) {
  const previousMode = process.env.NETWORK_MODE;
  const previousFetch = globalThis.fetch;
  const previousAnnounce = process.env.LOBBY_ANNOUNCE;
  const previousRegistry = process.env.LOBBY_REGISTRY_ADDRESS;
  process.env.NETWORK_MODE = 'test';
  chain.resetLiveChainCaches();
  lobby.resetLobbyLiveState();
  globalThis.fetch = handler;
  try {
    getDb();
    return await fn();
  } finally {
    globalThis.fetch = previousFetch;
    chain.resetLiveChainCaches();
    lobby.resetLobbyLiveState();
    if (previousMode == null) delete process.env.NETWORK_MODE;
    else process.env.NETWORK_MODE = previousMode;
    if (previousAnnounce == null) delete process.env.LOBBY_ANNOUNCE;
    else process.env.LOBBY_ANNOUNCE = previousAnnounce;
    if (previousRegistry == null) delete process.env.LOBBY_REGISTRY_ADDRESS;
    else process.env.LOBBY_REGISTRY_ADDRESS = previousRegistry;
  }
}

test('live lobby reads /tx/{txid}/hex, retries 429, caches hex, and includes unconfirmed newest rows', async () => {
  const registryKey = PrivateKey.fromRandom();
  const registry = registryKey.toAddress('testnet');
  process.env.LOBBY_REGISTRY_ADDRESS = registry;

  const identity = getServerIdentityKey();
  const announcement = protocol.signLobbyAnnouncement(identity, {
    name: 'Live Arena',
    wsUrl: 'ws://127.0.0.1:27960',
    httpUrl: 'http://127.0.0.1:8080',
    mode: 'pvp',
    map: 'q3dm1',
    buyInSats: 1000,
    fragBountySats: 100,
    maxPlayers: 8,
    serverPubKey: serverPubKey(),
    buildHash: 'testhash',
    status: 'online',
    timestamp: Date.now(),
  });
  const lobbyTx = new Transaction();
  lobbyTx.addInput({
    sourceTXID: '22'.repeat(32),
    sourceOutputIndex: 0,
    unlockingScript: new UnlockingScript([]),
    sequence: 0xffffffff,
  });
  lobbyTx.addOutput({ lockingScript: new P2PKH().lock(registry), satoshis: 1 });
  lobbyTx.addOutput({ lockingScript: protocol.lobbyOpReturnScript(announcement), satoshis: 0 });

  const oldTx = new Transaction();
  oldTx.addInput({
    sourceTXID: '33'.repeat(32),
    sourceOutputIndex: 0,
    unlockingScript: new UnlockingScript([]),
    sequence: 0xffffffff,
  });
  oldTx.addOutput({ lockingScript: new P2PKH().lock(registry), satoshis: 1 });

  const confirmed = [
    { tx_hash: oldTx.id('hex'), height: 1000 },
    { tx_hash: 'ab'.repeat(32), height: 999 },
  ];

  let historyCalls = 0;
  let hexCalls = 0;
  const seenUrls = [];
  await withLiveMocks(async (url) => {
    const href = String(url);
    seenUrls.push(href);
    if (href.includes('/tx/hash/')) return textRes('missing', 404);
    if (href.endsWith('/history') && !href.includes('unconfirmed')) {
      historyCalls += 1;
      if (historyCalls === 1) return textRes('slow down', 429);
      return jsonRes(confirmed);
    }
    if (href.includes('/unconfirmed/history')) {
      return jsonRes({ address: registry, result: [{ tx_hash: lobbyTx.id('hex') }], error: '' });
    }
    if (href.endsWith(`/${lobbyTx.id('hex')}/hex`)) {
      hexCalls += 1;
      return textRes(lobbyTx.toHex());
    }
    if (href.endsWith(`/${oldTx.id('hex')}/hex`)) {
      hexCalls += 1;
      return textRes(oldTx.toHex());
    }
    if (href.endsWith('/hex')) return textRes('00', 404);
    return textRes('missing', 404);
  }, async () => {
    const listed = await lobby.listLobbyServers();
    assert.equal(listed.localSpv, false);
    assert.equal(listed.servers.length, 1);
    assert.equal(listed.servers[0].name, 'Live Arena');
    protocol.verifyLobbyAnnouncement(listed.servers[0]);
    assert.equal(seenUrls.some((href) => href.includes('/tx/hash/')), false);
    assert.ok(historyCalls >= 2);

    const hexAfterFirst = hexCalls;
    const cached = await lobby.listLobbyServers();
    assert.equal(cached.servers.length, 1);
    assert.equal(hexCalls, hexAfterFirst);

    lobby.invalidateLobbyListCache();
    await lobby.listLobbyServers();
    assert.equal(hexCalls, hexAfterFirst);
  });
});

test('concurrent live settlements survive a lagging UTXO index by spending tracked change', async () => {
  await withLiveMocks(async () => textRes('unset', 500), async () => {
    const escrowAddr = chain.escrowAddress();
    const parent = fundingTx(escrowAddr, 50_000, '44');
    const playerA = PrivateKey.fromRandom().toAddress('testnet');
    const playerB = PrivateKey.fromRandom().toAddress('testnet');
    const sessionA = insertActiveSession(playerA, 1000);
    const sessionB = insertActiveSession(playerB, 1200);
    const posted = [];

    globalThis.fetch = async (url, options = {}) => {
      const href = String(url);
      if (href.endsWith('/unspent')) {
        return jsonRes([{ tx_hash: parent.id('hex'), tx_pos: 0, value: 50_000, height: 50 }]);
      }
      if (href.endsWith(`/${parent.id('hex')}/hex`)) return textRes(parent.toHex());
      if (href.includes('/proof/bump')) return textRes('missing', 404);
      if (href.endsWith('/hex')) {
        const txid = href.split('/tx/')[1]?.replace('/hex', '');
        const found = posted.find((tx) => tx.id('hex') === txid);
        if (found) return textRes(found.toHex());
        return textRes('missing', 404);
      }
      if (href.endsWith('/tx/raw') && (options.method || 'GET') === 'POST') {
        const body = JSON.parse(options.body);
        const tx = Transaction.fromHex(body.txhex);
        posted.push(tx);
        return textRes(tx.id('hex'));
      }
      return textRes('missing', 404);
    };

    const [first, second] = await Promise.all([
      escrow.settleSession(sessionA, 'cashout'),
      escrow.settleSession(sessionB, 'cashout'),
    ]);
    assert.equal(first.status, 'settled');
    assert.equal(second.status, 'settled');
    assert.ok(first.payoutTxid);
    assert.ok(second.payoutTxid);
    assert.notEqual(first.payoutTxid, second.payoutTxid);
    assert.equal(posted.length, 2);
    const spent = posted.flatMap((tx) => tx.inputs.map((input) => `${input.sourceTXID}:${input.sourceOutputIndex}`));
    assert.equal(new Set(spent).size, spent.length);
  });
});

test('ambiguous broadcast retries the same payout instead of building a second one', async () => {
  await withLiveMocks(async () => textRes('unset', 500), async () => {
    const escrowAddr = chain.escrowAddress();
    const parent = fundingTx(escrowAddr, 40_000, '55');
    const player = PrivateKey.fromRandom().toAddress('testnet');
    const sessionId = insertActiveSession(player, 1000);
    const posted = [];
    let broadcasts = 0;

    globalThis.fetch = async (url, options = {}) => {
      const href = String(url);
      if (href.endsWith('/unspent')) {
        return jsonRes([{ tx_hash: parent.id('hex'), tx_pos: 0, value: 40_000, height: 80 }]);
      }
      if (href.endsWith(`/${parent.id('hex')}/hex`)) return textRes(parent.toHex());
      if (href.includes('/proof/bump')) return textRes('missing', 404);
      if (href.endsWith('/hex')) return textRes('missing', 404);
      if (href.endsWith('/tx/raw') && (options.method || 'GET') === 'POST') {
        broadcasts += 1;
        const body = JSON.parse(options.body);
        posted.push(body.txhex);
        if (broadcasts === 1) throw new Error('network timeout');
        const tx = Transaction.fromHex(body.txhex);
        return textRes(tx.id('hex'));
      }
      return textRes('missing', 404);
    };

    await assert.rejects(() => escrow.settleSession(sessionId, 'cashout'), /Broadcast failed/);
    const pending = getDb().prepare('SELECT status, pending_payout_hex FROM sessions WHERE id = ?').get(sessionId);
    assert.equal(pending.status, 'active');
    assert.ok(pending.pending_payout_hex);

    const settled = await escrow.settleSession(sessionId, 'cashout');
    assert.equal(settled.status, 'settled');
    assert.equal(posted.length, 2);
    assert.equal(posted[0], posted[1]);
    assert.equal(settled.payoutTxid, Transaction.fromHex(posted[0]).id('hex'));
  });
});

test('partial recovery failure leaves the failed session recoverable and settles the rest', async () => {
  await withLiveMocks(async () => textRes('unset', 500), async () => {
    const escrowAddr = chain.escrowAddress();
    const parent = fundingTx(escrowAddr, 60_000, '66');
    const sessionA = insertActiveSession(PrivateKey.fromRandom().toAddress('testnet'), 1000);
    const sessionB = insertActiveSession(PrivateKey.fromRandom().toAddress('testnet'), 1100);
    let broadcasts = 0;

    globalThis.fetch = async (url, options = {}) => {
      const href = String(url);
      if (href.endsWith('/unspent')) {
        return jsonRes([{ tx_hash: parent.id('hex'), tx_pos: 0, value: 60_000, height: 90 }]);
      }
      if (href.endsWith(`/${parent.id('hex')}/hex`)) return textRes(parent.toHex());
      if (href.includes('/proof/bump')) return textRes('missing', 404);
      if (href.endsWith('/hex')) return textRes('missing', 404);
      if (href.endsWith('/tx/raw') && (options.method || 'GET') === 'POST') {
        broadcasts += 1;
        if (broadcasts === 1) return textRes('rejected', 400);
        const body = JSON.parse(options.body);
        const tx = Transaction.fromHex(body.txhex);
        return textRes(tx.id('hex'));
      }
      return textRes('missing', 404);
    };

    const results = await escrow.settleRecoverableSessions('shutdown');
    const statuses = [sessionA, sessionB].map((id) => escrow.getSession(id).status).sort();
    assert.deepEqual(statuses, ['active', 'settled']);
    assert.equal(results.some((row) => row.status === 'settled'), true);
    const failed = [sessionA, sessionB].find((id) => escrow.getSession(id).status === 'active');
    const recovered = await escrow.settleSession(failed, 'restart');
    assert.equal(recovered.status, 'settled');
  });
});

test('disabled lobby announcements skip both online and offline spends', async () => {
  const previous = process.env.LOBBY_ANNOUNCE;
  process.env.LOBBY_ANNOUNCE = '0';
  try {
    const skippedOnline = await lobby.announceLobby('online');
    const skippedOffline = await lobby.announceLobby('offline');
    assert.equal(skippedOnline.skipped, true);
    assert.equal(skippedOffline.skipped, true);
  } finally {
    if (previous == null) delete process.env.LOBBY_ANNOUNCE;
    else process.env.LOBBY_ANNOUNCE = previous;
  }
});

test('chained live change spends do not require a depth-limited BEEF ancestry walk', async () => {
  await withLiveMocks(async () => textRes('unset', 500), async () => {
    const escrowAddr = chain.escrowAddress();
    const parent = fundingTx(escrowAddr, 80_000, '77');
    const known = new Map([[parent.id('hex'), parent]]);

    globalThis.fetch = async (url, options = {}) => {
      const href = String(url);
      if (href.endsWith('/unspent')) {
        return jsonRes([{ tx_hash: parent.id('hex'), tx_pos: 0, value: 80_000, height: 12 }]);
      }
      if (href.includes('/proof/bump')) return textRes('missing', 404);
      if (href.endsWith('/hex')) {
        const txid = href.split('/tx/')[1]?.replace('/hex', '');
        const tx = known.get(txid);
        if (tx) return textRes(tx.toHex());
        return textRes('missing', 404);
      }
      if (href.endsWith('/tx/raw') && (options.method || 'GET') === 'POST') {
        const body = JSON.parse(options.body);
        const tx = Transaction.fromHex(body.txhex);
        known.set(tx.id('hex'), tx);
        return textRes(tx.id('hex'));
      }
      return textRes('missing', 404);
    };

    let lastTxid = null;
    for (let i = 0; i < 8; i += 1) {
      const paid = await chain.buildAndBroadcastPayout({
        toAddress: PrivateKey.fromRandom().toAddress('testnet'),
        satoshis: 1000,
      });
      lastTxid = paid.txid;
    }
    assert.ok(lastTxid);
    assert.equal(known.size, 9);
  });
});
