import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { setup, teardown, resetDb, seedRestaurant, staffAgent } from './helpers.js';

const { Order } = await import('../src/models/order.js');

let app;
before(async () => { app = await setup(); });
after(teardown);
beforeEach(resetDb);

const PHONE = '+919876543210';
const OTHER = '+919812345678';

const sodaOrder = (fx, extra = {}) =>
  request(app)
    .post(`/api/t/${fx.table.qrToken}/orders`)
    .set('Idempotency-Key', randomUUID())
    .send({ items: [{ menuItemId: String(fx.soda._id), qty: 1 }], expectedTotalMinor: 9900, ...extra });

async function openTable(fx) {
  const waiter = await staffAgent(app);
  const res = await waiter.post(`/api/ops/tables/${fx.table._id}/open`);
  return { waiter, sessionId: res.body.id };
}

async function serve(orderId) {
  const kitchen = await staffAgent(app, 'bistro', 'kiran');
  const waiter = await staffAgent(app);
  await kitchen.patch(`/api/ops/orders/${orderId}/status`).send({ status: 'cooking' });
  await kitchen.patch(`/api/ops/orders/${orderId}/status`).send({ status: 'ready' });
  await waiter.patch(`/api/ops/orders/${orderId}/status`).send({ status: 'served' });
}

test('a waiter must say how a table paid; then one bill link per guest who asked, and numbers are deleted', async () => {
  const fx = await seedRestaurant();
  const { waiter, sessionId } = await openTable(fx);
  const a = await sodaOrder(fx, { guestPhone: PHONE, notifyConsent: true });
  const b = await sodaOrder(fx, { guestPhone: PHONE, notifyConsent: true }); // same guest, second order
  const c = await sodaOrder(fx, { guestPhone: OTHER }); // typed a number but didn't tick the box
  for (const o of [a, b, c]) await serve(o.body.id);
  assert.equal(a.body.notify, true);

  const unpaid = await waiter.post(`/api/ops/sessions/${sessionId}/close`);
  assert.equal(unpaid.status, 409);
  assert.equal(unpaid.body.code, 'PAYMENT_METHOD_REQUIRED');
  assert.equal(unpaid.body.details.billMinor, 29700);

  const closed = await waiter.post(`/api/ops/sessions/${sessionId}/close`).send({ paymentMethod: 'upi' });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.billShares.length, 1); // one per number, not per order
  const share = closed.body.billShares[0];
  assert.equal(share.to, '+91******3210');
  assert.ok(share.url.startsWith('https://wa.me/919876543210?text='));
  const text = decodeURIComponent(share.url.split('?text=')[1]);
  assert.match(text, /3× Lime Soda: ₹297/);
  assert.match(text, /Total: ₹297\*, paid by UPI/);
  assert.match(text, /not a tax invoice/);

  const orders = await Order.find({ sessionId }).lean();
  assert.ok(orders.every((o) => o.guestPhone === undefined));
});

test('no bill links when nobody asked for one', async () => {
  const fx = await seedRestaurant();
  const { waiter, sessionId } = await openTable(fx);
  const o = await sodaOrder(fx);
  await serve(o.body.id);
  const closed = await waiter.post(`/api/ops/sessions/${sessionId}/close`).send({ paymentMethod: 'cash' });
  assert.equal(closed.status, 200);
  assert.deepEqual(closed.body.billShares, []);
});

test('a table that owes nothing closes without a payment method', async () => {
  const fx = await seedRestaurant();
  const { waiter, sessionId } = await openTable(fx);
  await sodaOrder(fx, { guestPhone: PHONE, notifyConsent: true }); // still cooking when the table closes

  const closed = await waiter.post(`/api/ops/sessions/${sessionId}/close`).send({ force: true });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.billMinor, 0);
  assert.deepEqual(closed.body.billShares, []);
});

test('the report email is saved in lowercase, and bad addresses are refused', async () => {
  await seedRestaurant();
  const manager = await staffAgent(app, 'bistro', 'mona');
  const base = { name: 'bistro', showVegSymbols: true, openingHours: [], categories: [] };

  const saved = await manager.put('/api/admin/settings').send({ ...base, report: { enabled: true, email: 'Owner@Example.com' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.report.email, 'owner@example.com');
  assert.equal(saved.body.report.status, 'unavailable'); // SES verification is off in tests

  const bad = await manager.put('/api/admin/settings').send({ ...base, report: { enabled: true, email: 'not-an-email' } });
  assert.equal(bad.status, 400);
});

test('"Send a test report" says clearly when reports are not set up', async () => {
  await seedRestaurant();
  const manager = await staffAgent(app, 'bistro', 'mona');
  const res = await manager.post('/api/admin/reports/test');
  assert.equal(res.status, 503);
  assert.equal(res.body.code, 'REPORTS_DISABLED');
});