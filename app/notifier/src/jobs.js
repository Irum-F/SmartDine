import { logger } from './logger.js';
import { Order, Player, Report } from './models.js';

// A crash mid-send leaves a report "sending": hand it back to the next tick
export async function releaseStuckReports({ now = () => new Date() } = {}) {
  const res = await Report.updateMany(
    { status: 'sending', updatedAt: { $lt: new Date(now().getTime() - 10 * 60_000) } },
    { $set: { status: 'retry' } }
  );
  return res.modifiedCount;
}

// Safety net behind the API deleting numbers when a table closes (a table that's never closed, for example)
export async function purgePhones({ hours, now = () => new Date() }) {
  const before = new Date(now().getTime() - hours * 3_600_000);
  const [orders, players] = await Promise.all([
    Order.updateMany({ guestPhone: { $exists: true }, createdAt: { $lt: before } }, { $unset: { guestPhone: '' } }),
    Player.updateMany({ phone: { $exists: true }, createdAt: { $lt: before } }, { $unset: { phone: '' } }),
  ]);
  const purged = orders.modifiedCount + players.modifiedCount;
  if (purged) logger.info({ purged }, 'Deleted old phone numbers');
  return purged;
}

// setInterval that never overlaps itself and never crashes the process
export function every(ms, task) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await task();
    } catch (err) {
      logger.error({ err }, 'Background job failed');
    } finally {
      running = false;
    }
  }, ms);
  return () => clearInterval(timer);
}