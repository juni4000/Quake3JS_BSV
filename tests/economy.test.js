import test from 'node:test';
import assert from 'node:assert/strict';
import { applyFrag, isWorldOrSuicide, parseGameLogLine } from '../server/economy.js';

test('frag bounty moves sats and clamps at zero', () => {
  const full = applyFrag({ killerBalance: 1000, victimBalance: 1000, bounty: 100 });
  assert.equal(full.moved, 100);
  assert.equal(full.killerBalance, 1100);
  assert.equal(full.victimBalance, 900);

  const partial = applyFrag({ killerBalance: 1000, victimBalance: 40, bounty: 100 });
  assert.equal(partial.moved, 40);
  assert.equal(partial.victimBalance, 0);
  assert.equal(partial.victimBroke, true);

  const broke = applyFrag({ killerBalance: 1000, victimBalance: 0, bounty: 100 });
  assert.equal(broke.moved, 0);
  assert.equal(broke.killerBalance, 1000);
});

test('suicides and world kills are not player frags', () => {
  assert.equal(isWorldOrSuicide({ killerNum: 2, victimNum: 2, mod: 'MOD_ROCKET' }), true);
  assert.equal(isWorldOrSuicide({ killerNum: 1022, victimNum: 2, mod: 'MOD_FALLING' }), true);
  assert.equal(isWorldOrSuicide({ killerNum: 1, victimNum: 2, mod: 'MOD_ROCKET' }), false);
});

test('parses authoritative dedicated-server log lines', () => {
  assert.deepEqual(parseGameLogLine('  0:12 Kill: 1 0 10: Paaa killed Pbbb by MOD_ROCKET'), {
    type: 'kill',
    killerNum: 1,
    victimNum: 0,
    modNum: 10,
    killerName: 'Paaa',
    victimName: 'Pbbb',
    mod: 'MOD_ROCKET',
  });
  assert.equal(parseGameLogLine('ClientDisconnect: 3').clientNum, 3);
  assert.equal(parseGameLogLine('ClientUserinfoChanged: 2 n\\Pabc123\\t\\0').name, 'Pabc123');
  const bound = parseGameLogLine('ClientUserinfoChanged: 2 n\\Pabc123\\t\\0\\bsvticket\\tok123\\skill\\');
  assert.equal(bound.ticket, 'tok123');
  assert.equal(bound.bot, true);
});

test('stock ioq3 ClientUserinfoChanged lines omit custom userinfo keys', async () => {
  const { parseDumpUser } = await import('../server/economy.js');
  const realistic = '     0:04 ClientUserinfoChanged: 0 n\\P0123456789abcdef\\t\\0\\model\\sarge\\hmodel\\sarge\\g_redteam\\\\g_blueteam\\\\c1\\4\\c2\\5\\hc\\100\\w\\0\\l\\0\\tt\\0\\tl\\0';
  const parsed = parseGameLogLine(realistic);
  assert.equal(parsed.type, 'userinfo');
  assert.equal(parsed.clientNum, 0);
  assert.equal(parsed.name, 'P0123456789abcdef');
  assert.equal(parsed.ticket, '');
  assert.equal(parsed.bot, false);

  const dumped = parseDumpUser(`print
userinfo
--------
ip                  127.0.0.1
name                P0123456789abcdef
bsvticket           aabbccddeeff00112233445566778899
model               sarge
rate                25000
`);
  assert.equal(dumped.name, 'P0123456789abcdef');
  assert.equal(dumped.ticket, 'aabbccddeeff00112233445566778899');
  assert.equal(dumped.bot, undefined);

  const spoofed = parseDumpUser(`userinfo
--------
name                P0123456789abcdef
skill               3
`);
  assert.equal(spoofed.bot, undefined);
  assert.equal(spoofed.fields.skill, '3');
});
