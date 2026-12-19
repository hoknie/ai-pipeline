import type { AgentsService } from '../../../agents/services/index.ts';
import type { FinishedRunRepository } from '../../repositories/index.ts';
import { RunReads } from '../reads.ts';
import type { RunStates } from '../states.ts';
import type { RunEffects } from '../effects/effects.ts';
import { unavailableRuntimes } from '../effects/runtime-check.ts';
import { RunEngine, type VerificationPreflight } from '../engine.ts';
import type { RunsDependencies } from '../create.ts';
import { queueLimit } from './queues.ts';

export function createEngine(
  dependencies: RunsDependencies,
  states: RunStates,
  prepare: VerificationPreflight['prepare'],
): RunEngine {
  return new RunEngine({
    states,
    verification: { prepare },
    now: dependencies.now,
    wakeMarginMs: dependencies.timings.wakeMarginMs,
    queue: dependencies.queue,
    observe: dependencies.observe,
    notify: dependencies.notify ?? { runChanged: () => undefined },
    publish: dependencies.publish,
    network: () => dependencies.network.snapshot(),
    limit: () => queueLimit(dependencies.config),
    unavailableRuntimes: (state) => unavailableRuntimes(dependencies, state),
  });
}

export function createReads(
  states: RunStates,
  effects: RunEffects,
  agents: AgentsService,
  finished: FinishedRunRepository,
): RunReads {
  return new RunReads({
    states,
    effects,
    agents,
    persistedIds: () => finished.persistedIds(),
    persistedLogRefs: () => finished.persistedLogRefs(),
  });
}
