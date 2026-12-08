import { Order } from '../models/order.js';
import { Player } from '../models/player.js';
import { Restaurant } from '../models/restaurant.js';
import { StaffRequest } from '../models/staffRequest.js';
import { TableSession } from '../models/tableSession.js';
import { emitOrder, emitRequest, emitSessionClosed } from '../realtime/events.js';
import { billShareLinks } from './billShare.js';

const UNFINISHED = ['placed', 'cooking'];
export const PAYMENT_METHODS = ['upi', 'cash', 'card', 'other'];

// Closes a table.
// - Unfinished food blocks it unless force is set, so nothing silently disappears from the kitchen.
// - A waiter closing a table that owes money must say how it was paid.
export async function closeSession(filter, reason, { force = false, paymentMethod } = {}) {
  const target = await TableSession.findOne({ ...filter, status: 'open' });
  if (!target) return { session: null };

  const orders = await Order.find({ sessionId: target._id });
  const unfinished = orders.filter((o) => UNFINISHED.includes(o.status)).length;
  if (unfinished > 0 && !force) return { session: null, unfinished };

  // What the table pays for: served food, plus ready food that goes out with them
  const billMinor = orders
    .filter((o) => o.status === 'served' || o.status === 'ready')
    .reduce((sum, o) => sum + o.totalMinor, 0);
  if (reason === 'staff' && billMinor > 0 && !paymentMethod) return { session: null, needsPayment: true, billMinor };

  const session = await TableSession.findOneAndUpdate(
    { _id: target._id, status: 'open' },
    { status: 'closed', closedAt: new Date(), closedReason: reason, billMinor, paymentMethod, cart: [] },
    { new: true }
  );
  if (!session) return { session: null }; // someone else closed it a moment ago

  // Wrap up the orders so no ghost tickets stay on kitchen or floor screens
  for (const o of orders.filter((x) => [...UNFINISHED, 'ready'].includes(x.status))) {
    const updated = await Order.findOneAndUpdate(
      { _id: o._id, status: o.status }, // only if the kitchen didn't change it in the meantime
      { status: o.status === 'ready' ? 'served' : 'cancelled' },
      { new: true }
    );
    if (updated) emitOrder(updated);
  }

  const openRequests = await StaffRequest.find({ sessionId: session._id, status: 'open' });
  for (const r of openRequests) {
    r.status = 'resolved';
    await r.save();
    emitRequest(r);
  }

  // Bill copies only when a waiter closes a paid table, never for an automatic idle close
  let billShares = [];
  if (reason === 'staff' && billMinor > 0) {
    const [restaurant, finalOrders, players] = await Promise.all([
      Restaurant.findById(session.restaurantId).lean(),
      Order.find({ sessionId: session._id }).lean(),
      Player.find({ sessionId: session._id }).sort({ createdAt: 1 }).lean(),
    ]);
    billShares = billShareLinks({ restaurant, session, orders: finalOrders, players });
  }

  // The visit is over: phone numbers leave SmartDine for good (they now exist only in billShares, on the waiter's screen)
  await Promise.all([
    Order.updateMany({ sessionId: session._id, guestPhone: { $exists: true } }, { $unset: { guestPhone: '' } }),
    Player.updateMany({ sessionId: session._id, phone: { $exists: true } }, { $unset: { phone: '' } }),
  ]);

  emitSessionClosed(session);
  return { session, billShares };
}