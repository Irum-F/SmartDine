import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';

// owner@example.com → ow***@example.com, so logs never hold a full address
export const maskEmail = (email = '') => email.replace(/^(.{2}).*(@.*)$/, '$1***$2');

export function createMailer({ from, region, log }) {
  if (!from) {
    // Local runs: show what would have been sent
    return async ({ to, subject }) => {
      log.info({ to: maskEmail(to), subject }, 'Email (log mode, not sent)');
      return { messageId: 'log-mode' };
    };
  }
  const ses = new SESv2Client({ region });
  return async ({ to, subject, text, html }) => {
    const res = await ses.send(
      new SendEmailCommand({
        FromEmailAddress: from,
        Destination: { ToAddresses: [to] },
        Content: {
          Simple: {
            Subject: { Data: subject, Charset: 'UTF-8' },
            Body: { Text: { Data: text, Charset: 'UTF-8' }, Html: { Data: html, Charset: 'UTF-8' } },
          },
        },
      })
    );
    return { messageId: res.MessageId };
  };
}