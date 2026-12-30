import { P2PKH, PrivateKey, Transaction } from '@bsv/sdk';
import { advertisedBuyInSats, advertisedFragSats, addressNetwork, config, isLocalMode } from './config.js';
import { getDb, metaGet, metaSet } from './db.js';
import {
  beefForTxid,
  buildAndBroadcastLobbyTx,
  fetchLiveRawTxHex,
  fetchWhatsOnChain,
  getEscrowKey,
  listLocalTransactions,
  loadSpendParent,
  lockingScriptForAddress,
  spendableUtxos,
} from './chain.js';
import { computeBuildHash, getServerIdentityKey, serverPubKey } from './identity.js';
import { gameStatus } from './game.js';
import {
  dedupeLobbyAnnouncements,
  lobbyOpReturnScript,
  parseLobbyTransaction,
  paysRegistryAddress,
  signLobbyAnnouncement,
  verifyLobbyAnnouncement,
} from './lobby-protocol.js';

let lastFingerprint = '';
let lastAnnouncedAt = 0;
let refreshTimer = null;

export function lobbyRefreshIntervalMs() {
  return Math.max(15_000, Math.min(config.lobbyRefreshMs, Math.floor(config.lobbyTtlMs / 2)));
}

export function getLobbyRegistryAddress() {
  if (config.lobbyRegistryAddress) return config.lobbyRegistryAddress;
  let wif = metaGet('lobby_registry_wif');
  if (!wif) {
    const key = PrivateKey.fromRandom();
    wif = key.toWif();
    metaSet('lobby_registry_wif', wif);
  }
  return PrivateKey.fromWif(wif).toAddress(addressNetwork());
}

function publicHttpUrl() {
  if (config.publicHttpUrl) return config.publicHttpUrl.replace(/\/$/, '');
  return `http://127.0.0.1:${config.httpPort}`;
}

function publicWsUrl() {
  if (config.publicWsUrl) return config.publicWsUrl;
  return `ws://127.0.0.1:${config.gameWsPort}`;
}

export function currentLobbyFields(status = 'online') {
  const game = gameStatus();
  return {
    name: config.serverName,
    wsUrl: publicWsUrl(),
    httpUrl: publicHttpUrl(),
    mode: config.gameMode,
    map: game.mapName || config.mapName || '',
    buyInSats: advertisedBuyInSats(),
    fragBountySats: advertisedFragSats(),
    maxPlayers: config.maxPlayers,
    serverPubKey: serverPubKey(),
    buildHash: computeBuildHash(),
    status,
    timestamp: Date.now(),
  };
}

function configFingerprint() {
  const fields = currentLobbyFields('online');
  return JSON.stringify({
    ...fields,
    timestamp: 0,
    networkMode: config.networkMode,
    registry: getLobbyRegistryAddress(),
  });
}

async function buildLobbyTransaction(announcement) {
  const payer = getEscrowKey();
  const fromAddress = payer.toAddress(addressNetwork());
  const registryAddress = getLobbyRegistryAddress();
  const utxos = await spendableUtxos(fromAddress);
  if (!utxos.length) throw new Error('Escrow wallet has no spendable outputs for lobby announce');

  const tx = new Transaction();
  let collected = 0;
  const dust = config.lobbyDustSats;
  for (const utxo of utxos) {
    const parent = isLocalMode()
      ? Transaction.fromHexBEEF(beefForTxid(utxo.txid))
      : await loadSpendParent(utxo.txid);
    tx.addInput({
      sourceTransaction: parent,
      sourceOutputIndex: utxo.vout,
      unlockingScriptTemplate: new P2PKH().unlock(payer),
      sequence: 0xffffffff,
    });
    collected += utxo.satoshis;
    if (collected >= dust + config.feeSats + 200) break;
  }
  if (collected < dust + config.feeSats) {
    throw new Error('Escrow cannot fund lobby announcement');
  }
  tx.addOutput({
    lockingScript: lockingScriptForAddress(registryAddress),
    satoshis: dust,
  });
  tx.addOutput({
    lockingScript: lobbyOpReturnScript(announcement),
    satoshis: 0,
  });
  if (collected - dust - config.feeSats >= 1) {
    tx.addP2PKHOutput(fromAddress);
  }
  await tx.fee(config.feeSats);
  await tx.sign();
  return tx;
}

function persistLobbyTx(tx, announcement) {
  getDb().prepare(`
    INSERT INTO lobby_txs(txid, raw_hex, payload_json, server_pubkey, status, timestamp, created_at)
    VALUES(?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(txid) DO UPDATE SET
      raw_hex = excluded.raw_hex,
      payload_json = excluded.payload_json,
      server_pubkey = excluded.server_pubkey,
      status = excluded.status,
      timestamp = excluded.timestamp
  `).run(
    tx.id('hex'),
    tx.toHex(),
    JSON.stringify(announcement),
    announcement.serverPubKey,
    announcement.status,
    announcement.timestamp,
    Date.now(),
  );
}

export async function announceLobby(status = 'online') {
  if (!config.lobbyAnnounce) {
    return { skipped: true, reason: 'LOBBY_ANNOUNCE disabled' };
  }
  const identity = getServerIdentityKey();
  const announcement = signLobbyAnnouncement(identity, currentLobbyFields(status));
  const { tx, accepted } = await buildAndBroadcastLobbyTx(() => buildLobbyTransaction(announcement));
  persistLobbyTx(tx, announcement);
  if (status === 'online') {
    lastFingerprint = configFingerprint();
    lastAnnouncedAt = Date.now();
  }
  invalidateLobbyListCache();
  return {
    txid: accepted.txid || tx.id('hex'),
    announcement,
    registryAddress: getLobbyRegistryAddress(),
  };
}

