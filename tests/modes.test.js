import test from 'node:test';
import assert from 'node:assert/strict';
import { PrivateKey } from '@bsv/sdk';
import { useTempDb } from './helpers.js';

useTempDb();
process.env.FAUCET_WALLET_COOLDOWN_MS = '0';
process.env.FAUCET_POOL_FLOOR_SATS = '0';
process.env.FAUCET_PAY_BOT_FRAGS = 'false';
process.env.FAUCET_FRAG_SATS = '5';
process.env.FAUCET_SESSION_CAP_SATS = '12';
process.env.FAUCET_SAME_VICTIM_MAX = '3';
process.env.FAUCET_WALLET_DAILY_CAP_SATS = '200';

const { getDb, closeDb } = await import('../server/db.js');
const chain = await import('../server/chain.js');
const escrow = await import('../server/escrow.js');
const { faucetRewardForKill, applyFaucetSessionCap, faucetPayoutAllowed } = await import('../server/modes.js');

test.after(() => closeDb());

async function player() {
  getDb();
  await chain.initChain();
  const key = PrivateKey.fromRandom();
  return { key, address: key.toAddress('testnet'), pubkey: key.toPublicKey().toString() };
}

test('faucet reward halves on repeated victims and stops at the repeat cap', () => {
  assert.equal(faucetRewardForKill({ priorKillsOnVictim: 0, baseSats: 5, maxRepeats: 3 }), 5);
  assert.equal(faucetRewardForKill({ priorKillsOnVictim: 1, baseSats: 5, maxRepeats: 3 }), 2);
  assert.equal(faucetRewardForKill({ priorKillsOnVictim: 2, baseSats: 5, maxRepeats: 3 }), 1);
  assert.equal(faucetRewardForKill({ priorKillsOnVictim: 3, baseSats: 5, maxRepeats: 3 }), 0);
  const capped = applyFaucetSessionCap({ earned: 10, reward: 5, cap: 12 });
  assert.equal(capped.credited, 2);
  assert.equal(capped.earned, 12);
});

test('faucet payout respects cooldown, daily cap, and pool floor', () => {
  const cooled = faucetPayoutAllowed({
    pending: 10,
    now: 1000,
    lastPayoutAt: 900,
    cooldownMs: 500,
    dayPaid: 0,
    dailyCap: 200,
    poolBalance: 5000,
    poolFloor: 1000,
    feeSats: 50,
  });
  assert.equal(cooled.allowed, 0);

  const daily = faucetPayoutAllowed({
    pending: 10,
    now: 5000,
    lastPayoutAt: 0,
    cooldownMs: 0,
    dayPaid: 195,
    dailyCap: 200,
    poolBalance: 5000,
    poolFloor: 1000,
    feeSats: 50,
  });
  assert.equal(daily.allowed, 5);

  const floor = faucetPayoutAllowed({
    pending: 10,
    now: 5000,
    lastPayoutAt: 0,
    cooldownMs: 0,
    dayPaid: 0,
    dailyCap: 200,
    poolBalance: 1040,
    poolFloor: 1000,
    feeSats: 50,
  });
  assert.equal(floor.allowed, 0);
});

