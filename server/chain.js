import {
  ARC,
  MerklePath,
  P2PKH,
  PrivateKey,
  Transaction,
  UnlockingScript,
  WhatsOnChain,
  WhatsOnChainBroadcaster,
} from '@bsv/sdk';
import { addressNetwork, config, isLocalMode } from './config.js';
import { getDb, metaGet, metaSet } from './db.js';

function addressPrefix() {
  return addressNetwork();
}

export function lockingScriptForAddress(address) {
  return new P2PKH().lock(address);
}

export function outputPaysAddress(output, address) {
  const expected = lockingScriptForAddress(address).toHex();
  return output.lockingScript.toHex() === expected;
}

class LocalChainTracker {
  async currentHeight() {
    const row = getDb().prepare('SELECT MAX(height) AS h FROM chain_blocks').get();
    return row?.h || 0;
  }

  async isValidRootForHeight(root, height) {
    const row = getDb().prepare('SELECT merkle_root FROM chain_blocks WHERE height = ?').get(height);
    return Boolean(row && row.merkle_root === root);
  }
}

function retryingWhatsOnChainClient() {
  return {
    async request(url, options = {}) {
      let lastStatus = 0;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const res = await fetch(url, {
          method: options.method || 'GET',
          headers: options.headers,
          body: options.data === undefined ? undefined : JSON.stringify(options.data),
        });
        lastStatus = res.status;
        if (res.status === 429) {
          await new Promise((resolve) => setTimeout(resolve, 750 * (2 ** attempt)));
          continue;
        }
        const text = await res.text();
        let data = text;
        try {
          data = text ? JSON.parse(text) : text;
        } catch {
          data = text;
        }
        return { ok: res.ok, status: res.status, statusText: res.statusText, data };
      }
      return { ok: false, status: lastStatus || 429, statusText: 'Too Many Requests', data: null };
    },
  };
}

export function getChainTracker() {
  if (isLocalMode()) return new LocalChainTracker();
  const net = config.networkMode === 'main' ? 'main' : 'test';
  return new WhatsOnChain(net, { httpClient: retryingWhatsOnChainClient() });
}

export async function chainHeight() {
  return getChainTracker().currentHeight();
}

export async function chainRootValid(root, height) {
  return getChainTracker().isValidRootForHeight(root, height);
}

function coinbaseTx(address, sats, tag) {
  const tx = new Transaction();
  tx.addInput({
    sourceTXID: '00'.repeat(32),
    sourceOutputIndex: 0xffffffff,
    unlockingScript: new UnlockingScript([{ op: 0 }, { data: [(tag & 0xff), ((tag >> 8) & 0xff), ((tag >> 16) & 0xff)] }]),
    sequence: 0xffffffff,
  });
  tx.addOutput({
    lockingScript: lockingScriptForAddress(address),
    satoshis: sats,
  });
  return tx;
}

function persistTx(tx, height, mined) {
  getDb().prepare(`
    INSERT INTO chain_txs(txid, raw_hex, height, mined) VALUES(?, ?, ?, ?)
    ON CONFLICT(txid) DO UPDATE SET raw_hex = excluded.raw_hex, height = excluded.height, mined = excluded.mined
  `).run(tx.id('hex'), tx.toHex(), height, mined ? 1 : 0);
}

function loadTx(txid) {
  const row = getDb().prepare('SELECT raw_hex, height, mined FROM chain_txs WHERE txid = ?').get(txid);
  if (!row) return null;
  const tx = Transaction.fromHex(row.raw_hex);
  if (row.mined && row.height != null) {
    tx.merklePath = merklePathFor(txid, row.height);
  }
  return tx;
}

function merklePathFor(txid, height) {
  const rows = getDb().prepare('SELECT txid FROM chain_txs WHERE height = ? ORDER BY txid').all(height);
  // Stable order: coinbase first if present, then the subject. We store insertion via a companion table? 
  // We persist path hex in meta key path:<txid>
  const stored = metaGet(`path:${txid}`);
  if (stored) return MerklePath.fromHex(stored);
  if (rows.length === 1) return MerklePath.fromCoinbaseTxidAndHeight(txid, height);
  throw new Error(`Missing merkle path for ${txid}`);
}

function storePath(tx, path) {
  tx.merklePath = path;
  metaSet(`path:${tx.id('hex')}`, path.toHex());
}

