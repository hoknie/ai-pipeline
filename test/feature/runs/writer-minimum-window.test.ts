import { describe, expect, it, vi } from 'vitest';
import {
  claimWriter,
  writerTimeout,
} from '../../../src/feature/runs/services/effects/unit/runtime.ts';
import type {
  EffectDependencies,
  Prepared,
} from '../../../src/feature/runs/services/effects/context.ts';
import { transition, type Event } from '../../../src/feature/runs/machine/index.ts';
import type { RunState } from '../../../src/feature/runs/types/index.ts';
import { fixture } from './unit/continuation-fixture.ts';

describe('physical writer minimum window', () => {
  it.each([
    [999, 3000, false],
    [1000, 3000, true],
    [5000, 4001, false],
    [5000, 4000, true],
  ])(
    'checks specialist timeout %s and current clock %s before spawn',
    async (timeout, now, allowed) => {
      const f = fixture({}, false);
      const prepared = {
        ...f,
        specialist: { timeoutSeconds: timeout / 1000 },
      } as unknown as Prepared;
      const apply = vi.fn(async (_state: RunState, event: Event) => {
        transition(f.state, event, now);
      });
      const deps = {
        now: () => now,
        timings: { timeoutUnitMs: 1000 },
        context: { stopping: false, apply },
      } as unknown as EffectDependencies;
      expect(writerTimeout(deps, prepared)).toBe(Math.min(timeout, 5000 - now));
      expect(await claimWriter(deps, prepared)).toBe(allowed);
      expect(apply.mock.calls[0]?.[1].kind).toBe(
        allowed ? 'unit_spawn_claimed' : 'unit_prepare_expired',
      );
      expect(f.group.singleUnit!.admissions[0]!.spawned).toBe(allowed);
    },
  );
});
