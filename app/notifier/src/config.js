import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  MONGODB_URI: z.string().min(1),
  AWS_REGION: z.string().default('ap-south-1'),
  NOTIFY_QUEUE_URL: z.string().url().optional(), // unset = checks every 15 minutes on its own (local runs)
  REPORT_FROM: z.string().min(3).optional(), // unset = emails are written to the log instead of sent
  REPORT_HOUR: z.coerce.number().int().min(0).max(23).default(6), // a business day runs 6 am → 6 am (fix 2)
  APP_URL: z.string().url().default('https://smartdine.lab.irum.dev'),
  PHONE_RETENTION_HOURS: z.coerce.number().min(1).max(48).default(6),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid configuration', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const config = parsed.data;