export function getOrCreateLocalTreasury() {
  let wif = metaGet('local_treasury_wif');
  if (!wif) {
    const key = PrivateKey.fromRandom();
    wif = key.toWif();
    metaSet('local_treasury_wif', wif);
  }
  return PrivateKey.fromWif(wif);
}

export function getEscrowKey() {
  if (config.serverWif) return PrivateKey.fromWif(config.serverWif);
  let wif = metaGet('escrow_wif');
  if (!wif) {
    const key = PrivateKey.fromRandom();
    wif = key.toWif();
    metaSet('escrow_wif', wif);
  }
  return PrivateKey.fromWif(wif);
}

export function escrowAddress() {
  return getEscrowKey().toAddress(addressPrefix());
}

async function ensureLocalGenesis() {
  if (!isLocalMode()) return;
  const existing = getDb().prepare('SELECT height FROM chain_blocks WHERE height = 1').get();
  if (existing) return;
  const treasury = getOrCreateLocalTreasury();
  const genesis = coinbaseTx(treasury.toAddress(addressPrefix()), 100_000_000, 1);
  const path = MerklePath.fromCoinbaseTxidAndHeight(genesis.id('hex'), 1);
  storePath(genesis, path);
  persistTx(genesis, 1, true);
  getDb().prepare('INSERT INTO chain_blocks(height, merkle_root) VALUES(?, ?)').run(1, path.computeRoot(genesis.id('hex')));
  // Keep the tip far enough ahead that the genesis coinbase is mature.
  metaSet('local_tip', '120');
  getDb().prepare('INSERT INTO chain_blocks(height, merkle_root) VALUES(?, ?)').run(120, path.computeRoot(genesis.id('hex')));
}

function nextLocalHeight() {
  const tip = Number(metaGet('local_tip') || '120');
  const height = tip + 1;
  metaSet('local_tip', String(height));
  return height;
}

async function ensureEscrowFeeReserve() {
  if (!isLocalMode()) return;
  const address = escrowAddress();
  const balance = localUtxos(address).reduce((sum, utxo) => sum + utxo.satoshis, 0);
  if (balance >= 50000) return;
  await faucetTo(address, 100000);
}

export async function initChain() {
  await ensureLocalGenesis();
  await ensureEscrowFeeReserve();
}

function hydrateParents(tx) {
  for (const input of tx.inputs) {
    const parentId = input.sourceTXID || input.sourceTransaction?.id('hex');
    if (!parentId || parentId === '00'.repeat(32)) continue;
    const parent = loadTx(parentId);
    if (parent) input.sourceTransaction = parent;
  }
  return tx;
}

export function localUtxos(address) {
  const script = lockingScriptForAddress(address).toHex();
  const rows = getDb().prepare('SELECT txid, raw_hex, height, mined FROM chain_txs WHERE mined = 1').all();
  const spent = new Set(getDb().prepare('SELECT outpoint FROM spent_outpoints').all().map((r) => r.outpoint));
  const utxos = [];
  for (const row of rows) {
    const tx = Transaction.fromHex(row.raw_hex);
    tx.outputs.forEach((out, vout) => {
      const outpoint = `${row.txid}:${vout}`;
      if (spent.has(outpoint)) return;
      if (out.lockingScript.toHex() !== script) return;
      utxos.push({
        txid: row.txid,
        vout,
        satoshis: out.satoshis,
        height: row.height,
      });
    });
  }
  return utxos;
}

export function beefForTxid(txid) {
  const tx = loadTx(txid);
  if (!tx) throw new Error(`Unknown tx ${txid}`);
  hydrateParents(tx);
  // Attach merkle paths on ancestors that are mined.
  const stack = [tx];
  while (stack.length) {
    const cur = stack.pop();
    for (const input of cur.inputs) {
      if (input.sourceTransaction) {
        const parentId = input.sourceTransaction.id('hex');
        const loaded = loadTx(parentId);
        if (loaded) {
          input.sourceTransaction = loaded;
          stack.push(loaded);
        }
      }
    }
  }
  return tx.toHexBEEF();
}

