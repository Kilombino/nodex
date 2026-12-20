import test from 'node:test';
import assert from 'node:assert/strict';
import { spentOutputKind, traceBack, forceCloser } from '../movers.mjs';

const K = '020000000000000000000000000000000000000000000000000000000000000000';
const toLocal = `6321${K}67029000b27521${K}68ac`;
const toRemote = `21${K}ad51b2`;

test('to_local swept by the delayed branch, and by the revocation branch', () => {
  assert.equal(spentOutputKind(['30440220aa', '', toLocal], 'v0_p2wsh'), 'to_local');
  assert.equal(spentOutputKind(['30440220aa', '01', toLocal], 'v0_p2wsh'), 'penalty');
});

test('to_remote with anchors and the old P2WPKH one; anything else is unknown', () => {
  assert.equal(spentOutputKind(['30440220aa', toRemote], 'v0_p2wsh'), 'to_remote');
  assert.equal(spentOutputKind(['30440220aa', K], 'v0_p2wpkh'), 'to_remote');
  assert.equal(spentOutputKind(['30440220aa', '76a914'], 'v0_p2wsh'), null);
  assert.equal(spentOutputKind([], 'v0_p2wsh'), null);
});

const A = 'a'.repeat(66), B = 'b'.repeat(66), X = 'c'.repeat(66);
test('traceBack: inputs must agree, a known opener decides a funding change', async () => {
  const txNodes = new Map([['f1', [[A, X]]], ['f2', [[B, X]]]]);
  const getTx = async () => null;
  assert.equal(await traceBack({ vin: [{ txid: 'f1' }] }, [A, B], txNodes, getTx), A);
  assert.equal(await traceBack({ vin: [{ txid: 'f1' }, { txid: 'f2' }] }, [A, B], txNodes, getTx), null);
  assert.equal(await traceBack({ vin: [{ txid: 'f1' }] }, [A, B], txNodes, getTx, { openerOf: (t) => (t === 'f1' ? X : null) }), null);
  const same = new Map([['f0', [[A, B]]]]);
  assert.equal(await traceBack({ vin: [{ txid: 'f0' }] }, [A, B], same, getTx, { openerOf: (t) => (t === 'f0' ? B : null) }), B);
});

test('forceCloser: a to_local sweep that reaches a channel of A means A forced', async () => {
  const commit = { txid: 'c', vout: [{ value: 330, scriptpubkey_type: 'v0_p2wsh' }, { value: 50000, scriptpubkey_type: 'v0_p2wsh' }] };
  const txs = { s: { vin: [{ txid: 'c', vout: 1, witness: ['30', '', toLocal] }] } };
  const os = { c: [{ spent: false }, { spent: true, txid: 's', vin: 0 }], s: [{ spent: true, txid: 'f1' }] };
  const r = await forceCloser(commit, [A, B], new Map([['f1', [[A, X]]]]), async (t) => txs[t], async (t) => os[t] || []);
  assert.deepEqual(r, { pk: A, how: 'to_local' });
  const r2 = await forceCloser(commit, [A, B], new Map(), async (t) => txs[t], async (t) => ({ c: [{ spent: false }, { spent: false }] })[t] || []);
  assert.deepEqual(r2, { pk: null, how: 'locked' });
});