test('faucet mode pays micro-sats with anti-farm limits and ignores bot frags by default', async () => {
  process.env.GAME_MODE = 'faucet';
  const a = await player();
  const b = await player();
  const sessionA = await escrow.acceptJoin({ address: a.address, pubkey: a.pubkey });
  const sessionB = await escrow.acceptJoin({ address: b.address, pubkey: b.pubkey });
  assert.equal(sessionA.balance, 0);
  assert.equal(sessionA.mode, 'faucet');
  escrow.bindClient(sessionA.handle, 0, sessionA.connectToken);
  escrow.bindClient(sessionB.handle, 1, sessionB.connectToken);

  const first = escrow.recordKill({ killerNum: 0, victimNum: 1, victimName: sessionB.handle, mod: 'MOD_ROCKET' });
  assert.equal(first.moved, 5);
  const second = escrow.recordKill({ killerNum: 0, victimNum: 1, victimName: sessionB.handle, mod: 'MOD_ROCKET' });
  assert.equal(second.moved, 2);
  const third = escrow.recordKill({ killerNum: 0, victimNum: 1, victimName: sessionB.handle, mod: 'MOD_ROCKET' });
  assert.equal(third.moved, 1);
  const fourth = escrow.recordKill({ killerNum: 0, victimNum: 1, victimName: sessionB.handle, mod: 'MOD_ROCKET' });
  assert.equal(fourth.moved, 0);
  assert.equal(escrow.getSession(sessionA.id).balance, 8);

  const suicide = escrow.recordKill({ killerNum: 0, victimNum: 0, mod: 'MOD_SUICIDE' });
  assert.equal(suicide.moved, 0);

  const bot = escrow.recordKill({ killerNum: 0, victimNum: 7, victimName: 'Sarge', mod: 'MOD_ROCKET' });
  assert.equal(bot.moved, 0);

  const settled = await escrow.settleSession(sessionA.id, 'cashout');
  assert.equal(settled.status, 'settled');
  assert.ok(settled.payoutTxid);
  const again = await escrow.settleSession(sessionA.id, 'cashout');
  assert.equal(again.payoutTxid, settled.payoutTxid);
});

test('faucet session cap stops further accrual', async () => {
  process.env.GAME_MODE = 'faucet';
  const a = await player();
  const b = await player();
  const c = await player();
  const sessionA = await escrow.acceptJoin({ address: a.address, pubkey: a.pubkey });
  const sessionB = await escrow.acceptJoin({ address: b.address, pubkey: b.pubkey });
  const sessionC = await escrow.acceptJoin({ address: c.address, pubkey: c.pubkey });
  escrow.bindClient(sessionA.handle, 0, sessionA.connectToken);
  escrow.bindClient(sessionB.handle, 1, sessionB.connectToken);
  escrow.bindClient(sessionC.handle, 2, sessionC.connectToken);
  escrow.recordKill({ killerNum: 0, victimNum: 1, victimName: 'b', mod: 'MOD_ROCKET' });
  escrow.recordKill({ killerNum: 0, victimNum: 2, victimName: 'c', mod: 'MOD_ROCKET' });
  escrow.recordKill({ killerNum: 0, victimNum: 1, victimName: 'b', mod: 'MOD_ROCKET' });
  assert.equal(escrow.getSession(sessionA.id).balance, 12);
});

test('free mode records frags without buy-in or payout', async () => {
  process.env.GAME_MODE = 'free';
  const a = await player();
  const b = await player();
  const sessionA = await escrow.acceptJoin({ address: a.address, pubkey: a.pubkey });
  const sessionB = await escrow.acceptJoin({ address: b.address, pubkey: b.pubkey });
  assert.equal(sessionA.balance, 0);
  escrow.bindClient(sessionA.handle, 0, sessionA.connectToken);
  escrow.bindClient(sessionB.handle, 1, sessionB.connectToken);
  const frag = escrow.recordKill({ killerNum: 0, victimNum: 1, mod: 'MOD_ROCKET' });
  assert.equal(frag.moved, 0);
  assert.equal(escrow.getSession(sessionA.id).kills, 1);
  assert.equal(escrow.getSession(sessionB.id).deaths, 1);
  const settled = await escrow.settleSession(sessionA.id, 'cashout');
  assert.equal(settled.status, 'settled');
  assert.equal(settled.payoutTxid, null);
});

test('pvp mode still requires a buy-in join path', async () => {
  process.env.GAME_MODE = 'pvp';
  const a = await player();
  await assert.rejects(() => escrow.acceptJoin({ address: a.address, pubkey: a.pubkey }), /buy-in/);
});
