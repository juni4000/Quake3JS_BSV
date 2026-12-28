import crypto from 'node:crypto';
import { PublicKey, Signature } from '@bsv/sdk';
import { addressNetwork } from './config.js';
import { getDb } from './db.js';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export function issueChallenge() {
  const nonce = crypto.randomBytes(16).toString('hex');
  getDb().prepare('INSERT INTO challenges(nonce, created_at, used) VALUES(?, ?, 0)').run(nonce, Date.now());
  return {
    nonce,
    message: challengeMessage(nonce),
    expiresInMs: CHALLENGE_TTL_MS,
  };
}

export function challengeMessage(nonce) {
  return `q3-bsv-arena:${nonce}`;
}

export function verifyChallenge({ nonce, pubkey, signature }) {
  if (!nonce || !pubkey || !signature) {
    throw new Error('nonce, pubkey, and signature are required');
  }
  const row = getDb().prepare('SELECT nonce, created_at, used FROM challenges WHERE nonce = ?').get(nonce);
  if (!row) throw new Error('Unknown challenge');
  if (row.used) throw new Error('Challenge already used');
  if (Date.now() - row.created_at > CHALLENGE_TTL_MS) throw new Error('Challenge expired');

  const key = PublicKey.fromString(pubkey);
  const sig = Signature.fromDER(signature, 'hex');
  const ok = key.verify(challengeMessage(nonce), sig, 'utf8');
  if (!ok) throw new Error('Invalid challenge signature');

  getDb().prepare('UPDATE challenges SET used = 1 WHERE nonce = ?').run(nonce);
  return {
    pubkey: key.toString(),
    address: key.toAddress(addressNetwork()),
  };
}
