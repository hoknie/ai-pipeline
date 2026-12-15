import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunEngine } from '../../../src/feature/runs/services/engine.ts';
import type { RunStates } from '../../../src/feature/runs/services/states.ts';
import { observeAttempt } from '../../../src/feature/runs/services/effects/conversations/observe.ts';
import {
  RunningAgents,
  trackExitObservation,
} from '../../../src/feature/runs/services/effects/running.ts';
import type { AttemptParts } from '../../../src/feature/runs/services/effects/attempts.ts';
import type {
  EffectDependencies,
  Prepared,
} from '../../../src/feature/runs/services/effects/context.ts';
import type { ProcessExit } from '../../../src/feature/agents/services/index.ts';
import { openStorage } from '../storage.ts';
import { fixture, proof, timeout } from './unit/continuation-fixture.ts';

function shutdownFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'aip-shutdown-save-'));
  const path = join(directory, 'state.db');
  let store = openStorage(path);
  const f = fixture();
  timeout(f.state);
  proof(f.state);
  store.runs.saveRun(f.state);
  store.database.exec(`CREATE TRIGGER fail_terminal BEFORE INSERT ON runs
    BEGIN SELECT RAISE(ABORT, 'terminal save unavailable'); END`);
  const write = vi.fn((state: typeof f.state) => store.runs.saveRun(state));
  const publish = vi.fn();
  const perform = vi.fn();
  const running = new RunningAgents();
  const engine = new RunEngine({
    states: { all: () => [f.state], write } as unknown as RunStates,
    now: () => 5003,
    wakeMarginMs: 0,
    queue: { runChanged() {}, wakeMoments: () => [] } as never,
    observe: { request() {} },
    notify: { runChanged() {} },
    publish: { runSaved: publish, waitsChanged() {} } as never,
    network: () => ({ up: true }) as never,
  });
  engine.attach({ perform, busy: () => running.busy(), stopAll: () => running.stopAll() });
  engine.halt();
  const parts = {
    running,
    usage: { drop: vi.fn() },
    actions: { discardChanges: vi.fn() },
    outside: { finish: vi.fn().mockResolvedValue([]) },
  } as unknown as AttemptParts;
  const deps = {
    context: engine,
    timings: { usageIntervalMs: 100 },
    queue: { onLimitOf: () => 'wait' },
    agentExit: { agentGone: vi.fn() },
  } as unknown as EffectDependencies;
  const exit: ProcessExit = {
    code: null,
    signal: 'SIGTERM',
    spawnError: null,
    started: true,
    treeExited: true,
    writerElapsedMs: 2000,
    outcome: {
      sessionId: 'session-1',
      usage: { inputTokens: 321, outputTokens: 45 },
      error: null,
      denials: [],
      reply: 'last reply',
    },
  };
  const key = { run: f.state.run.id, group: f.group.slug, seq: f.attempt.seq };
  const release = vi.fn();
  observeAttempt(
    deps,
    parts,
    { ...f, key, runtime: {} } as unknown as Prepared,
    { pid: undefined, exited: Promise.resolve(exit), stop() {} },
    setTimeout(() => {}, 10000),
    release,
  );
  return {
    ...f,
    engine,
    write,
    publish,
    perform,
    release,
    recoverWrites: () => store.database.exec('DROP TRIGGER fail_terminal'),
    reopen: () => {
      store.database.close();
      store = openStorage(path);
      return store.runs.loadRun(f.state.run.id)!;
    },
    close: () => {
      store.database.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('terminal save failures during shutdown', () => {
  it('retries a transient SQLite failure and drains only after the terminal fact is durable', async () => {
    vi.useFakeTimers();
    const f = shutdownFixture();
    try {
      const drained = vi.fn();
      const drain = f.engine.drain().then(drained);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.write).toHaveBeenCalledTimes(1);
      expect(f.publish).not.toHaveBeenCalled();
      expect(drained).not.toHaveBeenCalled();
      f.recoverWrites();
      await vi.advanceTimersByTimeAsync(100);
      await drain;
      expect(f.write).toHaveBeenCalledTimes(2);
      expect(f.publish).toHaveBeenCalledOnce();
      expect(f.release).toHaveBeenCalledOnce();
      expect(f.perform).toHaveBeenCalledTimes(1);
      expect(f.perform).toHaveBeenCalledWith(f.state, []);
      const restored = f.reopen().groups[0]!;
      expect(restored.attempts.at(-1)?.usage).toEqual({ inputTokens: 321, outputTokens: 45 });
      expect(restored.singleUnit?.admissions[0]).toMatchObject({
        runtimeExited: true,
        finalTokens: 366,
      });
      expect(restored.singleUnit?.spentMs).toBe(2000);
      expect(restored.attempts).toHaveLength(f.group.attempts.length);
    } finally {
      f.close();
    }
  });

  it('rejects drain after bounded permanent failures without persisting or spawning a successor', async () => {
    vi.useFakeTimers();
    const f = shutdownFixture();
    try {
      const drain = expect(f.engine.drain()).rejects.toMatchObject({
        errors: [expect.objectContaining({ message: 'terminal save unavailable' })],
      });
      await vi.advanceTimersByTimeAsync(300);
      await drain;
      expect(f.write).toHaveBeenCalledTimes(3);
      expect(f.publish).not.toHaveBeenCalled();
      expect(f.perform).not.toHaveBeenCalled();
      expect(f.release).toHaveBeenCalledOnce();
      await f.engine.schedule();
      expect(f.write).toHaveBeenCalledTimes(3);
      const restored = f.reopen().groups[0]!;
      expect(restored.singleUnit?.admissions[0]?.runtimeExited).not.toBe(true);
      expect(restored.attempts.at(-1)?.usage).toBeNull();
      expect(restored.attempts).toHaveLength(f.group.attempts.length);
    } finally {
      f.close();
    }
  });

  it('retains an already rejected observation for a later drain', async () => {
    const running = new RunningAgents();
    const error = new Error('terminal save failed before drain');
    trackExitObservation(running, Promise.reject(error));
    await Promise.resolve();
    await expect(running.stopAll()).rejects.toMatchObject({ errors: [error] });
  });
});
