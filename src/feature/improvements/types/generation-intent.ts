/** Immutable admission base. Result snapshots are stored in Candidate, not active files. */
export interface GenerationIntent {
  id: string;
  improvementId: string;
  hypothesisId: string;
  policyRevision: string;
  base: {
    snapshot: string;
    version: string;
    materializationData?: string;
    context?: import('./analysis.ts').AnalysisFact;
  };
  status: 'prepared' | 'published' | 'duplicate' | 'failed' | 'stale' | 'suppressed';
  candidateId?: string;
  reason?: string;
  detail?: string;
  operation?: import('./generation.ts').GenerationOperation;
  previousDecisions?: string[];
}
