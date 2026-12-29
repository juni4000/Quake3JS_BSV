import crypto from 'node:crypto';
import { getDb, addEvent, listEvents } from './db.js';
import { advertisedBuyInSats, config } from './config.js';
import { applyFrag, isWorldOrSuicide } from './economy.js';
import {
  acceptIncomingTx,
  buildAndBroadcastPayout,
  escrowAddress,
  verifyBeefPayment,
  walletBalance,
} from './chain.js';

import { applyFaucetSessionCap, faucetPayoutAllowed, faucetRewardForKill } from './modes.js';

function now() {
  return Date.now();
}

function sessionRow(id) {
  return getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(id);
}

export function publicSession(row, { includeSecrets = false } = {}) {
  if (!row) return null;
  const session = {
    id: row.id,
    address: row.address,
    handle: row.handle,
    status: row.status,
    balance: row.balance,
    kills: row.kills,
    deaths: row.deaths,
    buyinTxid: row.buyin_txid,
    payoutTxid: row.payout_txid,
    payoutBeef: row.payout_beef,
    clientNum: row.client_num,
    mode: row.game_mode || config.gameMode,
    events: listEvents(row.id),
  };
  if (includeSecrets) {
    session.connectToken = row.connect_token;
    session.bindTicket = row.bind_token;
  }
  return session;
}

export function getSession(id) {
  return publicSession(sessionRow(id));
}

export function getSessionByHandle(handle) {
  return sessionRowByHandle(handle);
}

function sessionRowByHandle(handle) {
  return getDb().prepare('SELECT * FROM sessions WHERE handle = ?').get(handle);
}

export function getActiveByClient(clientNum) {
  return getDb().prepare(`SELECT * FROM sessions WHERE client_num = ? AND status = 'active'`).get(clientNum);
}

export function listActiveSessions() {
  return getDb().prepare(`SELECT * FROM sessions WHERE status = 'active'`).all();
}

function newHandle() {
  return `P${crypto.randomBytes(8).toString('hex')}`;
}

function newConnectToken() {
  return crypto.randomBytes(16).toString('hex');
}

function newBindToken() {
  return crypto.randomBytes(16).toString('hex');
}

function insertSession({ address, pubkey, balance, buyinTxid, mode }) {
  const id = crypto.randomBytes(12).toString('hex');
  const handle = newHandle();
  const connectToken = newConnectToken();
  const bindToken = newBindToken();
  getDb().prepare(`
    INSERT INTO sessions(id, address, pubkey, handle, status, balance, kills, deaths, buyin_txid, created_at, game_mode, connect_token, bind_token)
    VALUES(?, ?, ?, ?, 'active', ?, 0, 0, ?, ?, ?, ?, ?)
  `).run(id, address, pubkey, handle, balance, buyinTxid, now(), mode, connectToken, bindToken);
  return sessionRow(id);
}

export async function acceptBuyIn({ address, pubkey, beefHex }) {
  if (config.gameMode !== 'pvp') {
    throw new Error('Buy-in is only used in pvp mode');
  }
  const verified = await verifyBeefPayment({
    beefHex,
    expectedAddress: escrowAddress(),
    exactSats: config.buyInSats,
  });

  const db = getDb();
  const existing = db.prepare('SELECT id FROM sessions WHERE buyin_txid = ?').get(verified.txid);
  if (existing) throw new Error('Buy-in transaction already used');

  await acceptIncomingTx(verified.tx);

  try {
    const row = db.transaction(() => {
      const raced = db.prepare('SELECT id FROM sessions WHERE buyin_txid = ?').get(verified.txid);
      if (raced) throw new Error('Buy-in transaction already used');
      return insertSession({
        address,
        pubkey,
        balance: config.buyInSats,
        buyinTxid: verified.txid,
        mode: 'pvp',
      });
    })();
    db.prepare('INSERT INTO ledger(session_id, kind, amount, note, created_at) VALUES(?, ?, ?, ?, ?)').run(
      row.id, 'buyin', config.buyInSats, verified.txid, now(),
    );
    addEvent(row.id, `Buy-in accepted ${verified.txid} (+${config.buyInSats} sats)`);
    return publicSession(sessionRow(row.id), { includeSecrets: true });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) throw new Error('Buy-in transaction already used');
    throw err;
  }
}

