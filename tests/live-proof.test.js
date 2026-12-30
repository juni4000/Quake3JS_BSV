import test from 'node:test';
import assert from 'node:assert/strict';
import { MerklePath, Transaction, WhatsOnChain } from '@bsv/sdk';

const CONFIRMED_TXID = '863d244a19150e0194da1290296e579c98a51e40c26dad24fc79b6fe5ef3e184';

async function withNetworkMode(mode, fn) {
  const previous = process.env.NETWORK_MODE;
  process.env.NETWORK_MODE = mode;
  try {
    return await fn();
  } finally {
    if (previous == null) delete process.env.NETWORK_MODE;
    else process.env.NETWORK_MODE = previous;
  }
}

async function fetchWithRetry(url, attempts = 6) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    last = await fetch(url);
    if (last.status !== 429) return last;
    await new Promise((resolve) => setTimeout(resolve, 750 * (2 ** i)));
  }
  return last;
}

test('legacy WhatsOnChain /proof is gone and /proof/bump returns a valid BUMP', async () => {
  const legacy = await fetchWithRetry(`https://api.whatsonchain.com/v1/bsv/main/tx/${CONFIRMED_TXID}/proof`);
  assert.equal(legacy.status, 404);

  const bumpRes = await fetchWithRetry(`https://api.whatsonchain.com/v1/bsv/main/tx/${CONFIRMED_TXID}/proof/bump`);
  assert.equal(bumpRes.ok, true);
  const bump = (await bumpRes.text()).trim();
  assert.match(bump, /^[0-9a-f]+$/i);
  const path = MerklePath.fromHex(bump);
  const root = path.computeRoot(CONFIRMED_TXID);
  const tracker = new WhatsOnChain('main');
  let rootOk = false;
  for (let attempt = 0; attempt < 6 && !rootOk; attempt += 1) {
    try {
      rootOk = await tracker.isValidRootForHeight(root, path.blockHeight);
    } catch (err) {
      if (attempt === 5) throw err;
      await new Promise((resolve) => setTimeout(resolve, 750 * (2 ** attempt)));
    }
  }
  assert.equal(rootOk, true);
});

test('live parent fetch attaches a merkle path for a confirmed transaction', async () => {
  await withNetworkMode('main', async () => {
    const chain = await import(`../server/chain.js?live=${Date.now()}`);
    const parent = await chain.loadParentTransaction(CONFIRMED_TXID);
    assert.equal(parent.id('hex'), CONFIRMED_TXID);
    assert.ok(parent.merklePath);
    const beef = await chain.liveParentBeef(CONFIRMED_TXID);
    const tx = Transaction.fromHexBEEF(beef);
    assert.equal(tx.id('hex'), CONFIRMED_TXID);
    assert.ok(tx.merklePath);
    const chainTracker = chain.getChainTracker();
    let verified = false;
    for (let attempt = 0; attempt < 6 && !verified; attempt += 1) {
      try {
        verified = await tx.verify(chainTracker);
      } catch (err) {
        if (attempt === 5) throw err;
        await new Promise((resolve) => setTimeout(resolve, 750 * (2 ** attempt)));
      }
    }
    assert.equal(verified, true);
  });
});

test('unconfirmed live parents walk back to a confirmed ancestor with a merkle path', async () => {
  const mempool = await fetchWithRetry('https://api.whatsonchain.com/v1/bsv/main/mempool/raw');
  assert.equal(mempool.ok, true);
  const txids = await mempool.json();
  assert.ok(Array.isArray(txids) && txids.length, 'expected at least one mempool tx');

  await withNetworkMode('main', async () => {
    const chain = await import(`../server/chain.js?unconf=${Date.now()}`);
    let walked = null;
    for (const txid of txids.slice(0, 8)) {
      try {
        const parent = await chain.loadParentTransaction(txid);
        if (!parent.merklePath && parent.inputs.some((input) => input.sourceTransaction?.merklePath)) {
          walked = parent;
          break;
        }
      } catch {
        // Try the next mempool entry if this one cannot be proven within limits.
      }
    }
    assert.ok(walked, 'expected an unconfirmed parent whose ancestry could be walked');
    let sawProof = Boolean(walked.merklePath);
    for (const input of walked.inputs) {
      if (input.sourceTransaction?.merklePath) sawProof = true;
    }
    assert.equal(sawProof, true);
    chain.assertBeefAncestry(walked);
    const beefTx = Transaction.fromHexBEEF(walked.toHexBEEF());
    assert.equal(beefTx.id('hex'), walked.id('hex'));
  });
});
