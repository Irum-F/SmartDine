import pino from 'pino';
import { config } from './config.js';

export const logger = pino({
  level: config.NODE_ENV === 'test' ? 'silent' : 'info',
  base: { service: 'notifier' },
  redact: { paths: ['guestPhone', '*.guestPhone'], censor: '[redacted]' },
});