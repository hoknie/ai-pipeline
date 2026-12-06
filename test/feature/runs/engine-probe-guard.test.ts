import { describe, expect, it, vi } from 'vitest';
import { RunEngine } from '../../../src/feature/runs/services/engine.ts';
import type { RunStates } from '../../../src/feature/runs/services/states.ts';
import { OFF_NETWORK } from '../../../src/feature/network/types/index.ts';
import { automaticProbeHold } from '../../../src/feature/queue/services/policy/probe-hold.ts';
import { emptyQueue, GLOBAL_KEY } from '../../../src/feature/queue/types/index.ts';
import { group, run } from './helpers.ts';
import type { DispatchLimit } from '../../../src/feature/runs/types/index.ts';
import { issuanceHold } from '../../../src/feature/runs/services/probes/admitted/policy.ts';
import type { RunProbesDependencies } from '../../../src/feature/runs/services/probes/service.ts';

function setup(limit?: DispatchLimit) {
  const probe = run(1, { id: 'probe', probeOf: 'source', max: 1 });
  const ordinary = run(1, { id: 'ordinary', max: 1 });
  const all = [probe, ordinary];
  const perform = vi.fn(async () => undefined);
  const engine = new RunEngine({
    states: { all: () => all, write: vi.fn() } as unknown as RunStates,
    now: () => 1000,
    wakeMarginMs: 0,
    queue: { runChanged: vi.fn(), wakeMoments: () => [], resume: vi.fn() } as never,
    observe: { request: vi.fn() } as never,
    notify: { runChanged: vi.fn() },
    publish: { runSaved: vi.fn(), waitsChanged: vi.fn() } as never,
    network: () => OFF_NETWORK,
    ...(limit ? { limit: () => limit } : {}),
  });
  engine.attach({ perform, busy: () => false, stopAll: async () => undefined });
  return { probe, ordinary, perform, engine, all };
}

