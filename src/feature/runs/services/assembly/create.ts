import type { AgentsService } from '../../../agents/services/index.ts';
import type { FinishedRunRepository } from '../../repositories/index.ts';
import { RunReads } from '../reads.ts';
import type { RunStates } from '../states.ts';
import type { RunEffects } from '../effects/effects.ts';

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
