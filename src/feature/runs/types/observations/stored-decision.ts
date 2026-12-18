import type { ImplementationProgressDecision } from './decision.ts';
import type { UnitScope } from '../unit/model.ts';

/** The recommendation and its actual outcome share the attempt's existing durable record. */
export interface StoredProgressDecision extends ImplementationProgressDecision {
  /** The source writer and exact revisions to which this replacement is confined. */
  escalation?: {
    scope: UnitScope;
    baseSpecialist: string;
    requestedProvider: string | null;
    requestedModel: string | null;
    candidateIndex?: number;
    route?: import('../chains/chain-select.ts').SelectedRuntime;
    authority?: Pick<
      import('../../../swarm-config/types/index.ts').Specialist,
      'permissions' | 'allowCommands'
    >;
    specialist?: string;
    admissionId?: string;
  };
  mode: 'observe' | 'enforce';
  disposition:
    'observed' | 'unchanged' | 'awaiting_exit' | 'recovery' | 'human_only' | 'suppressed';
  budget?: { reserveMs: number; reason: string | null; roundsRemaining: number };
}
