import { Game } from '../../models/game.js';
import { Order } from '../../models/order.js';
import { Player } from '../../models/player.js';
import { GAME_TYPES } from './content.js';
import { scoreRound, totals } from './engine.js';

// The end-of-visit card: who was there, what they ate most, who won. No money on it, because people share it.
export async function buildRecap({ restaurant, session, now = new Date() }) {
  const [players, orders, games] = await Promise.all([
    Player.find({ sessionId: session._id }).sort({ createdAt: 1 }).lean(),
    Order.find({ sessionId: session._id, status: { $ne: 'cancelled' } }).lean(),
    Game.find({ sessionId: session._id, endsAt: { $lte: now } }).sort({ createdAt: 1 }).lean(),
  ]);
  const who = new Map(players.map((p) => [String(p._id), { name: p.name, avatar: p.avatar }]));

  let dishes = 0;
  const perDish = new Map();
  for (const o of orders) {
    for (const i of o.items) {
      dishes += i.qty;
      perDish.set(i.name, (perDish.get(i.name) ?? 0) + i.qty);
    }
  }
  const top = [...perDish].sort((a, b) => b[1] - a[1])[0];

  const overall = new Map();
  const gameWinners = [];
  const titles = [];
  for (const g of games) {
    const sum = totals(g, g.rounds.length);
    let best = null;
    for (const p of players) {
      const id = String(p._id);
      const pts = sum.get(id) ?? 0;
      overall.set(id, (overall.get(id) ?? 0) + pts);
      if (pts > 0 && (!best || pts > best.points)) best = { ...who.get(id), points: pts };
    }
    if (best) gameWinners.push({ title: GAME_TYPES[g.type].title, emoji: GAME_TYPES[g.type].emoji, winner: best });

    if (g.type === 'vote') {
      g.rounds.forEach((r, i) => {
        const { winning } = scoreRound(r, g.answers.filter((a) => a.round === i));
        if (winning.length === 1 && who.has(winning[0])) titles.push({ title: r.title, ...who.get(winning[0]) });
      });
    }
  }

  let mvp = null;
  for (const p of players) {
    const pts = overall.get(String(p._id)) ?? 0;
    if (pts > 0 && (!mvp || pts > mvp.points)) mvp = { name: p.name, avatar: p.avatar, points: pts };
  }

  return {
    restaurantName: restaurant.name,
    tableName: session.tableName,
    date: session.closedAt,
    players: players.map((p) => ({ name: p.name, avatar: p.avatar })),
    dishes,
    topDish: top ? { name: top[0], qty: top[1] } : null,
    mvp,
    games: gameWinners,
    titles: titles.slice(0, 3),
  };
}