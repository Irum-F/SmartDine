import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { Table } from '../models/table.js';
import { Restaurant } from '../models/restaurant.js';
import { MenuItem } from '../models/menuItem.js';
import { Order } from '../models/order.js';
import { TableSession } from '../models/tableSession.js';
import { StaffRequest } from '../models/staffRequest.js';
import { isOpenNow } from '../lib/hours.js';
import { createOrder, publicOrder, priceOrder } from '../services/orders.js';
import { objectId, idempotencyKey, orderBody, badRequest } from '../lib/validation.js';
import { randomUUID } from 'node:crypto';
import { publicMenuItem, sortMenu } from '../services/menu.js';
import { emitOrder, emitRequest, emitTableChanged, emitGameAnswered, emitGameStarted } from '../realtime/events.js';
import { Player } from '../models/player.js';
import { splitBill } from '../services/split.js';
import { AVATARS, randomPlayerName, randomTableName } from '../services/tableNames.js';
import { Game } from '../models/game.js';
import { availability, buildRounds } from '../services/games/build.js';
import { GAME_TYPES } from '../services/games/content.js';
import { ANSWER_MS, COUNTDOWN_MS, gameEndsAt, gameView, phaseAt } from '../services/games/engine.js';
import { buildRecap } from '../services/games/recap.js';
import { gamesState } from '../services/games/state.js';

const DEVICE_COOKIE = 'sd_device';

// One random id per phone, so only the phone that ordered can cancel
function deviceId(req, res) {
  let id = req.cookies?.[DEVICE_COOKIE];
  if (!/^[0-9a-f-]{36}$/.test(id ?? '')) {
    id = randomUUID();
    res.cookie(DEVICE_COOKIE, id, {
      httpOnly: true,
      sameSite: 'lax', // the QR scan arrives as a top-level navigation from the camera app
      secure: config.NODE_ENV === 'production',
      maxAge: 24 * 60 * 60 * 1000,
      path: '/api/t',
    });
  }
  return id;
}

export const guestRouter = Router();

// Limits each phone, not each IP address: a whole restaurant on one Wi-Fi network shares a single public IP
const orderLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10, // orders per phone per minute
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.cookies?.[DEVICE_COOKIE] ?? req.ip,
  message: { error: 'Too many orders from this phone. Please wait a minute.', code: 'RATE_LIMITED' },
});

async function loadTable(req, res, next) {
  const table = await Table.findOne({ qrToken: req.params.qrToken, active: true });
  if (!table) return res.status(404).json({ error: 'This table code is not valid', code: 'TABLE_NOT_FOUND' });
  req.table = table;
  req.restaurant = await Restaurant.findById(table.restaurantId);
  next();
}

const findOpenSession = (table) => TableSession.findOne({ tableId: table._id, status: 'open' });

// The menu, plus everything the guest's screen needs to decide what to show
guestRouter.get('/:qrToken', loadTable, async (req, res) => {
  const { restaurant, table } = req;
  const [session, items] = await Promise.all([
    findOpenSession(table),
    MenuItem.find({ restaurantId: restaurant._id }).lean(),
    deviceId(req, res),
  ]);

  res.json({
    restaurant: {
      name: restaurant.name,
      currency: restaurant.currency,
      locale: restaurant.locale,
      showVegSymbols: restaurant.showVegSymbols,
      busyMode: restaurant.busyMode,
      isOpen: isOpenNow(restaurant),
    },
    table: { number: table.number },
    sessionOpen: Boolean(session),
    menu: sortMenu(items, restaurant.categories).map(publicMenuItem),
  });
});

guestRouter.post('/:qrToken/orders', orderLimiter, loadTable, async (req, res) => {
  const key = idempotencyKey.safeParse(req.get('Idempotency-Key'));
  if (!key.success) return badRequest(res, key.error.issues);

  const body = orderBody.required({ expectedTotalMinor: true }).safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues);

  const { restaurant, table } = req;
  if (!isOpenNow(restaurant)) {
    return res.status(403).json({ error: 'The restaurant is closed right now', code: 'CLOSED' });
  }
  if (restaurant.busyMode) {
    return res.status(503).json({
      error: 'The kitchen is very busy right now. Please ask a member of staff to order.',
      code: 'BUSY',
    });
  }

  const session = await findOpenSession(table);
  if (!session) {
    return res.status(403).json({
      error: 'This table isn\'t open yet. Please ask a member of staff.',
      code: 'TABLE_NOT_OPEN',
    });
  }

  const { order, duplicate } = await createOrder({
    restaurantId: restaurant._id,
    session,
    lines: body.data.items,
    idempotencyKey: key.data,
    expectedTotalMinor: body.data.expectedTotalMinor,
    guestPhone: body.data.guestPhone,
    notifyConsent: body.data.notifyConsent,
    deviceId: deviceId(req, res),
  });

if (!duplicate) emitOrder(order);
  res.status(duplicate ? 200 : 201).json(publicOrder(order));
});

