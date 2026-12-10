import { Order } from '../models/order.js';
import { Player } from '../models/player.js';
import { Restaurant } from '../models/restaurant.js';
import { TableSession } from '../models/tableSession.js';
import { gamesState } from './games/state.js';
import { splitBill } from './split.js';
import { AVATARS } from './tableNames.js';

export const TABLE_LIMIT = 12;

export const publicPlayer = (p) => ({ id: p._id, name: p.name, avatar: p.avatar, paid: Boolean(p.paidAt) });
export const publicLine = (l) => ({
  id: l._id,
  playerId: l.playerId,
  menuItemId: l.menuItemId,
  variantName: l.variantName,
  modifiers: l.modifiers,
  qty: l.qty,
  notes: l.notes,
  shared: l.shared,
  sharedWith: l.sharedWith,
});

// Everything the phones at a table share, built once and sent to all of them,
// so they don't each have to ask for it. Never includes phone numbers or device ids.
// Returns the raw players too, so GET /table can find "me" without another query.
export async function tableSnapshot({ session, sessionId, restaurant }) {
  const s = session ?? (await TableSession.findById(sessionId).lean());
  if (!s || s.status !== 'open') return null;

  const [players, orders, r] = await Promise.all([
    Player.find({ sessionId: s._id }).sort({ createdAt: 1 }).lean(),
    Order.find({ sessionId: s._id }).lean(),
    restaurant ?? Restaurant.findById(s.restaurantId).lean(),
  ]);
  return {
    players,
    snapshot: {
      open: true,
      sessionId: String(s._id),
      tableName: s.tableName,
      avatars: AVATARS,
      limit: TABLE_LIMIT,
      players: players.map(publicPlayer),
      cart: (s.cart ?? []).map(publicLine),
      bill: splitBill({ orders, players: players.map((p) => ({ id: String(p._id) })) }),
      games: await gamesState({ restaurant: r, session: s, players, orders }),
    },
  };
}