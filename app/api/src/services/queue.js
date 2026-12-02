import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { config } from '../config.js';

let sqs;
const client = () => (sqs ??= new SQSClient({ region: config.AWS_REGION }));

export const queueEnabled = () => Boolean(config.NOTIFY_QUEUE_URL);

export async function sendToQueue(body) {
  await client().send(new SendMessageCommand({ QueueUrl: config.NOTIFY_QUEUE_URL, MessageBody: JSON.stringify(body) }));
}