export async function mineLocal(tx) {
  if (!isLocalMode()) throw new Error('mineLocal is only available in local mode');
  hydrateParents(tx);
  const height = nextLocalHeight();
  const treasury = getOrCreateLocalTreasury();
  const cb = coinbaseTx(treasury.toAddress(addressPrefix()), 1, height);
  const path = new MerklePath(height, [[
    { offset: 0, hash: cb.id('hex'), txid: true },
    { offset: 1, hash: tx.id('hex'), txid: true },
  ]]);
  storePath(cb, path);
  storePath(tx, path);
  persistTx(cb, height, true);
  persistTx(tx, height, true);
  const root = path.computeRoot(tx.id('hex'));
  getDb().prepare('INSERT INTO chain_blocks(height, merkle_root) VALUES(?, ?)').run(height, root);

  for (const input of tx.inputs) {
    const parentId = input.sourceTXID || input.sourceTransaction?.id('hex');
    if (!parentId || parentId === '00'.repeat(32)) continue;
    getDb().prepare('INSERT OR REPLACE INTO spent_outpoints(outpoint, spending_txid) VALUES(?, ?)').run(
      `${parentId}:${input.sourceOutputIndex}`,
      tx.id('hex'),
    );
  }
  return { txid: tx.id('hex'), height, beef: beefForTxid(tx.id('hex')) };
}

export async function faucetTo(address, sats = config.faucetSats) {
  if (!isLocalMode()) throw new Error('Local faucet is only available in NETWORK_MODE=local');
  await ensureLocalGenesis();
  const treasury = getOrCreateLocalTreasury();
  const utxos = localUtxos(treasury.toAddress(addressPrefix())).sort((a, b) => b.satoshis - a.satoshis);
  if (!utxos.length) throw new Error('Local treasury has no UTXOs');
  const tx = new Transaction();
  let collected = 0;
  for (const utxo of utxos) {
    const parent = loadTx(utxo.txid);
    hydrateParents(parent);
    tx.addInput({
      sourceTransaction: parent,
      sourceOutputIndex: utxo.vout,
      unlockingScriptTemplate: new P2PKH().unlock(treasury),
      sequence: 0xffffffff,
    });
    collected += utxo.satoshis;
    if (collected >= sats + config.feeSats + 200) break;
  }
  if (collected < sats + config.feeSats) throw new Error('Local treasury cannot fund faucet');
  tx.addP2PKHOutput(address, sats);
  tx.addP2PKHOutput(treasury.toAddress(addressPrefix()));
  await tx.fee(config.feeSats);
  await tx.sign();
  return mineLocal(tx);
}

export async function acceptIncomingTx(tx) {
  const txid = tx.id('hex');
  const existing = getDb().prepare('SELECT mined FROM chain_txs WHERE txid = ?').get(txid);
  if (existing?.mined) return { txid, already: true };
  if (isLocalMode()) return mineLocal(tx);
  return broadcastTx(tx);
}

const BEEF_ANCESTRY_MAX_DEPTH = 6;
const BEEF_ANCESTRY_MAX_NODES = 24;

function txidOf(tx) {
  if (!tx) return '';
  if (typeof tx.id === 'function') return tx.id('hex');
  return String(tx.txid || '');
}

function walkProvenAncestry(tx, { depth, path, nodes, proven }) {
  if (!tx) throw new Error('BEEF missing ancestor transaction');
  if (depth > BEEF_ANCESTRY_MAX_DEPTH) {
    throw new Error('BEEF ancestry walk exceeded depth limit');
  }
  const txid = txidOf(tx);
  if (!txid) throw new Error('BEEF ancestor is missing a txid');
  if (path.has(txid)) throw new Error(`BEEF ancestry cycle at ${txid}`);
  if (proven.has(txid)) return true;
  nodes.count += 1;
  if (nodes.count > BEEF_ANCESTRY_MAX_NODES) {
    throw new Error('BEEF ancestry walk exceeded node limit');
  }

  path.add(txid);
  try {
    if (tx.merklePath) {
      proven.add(txid);
      return true;
    }
    if (!tx.inputs?.length) {
      throw new Error('BEEF missing merkle proof ancestry');
    }
    for (const input of tx.inputs) {
      const parentId = input.sourceTXID || txidOf(input.sourceTransaction);
      if (!parentId || parentId === '00'.repeat(32)) {
        throw new Error('BEEF payment cannot spend a coinbase-style input');
      }
      if (!input.sourceTransaction) {
        throw new Error(`BEEF missing parent transaction ${parentId}`);
      }
      if (txidOf(input.sourceTransaction) !== parentId) {
        throw new Error('BEEF parent txid mismatch');
      }
      const parentOut = input.sourceTransaction.outputs?.[input.sourceOutputIndex];
      if (!parentOut) throw new Error('BEEF parent output missing');
      if (!walkProvenAncestry(input.sourceTransaction, { depth: depth + 1, path, nodes, proven })) {
        throw new Error('BEEF missing merkle proof ancestry');
      }
    }
    proven.add(txid);
    return true;
  } finally {
    path.delete(txid);
  }
}

