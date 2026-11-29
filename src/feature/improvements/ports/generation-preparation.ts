import type { Hypothesis } from '../types/entities.ts';
import type { GenerationOperation, GenerationOutput } from '../types/generation.ts';
import type { GenerationIntent } from '../types/generation-intent.ts';
import type { AnalysisInput } from '../types/analysis.ts';

/** Trusted application adapters; all materialization is over immutable copies. */
export interface GenerationPreparationPort {
  baseline(hypothesis: Hypothesis): GenerationIntent['base'];
  materialize(
    hypothesis: Hypothesis,
    base: GenerationIntent['base'],
    operation: GenerationOperation,
  ): string | Promise<string>;
  validate(value: unknown): GenerationOutput;
  policy(hypothesis: Hypothesis): {
    revision: string;
    allowed: boolean;
    reason?: string;
    minRoots: number;
    selection?: AnalysisInput['selection'];
  };
}
