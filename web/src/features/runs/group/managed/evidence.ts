import type {
  ManagedStepView,
  ManagedCheckView,
} from '../../../../../../src/feature/runs/types/index.ts';
import type { AttemptView } from '../../../../shared/api/types.ts';

export type EvidenceHref = (step: string, attempt: number, receipt?: string) => string;

export function attemptAt(
  attempts: AttemptView[],
  step: string | null | undefined,
  seq: number | null,
) {
  return attempts.find((attempt) => attempt.seq === seq && attempt.stepId === step);
}

export function receiptAt(
  managed: ManagedStepView | null,
  attempt: AttemptView | undefined,
  id: string,
): ManagedCheckView | undefined {
  if (!attempt || managed?.step !== attempt.stepId) return undefined;
  return managed.checks.find((check) => check.id === id && check.attempt === attempt.seq);
}
