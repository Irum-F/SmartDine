import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { setup, teardown, resetDb, seedRestaurant, staffAgent } from './helpers.js';

const { Player } = await import('../src/models/player.js');
const { splitBill } = await import('../src/services/split.js');

let app;
before(async () => { app = await setup(); });
after(teardown);
beforeEach(resetDb);

async function openTable(fx) {
  const waiter = await staffAgent(app);
  const res = await waiter.post(`/api/ops/tables/${fx.table._id}/open`);
  assert.equal(res.status, 201);
  return { waiter, sessionId: res.body.id };
}

const tableOf = async (agent, fx) => (await agent.get(`/api/t/${fx.table.qrToken}/table`)).body;
async function join(agent, fx, name) {
  const res = await agent.post(`/api/t/${fx.table.qrToken}/join`).send({ name, avatar: '🍕' });
  assert.equal(res.status, 200);
  return res.body.id;
}
const addLine = (agent, fx, body) => agent.post(`/api/t/${fx.table.qrToken}/cart`).send(body);
const sendCart = (agent, fx, lineIds, expectedTotalMinor, key = randomUUID()) =>
  agent.post(`/api/t/${fx.table.qrToken}/cart/send`).set('Idempotency-Key', key).send({ lineIds, expectedTotalMinor });
const soda = (fx) => ({ menuItemId: String(fx.soda._id), qty: 1 });
const pizza = (fx, extra = {}) => ({ menuItemId: String(fx.pizza._id), variantName: 'Regular', qty: 1, ...extra });

async function serve(orderId) {
  const kitchen = await staffAgent(app, 'bistro', 'kiran');
  const waiter = await staffAgent(app);
  await kitchen.patch(`/api/ops/orders/${orderId}/status`).send({ status: 'cooking' });
  await kitchen.patch(`/api/ops/orders/${orderId}/status`).send({ status: 'ready' });
  await waiter.patch(`/api/ops/orders/${orderId}/status`).send({ status: 'served' });
}

test('guests join with a name, and the table gets a name of its own', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const riya = request.agent(app);

  const first = await tableOf(riya, fx);
  assert.equal(first.open, true);
  assert.match(first.tableName, /^The /);
  assert.equal(first.me, null);
  assert.ok(first.suggestedName);

  const spam = await riya.post(`/api/t/${fx.table.qrToken}/join`).send({ name: 'http://spam.example', avatar: '🍕' });
  assert.equal(spam.status, 400);

  await join(riya, fx, 'Riya');
  const after = await tableOf(riya, fx);
  assert.equal(after.me.name, 'Riya');
  assert.equal(after.players.length, 1);
});

test('the cart is shared, but only the person who added a line can change it', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const riya = request.agent(app);
  const arjun = request.agent(app);
  await join(riya, fx, 'Riya');
  await join(arjun, fx, 'Arjun');

  const line = (await addLine(riya, fx, soda(fx))).body;
  const seen = await tableOf(arjun, fx);
  assert.equal(seen.cart.length, 1);
  assert.equal(seen.cart[0].id, line.id);

  assert.equal((await arjun.patch(`/api/t/${fx.table.qrToken}/cart/${line.id}`).send({ qty: 3 })).status, 404);
  assert.equal((await riya.patch(`/api/t/${fx.table.qrToken}/cart/${line.id}`).send({ qty: 2 })).status, 200);
  assert.equal((await tableOf(arjun, fx)).cart[0].qty, 2);

  const stranger = request.agent(app);
  assert.equal((await addLine(stranger, fx, soda(fx))).status, 409); // has to join first
});

test('two people tapping Send together create exactly one order, with each line tagged to its owner', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const riya = request.agent(app);
  const arjun = request.agent(app);
  const riyaId = await join(riya, fx, 'Riya');
  const arjunId = await join(arjun, fx, 'Arjun');
  const a = (await addLine(riya, fx, soda(fx))).body;
  const b = (await addLine(arjun, fx, pizza(fx))).body;

  const [r1, r2] = await Promise.all([sendCart(riya, fx, [a.id, b.id], 44800), sendCart(arjun, fx, [a.id, b.id], 44800)]);
  assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
  const sent = r1.status === 201 ? r1 : r2;
  assert.deepEqual(sent.body.items.map((i) => String(i.playerId)).sort(), [riyaId, arjunId].sort());
  assert.equal((await tableOf(riya, fx)).cart.length, 0);
});

