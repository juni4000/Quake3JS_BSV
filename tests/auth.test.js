import test from 'node:test';
import assert from 'node:assert/strict';
import { PrivateKey } from '@bsv/sdk';
import { useTempDb } from './helpers.js';

useTempDb();
const { getDb, closeDb } = await import('../server/db.js');
const { issueChallenge, verifyChallenge, challengeMessage } = await import('../server/auth.js');

test.after(() => closeDb());

test('WIF challenge verifies the matching key and rejects spoofing', () => {
  getDb();
  const player = PrivateKey.fromRandom();
  const other = PrivateKey.fromRandom();
  const challenge = issueChallenge();

  const signature = player.sign(challengeMessage(challenge.nonce), 'utf8').toDER('hex');
  const identity = verifyChallenge({
    nonce: challenge.nonce,
    pubkey: player.toPublicKey().toString(),
    signature,
  });
  assert.equal(identity.address, player.toAddress('testnet'));

  const replay = issueChallenge();
  const forged = other.sign(challengeMessage(replay.nonce), 'utf8').toDER('hex');
  assert.throws(() => verifyChallenge({
    nonce: replay.nonce,
    pubkey: player.toPublicKey().toString(),
    signature: forged,
  }), /Invalid challenge signature/);
});

test('a challenge cannot be reused', () => {
  const player = PrivateKey.fromRandom();
  const challenge = issueChallenge();
  const signature = player.sign(challenge.message, 'utf8').toDER('hex');
  verifyChallenge({ nonce: challenge.nonce, pubkey: player.toPublicKey().toString(), signature });
  assert.throws(() => verifyChallenge({
    nonce: challenge.nonce,
    pubkey: player.toPublicKey().toString(),
    signature,
  }), /already used/);
});
