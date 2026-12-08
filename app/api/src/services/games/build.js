import { randomInt } from 'node:crypto';
import { money } from '../billShare.js';
import { TRIVIA, VOTES } from './content.js';

export const ROUNDS = 5;
const MIN_ROUNDS = 3;
const LETTERS = ['a', 'b', 'c', 'd'];

export function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Shuffles labels into options a–d and remembers which one is right
function lettered(labels, correctIndex) {
  const order = shuffle(labels.map((label, n) => ({ label, correct: n === correctIndex })));
  return {
    options: order.map((o, n) => ({ key: LETTERS[n], label: o.label })),
    answer: LETTERS[order.findIndex((o) => o.correct)],
  };
}

const playerOptions = (players) => players.map((p) => ({ key: String(p._id), label: `${p.avatar} ${p.name}` }));

// Dishes with a real price. Items with sizes use their first size, e.g. "Margherita (Regular)".
export function priceCandidates(menu) {
  const seen = new Set();
  const out = [];
  for (const item of menu) {
    const v = item.variants?.length ? item.variants[0] : null;
    const priceMinor = v ? v.priceMinor : item.priceMinor;
    const name = v ? `${item.name} (${v.name})` : item.name;
    if (!Number.isInteger(priceMinor) || priceMinor <= 0 || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, priceMinor });
  }
  return out;
}

// Three wrong prices that end in the same digits as the real one, so it doesn't stand out
export function nearbyPrices(correct) {
  const step = correct >= 20_000 ? 1_000 : 500; // ₹10 steps above ₹200, ₹5 steps below
  const out = new Set();
  for (const f of shuffle([0.6, 0.7, 0.8, 1.2, 1.35, 1.5])) {
    const v = correct + Math.round((correct * (f - 1)) / step) * step;
    if (v > 0 && v !== correct) out.add(v);
    if (out.size === 3) break;
  }
  for (let k = 1; out.size < 3; k++) out.add(correct + k * step);
  return [...out];
}

// Dishes exactly one joined person ordered for themselves (not shared, not added by the waiter)
export function whoCandidates(orders, players) {
  const ids = new Set(players.map((p) => String(p._id)));
  const owners = new Map(); // dish name → people who ordered it
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    for (const i of o.items ?? []) {
      if (i.shared || !i.playerId || !ids.has(String(i.playerId))) continue;
      if (!owners.has(i.name)) owners.set(i.name, new Set());
      owners.get(i.name).add(String(i.playerId));
    }
  }
  return [...owners].filter(([, who]) => who.size === 1).map(([name, who]) => ({ name, ownerId: [...who][0] }));
}

// Which games this table can play right now, with a reason for the ones it can't
export function availability({ players, menu, orders }) {
  const n = players.length;
  return {
    trivia: { ok: true },
    price:
      priceCandidates(menu).length >= MIN_ROUNDS ? { ok: true } : { ok: false, reason: 'Needs at least 3 dishes on the menu' },
    'who-ordered':
      n < 2
        ? { ok: false, reason: 'Needs 2 people at the table' }
        : whoCandidates(orders, players).length >= MIN_ROUNDS
          ? { ok: true }
          : { ok: false, reason: "Needs 3 dishes ordered from people's own phones" },
    vote: n >= 3 ? { ok: true } : { ok: false, reason: 'Needs 3 people at the table' },
  };
}

export function buildRounds(type, { players, menu, orders, restaurant }) {
  if (type === 'trivia') {
    return shuffle(TRIVIA).slice(0, ROUNDS).map((t) => ({ prompt: t.q, ...lettered(t.options, 0) }));
  }
  if (type === 'price') {
    return shuffle(priceCandidates(menu))
      .slice(0, ROUNDS)
      .map((d) => {
        const labels = [d.priceMinor, ...nearbyPrices(d.priceMinor)].map((m) => money(m, restaurant));
        return { prompt: `How much is the ${d.name}?`, ...lettered(labels, 0) };
      });
  }
  if (type === 'who-ordered') {
    const options = playerOptions(players);
    return shuffle(whoCandidates(orders, players))
      .slice(0, ROUNDS)
      .map((d) => ({ prompt: `Who ordered the ${d.name}?`, options, answer: d.ownerId, ownerId: d.ownerId }));
  }
  if (type === 'vote') {
    const options = playerOptions(players);
    return shuffle(VOTES)
      .slice(0, ROUNDS)
      .map((v) => ({ prompt: `Who's most likely to ${v}?`, title: `Most likely to ${v}`, options, answer: null }));
  }
  return [];
}