// This table's orders in the current session, for the live status screen
guestRouter.get('/:qrToken/orders', loadTable, async (req, res) => {
  const session = await findOpenSession(req.table);
  if (!session) return res.json([]);
  const orders = await Order.find({ sessionId: session._id }).sort({ createdAt: 1 });
  res.json(orders.map(publicOrder));
});

// Cancel only while the kitchen hasn't started, checked and updated in one atomic step
guestRouter.post('/:qrToken/orders/:orderId/cancel', loadTable, async (req, res) => {
  const id = objectId.safeParse(req.params.orderId);
  if (!id.success) return badRequest(res, id.error.issues);

  const session = await findOpenSession(req.table);
  if (!session) return res.status(403).json({ error: 'This table isn\'t open', code: 'TABLE_NOT_OPEN' });

  const device = req.cookies?.[DEVICE_COOKIE];
  const order = device
    ? await Order.findOneAndUpdate(
        { _id: id.data, sessionId: session._id, status: 'placed', deviceId: device },
        { status: 'cancelled' },
        { new: true }
      )
    : null;
  if (!order) {
    return res.status(409).json({
      error: 'Only the phone that placed this order can cancel it, before the kitchen starts. Please ask a member of staff.',
      code: 'CANNOT_CANCEL',
    });
  }
  emitOrder(order);
  res.json(publicOrder(order));
});

// Pressing twice doesn't create two requests.
const requestBody = z.object({ type: z.enum(['help', 'bill', 'water']) });
guestRouter.post('/:qrToken/requests', loadTable, async (req, res) => {
  const body = requestBody.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues);

  const session = await findOpenSession(req.table);
  if (!session) return res.status(403).json({ error: 'This table isn\'t open', code: 'TABLE_NOT_OPEN' });

  const request = await StaffRequest.findOneAndUpdate(
    { sessionId: session._id, type: body.data.type, status: 'open' },
    {
      $setOnInsert: {
        restaurantId: session.restaurantId,
        tableId: session.tableId,
        tableNumber: session.tableNumber,
        sessionId: session._id,
        type: body.data.type,
      },
    },
    { upsert: true, new: true }
  );

// A table calling for staff is still active, so the idle sweeper must not close it
  await TableSession.updateOne({ _id: session._id }, { lastActivityAt: new Date() });

  // The waiters' screens show the alert instantly
  emitRequest(request);

  res.status(201).json({ id: request._id, type: request.type, status: request.status });
});

/* ------------------------------ The table: players, shared cart, split bill ------------------------------ */

const TABLE_LIMIT = 12; // fix 10
const MAX_CART_LINES = 60;

const notOpen = (res) =>
  res.status(403).json({ error: "This table isn't open yet. Please ask a member of staff.", code: 'TABLE_NOT_OPEN' });

async function playerFor(req, session) {
  const device = req.cookies?.[DEVICE_COOKIE];
  return device ? Player.findOne({ sessionId: session._id, deviceId: device }) : null;
}

const publicPlayer = (p) => ({ id: p._id, name: p.name, avatar: p.avatar, paid: Boolean(p.paidAt) });
const publicLine = (l) => ({
  id: l._id,
  playerId: l.playerId,
  menuItemId: l.menuItemId,
  variantName: l.variantName,
  modifiers: l.modifiers,
  qty: l.qty,
  notes: l.notes,
  shared: l.shared,
  sharedWith: l.sharedWith,
});

// Lines read back from MongoDB hold ObjectIds; the pricing code expects plain strings (fix 6)
const toOrderLine = (l) => ({
  menuItemId: String(l.menuItemId),
  variantName: l.variantName || undefined,
  modifiers: (l.modifiers ?? []).map(({ group, option }) => ({ group, option })),
  qty: l.qty,
  notes: l.notes || undefined,
  playerId: l.playerId,
  shared: Boolean(l.shared),
  sharedWith: l.sharedWith ?? [],
});

