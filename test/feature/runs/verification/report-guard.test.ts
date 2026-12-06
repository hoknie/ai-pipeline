import { expect, it, vi } from 'vitest';
import type { Attempt, Group, RunState } from '../../../../src/feature/runs/types/index.ts';
import type { VerificationInputsProvider } from '../../../../src/feature/runs/services/verification/context.ts';
import type { VerificationExecutionPort } from '../../../../src/feature/runs/ports/verification/execution.ts';
import { guardVerificationReports } from '../../../../src/feature/runs/services/verification/report-inputs/guard.ts';

it('report adapter preserves execution attempt-retirement notifications', () => {
  const changed = vi.fn();
  const execution = { changed } as unknown as VerificationExecutionPort;
  const guarded = guardVerificationReports(undefined, execution, () => false);
  const state = {} as RunState;
  guarded.execution!.changed!(state);
  expect(changed).toHaveBeenCalledExactlyOnceWith(state);
});

it.each(['report', 'check'] as const)(
  'retries failed physical report cleanup before admitting another %s',
  async (next) => {
    const release = vi.fn().mockRejectedValue(new Error('lease unavailable'));
    const acquire = vi.fn(async () => ({ options: vi.fn(), release }));
    const supports = vi.fn(async () => ({}));
    const guarded = guardVerificationReports(
      { acquire } as VerificationInputsProvider,
      { supports } as unknown as VerificationExecutionPort,
      () => false,
    );
    const state = { run: { id: 'run' } } as RunState;
    const group = { slug: 'group' } as Group;
    const attempt = {} as Attempt;
    const check = () =>
      guarded.execution!.supports(state, group, attempt, {} as never, {} as never);
    const report = () => guarded.inputs!.acquire(state, group, attempt);
    const lease = await report();
    await expect(report()).rejects.toThrow('protection is in use');
    await expect(check()).rejects.toThrow('protection is in use');
    expect(release).not.toHaveBeenCalled();

    await expect(lease.release()).rejects.toThrow('lease unavailable');
    // The failed caller may discard its wrapper. The guard still owns the physical handle.
    await expect(report()).rejects.toThrow('lease unavailable');
    await expect(check()).rejects.toThrow('lease unavailable');
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(supports).not.toHaveBeenCalled();

    release.mockResolvedValue(undefined);
    if (next === 'report') {
      const retry = await report();
      expect(acquire).toHaveBeenCalledTimes(2);
      await expect(check()).rejects.toThrow('protection is in use');
      // A stale wrapper cannot clear the new report's reservation.
      await lease.release();
      await expect(check()).rejects.toThrow('protection is in use');
      await retry.release();
    } else {
      await check();
      expect(supports).toHaveBeenCalledTimes(1);
      expect(acquire).toHaveBeenCalledTimes(1);
    }
    await check();
    expect(release).toHaveBeenCalledTimes(next === 'report' ? 5 : 4);
  },
);

it('holds the guard and coalesces cleanup retries until physical release is confirmed', async () => {
  let finish!: () => void;
  const released = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const release = vi
    .fn()
    .mockRejectedValueOnce(new Error('temporary release failure'))
    .mockReturnValue(released);
  const supports = vi.fn(async () => ({}));
  const acquire = vi.fn(async () => ({ options: vi.fn(), release }));
  const guarded = guardVerificationReports(
    { acquire } as VerificationInputsProvider,
    { supports } as unknown as VerificationExecutionPort,
    () => false,
  );
  const state = { run: { id: 'run' } } as RunState;
  const group = { slug: 'group' } as Group;
  const attempt = {} as Attempt;
  const lease = await guarded.inputs!.acquire(state, group, attempt);
  await expect(lease.release()).rejects.toThrow('temporary release failure');
  const cleanup = lease.release();
  const check = guarded.execution!.supports(state, group, attempt, {} as never, {} as never);
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(2));
  expect(supports).not.toHaveBeenCalled();
  expect(acquire).toHaveBeenCalledTimes(1);
  finish();
  await Promise.all([cleanup, check]);
  expect(release).toHaveBeenCalledTimes(2);
  expect(supports).toHaveBeenCalledTimes(1);
});
