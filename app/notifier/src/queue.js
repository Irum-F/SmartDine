import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { beat } from './heartbeat.js';
import { logger } from './logger.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function pollQueue({ queueUrl, region, handlers, signal }) {
  const sqs = new SQSClient({ region });
  while (!signal.aborted) {
    beat();
    let res;
    try {
      // Long poll: waits up to 20 s for a message, so an idle queue costs almost nothing
      res = await sqs.send(
        new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20, VisibilityTimeout: 120 }),
        { abortSignal: signal }
      );
    } catch (err) {
      if (signal.aborted) break;
      logger.warn({ err: err.message }, 'Queue unavailable; retrying in 5 s');
      await sleep(5000);
      continue;
    }

    for (const msg of res.Messages ?? []) {
      try {
        const body = JSON.parse(msg.Body);
        const handler = handlers[body.type];
        if (!handler) throw new Error(`Unknown message type: ${body.type}`);
        await handler(body);
        await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: msg.ReceiptHandle }));
      } catch (err) {
        // Not deleted: SQS offers it again after 2 minutes, and after 5 tries moves it to the dead-letter queue
        logger.error({ err: err.message, messageId: msg.MessageId }, 'Queue message failed');
      }
    }
  }
}