import { rejected } from '../../../../platform/errors/index.ts';
import type { Event } from '../../machine/index.ts';
import { assertUnitScope, findGroup, type UnitScope } from '../../types/index.ts';
import type { AttemptKey } from '../effects/context.ts';
import type { RunRequestsDependencies } from '../requests.ts';

/** Resolve the existing bearer first, then compare the non-secret header in serial. */
export function workerEvent(
  { engine, states, effects }: Pick<RunRequestsDependencies, 'engine' | 'states' | 'effects'>,
  token: string,
  build: (key: AttemptKey) => Event,
  singleUnit?: UnitScope,
): Promise<{ recorded: true }> {
  return engine.serial(async () => {
    const key = effects.attemptFor(token);
    if (!key) throw rejected('unknown or expired report token');
    const state = states.get(key.run);
    const group = findGroup(state, key.group);
    const attempt = group?.attempts.find((candidate) => candidate.seq === key.seq);
    if (!group || !attempt) throw rejected('unknown or expired report token');
    assertUnitScope(state, group, attempt, singleUnit);
    await engine.apply(state, build(key));
    return { recorded: true as const };
  });
}
