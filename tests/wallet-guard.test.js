import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrivateKey } from '@bsv/sdk';
import {
  backupPayload,
  backupSecretWarning,
  generatedBackupNudge,
  hasStoredWallet,
  isSameWalletKey,
  needsReplaceConfirmation,
  planWalletWrite,
  replaceConfirmationCopy,
  restoreStoredWallet,
} from '../public/wallet-guard.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseWallet(wif) {
  const key = PrivateKey.fromWif(String(wif).trim());
  return {
    wif: key.toWif([0xef]),
    address: key.toAddress('testnet'),
    pubkey: key.toPublicKey().toString(),
  };
}

function sampleWif() {
  return PrivateKey.fromRandom().toWif([0xef]);
}

test('existing stored wallets still use the original localStorage key', () => {
  const walletSrc = fs.readFileSync(path.join(root, 'web/wallet.js'), 'utf8');
  const bundle = fs.readFileSync(path.join(root, 'public/wallet.bundle.js'), 'utf8');
  assert.match(walletSrc, /const STORAGE_KEY = 'bsv-quake-wif'/);
  assert.match(bundle, /var STORAGE_KEY = "bsv-quake-wif"/);
  assert.equal(hasStoredWallet(''), false);
  assert.equal(hasStoredWallet('  cExistingWif  '), true);
});

test('replacing a stored wallet requires confirmation unless the imported key is the same', () => {
  const stored = sampleWif();
  const other = sampleWif();
  assert.equal(needsReplaceConfirmation({ storedWif: '', incomingWif: stored, parseWallet, action: 'generate' }), false);
  assert.equal(needsReplaceConfirmation({ storedWif: stored, incomingWif: other, parseWallet, action: 'generate' }), true);
  assert.equal(needsReplaceConfirmation({ storedWif: stored, incomingWif: other, parseWallet, action: 'import' }), true);
  assert.equal(needsReplaceConfirmation({ storedWif: stored, incomingWif: stored, parseWallet, action: 'import' }), false);
  assert.equal(needsReplaceConfirmation({
    storedWif: stored,
    incomingWif: `  ${stored}  `,
    parseWallet,
    action: 'import',
  }), false);
  assert.equal(isSameWalletKey(stored, parseWallet(stored).wif, parseWallet), true);
});

test('a stored key that failed to load still requires confirmation before replacement', () => {
  const broken = 'not-a-valid-wif';
  const next = sampleWif();
  assert.equal(needsReplaceConfirmation({
    storedWif: broken,
    incomingWif: next,
    parseWallet,
    action: 'generate',
  }), true);
  assert.equal(needsReplaceConfirmation({
    storedWif: broken,
    incomingWif: next,
    parseWallet,
    action: 'import',
  }), true);
  assert.equal(needsReplaceConfirmation({
    storedWif: broken,
    incomingWif: broken,
    parseWallet,
    action: 'import',
  }), false);
  const copy = replaceConfirmationCopy({ action: 'generate', storedFailedToLoad: true });
  assert.match(copy, /could not be loaded/);
  assert.match(copy, /funds and payouts/);
  assert.match(copy, /Back up the current key first/);
});

test('cancelling a replacement leaves the stored wallet untouched', () => {
  const stored = sampleWif();
  const next = sampleWif();
  const cancelled = planWalletWrite({
    storedWif: stored,
    incomingWif: next,
    parseWallet,
    action: 'generate',
    confirmed: false,
  });
  assert.equal(cancelled.write, false);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.storedWif, stored);

  const replaced = planWalletWrite({
    storedWif: stored,
    incomingWif: next,
    parseWallet,
    action: 'import',
    confirmed: true,
  });
  assert.equal(replaced.write, true);
  assert.equal(replaced.nextWif, next);

  const same = planWalletWrite({
    storedWif: stored,
    incomingWif: stored,
    parseWallet,
    action: 'import',
    confirmed: false,
  });
  assert.equal(same.write, true);
  assert.equal(same.reason, 'same-key');
});

