import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://not-used-in-tests';

const { AuditLog, Order, Report, Restaurant, TableSession, Player } = await import('../src/models.js');
const { lastCompletedBusinessDay } = await import('../src/time.js');
const { buildReport, renderEmail } = await import('../src/report.js');
const { MAX_ATTEMPTS, runDailyReports } = await import('../src/reports.js');
const { purgePhones } = await import('../src/jobs.js');
const { logger } = await import('../src/logger.js');

let mongod;
before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Report.createIndexes();
});
after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(() => Promise.all([Restaurant, TableSession, Order, AuditLog, Report, Player].map((m) => m.deleteMany({}))));

const T = (iso) => new Date(iso);
const RID = new mongoose.Types.ObjectId();
// 06:30 IST on 2 Dec: the business day of 1 Dec (06:00 IST 1 Dec → 06:00 IST 2 Dec) has just ended
const NOW = () => T('2026-12-02T01:00:00Z');

// Inserted straight into the collections, so the timestamps are exactly what the test says
async function seedDay() {
  await Restaurant.collection.insertOne({
    _id: RID, name: 'Demo <Bistro>', timezone: 'Asia/Kolkata', currency: 'INR', locale: 'en-IN',
    report: { enabled: true, email: 'owner@example.com' },
  });
  await TableSession.collection.insertMany([
    { restaurantId: RID, tableNumber: 1, status: 'closed', closedAt: T('2026-12-01T14:00:00Z'), billMinor: 121700, paymentMethod: 'upi' },
    { restaurantId: RID, tableNumber: 2, status: 'closed', closedAt: T('2026-12-01T15:00:00Z'), billMinor: 50000, paymentMethod: 'cash' },
    { restaurantId: RID, tableNumber: 3, status: 'closed', closedAt: T('2026-12-02T02:00:00Z'), billMinor: 99999, paymentMethod: 'card' }, // next day
  ]);
  await Order.collection.insertMany([
    { restaurantId: RID, status: 'served', placedBy: 'guest', createdAt: T('2026-12-01T13:40:00Z'), items: [{ name: 'Margherita', qty: 2 }, { name: 'Lime Soda', qty: 1 }] },
    { restaurantId: RID, status: 'cancelled', placedBy: 'guest', createdAt: T('2026-12-01T14:10:00Z'), items: [{ name: 'Paneer Tikka', qty: 1 }] },
    { restaurantId: RID, status: 'served', placedBy: 'staff', createdAt: T('2026-12-01T14:20:00Z'), items: [{ name: 'Margherita', qty: 1 }] },
  ]);
  await AuditLog.collection.insertOne({ restaurantId: RID, action: 'menu.availability', summary: 'Marked sold out: "Paneer Tikka"', createdAt: T('2026-12-01T13:00:00Z') });
}

function fakeMailer(fail = () => false) {
  const sent = [];
  const mailer = async (email) => {
    if (fail(sent.length)) throw new Error('SES is down');
    sent.push(email);
    return { messageId: `msg-${sent.length}` };
  };
  return { mailer, sent };
}
const run = (mailer) => runDailyReports({ mailer, hour: 6, appUrl: 'https://example.test', log: logger, now: NOW });

test('a business day runs 6 am to 6 am in the restaurant\'s time zone', () => {
  const day = lastCompletedBusinessDay(NOW(), 'Asia/Kolkata', 6);
  assert.equal(day.businessDate, '2026-12-01');
  assert.equal(day.start.toISOString(), '2026-12-01T00:30:00.000Z');
  assert.equal(day.end.toISOString(), '2026-12-02T00:30:00.000Z');
  // At 04:30 IST on 2 Dec, the night of 1 Dec is still going: the last finished day is 30 Nov
  assert.equal(lastCompletedBusinessDay(T('2026-12-01T23:00:00Z'), 'Asia/Kolkata', 6).businessDate, '2026-11-30');
});

test('the report adds up the right day, and only that day', async () => {
  await seedDay();
  const restaurant = await Restaurant.findById(RID).lean();
  const { start, end } = lastCompletedBusinessDay(NOW(), 'Asia/Kolkata', 6);
  const r = await buildReport({ restaurant, start, end });

  assert.equal(r.tablesServed, 2);
  assert.equal(r.revenueMinor, 171700);
  assert.equal(r.averageBillMinor, 85850);
  assert.equal(r.byMethod.upi, 121700);
  assert.equal(r.byMethod.cash, 50000);
  assert.equal(r.byMethod.card, 0); // the card table closed on the next business day
  assert.equal(r.orders, 3);
  assert.equal(r.cancelled, 1);
  assert.equal(r.staffOrders, 1);
  assert.deepEqual(r.topItems[0], { name: 'Margherita', qty: 3 });
  assert.equal(r.busiestHour, 19); // all three orders were between 7 and 8 pm IST
  assert.deepEqual(r.soldOut, ['Paneer Tikka']);
});

test('the email shows the numbers and escapes anything typed into the app', async () => {
  await seedDay();
  const restaurant = await Restaurant.findById(RID).lean();
  const { start, end } = lastCompletedBusinessDay(NOW(), 'Asia/Kolkata', 6);
  const email = renderEmail(await buildReport({ restaurant, start, end }), restaurant, { businessDate: '2026-12-01', appUrl: 'https://example.test' });
  assert.match(email.subject, /₹1,717 from 2 tables/);
  assert.ok(email.html.includes('Demo &lt;Bistro&gt;'));
  assert.ok(!email.html.includes('<Bistro>'));
  assert.match(email.text, /Paid by UPI: ₹1,217/);
});

test('each day\'s report is sent exactly once, even when two runs overlap', async () => {
  await seedDay();
  const { mailer, sent } = fakeMailer();
  const [a, b] = await Promise.all([run(mailer), run(mailer)]);
  assert.deepEqual([...a, ...b].sort(), ['already-handled', 'sent']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'owner@example.com');

  await run(mailer); // the next hourly tick
  assert.equal(sent.length, 1);
});

test('a quiet day sends nothing; a failing send retries, then gives up after 5 tries', async () => {
  await Restaurant.collection.insertOne({ _id: RID, name: 'Quiet', timezone: 'Asia/Kolkata', report: { enabled: true, email: 'owner@example.com' } });
  const { mailer, sent } = fakeMailer();
  assert.deepEqual(await run(mailer), ['skipped']);
  assert.equal(sent.length, 0);

  await Promise.all([Restaurant.deleteMany({}), Report.deleteMany({})]);
  await seedDay();
  const failing = fakeMailer(() => true).mailer;
  const outcomes = [];
  for (let i = 0; i < MAX_ATTEMPTS + 1; i++) outcomes.push((await run(failing))[0]);
  assert.deepEqual(outcomes, ['retry', 'retry', 'retry', 'retry', 'failed', 'already-handled']);
});

test('phone numbers older than the retention period are deleted', async () => {
  const { insertedIds } = await Order.collection.insertMany([
    { guestPhone: '+919876543210', createdAt: new Date(Date.now() - 7 * 3_600_000) },
    { guestPhone: '+919812345678', createdAt: new Date() },
  ]);
  assert.equal(await purgePhones({ hours: 6 }), 1);
  assert.equal((await Order.findById(insertedIds[0]).lean()).guestPhone, undefined);
  assert.equal((await Order.findById(insertedIds[1]).lean()).guestPhone, '+919812345678');
});