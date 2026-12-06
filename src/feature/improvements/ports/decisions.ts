import type {
  DecisionAuthorization,
  DecisionBinding,
  DecisionContext,
  DecisionEdit,
} from '../types/decisions.ts';

export interface ImprovementDecisionComparisonPort {
  /** Owner verifies the saved comparison against these exact immutable snapshots. */
  verify(binding: DecisionBinding): Promise<{
    comparisonRef: string;
    finished: boolean;
    outcome: 'positive' | 'insufficient' | 'unsafe';
    winner: 'candidate' | null;
    decisivePairs: number;
    pValue: number;
    allPairsStrictlyBetter: boolean;
    allChecksKnown: boolean;
  }>;
}
export interface ImprovementDecisionEditorPort {
  preview(binding: DecisionBinding): DecisionEdit | Promise<DecisionEdit>;
  /** Synchronous, no publication: recheck all sources and validate full future config. */
  verify(edit: DecisionEdit): void;
}
export interface ImprovementDecisionAuthorizationPort {
  /** Checks actual rights on every call including receipt replay. Read never consumes consent. */
  authorize(context: DecisionContext, input: DecisionAuthorization): Promise<{ actor: string }>;
  /** One-use human consent bound to the full input; called only for a new write. */
  confirm(context: DecisionContext, input: DecisionAuthorization): Promise<void>;
}
