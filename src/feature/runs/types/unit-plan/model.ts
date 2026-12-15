import type { SingleUnitState } from '../unit/model.ts';

/** Creation-only opt-in. Requirements are daemon-owned source addresses, not planner claims. */
export interface UnitPlanPolicy {
  v: 1;
  stepId: string;
}
export interface PlanUnit {
  id: string;
  unitRevision: string;
  goal: string;
  scope: string[];
  criteria: string[];
  requirementRefs: string[];
  findingRefs: string[];
  dependsOn: string[];
  checkIds: string[];
}
export interface PlanRevision {
  v: 1;
  revision: string;
  parentRevision: string | null;
  sourceRef: string;
  units: PlanUnit[];
  finalCheckIds: string[];
}
export interface PlannedUnit {
  unitId: string;
  status: 'planned' | 'active' | 'checking' | 'accepted' | 'blocked';
  criteria: string[];
  reason?: string;
  handoff?: { seq: number; revision: string; receiptIds: string[]; submission?: UnitSubmission };
}
/** Git facts authenticated under the commit lease, never supplied by a worker. */
export interface UnitSubmission {
  head: string;
  content: string;
  paths: string[];
}
export interface UnitPlanState {
  /** Final-check cost of superseded revisions; current revision remains in final.spentMs. */
  finalSpentMs?: number;
  final?: {
    status: 'pending' | 'running' | 'failed' | 'passed';
    attempt: number;
    startedAt: number;
    reservedMs: number;
    spentMs: number;
    receiptIds: string[];
    reason?: string;
  };
  revision: PlanRevision;
  cursor: number;
  units: PlannedUnit[];
  /** Immutable accepted revisions and their evidence, including superseded results. */
  history: { revision: PlanRevision; units: PlannedUnit[] }[];
  /** Completed assignments retain their own admissions, history and wallet. */
  assignments: SingleUnitState[];
}

export function planSourceRef(runId: string, groupId: string): string {
  return `run:${runId}/group:${groupId}/task`;
}
