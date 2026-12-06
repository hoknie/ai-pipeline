import type { VerificationLogsPort } from '../../ports/verification/logs.ts';
import type { VerificationLogDescriptor } from '../../types/verification/logs.ts';

/** Bounded tails of both saved streams: late failures must not hide behind a warning. */
export async function checkSummary(
  logs: VerificationLogsPort,
  subject: string,
  descriptor: VerificationLogDescriptor,
): Promise<string> {
  const streams = (['stdout', 'stderr'] as const).filter(
    (stream) => descriptor.streams[stream].storedBytes > 0,
  );
  const limit = streams.length === 2 ? 1000 : 2048;
  const parts: string[] = [];
  for (const stream of streams) {
    const size = descriptor.streams[stream].storedBytes;
    const page = await logs.page(
      subject,
      descriptor.scope,
      descriptor.logRef,
      stream,
      Math.max(0, size - limit),
      limit,
    );
    const text = Buffer.from(page.base64, 'base64').toString('utf8');
    parts.push(streams.length === 2 ? `${stream}:\n${text}` : text);
  }
  return parts.join('\n');
}
