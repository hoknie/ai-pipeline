import type { ImprovementReason } from './state.ts';

/** Facts have already been sanitized by the detector. No raw agent logs or credentials. */
export type AnalysisFact =
  | null
  | boolean
  | number
  | string
  | AnalysisFact[]
  | {
      [key: string]: AnalysisFact;
    };

export interface AnalysisInput {
  id: string;
  repository: string;
  pipeline: string;
  policyRevision: string;
  patternId: string;
  /** Effective model selection; a bounded adapter must not silently choose another provider. */
  selection?: { agent: string; provider: string | null; model: string };
  facts: AnalysisFact;
}

export interface AnalyzerGuarantee {
  /** Stable adapter/model identity, included in the reservation fingerprint. */
  model: string;
  upperBound: number;
  upperBoundTokens: number;
  timeoutMs: number;
  /** Both usage bounds and timeout must be provider-enforced. */
  guaranteed: boolean;
}

export interface AnalyzerRequest extends AnalysisInput {
  guarantee: AnalyzerGuarantee;
  maxOutputBytes: number;
}

export interface AnalyzerResponse {
  response: unknown;
  cost: number | null;
  tokens: number | null;
}

export type AnalysisStatus =
  'prepared' | 'running' | 'completed' | 'unavailable' | 'refused' | 'unknown' | 'failed';

export interface AnalysisResult {
  id: string;
  status: AnalysisStatus;
  reason?: ImprovementReason;
  /** Untrusted, bounded JSON: the caller must validate before changing improvement state. */
  response?: unknown;
}

export interface AnalysisRecord extends AnalysisResult {
  fingerprint: string;
  admissionKey?: string;
}

export const ANALYSIS_MAX_INPUT_BYTES = 65_536;
export const ANALYSIS_MAX_OUTPUT_BYTES = 65_536;
