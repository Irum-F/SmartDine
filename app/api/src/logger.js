import pino from 'pino';

export const logger = pino({ level: process.env.LOG_LEVEL || 'info', redact: {
    paths: [
      'req.headers.cookie',
      'req.headers.authorization',
      'req.headers["x-origin-verify"]',
      'res.headers["set-cookie"]',
      'guestPhone',
      '*.guestPhone',
    ],
    censor: '[redacted]',
  } });