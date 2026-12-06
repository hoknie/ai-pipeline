import { createHash } from 'node:crypto';
import type { VerificationLogsPort } from '../../ports/index.ts';
import type { VerificationReceiptV1 } from '../../types/verification/receipt.ts';
import type { VerificationLogDescriptor } from '../../types/verification/logs.ts';
import { verificationLogScope } from './context.ts';

export function verificationLogDigest(descriptor: VerificationLogDescriptor): string {
  return createHash('sha256').update(JSON.stringify(descriptor)).digest('hex');
}

/** Check the recorded descriptor, not just a potentially changed manifest's self-consistency. */
export async function intactVerificationLog(
  logs: VerificationLogsPort,
  receipt: VerificationReceiptV1,
): Promise<boolean> {
  if (!receipt.completion?.logRef || !receipt.completion.logComplete) return false;
  try {
    const descriptor = await logs.inspect(verificationLogScope(receipt), receipt.completion.logRef);
    return (
      descriptor.complete &&
      verificationLogDigest(descriptor) === receipt.completion.logDigest &&
      (await logs.verify(descriptor))
    );
  } catch {
    return false;
  }
}