// Everything a phone at the table needs in one snapshot
guestRouter.get('/:qrToken/table', loadTable, async (req, res) => {
  deviceId(req, res); // give this phone its id now, so it can join
  const session = await findOpenSession(req.table);
  if (!session) return res.json({ open: false });

  const [players, me, orders] = await Promise.all([
    Player.find({ sessionId: session._id }).sort({ createdAt: 1 }),
    playerFor(req, session),
    Order.find({ sessionId: session._id }).lean(),
  ]);
  res.json({
    open: true,
    sessionId: session._id,
    games: await gamesState({ restaurant: req.restaurant, session, players, orders }),
    tableName: session.tableName,
    me: me ? { ...publicPlayer(me), whatsapp: { on: me.notifyConsent, phone: me.phone ?? '' } } : null,
    suggestedName: me ? null : randomPlayerName(),
    avatars: AVATARS,
    limit: TABLE_LIMIT,
    players: players.map(publicPlayer),
    cart: session.cart.map(publicLine),
    bill: splitBill({ orders, players: players.map((p) => ({ id: String(p._id) })) }),
  });
});

// Letters, numbers and spaces only: no links or junk on everyone's screen (fix 7)
const nameField = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(20, 'Use 20 characters or fewer')
  .regex(/^[\p{L}\p{N} .'_-]+$/u, 'Use letters, numbers and spaces only');
const avatarField = z.enum(AVATARS);
const phoneField = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Enter a valid mobile number');

const joinBody = z.object({ name: nameField, avatar: avatarField });

guestRouter.post('/:qrToken/join', loadTable, async (req, res) => {
  const body = joinBody.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues);
  const session = await findOpenSession(req.table);
  if (!session) return notOpen(res);

  const device = deviceId(req, res);
  const existing = await Player.exists({ sessionId: session._id, deviceId: device });
  if (!existing && (await Player.countDocuments({ sessionId: session._id })) >= TABLE_LIMIT) {
    return res.status(409).json({ error: `This table already has ${TABLE_LIMIT} people`, code: 'TABLE_FULL' });
  }

  const player = await Player.findOneAndUpdate(
    { sessionId: session._id, deviceId: device },
    { $set: { name: body.data.name, avatar: body.data.avatar }, $setOnInsert: { restaurantId: session.restaurantId } },
    { upsert: true, new: true }
  );
  emitTableChanged(session);
  res.json(publicPlayer(player));
});

const meBody = z.object({
  name: nameField.optional(),
  avatar: avatarField.optional(),
  whatsapp: z
    .object({ on: z.boolean(), phone: phoneField.optional() })
    .refine((w) => !w.on || w.phone, 'Enter your WhatsApp number')
    .optional(),
});

guestRouter.patch('/:qrToken/me', loadTable, async (req, res) => {
  const body = meBody.safeParse(req.body ?? {});
  if (!body.success) return badRequest(res, body.error.issues);
  const session = await findOpenSession(req.table);
  if (!session) return notOpen(res);
  const me = await playerFor(req, session);
  if (!me) return res.status(409).json({ error: 'Join the table first', code: 'JOIN_FIRST' });

  if (body.data.name) me.name = body.data.name;
  if (body.data.avatar) me.avatar = body.data.avatar;
  if (body.data.whatsapp) {
    me.notifyConsent = body.data.whatsapp.on;
    me.phone = body.data.whatsapp.on ? body.data.whatsapp.phone : undefined; // turning it off deletes the number
  }
  await me.save();
  emitTableChanged(session);
  res.json(publicPlayer(me));
});

guestRouter.post('/:qrToken/table-name', loadTable, async (req, res) => {
  const session = await findOpenSession(req.table);
  if (!session) return notOpen(res);
  // One new name every 3 seconds per table, so nobody can spam the 🎲
  const renamed = await TableSession.findOneAndUpdate(
    {
      _id: session._id,
      status: 'open',
      $or: [{ lastRenamedAt: { $exists: false } }, { lastRenamedAt: { $lt: new Date(Date.now() - 3000) } }],
    },
    { tableName: randomTableName(), lastRenamedAt: new Date() },
    { new: true }
  );
  if (!renamed) return res.status(429).json({ error: 'Give it a second', code: 'RATE_LIMITED' });
  emitTableChanged(renamed);
  res.json({ tableName: renamed.tableName });
});

const cartBody = z.object({
  menuItemId: objectId,
  variantName: z.string().max(60).optional(),
  modifiers: z.array(z.object({ group: z.string().max(60), option: z.string().max(60) })).max(20).optional(),
  qty: z.number().int().min(1).max(50),
  notes: z.string().trim().max(200).optional(),
  shared: z.boolean().optional(),
  sharedWith: z.array(objectId).max(TABLE_LIMIT).optional(),
});

guestRouter.post('/:qrToken/cart', loadTable, async (req, res) => {
  const body = cartBody.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues);
  const session = await findOpenSession(req.table);
  if (!session) return notOpen(res);
  const me = await playerFor(req, session);
  if (!me) return res.status(409).json({ error: 'Join the table first', code: 'JOIN_FIRST' });

  // The same checks as ordering, so the cart never holds something that can't be ordered.
  // A problem throws an OrderError, which the error handler turns into a clear 400 or 409.
  await priceOrder(session.restaurantId, [toOrderLine({ ...body.data, playerId: me._id })]);

  // Only people actually at this table can share a dish
  const sharers = body.data.shared && body.data.sharedWith?.length
    ? (await Player.find({ sessionId: session._id, _id: { $in: body.data.sharedWith } }, '_id')).map((p) => p._id)
    : [];
  const line = {
    playerId: me._id,
    menuItemId: body.data.menuItemId,
    variantName: body.data.variantName,
    modifiers: body.data.modifiers ?? [],
    qty: body.data.qty,
    notes: body.data.notes ?? '',
    shared: Boolean(body.data.shared),
    sharedWith: sharers,
  };

  const updated = await TableSession.findOneAndUpdate(
    { _id: session._id, status: 'open', [`cart.${MAX_CART_LINES - 1}`]: { $exists: false } }, // fix 10
    { $push: { cart: line } },
    { new: true }
  );
  if (!updated) return res.status(409).json({ error: 'The table cart is full. Send it first.', code: 'CART_FULL' });
  emitTableChanged(session);
  res.status(201).json(publicLine(updated.cart.at(-1)));
});

