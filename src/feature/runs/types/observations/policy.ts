import { rejected } from '../../../../platform/errors/index.ts';
import type { ProgressObservations } from './model.ts';

export function checkedProgressObservations(
  value: ProgressObservations | undefined,
  assigned: boolean,
): ProgressObservations | null {
  if (value === undefined) return null;
  if (value.v !== 1 || Object.keys(value).some((key) => key !== 'v' && key !== 'enqueued'))
    throw rejected('progressObservations.v must be 1 (no additional fields)');
  if (!assigned) throw rejected('progressObservations requires singleUnit or unitPlan');
  if (
    value.enqueued &&
    (value.enqueued.epoch.length > 64 ||
      !Number.isFinite(value.enqueued.at) ||
      value.enqueued.at < 0)
  )
    throw rejected('invalid progressObservations queue stamp');
  return {
    v: 1,
    ...(value.enqueued ? { enqueued: { epoch: value.enqueued.epoch, at: value.enqueued.at } } : {}),
  };
}
