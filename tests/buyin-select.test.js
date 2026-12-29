import test from 'node:test';
import assert from 'node:assert/strict';
import { MerklePath, P2PKH, PrivateKey, Transaction, UnlockingScript } from '@bsv/sdk';
import {
  buildBuyInBeef,
  collectBuyInCoins,
  sortBuyInUtxos,
  walletFromWif,
} from '../web/wallet.js';

function provenParent(key, satoshis, salt) {
  const tx = new Transaction();
  tx.addInput({
    sourceTXID: `${salt}`.padStart(64, 'a').slice(0, 64),
    sourceOutputIndex: 0,
    unlockingScript: new UnlockingScript([]),
    sequence: 0xffffffff,
  });
  tx.addOutput({
    lockingScript: new P2PKH().lock(key.toAddress('testnet')),
    satoshis,
  });
  tx.merklePath = new MerklePath(120, [[
    { offset: 0, hash: tx.id('hex'), txid: true },
    { offset: 1, hash: '11'.repeat(32), txid: true },
  ]]);
  return tx;
}

test('buy-in coin selection prefers confirmed larger coins and skips unloadable BEEF', async () => {
  const key = PrivateKey.fromRandom();
  const wallet = walletFromWif(key.toWif(), 'test');
  const unusable = provenParent(key, 50_000, 'b1');
  const confirmed = provenParent(key, 2_000, 'c2');
  const small = provenParent(key, 1_500, 'd3');
  const beefs = {
    [confirmed.id('hex')]: confirmed.toHexBEEF(),
    [small.id('hex')]: small.toHexBEEF(),
  };
  const loaded = [];
  const utxos = [
    { txid: unusable.id('hex'), vout: 0, satoshis: 50_000, height: 0 },
    { txid: small.id('hex'), vout: 0, satoshis: 1_500, height: 200 },
    { txid: confirmed.id('hex'), vout: 0, satoshis: 2_000, height: 210 },
    { txid: confirmed.id('hex'), vout: 0, satoshis: 2_000, height: 210 },
  ];

  const sorted = sortBuyInUtxos(utxos);
  assert.equal(sorted[0].txid, confirmed.id('hex'));
  assert.equal(sorted.at(-1).txid, unusable.id('hex'));

  const selected = await collectBuyInCoins({
    utxos,
    buyInSats: 1000,
    feeSats: 50,
    loadBeef: async (txid) => {
      loaded.push(txid);
      if (txid === unusable.id('hex')) throw new Error('BEEF unavailable');
      if (!beefs[txid]) throw new Error(`missing ${txid}`);
      return beefs[txid];
    },
  });

  assert.deepEqual(loaded, [confirmed.id('hex')]);
  assert.equal(selected.utxos.length, 1);
  assert.equal(selected.utxos[0].txid, confirmed.id('hex'));

  const built = await buildBuyInBeef({
    wallet,
    utxos: [
      ...selected.utxos,
      { txid: unusable.id('hex'), vout: 0, satoshis: 50_000, height: 0 },
    ],
    parentBeefByTxid: selected.parentBeefByTxid,
    escrowAddress: PrivateKey.fromRandom().toAddress('testnet'),
    buyInSats: 1000,
    feeSats: 50,
  });
  assert.ok(built.txid);
  const parsed = Transaction.fromHexBEEF(built.beef);
  assert.equal(parsed.inputs.length, 1);
  assert.equal(parsed.inputs[0].sourceTXID, confirmed.id('hex'));
});
