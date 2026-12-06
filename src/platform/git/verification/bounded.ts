import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

/** Shared budgets cover both passes and tools; contents never accumulate in the snapshot. */
export const verificationInputLimits = {
  fileBytes: 64 * 1024 * 1024,
  totalBytes: 256 * 1024 * 1024,
  metadataBytes: 8 * 1024 * 1024,
  entries: 10_000,
} as const;

export interface VerificationInputBudget {
  bytes: number;
  entries: number;
  check?: (() => void) | undefined;
}

export function verificationInputBudget(): VerificationInputBudget {
  return { bytes: 0, entries: 0 };
}

/** Fixed-size reads also bound allocations if the file grows after stat. */
export async function verificationFileDigest(
  path: string,
  budget: VerificationInputBudget,
): Promise<string> {
  budget.check?.();
  // A pathname may turn into a FIFO or symlink after the caller's lstat.
  // Never block while opening it, and validate the descriptor before reading.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.size > verificationInputLimits.fileBytes ||
      stat.size + budget.bytes > verificationInputLimits.totalBytes
    )
      throw new Error('Verification input limit exceeded');
    const hash = createHash('sha256');
    const chunk = Buffer.alloc(64 * 1024);
    let size = 0;
    for (;;) {
      budget.check?.();
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
      budget.check?.();
      if (bytesRead === 0) break;
      size += bytesRead;
      budget.bytes += bytesRead;
      if (
        size > verificationInputLimits.fileBytes ||
        budget.bytes > verificationInputLimits.totalBytes
      )
        throw new Error('Verification input limit exceeded');
      hash.update(chunk.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    await file.close();
  }
}
