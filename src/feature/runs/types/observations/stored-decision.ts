import type { ImplementationProgressDecision } from './decision.ts';

/** The recommendation and its actual outcome share the attempt's existing durable record. */
export interface StoredProgressDecision extends ImplementationProgressDecision {
  mode: 'observe' | 'enforce';
  disposition:
    'observed' | 'unchanged' | 'awaiting_exit' | 'recovery' | 'human_only' | 'suppressed';
  budget?: { reserveMs: number; reason: string | null; roundsRemaining: number };
}