describe('live automatic probe guard at scheduler issuance', () => {
  it('still dispatches ordinary work when persisting the research wait is denied', async () => {
    const f = setup();
    const dependencies = {
      store: { list: () => [{ automatic: true, stopped: null, runs: [{ runId: 'probe' }] }] },
      queue: { automaticProbeHold: () => 'paused' },
    } as unknown as RunProbesDependencies;
    f.engine.attachProbes({
      request: vi.fn(),
      issuanceHold: (state, issuing = []) =>
        issuanceHold(dependencies, state, issuing, () => {
          throw new Error('EACCES: read-only probe history');
        }),
    });
    await f.engine.schedule();
    expect(group(f.probe).attempts).toHaveLength(0);
    expect(group(f.ordinary).attempts).toHaveLength(1);
    expect(f.perform).toHaveBeenCalledOnce();
  });
  it('does not reserve a virtual slot for a probe waiting on its runtime pool', async () => {
    const f = setup({
      kind: 'machine',
      max: 5,
      pools: [{ name: 'claude', max: 0, members: ['claude'] }],
      defaultPool: { max: 5 },
    });
    f.ordinary.run.finishedAt = 1;
    f.probe.run.createdAt = 1;
    f.probe.run.config.specialists.find((item) => item.slug === 'plan')!.runtime = 'claude';
    const sibling = run(1, { id: 'sibling', probeOf: 'source', max: 5 });
    group(sibling).pending!.stepIndex = 1;
    f.all.push(sibling);
    f.engine.attachProbes({
      request: vi.fn(),
      issuanceHold: (_state, issuing = []) => (issuing.length ? 'queue is full' : null),
    });
    await f.engine.schedule();
    expect(group(f.probe).attempts).toHaveLength(0);
    expect(group(sibling).attempts).toHaveLength(1);
  });

  it.each(['paused', 'specialist busy', 'policy held'] as const)(
    'does not let a %s candidate consume a virtual issuance slot',
    async (reason) => {
      const f = setup();
      f.ordinary.run.finishedAt = 1;
      f.probe.run.config.max = 5;
      f.probe.run.createdAt = 100;
      const sibling = run(1, { id: 'sibling', probeOf: 'source', max: 5 });
      f.all.push(sibling);
      if (reason === 'paused') f.probe.run.hold = 'paused';
      if (reason === 'specialist busy')
        f.probe.run.config.specialists.find((item) => item.slug === 'plan')!.max = 0;
      f.engine.attachProbes({
        request: vi.fn(),
        issuanceHold: (state, issuing = []) =>
          reason === 'policy held' && state === f.probe
            ? 'paused improvement'
            : issuing.length > 0
              ? 'queue is full'
              : null,
      });
      await f.engine.schedule();
      expect(group(f.probe).attempts).toHaveLength(0);
      expect(group(sibling).attempts).toHaveLength(1);
    },
  );

  it('reserves virtual slots in dispatch order rather than state storage order', async () => {
    const f = setup();
    f.ordinary.run.finishedAt = 1;
    f.probe.run.config.max = 5;
    const older = run(1, { id: 'older', probeOf: 'source', max: 5, now: 1 });
    f.all.push(older);
    f.engine.attachProbes({
      request: vi.fn(),
      issuanceHold: (_state, issuing = []) => (issuing.length > 0 ? 'queue is full' : null),
    });
    await f.engine.schedule();
    expect(group(older).attempts).toHaveLength(1);
    expect(group(f.probe).attempts).toHaveLength(0);
  });

  it('holds queued probe work without a guard, but still dispatches ordinary work', async () => {
    const f = setup();
    await f.engine.schedule();
    expect(group(f.probe).attempts).toHaveLength(0);
    expect(group(f.ordinary).attempts).toHaveLength(1);
  });

  it('rechecks a queued probe after a hold clears and never stops already started work', async () => {
    const f = setup();
    f.ordinary.run.finishedAt = 1;
    let hold: string | null = 'the improvement is paused';
    const guard = vi.fn(() => hold);
    f.engine.attachProbes({ request: vi.fn(), issuanceHold: guard });
    await f.engine.schedule();
    expect(group(f.probe).attempts).toHaveLength(0);
    hold = null;
    await f.engine.schedule();
    expect(group(f.probe).attempts).toHaveLength(1);
    hold = 'automatic mode is off';
    await f.engine.schedule();
    expect(group(f.probe).attempts[0]?.status).toBe('running');
    expect(guard).toHaveBeenCalledWith(f.probe, []);
    expect(f.perform).toHaveBeenCalledTimes(1);
  });

  it.each(['project', 'global'] as const)(
    'issues only one automatic sibling at parallel=1 in %s scope, counting non-queue probes',
    async (scope) => {
      const f = setup();
      f.ordinary.run.finishedAt = 1;
      f.probe.run.config.max = 5;
      const sibling = run(1, { id: 'sibling', probeOf: 'source', max: 5 });
      f.all.push(sibling);
      const queue = emptyQueue(scope === 'global' ? GLOBAL_KEY : '/repo', 0);
      queue.status = 'running';
      queue.parallel = 1;
      const store = {
        of: () => queue,
        globalQueue: () => queue,
        findItem: () => undefined,
        lines: { line: () => queue },
      } as unknown as Parameters<typeof automaticProbeHold>[0]['store'];
      f.engine.attachProbes({
        request: vi.fn(),
        issuanceHold: (state, issuing) =>
          automaticProbeHold(
            { store, scope: { current: () => scope } as never },
            { entry: () => ({ enabled: true }) } as never,
            '/repo',
            {
              lookup: (id) => f.all.find((entry) => entry.run.id === id),
              all: () => f.all,
              candidate: state.run.id,
              issuing,
            },
          ),
      });
      await f.engine.schedule();
      expect(group(f.probe).attempts).toHaveLength(1);
      expect(group(sibling).attempts).toHaveLength(0);
      await f.engine.schedule();
      expect(group(sibling).attempts).toHaveLength(0);
      f.probe.run.finishedAt = 2000;
      f.probe.run.config.delivery.auto = false;
      group(f.probe).status = 'merged';
      group(f.probe).attempts[0]!.status = 'finished';
      await f.engine.schedule();
      expect(group(sibling).attempts).toHaveLength(1);
    },
  );
});
