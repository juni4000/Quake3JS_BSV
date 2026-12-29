import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectionlessCommand,
  shouldForwardClientPacket,
} from '../server/gateway.js';
import { config } from '../server/config.js';

function oob(text) {
  return Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.from(text, 'utf8')]);
}

test('gateway forwards game packets and needed connectionless commands', () => {
  assert.equal(shouldForwardClientPacket(Buffer.from([0x01, 0x02, 0x03, 0x04])), true);
  assert.equal(shouldForwardClientPacket(oob('getchallenge 123')), true);
  assert.equal(shouldForwardClientPacket(oob('connect "\\name\\player"')), true);
  assert.equal(shouldForwardClientPacket(oob('getstatus')), true);
  assert.equal(shouldForwardClientPacket(oob('getinfo xyz')), true);
  assert.equal(shouldForwardClientPacket(oob('disconnect')), true);
});

test('gateway blocks rcon even with ioq3 parser bypasses', () => {
  const blocked = [
    'rcon arena-rcon dumpuser 0',
    'RCON arena-rcon dumpuser 0',
    'Rcon arena-rcon clientkick 1',
    '  rcon arena-rcon status',
    '\trcon arena-rcon status',
    '"rcon" arena-rcon dumpuser 2',
    'rcon arena-rcon kick all',
  ];
  for (const payload of blocked) {
    const buf = oob(payload);
    assert.equal(connectionlessCommand(buf), 'rcon', payload);
    assert.equal(shouldForwardClientPacket(buf), false, payload);
  }
  assert.equal(shouldForwardClientPacket(oob('status')), false);
  assert.equal(shouldForwardClientPacket(oob('dumpuser 0')), false);
});

test('rcon password has no shared hardcoded default', () => {
  const previous = process.env.RCON_PASSWORD;
  delete process.env.RCON_PASSWORD;
  const generated = config.rconPassword;
  assert.notEqual(generated, 'arena-rcon');
  assert.match(generated, /^[0-9a-f]{36}$/);
  assert.equal(config.rconPassword, generated);
  if (previous == null) delete process.env.RCON_PASSWORD;
  else process.env.RCON_PASSWORD = previous;
});