const qtyBody = z.object({ qty: z.number().int().min(0).max(50) });

// Only the person who added a line can change it. qty 0 removes it.
guestRouter.patch('/:qrToken/cart/:lineId', loadTable, async (req, res) => {
  const lineId = objectId.safeParse(req.params.lineId);
  if (!lineId.success) return badRequest(res, lineId.error.issues);
  const body = qtyBody.safeParse(req.body ?? {});
  if (!body.success) return badRequest(res, body.error.issues);
  const session = await findOpenSession(req.table);
  if (!session) return notOpen(res);
  const me = await playerFor(req, session);
  if (!me) return res.status(409).json({ error: 'Join the table first', code: 'JOIN_FIRST' });

  let changed;
  if (body.data.qty === 0) {
    const r = await TableSession.updateOne({ _id: session._id }, { $pull: { cart: { _id: lineId.data, playerId: me._id } } });
    changed = r.modifiedCount > 0;
  } else {
    const r = await TableSession.updateOne(
      { _id: session._id, cart: { $elemMatch: { _id: lineId.data, playerId: me._id } } },
      { $set: { 'cart.$.qty': body.data.qty } }
    );
    changed = r.matchedCount > 0;
  }
  if (!changed) return res.status(404).json({ error: "That line isn't yours, or it was already sent", code: 'NOT_FOUND' });
  emitTableChanged(session);
  res.json({ id: lineId.data, qty: body.data.qty });
});

const sendBody = z.object({
  lineIds: z.array(objectId).min(1).max(MAX_CART_LINES),
  expectedTotalMinor: z.number().int().min(0),
});

