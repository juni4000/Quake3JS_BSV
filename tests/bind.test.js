import test from 'node:test';
import assert from 'node:assert/strict';
import { P2PKH, PrivateKey, Transaction } from '@bsv/sdk';
import { useTempDb } from './helpers.js';

useTempDb();
const { getDb, closeDb } = await import('../server/db.js');
const chain = await import('../server/chain.js');
const escrow = await import('../server/escrow.js');
const { config } = await import('../server/config.js');
const { parseGameLogLine, parseDumpUser } = await import('../server/economy.js');
const { resolveAndBindClient } = await import('../server/bind.js');

test.after(() => closeDb());

async function fundedSession() {
  getDb();
  await chain.initChain();
  const player = PrivateKey.fromRandom();
  const address = player.toAddress('testnet');
  await chain.faucetTo(address, 20000);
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
    if (collected >= config.buyInSats + config.feeSats + 200) break;
  }
  tx.addP2PKHOutput(chain.escrowAddress(), config.buyInSats);
  tx.addP2PKHOutput(address);
  await tx.fee(config.feeSats);
  await tx.sign();
  const session = await escrow.acceptBuyIn({
    address,
    pubkey: player.toPublicKey().toString(),
    beefHex: tx.toHexBEEF(),
  });
  return session;
}

function stockUserinfoLine(clientNum, handle) {
  return `     0:03 ClientUserinfoChanged: ${clientNum} n\\${handle}\\t\\0\\model\\sarge\\hmodel\\sarge\\g_redteam\\\\g_blueteam\\\\c1\\4\\c2\\5\\hc\\100\\w\\0\\l\\0\\tt\\0\\tl\\0`;
}

function dumpUserOutput({ name, ticket, bot = false }) {
  return `userinfo
--------
ip                  127.0.0.1
name                ${name}
model               sarge
${ticket ? `bsvticket           ${ticket}\n` : ''}${bot ? 'skill               3\n' : ''}rate                25000
`;
}

test('a real ioq3 userinfo log binds only after dumpuser reveals the matching ticket', async () => {
  const session = await fundedSession();
  const event = parseGameLogLine(stockUserinfoLine(2, session.handle));
  assert.equal(event.ticket, '');

  const missing = await resolveAndBindClient({
    clientNum: event.clientNum,
    name: event.name,
    ticket: event.ticket,
    bot: event.bot,
    readUserinfo: async () => dumpUserOutput({ name: session.handle, ticket: '' }),
  });
  assert.equal(missing.ok, false);
  assert.equal(escrow.getSession(session.id).clientNum, null);

  const bound = await resolveAndBindClient({
    clientNum: event.clientNum,
    name: event.name,
    ticket: event.ticket,
    bot: event.bot,
    readUserinfo: async () => dumpUserOutput({ name: session.handle, ticket: session.bindTicket }),
  });
  assert.equal(bound.ok, true);
  assert.equal(escrow.getSession(session.id).clientNum, 2);

  const kill = escrow.recordKill({
    killerNum: 2,
    victimNum: 3,
    killerName: session.handle,
    victimName: 'bot',
    mod: 'MOD_ROCKET',
  });
  assert.equal(escrow.getSession(session.id).kills, 1);
  assert.equal(kill.moved, 0);
});

test('an outsider cannot bind or occupy another player session from dumpuser output', async () => {
  const victim = await fundedSession();
  const attackerHandle = 'Pffffffffffffffff';
  const event = parseGameLogLine(stockUserinfoLine(4, victim.handle));

  const stolenName = await resolveAndBindClient({
    clientNum: 4,
    name: event.name,
    ticket: '',
    bot: false,
    readUserinfo: async () => dumpUserOutput({ name: victim.handle, ticket: 'not-the-ticket' }),
  });
  assert.equal(stolenName.ok, false);
  assert.equal(stolenName.reason, 'ticket-mismatch');
  assert.equal(escrow.getSession(victim.id).clientNum, null);

  const wrongHandle = await resolveAndBindClient({
    clientNum: 5,
    name: attackerHandle,
    ticket: '',
    bot: false,
    readUserinfo: async () => dumpUserOutput({ name: attackerHandle, ticket: victim.bindTicket }),
  });
  assert.equal(wrongHandle.ok, false);
  assert.equal(wrongHandle.reason, 'no-session');
  assert.equal(escrow.getActiveByClient(5), undefined);

  const parsed = parseDumpUser(dumpUserOutput({ name: victim.handle, ticket: victim.bindTicket }));
  assert.equal(parsed.ticket, victim.bindTicket);
  assert.notEqual(victim.bindTicket, victim.connectToken);
});

test('client-supplied skill in dumpuser does not exempt an unbound human', async () => {
  const session = await fundedSession();
  const spoofed = await resolveAndBindClient({
    clientNum: 6,
    name: 'outsider',
    ticket: '',
    bot: false,
    readUserinfo: async () => dumpUserOutput({ name: 'outsider', ticket: '', bot: true }),
  });
  assert.equal(spoofed.ok, false);
  assert.equal(spoofed.reason, 'no-session');
  const parsed = parseDumpUser(dumpUserOutput({ name: session.handle, ticket: session.bindTicket, bot: true }));
  assert.equal(parsed.ticket, session.bindTicket);
  assert.equal(parsed.bot, undefined);
});