function readLocalLobbyAnnouncements() {
  const registryScript = lockingScriptForAddress(getLobbyRegistryAddress()).toHex();
  const found = [];
  for (const row of listLocalTransactions()) {
    let tx;
    try {
      tx = Transaction.fromHex(row.raw_hex);
    } catch {
      continue;
    }
    if (!paysRegistryAddress(tx, registryScript)) continue;
    const parsed = parseLobbyTransaction(tx);
    if (!parsed) continue;
    found.push({ txid: row.txid, announcement: parsed });
  }
  const stored = getDb().prepare('SELECT txid, payload_json FROM lobby_txs').all();
  for (const row of stored) {
    try {
      found.push({ txid: row.txid, announcement: JSON.parse(row.payload_json) });
    } catch {
      // Ignore corrupt rows; chain scan remains authoritative.
    }
  }
  return found;
}

const LOBBY_HISTORY_LIMIT = 80;
const LOBBY_LIST_CACHE_MS = 8_000;
let lobbyListCache = { expires: 0, value: null };
let lobbyListInflight = null;

export function invalidateLobbyListCache() {
  lobbyListCache = { expires: 0, value: null };
}

export function resetLobbyLiveState() {
  invalidateLobbyListCache();
  lobbyListInflight = null;
}

function liveNetwork() {
  return config.networkMode === 'main' ? 'main' : 'test';
}

function historyRows(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.result)) return body.result;
  return [];
}

function newestHistoryRows(unconfirmedRows, confirmedRows) {
  const confirmed = [...confirmedRows].sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));
  const seen = new Set();
  const rows = [];
  for (const row of [...unconfirmedRows, ...confirmed]) {
    const txid = row?.tx_hash || row?.txid;
    if (!txid || seen.has(txid)) continue;
    seen.add(txid);
    rows.push(row);
    if (rows.length >= LOBBY_HISTORY_LIMIT) break;
  }
  return rows;
}

async function readLiveLobbyAnnouncements() {
  const registry = getLobbyRegistryAddress();
  const net = liveNetwork();
  const history = await fetchWhatsOnChain(`https://api.whatsonchain.com/v1/bsv/${net}/address/${registry}/history`);
  if (!history.ok) {
    console.error('lobby confirmed history fetch failed', history.status);
    throw new Error(`Lobby history fetch failed ${history.status}`);
  }
  const unconfirmed = await fetchWhatsOnChain(
    `https://api.whatsonchain.com/v1/bsv/${net}/address/${registry}/unconfirmed/history`,
  );
  if (!unconfirmed.ok) {
    console.error('lobby unconfirmed history fetch failed', unconfirmed.status);
  }
  const rows = newestHistoryRows(
    unconfirmed.ok ? historyRows(unconfirmed.body) : [],
    historyRows(history.body),
  );
  const found = [];
  const registryScript = lockingScriptForAddress(registry).toHex();
  for (const row of rows) {
    const txid = row.tx_hash || row.txid;
    if (!txid) continue;
    let hex;
    try {
      hex = await fetchLiveRawTxHex(txid);
    } catch (err) {
      console.error('lobby tx hex fetch failed', txid, err.message || err);
      continue;
    }
    let tx;
    try {
      tx = Transaction.fromHex(hex);
    } catch (err) {
      console.error('lobby tx parse failed', txid, err.message || err);
      continue;
    }
    if (!paysRegistryAddress(tx, registryScript)) continue;
    const parsed = parseLobbyTransaction(tx);
    if (!parsed) continue;
    found.push({ txid, announcement: parsed });
  }
  return found;
}

async function listLiveLobbyServers() {
  if (lobbyListCache.value && Date.now() < lobbyListCache.expires) {
    return lobbyListCache.value;
  }
  if (lobbyListInflight) return lobbyListInflight;
  lobbyListInflight = (async () => {
    const raw = await readLiveLobbyAnnouncements();
    const servers = dedupeLobbyAnnouncements(raw, { ttlMs: config.lobbyTtlMs });
    const value = {
      registryAddress: getLobbyRegistryAddress(),
      ttlMs: config.lobbyTtlMs,
      localSpv: false,
      servers,
    };
    lobbyListCache = { expires: Date.now() + LOBBY_LIST_CACHE_MS, value };
    return value;
  })();
  try {
    return await lobbyListInflight;
  } finally {
    lobbyListInflight = null;
  }
}

export async function listLobbyServers() {
  if (!isLocalMode()) return listLiveLobbyServers();
  const raw = readLocalLobbyAnnouncements();
  const servers = dedupeLobbyAnnouncements(raw, { ttlMs: config.lobbyTtlMs });
  return {
    registryAddress: getLobbyRegistryAddress(),
    ttlMs: config.lobbyTtlMs,
    localSpv: true,
    servers,
  };
}

export function verifyStoredAnnouncement(announcement) {
  return verifyLobbyAnnouncement(announcement);
}

export async function refreshLobbyIfNeeded(now = Date.now()) {
  const fingerprint = configFingerprint();
  const due = !lastAnnouncedAt || (now - lastAnnouncedAt >= lobbyRefreshIntervalMs());
  if (fingerprint === lastFingerprint && !due) return null;
  return announceLobby('online');
}

export function startLobbyAnnouncer() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    refreshLobbyIfNeeded().catch((err) => console.error('lobby refresh failed', err));
  }, lobbyRefreshIntervalMs());
  return refreshTimer;
}

export function stopLobbyAnnouncer() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
}