// Anyone at the table can send the whole cart as one order
guestRouter.post('/:qrToken/cart/send', orderLimiter, loadTable, async (req, res) => {
  const key = idempotencyKey.safeParse(req.get('Idempotency-Key'));
  if (!key.success) return badRequest(res, key.error.issues);
  const body = sendBody.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues);

  const { restaurant, table } = req;
  if (!isOpenNow(restaurant)) return res.status(403).json({ error: 'The restaurant is closed right now', code: 'CLOSED' });
  if (restaurant.busyMode) {
    return res.status(503).json({ error: 'The kitchen is very busy right now. Please ask a member of staff to order.', code: 'BUSY' });
  }
  const session = await findOpenSession(table);
  if (!session) return notOpen(res);
  const me = await playerFor(req, session);
  if (!me) return res.status(409).json({ error: 'Join the table first', code: 'JOIN_FIRST' });

  // A retry of a send that already went through: return that order, change nothing
  const existing = await Order.findOne({ restaurantId: session.restaurantId, idempotencyKey: key.data });
  if (existing) return res.json(publicOrder(existing));

  // Take the lines out of the cart in ONE atomic step and keep what we took.
  // A second Send at the same moment finds them gone (fix 1).
  const before = await TableSession.findOneAndUpdate(
    { _id: session._id, status: 'open' },
    { $pull: { cart: { _id: { $in: body.data.lineIds } } } },
    { new: false }
  );
  if (!before) return notOpen(res);
  const wanted = new Set(body.data.lineIds);
  const claimed = before.cart.filter((l) => wanted.has(String(l._id))).map((l) => l.toObject());
  if (!claimed.length) {
    return res.status(409).json({ error: 'Someone at your table already sent these', code: 'ALREADY_SENT' });
  }

  try {
    const { order, duplicate } = await createOrder({
      restaurantId: session.restaurantId,
      session,
      lines: claimed.map(toOrderLine),
      idempotencyKey: key.data,
      expectedTotalMinor: body.data.expectedTotalMinor,
      deviceId: deviceId(req, res),
    });
    if (!duplicate) emitOrder(order);
    emitTableChanged(session);
    res.status(duplicate ? 200 : 201).json(publicOrder(order));
  } catch (err) {
    // Nothing was ordered: put the lines back exactly as they were (fix 2)
    await TableSession.updateOne({ _id: session._id, status: 'open' }, { $push: { cart: { $each: claimed } } });
    emitTableChanged(session);
    throw err;
  }
});

const paidBody = z.object({ paid: z.boolean() });

// "I've paid my share": an honour-system mark the table and the waiter can see
guestRouter.post('/:qrToken/paid', loadTable, async (req, res) => {
  const body = paidBody.safeParse(req.body ?? {});
  if (!body.success) return badRequest(res, body.error.issues);
  const session = await findOpenSession(req.table);
  if (!session) return notOpen(res);
  const me = await playerFor(req, session);
  if (!me) return res.status(409).json({ error: 'Join the table first', code: 'JOIN_FIRST' });
  me.paidAt = body.data.paid ? new Date() : undefined;
  await me.save();
  emitTableChanged(session);
  res.json(publicPlayer(me));
});

/* ------------------------------ Table games and the recap card ------------------------------ */

const MAX_GAMES_PER_VISIT = 20;

async function gameInputs(session) {
  const [players, orders, menu] = await Promise.all([
    Player.find({ sessionId: session._id }).sort({ createdAt: 1 }).lean(),
    Order.find({ sessionId: session._id }).lean(),
    MenuItem.find({ restaurantId: session.restaurantId, available: true }).lean(),
  ]);
  return { players, orders, menu };
}

const startBody = z.object({ type: z.enum(Object.keys(GAME_TYPES)) });

guestRouter.post('/:qrToken/games', loadTable, async (req, res) => {
  const body = startBody.safeParse(req.body ?? {});
  if (!body.success) return badRequest(res, body.error.issues);
  const settings = await Restaurant.findById(req.restaurant._id, 'games').lean();
  if (settings?.games?.enabled === false) {
    return res.status(403).json({ error: 'Games are switched off at this restaurant', code: 'GAMES_OFF' });
  }
  const session = await findOpenSession(req.table);
  if (!session) return notOpen(res);
  const me = await playerFor(req, session);
  if (!me) return res.status(409).json({ error: 'Join the table first', code: 'JOIN_FIRST' });

  const inputs = await gameInputs(session);
  if (!inputs.orders.some((o) => o.status !== 'cancelled')) {
    return res.status(403).json({ error: "Games unlock after your table's first order", code: 'GAMES_LOCKED' });
  }
  const check = availability(inputs)[body.data.type];
  if (!check.ok) return res.status(409).json({ error: check.reason, code: 'GAME_UNAVAILABLE' });
  if ((await Game.countDocuments({ sessionId: session._id })) >= MAX_GAMES_PER_VISIT) {
    return res.status(429).json({ error: "That's a lot of games! Enjoy your meal.", code: 'GAME_LIMIT' });
  }

  const rounds = buildRounds(body.data.type, { ...inputs, restaurant: req.restaurant });
  const now = new Date();
  const startsAt = new Date(now.getTime() + COUNTDOWN_MS);
  const endsAt = gameEndsAt(startsAt, rounds.length);

  // Claim the table for this game in one atomic step: if two people tap Start together, only one game is created
  const claimed = await TableSession.findOneAndUpdate(
    { _id: session._id, status: 'open', $or: [{ gameLockUntil: null }, { gameLockUntil: { $lte: now } }] },
    { gameLockUntil: endsAt },
    { new: true }
  );
  if (!claimed) {
    const running = await Game.findOne({ sessionId: session._id, endsAt: { $gt: now } }, '_id').lean();
    return res
      .status(409)
      .json({ error: 'A game is already running at your table', code: 'GAME_RUNNING', details: { gameId: running?._id ?? null } });
  }

  let game;
  try {
    game = await Game.create({
      restaurantId: session.restaurantId,
      sessionId: session._id,
      type: body.data.type,
      startedBy: me._id,
      startsAt,
      endsAt,
      rounds,
    });
  } catch (err) {
    await TableSession.updateOne({ _id: session._id }, { $unset: { gameLockUntil: '' } }); // free the table again
    throw err;
  }
  emitGameStarted(game);
  res.status(201).json(gameView(game.toObject(), { meId: me._id, players: inputs.players }));
});

