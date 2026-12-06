import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VerificationLogsService } from '../../../../src/feature/artifacts/services/verification-logs.ts';
import { VerificationLogStorage } from '../../../../src/feature/artifacts/repositories/verification-log-storage.ts';
import { checkSummary } from '../../../../src/feature/runs/services/verification/check-summary.ts';
import {
  readCheckStatus,
  readCheckOutput,
  type CheckReadDependencies,
} from '../../../../src/feature/runs/services/verification/check-reads.ts';
import { RunEngine } from '../../../../src/feature/runs/services/engine.ts';
import { observation } from './helpers.ts';
import { verificationLogScope } from '../../../../src/feature/runs/services/verification/context.ts';
import { verificationLogDigest } from '../../../../src/feature/runs/services/verification/integrity.ts';

function fixture() {
  const { state, attempt, start, completion } = observation();
  state.verificationReceipts = [{ ...start, completion, status: 'passed' }];
  const request = { token: 'worker', receiptId: start.id };
  // Exercise the production serial queue, but never schedule or apply effects.
  const engine = new RunEngine({} as never);
  const deps: CheckReadDependencies = {
    states: { lookup: () => state } as unknown as CheckReadDependencies['states'],
    engine,
    effects: {
      attemptFor: (token: string) =>
        token === request.token
          ? { run: state.run.id, group: 'group-1', seq: attempt.seq }
          : undefined,
    } as CheckReadDependencies['effects'],
  };
  return { state, attempt, engine, request, deps };
}
const unavailableInputs = () => {
  throw new Error('fingerprint not available');
};

describe('managed status diagnostics', () => {
  it('binds both status and output pages to the completion log digest', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aip-check-binding-'));
    try {
      const { state, request, deps } = fixture();
      const receipt = state.verificationReceipts![0]!;
      const logs = new VerificationLogsService({
        storage: new VerificationLogStorage(directory),
        authorize: () => true,
      });
      deps.logs = logs;
      receipt.logRef = await logs.begin(verificationLogScope(receipt), {
        secrets: [],
        redactionSafe: true,
      });
      await logs.append(receipt.logRef, 'stdout', Buffer.from('verified output'));
      const descriptor = await logs.seal(receipt.logRef);
      receipt.completion!.logRef = receipt.logRef;
      receipt.completion!.logDigest = verificationLogDigest(descriptor);
      const outputRequest = { ...request, stream: 'stdout' as const, offset: 0, limit: 100 };
      expect((await readCheckStatus(deps, request)).outputAvailable).toBe(true);
      expect(
        Buffer.from((await readCheckOutput(deps, outputRequest)).base64, 'base64').toString(),
      ).toBe('verified output');

      receipt.completion!.logDigest = 'different-recorded-digest';
      const page = vi.spyOn(logs, 'page');
      const status = await readCheckStatus(deps, request);
      expect(status.outputAvailable).toBe(false);
      expect(status.losses).toContain('integrity-unavailable');
      await expect(readCheckOutput(deps, outputRequest)).rejects.toThrow(
        'integrity is unavailable',
      );
      expect(page).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('summarizes late redacted errors from both streams without rerunning or reading whole logs', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aip-check-summary-'));
    try {
      const logs = new VerificationLogsService({
        storage: new VerificationLogStorage(directory),
        authorize: () => true,
      });
      const scope = {
        runId: 'run',
        groupId: 'group',
        stepId: 'step',
        unitId: 'unit',
        attemptSeq: 1,
        generation: 1,
        invocationId: 'invocation',
      };
      const logRef = await logs.begin(scope, { secrets: ['private-token'], redactionSafe: true });
      for (const stream of ['stdout', 'stderr'] as const) {
        await logs.append(
          logRef,
          stream,
          Buffer.from('early noise\n'.repeat(300) + `${stream} late failure private-`),
        );
        await logs.append(logRef, stream, Buffer.from('token\n'));
      }
      const descriptor = await logs.seal(logRef);
      const page = vi.spyOn(logs, 'page');
      const summary = await checkSummary(logs, 'worker:worker', descriptor);
      expect(summary).toContain('stdout late failure [REDACTED]');
      expect(summary).toContain('stderr late failure [REDACTED]');
      expect(summary).not.toContain('private-token');
      expect(Buffer.byteLength(summary)).toBeLessThanOrEqual(2048);
      expect(page).toHaveBeenCalledTimes(2);
      for (const [subject, , id, , offset, limit] of page.mock.calls) {
        expect(subject).toBe('worker:worker');
        expect(id).toBe(logRef);
        expect(offset).toBeGreaterThan(2048);
        expect(limit).toBeLessThanOrEqual(1024);
      }
      expect(await checkSummary(logs, 'worker:worker', descriptor)).toEqual(summary);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('does not hold engine.serial while waiting for a competing input lease', async () => {
    const { engine, request, deps } = fixture();
    let unlock!: () => void;
    const heldLease = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    let acquireEntered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      acquireEntered = resolve;
    });
    let status: ReturnType<typeof readCheckStatus> | undefined;
    try {
      const release = vi.fn();
      deps.inputs = {
        async acquire() {
          acquireEntered();
          await heldLease;
          return { options: unavailableInputs, release };
        },
      };
      status = readCheckStatus(deps, request);
      await waiting;
      // A request that already owns the lease must be able to enter serial
      // to persist/release it while status is queued for the same barrier.
      let enteredSerial = false;
      const competitor = engine.serial(async () => {
        enteredSerial = true;
        unlock();
      });
      await vi.waitFor(() => expect(enteredSerial).toBe(true));
      await competitor;
      expect((await status).freshness.status).toBe('unknown');
      expect(release).toHaveBeenCalledOnce();
    } finally {
      unlock();
      await status?.catch(() => undefined);
      await engine.serial(async () => {});
    }
  });

  it('reauthorizes after waiting for inputs and refuses a revoked worker', async () => {
    const { attempt, request, deps } = fixture();
    deps.inputs = {
      async acquire() {
        attempt.status = 'cancelled';
        return { options: unavailableInputs, release() {} };
      },
    };
    await expect(readCheckStatus(deps, request)).rejects.toThrow(/expired.*token/);
  });
});