export function assertBeefAncestry(tx) {
  if (!tx?.inputs?.length) throw new Error('BEEF transaction has no inputs');
  const path = new Set();
  const proven = new Set();
  const nodes = { count: 0 };
  for (const input of tx.inputs) {
    const parentId = input.sourceTXID || txidOf(input.sourceTransaction);
    if (!parentId || parentId === '00'.repeat(32)) {
      throw new Error('BEEF payment cannot spend a coinbase-style input');
    }
    if (!input.sourceTransaction) {
      throw new Error(`BEEF missing parent transaction ${parentId}`);
    }
    if (txidOf(input.sourceTransaction) !== parentId) {
      throw new Error('BEEF parent txid mismatch');
    }
    const parentOut = input.sourceTransaction.outputs?.[input.sourceOutputIndex];
    if (!parentOut) throw new Error('BEEF parent output missing');
    if (!walkProvenAncestry(input.sourceTransaction, { depth: 1, path, nodes, proven })) {
      throw new Error('BEEF missing merkle proof ancestry');
    }
  }
}

export async function verifyBeefPayment({ beefHex, expectedAddress, minimumSats, exactSats }) {
  const tracker = getChainTracker();
  const beefBytes = typeof beefHex === 'string' ? beefHex : beefHex;
  let tx;
  try {
    tx = Transaction.fromHexBEEF(beefBytes);
  } catch (err) {
    throw new Error(`BEEF parse failed: ${err.message || err}`);
  }
  assertBeefAncestry(tx);
  const beefOk = await tx.verify(tracker);
  if (!beefOk) throw new Error('BEEF SPV verification failed');

  const expectedScript = lockingScriptForAddress(expectedAddress).toHex();
  let paid = 0;
  let matchingOutputs = 0;
  for (const output of tx.outputs) {
    if (output.lockingScript.toHex() === expectedScript) {
      paid += output.satoshis || 0;
      matchingOutputs += 1;
    }
  }
  if (matchingOutputs < 1) {
    throw new Error('Payment locking script does not match the escrow address');
  }
  if (exactSats != null) {
    if (paid !== exactSats) {
      throw new Error(`Payment amount mismatch: got ${paid}, need exactly ${exactSats}`);
    }
  } else if (paid < minimumSats) {
    throw new Error(`Payment too small: got ${paid}, need ${minimumSats}`);
  }
  return { tx, txid: tx.id('hex'), paid };
}

const RAW_TX_CACHE_LIMIT = 512;
const rawTxCache = new Map();
const escrowSpentOutpoints = new Set();
const escrowCreatedOutputs = [];
const escrowKnownTxs = new Map();
let escrowSpendTail = Promise.resolve();

function outpointKey(txid, vout) {
  return `${txid}:${vout}`;
}

function cacheRawTx(txid, hex) {
  if (!txid || !hex) return;
  if (rawTxCache.has(txid)) rawTxCache.delete(txid);
  rawTxCache.set(txid, hex);
  while (rawTxCache.size > RAW_TX_CACHE_LIMIT) {
    const oldest = rawTxCache.keys().next().value;
    rawTxCache.delete(oldest);
  }
}

function cachedRawTx(txid) {
  const hex = rawTxCache.get(txid);
  if (!hex) return null;
  rawTxCache.delete(txid);
  rawTxCache.set(txid, hex);
  return hex;
}

export function resetLiveChainCaches() {
  rawTxCache.clear();
  escrowSpentOutpoints.clear();
  escrowCreatedOutputs.length = 0;
  escrowKnownTxs.clear();
}

export function withEscrowSpend(work) {
  const run = escrowSpendTail.then(work, work);
  escrowSpendTail = run.then(() => undefined, () => undefined);
  return run;
}

