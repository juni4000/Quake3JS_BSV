import crypto from 'node:crypto';
import { getDb, addEvent, listEvents } from './db.js';
import { config } from './config.js';
import { applyFrag, isWorldOrSuicide } from './economy.js';
import { acceptIncomingTx, buildAndBroadcastPayout, escrowAddress, verifyBeefPayment } from './chain.js';

function now() {
  return Date.now();
}

function sessionRow(id) {
  return getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(id);
}

export function publicSession(row) {
  if (!row) return null;
  return {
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
    events: listEvents(row.id),
  };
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
  return `P${crypto.randomBytes(3).toString('hex')}`;
}

export async function acceptBuyIn({ address, pubkey, beefHex }) {
  const verified = await verifyBeefPayment({
    beefHex,
    expectedAddress: escrowAddress(),
    minimumSats: config.buyInSats,
  });

  const existing = getDb().prepare('SELECT id FROM sessions WHERE buyin_txid = ?').get(verified.txid);
  if (existing) throw new Error('Buy-in transaction already used');

  await acceptIncomingTx(verified.tx);

  const id = crypto.randomBytes(12).toString('hex');
  const handle = newHandle();
  getDb().prepare(`
    INSERT INTO sessions(id, address, pubkey, handle, status, balance, kills, deaths, buyin_txid, created_at)
    VALUES(?, ?, ?, ?, 'active', ?, 0, 0, ?, ?)
  `).run(id, address, pubkey, handle, config.buyInSats, verified.txid, now());
  getDb().prepare('INSERT INTO ledger(session_id, kind, amount, note, created_at) VALUES(?, ?, ?, ?, ?)').run(
    id, 'buyin', config.buyInSats, verified.txid, now(),
  );
  addEvent(id, `Buy-in accepted ${verified.txid} (+${config.buyInSats} sats)`);
  return publicSession(sessionRow(id));
}

export function clearClientBindings() {
  getDb().prepare(`UPDATE sessions SET client_num = NULL WHERE status = 'active'`).run();
}

export function bindClient(handle, clientNum) {
  const row = sessionRowByHandle(handle);
  if (!row || row.status !== 'active') return null;
  // A dedicated-server restart reuses client numbers. Drop any stale binding first.
  getDb().prepare(`UPDATE sessions SET client_num = NULL WHERE client_num = ? AND status = 'active' AND id != ?`).run(clientNum, row.id);
  getDb().prepare('UPDATE sessions SET client_num = ? WHERE id = ?').run(clientNum, row.id);
  if (row.client_num !== clientNum) addEvent(row.id, `Joined arena as client ${clientNum}`);
  return publicSession(sessionRow(row.id));
}

export function recordKill(event) {
  const killer = getActiveByClient(event.killerNum);
  const victim = getActiveByClient(event.victimNum);

  if (victim) {
    getDb().prepare('UPDATE sessions SET deaths = deaths + 1 WHERE id = ?').run(victim.id);
  }
  if (killer && killer.id !== victim?.id) {
    getDb().prepare('UPDATE sessions SET kills = kills + 1 WHERE id = ?').run(killer.id);
  }

  if (isWorldOrSuicide(event) || !killer || !victim || killer.id === victim.id) {
    if (victim) addEvent(victim.id, `Death by ${event.mod} (no bounty moved)`);
    return { moved: 0, victimBroke: Boolean(victim && victim.balance <= 0) };
  }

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

export async function settleSession(sessionId, reason = 'exit') {
  const db = getDb();
  const claimed = db.transaction(() => {
    const row = sessionRow(sessionId);
    if (!row) throw new Error('Unknown session');
    if (row.status === 'settled') {
      return { already: true, row };
    }
    if (row.status === 'settling') {
      return { already: true, row };
    }
    db.prepare(`UPDATE sessions SET status = 'settling' WHERE id = ? AND status = 'active'`).run(sessionId);
    return { already: false, row: sessionRow(sessionId) };
  })();

  if (claimed.already) {
    const row = sessionRow(sessionId);
    return publicSession(row);
  }

  const row = claimed.row;
  try {
    let payoutTxid = null;
    let payoutBeef = null;
    if (row.balance > 0) {
      const paid = await buildAndBroadcastPayout({ toAddress: row.address, satoshis: row.balance });
      payoutTxid = paid.txid;
      payoutBeef = paid.beef;
    }
    db.prepare(`
      UPDATE sessions
      SET status = 'settled', payout_txid = ?, payout_beef = ?, settled_at = ?, client_num = NULL
      WHERE id = ?
    `).run(payoutTxid, payoutBeef, now(), sessionId);
    db.prepare('INSERT INTO ledger(session_id, kind, amount, note, created_at) VALUES(?, ?, ?, ?, ?)').run(
      sessionId, 'payout', -row.balance, payoutTxid || reason, now(),
    );
    addEvent(sessionId, payoutTxid
      ? `Settled ${row.balance} sats via ${payoutTxid} (${reason})`
      : `Settled with zero balance (${reason})`);
    return publicSession(sessionRow(sessionId));
  } catch (error) {
    db.prepare(`UPDATE sessions SET status = 'active' WHERE id = ? AND status = 'settling'`).run(sessionId);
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

export async function recoverUnsettled() {
  const rows = getDb().prepare(`SELECT id FROM sessions WHERE status IN ('active', 'settling')`).all();
  const results = [];
  for (const row of rows) {
    // After a restart, active sessions are no longer in the arena. Settle them once.
    getDb().prepare(`UPDATE sessions SET status = 'active' WHERE id = ? AND status = 'settling'`).run(row.id);
    results.push(await settleSession(row.id, 'restart'));
  }
  return results;
}