test('backup uses the stored WIF locally and warns that it must stay secret', () => {
  const stored = sampleWif();
  assert.equal(backupPayload(`  ${stored}  `), stored);
  assert.equal(backupPayload(''), null);
  assert.match(backupSecretWarning(), /Keep it secret/);
  assert.match(generatedBackupNudge(), /Back it up now/);
  assert.match(replaceConfirmationCopy({ action: 'import' }), /lose access to funds and payouts/);
});

test('a balance failure after a valid stored WIF keeps the wallet usable', async () => {
  const stored = sampleWif();
  const restored = await restoreStoredWallet({
    storedWif: stored,
    parseWallet,
    loadBalance: async () => {
      throw new Error('Request failed (503)');
    },
  });
  assert.equal(restored.wallet.address, parseWallet(stored).address);
  assert.equal(restored.storedWalletFailed, false);
  assert.equal(restored.loadError, null);
  assert.equal(restored.balanceError.message, 'Request failed (503)');
});

test('an invalid or unreadable stored WIF still marks the wallet as failed to load', async () => {
  const restored = await restoreStoredWallet({
    storedWif: 'not-a-valid-wif',
    parseWallet,
    loadBalance: async () => {
      throw new Error('balance should not run for a broken key');
    },
  });
  assert.equal(restored.wallet, null);
  assert.equal(restored.storedWalletFailed, true);
  assert.ok(restored.loadError);
  assert.equal(restored.balanceError, null);

  const wrongNetwork = await restoreStoredWallet({
    storedWif: sampleWif(),
    parseWallet: () => {
      throw new Error('WIF is for the wrong network');
    },
    loadBalance: async () => {
      throw new Error('balance should not run for a wrong-network key');
    },
  });
  assert.equal(wrongNetwork.wallet, null);
  assert.equal(wrongNetwork.storedWalletFailed, true);
  assert.equal(wrongNetwork.loadError.message, 'WIF is for the wrong network');
});

test('the wallet UI keeps a parsed stored wallet after a balance error and still retries refresh', () => {
  const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  assert.match(app, /restoreStoredWallet/);
  assert.match(app, /restoreWalletFromStorage/);
  assert.match(app, /balanceError/);
  assert.match(app, /storedWalletFailed = restored\.storedWalletFailed/);
  assert.equal(app.includes('state.wallet = null;\n      state.storedWalletFailed = true;'), false);
  const generateCatch = app.slice(app.indexOf("$('generateBtn').onclick"), app.indexOf("$('importBtn').onclick"));
  const importCatch = app.slice(app.indexOf("$('importBtn').onclick"), app.indexOf("$('backupBtn').onclick"));
  assert.equal(generateCatch.includes('storedWalletFailed = true'), false);
  assert.equal(importCatch.includes('storedWalletFailed = true'), false);
  assert.equal(generateCatch.includes('state.wallet = null'), false);
  assert.equal(importCatch.includes('state.wallet = null'), false);
});

test('the wallet UI confirms replacement, offers backup, and never sends the WIF off-device', () => {
  const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  assert.match(app, /needsReplaceConfirmation/);
  assert.match(app, /confirmReplaceWallet/);
  assert.match(app, /plan\.write/);
  assert.match(app, /Wallet unchanged/);
  assert.match(app, /startBackupFlow/);
  assert.match(app, /generatedBackupNudge/);
  assert.match(html, /id="backupBtn"/);
  assert.match(html, /id="replaceBackupBtn"/);
  assert.match(html, /Back up current key first/);
  assert.match(html, /id="revealBackupBtn"/);
  assert.match(html, /id="copyBackupBtn"/);
  assert.match(html, /id="replaceRevealBtn"/);
  assert.match(html, /id="replaceCopyBtn"/);
  assert.equal(app.includes('console.log(state.wallet'), false);
  assert.equal(/console\.(log|info|debug|warn|error)\([^)]*wif/i.test(app), false);
  assert.equal(/location\.(href|assign|replace).*wif/i.test(app), false);
  assert.equal(/fetch\([^)]*wif/i.test(app), false);
  assert.equal(app.includes("$('wifInput').value = state.wallet.wif"), false);
});
