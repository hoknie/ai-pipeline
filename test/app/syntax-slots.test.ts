import { access, mkdir, mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SyntaxSlots } from '../../src/app/verification/syntax-slots.ts';
import type {
  Attempt,
  Group,
  RunState,
  VerificationInputOptions,
  VerificationReceiptV1,
} from '../../src/feature/runs/types/index.ts';

describe('syntax ownership and witness lifetimes', () => {
  it.each(['write', 'rename'] as const)(
    'retries durable death and releases ownership after a transient journal %s failure',
    async (failure) => {
      const directory = await mkdtemp(join(tmpdir(), 'aip-slots-'));
      const slots = new SyntaxSlots();
      const receipt = { id: 'r' } as VerificationReceiptV1;
      const source = Buffer.from('export const answer = 42;');
      const capture = { source, options: {} as VerificationInputOptions };
      const journal = join(directory, 'owner.json');
      const socket = join(directory, 's');
      const lease = await slots.register(
        receipt,
        capture,
        journal,
        socket,
        new AbortController().signal,
      );
      const { owner } = JSON.parse(await readFile(journal, 'utf8')) as { owner: string };
      const obstruction = failure === 'write' ? `${journal}.${owner}.daemon` : journal;
      try {
        if (failure === 'rename') await unlink(journal);
        await mkdir(obstruction);
        await expect(
          lease.start({
            signal: new AbortController().signal,
            fence: async () => {},
            output: async () => {},
          }),
        ).rejects.toThrow();
        // The owner really exits, but persisting its death still fails closed.
        await expect(lease.stop('cancelled')).rejects.toThrow();
        await expect(access(socket)).rejects.toMatchObject({ code: 'ENOENT' });
        await rm(obstruction, { recursive: true });
        await slots.reconcile(receipt, journal, socket);
        expect(JSON.parse(await readFile(journal, 'utf8'))).toMatchObject({ phase: 'dead' });
        expect(source.every((byte) => byte === 0)).toBe(true);
        expect(capture.source.length).toBe(0);
        const retained = (slots as unknown as { slots: Map<string, unknown> }).slots;
        expect(retained.size).toBe(0);
      } finally {
        await rm(obstruction, { recursive: true, force: true });
        await lease.stop('cancelled');
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it.each(['release-first', 'retire-first'] as const)(
    'drops process/source after cleanup and witness at attempt end (%s)',
    async (order) => {
      const directory = await mkdtemp(join(tmpdir(), 'aip-slots-'));
      const slots = new SyntaxSlots();
      const receipt = {
        id: 'r',
        runId: 'run',
        groupId: 'g',
        attemptSeq: 1,
        generation: null,
      } as VerificationReceiptV1;
      const attempt = { seq: 1, generation: null, status: 'running' } as Attempt;
      const group = { slug: 'g', status: 'running', attempts: [attempt] } as Group;
      const state = { run: { id: 'run' }, groups: [group] } as unknown as RunState;
      const source = Buffer.from('export const answer = 42;');
      const capture = {
        source,
        options: { snapshotWitness: { id: 'witness' } } as VerificationInputOptions,
      };
      const lease = await slots.register(
        receipt,
        capture,
        join(directory, 'owner.json'),
        join(directory, 's'),
        new AbortController().signal,
      );
      try {
        await lease.stop('cancelled');
        const retire = () => {
          attempt.status = 'finished';
          slots.changed(state);
        };
        if (order === 'retire-first') retire();
        await lease.release();
        expect(source.every((byte) => byte === 0)).toBe(true);
        expect(capture.source.length).toBe(0);
        if (order === 'release-first') {
          const inputs = await slots.inputs.acquire(state, group, attempt);
          expect(inputs.options(receipt).snapshotWitness?.id).toBe('witness');
          // A saved agent exit is not the end of the commit barrier's witness lifetime.
          attempt.status = 'finished';
          attempt.report = {
            verdict: 'done',
            summary: 'done',
            feedback: null,
            handoff: 'committing',
          };
          slots.changed(state);
          expect(inputs.options(receipt).snapshotWitness?.id).toBe('witness');
          attempt.report.handoff = 'accepted';
          retire();
        }
        const inputs = await slots.inputs.acquire(state, group, attempt);
        expect(() => inputs.options(receipt)).toThrow('snapshot is unavailable');
        const retained = (slots as unknown as { slots: Map<string, unknown> }).slots;
        expect(retained.size).toBe(0);
      } finally {
        await lease.stop('cancelled');
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});
