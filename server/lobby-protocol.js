import { LockingScript, OP, PrivateKey, PublicKey, Signature, Transaction } from '@bsv/sdk';

export const LOBBY_PREFIX = 'Q3BSV_LOBBY_V1';

const MODES = new Set(['pvp', 'faucet', 'free']);
const STATUSES = new Set(['online', 'offline']);
const HTTP_PROTOCOLS = new Set(['http:', 'https:']);
const WS_PROTOCOLS = new Set(['ws:', 'wss:']);

function parseAbsoluteUrl(value) {
  try {
    return new URL(String(value || ''));
  } catch {
    return null;
  }
}

export function isSafeHttpUrl(value) {
  const url = parseAbsoluteUrl(value);
  if (!url || !HTTP_PROTOCOLS.has(url.protocol) || !url.hostname) return false;
  if (url.username || url.password) return false;
  return true;
}

export function isSafeWsUrl(value) {
  const url = parseAbsoluteUrl(value);
  if (!url || !WS_PROTOCOLS.has(url.protocol) || !url.hostname) return false;
  if (url.username || url.password) return false;
  return true;
}

export function canonicalLobbyFields(input) {
  return {
    name: String(input.name || ''),
    wsUrl: String(input.wsUrl || ''),
    httpUrl: String(input.httpUrl || ''),
    mode: String(input.mode || ''),
    map: String(input.map || ''),
    buyInSats: Number(input.buyInSats),
    fragBountySats: Number(input.fragBountySats),
    maxPlayers: Number(input.maxPlayers),
    serverPubKey: String(input.serverPubKey || ''),
    buildHash: String(input.buildHash || ''),
    status: String(input.status || ''),
    timestamp: Number(input.timestamp),
  };
}

export function canonicalLobbyPayload(input) {
  return JSON.stringify(canonicalLobbyFields(input));
}

export function validateLobbyFields(fields) {
  const payload = canonicalLobbyFields(fields);
  if (!payload.name) throw new Error('Lobby name is required');
  if (!payload.wsUrl) throw new Error('Lobby wsUrl is required');
  if (!payload.httpUrl) throw new Error('Lobby httpUrl is required');
  if (!isSafeHttpUrl(payload.httpUrl)) throw new Error('Lobby httpUrl must be an http or https URL');
  if (!isSafeWsUrl(payload.wsUrl)) throw new Error('Lobby wsUrl must be a ws or wss URL');
  if (!MODES.has(payload.mode)) throw new Error('Lobby mode must be pvp, faucet, or free');
  if (!STATUSES.has(payload.status)) throw new Error('Lobby status must be online or offline');
  if (!Number.isInteger(payload.buyInSats) || payload.buyInSats < 0) throw new Error('buyInSats must be an integer >= 0');
  if (!Number.isInteger(payload.fragBountySats) || payload.fragBountySats < 0) throw new Error('fragBountySats must be an integer >= 0');
  if (!Number.isInteger(payload.maxPlayers) || payload.maxPlayers < 1) throw new Error('maxPlayers must be an integer >= 1');
  if (!payload.serverPubKey) throw new Error('serverPubKey is required');
  if (!payload.buildHash) throw new Error('buildHash is required');
  if (!Number.isInteger(payload.timestamp) || payload.timestamp <= 0) throw new Error('timestamp must be a unix ms integer');
  PublicKey.fromString(payload.serverPubKey);
  return payload;
}

export function signLobbyAnnouncement(privateKey, fields) {
  const payload = validateLobbyFields(fields);
  const key = privateKey instanceof PrivateKey ? privateKey : PrivateKey.fromWif(privateKey);
  if (key.toPublicKey().toString() !== payload.serverPubKey) {
    throw new Error('serverPubKey does not match the signing key');
  }
  const signature = key.sign(canonicalLobbyPayload(payload), 'utf8').toDER('hex');
  return { ...payload, signature };
}

export function verifyLobbyAnnouncement(announcement) {
  if (!announcement || typeof announcement !== 'object') {
    throw new Error('Lobby announcement missing');
  }
  const payload = validateLobbyFields(announcement);
  if (!announcement.signature) throw new Error('Lobby signature missing');
  const key = PublicKey.fromString(payload.serverPubKey);
  const sig = Signature.fromDER(String(announcement.signature), 'hex');
  const ok = key.verify(canonicalLobbyPayload(payload), sig, 'utf8');
  if (!ok) throw new Error('Lobby signature verification failed');
  return { ...payload, signature: String(announcement.signature) };
}

