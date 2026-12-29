import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isJoinableLobbyServer,
  lobbyCardModel,
  parseSafeHttpUrl,
  parseSafeWsUrl,
} from '../public/safe-lobby.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('lobby card rendering treats announcement and status fields as text', () => {
  const model = lobbyCardModel({
    name: '<img src=x onerror=alert(1)>',
    mode: 'pvp" onclick="alert(1)',
    map: 'q3dm1',
    buyInSats: 1000,
    fragBountySats: 100,
    maxPlayers: 8,
    serverPubKey: '02ab',
    buildHash: '<script>steal()</script>',
    httpUrl: 'http://127.0.0.1:8080',
    wsUrl: 'ws://127.0.0.1:27960',
    live: {
      reachable: true,
      map: '<svg onload=alert(1)>',
      players: '<b>9</b>',
      pingMs: 12,
    },
  });
  assert.equal(model.name, '<img src=x onerror=alert(1)>');
  assert.equal(model.mode, '');
  assert.equal(model.map, '<svg onload=alert(1)>');
  assert.equal(model.buildHash, '<script>steal()</script>');
  assert.equal(model.players, '— / 8');
  assert.equal(isJoinableLobbyServer({
    mode: 'pvp',
    httpUrl: 'javascript:alert(1)',
    wsUrl: 'ws://127.0.0.1:27960',
  }), false);
});

test('only http(s) and ws(s) lobby URLs are accepted by the browser client', () => {
  assert.equal(parseSafeHttpUrl('https://arena.example/play')?.protocol, 'https:');
  assert.equal(parseSafeWsUrl('wss://arena.example/ws')?.protocol, 'wss:');
  assert.equal(parseSafeHttpUrl('javascript:alert(1)'), null);
  assert.equal(parseSafeHttpUrl('data:text/html,hi'), null);
  assert.equal(parseSafeWsUrl('http://127.0.0.1:27960'), null);
  assert.equal(parseSafeHttpUrl('http://user:pass@evil.example'), null);
});

test('the lobby UI no longer assigns untrusted HTML or unchecked navigation targets', () => {
  const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  assert.equal(app.includes('card.innerHTML'), false);
  assert.equal(app.includes('location.href = server.httpUrl'), false);
  assert.match(app, /textContent = model\.name/);
  assert.match(app, /parseSafeHttpUrl/);
  assert.match(app, /location\.assign\(target\.href\)/);
});
