import test from 'node:test';
import assert from 'node:assert/strict';
import { P2PKH, PrivateKey, Transaction } from '@bsv/sdk';
import { useTempDb } from './helpers.js';

useTempDb();
const { getDb, closeDb } = await import('../server/db.js');
const chain = await import('../server/chain.js');
const escrow = await import('../server/escrow.js');
const { config } = await import('../server/config.js');

test.after(() => closeDb());

async function fundedPlayer() {
  getDb();
  await chain.initChain();
  const player = PrivateKey.fromRandom();
  const address = player.toAddress('testnet');
  await chain.faucetTo(address, 20000);
  return { player, address };
}

async function buyInBeef(player, address) {
  const utxos = chain.localUtxos(address);
  const tx = new Transaction();
  let collected = 0;
  for (const utxo of utxos) {
    const parent = Transaction.fromHexBEEF(chain.beefForTxid(utxo.txid));
    tx.addInput({
      sourceTransaction: parent,
      sourceOutputIndex: utxo.vout,
      unlockingScriptTemplate: new P2PKH().unlock(player),
      sequence: 0xffffffff,
    });
    collected += utxo.satoshis;
    if (collected >= config.buyInSats + config.feeSats + 200) break;
  }
  tx.addP2PKHOutput(chain.escrowAddress(), config.buyInSats);
  tx.addP2PKHOutput(address);
  await tx.fee(config.feeSats);
  await tx.sign();
  return tx.toHexBEEF();
}

test('BEEF buy-in verifies with the local chain tracker and credits the session', async () => {
  const { player, address } = await fundedPlayer();
  const beef = await buyInBeef(player, address);
  const verified = await chain.verifyBeefPayment({
    beefHex: beef,
    expectedAddress: chain.escrowAddress(),
    minimumSats: config.buyInSats,
  });
  assert.equal(verified.paid >= config.buyInSats, true);

  const session = await escrow.acceptBuyIn({
    address,
    pubkey: player.toPublicKey().toString(),
    beefHex: beef,
  });
  assert.equal(session.balance, config.buyInSats);
  assert.equal(session.status, 'active');
});

test('tampered BEEF fails SPV verification', async () => {
  const { player, address } = await fundedPlayer();
  const beef = await buyInBeef(player, address);
  const mid = Math.floor(beef.length / 2);
  const flipped = beef[mid] === 'a' ? 'b' : 'a';
  const bad = `${beef.slice(0, mid)}${flipped}${beef.slice(mid + 1)}`;
  await assert.rejects(() => chain.verifyBeefPayment({
    beefHex: bad,
    expectedAddress: chain.escrowAddress(),
    minimumSats: config.buyInSats,
  }));
});

test('frag accounting uses bound client numbers and exit payout is idempotent', async () => {
  const a = await fundedPlayer();
  const b = await fundedPlayer();
  const sessionA = await escrow.acceptBuyIn({
    address: a.address,
    pubkey: a.player.toPublicKey().toString(),
    beefHex: await buyInBeef(a.player, a.address),
  });
  const sessionB = await escrow.acceptBuyIn({
    address: b.address,
    pubkey: b.player.toPublicKey().toString(),
    beefHex: await buyInBeef(b.player, b.address),
  });

  assert.equal(escrow.bindClient(sessionA.handle, 0, 'wrong-ticket'), null);
  escrow.bindClient(sessionA.handle, 0, sessionA.connectToken);
  escrow.bindClient(sessionB.handle, 1, sessionB.connectToken);

  const frag = escrow.recordKill({
    killerNum: 0,
    victimNum: 1,
    mod: 'MOD_ROCKET',
  });
  assert.equal(frag.moved, config.fragBountySats);
  assert.equal(escrow.getSession(sessionA.id).balance, config.buyInSats + config.fragBountySats);
  assert.equal(escrow.getSession(sessionB.id).balance, config.buyInSats - config.fragBountySats);

  const suicide = escrow.recordKill({
    killerNum: 1,
    victimNum: 1,
    mod: 'MOD_SUICIDE',
  });
  assert.equal(suicide.moved, 0);
  assert.equal(escrow.getSession(sessionB.id).balance, config.buyInSats - config.fragBountySats);

  const first = await escrow.settleSession(sessionA.id, 'cashout');
  const second = await escrow.settleSession(sessionA.id, 'cashout');
  assert.equal(first.status, 'settled');
  assert.equal(second.status, 'settled');
  assert.equal(first.payoutTxid, second.payoutTxid);
  assert.ok(first.payoutTxid);
  assert.ok(first.payoutBeef.startsWith('0100beef'));

  const payout = Transaction.fromHexBEEF(first.payoutBeef);
  const ok = await payout.verify(chain.getChainTracker());
  assert.equal(ok, true);
});
