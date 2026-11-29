import { expect, it, vi } from 'vitest';
import { ImprovementDiscoveryService } from '../../../src/feature/improvements/services/discovery.ts';

it('coalesces timer passes and aborts/drains before shutdown', async () => {
  let finish!: () => void;
  let signal!: AbortSignal;
  const scan = vi.fn((one: AbortSignal) => {
    signal = one;
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  const service = new ImprovementDiscoveryService({ scan }, vi.fn());
  const first = service.tick();
  expect(service.tick()).toBe(first);
  expect(scan).toHaveBeenCalledTimes(1);
  let stopped = false;
  const stopping = service.stop().then(() => {
    stopped = true;
  });
  expect(signal.aborted).toBe(true);
  await Promise.resolve();
  expect(stopped).toBe(false);
  finish();
  await stopping;
  expect(stopped).toBe(true);
});

it('logs a failed pass and permits a subsequent pass', async () => {
  const log = vi.fn();
  const scan = vi
    .fn()
    .mockRejectedValueOnce(new Error('source unavailable'))
    .mockResolvedValue(undefined);
  const service = new ImprovementDiscoveryService({ scan }, log);
  await service.tick();
  await service.tick();
  expect(log).toHaveBeenCalledWith('improvements: source unavailable');
  expect(scan).toHaveBeenCalledTimes(2);
});