function rememberEscrowSpend(tx, fromAddress) {
  const txid = tx.id('hex');
  if (escrowKnownTxs.has(txid)) {
    return;
  }
  escrowKnownTxs.set(txid, tx);
  for (const input of tx.inputs) {
    const parentId = input.sourceTXID || input.sourceTransaction?.id('hex');
    if (!parentId || parentId === '00'.repeat(32)) continue;
    escrowSpentOutpoints.add(outpointKey(parentId, input.sourceOutputIndex));
  }
  tx.outputs.forEach((output, vout) => {
    if ((output.satoshis || 0) < 1) return;
    if (!outputPaysAddress(output, fromAddress)) return;
    escrowCreatedOutputs.push({
      txid,
      vout,
      satoshis: output.satoshis,
      height: 0,
      address: fromAddress,
    });
  });
}

function forgetEscrowSpend(tx, fromAddress) {
  const txid = tx.id('hex');
  escrowKnownTxs.delete(txid);
  for (const input of tx.inputs) {
    const parentId = input.sourceTXID || input.sourceTransaction?.id('hex');
    if (!parentId || parentId === '00'.repeat(32)) continue;
    escrowSpentOutpoints.delete(outpointKey(parentId, input.sourceOutputIndex));
  }
  for (let i = escrowCreatedOutputs.length - 1; i >= 0; i -= 1) {
    if (escrowCreatedOutputs[i].txid === txid && escrowCreatedOutputs[i].address === fromAddress) {
      escrowCreatedOutputs.splice(i, 1);
    }
  }
}

function mergeEscrowUtxos(address, remote) {
  const seen = new Set();
  const merged = [];
  for (const utxo of remote) {
    const key = outpointKey(utxo.txid, utxo.vout);
    if (escrowSpentOutpoints.has(key) || seen.has(key)) continue;
    seen.add(key);
    merged.push(utxo);
  }
  for (const utxo of escrowCreatedOutputs) {
    if (utxo.address !== address) continue;
    const key = outpointKey(utxo.txid, utxo.vout);
    if (escrowSpentOutpoints.has(key) || seen.has(key)) continue;
    seen.add(key);
    merged.push({
      txid: utxo.txid,
      vout: utxo.vout,
      satoshis: utxo.satoshis,
      height: utxo.height,
    });
  }
  return merged.sort((a, b) => b.satoshis - a.satoshis);
}

export async function walletBalance(address) {
  if (isLocalMode()) {
    return localUtxos(address).reduce((sum, utxo) => sum + utxo.satoshis, 0);
  }
  const utxos = mergeEscrowUtxos(address, await fetchLiveUtxos(address));
  return utxos.reduce((sum, utxo) => sum + utxo.satoshis, 0);
}

export async function spendableUtxos(address) {
  if (isLocalMode()) return localUtxos(address).sort((a, b) => b.satoshis - a.satoshis);
  return mergeEscrowUtxos(address, await fetchLiveUtxos(address));
}

export async function loadParentTransaction(txid) {
  if (isLocalMode()) {
    const parent = loadTx(txid);
    if (!parent) throw new Error(`Unknown tx ${txid}`);
    return hydrateParents(parent);
  }
  return fetchLiveParent(txid);
}

export async function loadSpendParent(txid) {
  if (escrowKnownTxs.has(txid)) return escrowKnownTxs.get(txid);
  if (isLocalMode()) {
    const parent = loadTx(txid);
    if (!parent) throw new Error(`Unknown tx ${txid}`);
    return hydrateParents(parent);
  }
  const hex = await fetchLiveRawTxHex(txid);
  const tx = Transaction.fromHex(hex);
  escrowKnownTxs.set(txid, tx);
  return tx;
}

export function listLocalTransactions() {
  return getDb().prepare('SELECT txid, raw_hex, height, mined FROM chain_txs WHERE mined = 1').all();
}

function broadcastFailure(message, { ambiguous = false } = {}) {
  const error = new Error(message);
  error.ambiguous = ambiguous;
  return error;
}

function looksAmbiguousBroadcast(detail) {
  return /internal server error|timeout|network|fetch failed|econn|429|5\d\d|temporar/i.test(String(detail || ''));
}

async function liveTxKnown(txid) {
  try {
    const hex = await fetchLiveRawTxHex(txid, { bypassCache: true });
    return Boolean(hex);
  } catch (err) {
    if (String(err.message || err).includes(': 404')) return false;
    console.error('broadcast confirmation lookup failed', txid, err);
    return null;
  }
}

