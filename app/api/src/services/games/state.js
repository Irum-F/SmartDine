import { Game } from '../../models/game.js';
import { MenuItem } from '../../models/menuItem.js';
import { availability } from './build.js';
import { GAME_TYPES } from './content.js';
import { Restaurant } from '../../models/restaurant.js';


// Only used to decide which games to offer, so 30 seconds out of date is fine
const MENU_CACHE_MS = 30_000;
const menuCache = new Map(); // restaurantId → { at, menu }

async function cachedMenu(restaurantId) {
  const key = String(restaurantId);
  const hit = menuCache.get(key);
  if (hit && Date.now() - hit.at < MENU_CACHE_MS) return hit.menu;
  const menu = await MenuItem.find({ restaurantId, available: true }, 'name priceMinor variants').lean();
  menuCache.set(key, { at: Date.now(), menu });
  return menu;
}

// The games section of the table snapshot every phone loads
export async function gamesState({ restaurant, session, players, orders }) {
  // Read fresh, not from the cached restaurant, so the owner's switch applies straight away
  const fresh = await Restaurant.findById(session.restaurantId, 'games').lean();
  const enabled = fresh?.games?.enabled !== false;
  const unlocked = orders.some((o) => o.status !== 'cancelled');
  if (!enabled || !unlocked) return { enabled, unlocked, active: null, list: [] };

  const [menu, active] = await Promise.all([
    cachedMenu(session.restaurantId),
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