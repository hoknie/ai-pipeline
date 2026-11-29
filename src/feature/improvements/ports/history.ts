import type { TerminalFact } from '../types/detection.ts';

/** Returns sanitized, terminal evidence, including late delivery results in the active window. */
export interface ImprovementHistoryPort {
  read(scope: {
    repository: string;
    pipeline: string;
    since: number;
    until: number;
  }): Promise<TerminalFact[]>;
}
