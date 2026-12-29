import test from 'node:test';
import assert from 'node:assert/strict';
import { P2PKH, PrivateKey, Transaction } from '@bsv/sdk';
import { useTempDb } from './helpers.js';

useTempDb();
const { getDb, closeDb } = await import('../server/db.js');
const { issueChallenge, verifyChallenge, authenticateRequest, consumeAuthToken } = await import('../server/auth.js');
const chain = await import('../server/chain.js');
const escrow = await import('../server/escrow.js');
const { config } = await import('../server/config.js');
const { issueHandshake, verifyHandshake } = await import('../server/handshake.js');
const { computeBuildHash, serverPubKey } = await import('../server/identity.js');

test.after(() => closeDb());

async function fundedPlayer() {
  getDb();
  await chain.initChain();
  const player = PrivateKey.fromRandom();
  const address = player.toAddress('testnet');
  await chain.faucetTo(address, 20000);
  return { player, address };
}

async function buyInBeef(player, address, sats = config.buyInSats) {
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
    if (collected >= sats + config.feeSats + 200) break;
  }
  tx.addP2PKHOutput(chain.escrowAddress(), sats);
  tx.addP2PKHOutput(address);
  await tx.fee(config.feeSats);
  await tx.sign();
  return tx.toHexBEEF();
}

test('expired and replayed challenges are rejected', () => {
  getDb();
  const player = PrivateKey.fromRandom();
  const challenge = issueChallenge();
  getDb().prepare('UPDATE challenges SET created_at = ? WHERE nonce = ?').run(Date.now() - config.challengeTtlMs - 5, challenge.nonce);
  const signature = player.sign(challenge.message, 'utf8').toDER('hex');
  assert.throws(() => verifyChallenge({
    nonce: challenge.nonce,
    pubkey: player.toPublicKey().toString(),
    signature,
  }), /expired/);

  const fresh = issueChallenge();
  const freshSig = player.sign(fresh.message, 'utf8').toDER('hex');
  const auth = authenticateRequest({
    nonce: fresh.nonce,
    pubkey: player.toPublicKey().toString(),
    signature: freshSig,
  });
  assert.throws(() => verifyChallenge({
    nonce: fresh.nonce,
    pubkey: player.toPublicKey().toString(),
    signature: freshSig,
  }), /already used/);
  const identity = consumeAuthToken(auth.authToken);
  assert.equal(identity.address, player.toAddress('testnet'));
  assert.throws(() => consumeAuthToken(auth.authToken), /Unknown auth token/);
});

test('buy-in rejects the wrong satoshi amount and duplicate txids', async () => {
  const { player, address } = await fundedPlayer();
  const wrong = await buyInBeef(player, address, config.buyInSats + 25);
  await assert.rejects(() => escrow.acceptBuyIn({
    address,
    pubkey: player.toPublicKey().toString(),
    beefHex: wrong,
  }), /exactly/);

  const beef = await buyInBeef(player, address, config.buyInSats);
  const session = await escrow.acceptBuyIn({
    address,
    pubkey: player.toPublicKey().toString(),
    beefHex: beef,
  });
  assert.equal(session.status, 'active');
  await assert.rejects(() => escrow.acceptBuyIn({
    address,
    pubkey: player.toPublicKey().toString(),
    beefHex: beef,
  }), /already used/);
});

test('handshake signatures bind buildHash and mode', () => {
  getDb();
  const handshake = issueHandshake();
  assert.equal(verifyHandshake(handshake, {
    serverPubKey: serverPubKey(),
    buildHash: computeBuildHash(),
    mode: handshake.mode,
  }), true);
  assert.throws(() => verifyHandshake({ ...handshake, mode: 'free' }, {}), /signature/);
  assert.throws(() => verifyHandshake(handshake, { buildHash: 'nope' }), /buildHash/);
});

test('disconnect settlement is idempotent and bind requires the session ticket', async () => {
  const { player, address } = await fundedPlayer();
  const session = await escrow.acceptBuyIn({
    address,
    pubkey: player.toPublicKey().toString(),
    beefHex: await buyInBeef(player, address),
  });
  assert.equal(escrow.bindClient(session.handle, 4, 'stolen'), null);
  const bound = escrow.bindClient(session.handle, 4, session.bindTicket);
  assert.equal(escrow.bindClient(session.handle, 4, session.connectToken), null);
  assert.equal(bound.clientNum, 4);

  const first = await escrow.settleByClient(4, 'disconnect');
  const second = await escrow.settleByClient(4, 'disconnect');
  const third = await escrow.settleSession(session.id, 'cashout');
  assert.equal(first.status, 'settled');
  assert.equal(first.payoutTxid, third.payoutTxid);
  assert.equal(second, null);
  assert.equal(escrow.getSession(session.id).status, 'settled');
});
