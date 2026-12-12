import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchWriter } from '../../../src/feature/runs/services/effects/unit/runtime.ts';
import type {
  EffectDependencies,
  Prepared,
} from '../../../src/feature/runs/services/effects/context.ts';
import type { ProcessExit, SupervisedProcess } from '../../../src/feature/agents/services/index.ts';
import { createRun } from '../../../src/feature/runs/types/index.ts';
import { dispatch } from '../../../src/feature/runs/machine/index.ts';
import { CONFIG } from './review/helpers.ts';
import { config, finish } from './helpers.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const state = createRun({
    id: 'unit00000001',
    repository: '/repo',
    pipeline: 'feature',
    number: 1,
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
  const prepared = { state, group, attempt: group.attempts.at(-1)! } as Prepared;
  const apply = vi.fn().mockResolvedValue(undefined);
  const deps = {
    now: () => Date.now(),
    timings: { usageIntervalMs: 100 },
    context: { stopping: false, serial: (work: () => unknown) => work(), apply },
  } as unknown as EffectDependencies;
  const started = deferred<boolean>();
  const exited = deferred<ProcessExit>();
  const treeExited = deferred<void>();
  const process = {
    pid: 123,
    started: started.promise,
    exited: exited.promise,
    treeExited: treeExited.promise,
    stop() {},
  } satisfies SupervisedProcess;
  watchWriter(deps, prepared, process, 1000);
  return { apply, started, exited, treeExited };
}

const exit = (started: boolean): ProcessExit => ({
  started,
  treeExited: false,
  code: 0,
  signal: null,
  spawnError: started ? null : 'ENOENT',
  outcome: { sessionId: null, usage: null, error: null, denials: [] },
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('confirmed writer intervals', () => {
  it('charges neither preparation nor failed spawn', async () => {
    const f = fixture();
    await vi.advanceTimersByTimeAsync(500);
    expect(f.apply).not.toHaveBeenCalled();
    f.started.resolve(false);
    const outcome = exit(false);
    f.exited.resolve(outcome);
    await vi.advanceTimersByTimeAsync(100);
    expect(outcome.writerElapsedMs).toBe(0);
    expect(f.apply).not.toHaveBeenCalled();
  });

  it('freezes work at uncertain CLI exit while retaining the fence and retrying proof', async () => {
    const f = fixture();
    await vi.advanceTimersByTimeAsync(500);
    f.started.resolve(true);
    await vi.advanceTimersByTimeAsync(450);
    const beforeExit = f.apply.mock.calls.length;
    f.apply.mockRejectedValueOnce(new Error('save failed'));
    const outcome = exit(true);
    f.exited.resolve(outcome);
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome.writerElapsedMs).toBe(450);
    expect(f.apply).toHaveBeenCalledTimes(beforeExit + 1);
    await vi.advanceTimersByTimeAsync(300);
    expect(f.apply).toHaveBeenCalledTimes(beforeExit + 2);
    expect(f.apply.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'unit_elapsed', elapsedMs: 450 });
    expect(f.apply.mock.calls.some((call) => call[1].kind === 'unit_writer_exited')).toBe(false);
    const savedCalls = f.apply.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.apply).toHaveBeenCalledTimes(savedCalls);
    f.apply.mockRejectedValueOnce(new Error('final save failed'));
    f.treeExited.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.apply).toHaveBeenCalledTimes(savedCalls + 1);
    await vi.advanceTimersByTimeAsync(100);
    expect(f.apply).toHaveBeenCalledTimes(savedCalls + 2);
    expect(f.apply.mock.calls.at(-1)?.[1]).toMatchObject({
      kind: 'unit_writer_exited',
      elapsedMs: 450,
    });
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.apply).toHaveBeenCalledTimes(savedCalls + 2);
  });
});
