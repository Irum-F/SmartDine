import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { setup, teardown, resetDb, seedRestaurant, staffAgent } from './helpers.js';

const { Game } = await import('../src/models/game.js');
const { Restaurant } = await import('../src/models/restaurant.js');
const { ANSWER_MS, GRACE_MS, ROUND_MS } = await import('../src/services/games/engine.js');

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
async function join(agent, fx, name) {
  const res = await agent.post(`/api/t/${fx.table.qrToken}/join`).send({ name, avatar: '🍕' });
  assert.equal(res.status, 200);
  return res.body.id;
}
async function orderSoda(agent, fx) {
  const line = (await agent.post(`/api/t/${fx.table.qrToken}/cart`).send({ menuItemId: String(fx.soda._id), qty: 1 })).body;
  const res = await agent
    .post(`/api/t/${fx.table.qrToken}/cart/send`)
    .set('Idempotency-Key', randomUUID())
    .send({ lineIds: [line.id], expectedTotalMinor: 9900 });
  assert.equal(res.status, 201);
  return res.body;
}
async function serve(orderId) {
  const kitchen = await staffAgent(app, 'bistro', 'kiran');
  const waiter = await staffAgent(app);
  await kitchen.patch(`/api/ops/orders/${orderId}/status`).send({ status: 'cooking' });
  await kitchen.patch(`/api/ops/orders/${orderId}/status`).send({ status: 'ready' });
  await waiter.patch(`/api/ops/orders/${orderId}/status`).send({ status: 'served' });
}
const tableOf = async (agent, fx) => (await agent.get(`/api/t/${fx.table.qrToken}/table`)).body;
const start = (agent, fx, type) => agent.post(`/api/t/${fx.table.qrToken}/games`).send({ type });
const viewOf = async (agent, fx, id) => (await agent.get(`/api/t/${fx.table.qrToken}/games/${id}`)).body;
const answer = (agent, fx, id, round, choice) =>
  agent.post(`/api/t/${fx.table.qrToken}/games/${id}/answer`).send({ round, choice });
// Moves a game's clock so that `ms` milliseconds have passed since round 1 began
const jumpTo = (id, ms) => Game.updateOne({ _id: id }, { startsAt: new Date(Date.now() - ms) });

test('games stay locked until the table has ordered', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const riya = request.agent(app);
  await join(riya, fx, 'Riya');

  let state = await tableOf(riya, fx);
  assert.equal(state.games.enabled, true);
  assert.equal(state.games.unlocked, false);
  const early = await start(riya, fx, 'trivia');
  assert.equal(early.status, 403);
  assert.equal(early.body.code, 'GAMES_LOCKED');

  await orderSoda(riya, fx);
  state = await tableOf(riya, fx);
  assert.equal(state.games.unlocked, true);
  assert.equal(state.games.list.find((g) => g.type === 'trivia').ok, true);
  assert.equal(state.games.list.find((g) => g.type === 'vote').ok, false); // only 1 player
});

test('two people tapping Start together get one game, and everyone sees it', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const riya = request.agent(app);
  const arjun = request.agent(app);
  await join(riya, fx, 'Riya');
  await join(arjun, fx, 'Arjun');
  await orderSoda(riya, fx);

  const [a, b] = await Promise.all([start(riya, fx, 'trivia'), start(arjun, fx, 'trivia')]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const won = a.status === 201 ? a : b;
  const lost = a.status === 201 ? b : a;
  assert.equal(lost.body.code, 'GAME_RUNNING');
  assert.equal((await tableOf(arjun, fx)).games.active.id, won.body.id);
  assert.equal(await Game.countDocuments(), 1);
});

test('answers stay hidden until the reveal, and each player answers a round once', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const riya = request.agent(app);
  await join(riya, fx, 'Riya');
  await orderSoda(riya, fx);

  const g = (await start(riya, fx, 'trivia')).body;
  assert.equal(g.phase, 'countdown');
  assert.equal(g.round, null);

  await jumpTo(g.id, 1000);
  const answering = await viewOf(riya, fx, g.id);
  assert.equal(answering.phase, 'answer');
  assert.equal(answering.round.index, 0);
  assert.equal('answer' in answering.round, false);

  const correct = (await Game.findById(g.id)).rounds[0].answer;
  assert.equal((await answer(riya, fx, g.id, 0, correct)).status, 200);
  const again = await answer(riya, fx, g.id, 0, correct);
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'ALREADY_ANSWERED');

  await jumpTo(g.id, ANSWER_MS + GRACE_MS + 500);
  const revealed = await viewOf(riya, fx, g.id);
  assert.equal(revealed.phase, 'reveal');
  assert.equal(revealed.round.answer, correct);
  assert.ok(revealed.round.myPoints >= 100);
  assert.equal(revealed.scoreboard[0].points, revealed.round.myPoints);
});

test('answers for a round that has ended are refused', async () => {
  const fx = await seedRestaurant();
  await openTable(fx);
  const riya = request.agent(app);
  await join(riya, fx, 'Riya');
  await orderSoda(riya, fx);
  const g = (await start(riya, fx, 'trivia')).body;

  await jumpTo(g.id, ROUND_MS + 500); // round 2 is being answered now
  const late = await answer(riya, fx, g.id, 0, 'a');
  assert.equal(late.status, 409);
  assert.equal(late.body.code, 'TOO_LATE');
});

test('the owner can switch games off, and waiters cannot change it', async () => {
  const fx = await seedRestaurant();
  const { waiter } = await openTable(fx);
  const riya = request.agent(app);
  await join(riya, fx, 'Riya');
  await orderSoda(riya, fx);

  assert.equal((await waiter.put('/api/admin/games').send({ enabled: false })).status, 403);

  await Restaurant.updateOne({ _id: fx.table.restaurantId }, { 'games.enabled': false });
  assert.equal((await tableOf(riya, fx)).games.enabled, false);
  const res = await start(riya, fx, 'trivia');
  assert.equal(res.status, 403);
  assert.equal(res.body.code, 'GAMES_OFF');
});

test('the recap card is only for people who were at the table, and has no money on it', async () => {
  const fx = await seedRestaurant();
  const { waiter, sessionId } = await openTable(fx);
  const riya = request.agent(app);
  await join(riya, fx, 'Riya');
  const order = await orderSoda(riya, fx);
  await serve(order.id);
  assert.equal((await waiter.post(`/api/ops/sessions/${sessionId}/close`).send({ paymentMethod: 'upi' })).status, 200);

  const recap = await riya.get(`/api/t/${fx.table.qrToken}/recap/${sessionId}`);
  assert.equal(recap.status, 200);
  assert.match(recap.body.tableName, /^The /);
  assert.equal(recap.body.topDish.name, 'Lime Soda');
  assert.equal(recap.body.players[0].name, 'Riya');
  assert.doesNotMatch(JSON.stringify(recap.body), /Minor|₹/);

  const stranger = request.agent(app);
  assert.equal((await stranger.get(`/api/t/${fx.table.qrToken}/recap/${sessionId}`)).status, 404);
});