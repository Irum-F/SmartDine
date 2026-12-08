// The same game clock as the API, using the timing the API sends with every game
export function phaseAt(timing, now) {
  const elapsed = now - timing.startsAt;
  if (elapsed < 0) return { phase: 'countdown', index: -1, msLeft: -elapsed };
  const index = Math.floor(elapsed / timing.roundMs);
  if (index >= timing.rounds) return { phase: 'finished', index: timing.rounds, msLeft: 0 };
  const inRound = elapsed - index * timing.roundMs;
  if (inRound < timing.answerMs) return { phase: 'answer', index, msLeft: timing.answerMs - inRound };
  if (inRound < timing.answerMs + timing.graceMs) {
    return { phase: 'locked', index, msLeft: timing.answerMs + timing.graceMs - inRound };
  }
  return { phase: 'reveal', index, msLeft: timing.roundMs - inRound };
}