import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

/** Executables have their own bound: Node distributions can exceed the source-file
 * cap. Each observation still streams at most 256 MiB; source budgets are unchanged. */
export const verificationExecutableLimit = 256 * 1024 * 1024;

export async function verificationExecutableDigest(path: string): Promise<string> {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > verificationExecutableLimit)
      throw new Error('Verification executable limit exceeded');
    const hash = createHash('sha256');
    const chunk = Buffer.alloc(64 * 1024);
    let size = 0;
    for (;;) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > verificationExecutableLimit)
        throw new Error('Verification executable limit exceeded');
      hash.update(chunk.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    await file.close();
  }
}
