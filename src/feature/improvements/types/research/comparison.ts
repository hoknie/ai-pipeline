/** Public facts supplied by the experiment owner; no executable inputs or snapshots. */
export interface ResearchComparison {
  status: string;
  reason: string;
  winner: string | null;
  baseline: string;
  candidate: string;
  wins: number;
  losses: number;
  ties: number;
  unknown: number;
  pValue: number;
  significant: boolean;
  sameInput: boolean;
  minimumPairs: number;
  significanceLevel: number;
  pairs: {
    repetition: number;
    baselineRunId: string | null;
    candidateRunId: string | null;
    outcome: 'win' | 'loss' | 'tie' | 'unknown';
  }[];
}
