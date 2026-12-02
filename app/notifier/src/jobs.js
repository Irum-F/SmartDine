import { logger } from './logger.js';
import { Order, Report } from './models.js';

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
  const res = await Order.updateMany(
    { guestPhone: { $exists: true }, createdAt: { $lt: new Date(now().getTime() - hours * 3_600_000) } },
    { $unset: { guestPhone: '' } }
  );
  if (res.modifiedCount) logger.info({ purged: res.modifiedCount }, 'Deleted old phone numbers');
  return res.modifiedCount;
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