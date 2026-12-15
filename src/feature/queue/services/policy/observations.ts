import type { ProgressObservations } from '../../../runs/types/index.ts';

export function stampEnqueue<T extends { progressObservations?: ProgressObservations | undefined }>(
  params: T,
  clock?: { epoch: string; now(): number },
): T {
  return clock && params.progressObservations
    ? {
        ...params,
        progressObservations: { v: 1, enqueued: { epoch: clock.epoch, at: clock.now() } },
      }
    : params;
}
