import {
  P2PKH,
  PrivateKey,
  PublicKey,
  Signature,
  Transaction,
} from '@bsv/sdk';

const STORAGE_KEY = 'bsv-quake-wif';

export function loadStoredWif() {
  return localStorage.getItem(STORAGE_KEY) || '';
}

export function storeWif(wif) {
  localStorage.setItem(STORAGE_KEY, wif);
}

export function clearWif() {
  localStorage.removeItem(STORAGE_KEY);
}

export function walletFromWif(wif, networkMode) {
  const key = PrivateKey.fromWif(wif.trim());
  const network = networkMode === 'main' ? 'mainnet' : 'testnet';
  return {
    wif: key.toWif(networkMode === 'main' ? undefined : [0xef]),
    address: key.toAddress(network),
    pubkey: key.toPublicKey().toString(),
    key,
  };
}

export function generateWallet(networkMode) {
  const key = PrivateKey.fromRandom();
  const wif = key.toWif(networkMode === 'main' ? undefined : [0xef]);
  return walletFromWif(wif, networkMode);
}

export function signChallenge(wallet, message) {
  const sig = wallet.key.sign(message, 'utf8');
  return sig.toDER('hex');
}

export const BUYIN_ANCESTRY_MAX_DEPTH = 6;
export const BUYIN_ANCESTRY_MAX_NODES = 24;

function txidOf(tx) {
  if (!tx) return '';
  if (typeof tx.id === 'function') return tx.id('hex');
  return String(tx.txid || '');
}

export function sortBuyInUtxos(utxos) {
  return [...utxos].sort((a, b) => {
    const aConfirmed = Number(a.height) > 0 ? 1 : 0;
    const bConfirmed = Number(b.height) > 0 ? 1 : 0;
    if (aConfirmed !== bConfirmed) return bConfirmed - aConfirmed;
    if (b.satoshis !== a.satoshis) return b.satoshis - a.satoshis;
    return String(a.txid || '').localeCompare(String(b.txid || ''));
  });
}

function walkAncestry(tx, depth, path, nodes, proven, ids) {
  if (!tx) throw new Error('BEEF missing ancestor transaction');
  if (depth > BUYIN_ANCESTRY_MAX_DEPTH) throw new Error('BEEF ancestry walk exceeded depth limit');
  const txid = txidOf(tx);
  if (!txid) throw new Error('BEEF ancestor is missing a txid');
  if (path.has(txid)) throw new Error(`BEEF ancestry cycle at ${txid}`);
  if (proven.has(txid)) return;
  nodes.count += 1;
  ids.add(txid);
  if (nodes.count > BUYIN_ANCESTRY_MAX_NODES) throw new Error('BEEF ancestry walk exceeded node limit');
  path.add(txid);
  try {
    if (tx.merklePath) {
      proven.add(txid);
      return;
    }
    if (!tx.inputs?.length) throw new Error('BEEF missing merkle proof ancestry');
    for (const input of tx.inputs) {
      const parentId = input.sourceTXID || txidOf(input.sourceTransaction);
      if (!parentId || parentId === '00'.repeat(32)) {
        throw new Error('BEEF payment cannot spend a coinbase-style input');
      }
      if (!input.sourceTransaction) throw new Error(`BEEF missing parent transaction ${parentId}`);
      walkAncestry(input.sourceTransaction, depth + 1, path, nodes, proven, ids);
    }
    proven.add(txid);
  } finally {
    path.delete(txid);
  }
}

export function measureBeefAncestry(beefHex) {
  const tx = Transaction.fromHexBEEF(beefHex);
  const path = new Set();
  const proven = new Set();
  const nodes = { count: 0 };
  const ids = new Set();
  let maxDepth = 0;
  if (tx.merklePath) {
    ids.add(txidOf(tx));
    return { depth: 0, nodes: 1, ids };
  }
  for (const input of tx.inputs || []) {
    if (!input.sourceTransaction) {
      throw new Error(`BEEF missing parent transaction ${input.sourceTXID || ''}`);
    }
    walkAncestry(input.sourceTransaction, 1, path, nodes, proven, ids);
    maxDepth = Math.max(maxDepth, 1);
  }
  return { depth: maxDepth, nodes: nodes.count, ids };
}

function ancestryFits(existingIds, nextIds) {
  const merged = new Set(existingIds);
  for (const id of nextIds) merged.add(id);
  return merged.size <= BUYIN_ANCESTRY_MAX_NODES;
}

