import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { startWithRegistryProject } from '../../../src/feature/runs/services/effects/conversations.ts';
import { startWithRegistrySkills } from '../../../src/feature/runs/services/effects/skills/outside-queue.ts';
import type { EffectDependencies } from '../../../src/feature/runs/services/effects/context.ts';
import { group, run, runningAttempt, step } from './helpers.ts';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture() {
  const state = run(1, {
    configText: `swarm:
  specialists:
    coder: { name: Coder, runtime: codex }
    reviewer: { name: Reviewer }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 5, review: { stagnant_rounds: 5 } } }
`,
  });
  step(state);
  const attempt = runningAttempt(state);
  expect(attempt.awaitingExit).toBe(true);
  const key = { run: state.run.id, group: group(state).slug, seq: attempt.seq };
  const apply = vi.fn(async (_state, event) => {
    transition(state, event, 3000);
  });
  const context = {
    stopping: false,
    serial: async <T>(task: () => Promise<T>) => task(),
    apply,
  } as unknown as EffectDependencies['context'];
  function cancelAndRetry() {
    transition(state, { kind: 'cancel', group: key.group }, 2000);
    transition(state, { kind: 'retry', group: key.group }, 2500);
    expect(step(state, 2600)).toEqual([]);
    expect(attempt.awaitingExit).toBe(true);
  }
  function released() {
    expect(attempt.awaitingExit).toBeUndefined();
    expect(apply).toHaveBeenCalledOnce();
    expect(step(state, 3500).some((effect) => effect.kind === 'start_attempt')).toBe(true);
    expect(runningAttempt(state).seq).toBe(attempt.seq + 1);
  }
  return { state, attempt, key, context, cancelAndRetry, released };
}

describe('managed cancellation before a process exists', () => {
  it('releases the barrier after a deferred registry project lookup without spawning', async () => {
    const f = fixture();
    const coder = f.state.run.config.specialists.find((item) => item.slug === 'coder')!;
    coder.mcp = { registry: { connection: 'connection', command: '', args: [], env: {} } };
    const lookup = deferred<null>();
    const begin = vi.fn();
    await startWithRegistryProject(
      {
        context: f.context,
        registryProject: { projectFor: () => lookup.promise },
        timings: { registryProjectMs: 10000 } as EffectDependencies['timings'],
      },
      f.state,
      f.key.group,
      f.key.seq,
      begin,
    );
    f.cancelAndRetry();
    lookup.resolve(null);
    await vi.waitFor(() => expect(f.attempt.awaitingExit).toBeUndefined());
    expect(begin).not.toHaveBeenCalled();
    f.released();
  });

  it.each(['pin', 'materialize', 'pin failure', 'materialize failure'] as const)(
    'releases the barrier after deferred skills %s without spawning',
    async (phase) => {
      const f = fixture();
      const directory = mkdtempSync(join(tmpdir(), 'aip-unstarted-'));
      roots.push(directory);
      const pending = deferred<void>();
      const entered = deferred<null>();
      const begin = vi.fn();
      const fail = vi.fn();
      const pin = { name: 'testing', version: '1', connection: 'connection' };
      const work = startWithRegistrySkills(
        {
          context: f.context,
          registrySkills: {
            pin: async () => {
              if (phase.startsWith('pin')) {
                entered.resolve(null);
                await pending.promise;
              }
              return { pinned: [pin], problems: [] };
            },
            materialize: async () => {
              entered.resolve(null);
              await pending.promise;
              return [];
            },
          },
        },
        f.state,
        f.key,
        {
          kind: 'registry',
          wanted: [{ name: 'testing', text: 'registry:testing' }],
          missing: ['registry:testing'],
        },
        directory,
        begin,
        fail,
      );
      await entered.promise;
      f.cancelAndRetry();
      if (phase.endsWith('failure')) pending.reject(new Error('unreachable'));
      else pending.resolve();
      await work;
      expect(begin).not.toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();
      // Materialization has already recorded pins, but only the completion acknowledges no spawn.
      expect(f.attempt.awaitingExit).toBeUndefined();
      const exitCalls = vi
        .mocked(f.context.apply)
        .mock.calls.filter(([, event]) => event.kind === 'attempt_exited');
      expect(exitCalls).toHaveLength(1);
      expect(step(f.state, 3500).some((effect) => effect.kind === 'start_attempt')).toBe(true);
    },
  );
});
