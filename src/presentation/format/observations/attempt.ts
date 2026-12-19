import type { ObservationsView } from '../../../feature/runs/types/index.ts';
import { formatManagedStep } from './managed.ts';

export function formatObservations(view: ObservationsView): string {
  const d = view.decision;
  const repair = view.escalation;
  return [
    `Attempt observations v1: ${view.runId}/${view.group}/${view.attempt ?? 'none'} (${view.status})`,
    `Clock: monotonic daemon reception time; epochs are not joined.`,
    `Unknown: ${view.unknownFields.join(', ') || 'none'}. Unknown is not zero or lack of progress.`,
    `Process, tool, check and wait durations overlap; do not add them. Activity is not quality or progress.`,
    ...(view.managed ? formatManagedStep(view.managed) : []),
    ...(d
      ? [
          `Implementation progress (${d.mode}): ${d.class}. ${d.reason}`,
          `Proposed: ${d.action}; disposition: ${d.disposition}.${d.budget?.reason ? ` Budget: ${d.budget.reason}.` : ''}`,
          `Evidence: ${d.refs.join(', ') || 'none'}. Decision: ${d.id}`,
        ]
      : []),
    ...(repair
      ? [
          `Unit escalation: ${repair.reason}`,
          `Requested provider/model: ${repair.requestedProvider ?? 'unknown'}/${repair.requestedModel ?? 'unknown'}. Actual: ${repair.actualProvider ?? 'unknown'}/${repair.actualModel ?? 'unknown'}.`,
          `Budget delta: attempts=${repair.budgetDelta.attempts}, tokens=${repair.budgetDelta.tokens ?? 'unknown'}, timeMs=${repair.budgetDelta.timeMs ?? 'unknown'}.`,
        ]
      : []),
    ...(view.observations ? [JSON.stringify(view.observations, null, 2)] : []),
  ].join('\n');
}
