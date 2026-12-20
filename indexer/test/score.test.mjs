import test from 'node:test';
import assert from 'node:assert/strict';
import { computeScores, recordDay, uptime30 } from '../score.mjs';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const day = (n) => new Date(NOW - n * 86400000).toISOString().slice(0, 10);
const upFor = (share) => ({ days: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [day(i), [Math.round(share * 144), 144]])) });
const old = NOW / 1000 - 90 * 86400;

test('uptime30 sums the last 30 days only', () => {
  assert.equal(uptime30({ days: { [day(1)]: [1, 2], [day(40)]: [0, 100] } }, NOW), 0.5);
  assert.equal(uptime30(undefined, NOW), null);
});

test('ranked needs 3 good peers and 80 % uptime; the multiplier is the uptime', () => {
  const nodes = { A: { first_seen: old, betweenness: 0.5 }, B: { first_seen: old }, C: { first_seen: old }, D: { first_seen: old }, E: { first_seen: old } };
  const ch = (n1, n2) => ({ n1, n2, capacity: 1000 });
  const up = { nodes: { A: upFor(1), B: upFor(1), C: upFor(1), D: upFor(0.5), E: upFor(0.85) } };
  const { scores } = computeScores(nodes, [ch('A', 'B'), ch('A', 'C'), ch('A', 'D'), ch('E', 'B')], up, NOW);
  assert.equal(scores.A.good_peers, 2);          // D is not stable
  assert.equal(scores.A.ranked, false);
  assert.equal(scores.A.why, 'peers');
  assert.equal(scores.A.need, 1);
  assert.equal(scores.D.why, 'uptime');
  assert.equal(scores.A.position, 40);
  assert.ok(scores.E.score < scores.B.score + 40);
});

test('recordDay gives the places moved against about a week ago', () => {
  const h = { days: { [day(7)]: { A: [50, 2], B: [60, 1] } } };
  const s = { A: { score: 70, ranked: true }, B: { score: 60, ranked: true }, C: { score: 10, ranked: false } };
  const { moves } = recordDay(h, s, NOW);
  assert.equal(moves.A, 1);
  assert.equal(moves.B, -1);
  assert.equal(moves.C, null);
  assert.deepEqual(h.days[day(0)].A, [70, 1]);
});