export async function acceptJoin({ address, pubkey, beefHex }) {
  const mode = config.gameMode;
  if (mode === 'pvp') {
    if (!beefHex) throw new Error('PvP join requires a buy-in BEEF package');
    return acceptBuyIn({ address, pubkey, beefHex });
  }

  let buyinTxid = null;
  if (mode === 'faucet' && config.faucetAntispamSats > 0) {
    if (!beefHex) throw new Error('Faucet anti-spam fee BEEF is required');
    const verified = await verifyBeefPayment({
      beefHex,
      expectedAddress: escrowAddress(),
      exactSats: config.faucetAntispamSats,
    });
    const existing = getDb().prepare('SELECT id FROM sessions WHERE buyin_txid = ?').get(verified.txid);
    if (existing) throw new Error('Anti-spam transaction already used');
    await acceptIncomingTx(verified.tx);
    buyinTxid = verified.txid;
  }

  const row = insertSession({
    address,
    pubkey,
    balance: 0,
    buyinTxid,
    mode,
  });
  addEvent(row.id, mode === 'free'
    ? 'Free-play session started (no buy-in, no payout)'
    : `Faucet session started (reward ${config.faucetFragSats} sats/frag)`);
  return publicSession(sessionRow(row.id), { includeSecrets: true });
}

export function clearClientBindings() {
  getDb().prepare(`UPDATE sessions SET client_num = NULL WHERE status = 'active'`).run();
}

export function bindClient(handle, clientNum, ticket) {
  const row = sessionRowByHandle(handle);
  if (!row || row.status !== 'active') return null;
  if (!ticket || !row.bind_token || ticket !== row.bind_token) return null;
  getDb().prepare(`UPDATE sessions SET client_num = NULL WHERE client_num = ? AND status = 'active' AND id != ?`).run(clientNum, row.id);
  getDb().prepare('UPDATE sessions SET client_num = ? WHERE id = ?').run(clientNum, row.id);
  if (row.client_num !== clientNum) addEvent(row.id, `Joined arena as client ${clientNum}`);
  return publicSession(sessionRow(row.id));
}

function bumpVictimKill(sessionId, victimKey) {
  const db = getDb();
  const row = db.prepare('SELECT kills FROM faucet_victim_kills WHERE session_id = ? AND victim_key = ?').get(sessionId, victimKey);
  const prior = row?.kills || 0;
  db.prepare(`
    INSERT INTO faucet_victim_kills(session_id, victim_key, kills) VALUES(?, ?, 1)
    ON CONFLICT(session_id, victim_key) DO UPDATE SET kills = kills + 1
  `).run(sessionId, victimKey);
  return prior;
}

function recordPvpKill(event, killer, victim) {
  const freshKiller = sessionRow(killer.id);
  const freshVictim = sessionRow(victim.id);
  const result = applyFrag({
    killerBalance: freshKiller.balance,
    victimBalance: freshVictim.balance,
    bounty: config.fragBountySats,
  });

  const tx = getDb().transaction(() => {
    getDb().prepare('UPDATE sessions SET balance = ? WHERE id = ?').run(result.killerBalance, killer.id);
    getDb().prepare('UPDATE sessions SET balance = ? WHERE id = ?').run(result.victimBalance, victim.id);
    getDb().prepare('INSERT INTO ledger(session_id, kind, amount, note, created_at) VALUES(?, ?, ?, ?, ?)').run(
      killer.id, 'frag_win', result.moved, victim.id, now(),
    );
    getDb().prepare('INSERT INTO ledger(session_id, kind, amount, note, created_at) VALUES(?, ?, ?, ?, ?)').run(
      victim.id, 'frag_loss', -result.moved, killer.id, now(),
    );
  });
  tx();

  addEvent(killer.id, `Frag on ${victim.handle}: +${result.moved} sats`);
  addEvent(victim.id, `Fragged by ${killer.handle}: -${result.moved} sats`);
  return { ...result, killerId: killer.id, victimId: victim.id, victimHandle: victim.handle };
}

