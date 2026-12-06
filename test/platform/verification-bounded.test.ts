import { execFile } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import {
  verificationFileDigest,
  verificationInputBudget,
} from '../../src/platform/git/verification/bounded.ts';

it('bounded snapshot reads reject a FIFO without waiting for a writer and refuse symlinks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aip-bounded-input-'));
  try {
    const fifo = join(directory, 'input.mjs');
    await promisify(execFile)('mkfifo', [fifo]);
    await expect(verificationFileDigest(fifo, verificationInputBudget())).rejects.toThrow();
    const regular = join(directory, 'regular');
    await writeFile(regular, 'export const answer = 42;');
    const link = join(directory, 'link');
    await symlink(regular, link);
    await expect(verificationFileDigest(link, verificationInputBudget())).rejects.toThrow();
    await expect(verificationFileDigest(regular, verificationInputBudget())).resolves.toMatch(
      /^[0-9a-f]{64}$/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 2000);

it('cancels a fingerprint digest between bounded reads, before consuming the whole file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aip-cancel-input-'));
  try {
    const file = join(directory, 'large.mjs');
    await writeFile(file, Buffer.alloc(256 * 1024, 32));
    const budget = verificationInputBudget();
    const controller = new AbortController();
    budget.check = () => {
      if (budget.bytes >= 64 * 1024) controller.abort(new Error('preparation cancelled'));
      controller.signal.throwIfAborted();
    };
    await expect(verificationFileDigest(file, budget)).rejects.toThrow('preparation cancelled');
    expect(budget.bytes).toBe(64 * 1024);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
