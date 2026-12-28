import crypto from 'node:crypto';
import { PublicKey, Signature } from '@bsv/sdk';
import { addressNetwork, config } from './config.js';
import { getDb } from './db.js';

export function issueChallenge() {
  const nonce = crypto.randomBytes(16).toString('hex');
  const now = Date.now();
  const db = getDb();
  db.prepare('DELETE FROM challenges WHERE created_at < ?').run(now - config.challengeTtlMs * 2);
  db.prepare('INSERT INTO challenges(nonce, created_at, used) VALUES(?, ?, 0)').run(nonce, now);
  return {
    nonce,
    message: challengeMessage(nonce),
    expiresInMs: config.challengeTtlMs,
  };
}

export function challengeMessage(nonce) {
  return `q3-bsv-arena:${nonce}`;
}

function identityFromKey(pubkey) {
  const key = PublicKey.fromString(pubkey);
  return {
    pubkey: key.toString(),
    address: key.toAddress(addressNetwork()),
  };
}

export function verifyChallenge({ nonce, pubkey, signature }) {
  if (!nonce || !pubkey || !signature) {
    throw new Error('nonce, pubkey, and signature are required');
  }

  const db = getDb();
  const verified = db.transaction(() => {
    const row = db.prepare('SELECT nonce, created_at, used FROM challenges WHERE nonce = ?').get(nonce);
    if (!row) throw new Error('Unknown challenge');
    if (row.used) throw new Error('Challenge already used');
    if (Date.now() - row.created_at > config.challengeTtlMs) throw new Error('Challenge expired');

    const key = PublicKey.fromString(pubkey);
    const sig = Signature.fromDER(signature, 'hex');
    const ok = key.verify(challengeMessage(nonce), sig, 'utf8');
    if (!ok) throw new Error('Invalid challenge signature');

    const updated = db.prepare(
      'UPDATE challenges SET used = 1, used_at = ? WHERE nonce = ? AND used = 0',
    ).run(Date.now(), nonce);
    if (updated.changes !== 1) throw new Error('Challenge already used');
    return identityFromKey(key.toString());
  })();

  return verified;
}

export function issueAuthToken(identity) {
  const token = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  getDb().prepare(`
    INSERT INTO auth_tokens(token, address, pubkey, created_at, expires_at)
    VALUES(?, ?, ?, ?, ?)
  `).run(token, identity.address, identity.pubkey, now, now + config.authTokenTtlMs);
  return {
    authToken: token,
    address: identity.address,
    pubkey: identity.pubkey,
    expiresInMs: config.authTokenTtlMs,
  };
}

export function consumeAuthToken(authToken) {
  if (!authToken) throw new Error('authToken required');
  const db = getDb();
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM auth_tokens WHERE token = ?').get(authToken);
    if (!row) throw new Error('Unknown auth token');
    if (Date.now() > row.expires_at) {
      db.prepare('DELETE FROM auth_tokens WHERE token = ?').run(authToken);
      throw new Error('Auth token expired');
    }
    db.prepare('DELETE FROM auth_tokens WHERE token = ?').run(authToken);
    return { address: row.address, pubkey: row.pubkey, authToken };
  })();
}

export function resolveIdentity(body = {}) {
  if (body.authToken) return consumeAuthToken(body.authToken);
  return verifyChallenge(body);
}

export function authenticateRequest(body = {}) {
  const identity = verifyChallenge(body);
  return issueAuthToken(identity);
}