function recordFaucetKill(event, killer, victim) {
  const victimIsBot = !victim;
  if (victimIsBot && !config.faucetPayBotFrags) {
    addEvent(killer.id, `Frag on bot/unpaid client ${event.victimName || event.victimNum} (bot payouts disabled)`);
    return { moved: 0, victimBroke: false, killerId: killer.id };
  }
  const victimKey = victim ? victim.id : `bot:${event.victimNum}:${event.victimName || ''}`;
  const prior = bumpVictimKill(killer.id, victimKey);
  const raw = faucetRewardForKill({
    priorKillsOnVictim: prior,
    baseSats: config.faucetFragSats,
    maxRepeats: config.faucetSameVictimMax,
  });
  const capped = applyFaucetSessionCap({
    earned: killer.balance,
    reward: raw,
    cap: config.faucetSessionCapSats,
  });
  getDb().prepare('UPDATE sessions SET balance = ? WHERE id = ?').run(capped.earned, killer.id);
  if (capped.credited > 0) {
    getDb().prepare('INSERT INTO ledger(session_id, kind, amount, note, created_at) VALUES(?, ?, ?, ?, ?)').run(
      killer.id, 'faucet_frag', capped.credited, victimKey, now(),
    );
    addEvent(killer.id, `Faucet frag: +${capped.credited} sats pending`);
  } else {
    addEvent(killer.id, 'Faucet frag paid 0 (repeat/cap)');
  }
  return { moved: capped.credited, victimBroke: false, killerId: killer.id, victimId: victim?.id };
}

export function recordKill(event) {
  const killer = getActiveByClient(event.killerNum);
  const victim = getActiveByClient(event.victimNum);
  const mode = config.gameMode;

  if (victim) {
    getDb().prepare('UPDATE sessions SET deaths = deaths + 1 WHERE id = ?').run(victim.id);
  }
  if (killer && killer.id !== victim?.id) {
    getDb().prepare('UPDATE sessions SET kills = kills + 1 WHERE id = ?').run(killer.id);
  }

  if (isWorldOrSuicide(event) || !killer || killer.id === victim?.id) {
    if (victim) addEvent(victim.id, `Death by ${event.mod} (no bounty moved)`);
    return { moved: 0, victimBroke: Boolean(victim && victim.balance <= 0) };
  }

  if (mode === 'free') {
    addEvent(killer.id, `Frag on ${victim?.handle || event.victimName || 'opponent'} (free play, no payout)`);
    return { moved: 0, victimBroke: false, killerId: killer.id, victimId: victim?.id };
  }

  if (mode === 'faucet') {
    return recordFaucetKill(event, sessionRow(killer.id), victim);
  }

  if (!victim) {
    addEvent(killer.id, `Frag on unpaid/bot client (no bounty moved)`);
    return { moved: 0, victimBroke: false };
  }
  return recordPvpKill(event, killer, victim);
}

