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
