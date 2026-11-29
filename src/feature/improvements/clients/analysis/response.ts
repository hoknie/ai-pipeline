import { z } from 'zod';
import { invalid } from '../../../../platform/errors/index.ts';
import type { AnalysisResponse, HypothesisTarget } from '../../types/entities.ts';

const identifier = z.string().trim().min(1).max(256);
export const analysisResponseSchema = z
  .object({
    patternId: identifier,
    sourceIds: z.array(identifier).min(2).max(100),
    hypothesis: z.string().trim().min(1).max(4000),
    target: z
      .object({
        pipeline: identifier,
        step: identifier,
        changeKind: z.enum(['additional_prompt', 'skill_reference']),
      })
      .strict(),
    predictedSignal: z
      .object({
        code: z.enum(['review_return', 'rejection', 'apply_conflict', 'attempt_limit']),
        direction: z.enum(['increase', 'decrease']),
      })
      .strict(),
  })
  .strict();

export interface AnalysisResponseContext {
  patternId: string;
  sources: readonly { sourceId: string; rootId: string }[];
  minIndependentRoots: number;
  /** Existing pipeline/step pairs with the change kinds permitted for each. */
  targets: readonly HypothesisTarget[];
  changes: readonly HypothesisTarget['changeKind'][];
}

/** Parses untrusted structured output; authoritative entity IDs and revisions are never model input. */
export function parseAnalysisResponse(
  value: unknown,
  context: AnalysisResponseContext,
): AnalysisResponse {
  const parsed = analysisResponseSchema.safeParse(value);
  if (!parsed.success)
    throw invalid('improvements.analysis.response', 'Invalid analysis response structure');
  const response = parsed.data;
  if (response.patternId !== context.patternId)
    throw invalid('improvements.analysis.response', 'Analysis pattern does not match snapshot');
  const sources = new Map(context.sources.map((source) => [source.sourceId, source.rootId]));
  const roots = response.sourceIds.map((id) => sources.get(id));
  if (
    new Set(response.sourceIds).size !== response.sourceIds.length ||
    roots.some((root) => !root) ||
    !Number.isSafeInteger(context.minIndependentRoots) ||
    context.minIndependentRoots < 2 ||
    new Set(roots).size < context.minIndependentRoots
  )
    throw invalid(
      'improvements.analysis.response',
      'Independent snapshot source references required',
    );
  if (
    !context.changes.includes(response.target.changeKind) ||
    !context.targets.some(
      (target) =>
        target.pipeline === response.target.pipeline &&
        target.step === response.target.step &&
        target.changeKind === response.target.changeKind,
    )
  )
    throw invalid('improvements.analysis.response', 'Unknown or disallowed analysis target');
  return response;
}
