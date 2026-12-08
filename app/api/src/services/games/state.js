import { Game } from '../../models/game.js';
import { MenuItem } from '../../models/menuItem.js';
import { availability } from './build.js';
import { GAME_TYPES } from './content.js';
import { Restaurant } from '../../models/restaurant.js';

// The games section of the table snapshot every phone loads
export async function gamesState({ restaurant, session, players, orders }) {
  // Read fresh, not from the cached restaurant, so the owner's switch applies straight away
  const fresh = await Restaurant.findById(session.restaurantId, 'games').lean();
  const enabled = fresh?.games?.enabled !== false;
  const unlocked = orders.some((o) => o.status !== 'cancelled');
  if (!enabled || !unlocked) return { enabled, unlocked, active: null, list: [] };

  const [menu, active] = await Promise.all([
    MenuItem.find({ restaurantId: session.restaurantId, available: true }).lean(),
    Game.findOne({ sessionId: session._id, endsAt: { $gt: new Date() } }).lean(),
  ]);
  const ok = availability({ players, menu, orders });
  return {
    enabled,
    unlocked,
    active: active ? { id: String(active._id), type: active.type, ...GAME_TYPES[active.type], endsAt: active.endsAt.getTime() } : null,
    list: Object.entries(GAME_TYPES).map(([type, meta]) => ({ type, ...meta, ...ok[type] })),
  };
}