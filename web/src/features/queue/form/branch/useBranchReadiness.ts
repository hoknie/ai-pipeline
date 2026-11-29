import { useState } from 'react';
import type { DeliveryMode } from '../../../../../../src/feature/swarm-config/types/index.ts';
import type { QueueDraft } from '../../draft.ts';

export function useBranchReadiness(
  {
    repository,
    deliveryModeDefault = null,
    autoDeliverDefault = null,
  }: {
    repository: string | null;
    deliveryModeDefault?: DeliveryMode | null;
    autoDeliverDefault?: boolean | null;
  },
  effective: QueueDraft,
  change: (patch: Partial<QueueDraft>) => void,
) {
  const [readyFor, setReadyFor] = useState<string | null | undefined>(undefined);
  return {
    defaultPending: readyFor !== repository,
    onBranchReady: () => setReadyFor(repository),
    change: (patch: Partial<QueueDraft>) => {
      const next = { ...effective, ...patch };
      // Returning to the same project setting preserves an explicit automatic choice.
      // A real delivery change or replaced selection must resolve its own default.
      if (
        'deliveryBranch' in patch ||
        (next.deliveryMode ?? deliveryModeDefault ?? 'worktree') !==
          (effective.deliveryMode ?? deliveryModeDefault ?? 'worktree') ||
        (next.autoDeliver ?? autoDeliverDefault ?? true) !==
          (effective.autoDeliver ?? autoDeliverDefault ?? true)
      ) {
        setReadyFor(undefined);
      }
      change(patch);
    },
  };
}
