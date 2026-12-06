import { expect, it, vi } from 'vitest';
import { RunEngine } from '../../../../src/feature/runs/services/engine.ts';
import type { RunStates } from '../../../../src/feature/runs/services/states.ts';
import { observation } from './helpers.ts';

it('durable receipt admission survives subscriber failure without entering effects or scheduling', async () => {
  const { state, start } = observation();
  const write = vi.fn();
  const publish = vi.fn(() => {
    throw new Error('subscriber offline');
  });
  const engine = new RunEngine({
    states: { write, all: () => [state] } as unknown as RunStates,
    now: () => 1700,
    wakeMarginMs: 0,
    queue: {} as never,
    observe: {} as never,
    notify: {} as never,
    publish: { runSaved: publish } as never,
    network: () => ({ up: true }) as never,
  });
  const schedule = vi.spyOn(engine, 'schedule').mockRejectedValue(new Error('scheduler offline'));
  await expect(
    engine.apply(state, { kind: 'verification_started', start }),
  ).resolves.toBeUndefined();
  expect(write).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledOnce();
  expect(state.verificationReceipts?.[0]?.id).toBe(start.id);
  expect(schedule).not.toHaveBeenCalled();
});

it('startup reconciliation prevents dispatch until the entire recovery barrier has completed', async () => {
  const { state } = observation();
  const all = vi.fn(() => [state]);
  const engine = new RunEngine({
    states: { all } as unknown as RunStates,
    now: () => 1700,
    wakeMarginMs: 0,
    queue: {} as never,
    observe: {} as never,
    notify: {} as never,
    publish: {} as never,
    network: () => ({ up: true }) as never,
  });
  engine.reconciling = true;
  await engine.schedule();
  expect(all).not.toHaveBeenCalled();
});