guestRouter.get('/:qrToken/games/:gameId', loadTable, async (req, res) => {
  const id = objectId.safeParse(req.params.gameId);
  if (!id.success) return badRequest(res, id.error.issues);
  const session = await findOpenSession(req.table);
  if (!session) return notOpen(res);

  const [game, me, players] = await Promise.all([
    Game.findOne({ _id: id.data, sessionId: session._id }).lean(),
    playerFor(req, session),
    Player.find({ sessionId: session._id }).sort({ createdAt: 1 }).lean(),
  ]);
  if (!game) return res.status(404).json({ error: 'Game not found', code: 'NOT_FOUND' });
  res.json(gameView(game, { meId: me?._id ?? null, players }));
});

const answerBody = z.object({ round: z.number().int().min(0).max(9), choice: z.string().min(1).max(40) });

guestRouter.post('/:qrToken/games/:gameId/answer', loadTable, async (req, res) => {
  const id = objectId.safeParse(req.params.gameId);
  if (!id.success) return badRequest(res, id.error.issues);
  const body = answerBody.safeParse(req.body ?? {});
  if (!body.success) return badRequest(res, body.error.issues);
  const session = await findOpenSession(req.table);
  if (!session) return notOpen(res);
  const me = await playerFor(req, session);
  if (!me) return res.status(409).json({ error: 'Join the table first', code: 'JOIN_FIRST' });
  const game = await Game.findOne({ _id: id.data, sessionId: session._id }).lean();
  if (!game) return res.status(404).json({ error: 'Game not found', code: 'NOT_FOUND' });

  const { round, choice } = body.data;
  const p = phaseAt(game.startsAt, game.rounds.length);
  if (p.index !== round || !['answer', 'locked'].includes(p.phase)) {
    return res.status(409).json({ error: 'Too late for that round', code: 'TOO_LATE' });
  }
  const r = game.rounds[round];
  if (!r.options.some((o) => o.key === choice)) return badRequest(res, [{ message: "That isn't one of the options" }]);
  if (r.ownerId && String(r.ownerId) === String(me._id)) {
    return res.status(409).json({ error: "You ordered this one, so you can't guess it", code: 'OWN_DISH' });
  }

  // Saved only if this player hasn't answered this round yet, checked in the same database step
  const saved = await Game.updateOne(
    { _id: game._id, answers: { $not: { $elemMatch: { playerId: me._id, round } } } },
    { $push: { answers: { playerId: me._id, round, choice, ms: Math.min(p.inRound, ANSWER_MS) } } }
  );
  if (!saved.modifiedCount) {
    return res.status(409).json({ error: 'You already answered this round', code: 'ALREADY_ANSWERED' });
  }
  emitGameAnswered(game);
  res.json({ round, choice });
});

// The recap card, only for phones that joined that table, for 3 hours after it closed
guestRouter.get('/:qrToken/recap/:sessionId', loadTable, async (req, res) => {
  const id = objectId.safeParse(req.params.sessionId);
  if (!id.success) return badRequest(res, id.error.issues);
  const session = await TableSession.findOne({
    _id: id.data,
    tableId: req.table._id,
    status: 'closed',
    closedAt: { $gt: new Date(Date.now() - 3 * 60 * 60 * 1000) },
  }).lean();
  const device = req.cookies?.[DEVICE_COOKIE];
  const wasThere = session && device ? await Player.exists({ sessionId: session._id, deviceId: device }) : null;
  if (!wasThere) return res.status(404).json({ error: 'Recap not found', code: 'NOT_FOUND' });
  res.json(await buildRecap({ restaurant: req.restaurant, session }));
});