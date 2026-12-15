import { describe, expect, it, vi } from 'vitest';
import { observeAttempt } from '../../../../src/feature/runs/services/effects/conversations/observe.ts';
import type {
  Prepared,
  EffectDependencies,
} from '../../../../src/feature/runs/services/effects/context.ts';
import type { AttemptParts } from '../../../../src/feature/runs/services/effects/attempts.ts';
import { RunningAgents } from '../../../../src/feature/runs/services/effects/running.ts';
import { dispatch, transition } from '../../../../src/feature/runs/machine/index.ts';
import { cliExit, fixture, proof, timeout } from './continuation-fixture.ts';
import { config } from '../helpers.ts';
import { CONFIG } from '../review/helpers.ts';

describe('same-admission conversation conflict fencing', () => {
  it.each(['cli-first', 'tree-first'] as const)(
    'production terminal observation retains A→timeout→B: %s',
    async (order) => {
      const f = fixture();
      timeout(f.state);
      if (order === 'tree-first') proof(f.state);
      const running = new RunningAgents();
      const parts = {
        running,
        usage: { drop: vi.fn() },
        outside: { finish: vi.fn(async () => []) },
      } as unknown as AttemptParts;
      const deps = {
        context: {
          stopping: true,
          serial: (work: () => Promise<void>) => work(),
          apply: async (_state: unknown, event: Parameters<typeof transition>[1]) => {
            transition(f.state, event, 5003);
          },
        },
        agentExit: { agentGone: vi.fn() },
      } as unknown as EffectDependencies;
      const timer = setTimeout(() => {}, 10000);
      try {
        observeAttempt(
          deps,
          parts,
          {
            ...f,
            key: { run: f.state.run.id, group: f.group.slug, seq: f.attempt.seq },
            runtime: {},
          } as unknown as Prepared,
          {
            pid: undefined,
            stop() {},
            exited: Promise.resolve({
              code: 0,
              signal: null,
              spawnError: null,
              started: true,
              treeExited: false,
              writerElapsedMs: 2000,
              outcome: {
                sessionId: 'B',
                usage: { inputTokens: 100, outputTokens: 0 },
                error: null,
                denials: [],
              },
            }),
          },
          timer,
          () => {},
        );
        await running.stopAll();
        if (order === 'cli-first') proof(f.state, 5004);
        expect(f.group.singleUnit!.admissions[0]!.sessionMismatch).toBe(true);
        expect(f.group.singleUnit!.continuation?.stopReason).toBe('session_mismatch');
        expect(f.attempt.reason).toMatchObject({ kind: 'timeout' });
        expect(dispatch([f.state], 5005)).toEqual([]);
        expect(f.group.singleUnit!.admissions).toHaveLength(1);
      } finally {
        clearTimeout(timer);
      }
    },
  );
  it.each(['cli-first', 'tree-first'] as const)(
    'records A→timeout→B without reviving reporting: %s',
    (order) => {
      const { state, group, attempt } = fixture();
      timeout(state);
      const reason = structuredClone(attempt.reason);
      if (order === 'cli-first') cliExit(state);
      else proof(state);
      transition(
        state,
        { kind: 'attempt_session', group: group.slug, seq: attempt.seq, sessionId: 'B' },
        5003,
      );
      expect(group.singleUnit!.admissions[0]).toMatchObject({
        revoked: true,
        sessionMismatch: true,
        observedSessionId: 'session-1',
      });
      expect(attempt.sessionId).toBe('session-1');
      expect(attempt.reason).toEqual(reason);
      expect(() =>
        transition(
          state,
          {
            kind: 'report',
            group: group.slug,
            seq: attempt.seq,
            report: { verdict: 'done', summary: 'late', feedback: null },
          },
          5004,
        ),
      ).toThrow();
      if (order === 'cli-first') proof(state, 5005);
      else cliExit(state, 100, 5005);
      expect(dispatch([state], 5006)).toEqual([]);
      expect(group.singleUnit!.continuation?.stopReason).toBe('session_mismatch');
      expect(group.singleUnit!.continuation?.intentSeq).toBeUndefined();
      expect(group.singleUnit!.admissions).toHaveLength(1);
      expect(group.status).toBe('needs_human');
    },
  );

  it.each(['cli-first', 'tree-first'] as const)(
    'a fresh A→B admission cannot fail over through its runtime chain: %s',
    (order) => {
      const { state, group, attempt } = fixture();
      state.run.config = config(
        CONFIG.replace(
          'runtime: opencode, model: anthropic/sonnet',
          'runtime_chain: fallback',
        ).replace(
          '  specialists:',
          '  chains:\n    fallback:\n      name: Fallback\n      mode: on_error\n      runtimes:\n        - { runtime: opencode, model: anthropic/sonnet }\n        - { runtime: claude, model: sonnet }\n  specialists:',
        ),
      );
      attempt.chainIndex = 0;
      expect(attempt.resumeSession).toBeNull();
      transition(
        state,
        { kind: 'attempt_session', group: group.slug, seq: attempt.seq, sessionId: 'B' },
        4000,
      );
      expect(group.singleUnit!.continuation?.stopReason).toBe('session_mismatch');
      expect(group.status).toBe('needs_human');
      if (order === 'tree-first') proof(state, 4001);
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: group.slug,
          seq: attempt.seq,
          exit: {
            sessionId: 'B',
            usage: { inputTokens: 100, outputTokens: 0 },
            failure: { kind: 'spawn', message: 'conflicting conversation identities' },
            outsideChanges: [],
            writerElapsedMs: 1000,
          },
        },
        4002,
      );
      if (order === 'cli-first') proof(state, 4003);
      expect(dispatch([state], 4004)).toEqual([]);
      expect(group.singleUnit!.continuation?.stopReason).toBe('session_mismatch');
      expect(group.singleUnit!.admissions).toHaveLength(1);
      expect(group.status).toBe('needs_human');
    },
  );
});
