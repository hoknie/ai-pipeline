import { describe, expect, it, vi } from 'vitest';
import { QueueControl } from '../../src/feature/queue/services/control.ts';
import { transition, type Event } from '../../src/feature/runs/machine/index.ts';
import { groupsRoutes } from '../../src/presentation/web/routes/groups.ts';
import type { RouteKit } from '../../src/presentation/web/routes/types.ts';
import { atReview, group } from '../feature/runs/review/helpers.ts';

function retryRoute(call = vi.fn(async () => ({}))) {
  const routes = groupsRoutes({ call } as unknown as RouteKit);
  return {
    call,
    route: routes.find((route) => route.pattern.test('/api/runs/r/groups/g/retry'))!,
  };
}

describe('explicit implementation continuation transport', () => {
  it.each([0, -1, 1.5, '7', null])(
    'rejects malformed displayed attempt %s before IPC',
    (attemptSeq) => {
      const { route, call } = retryRoute();
      expect(() =>
        route.handle(
          ['r', 'g', 'retry'],
          { continueImplementation: true, attemptSeq },
          '',
          new URLSearchParams(),
        ),
      ).toThrow();
      expect(call).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    'forwards an explicit %s flag from the authenticated web route',
    async (flag) => {
      const { route, call } = retryRoute();
      await route.handle(
        ['r', 'g', 'retry'],
        { continueImplementation: flag, attemptSeq: 7 },
        '',
        new URLSearchParams(),
      );
      expect(call).toHaveBeenCalledExactlyOnceWith('retry', {
        runId: 'r',
        group: 'g',
        continueImplementation: flag,
        attemptSeq: 7,
      });
    },
  );

  it('leaves ordinary retry unmarked and preserves refresh-config independently', async () => {
    const { route, call } = retryRoute();
    await route.handle(['r', 'g', 'retry'], {}, '', new URLSearchParams());
    expect(call).toHaveBeenLastCalledWith('retry', { runId: 'r', group: 'g' });
    await route.handle(
      ['r', 'g', 'retry'],
      { refreshConfig: true, continueImplementation: true },
      '',
      new URLSearchParams(),
    );
    expect(call).toHaveBeenLastCalledWith('retry', {
      runId: 'r',
      group: 'g',
      refreshConfig: true,
      continueImplementation: true,
    });
  });

  it.each(['yes', 1, null])('rejects malformed continuation flag %s before IPC', (flag) => {
    const { route, call } = retryRoute();
    expect(() =>
      route.handle(
        ['r', 'g', 'retry'],
        { continueImplementation: flag },
        '',
        new URLSearchParams(),
      ),
    ).toThrow();
    expect(call).not.toHaveBeenCalled();
  });
});

function controlFixture(
  apply?: (state: ReturnType<typeof atReview>, event: Event) => Promise<void>,
) {
  const state = atReview();
  group(state).status = 'failed';
  const refusal = new Error('machine guard sentinel');
  const engineApply = vi.fn(
    apply ??
      (async (_state: typeof state, _event: Event) => {
        throw refusal;
      }),
  );
  const queue = { runs: [], parallel: 0 };
  const control = new QueueControl({
    runs: {
      states: { get: () => state, lookup: () => undefined },
      engine: {
        serial: (work: () => unknown) => Promise.resolve().then(work),
        apply: engineApply,
      },
    },
    registry: { requireEnabled() {} },
    config: { load: () => state.run.config },
    store: { lines: { line: () => queue } },
    now: () => 3000,
  } as unknown as ConstructorParameters<typeof QueueControl>[0]);
  return { control, state, engineApply, refusal };
}

describe('queue control retry request forwarding', () => {
  it.each([undefined, false, true])(
    'preserves continuation intent %s through serial dispatch',
    async (flag) => {
      const { control, state, engineApply, refusal } = controlFixture();
      await expect(
        control.retry({
          runId: state.run.id,
          group: group(state).slug,
          ...(flag === undefined ? {} : { continueImplementation: flag }),
          attemptSeq: 7,
        }),
      ).rejects.toThrow(refusal);
      const event = engineApply.mock.calls[0]![1];
      expect(event).toMatchObject({ kind: 'retry', group: group(state).slug });
      expect(event).toHaveProperty('attemptSeq', 7);
      if (flag === undefined) expect(event).not.toHaveProperty('continueImplementation');
      else expect(event).toHaveProperty('continueImplementation', flag);
      expect(engineApply).toHaveBeenCalledTimes(1);
    },
  );

  it('also forwards the flag when an observer retry is frozen for lack of a slot', async () => {
    const { control, state, engineApply, refusal } = controlFixture();
    await expect(
      control.retryNow(state, {
        group: group(state).slug,
        by: 'observer',
        continueImplementation: true,
      }),
    ).rejects.toThrow(refusal);
    expect(engineApply.mock.calls[0]![1]).toMatchObject({
      kind: 'retry',
      hold: 'frozen',
      continueImplementation: true,
    });
  });

  it('reaches the machine refusal for a non-P4 run without mutating it', async () => {
    const { control, state, engineApply } = controlFixture(async (current, event) => {
      transition(current, event, 3000);
    });
    const before = structuredClone(state);
    await expect(
      control.retry({
        runId: state.run.id,
        group: group(state).slug,
        continueImplementation: true,
      }),
    ).rejects.toThrow('implementation continuation is no longer available');
    expect(engineApply).toHaveBeenCalledTimes(1);
    expect(state).toEqual(before);
  });
});
