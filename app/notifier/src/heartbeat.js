import { writeFileSync } from 'node:fs';

export const HEARTBEAT_FILE = '/tmp/heartbeat';
export const beat = () => writeFileSync(HEARTBEAT_FILE, String(Date.now()));