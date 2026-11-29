import type {
  ImprovementDetail,
  ImprovementEntity,
  ImprovementState,
} from '../../../../feature/improvements/types/index.ts';

function entityView(entity: ImprovementEntity) {
  if (entity.kind !== 'candidate') return entity;
  // Preserve the response shape, never the executable snapshots or raw config diff.
  return { ...entity, baseSnapshot: '' as const, resultSnapshot: '' as const, diff: '' as const };
}

export function improvementStateView(state: ImprovementState) {
  return { ...state, entities: state.entities.map(entityView) };
}

export function improvementDetailView(detail: ImprovementDetail) {
  return {
    state: improvementStateView(detail.state),
    history: detail.history.map((entry) => ({
      ...entry,
      event:
        'entity' in entry.event
          ? { ...entry.event, entity: entityView(entry.event.entity) }
          : entry.event,
      // Payloads are opaque internal data, not a public metadata contract.
      ...(entry.intent ? { intent: { ...entry.intent, payload: {} } } : {}),
    })),
  };
}