export async function collectBuyInCoins({ utxos, loadBeef, buyInSats, feeSats }) {
  if (!utxos.length) throw new Error('No spendable outputs. Use the local faucet or fund this address.');
  const parentBeefByTxid = {};
  const selected = [];
  const ancestryIds = new Set();
  let collected = 0;
  const target = buyInSats + feeSats;
  for (const utxo of sortBuyInUtxos(utxos)) {
    if (collected >= target + 200) break;
    let beef = parentBeefByTxid[utxo.txid];
    if (!beef) {
      try {
        beef = await loadBeef(utxo.txid);
        const measured = measureBeefAncestry(beef);
        if (!ancestryFits(ancestryIds, measured.ids)) continue;
        parentBeefByTxid[utxo.txid] = beef;
        for (const id of measured.ids) ancestryIds.add(id);
      } catch {
        continue;
      }
    }
    selected.push(utxo);
    collected += utxo.satoshis;
  }
  if (collected < target) throw new Error('Insufficient balance for buy-in and fee');
  return { utxos: selected, parentBeefByTxid };
}

export async function buildBuyInBeef({ wallet, utxos, parentBeefByTxid, escrowAddress, buyInSats, feeSats }) {
  if (!utxos.length) throw new Error('No spendable outputs. Use the local faucet or fund this address.');
  const tx = new Transaction();
  let collected = 0;
  for (const utxo of sortBuyInUtxos(utxos)) {
    const parentHex = parentBeefByTxid[utxo.txid];
    if (!parentHex) continue;
    let parent;
    try {
      parent = Transaction.fromHexBEEF(parentHex);
    } catch {
      continue;
    }
    tx.addInput({
      sourceTransaction: parent,
      sourceOutputIndex: utxo.vout,
      unlockingScriptTemplate: new P2PKH().unlock(wallet.key),
      sequence: 0xffffffff,
    });
    collected += utxo.satoshis;
    if (collected >= buyInSats + feeSats + 200) break;
  }
  if (collected < buyInSats + feeSats) throw new Error('Insufficient balance for buy-in and fee');
  tx.addP2PKHOutput(escrowAddress, buyInSats);
  tx.addP2PKHOutput(wallet.address);
  await tx.fee(feeSats);
  await tx.sign();
  return { txid: tx.id('hex'), beef: tx.toHexBEEF() };
}

export async function verifyPayoutBeef(beefHex, tracker) {
  const tx = Transaction.fromHexBEEF(beefHex);
  const ok = await tx.verify(tracker);
  return { ok, txid: tx.id('hex') };
}

function canonicalLobbyPayload(input) {
  return JSON.stringify({
    name: String(input.name || ''),
    wsUrl: String(input.wsUrl || ''),
    httpUrl: String(input.httpUrl || ''),
    mode: String(input.mode || ''),
    map: String(input.map || ''),
    buyInSats: Number(input.buyInSats),
    fragBountySats: Number(input.fragBountySats),
    maxPlayers: Number(input.maxPlayers),
    serverPubKey: String(input.serverPubKey || ''),
    buildHash: String(input.buildHash || ''),
    status: String(input.status || ''),
    timestamp: Number(input.timestamp),
  });
}

function parseAbsoluteUrl(value) {
  try {
    return new URL(String(value || ''));
  } catch {
    return null;
  }
}

function isSafeHttpUrl(value) {
  const url = parseAbsoluteUrl(value);
  return Boolean(url && (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname && !url.username && !url.password);
}

function isSafeWsUrl(value) {
  const url = parseAbsoluteUrl(value);
  return Boolean(url && (url.protocol === 'ws:' || url.protocol === 'wss:') && url.hostname && !url.username && !url.password);
}

export function verifyLobbyAnnouncement(announcement) {
  if (!isSafeHttpUrl(announcement?.httpUrl) || !isSafeWsUrl(announcement?.wsUrl)) return false;
  const key = PublicKey.fromString(announcement.serverPubKey);
  const sig = Signature.fromDER(String(announcement.signature), 'hex');
  return key.verify(canonicalLobbyPayload(announcement), sig, 'utf8');
}

export function verifyHandshake(handshake, expected = {}) {
  const canonical = JSON.stringify({
    serverPubKey: handshake.serverPubKey,
    buildHash: handshake.buildHash,
    mode: handshake.mode,
    map: handshake.map,
    buyInSats: handshake.buyInSats,
    fragBountySats: handshake.fragBountySats,
    nonce: handshake.nonce,
    timestamp: handshake.timestamp,
  });
  const key = PublicKey.fromString(handshake.serverPubKey);
  const sig = Signature.fromDER(String(handshake.signature), 'hex');
  if (!key.verify(canonical, sig, 'utf8')) return false;
  if (expected.serverPubKey && expected.serverPubKey !== handshake.serverPubKey) return false;
  if (expected.buildHash && expected.buildHash !== handshake.buildHash) return false;
  if (expected.mode && expected.mode !== handshake.mode) return false;
  return true;
}
