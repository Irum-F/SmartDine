import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANSWER_MS, GRACE_MS, ROUND_MS, gameView, phaseAt, scoreRound } from '../src/services/games/engine.js';
import { availability, buildRounds, nearbyPrices, whoCandidates } from '../src/services/games/build.js';
import { TRIVIA, VOTES } from '../src/services/games/content.js';

test('the game clock moves through countdown, answer, locked, reveal and finished', () => {
  const start = 1_000_000;
  assert.equal(phaseAt(start, 5, start - 1).phase, 'countdown');
  assert.deepEqual([phaseAt(start, 5, start).phase, phaseAt(start, 5, start).index], ['answer', 0]);
  assert.equal(phaseAt(start, 5, start + ANSWER_MS).phase, 'locked');
  assert.equal(phaseAt(start, 5, start + ANSWER_MS + GRACE_MS).phase, 'reveal');
  const second = phaseAt(start, 5, start + ROUND_MS);
  assert.deepEqual([second.phase, second.index], ['answer', 1]);
  assert.equal(phaseAt(start, 5, start + 5 * ROUND_MS).phase, 'finished');
});

test('right answers score 100 plus up to 50 for speed, and votes reward the majority', () => {
  const quiz = scoreRound({ answer: 'b' }, [
    { playerId: 'p1', choice: 'b', ms: 0 },
    { playerId: 'p2', choice: 'b', ms: ANSWER_MS },
    { playerId: 'p3', choice: 'a', ms: 0 },
  ]);
  assert.equal(quiz.points.get('p1'), 150);
  assert.equal(quiz.points.get('p2'), 100);
  assert.equal(quiz.points.has('p3'), false);

  const vote = scoreRound({ answer: null }, [
    { playerId: 'p1', choice: 'x', ms: 0 },
    { playerId: 'p2', choice: 'x', ms: 0 },
    { playerId: 'p3', choice: 'y', ms: 0 },
  ]);
  assert.deepEqual(vote.winning, ['x']);
  assert.equal(vote.points.get('p1'), 100);
  assert.equal(vote.points.has('p3'), false);

  const tie = scoreRound({ answer: null }, [
    { playerId: 'p1', choice: 'x', ms: 0 },
    { playerId: 'p2', choice: 'y', ms: 0 },
  ]);
  assert.deepEqual(tie.winning.sort(), ['x', 'y']);
});

test('a phone never sees the answer or its points before the reveal', () => {
  const start = 1_000_000;
  const game = {
    _id: 'g1',
    type: 'trivia',
    startsAt: new Date(start),
    rounds: [
      { prompt: 'Q1', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], answer: 'b' },
      { prompt: 'Q2', options: [{ key: 'a', label: 'A' }], answer: 'a' },
    ],
    answers: [{ playerId: 'p1', round: 0, choice: 'b', ms: 0 }],
  };
  const players = [{ _id: 'p1', name: 'Riya', avatar: '🍕' }];

  const answering = gameView(game, { meId: 'p1', players, now: start + 1000 });
  assert.equal('answer' in answering.round, false);
  assert.equal(answering.round.myChoice, 'b');
  assert.equal(answering.scoreboard[0].points, 0);

  const reveal = gameView(game, { meId: 'p1', players, now: start + ANSWER_MS + GRACE_MS });
  assert.equal(reveal.round.answer, 'b');
  assert.equal(reveal.scoreboard[0].points, 150);

  const done = gameView(game, { meId: 'p1', players, now: start + 2 * ROUND_MS });
  assert.equal(done.phase, 'finished');
  assert.equal(done.winners[0].name, 'Riya');
});

test('Guess the Price shows 4 different prices with the real one among them', () => {
  const menu = ['Soda', 'Pizza', 'Pasta', 'Lassi', 'Naan', 'Tea'].map((name, n) => ({ name, priceMinor: 9900 + n * 5000, variants: [] }));
  const rounds = buildRounds('price', { players: [], menu, orders: [], restaurant: { currency: 'INR', locale: 'en-IN' } });
  assert.equal(rounds.length, 5);
  for (const r of rounds) {
    assert.equal(new Set(r.options.map((o) => o.label)).size, 4);
    const item = menu.find((m) => r.prompt === `How much is the ${m.name}?`);
    assert.equal(r.options.find((o) => o.key === r.answer).label, `₹${item.priceMinor / 100}`);
  }
  for (const price of [500, 9900, 34900]) assert.ok(nearbyPrices(price).every((v) => v > 0 && v !== price));
});

test('Who Ordered It? only asks about dishes exactly one person ordered for themselves', () => {
  const players = [
    { _id: 'a', name: 'Riya', avatar: '🍕' },
    { _id: 'b', name: 'Arjun', avatar: '🌮' },
  ];
  const orders = [
    {
      status: 'served',
      items: [
        { name: 'Soda', playerId: 'a' },
        { name: 'Pizza', playerId: 'b', shared: true },
        { name: 'Naan', playerId: 'a' },
        { name: 'Naan', playerId: 'b' },
        { name: 'Lassi', playerId: 'b' },
      ],
    },
    { status: 'cancelled', items: [{ name: 'Tea', playerId: 'a' }] },
  ];
  assert.deepEqual(whoCandidates(orders, players).map((d) => d.name).sort(), ['Lassi', 'Soda']);
  const ok = availability({ players, menu: [], orders });
  assert.equal(ok.trivia.ok, true);
  assert.equal(ok['who-ordered'].ok, false);
  assert.equal(ok.vote.ok, false);
});

test('every trivia question has 4 different options and every vote prompt reads cleanly', () => {
  assert.ok(TRIVIA.length >= 25);
  for (const t of TRIVIA) {
    assert.equal(t.options.length, 4, t.q);
    assert.equal(new Set(t.options).size, 4, t.q);
  }
  assert.ok(VOTES.length >= 15);
  for (const v of VOTES) assert.doesNotMatch(v, /[?.]$/);
});