// Creates or removes the "Load Test Bistro": a copy of a real restaurant's menu with N open tables, for k6.
// Runs as a one-off ECS task in the API's image and network (Atlas only accepts connections from the VPC).
// Usage: node src/tools/loadtest.js setup|cleanup   with env MONGODB_URI, SOURCE_SLUG, RUN_ID, TABLES
import mongoose from 'mongoose';
import { randomTableName } from '../services/tableNames.js';

const SLUG = 'loadtest';
const { MONGODB_URI, SOURCE_SLUG = '', RUN_ID = '', TABLES = '10' } = process.env;
const mode = process.argv[2];
const COLLECTIONS = ['tables', 'menuitems', 'tablesessions', 'orders', 'players', 'games', 'staffrequests', 'auditlogs'];

const log = (msg, extra = {}) => console.log(JSON.stringify({ loadtest: true, msg, ...extra }));

async function cleanup(db) {
  const r = await db.collection('restaurants').findOne({ slug: SLUG });
  if (!r) return log('Nothing to clean up');
  const removed = {};
  for (const name of COLLECTIONS) removed[name] = (await db.collection(name).deleteMany({ restaurantId: r._id })).deletedCount;
  await db.collection('restaurants').deleteOne({ _id: r._id });
  log('Removed the load test restaurant', removed);
}

async function setup(db) {
  const tables = Number(TABLES);
  if (!/^[0-9a-f]{28}$/.test(RUN_ID)) throw new Error('RUN_ID must be 28 hex characters');
  if (!Number.isInteger(tables) || tables < 1 || tables > 200) throw new Error('TABLES must be between 1 and 200');
  if (!SOURCE_SLUG || SOURCE_SLUG === SLUG) throw new Error('Set SOURCE_SLUG to your demo restaurant');

  const source = await db.collection('restaurants').findOne({ slug: SOURCE_SLUG });
  if (!source) {
    const slugs = await db.collection('restaurants').distinct('slug');
    throw new Error(`No restaurant with slug "${SOURCE_SLUG}". Slugs that exist: ${slugs.join(', ')}`);
  }
  const template = await db.collection('tables').findOne({ restaurantId: source._id });
  if (!template) throw new Error('The source restaurant has no tables to copy');

  await cleanup(db); // start from nothing every time
  const now = new Date();
  const restaurantId = new mongoose.Types.ObjectId();
  await db.collection('restaurants').insertOne({
    ...source,
    _id: restaurantId,
    slug: SLUG,
    name: 'Load Test Bistro',
    busyMode: false,
    report: { enabled: false }, // never emails the owner
    games: { enabled: true },
    createdAt: now,
    updatedAt: now,
  });

  const items = await db.collection('menuitems').find({ restaurantId: source._id }).toArray();
  if (items.length) {
    await db.collection('menuitems').insertMany(items.map((i) => ({ ...i, _id: new mongoose.Types.ObjectId(), restaurantId })));
  }

  const tableDocs = [];
  const sessionDocs = [];
  for (let n = 1; n <= tables; n++) {
    const tableId = new mongoose.Types.ObjectId();
    // The QR token is the run id plus the table number, so k6 can work it out without it ever being logged
    tableDocs.push({ ...template, _id: tableId, restaurantId, number: n, qrToken: `${RUN_ID}${String(n).padStart(4, '0')}`, active: true, createdAt: now, updatedAt: now });
    sessionDocs.push({ restaurantId, tableId, tableNumber: n, tableName: randomTableName(), status: 'open', cart: [], createdAt: now, updatedAt: now });
  }
  await db.collection('tables').insertMany(tableDocs);
  await db.collection('tablesessions').insertMany(sessionDocs);
  log('Load test restaurant ready', { tables, menuItems: items.length });
}

if (!['setup', 'cleanup'].includes(mode)) {
  console.error('Usage: node src/tools/loadtest.js setup|cleanup');
  process.exit(2);
}
try {
  if (!MONGODB_URI) throw new Error('MONGODB_URI is not set in this task');
  await mongoose.connect(MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 15_000 });
  const db = mongoose.connection.db;
  if (mode === 'setup') await setup(db);
  else await cleanup(db);
} catch (err) {
  log('Failed', { error: err.message });
  process.exitCode = 1;
} finally {
  await mongoose.disconnect().catch(() => {});
}