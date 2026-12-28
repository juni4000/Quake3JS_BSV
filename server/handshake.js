import crypto from 'node:crypto';
import { advertisedBuyInSats, advertisedFragSats, config } from './config.js';
import { computeBuildHash, serverPubKey, signUtf8, verifyUtf8 } from './identity.js';
import { gameStatus } from './game.js';

export function handshakeCanonical(payload) {
  return JSON.stringify({
    serverPubKey: payload.serverPubKey,
    buildHash: payload.buildHash,
    mode: payload.mode,
    map: payload.map,
    buyInSats: payload.buyInSats,
    fragBountySats: payload.fragBountySats,
    nonce: payload.nonce,
    timestamp: payload.timestamp,
  });
}

export function issueHandshake() {
  const game = gameStatus();
  const payload = {
    serverPubKey: serverPubKey(),
    buildHash: computeBuildHash(),
    mode: config.gameMode,
    map: game.mapName || config.mapName || '',
    buyInSats: advertisedBuyInSats(),
    fragBountySats: advertisedFragSats(),
    nonce: crypto.randomBytes(16).toString('hex'),
    timestamp: Date.now(),
  };
  return {
    ...payload,
    signature: signUtf8(handshakeCanonical(payload)),
  };
}

export function verifyHandshake(handshake, expected = {}) {
  if (!handshake?.signature) throw new Error('Handshake signature missing');
  const canonical = handshakeCanonical(handshake);
  if (!verifyUtf8(handshake.serverPubKey, canonical, handshake.signature)) {
    throw new Error('Handshake signature verification failed');
  }
  if (expected.serverPubKey && expected.serverPubKey !== handshake.serverPubKey) {
    throw new Error('Handshake serverPubKey does not match lobby record');
  }
  if (expected.buildHash && expected.buildHash !== handshake.buildHash) {
    throw new Error('Handshake buildHash does not match lobby record');
  }
  if (expected.mode && expected.mode !== handshake.mode) {
    throw new Error('Handshake mode does not match lobby record');
  }
  if (Date.now() - handshake.timestamp > 5 * 60 * 1000) {
    throw new Error('Handshake expired');
  }
  return true;
}
