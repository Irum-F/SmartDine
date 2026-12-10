import { publicOrder } from '../services/orders.js';
import { tableSnapshot } from '../services/tableSnapshot.js';

let io = null;
export const setIo = (instance) => { io = instance; };

export const rooms = {
  kitchen: (rid) => `r:${rid}:kitchen`,
  floor: (rid) => `r:${rid}:floor`,
  menu: (rid) => `r:${rid}:menu`,
  table: (tid) => `t:${tid}`,
  session: (sid) => `s:${sid}`,
  staff: (id) => `staff:${id}`,
};

function send(targets, event, payload) {
  if (!io) return;
  let op = io;
  for (const room of targets) op = op.to(room);
  op.emit(event, payload);
}

// Kitchen, floor and that table's guests all get the full order, so screens just replace it by id
export function emitOrder(order) {
  const rid = order.restaurantId;
  send([rooms.kitchen(rid), rooms.floor(rid), rooms.session(order.sessionId)], 'order:update', publicOrder(order));
}

export function emitRequest(r) {
  send([rooms.floor(r.restaurantId)], 'request:update', {
    id: r._id, type: r.type, tableNumber: r.tableNumber, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
  });
}

export function emitAvailability(item) {
  const rid = item.restaurantId;
  send([rooms.menu(rid), rooms.kitchen(rid), rooms.floor(rid)], 'menu:availability', { id: item._id, available: item.available });
}

export function emitBusy(restaurant) {
  const rid = restaurant._id;
  send([rooms.menu(rid), rooms.kitchen(rid), rooms.floor(rid)], 'restaurant:busy', { busyMode: restaurant.busyMode });
}

const sessionPayload = (s) => ({
  id: s._id,
  tableId: s.tableId,
  tableNumber: s.tableNumber,
  status: s.status,
  reason: s.closedReason,
  billMinor: s.billMinor,
  paymentMethod: s.paymentMethod,
});

export function emitSessionOpened(session) {
  if (!io) return;
  // Guests already looking at the menu on this table start receiving its order updates
  io.in(rooms.table(session.tableId)).socketsJoin(rooms.session(session._id));
  send([rooms.floor(session.restaurantId), rooms.table(session.tableId)], 'session:update', sessionPayload(session));
}

export function emitSessionClosed(session) {
  if (!io) return;
  send([rooms.floor(session.restaurantId), rooms.table(session.tableId)], 'session:update', sessionPayload(session));
  // Phones on this table stop receiving order updates for the session that just ended
  io.in(rooms.session(session._id)).socketsLeave(rooms.session(session._id));
}

// Logout, PIN change or deactivation: drop that person's live connections on every container
export function disconnectStaff(staffId) {
  if (io) io.in(rooms.staff(staffId)).disconnectSockets(true);
}

// A table's QR code was replaced: drop anyone still connected with the old code
export function disconnectTable(tableId) {
  if (io) io.in(rooms.table(tableId)).disconnectSockets(true);
}

// Menu, tables or settings changed: every open screen of this restaurant reloads its data
export function emitConfigChanged(restaurantId) {
  send([rooms.menu(restaurantId), rooms.kitchen(restaurantId), rooms.floor(restaurantId)], 'config:changed', {});
}

// Changes that arrive within 300 ms of each other (four people adding dishes) become one update.
// The table's state is built once here and sent to every phone at the table, so phones don't each reload it.
const TABLE_UPDATE_DELAY_MS = 300;
const pendingTables = new Map(); // sessionId → timer

export function emitTableChanged(session) {
  if (process.env.NODE_ENV === 'test') return; // no sockets in tests, and no timers left running after them
  const key = String(session._id);
  if (pendingTables.has(key)) return;
  const { restaurantId, tableNumber } = session;

  pendingTables.set(
    key,
    setTimeout(async () => {
      pendingTables.delete(key);
      try {
        const built = await tableSnapshot({ sessionId: key });
        send([rooms.session(key)], 'table:update', { sessionId: key, tableNumber, snapshot: built?.snapshot ?? null });
        send([rooms.floor(restaurantId)], 'table:update', { sessionId: key, tableNumber });
      } catch (err) {
        console.error('table:update failed', err.message);
      }
    }, TABLE_UPDATE_DELAY_MS)
  );
}

// A game started at a table: every phone there opens it
export function emitGameStarted(game) {
  send([rooms.session(game.sessionId)], 'game:started', { gameId: game._id, type: game.type });
}

// Someone answered: phones refresh the "answered" count
export function emitGameAnswered(game) {
  send([rooms.session(game.sessionId)], 'game:answered', { gameId: game._id });
}