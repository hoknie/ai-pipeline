import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { reconcileSyntaxOwner } from '../../src/app/verification/syntax-recovery.ts';
import { syntaxOwner, writeSyntaxJournal } from '../../src/app/verification/syntax-owner.ts';
import { randomUUID } from 'node:crypto';

describe('production syntax owner recovery', () => {
  it('settles a reserve-before-register crash without a journal or process', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aip-syntax-'));
    try {
      await reconcileSyntaxOwner(join(dir, 'absent.json'), join(dir, 'absent.sock'), 'receipt');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('never treats corrupt or foreign ownership as proof of no start', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aip-syntax-'));
    const journal = join(dir, 'owner.json');
    try {
      await writeFile(journal, 'invalid');
      await expect(reconcileSyntaxOwner(journal, join(dir, 's'), 'receipt')).rejects.toThrow(
        'physical ownership is unknown',
      );
      await writeSyntaxJournal(journal, 'other-receipt', randomUUID(), 'dead');
      await expect(reconcileSyntaxOwner(journal, join(dir, 's'), 'receipt')).rejects.toThrow(
        'physical ownership is unknown',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('authenticates a live registered owner and waits for its cleanup, idempotently', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aip-syntax-'));
    const journal = join(dir, 'owner.json');
    const socket = join(dir, 's');
    const identity = randomUUID();
    const source = Buffer.from('export const answer = 42;');
    await writeSyntaxJournal(journal, 'receipt', identity, 'registered');
    const owner = syntaxOwner(journal, socket, 'receipt', source, identity);
    try {
      await owner.ready;
      await reconcileSyntaxOwner(journal, socket, 'receipt');
      await owner.stop(); // Confirm physical ChildProcess exit as well as worker cleanup.
      await owner.lease.release();
      expect(source.every((byte) => byte === 0)).toBe(true);
      await reconcileSyntaxOwner(journal, socket, 'receipt');
    } finally {
      await owner.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