export async function broadcastTx(tx) {
  if (isLocalMode()) return mineLocal(tx);

  const attempts = [];
  if (config.arcUrl) {
    attempts.push(new ARC(config.arcUrl, config.arcApiKey || undefined));
  }
  const net = config.networkMode === 'main' ? 'main' : 'test';
  attempts.push(new WhatsOnChainBroadcaster(net));

  let lastError = 'broadcast failed';
  let lastCode = '';
  for (const broadcaster of attempts) {
    const result = await tx.broadcast(broadcaster);
    if (result && result.status === 'success') {
      cacheRawTx(tx.id('hex'), tx.toHex());
      return { txid: tx.id('hex'), beef: null, broadcast: result };
    }
    lastError = result?.description || result?.code || lastError;
    lastCode = String(result?.code || '');
  }

  const known = await liveTxKnown(tx.id('hex'));
  if (known) {
    cacheRawTx(tx.id('hex'), tx.toHex());
    return { txid: tx.id('hex'), beef: null, broadcast: { status: 'success', alreadyKnown: true } };
  }
  const ambiguous = known == null || looksAmbiguousBroadcast(`${lastCode} ${lastError}`);
  throw broadcastFailure(`Broadcast failed: ${lastError}`, { ambiguous });
}

async function attachBestEffortAncestry(tx) {
  if (isLocalMode()) return;
  for (const input of tx.inputs) {
    const parentId = input.sourceTXID || input.sourceTransaction?.id('hex');
    if (!parentId || parentId === '00'.repeat(32)) continue;
    try {
      input.sourceTransaction = await fetchLiveParent(parentId);
    } catch (err) {
      console.error('payout ancestry attach skipped', parentId, err.message || err);
    }
  }
}

async function buildEscrowSpendTx({ key, fromAddress, utxos, addOutputs, minCollected, insufficientMessage }) {
  if (!utxos.length) throw new Error('Escrow wallet has no spendable outputs');
  const tx = new Transaction();
  let collected = 0;
  for (const utxo of utxos) {
    const parent = await loadSpendParent(utxo.txid);
    tx.addInput({
      sourceTransaction: parent,
      sourceOutputIndex: utxo.vout,
      unlockingScriptTemplate: new P2PKH().unlock(key),
      sequence: 0xffffffff,
    });
    collected += utxo.satoshis;
    if (collected >= minCollected) break;
  }
  if (collected < minCollected - 200) {
    throw new Error(insufficientMessage);
  }
  if (collected < 1) {
    throw new Error(insufficientMessage);
  }
  addOutputs(tx, collected);
  await tx.fee(config.feeSats);
  await tx.sign();
  return tx;
}

export async function buildAndBroadcastPayout({
  toAddress,
  satoshis,
  existingHex = null,
  onBuilt = null,
} = {}) {
  return withEscrowSpend(async () => {
    const key = getEscrowKey();
    const fromAddress = key.toAddress(addressPrefix());
    let tx;
    if (existingHex) {
      tx = Transaction.fromHex(existingHex);
    } else {
      const utxos = await spendableUtxos(fromAddress);
      tx = await buildEscrowSpendTx({
        key,
        fromAddress,
        utxos,
        minCollected: satoshis + config.feeSats + 200,
        insufficientMessage: `Escrow cannot fund payout of ${satoshis}`,
        addOutputs(built, collected) {
          built.addP2PKHOutput(toAddress, satoshis);
          if (collected - satoshis - config.feeSats >= 1) {
            built.addP2PKHOutput(fromAddress);
          }
        },
      });
    }
    if (typeof onBuilt === 'function') await onBuilt(tx);
    rememberEscrowSpend(tx, fromAddress);
    try {
      const broadcast = await broadcastTx(tx);
      await attachBestEffortAncestry(tx);
      const beef = isLocalMode() ? beefForTxid(tx.id('hex')) : tx.toHexBEEF();
      return { txid: tx.id('hex'), beef, hex: tx.toHex(), broadcast };
    } catch (error) {
      if (!error.ambiguous) forgetEscrowSpend(tx, fromAddress);
      throw error;
    }
  });
}

export async function buildAndBroadcastLobbyTx(buildTx) {
  return withEscrowSpend(async () => {
    const fromAddress = escrowAddress();
    const tx = await buildTx();
    rememberEscrowSpend(tx, fromAddress);
    try {
      const accepted = await acceptIncomingTx(tx);
      return { tx, accepted };
    } catch (error) {
      if (!error.ambiguous) forgetEscrowSpend(tx, fromAddress);
      throw error;
    }
  });
}

