import type {
  AnalysisInput,
  AnalyzerGuarantee,
  AnalyzerRequest,
  AnalyzerResponse,
} from '../types/analysis.ts';

export interface AnalyzerPort {
  /** Local capability check only; null means no model with enforceable bounds is available. */
  guarantee(input: AnalysisInput): AnalyzerGuarantee | null;
  /** Must enforce the supplied bounds and stop on abort; no implicit adapter retries. */
  analyze(input: AnalyzerRequest, signal: AbortSignal): Promise<AnalyzerResponse>;
}
