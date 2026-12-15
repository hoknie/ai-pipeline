import { describe, expect, it, vi } from 'vitest';
import { controlledLaunch } from './implementation-supervisor.ts';
import { settle, until } from './harness.ts';
import {
  codeCalls,
  continuationFixture,
  expire,
  writerFor,
} from './implementation-continuation-helpers.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

describe('CLI session conflicts reach the owning machine', () => {
  it('drains factual shutdown exit and final usage to disk before reopening the daemon', async () => {
    const f = await continuationFixture();
    try {
      const { runId } = await f.start();
      f.advance(1000);
      // The shutdown stop, not the test, makes the fake CLI exit. Whole-tree proof
      // remains withheld, so restart must retain the barrier and the factual outcome.
      writerFor(f.h, 0).allowExit();
      await f.h.restart();
      await settle(f.h);
      const reopened = f.h.running.application.services.runs.states.get(runId).groups[0]!;
      expect(reopened.singleUnit!.admissions[0]).toMatchObject({
        runtimeExited: true,
        exited: false,
        pendingExit: { sessionId: 'session-1', usage: { inputTokens: 100, outputTokens: 20 } },
      });
      expect(reopened.singleUnit!.spentMs).toBe(1000);
      expect(reopened.singleUnit!.admissions).toHaveLength(1);
      expect(codeCalls(f.h)).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 30_000);

  it('retains an A→B→A conflict instead of silently blessing the first or last ID', async () => {
    const f = await continuationFixture();
    try {
      f.h.script({
        plan: [{}],
        code: [
          {
            sessionIds: ['session-1', 'session-1', 'foreign-session', 'session-1'],
            usage: [{ input: 100, output: 20 }],
            waitFor: f.h.gate('never'),
            noReport: true,
          },
        ],
      });
      const { group, attempt, runId } = await f.start();
      await until(
        'conflicting identity saved before CLI exit',
        () => group.singleUnit!.admissions[0]!.sessionMismatch === true,
      );
      expect(attempt.sessionId).toBe('session-1');
      expect(group.singleUnit!.admissions[0]!.observedSessionId).toBe('session-1');
      f.advance(1000);
      await expire(f.h, runId, attempt.seq);
      writerFor(f.h, 0).allowExit();
      await until(
        'conflicting CLI exit is saved without releasing the tree fence',
        () => !!group.singleUnit!.admissions[0]!.pendingExit,
      );
      expect(codeCalls(f.h)).toHaveLength(1);
      await writerFor(f.h, 0).proveExit();
      await until(
        'conflicting writer physically retired',
        () => group.singleUnit!.admissions[0]!.exited,
      );
      expect(attempt.reason).toMatchObject({ kind: 'timeout' });
      await settle(f.h);
      expect(codeCalls(f.h)).toHaveLength(1);
      expect(group.singleUnit!.admissions).toHaveLength(1);
      expect(group.singleUnit!.continuation?.intentSeq).toBeUndefined();
      await f.h.restart();
      await settle(f.h);
      expect(codeCalls(f.h)).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 30_000);
});
