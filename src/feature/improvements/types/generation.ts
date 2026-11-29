import type {
  AnalysisFact,
  AnalysisInput,
  AnalyzerGuarantee,
  AnalyzerResponse,
} from './analysis.ts';
import type { Hypothesis } from './entities.ts';

/** Exactly one edit; scope and evidence are supplied by the trusted hypothesis. */
export type GenerationOperation =
  | { kind: 'additional_prompt'; text: string }
  | { kind: 'skill_reference'; skill: string; replaces?: string };

export interface GenerationOutput {
  schemaVersion: 1;
  operation: GenerationOperation;
}

export interface GenerationInput extends AnalysisInput {
  hypothesis: Hypothesis;
  /** Frozen executable baseline, not a path into the user's working tree. */
  baseSnapshot: string;
  /** Trusted, minimal editable context; excludes runtime environment and MCP credentials. */
  generationContext?: AnalysisFact;
}

export interface GeneratorRequest extends GenerationInput {
  guarantee: AnalyzerGuarantee;
  maxOutputBytes: number;
}

export type GeneratorGuarantee = AnalyzerGuarantee;
/** Output stays untrusted until parseGenerationResponse and materialization succeed. */
export type GeneratorResponse = AnalyzerResponse;
