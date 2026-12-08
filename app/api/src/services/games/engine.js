import { GAME_TYPES } from './content.js';

export const COUNTDOWN_MS = 5_000;
export const ANSWER_MS = 12_000; // time to answer each round
export const GRACE_MS = 1_000; // answers still accepted, nothing revealed yet (slow networks)
export const ROUND_MS = 16_000; // answer + grace + 3 seconds of reveal
const SPEED_BONUS = 50;

// Where a game is at a moment in time, worked out from startsAt alone.
// No timers run on the server, so both API tasks always agree and deploys don't interrupt games.
export function phaseAt(startsAt, roundCount, now = Date.now()) {
  const elapsed = now - new Date(startsAt).getTime();
  if (elapsed < 0) return { phase: 'countdown', index: -1, inRound: elapsed };
  const index = Math.floor(elapsed / ROUND_MS);
  if (index >= roundCount) return { phase: 'finished', index: roundCount, inRound: 0 };
  const inRound = elapsed - index * ROUND_MS;
  const phase = inRound < ANSWER_MS ? 'answer' : inRound < ANSWER_MS + GRACE_MS ? 'locked' : 'reveal';
  return { phase, index, inRound };
}

export const gameEndsAt = (startsAt, roundCount) => new Date(new Date(startsAt).getTime() + roundCount * ROUND_MS);

// Right answers score 100 plus up to 50 for speed. In votes, everyone who picked the most-voted option scores 100.
export function scoreRound(round, answers) {
  const counts = {};
  for (const a of answers) counts[a.choice] = (counts[a.choice] ?? 0) + 1;

  let winning;
  if (round.answer) {
    winning = [round.answer];
  } else {
    const max = Math.max(0, ...Object.values(counts));
    winning = max ? Object.keys(counts).filter((c) => counts[c] === max) : [];
  }

  const points = new Map();
  for (const a of answers) {
    if (!winning.includes(a.choice)) continue;
    const bonus = round.answer ? Math.round(SPEED_BONUS * Math.max(0, 1 - a.ms / ANSWER_MS)) : 0;
    points.set(String(a.playerId), 100 + bonus);
  }
  return { counts, winning, points };
}

const answersFor = (game, index) => game.answers.filter((a) => a.round === index);

// Points per player over the first `roundCount` rounds
export function totals(game, roundCount) {
  const sum = new Map();
  for (let i = 0; i < roundCount; i++) {
    for (const [id, n] of scoreRound(game.rounds[i], answersFor(game, i)).points) sum.set(id, (sum.get(id) ?? 0) + n);
  }
  return sum;
}

// What one phone is allowed to see right now.
// The right answer and the points for a round are only included once its reveal has started.
export function gameView(game, { meId, players, now = Date.now() }) {
  const p = phaseAt(game.startsAt, game.rounds.length, now);
  const revealed = p.phase === 'finished' ? game.rounds.length : p.phase === 'reveal' ? p.index + 1 : Math.max(p.index, 0);
  const sum = totals(game, revealed);
  const me = meId ? String(meId) : null;

  const scoreboard = players
    .map((pl) => ({ playerId: String(pl._id), name: pl.name, avatar: pl.avatar, points: sum.get(String(pl._id)) ?? 0 }))
    .sort((a, b) => b.points - a.points);

  let round = null;
  if (p.index >= 0 && p.index < game.rounds.length) {
    const r = game.rounds[p.index];
    const answers = answersFor(game, p.index);
    round = {
      index: p.index,
      prompt: r.prompt,
      options: r.options.map((o) => ({ id: o.key, label: o.label })),
      yours: Boolean(me && r.ownerId && String(r.ownerId) === me),
      myChoice: answers.find((a) => String(a.playerId) === me)?.choice ?? null,
      answered: answers.length,
    };
    if (p.phase === 'reveal') {
      const s = scoreRound(r, answers);
      Object.assign(round, { answer: r.answer ?? null, winning: s.winning, counts: s.counts, myPoints: s.points.get(me) ?? 0 });
    }
  }

  const top = scoreboard[0]?.points ?? 0;
  return {
    id: String(game._id),
    type: game.type,
    ...GAME_TYPES[game.type],
    serverNow: now,
    timing: { startsAt: new Date(game.startsAt).getTime(), answerMs: ANSWER_MS, graceMs: GRACE_MS, roundMs: ROUND_MS, rounds: game.rounds.length },
    phase: p.phase,
    round,
    scoreboard,
    winners: p.phase === 'finished' && top > 0 ? scoreboard.filter((s) => s.points === top) : [],
  };
}