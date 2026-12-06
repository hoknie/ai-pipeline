import { invalid as invalidError } from '../../../platform/errors/index.ts';
import type {
  ActiveStage,
  ImprovementEvent,
  ImprovementMode,
  ImprovementStage,
  ImprovementState,
} from '../types/index.ts';

const active: readonly ImprovementStage[] = [
  'observed',
  'analyzing',
  'hypothesis',
  'generating',
  'candidate',
  'probing',
  'evaluated',
  'awaiting_decision',
];
const invalid = (message: string) => invalidError('improvements.transition', message);
const edges: Partial<Record<ImprovementEvent['type'], [ImprovementStage, ImprovementStage]>> = {
  analyze: ['observed', 'analyzing'],
  hypothesize: ['analyzing', 'hypothesis'],
  generate: ['hypothesis', 'generating'],
  candidate: ['generating', 'candidate'],
  probe: ['candidate', 'probing'],
  evaluate: ['probing', 'evaluated'],
  propose: ['evaluated', 'awaiting_decision'],
  decide: ['awaiting_decision', 'accepted'],
  conclude: ['evaluated', 'insufficient'],
};

export function transition(
  state: ImprovementState,
  event: ImprovementEvent,
  mode: ImprovementMode,
): ImprovementState {
  const suspended = state.stage === 'waiting' || state.stage === 'paused';
  if (!active.includes(state.stage) && !suspended) throw invalid('Improvement is terminal');
  if (event.type === 'cancel' || event.type === 'stale' || event.type === 'fail') {
    return {
      ...state,
      stage: event.type === 'cancel' ? 'cancelled' : event.type === 'fail' ? 'failed' : 'stale',
      reason: event.reason,
      suspended: undefined,
    };
  }
  if (event.type === 'pause' || event.type === 'wait') {
    if (suspended) throw invalid('Improvement is already suspended');
    return {
      ...state,
      stage: event.type === 'pause' ? 'paused' : 'waiting',
      reason: event.reason,
      suspended: { from: state.stage as ActiveStage, reason: event.reason, nextAt: event.nextAt },
    };
  }
  const rejection = event.type === 'decide' && event.entity.outcome === 'rejected';
  if (mode === 'off' && !rejection) throw invalid('Improvement policy is off');
  if (event.type === 'resume') {
    if (!suspended || !state.suspended) throw invalid('Improvement is not suspended');
    if (
      mode === 'proposals' &&
      !['observed', 'analyzing', 'hypothesis'].includes(state.suspended.from)
    )
      throw invalid('Policy permits hypotheses only');
    return { ...state, stage: state.suspended.from, suspended: undefined, reason: undefined };
  }
  const edge = edges[event.type];
  if (!edge || edge[0] !== state.stage) throw invalid('Invalid improvement transition');
  if (mode === 'proposals' && !rejection && !['analyze', 'hypothesize'].includes(event.type))
    throw invalid('Policy permits hypotheses only');
  if (
    event.type === 'propose' &&
    (state.evaluation?.outcome !== 'positive' ||
      event.entity.comparisonRef !== state.evaluation.comparisonRef)
  )
    throw invalid('Positive saved comparison required');
  let next: ImprovementState = { ...state, stage: edge[1], reason: undefined };
  if ('entity' in event) next = { ...next, entities: [...state.entities, event.entity] };
  if (event.type === 'evaluate') {
    if (!event.comparisonRef) throw invalid('Saved comparison required');
    next.evaluation = { outcome: event.outcome, comparisonRef: event.comparisonRef };
  }
  if (event.type === 'conclude') {
    if (state.evaluation?.outcome !== event.outcome)
      throw invalid('Saved evaluation outcome required');
    next.stage = event.outcome;
  }
  if (event.type === 'decide') next.stage = event.entity.outcome;
  return next;
}
