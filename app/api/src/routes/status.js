import { Router } from 'express';
import mongoose from 'mongoose';
import { getStatusRedis } from '../realtime/index.js';

// Public health for the status page and the Route 53 health check.
// Says only up or down per component. Results are reused for 10 seconds so outside checkers can't add database load.
export const statusRouter = Router();

const CACHE_MS = 10_000;
let cached = null;

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

async function probe(fn) {
  const started = Date.now();
  try {
    await withTimeout(fn(), 2000);
    return { ok: true, ms: Date.now() - started };
  } catch {
    return { ok: false };
  }
}

async function runChecks() {
  const [database, realtime] = await Promise.all([
    probe(() => mongoose.connection.db.admin().ping()),
    probe(async () => {
      const redis = getStatusRedis();
      if (!redis) throw new Error('Redis not connected');
      await redis.ping();
    }),
  ]);
  const ok = database.ok && realtime.ok;
  return {
    status: ok ? 'operational' : 'degraded',
    checkedAt: new Date().toISOString(),
    components: { api: { ok: true }, database, realtime },
  };
}

statusRouter.get('/', async (req, res) => {
  if (!cached || Date.now() - cached.at > CACHE_MS) cached = { at: Date.now(), body: await runChecks() };
  res.set('Cache-Control', 'no-store');
  res.status(cached.body.status === 'operational' ? 200 : 503).json(cached.body);
});