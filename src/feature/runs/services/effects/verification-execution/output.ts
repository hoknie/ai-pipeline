import type { VerificationLogsPort } from '../../../ports/verification/logs.ts';
import type { VerificationLogStream } from '../../../types/verification/logs.ts';

/** No raw summary: consumers derive summaries only from authorized, sealed pages. */
export function verificationOutput(
  logs: VerificationLogsPort,
  logRef: string,
  hardLimit: number,
  interrupt: (reason: 'overflow' | 'stream-loss') => void,
) {
  let received = 0;
  let stopped = false;
  const losses = new Set<string>();
  return {
    losses,
    async append(stream: VerificationLogStream, bytes: Uint8Array): Promise<void> {
      if (stopped) return;
      // The supervisor's bounded callback contract prevents queued unbounded copies.
      if (bytes.byteLength > 64 * 1024) {
        stopped = true;
        losses.add('stream-loss');
        interrupt('stream-loss');
        return;
      }
      const available = Math.max(0, hardLimit - received);
      received += bytes.byteLength;
      try {
        if (available) await logs.append(logRef, stream, bytes.subarray(0, available));
      } catch {
        stopped = true;
        losses.add('stream-loss');
        interrupt('stream-loss');
        return;
      }
      if (received > hardLimit) {
        stopped = true;
        losses.add('overflow');
        interrupt('overflow');
      }
    },
  };
}
