import type { AnalysisResult } from './analysis.ts';
import type { GenerationInput, GeneratorRequest } from './generation.ts';

/** Trusted frozen context; model output never supplies scope or evidence. */
export interface GenerationCallInput extends GenerationInput {
  maxInputBytes?: number;
  maxOutputBytes?: number;
}

export type GenerationRequest = GeneratorRequest;

export interface GenerationCallRecord extends AnalysisResult {
  fingerprint: string;
  admissionKey?: string;
  model?: string;
}

export type GenerationDispatchGuard = () => boolean | 'paused' | Promise<boolean | 'paused'>;
export const GENERATION_MAX_INPUT_BYTES = 65_536;
export const GENERATION_MAX_OUTPUT_BYTES = 65_536;
