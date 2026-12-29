import test from 'node:test';
import assert from 'node:assert/strict';
import { PrivateKey, Transaction } from '@bsv/sdk';
import { useTempDb } from './helpers.js';

useTempDb();
const { getDb, closeDb } = await import('../server/db.js');
const chain = await import('../server/chain.js');
const protocol = await import('../server/lobby-protocol.js');
const lobby = await import('../server/lobby.js');
const { getServerIdentityKey, serverPubKey } = await import('../server/identity.js');

test.after(() => closeDb());

function sampleFields(overrides = {}) {
  return {
    name: 'Arena One',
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
    ...overrides,
  };
}

test('lobby OP_RETURN round-trips a signed announcement', () => {
  getDb();
  const signed = protocol.signLobbyAnnouncement(getServerIdentityKey(), sampleFields());
  const script = protocol.lobbyOpReturnScript(signed);
  const parsed = protocol.parseLobbyOpReturn(script);
  assert.equal(parsed.name, 'Arena One');
  const verified = protocol.verifyLobbyAnnouncement(parsed);
  assert.equal(verified.serverPubKey, signed.serverPubKey);
  assert.equal(verified.signature, signed.signature);
});

test('spoofed lobby signatures are rejected', () => {
  const signed = protocol.signLobbyAnnouncement(getServerIdentityKey(), sampleFields());
  const attacker = PrivateKey.fromRandom();
  const forged = {
    ...signed,
    name: 'Hijacked',
    signature: attacker.sign(protocol.canonicalLobbyPayload({ ...signed, name: 'Hijacked' }), 'utf8').toDER('hex'),
  };
  assert.throws(() => protocol.verifyLobbyAnnouncement(forged), /signature verification failed/);

  const tampered = { ...signed, buyInSats: 1 };
  assert.throws(() => protocol.verifyLobbyAnnouncement(tampered), /signature verification failed/);
});

test('TTL, offline, and serverPubKey dedupe keep the latest valid listing', () => {
  const key = getServerIdentityKey();
  const older = protocol.signLobbyAnnouncement(key, sampleFields({ timestamp: Date.now() - 1000, name: 'Old' }));
  const newer = protocol.signLobbyAnnouncement(key, sampleFields({ timestamp: Date.now(), name: 'New' }));
  const offline = protocol.signLobbyAnnouncement(key, sampleFields({ timestamp: Date.now() + 10, status: 'offline' }));
  const stale = protocol.signLobbyAnnouncement(key, sampleFields({ timestamp: Date.now() - 60_000, name: 'Stale' }));

  const live = protocol.dedupeLobbyAnnouncements(
    [older, newer, stale],
    { ttlMs: 30_000, now: Date.now() },
  );
  assert.equal(live.length, 1);
  assert.equal(live[0].name, 'New');

  const gone = protocol.dedupeLobbyAnnouncements(
    [newer, offline],
    { ttlMs: 30_000, now: Date.now() + 20 },
  );
  assert.equal(gone.length, 0);
});

test('local SPV lobby announce writes a registry tx that the browser listing can verify', async () => {
  getDb();
  await chain.initChain();
  const announced = await lobby.announceLobby('online');
  assert.ok(announced.txid);
  const listed = await lobby.listLobbyServers();
  assert.equal(listed.localSpv, true);
  assert.equal(listed.servers.length, 1);
  assert.equal(listed.servers[0].serverPubKey, serverPubKey());
  assert.equal(listed.servers[0].status, 'online');
  protocol.verifyLobbyAnnouncement(listed.servers[0]);

  const tx = Transaction.fromHex(
    getDb().prepare('SELECT raw_hex FROM chain_txs WHERE txid = ?').get(announced.txid).raw_hex,
  );
  const parsed = protocol.parseLobbyTransaction(tx);
  assert.equal(parsed.httpUrl, announced.announcement.httpUrl);

  await lobby.announceLobby('offline');
  const after = await lobby.listLobbyServers();
  assert.equal(after.servers.length, 0);
});

test('javascript and other non-http lobby URLs are rejected even when self-signed', () => {
  getDb();
  const attacker = PrivateKey.fromRandom();
  const fields = sampleFields({
    serverPubKey: attacker.toPublicKey().toString(),
    httpUrl: 'javascript:alert(1)',
    wsUrl: 'ws://127.0.0.1:27960',
  });
  const signature = attacker.sign(protocol.canonicalLobbyPayload(fields), 'utf8').toDER('hex');
  assert.throws(() => protocol.verifyLobbyAnnouncement({ ...fields, signature }), /httpUrl/);
  assert.throws(
    () => protocol.signLobbyAnnouncement(getServerIdentityKey(), sampleFields({ httpUrl: 'javascript:alert(document.domain)' })),
    /httpUrl/,
  );
  assert.throws(
    () => protocol.validateLobbyFields(sampleFields({ wsUrl: 'javascript:alert(1)' })),
    /wsUrl/,
  );
  assert.equal(protocol.isSafeHttpUrl('https://arena.example:8080'), true);
  assert.equal(protocol.isSafeWsUrl('wss://arena.example:27960'), true);
  assert.equal(protocol.isSafeHttpUrl('ftp://arena.example'), false);
});

test('a live lobby listing is re-announced before TTL even without config changes', async () => {
  getDb();
  await chain.initChain();
  const first = await lobby.announceLobby('online');
  assert.ok(first.txid);

  const skipped = await lobby.refreshLobbyIfNeeded();
  assert.equal(skipped, null);

  const refreshEvery = lobby.lobbyRefreshIntervalMs();
  assert.ok(refreshEvery < 15 * 60 * 1000);
  const renewed = await lobby.refreshLobbyIfNeeded(Date.now() + refreshEvery);
  assert.ok(renewed?.txid);
  assert.notEqual(renewed.txid, first.txid);

  const listed = await lobby.listLobbyServers();
  assert.equal(listed.servers.length, 1);
  assert.equal(listed.servers[0].serverPubKey, serverPubKey());

  const again = await lobby.refreshLobbyIfNeeded();
  assert.equal(again, null);

  await lobby.announceLobby('offline');
});