async function fetchLiveUtxos(address) {
  const net = config.networkMode === 'main' ? 'main' : 'test';
  const url = `https://api.whatsonchain.com/v1/bsv/${net}/address/${address}/unspent`;
  const res = await fetchWhatsOnChain(url);
  if (!res.ok) throw new Error(`WhatsOnChain UTXO lookup failed: ${res.status}`);
  const rows = Array.isArray(res.body) ? res.body : [];
  return rows.map((row) => ({
    txid: row.tx_hash,
    vout: row.tx_pos,
    satoshis: row.value,
    height: row.height,
  }));
}

export async function fetchLiveRawTxHex(txid, { bypassCache = false } = {}) {
  if (!bypassCache) {
    const cached = cachedRawTx(txid);
    if (cached) return cached;
  }
  const net = liveNetwork();
  const hexRes = await fetchWhatsOnChain(
    `https://api.whatsonchain.com/v1/bsv/${net}/tx/${txid}/hex`,
    { asText: true },
  );
  if (!hexRes.ok || !hexRes.body) throw new Error(`Failed to fetch parent tx ${txid}: ${hexRes.status}`);
  cacheRawTx(txid, hexRes.body);
  return hexRes.body;
}

const LIVE_ANCESTRY_MAX_DEPTH = 6;
const LIVE_ANCESTRY_MAX_NODES = 24;

function liveNetwork() {
  return config.networkMode === 'main' ? 'main' : 'test';
}

export async function fetchWhatsOnChain(url, { asText = false } = {}) {
  let lastStatus = 0;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const res = await fetch(url);
    lastStatus = res.status;
    if (res.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 750 * (2 ** attempt)));
      continue;
    }
    if (!res.ok) return { ok: false, status: res.status, body: asText ? await res.text() : null };
    return { ok: true, status: res.status, body: asText ? (await res.text()).trim() : await res.json() };
  }
  return { ok: false, status: lastStatus || 429, body: null };
}

export async function fetchLiveMerklePath(txid) {
  const net = liveNetwork();
  const bump = await fetchWhatsOnChain(
    `https://api.whatsonchain.com/v1/bsv/${net}/tx/${txid}/proof/bump`,
    { asText: true },
  );
  if (bump.ok && typeof bump.body === 'string' && /^[0-9a-f]+$/i.test(bump.body)) {
    return MerklePath.fromHex(bump.body);
  }
  return null;
}

async function fetchLiveParent(txid, ctx = { depth: 0, path: new Set(), cache: new Map(), nodes: { count: 0 } }) {
  if (ctx.cache.has(txid)) return ctx.cache.get(txid);
  if (ctx.depth > LIVE_ANCESTRY_MAX_DEPTH) {
    throw new Error('Live BEEF ancestry walk exceeded depth limit');
  }
  if (ctx.path.has(txid)) throw new Error(`Live BEEF ancestry cycle at ${txid}`);
  if (ctx.nodes.count >= LIVE_ANCESTRY_MAX_NODES) {
    throw new Error('Live BEEF ancestry walk exceeded node limit');
  }
  ctx.path.add(txid);
  ctx.nodes.count += 1;

  try {
    const hex = await fetchLiveRawTxHex(txid);
    const tx = Transaction.fromHex(hex);
    const merklePath = await fetchLiveMerklePath(txid);
    if (merklePath) {
      tx.merklePath = merklePath;
      ctx.cache.set(txid, tx);
      return tx;
    }

    for (const input of tx.inputs) {
      const parentId = input.sourceTXID || input.sourceTransaction?.id('hex');
      if (!parentId || parentId === '00'.repeat(32)) {
        throw new Error(`Unconfirmed parent ${txid} has no spendable ancestry`);
      }
      input.sourceTransaction = await fetchLiveParent(parentId, {
        depth: ctx.depth + 1,
        path: ctx.path,
        cache: ctx.cache,
        nodes: ctx.nodes,
      });
    }
    ctx.cache.set(txid, tx);
    return tx;
  } finally {
    ctx.path.delete(txid);
  }
}

export async function liveAddressUtxos(address) {
  return mergeEscrowUtxos(address, await fetchLiveUtxos(address));
}

export async function liveParentBeef(txid) {
  const parent = await fetchLiveParent(txid);
  return parent.toHexBEEF();
}
