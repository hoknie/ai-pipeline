import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { RunEngine } from '../../../src/feature/runs/services/engine.ts';
import type { Effect } from '../../../src/feature/runs/machine/index.ts';
import type { RunState } from '../../../src/feature/runs/types/index.ts';
import type { RunStates } from '../../../src/feature/runs/services/states.ts';
import { openStorage } from '../storage.ts';
import { cliExit, fixture, proof, timeout } from './unit/continuation-fixture.ts';

it('starts a durably admitted run even when saving the next run fails', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-scheduler-partial-'));
  const path = join(directory, 'state.db');
  const starts = join(directory, 'starts');
  let store = openStorage(path);
  const a = fixture();
  const b = fixture();
  b.state.run.id = 'run000000002';
  const all = [a.state, b.state];
  for (const state of all) {
    timeout(state);
    cliExit(state);
    proof(state);
    store.runs.saveRun(state);
  }
  const beforeB = structuredClone(b.state);
  // Hydration fills optional legacy defaults; compare the scheduling contract.
  const scheduled = (state: RunState) =>
    state.groups.map(({ status, pending, singleUnit, attempts }) => ({
      status,
      pending,
      singleUnit,
      attempts: attempts.map(({ seq, status, stepId, startedAt }) => ({
        seq,
        status,
        stepId,
        startedAt,
      })),
    }));
  // A commits first; B's transaction fails after its run row was written.
  store.database.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON groups
    WHEN NEW.run_id = 'run000000002'
    BEGIN SELECT RAISE(ABORT, 'second run unavailable'); END`);
  const perform = vi.fn(async (state: RunState, effects: Effect[]) => {
    for (const effect of effects) {
      expect(effect.kind).toBe('start_attempt');
      // A real, bounded fake runtime process records every physical launch.
      execFileSync(process.execPath, [
        '-e',
        'require("node:fs").appendFileSync(process.argv[1], process.argv[2] + "\\n")',
        starts,
        state.run.id,
      ]);
    }
  });
  const engine = new RunEngine({
    states: {
      all: () => all,
      write: (state: RunState) => store.runs.saveRun(state),
    } as unknown as RunStates,
    now: () => 6000,
    wakeMarginMs: 0,
    queue: { wakeMoments: () => [], runChanged() {} } as never,
    observe: { request() {} },
    notify: { runChanged() {} },
    publish: { runSaved() {}, waitsChanged() {} } as never,
    network: () => ({ up: true }) as never,
  });
  engine.attach({ perform, busy: () => false, stopAll: async () => {} });
  try {
    await expect(engine.schedule()).rejects.toThrow('second run unavailable');
    expect(a.group.status).toBe('running');
    expect(a.group.singleUnit?.admissions).toHaveLength(2);
    expect(a.group.singleUnit?.continuation?.continuations).toBe(1);
    expect(b.state).toEqual(beforeB);
    expect(b.state.groups[0]).toBe(b.group);
    expect(readFileSync(starts, 'utf8')).toBe(`${a.state.run.id}\n`);
    const durableA = structuredClone(a.state);
    store.database.close();
    store = openStorage(path);
    expect(scheduled(store.runs.loadRun(a.state.run.id)!)).toEqual(scheduled(a.state));
    expect(scheduled(store.runs.loadRun(b.state.run.id)!)).toEqual(scheduled(beforeB));
    store.database.exec('DROP TRIGGER fail_second');
    await engine.schedule();
    // B's dispatch does not invalidate an operator confirmation on unchanged A.
    expect(a.state.revision).toBe(durableA.revision);
    expect(a.state).toEqual(durableA);
    expect(b.group.status).toBe('running');
    expect(b.group.singleUnit?.admissions).toHaveLength(2);
    expect(b.group.singleUnit?.continuation?.continuations).toBe(1);
    await engine.schedule();
    expect(perform).toHaveBeenCalledTimes(2);
    expect(readFileSync(starts, 'utf8')).toBe(`${a.state.run.id}\n${b.state.run.id}\n`);
    store.database.close();
    store = openStorage(path);
    for (const state of all) {
      const restored = store.runs.loadRun(state.run.id)!;
      expect(scheduled(restored)).toEqual(scheduled(state));
      expect(restored.groups[0]?.singleUnit?.spentMs).toBe(2000);
      expect(restored.groups[0]?.singleUnit?.continuation?.continuations).toBe(1);
    }
  } finally {
    engine.halt();
    store.database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('rolls back a failed SQLite budget-stop save and publishes exactly once after retry', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-budget-rollback-'));
  const path = join(directory, 'state.db');
  let store = openStorage(path);
  const { state, group, attempt } = fixture({ unitWallMs: 4000 });
  timeout(state);
  cliExit(state);
  proof(state);
  store.runs.saveRun(state);
  const before = structuredClone(state);
  // Fail after the run row is written, exercising the repository transaction too.
  store.database.exec(`CREATE TRIGGER fail_budget BEFORE INSERT ON groups
    BEGIN SELECT RAISE(ABORT, 'budget save unavailable'); END`);
  const write = vi.fn((value: typeof state) => store.runs.saveRun(value));
  const publish = vi.fn();
  const perform = vi.fn();
  const engine = new RunEngine({
    states: { all: () => [state], write } as unknown as RunStates,
    now: () => 8000,
    wakeMarginMs: 0,
    queue: { wakeMoments: () => [], runChanged() {} } as never,
    observe: { request() {} },
    notify: { runChanged() {} },
    publish: { runSaved: publish, waitsChanged() {} } as never,
    network: () => ({ up: true }) as never,
  });
  engine.attach({ perform, busy: () => false, stopAll: async () => {} });
  try {
    await expect(engine.schedule()).rejects.toThrow('budget save unavailable');
    expect(state).toEqual(before);
    expect(state.groups[0]).toBe(group);
    expect(group.attempts.at(-1)).toBe(attempt);
    expect(group.status).toBe('queued');
    expect(publish).not.toHaveBeenCalled();
    expect(perform).not.toHaveBeenCalled();
    expect(store.runs.loadRun(state.run.id)?.groups[0]?.status).toBe('queued');
    store.database.exec('DROP TRIGGER fail_budget');
    await engine.schedule();
    expect(group.status).toBe('needs_human');
    expect(group.singleUnit?.continuation?.stopReason).toBe('unit_wall');
    expect(write).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledOnce();
    await engine.schedule();
    expect(write).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledOnce();
    expect(perform).not.toHaveBeenCalled();
    store.database.close();
    store = openStorage(path);
    const restored = store.runs.loadRun(state.run.id)!.groups[0]!;
    expect(restored.status).toBe('needs_human');
    expect(restored.singleUnit?.continuation?.stopReason).toBe('unit_wall');
    expect(restored.attempts).toHaveLength(group.attempts.length);
  } finally {
    engine.halt();
    store.database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
