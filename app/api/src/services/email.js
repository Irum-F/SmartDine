import { CreateEmailIdentityCommand, GetEmailIdentityCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { config } from '../config.js';

let ses;
const client = () => (ses ??= new SESv2Client({ region: config.AWS_REGION }));

// In the SES sandbox, SES only delivers to addresses that clicked its verification link (fix 5).
// Asking again for an address that already exists is harmless.
export async function requestVerification(email) {
  if (!config.EMAIL_VERIFICATION_ENABLED || !email) return;
  try {
    await client().send(new CreateEmailIdentityCommand({ EmailIdentity: email }));
  } catch (err) {
    if (err.name !== 'AlreadyExistsException') throw err;
  }
}

export async function verificationStatus(email) {
  if (!email) return 'not-set';
  if (!config.EMAIL_VERIFICATION_ENABLED) return 'unavailable';
  try {
    const res = await client().send(new GetEmailIdentityCommand({ EmailIdentity: email }));
    if (res.VerifiedForSendingStatus) return 'verified';
    return res.VerificationStatus === 'FAILED' ? 'failed' : 'pending';
  } catch (err) {
    if (err.name === 'NotFoundException') return 'not-requested';
    throw err;
  }
}