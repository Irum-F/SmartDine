import mongoose from 'mongoose';
import { config } from './config.js';
import { beat } from './heartbeat.js';
import { every, purgePhones, releaseStuckReports } from './jobs.js';
import { logger } from './logger.js';
import { createMailer } from './mailer.js';
import { Report } from './models.js';
import { pollQueue } from './queue.js';
import { runDailyReports, sendTestReport } from './reports.js';

mongoose.set('autoIndex', false); // the API owns its collections' indexes
await mongoose.connect(config.MONGODB_URI, {
  maxPoolSize: 5, // 4 API tasks × 20 stays well under Atlas free tier's 500-connection limit
  serverSelectionTimeoutMS: 5000,
});
await Report.createIndexes(); // the reports collection is the notifier's own

const mailer = createMailer({ from: config.REPORT_FROM, region: config.AWS_REGION, log: logger });
const common = { mailer, hour: config.REPORT_HOUR, appUrl: config.APP_URL, log: logger };

const stops = [
  every(5 * 60_000, () => releaseStuckReports()),
  every(10 * 60_000, () => purgePhones({ hours: config.PHONE_RETENTION_HOURS })),
];

const controller = new AbortController();
let polling = Promise.resolve();
if (config.NOTIFY_QUEUE_URL) {
  polling = pollQueue({
    queueUrl: config.NOTIFY_QUEUE_URL,
    region: config.AWS_REGION,
    signal: controller.signal,
    handlers: {
      'report.tick': () => runDailyReports(common), // sent every hour by EventBridge Scheduler
      'report.test': ({ restaurantId }) => sendTestReport({ ...common, restaurantId }),
    },
  });
} else {
  // Local runs without a queue: check every 15 minutes on our own
  logger.warn('NOTIFY_QUEUE_URL not set: checking for due reports every 15 minutes');
  stops.push(every(15 * 60_000, () => runDailyReports(common)));
  stops.push(every(10_000, async () => beat()));
  beat();
}

logger.info({ queue: Boolean(config.NOTIFY_QUEUE_URL), email: Boolean(config.REPORT_FROM) }, 'Notifier started');

async function shutdown(signal) {
  logger.info({ signal }, 'Shutting down');
  controller.abort(); // ends the long poll straight away; a message being handled finishes first
  stops.forEach((stop) => stop());
  await polling;
  await mongoose.disconnect();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);