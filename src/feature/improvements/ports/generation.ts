import type {
  GenerationInput,
  GeneratorGuarantee,
  GeneratorRequest,
  GeneratorResponse,
} from '../types/generation.ts';

export interface GeneratorPort {
  /** Local capability check; no paid call and no fallback model. */
  guarantee(input: GenerationInput): GeneratorGuarantee | null;
  /** Enforce bounds, stop on abort, use no tools and never retry implicitly. */
  generate(input: GeneratorRequest, signal: AbortSignal): Promise<GeneratorResponse>;
}
