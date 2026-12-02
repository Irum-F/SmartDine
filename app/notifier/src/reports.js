import { maskEmail } from './mailer.js';
import { Report, Restaurant } from './models.js';
import { buildReport, renderEmail } from './report.js';
import { currentBusinessDaySoFar, lastCompletedBusinessDay } from './time.js';

export const MAX_ATTEMPTS = 5;

// Claim this restaurant's report for this business day. Exactly one run can win (fix 3).
async function claim(restaurantId, businessDate) {
  const retry = await Report.findOneAndUpdate(
    { restaurantId, businessDate, status: 'retry', attempts: { $lt: MAX_ATTEMPTS } },
    { $set: { status: 'sending' }, $inc: { attempts: 1 } },
    { new: true }
  );
  if (retry) return retry;
  try {
    return await Report.create({ restaurantId, businessDate, status: 'sending', attempts: 1 });
  } catch (err) {
    if (err.code === 11000) return null; // already sent, being sent, or given up on
    throw err;
  }
}

async function reportFor(restaurant, { mailer, hour, appUrl, log, now }) {
  const day = lastCompletedBusinessDay(now(), restaurant.timezone ?? 'Asia/Kolkata', hour);
  const claimed = await claim(restaurant._id, day.businessDate);
  if (!claimed) return 'already-handled';

  const finish = async (status, extra = {}) => {
    await Report.updateOne({ _id: claimed._id }, { $set: { status, ...extra } });
    return status;
  };

  try {
    const report = await buildReport({ restaurant, start: day.start, end: day.end });
    if (report.empty) return finish('skipped');
    const email = renderEmail(report, restaurant, { businessDate: day.businessDate, appUrl });
    const { messageId } = await mailer({ to: restaurant.report.email, ...email });
    log.info({ restaurantId: String(restaurant._id), businessDate: day.businessDate, to: maskEmail(restaurant.report.email), messageId }, 'Daily report sent');
    return finish('sent', { sentAt: now(), messageId });
  } catch (err) {
    // Tried again at the next hourly tick, up to 5 times (fix 4)
    log.warn({ err: err.message, restaurantId: String(restaurant._id), attempts: claimed.attempts }, 'Daily report failed');
    return finish(claimed.attempts >= MAX_ATTEMPTS ? 'failed' : 'retry', { error: String(err.message).slice(0, 200) });
  }
}

// Runs on every hourly tick. Anything due and not yet sent goes out, so a missed tick just catches up.
export async function runDailyReports({ mailer, hour, appUrl, log, now = () => new Date() }) {
  const restaurants = await Restaurant.find({ 'report.enabled': { $ne: false }, 'report.email': { $exists: true, $ne: '' } }).lean();
  const results = [];
  for (const r of restaurants) results.push(await reportFor(r, { mailer, hour, appUrl, log, now }));
  return results;
}

// "Send a test report now": today's numbers so far, always sent, never recorded
export async function sendTestReport({ restaurantId, mailer, hour, appUrl, log, now = () => new Date() }) {
  const restaurant = await Restaurant.findById(restaurantId).lean();
  if (!restaurant?.report?.email) {
    log.warn({ restaurantId }, 'Test report requested but no report email is set');
    return 'no-email';
  }
  const day = currentBusinessDaySoFar(now(), restaurant.timezone ?? 'Asia/Kolkata', hour);
  const report = await buildReport({ restaurant, start: day.start, end: day.end });
  const email = renderEmail(report, restaurant, { businessDate: day.businessDate, appUrl, test: true });
  const { messageId } = await mailer({ to: restaurant.report.email, ...email });
  log.info({ restaurantId, to: maskEmail(restaurant.report.email), messageId }, 'Test report sent');
  return 'sent';
}