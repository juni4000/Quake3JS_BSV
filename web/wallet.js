import {
  P2PKH,
  PrivateKey,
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

export async function buildBuyInBeef({ wallet, utxos, parentBeefByTxid, escrowAddress, buyInSats, feeSats }) {
  if (!utxos.length) throw new Error('No spendable outputs. Use the local faucet or fund this address.');
  const tx = new Transaction();
  let collected = 0;
  const sorted = [...utxos].sort((a, b) => b.satoshis - a.satoshis);
  for (const utxo of sorted) {
    const parentHex = parentBeefByTxid[utxo.txid];
    if (!parentHex) throw new Error(`Missing BEEF ancestry for ${utxo.txid}`);
    const parent = Transaction.fromHexBEEF(parentHex);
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