function dayKey(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

function walletStats(address) {
  const today = dayKey();
  const row = getDb().prepare('SELECT * FROM faucet_wallet_stats WHERE address = ?').get(address);
  if (!row) return { address, last_payout_at: 0, day_key: today, day_paid: 0 };
  if (row.day_key !== today) return { ...row, day_key: today, day_paid: 0 };
  return row;
}

function recordWalletPayout(address, sats) {
  const stats = walletStats(address);
  getDb().prepare(`
    INSERT INTO faucet_wallet_stats(address, last_payout_at, day_key, day_paid)
    VALUES(?, ?, ?, ?)
    ON CONFLICT(address) DO UPDATE SET
      last_payout_at = excluded.last_payout_at,
      day_key = excluded.day_key,
      day_paid = excluded.day_paid
  `).run(address, now(), stats.day_key, stats.day_paid + sats);
}

async function settleAmount(row) {
  const mode = row.game_mode || config.gameMode;
  if (mode === 'free') {
    return { satoshis: 0, reason: 'free' };
  }
  if (mode === 'pvp') {
    return { satoshis: row.balance, reason: 'pvp' };
  }
  const pool = await walletBalance(escrowAddress());
  const stats = walletStats(row.address);
  const decision = faucetPayoutAllowed({
    pending: row.balance,
    now: now(),
    lastPayoutAt: stats.last_payout_at,
    cooldownMs: config.faucetWalletCooldownMs,
    dayPaid: stats.day_paid,
    dailyCap: config.faucetWalletDailyCapSats,
    poolBalance: pool,
    poolFloor: config.faucetPoolFloorSats,
    feeSats: config.feeSats,
  });
  return { satoshis: decision.allowed, reason: decision.reason };
}

async function waitForSettlement(sessionId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const row = sessionRow(sessionId);
    if (!row) throw new Error('Unknown session');
    if (row.status === 'settled') return publicSession(row);
    if (row.status === 'active') return null;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return publicSession(sessionRow(sessionId));
}

export async function settleSession(sessionId, reason = 'exit') {
  const db = getDb();
  const claimed = db.transaction(() => {
    const row = sessionRow(sessionId);
    if (!row) throw new Error('Unknown session');
    if (row.status === 'settled') {
      return { already: true, row };
    }
    if (row.status === 'settling') {
      return { already: true, settling: true, row };
    }
    db.prepare(`UPDATE sessions SET status = 'settling' WHERE id = ? AND status = 'active'`).run(sessionId);
    return { already: false, row: sessionRow(sessionId) };
  })();

  if (claimed.already) {
    if (claimed.settling) {
      const waited = await waitForSettlement(sessionId);
      if (waited?.status === 'settled') return waited;
    }
    return publicSession(sessionRow(sessionId));
  }

  const row = claimed.row;
  try {
    const payout = await settleAmount(row);
    let payoutTxid = null;
    let payoutBeef = null;
    if (payout.satoshis > 0) {
      const paid = await buildAndBroadcastPayout({
        toAddress: row.address,
        satoshis: payout.satoshis,
        existingHex: row.pending_payout_hex || null,
        onBuilt: async (tx) => {
          db.prepare(`
            UPDATE sessions
            SET pending_payout_txid = ?, pending_payout_hex = ?
            WHERE id = ?
          `).run(tx.id('hex'), tx.toHex(), sessionId);
        },
      });
      payoutTxid = paid.txid;
      payoutBeef = paid.beef;
      if ((row.game_mode || 'pvp') === 'faucet') recordWalletPayout(row.address, payout.satoshis);
    }
    db.prepare(`
      UPDATE sessions
      SET status = 'settled', payout_txid = ?, payout_beef = ?, settled_at = ?, client_num = NULL, connect_token = NULL, bind_token = NULL,
          pending_payout_txid = NULL, pending_payout_hex = NULL
      WHERE id = ?
    `).run(payoutTxid, payoutBeef, now(), sessionId);
    db.prepare('INSERT INTO ledger(session_id, kind, amount, note, created_at) VALUES(?, ?, ?, ?, ?)').run(
      sessionId, 'payout', -payout.satoshis, payoutTxid || `${reason}:${payout.reason}`, now(),
    );
    addEvent(sessionId, payoutTxid
      ? `Settled ${payout.satoshis} sats via ${payoutTxid} (${reason})`
      : `Settled with zero payout (${reason}${payout.reason && payout.reason !== 'pvp' ? `, ${payout.reason}` : ''})`);
    return publicSession(sessionRow(sessionId));
  } catch (error) {
    if (!error.ambiguous) {
      db.prepare(`
        UPDATE sessions
        SET status = 'active', pending_payout_txid = NULL, pending_payout_hex = NULL
        WHERE id = ? AND status = 'settling'
      `).run(sessionId);
    } else {
      db.prepare(`UPDATE sessions SET status = 'active' WHERE id = ? AND status = 'settling'`).run(sessionId);
    }
    addEvent(sessionId, `Payout failed: ${error.message}`);
    throw error;
  }
}

export async function settleByClient(clientNum, reason) {
  const row = getActiveByClient(clientNum);
  if (!row) return null;
  return settleSession(row.id, reason);
}

export function listTimedOutSessions(nowMs, joinTimeoutMs) {
  return getDb().prepare(`
    SELECT id FROM sessions
    WHERE status = 'active' AND client_num IS NULL AND created_at <= ?
  `).all(nowMs - joinTimeoutMs);
}

export function listRecoverableSessions() {
  return getDb().prepare(`SELECT * FROM sessions WHERE status IN ('active', 'settling')`).all();
}

export async function settleRecoverableSessions(reason = 'restart') {
  const rows = listRecoverableSessions();
  const results = [];
  for (const row of rows) {
    try {
      getDb().prepare(`UPDATE sessions SET status = 'active' WHERE id = ? AND status = 'settling'`).run(row.id);
      results.push(await settleSession(row.id, reason));
    } catch (err) {
      console.error(`${reason} settle failed`, row.id, err);
      results.push({ id: row.id, status: 'active', error: err.message || String(err) });
    }
  }
  return results;
}

export async function recoverUnsettled() {
  return settleRecoverableSessions('restart');
}

export function sessionAuthMatches(sessionId, token) {
  const row = sessionRow(sessionId);
  if (!row) return false;
  if (row.status === 'settled') return true;
  return Boolean(token && row.connect_token && token === row.connect_token);
}

export function requiredJoinSats() {
  return advertisedBuyInSats();
}
