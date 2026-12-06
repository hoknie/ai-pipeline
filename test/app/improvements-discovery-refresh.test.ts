import { expect, it, vi } from 'vitest';
import { improvementDiscovery } from '../../src/app/improvements/discovery.ts';

it('refreshes pending-work availability even when the evidence watermark throttles analysis', async () => {
  const availability = vi.fn(async () => ({}));
  const dispatch = vi.fn();
  const hypotheses = { scan: vi.fn() };
  const advance = vi.fn(async () => undefined);
  const schedule = vi.fn(async () => undefined);
  const dependencies = {
    services: () => ({
      analysis: { recover: vi.fn() },
      detection: { watermark: () => 99_999, recordTerminal: vi.fn() },
      hypotheses,
      handoff: { dispatch },
      generation: { dispatch },
      probes: { dispatch },
    }),
    config: {
      load: () => ({ pipelines: [{ id: 'feature' }] }),
      resolveImprovementDetectionPolicy: () => ({
        mode: 'automatic_probes',
        analysis_period: 3600,
      }),
    },
    registry: { entries: () => [{ path: '/project' }] },
    runs: {
      probes: { advance },
      engine: { schedule, serial: (work: () => Promise<void>) => work() },
    },
    now: () => 100_000,
    availability,
  } as unknown as Parameters<typeof improvementDiscovery>[0];
  const discovery = improvementDiscovery(dependencies);
  await discovery.scan(new AbortController().signal);
  await discovery.scan(new AbortController().signal);
  expect(availability).toHaveBeenCalledTimes(2);
  expect(availability).toHaveBeenCalledWith('/project');
  expect(hypotheses.scan).not.toHaveBeenCalled();
  expect(dispatch).toHaveBeenCalledTimes(6);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(advance).toHaveBeenCalledTimes(2);

  // Shutdown may win while this wake waits behind normal engine work.
  const stopping = new AbortController();
  dependencies.runs.engine.serial = async (work) => {
    stopping.abort();
    return work();
  };
  await discovery.scan(stopping.signal);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(advance).toHaveBeenCalledTimes(2);
});
