import type { Runtime } from '../../../../agents/types/index.ts';
import type { Specialist } from '../../../../swarm-config/types/index.ts';
import type { LessonBlock, RunState } from '../../../types/index.ts';

import type { AttemptKey, EffectDependencies } from '../context.ts';
import { waitingToSpawn } from '../conversations/before-spawn.ts';

import { withLessons } from './lessons.ts';
import {
  heldPins,
  layOutSkills,
  pinsEvent,
  planSkills,
  type AttemptSkills,
  type SkillsPlan,
} from './registry.ts';

// A preparation owns publication until it either starts or retires. Checking admission
// only after materialization is too late: another copy may already be read by a writer.
const preparing = new WeakMap<RunState, Set<string>>();

/**
 * Fixes and lays out the registry skills of an attempt. The network of the registry runs outside
 * the serial queue; the attempt comes back into it, checks that it is still waiting, applies the
 * event and starts. A step that was cancelled meanwhile does not start.
 */
export async function startWithRegistrySkills(
  dependencies: Pick<EffectDependencies, 'context' | 'registrySkills'>,
  state: RunState,
  key: AttemptKey,
  plan: Extract<SkillsPlan, { kind: 'registry' }>,
  directory: string,
  begin: (skills: AttemptSkills) => Promise<void>,
  fail: (message: string) => Promise<void>,
): Promise<void> {
  const { context, registrySkills } = dependencies;
  const owner = `${key.group}\u0000${key.seq}`;
  const active = preparing.get(state) ?? new Set<string>();
  if (active.has(owner)) return;
  active.add(owner);
  preparing.set(state, active);
  try {
    const found =
      plan.missing.length > 0
        ? await registrySkills.pin(state.run.repository, plan.missing)
        : { pinned: [], problems: [] };
    const pins = await context.serial(async () => {
      if (!(await waitingToSpawn(context, state, key))) return null;
      const event = pinsEvent(found);
      if (event !== null) await context.apply(state, event);
      return heldPins(state, plan.wanted);
    });
    if (pins === null) return;
    const skills = await layOutSkills(
      registrySkills,
      state.run.repository,
      pins,
      directory,
      found.problems,
    );
    await context.serial(async () => {
      if (await waitingToSpawn(context, state, key)) await begin(skills);
    });
  } catch (error) {
    await context
      .serial(async () => {
        if (await waitingToSpawn(context, state, key)) await fail((error as Error).message);
      })
      .catch(() => undefined);
  } finally {
    active.delete(owner);
    if (active.size === 0) preparing.delete(state);
  }
}

/**
 * Starts an attempt with the skills its specialist needs: at once when there are none to fetch,
 * else through `startWithRegistrySkills` (the caller does not wait for the network). The lessons of
 * the specialist go into the same folder; without lessons the attempt starts exactly as before.
 */
export async function startWithSkills(
  dependencies: Pick<EffectDependencies, 'context' | 'registrySkills'>,
  state: RunState,
  key: AttemptKey,
  specialist: Specialist,
  runtime: Pick<Runtime, 'name' | 'loadsExtraSkills'>,
  lessons: LessonBlock | null,
  directory: string,
  begin: (skills: AttemptSkills) => Promise<void>,
  fail: (message: string) => Promise<void>,
  settled: () => void = () => {},
): Promise<void> {
  const plan = planSkills(state, specialist, runtime);
  if (plan.kind === 'registry') {
    void startWithRegistrySkills(
      dependencies,
      state,
      key,
      plan,
      directory,
      (skills) => begin(withLessons(directory, runtime, lessons, skills)),
      fail,
    ).finally(settled);
    return;
  }
  const warnings = plan.kind === 'unsupported' ? plan.warnings : [];
  try {
    await begin(withLessons(directory, runtime, lessons, { directory: null, warnings }));
  } finally {
    settled();
  }
}
