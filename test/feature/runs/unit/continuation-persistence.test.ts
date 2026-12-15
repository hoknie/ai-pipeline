import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { RunEngine } from '../../../../src/feature/runs/services/engine.ts';
import type { RunStates } from '../../../../src/feature/runs/services/states.ts';
import { openStorage } from '../../storage.ts';
import { fixture, timeout, cliExit, proof } from './continuation-fixture.ts';

it('persists and publishes a queued wall-budget stop even when dispatch has no effects', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-budget-save-'));
  const path = join(directory, 'state.db');
  let store = openStorage(path);
  const { state, group } = fixture({ unitWallMs: 4000 });
  timeout(state);
  cliExit(state);
  proof(state);
  expect(group.status).toBe('queued');
  store.runs.saveRun(state);
  const publish = vi.fn();
  const perform = vi.fn();
  const engine = new RunEngine({
    states: {
      all: () => [state],
      write: (value: typeof state) => store.runs.saveRun(value),
    } as unknown as RunStates,
    now: () => 8000,
    wakeMarginMs: 0,
    queue: { wakeMoments: () => [], runChanged: vi.fn() } as never,
    observe: { request: vi.fn() },
    notify: { runChanged: vi.fn() } as never,
    publish: { runSaved: publish, waitsChanged: vi.fn() } as never,
    network: () => ({ up: true }) as never,
  });
  engine.attach({ perform, busy: () => false, stopAll: async () => {} });
  try {
    await engine.schedule();
    expect(group.status).toBe('needs_human');
    expect(group.singleUnit?.continuation?.stopReason).toBe('unit_wall');
    expect(perform).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledOnce();
    await engine.schedule();
    expect(publish).toHaveBeenCalledOnce();
    store.database.close();
    store = openStorage(path);
    const restored = store.runs.loadRun(state.run.id)!;
    expect(restored.groups[0]?.status).toBe('needs_human');
    expect(restored.groups[0]?.singleUnit?.continuation?.stopReason).toBe('unit_wall');
    expect(restored.groups[0]?.attempts).toHaveLength(group.attempts.length);
  } finally {
    engine.halt();
    store.database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
