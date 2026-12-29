import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../server/config.js';

test('dedicated server bind address defaults to loopback', () => {
  const previous = process.env.GAME_BIND_ADDRESS;
  delete process.env.GAME_BIND_ADDRESS;
  assert.equal(config.gameBindAddress, '127.0.0.1');
  process.env.GAME_BIND_ADDRESS = '0.0.0.0';
  assert.equal(config.gameBindAddress, '0.0.0.0');
  if (previous == null) delete process.env.GAME_BIND_ADDRESS;
  else process.env.GAME_BIND_ADDRESS = previous;
});
