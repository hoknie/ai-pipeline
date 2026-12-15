import type { ObservationsView } from '../../../feature/runs/types/index.ts';

export function formatObservations(view: ObservationsView): string {
  return [
    `Attempt observations v1: ${view.runId}/${view.group}/${view.attempt ?? 'none'} (${view.status})`,
    `Clock: monotonic daemon reception time; epochs are not joined.`,
    `Unknown: ${view.unknownFields.join(', ') || 'none'}. Unknown is not zero or lack of progress.`,
    `Process, tool, check and wait durations overlap; do not add them. Activity is not quality or progress.`,
    ...(view.observations ? [JSON.stringify(view.observations, null, 2)] : []),
  ].join('\n');
}
