import type {
  AnalysisInput,
  AnalysisRecord,
  AnalyzerGuarantee,
  AnalyzerResponse,
} from '../types/analysis.ts';
import { canonical } from '../types/canonical.ts';
import { isAppError } from '../../../platform/errors/index.ts';
import type { AnalysisResponse, HypothesisTarget, Problem } from '../types/entities.ts';

export interface ValidationContext {
  repository: string;
  pipeline: string;
  patternId: string;
  sources: { sourceId: string; rootId: string }[];
  minIndependentRoots: number;
  targets: readonly HypothesisTarget[];
  changes: readonly HypothesisTarget['changeKind'][];
}

export function analysisSourceChanged(
  problem: Problem,
  read?: (scope: { repository: string; pipeline: string }) => Record<string, string>,
): boolean {
  if (!read) return false;
  try {
    return (
      canonical(problem.sourceVersions) !== canonical({ normalization: '1', ...read(problem) })
    );
  } catch {
    return true; // Broken or removed source is drift, not malformed model output.
  }
}

/** A known model refusal does not prove zero usage; only local input rejection does. */
export function analysisFailure(error: unknown, aborted: boolean, cancelled: boolean) {
  const unsent = isAppError(error) && error.code === 'improvements.analysis_input';
  const status: AnalysisRecord['status'] = unsent ? 'failed' : 'unknown';
  const code = unsent
    ? 'improvements.analysis_input'
    : aborted
      ? cancelled
        ? 'improvements.analysis_aborted'
        : 'improvements.analysis_timeout'
      : isAppError(error) && error.code === 'improvements.analysis_model_unavailable'
        ? error.code
        : 'improvements.analysis_unknown';
  return { unsent, status, code };
}

/** false means stale facts; paused means the same unsent intent may resume. */
export type AnalysisDispatchGuard = () => boolean | 'paused' | Promise<boolean | 'paused'>;

export function resumable(record: AnalysisRecord): boolean {
  return (
    record.status === 'refused' &&
    [
      'improvements.analysis_paused',
      'improvements.analysis_aborted',
      'improvements.analysis_stale',
    ].includes(record.reason?.code ?? '')
  );
}

export function measuredUsage(result: AnalyzerResponse, bound: AnalyzerGuarantee) {
  const cost =
    result.cost !== null &&
    Number.isFinite(result.cost) &&
    result.cost >= 0 &&
    result.cost <= bound.upperBound
      ? result.cost
      : null;
  const tokens =
    result.tokens !== null &&
    Number.isSafeInteger(result.tokens) &&
    result.tokens >= 0 &&
    result.tokens <= bound.upperBoundTokens
      ? result.tokens
      : null;
  return { cost, tokens };
}

export function bounded(value: AnalyzerGuarantee | null): value is AnalyzerGuarantee {
  return (
    value !== null &&
    value.guaranteed &&
    value.model.length > 0 &&
    Number.isFinite(value.upperBound) &&
    value.upperBound > 0 &&
    Number.isSafeInteger(value.upperBoundTokens) &&
    value.upperBoundTokens > 0 &&
    Number.isFinite(value.timeoutMs) &&
    value.timeoutMs > 0 &&
    value.timeoutMs <= 2_147_483_647
  );
}

export function sameRefusedInput(record: AnalysisRecord, input: AnalysisInput): boolean {
  if (record.status !== 'refused') return false;
  const { policyRevision: _revision, selection: _selection, facts, ...scope } = input;
  const {
    policyRevision: _oldRevision,
    selection: _oldSelection,
    facts: oldFacts,
    ...oldScope
  } = JSON.parse(record.fingerprint) as AnalysisInput;
  // A refusal never dispatched. A retry may drop expired evidence, not replace or add it.
  if (!Array.isArray(facts) || !Array.isArray(oldFacts))
    return canonical(scope) === canonical(oldScope) && canonical(facts) === canonical(oldFacts);
  const previous = new Set(oldFacts.map((fact) => canonical(fact)));
  return (
    canonical(scope) === canonical(oldScope) && facts.every((fact) => previous.has(canonical(fact)))
  );
}
