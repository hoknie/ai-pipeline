import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunEngine } from '../../../src/feature/runs/services/engine.ts';
import type { RunStates } from '../../../src/feature/runs/services/states.ts';
import { observeAttempt } from '../../../src/feature/runs/services/effects/conversations/observe.ts';
import type { AttemptParts } from '../../../src/feature/runs/services/effects/attempts.ts';
import type {
  EffectDependencies,
  Prepared,
} from '../../../src/feature/runs/services/effects/context.ts';
import type { ProcessExit } from '../../../src/feature/agents/services/index.ts';
import { createRun, singleUnitScope } from '../../../src/feature/runs/types/index.ts';
import { dispatch, transition, type Effect } from '../../../src/feature/runs/machine/index.ts';
import { config, finish } from './helpers.ts';
import { CONFIG } from './review/helpers.ts';

function fixture() {
  const state = createRun({
    id: 'terminal0001',
    number: 1,
    repository: mkdtempSync(join(tmpdir(), 'aip-terminal-')),
    pipeline: 'feature',
    config: config(CONFIG),
    baseCommit: 'abc',
    dirtyWarning: false,
    now: 1000,
    split: false,
    groups: [{ title: 'Group', task: 'implement' }],
    singleUnit: {
      v: 1,
      stepId: 'code',
      unitId: 'parser',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
      budgetMs: 10000,
    },
  });
  dispatch([state], 1000);
  finish(state, 'done', { slug: state.groups[0]!.slug });
  dispatch([state], 1000);
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  const scope = singleUnitScope(state, group, attempt)!;
  transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
  transition(
    state,
    {
      kind: 'report',
      group: group.slug,
      seq: attempt.seq,
      report: {
        verdict: 'done',
        summary: 'ready',
        feedback: null,
        implementation: {
          files: ['lib.ts'],
          resolutions: [],
          checks: [{ command: 'npm run check', result: 'passed', evidence: 'fixture' }],
        },
      },
    },
    1200,
  );
  const effects: Effect[] = [];
  const write = vi.fn();
  const publish = vi.fn();
  const wake = vi.fn(() => []);
  const engine = new RunEngine({
    states: { all: () => [state], write } as unknown as RunStates,
    now: () => 4000,
    wakeMarginMs: 0,
    queue: { runChanged() {}, wakeMoments: wake } as never,
    publish: { runSaved: publish } as never,
    observe: { request() {} } as never,
    notify: { runChanged() {} },
    network: () => ({ up: true }) as never,
  });
  engine.attach({
    perform: async (_state, items) => {
      effects.push(...items);
    },
    busy: () => false,
    stopAll: async () => {},
  });
  return { state, group, attempt, scope, engine, effects, write, publish, wake };
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('durable single-unit terminal delivery', () => {
  it.each(['before-exit', 'before-serial'] as const)(
    'persists final exit and usage when shutdown starts %s without admitting work',
    async (when) => {
      vi.useFakeTimers();
      const f = fixture();
      const key = { run: f.state.run.id, group: f.group.slug, seq: f.attempt.seq };
      const parts = {
        running: { remove: vi.fn() },
        usage: { drop: vi.fn() },
        actions: { discardChanges: vi.fn() },
        outside: { finish: vi.fn().mockResolvedValue([]) },
      } as unknown as AttemptParts;
      const checkNow = vi.fn();
      const context = {
        get stopping() {
          return f.engine.stopping;
        },
        apply: f.engine.apply.bind(f.engine),
        serial: (work: () => Promise<void>) => {
          f.engine.halt();
          return f.engine.serial(work);
        },
      };
      const deps = {
        context,
        timings: { usageIntervalMs: 100 },
        network: { checkNow },
        queue: { onLimitOf: () => 'wait' },
        agentExit: { agentGone: vi.fn() },
      } as unknown as EffectDependencies;
      const exit: ProcessExit = {
        code: null,
        signal: 'SIGTERM',
        spawnError: null,
        started: true,
        treeExited: false,
        writerElapsedMs: 2500,
        outcome: {
          sessionId: 'shutdown-session',
          usage: { inputTokens: 321, outputTokens: 45 },
          error: null,
          denials: [],
        },
      };
      if (when === 'before-exit') f.engine.halt();
      const release = vi.fn();
      observeAttempt(
        deps,
        parts,
        { ...f, key, runtime: {} } as unknown as Prepared,
        { pid: 123, exited: Promise.resolve(exit), stop() {} },
        setTimeout(() => {}, 10000),
        release,
      );
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(f.group.singleUnit!.admissions[0]!.pendingExit).toMatchObject({
          sessionId: 'shutdown-session',
          usage: { inputTokens: 321, outputTokens: 45 },
        });
        expect(f.group.singleUnit!.spentMs).toBe(2500);
        expect(f.write).toHaveBeenCalled();
        expect(f.group.singleUnit!.admissions).toHaveLength(1);
        expect(f.effects.some((effect) => effect.kind === 'start_attempt')).toBe(false);
        expect(checkNow).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledOnce();
      } finally {
        f.engine.halt();
      }
    },
  );

  it('redelivers the original CLI outcome and watermark after the first write fails', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const key = { run: f.state.run.id, group: f.group.slug, seq: f.attempt.seq };
    const parts = {
      running: { remove: vi.fn() },
      usage: { drop: vi.fn() },
      actions: { discardChanges: vi.fn() },
      outside: { finish: vi.fn().mockResolvedValue([]), forget: vi.fn() },
    } as unknown as AttemptParts;
    const deps = {
      context: f.engine,
      timings: { usageIntervalMs: 100 },
      queue: { onLimitOf: () => 'wait' },
      agentExit: { agentGone: vi.fn() },
    } as unknown as EffectDependencies;
    const exit: ProcessExit = {
      code: 0,
      signal: null,
      spawnError: null,
      started: true,
      treeExited: false,
      writerElapsedMs: 2500,
      outcome: { sessionId: 'cli-session', usage: null, error: null, denials: [], reply: 'reply' },
    };
    const release = vi.fn();
    f.write.mockImplementationOnce(() => {
      throw new Error('first exit write failed');
    });
    observeAttempt(
      deps,
      parts,
      { ...f, key, runtime: {} } as unknown as Prepared,
      { pid: 123, exited: Promise.resolve(exit), stop() {} },
      setTimeout(() => {}, 10000),
      release,
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(f.group.singleUnit!.admissions[0]!.pendingExit).toBeUndefined();
      expect(f.attempt.status).toBe('running');
      await vi.advanceTimersByTimeAsync(100);
      expect(f.group.singleUnit!.admissions[0]!.pendingExit).toMatchObject({
        sessionId: 'cli-session',
        reply: 'reply',
      });
      expect(f.group.singleUnit!.spentMs).toBe(2500);
      await f.engine.apply(f.state, {
        kind: 'unit_writer_exited',
        scope: f.scope,
        elapsedMs: 2500,
      });
      expect(f.attempt.status).toBe('finished');
      expect(f.attempt.sessionId).toBe('cli-session');
      expect(f.effects.filter((effect) => effect.kind === 'commit')).toHaveLength(1);
      expect(release).toHaveBeenCalledOnce();
    } finally {
      f.engine.halt();
    }
  });

  it('delivers one handoff and wakes scheduling even if the saved-state subscriber throws', async () => {
    const f = fixture();
    const event = {
      kind: 'attempt_exited' as const,
      group: f.group.slug,
      seq: f.attempt.seq,
      exit: {
        writerTreeExited: true,
        writerElapsedMs: 2500,
        sessionId: null,
        usage: null,
        failure: null,
        outsideChanges: [],
      },
    };
    f.publish.mockImplementation(() => {
      throw new Error('subscriber failed');
    });
    try {
      await f.engine.apply(f.state, event);
      await f.engine.apply(f.state, event);
      expect(f.attempt.status).toBe('finished');
      expect(f.effects.filter((effect) => effect.kind === 'commit')).toHaveLength(1);
      expect(f.wake).toHaveBeenCalled();
      expect(f.group.singleUnit!.spentMs).toBe(2500);
    } finally {
      f.engine.halt();
    }
  });
});