function utf8Bytes(text) {
  return Array.from(Buffer.from(text, 'utf8'));
}

function chunkText(chunk) {
  if (!chunk?.data) return '';
  return Buffer.from(chunk.data).toString('utf8');
}

function readPushes(bytes) {
  const pushes = [];
  let i = 0;
  const buf = Buffer.from(bytes);
  while (i < buf.length) {
    const op = buf[i];
    i += 1;
    let len = 0;
    if (op > 0 && op <= 75) {
      len = op;
    } else if (op === 0x4c) {
      if (i >= buf.length) break;
      len = buf[i];
      i += 1;
    } else if (op === 0x4d) {
      if (i + 1 >= buf.length) break;
      len = buf.readUInt16LE(i);
      i += 2;
    } else if (op === 0x4e) {
      if (i + 3 >= buf.length) break;
      len = buf.readUInt32LE(i);
      i += 4;
    } else {
      break;
    }
    if (i + len > buf.length) break;
    pushes.push(buf.subarray(i, i + len).toString('utf8'));
    i += len;
  }
  return pushes;
}

export function lobbyOpReturnScript(announcement) {
  const signed = announcement.signature ? announcement : null;
  if (!signed) throw new Error('Signed lobby announcement required');
  const script = new LockingScript();
  script.writeOpCode(OP.OP_FALSE);
  script.writeOpCode(OP.OP_RETURN);
  script.writeBin(utf8Bytes(LOBBY_PREFIX));
  script.writeBin(utf8Bytes(JSON.stringify(signed)));
  return script;
}

export function parseLobbyOpReturn(lockingScript) {
  const script = lockingScript instanceof LockingScript
    ? lockingScript
    : LockingScript.fromHex(typeof lockingScript === 'string' ? lockingScript : lockingScript.toHex());
  const chunks = script.chunks;
  if (chunks.length < 2) return null;
  const startsWithFalseReturn = chunks[0].op === OP.OP_FALSE && chunks[1].op === OP.OP_RETURN;
  const startsWithReturn = chunks[0].op === OP.OP_RETURN;
  if (!startsWithFalseReturn && !startsWithReturn) return null;
  const returnChunk = chunks[startsWithFalseReturn ? 1 : 0];
  const dataChunks = chunks.slice(startsWithFalseReturn ? 2 : 1).filter((chunk) => chunk.data);
  const pushes = dataChunks.length
    ? dataChunks.map(chunkText)
    : (returnChunk?.data ? readPushes(returnChunk.data) : []);
  if (!pushes.length) return null;

  let prefix = '';
  let jsonText = '';
  if (pushes.length >= 2) {
    prefix = pushes[0];
    jsonText = pushes[1];
  } else {
    const combined = pushes[0];
    const splitAt = combined.indexOf('{');
    if (splitAt < 0) return null;
    prefix = combined.slice(0, splitAt).replace(/[:\s]+$/, '');
    jsonText = combined.slice(splitAt);
  }
  if (prefix !== LOBBY_PREFIX) return null;
  try {
    return JSON.parse(jsonText);
  } catch {
    return null;
  }
}

export function parseLobbyTransaction(tx) {
  const transaction = typeof tx === 'string' ? Transaction.fromHex(tx) : tx;
  for (const output of transaction.outputs) {
    const parsed = parseLobbyOpReturn(output.lockingScript);
    if (parsed) return parsed;
  }
  return null;
}

export function paysRegistryAddress(tx, registryScriptHex) {
  const transaction = typeof tx === 'string' ? Transaction.fromHex(tx) : tx;
  return transaction.outputs.some((output) => output.lockingScript.toHex() === registryScriptHex);
}

export function dedupeLobbyAnnouncements(announcements, { now = Date.now(), ttlMs }) {
  const latest = new Map();
  for (const item of announcements) {
    let verified;
    try {
      verified = verifyLobbyAnnouncement(item.announcement || item);
    } catch {
      continue;
    }
    if (now - verified.timestamp > ttlMs) continue;
    if (verified.timestamp > now + 60_000) continue;
    const prev = latest.get(verified.serverPubKey);
    if (!prev || verified.timestamp >= prev.timestamp) {
      latest.set(verified.serverPubKey, {
        ...verified,
        txid: item.txid || null,
      });
    }
  }
  return [...latest.values()]
    .filter((row) => row.status === 'online')
    .sort((a, b) => b.timestamp - a.timestamp);
}
