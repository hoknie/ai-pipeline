import type { ContinuationFacts } from './continuation-facts.ts';

/** A disposable projection, not an additional journal or an executable plan. */
export interface ContinuationEnvelope {
  version: 1;
  provenance: {
    channel: 'daemon';
    run: string;
    group: string;
    step: string;
    afterSeq: number;
    /** Full-array decision range captured for this delivery. */
    decisionCount?: number;
    /** Issued single-unit cursor, retained when disposable records are omitted on save. */
    cursor?: ContinuationRecord['value'];
    generation: number | null;
    mode: 'full' | 'delta';
  };
  records: ContinuationRecord[];
  facts?: ContinuationFacts;
}

export interface ContinuationRecord {
  kind: 'requirements' | 'decision' | 'cursor' | 'review' | 'handoff' | 'message';
  /** The canonical source remains available through scoped worker history reads. */
  source: {
    kind: 'task' | 'decision' | 'attempt' | 'review' | 'human-message';
    scope?: 'original' | 'group' | 'instructions';
    index?: number;
    seq?: number;
    /** Timestamp of the original direct human interruption, not the projection time. */
    at?: number;
    generation?: number | null;
    revision?: unknown;
    /** Distance from the delivery cursor, not evidence of freshness. */
    age?: number;
  };
  authority: 'canonical' | 'model-advisory';
  value: unknown;
}
