import { readFileSync } from 'node:fs';
import { HEARTBEAT_FILE } from './heartbeat.js';

try {
  const age = Date.now() - Number(readFileSync(HEARTBEAT_FILE, 'utf8'));
  process.exit(age < 120_000 ? 0 : 1); // no heartbeat for 2 minutes = stuck, so ECS replaces the task
} catch {
  process.exit(1);
}