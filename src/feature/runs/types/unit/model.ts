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
  admissionId: string;
  attemptSeq: number;
  generation: number | null;
  elapsedMs: number;
  revoked: boolean;
  exited: boolean;
  spawned: boolean;
  pendingExit?: AttemptExit;
}

export interface SingleUnitState extends SingleUnitDescriptor {
  spentMs: number;
  admissions: UnitAdmission[];
}

export interface SingleUnitView extends SingleUnitDescriptor {
  owner: Omit<UnitAdmission, 'elapsedMs' | 'pendingExit'> | null;
  limitMs: number;
  spentMs: number;
  remainingMs: number;
}
