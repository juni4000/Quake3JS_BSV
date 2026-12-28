import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PrivateKey, PublicKey, Signature } from '@bsv/sdk';
import { config } from './config.js';
import { metaGet, metaSet } from './db.js';

export function getServerIdentityKey() {
  if (config.serverIdentityWif) return PrivateKey.fromWif(config.serverIdentityWif);
  let wif = metaGet('server_identity_wif');
  if (!wif) {
    const key = PrivateKey.fromRandom();
    wif = key.toWif();
    metaSet('server_identity_wif', wif);
  }
  return PrivateKey.fromWif(wif);
}

export function serverPubKey() {
  return getServerIdentityKey().toPublicKey().toString();
}

export function computeBuildHash() {
  if (config.buildHash) return config.buildHash;
  const hash = crypto.createHash('sha256');
  hash.update('q3bsv-build-v1');
  const files = [
    'package.json',
    'server/index.js',
    'server/auth.js',
    'server/escrow.js',
    'server/chain.js',
    'server/lobby.js',
    'server/lobby-protocol.js',
    'server/handshake.js',
    'server/game.js',
    'server/gateway.js',
  ];
  for (const rel of files) {
    const full = path.join(config.root, rel);
    if (fs.existsSync(full)) hash.update(fs.readFileSync(full));
  }
  return hash.digest('hex').slice(0, 16);
}

export function signUtf8(message) {
  return getServerIdentityKey().sign(message, 'utf8').toDER('hex');
}

export function verifyUtf8(pubkey, message, signature) {
  try {
    const key = PublicKey.fromString(pubkey);
    const sig = Signature.fromDER(signature, 'hex');
    return key.verify(message, sig, 'utf8');
  } catch {
    return false;
  }
}
