import type { CheckReadDependencies } from '../check-reads.ts';
import type { RunVerificationService } from '../service.ts';
import type { VerificationExecutionPort } from '../../../ports/verification/execution.ts';
import type { ObservationClockPort } from '../../../ports/observations/clock.ts';

export interface RunChecksDependencies extends CheckReadDependencies {
  checkFailureFingerprint?: (diagnostic: unknown, checkId: string) => string | null;
  observationClock?: ObservationClockPort;
  verification: RunVerificationService;
  execution?: VerificationExecutionPort;
  now(): number;
}
