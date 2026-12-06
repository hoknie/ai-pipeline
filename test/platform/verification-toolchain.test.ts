import { createHash } from 'node:crypto';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  verificationExecutableDigest,
  verificationExecutableLimit,
} from '../../src/platform/git/verification/toolchain.ts';
import {
  verificationFileDigest,
  verificationInputBudget,
} from '../../src/platform/git/verification/bounded.ts';

it('streams larger toolchains without expanding source-file limits and refuses oversized executables', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aip-toolchain-'));
  const path = join(directory, 'node');
  const file = await open(path, 'wx');
  try {
    const size = 65 * 1024 * 1024;
    await file.truncate(size);
    const expected = createHash('sha256');
    const chunk = Buffer.alloc(64 * 1024);
    for (let count = 0; count < size / chunk.length; count++) expected.update(chunk);
    expect(await verificationExecutableDigest(path)).toBe(expected.digest('hex'));
    await expect(verificationFileDigest(path, verificationInputBudget())).rejects.toThrow('limit');
    await file.truncate(verificationExecutableLimit + 1);
    await expect(verificationExecutableDigest(path)).rejects.toThrow('limit');
  } finally {
    await file.close();
    await rm(directory, { recursive: true, force: true });
  }
});
