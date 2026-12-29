import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveEngineAsset, resolveGameAsset } from '../server/assets.js';

function tempTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bsv-assets-'));
  fs.mkdirSync(path.join(root, 'baseq3', 'vm'), { recursive: true });
  fs.mkdirSync(path.join(root, 'baseoa', 'vm'), { recursive: true });
  fs.mkdirSync(path.join(root, 'home', 'baseq3'), { recursive: true });
  fs.writeFileSync(path.join(root, 'baseq3', 'pak0.pk3'), 'pak');
  fs.writeFileSync(path.join(root, 'baseoa', 'pak0.pk3'), 'pak');
  fs.writeFileSync(path.join(root, 'baseoa', 'zzz-clawspan.pk3'), 'pak');
  fs.writeFileSync(path.join(root, 'baseq3', 'vm', 'cgame.qvm'), 'qvm');
  fs.writeFileSync(path.join(root, 'baseoa', 'vm', 'cgame.qvm'), 'qvm');
  fs.writeFileSync(path.join(root, 'arena.sqlite'), 'secret-db');
  fs.writeFileSync(path.join(root, 'arena.sqlite-wal'), 'secret-wal');
  fs.writeFileSync(path.join(root, 'arena.sqlite-shm'), 'secret-shm');
  fs.writeFileSync(path.join(root, 'home', 'baseq3', 'games.log'), 'log');
  fs.writeFileSync(path.join(root, 'secret.txt'), 'nope');
  return root;
}

test('game asset allowlist serves pk3 and qvm files only', () => {
  const root = tempTree();
  assert.equal(path.basename(resolveGameAsset(root, '/baseq3/pak0.pk3')), 'pak0.pk3');
  assert.equal(path.basename(resolveGameAsset(root, '/baseoa/zzz-clawspan.pk3')), 'zzz-clawspan.pk3');
  assert.equal(path.basename(resolveGameAsset(root, '/baseq3/vm/cgame.qvm')), 'cgame.qvm');
  assert.equal(path.basename(resolveGameAsset(root, '/baseoa/vm/cgame.qvm')), 'cgame.qvm');
  assert.equal(resolveGameAsset(root, '/arena.sqlite'), null);
  assert.equal(resolveGameAsset(root, '/arena.sqlite-wal'), null);
  assert.equal(resolveGameAsset(root, '/arena.sqlite-shm'), null);
  assert.equal(resolveGameAsset(root, '/home/baseq3/games.log'), null);
  assert.equal(resolveGameAsset(root, '/secret.txt'), null);
});

test('game asset allowlist rejects traversal and escaping symlinks', () => {
  const root = tempTree();
  assert.equal(resolveGameAsset(root, '/baseq3/../arena.sqlite'), null);
  assert.equal(resolveGameAsset(root, '/baseq3/%2e%2e/arena.sqlite'), null);
  assert.equal(resolveGameAsset(root, '/baseq3/vm/../../arena.sqlite'), null);
  assert.equal(resolveGameAsset(root, '/../etc/passwd'), null);

  const link = path.join(root, 'baseq3', 'pak9.pk3');
  fs.symlinkSync(path.join(root, 'arena.sqlite'), link);
  assert.equal(resolveGameAsset(root, '/baseq3/pak9.pk3'), null);
});

test('engine asset allowlist serves only the browser client files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bsv-engine-'));
  fs.writeFileSync(path.join(root, 'ioquake3.js'), 'js');
  fs.writeFileSync(path.join(root, 'ioquake3.wasm'), 'wasm');
  fs.writeFileSync(path.join(root, 'ioq3ded'), 'ded');
  assert.equal(path.basename(resolveEngineAsset(root, '/ioquake3.js')), 'ioquake3.js');
  assert.equal(path.basename(resolveEngineAsset(root, '/ioquake3.wasm')), 'ioquake3.wasm');
  assert.equal(resolveEngineAsset(root, '/ioq3ded'), null);
  assert.equal(resolveEngineAsset(root, '/../arena.sqlite'), null);
});
