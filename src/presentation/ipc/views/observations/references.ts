import type { ObservationsView, RunState } from '../../../../feature/runs/types/index.ts';

export function observationReferences(
  state: RunState,
  group: string,
  seq: number | null,
  progress: NonNullable<ObservationsView['observations']>['progress'],
): ObservationsView['references'] {
  return [...new Set(progress.map((p) => p.ref))].map((ref) => {
    const receipt = /^receipt:(\d+)$/.exec(ref);
    if (!receipt) return { ref, record: 'available' as const, log: 'not_applicable' as const };
    const r = state.verificationReceipts?.[Number(receipt[1])];
    const available = r?.groupId === group && r.attemptSeq === seq;
    return {
      ref,
      record: available ? ('available' as const) : ('unavailable' as const),
      log: available ? ('unknown' as const) : ('unavailable' as const),
    };
  });
}
