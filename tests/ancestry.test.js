import test from 'node:test';
import assert from 'node:assert/strict';
import { MerklePath, P2PKH, PrivateKey, Transaction, UnlockingScript } from '@bsv/sdk';
import { assertBeefAncestry } from '../server/chain.js';

function fakeTx(txid, { merklePath = null, inputs = [], outputs = [{ satoshis: 1000 }] } = {}) {
  return {
    merklePath,
    inputs,
    outputs,
    id: () => txid,
  };
}

function spend(parent, vout = 0) {
  return {
    sourceTXID: parent.id(),
    sourceTransaction: parent,
    sourceOutputIndex: vout,
  };
}

test('assertBeefAncestry accepts a one-level confirmed parent', () => {
  const parent = fakeTx('aa'.repeat(32), { merklePath: { proven: true } });
  const spendTx = fakeTx('bb'.repeat(32), { inputs: [spend(parent)] });
  assert.doesNotThrow(() => assertBeefAncestry(spendTx));
});

test('assertBeefAncestry accepts an unconfirmed parent that reaches a proven ancestor', () => {
  const proven = fakeTx('11'.repeat(32), { merklePath: { proven: true } });
  const unconfirmed = fakeTx('22'.repeat(32), { inputs: [spend(proven)] });
  const buyIn = fakeTx('33'.repeat(32), { inputs: [spend(unconfirmed)] });
  assert.doesNotThrow(() => assertBeefAncestry(buyIn));
});

test('assertBeefAncestry accepts diamond ancestry that reuses a proven parent', () => {
  const proven = fakeTx('44'.repeat(32), { merklePath: { proven: true } });
  const left = fakeTx('55'.repeat(32), { inputs: [spend(proven)] });
  const right = fakeTx('66'.repeat(32), { inputs: [spend(proven)] });
  const buyIn = fakeTx('77'.repeat(32), { inputs: [spend(left), spend(right)] });
  assert.doesNotThrow(() => assertBeefAncestry(buyIn));
});

test('assertBeefAncestry rejects missing proofs, cycles, and oversized walks', () => {
  const bare = fakeTx('88'.repeat(32));
  const buyIn = fakeTx('99'.repeat(32), { inputs: [spend(bare)] });
  assert.throws(() => assertBeefAncestry(buyIn), /merkle proof/);

  const cycleA = fakeTx('ab'.repeat(32));
  const cycleB = fakeTx('cd'.repeat(32));
  cycleA.inputs = [spend(cycleB)];
  cycleB.inputs = [spend(cycleA)];
  const cyclic = fakeTx('ef'.repeat(32), { inputs: [spend(cycleA)] });
  assert.throws(() => assertBeefAncestry(cyclic), /cycle/);

  let tip = fakeTx('01'.repeat(32), { merklePath: { proven: true } });
  for (let i = 0; i < 8; i += 1) {
    tip = fakeTx((i + 2).toString(16).padStart(2, '0').repeat(32), { inputs: [spend(tip)] });
  }
  const deep = fakeTx('ff'.repeat(32), { inputs: [spend(tip)] });
  assert.throws(() => assertBeefAncestry(deep), /depth limit/);
});

test('live parent fetch reuses a shared confirmed ancestor in a diamond', async () => {
  const previousMode = process.env.NETWORK_MODE;
  const previousFetch = globalThis.fetch;
  process.env.NETWORK_MODE = 'main';

  const key = PrivateKey.fromRandom();
  const lock = new P2PKH().lock(key.toAddress('mainnet'));

  function makeTx(parent, salt) {
    const tx = new Transaction();
    if (parent) {
      tx.addInput({
        sourceTransaction: parent,
        sourceOutputIndex: 0,
        unlockingScript: new UnlockingScript([]),
        sequence: 0xffffffff,
      });
    } else {
      tx.addInput({
        sourceTXID: '11'.repeat(32),
        sourceOutputIndex: 0,
        unlockingScript: new UnlockingScript([]),
        sequence: 0xffffffff,
      });
    }
    tx.addOutput({ lockingScript: lock, satoshis: 1000 + salt });
    return tx;
  }

  const confirmed = makeTx(null, 1);
  const left = makeTx(confirmed, 2);
  const right = makeTx(confirmed, 3);
  const tip = new Transaction();
  tip.addInput({
    sourceTransaction: left,
    sourceOutputIndex: 0,
    unlockingScript: new UnlockingScript([]),
    sequence: 0xffffffff,
  });
  tip.addInput({
    sourceTransaction: right,
    sourceOutputIndex: 0,
    unlockingScript: new UnlockingScript([]),
    sequence: 0xffffffff,
  });
  tip.addOutput({ lockingScript: lock, satoshis: 1500 });

  const byId = new Map([
    [confirmed.id('hex'), confirmed],
    [left.id('hex'), left],
    [right.id('hex'), right],
    [tip.id('hex'), tip],
  ]);
  const bump = new MerklePath(100, [[
    { offset: 0, hash: confirmed.id('hex'), txid: true },
    { offset: 1, hash: '11'.repeat(32), txid: true },
  ]]).toHex();

  let confirmedFetches = 0;
  globalThis.fetch = async (url) => {
    const text = String(url);
    const txid = [...byId.keys()].find((id) => text.includes(id));
    if (text.endsWith('/hex') && txid) {
      return { ok: true, status: 200, text: async () => byId.get(txid).toHex() };
    }
    if (text.includes('/proof/bump') && txid === confirmed.id('hex')) {
      confirmedFetches += 1;
      return { ok: true, status: 200, text: async () => bump };
    }
    return { ok: false, status: 404, text: async () => 'missing' };
  };

  try {
    const chain = await import(`../server/chain.js?diamond=${Date.now()}`);
    const walked = await chain.loadParentTransaction(tip.id('hex'));
    assert.equal(walked.id('hex'), tip.id('hex'));
    assert.equal(walked.inputs[0].sourceTransaction.inputs[0].sourceTransaction.id('hex'), confirmed.id('hex'));
    assert.equal(walked.inputs[1].sourceTransaction.inputs[0].sourceTransaction.id('hex'), confirmed.id('hex'));
    assert.ok(walked.inputs[0].sourceTransaction.inputs[0].sourceTransaction.merklePath);
    assert.equal(confirmedFetches, 1);
    chain.assertBeefAncestry(walked);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousMode == null) delete process.env.NETWORK_MODE;
    else process.env.NETWORK_MODE = previousMode;
  }
});
