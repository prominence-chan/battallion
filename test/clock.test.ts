import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wrongPenaltyMs, judgePauses, NO_PAUSE_AFTER, PENALTY_MAX_MS, ROUND_SECONDS } from '../src/lib/core.ts';

test('wrong-guess penalty: small at first, growing, capped', () => {
  assert.equal(wrongPenaltyMs(0), 0);
  assert.equal(wrongPenaltyMs(-1), 0);
  assert.equal(wrongPenaltyMs(NaN), 0);
  assert.equal(wrongPenaltyMs(1), 300);
  assert.equal(wrongPenaltyMs(2), 600);
  assert.equal(wrongPenaltyMs(5), 1500);
  assert.equal(wrongPenaltyMs(10), 3000);
  assert.equal(wrongPenaltyMs(50), PENALTY_MAX_MS);
  for (let n = 1; n < 30; n++) assert.ok(wrongPenaltyMs(n + 1) >= wrongPenaltyMs(n));
});

test('a few honest misses cost little; a stall streak eats most of the round', () => {
  const total = (n: number) => Array.from({ length: n }, (_, i) => wrongPenaltyMs(i + 1)).reduce((a, b) => a + b, 0);
  assert.ok(total(3) <= 2000); // three misses: under 2s
  assert.ok(total(NO_PAUSE_AFTER) >= ROUND_SECONDS * 1000 * 0.6); // by the no-pause point, most of the clock is gone
});

test('judge pauses the clock until the streak hits the threshold', () => {
  assert.equal(NO_PAUSE_AFTER, 10);
  assert.equal(judgePauses(0), true);
  assert.equal(judgePauses(9), true);
  assert.equal(judgePauses(10), false);
  assert.equal(judgePauses(25), false);
});
