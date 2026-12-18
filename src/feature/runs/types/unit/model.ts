import type { StepInput } from '../../../agents/types/index.ts';
import type { AttemptExit } from './exit.ts';

export interface SingleUnitDescriptor {
  v: 1;
  stepId: string;
  unitId: string;
  planRevision: string;
  unitRevision: string;
  inputRev: string;
  budgetMs: number;
}

export type UnitScope = NonNullable<StepInput['singleUnit']>;

export interface UnitAdmission {
  /** Binds a single paid repair to its immutable source; retained after unit handoff. */
  escalation?: { decisionId: string; sourceSeq: number; candidateIndex: number };
  assignment?: SingleUnitDescriptor;
  admissionId: string;
  attemptSeq: number;
  generation: number | null;
  elapsedMs: number;
  revoked: boolean;
  exited: boolean;
  spawned: boolean;
  /** Observed CLI initialization, distinct from the ID requested in buildLaunch. */
  observedSessionId?: string;
  sessionMismatch?: boolean;
  pendingExit?: AttemptExit;
  reservedMs?: number;
  deadlineAt?: number;
  runtimeExited?: boolean;
  tokenUsageKnown?: boolean;
  finalTokens?: number;
}

export interface SingleUnitState extends SingleUnitDescriptor {
  /** A proven pre-task refusal may change generation once, never grant a new wallet. */
  resumeFallbackUsed?: boolean;
  spentMs: number;
  admissions: UnitAdmission[];
  continuation?: {
    firstAdmittedAt: number;
    continuations: number;
    intentSeq?: number;
    reason?: string;
    stopReason?: string;
  };
}

export interface SingleUnitView extends SingleUnitDescriptor {
  continuation?: SingleUnitState['continuation'];
  owner: Omit<UnitAdmission, 'elapsedMs' | 'pendingExit'> | null;
  limitMs: number;
  spentMs: number;
  remainingMs: number;
}
