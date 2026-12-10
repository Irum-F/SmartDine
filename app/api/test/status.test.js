import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { setup, teardown } from './helpers.js';

let app;
before(async () => { app = await setup(); });
after(teardown);

test('the status endpoint reports each part of the system and is never cached', async () => {
  const res = await request(app).get('/api/status');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.body.components.api.ok, true);
  assert.equal(res.body.components.database.ok, true);
  // Tests run without Redis, so live updates show as down and the overall status is degraded
  assert.equal(res.body.components.realtime.ok, false);
  assert.equal(res.status, 503);
});