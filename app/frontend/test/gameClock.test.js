import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phaseAt } from '../lib/gameClock.js';

const timing = { startsAt: 10_000, answerMs: 12_000, graceMs: 1_000, roundMs: 16_000, rounds: 5 };

test('the phone follows the same game clock as the server', () => {
  assert.deepEqual(phaseAt(timing, 9_000), { phase: 'countdown', index: -1, msLeft: 1_000 });
  assert.deepEqual(phaseAt(timing, 10_000), { phase: 'answer', index: 0, msLeft: 12_000 });
  assert.deepEqual(phaseAt(timing, 22_500), { phase: 'locked', index: 0, msLeft: 500 });
  assert.deepEqual(phaseAt(timing, 23_000), { phase: 'reveal', index: 0, msLeft: 3_000 });
  assert.deepEqual(phaseAt(timing, 26_000), { phase: 'answer', index: 1, msLeft: 12_000 });
  assert.deepEqual(phaseAt(timing, 90_000), { phase: 'finished', index: 5, msLeft: 0 });
});