test('a failed send puts the lines back in the cart', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const riya = request.agent(app);
  await join(riya, fx, 'Riya');
  const line = (await addLine(riya, fx, soda(fx))).body;

  fx.soda.available = false;
  await fx.soda.save();
  const res = await sendCart(riya, fx, [line.id], 9900);
  assert.equal(res.status, 409);
  assert.equal(res.body.code, 'ITEM_UNAVAILABLE');
  assert.equal((await tableOf(riya, fx)).cart.length, 1);
});

test('both splits always add up to the exact bill, to the paisa', () => {
  const players = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const orders = [
    {
      status: 'served',
      items: [
        { playerId: 'a', unitPriceMinor: 10001, qty: 1 }, // Riya's own dish
        { shared: true, sharedWith: [], unitPriceMinor: 10000, qty: 1 }, // shared by everyone
        { unitPriceMinor: 101, qty: 1 }, // added by the waiter: nobody's
      ],
    },
    { status: 'cancelled', items: [{ playerId: 'b', unitPriceMinor: 5000, qty: 1 }] }, // not on the bill
    { status: 'served', items: [{ playerId: 'b', shared: true, sharedWith: ['b', 'c'], unitPriceMinor: 999, qty: 1 }] },
  ];
  const s = splitBill({ orders, players });
  const owed = Object.fromEntries(s.byItem.map((r) => [r.playerId, r.amountMinor]));

  assert.equal(s.totalMinor, 21101);
  assert.equal(s.unassignedMinor, 101);
  assert.deepEqual(owed, { a: 13369, b: 3867, c: 3865 });
  assert.equal(s.byItem.reduce((n, r) => n + r.amountMinor, 0), 21101);
  assert.deepEqual(s.even.map((r) => r.amountMinor), [7034, 7034, 7033]);
});

test('the bill splits live at the table, and "I\'ve paid" shows to everyone', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const riya = request.agent(app);
  const arjun = request.agent(app);
  const riyaId = await join(riya, fx, 'Riya');
  const arjunId = await join(arjun, fx, 'Arjun');
  const a = (await addLine(riya, fx, soda(fx))).body; // Riya's own ₹99
  const b = (await addLine(arjun, fx, pizza(fx, { shared: true }))).body; // ₹349 shared by everyone
  assert.equal((await sendCart(riya, fx, [a.id, b.id], 44800)).status, 201);

  const view = await tableOf(arjun, fx);
  const owed = Object.fromEntries(view.bill.byItem.map((r) => [r.playerId, r.amountMinor]));
  assert.equal(view.bill.totalMinor, 44800);
  assert.equal(owed[riyaId], 27350);
  assert.equal(owed[arjunId], 17450);

  await riya.post(`/api/t/${fx.table.qrToken}/paid`).send({ paid: true });
  assert.equal((await tableOf(arjun, fx)).players.find((p) => p.id === riyaId).paid, true);
});

test('guests can ask for water', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const res = await request(app).post(`/api/t/${fx.table.qrToken}/requests`).send({ type: 'water' });
  assert.equal(res.status, 201);
  assert.equal(res.body.type, 'water');
});

test("the WhatsApp copy includes each person's share, and their number is deleted at close", async () => {
  const fx = await seedRestaurant();
  const { waiter, sessionId } = await openTable(fx);
  const riya = request.agent(app);
  await join(riya, fx, 'Riya');
  await riya.patch(`/api/t/${fx.table.qrToken}/me`).send({ whatsapp: { on: true, phone: '+919876543210' } });
  const line = (await addLine(riya, fx, soda(fx))).body;
  const order = await sendCart(riya, fx, [line.id], 9900);
  await serve(order.body.id);

  const closed = await waiter.post(`/api/ops/sessions/${sessionId}/close`).send({ paymentMethod: 'upi' });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.billShares.length, 1);
  const text = decodeURIComponent(closed.body.billShares[0].url.split('?text=')[1]);
  assert.match(text, /Your share: ₹99/);

  const players = await Player.find({ sessionId }).lean();
  assert.equal(players[0].phone, undefined);
});