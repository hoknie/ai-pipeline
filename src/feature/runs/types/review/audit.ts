import {
  blocksReview,
  type ReviewAudit,
  type ReviewAssignment,
  type ReviewReport,
  type StrategyReport,
} from '../../../agents/types/index.ts';
import type { Attempt } from '../attempt.ts';

/** One occurrence per rejected implementation, irrespective of how many examples were reported. */
export function causeHistory(history: Attempt[]) {
  const causes = new Map<string, ReviewAudit['causes'][number]>();
  let recurring: string[] = [];
  for (const attempt of history) {
    const seen = new Set<string>();
    for (const f of attempt.report!.review!.findings) {
      if (!f.cause) continue;
      const row = causes.get(f.cause) ?? { cause: f.cause, ids: [] as string[], rounds: 0 };
      if (!row.ids.includes(f.id)) row.ids.push(f.id);
      if (blocksReview(f) && !seen.has(f.cause)) {
        row.rounds++;
        seen.add(f.cause);
      }
      causes.set(f.cause, row);
    }
    recurring = [...seen].filter((key) => causes.get(key)!.rounds > 1);
  }
  return { causes: [...causes.values()], recurring };
}

export function reviewAudit(
  attempts: Attempt[],
  reviewer: string,
  history: Attempt[],
): ReviewAudit {
  const matrix =
    attempts.find(
      (a) =>
        a.stepId === reviewer &&
        a.input.review?.audit?.stage === 'design' &&
        a.status === 'finished' &&
        a.report?.handoff === 'accepted' &&
        a.report.verdict === 'done',
    )?.report?.review?.matrix ?? [];
  return {
    stage: matrix.length ? (history.length ? 'delta' : 'full') : 'design',
    matrix,
    ...causeHistory(history),
  };
}

export function checkDesign(report: ReviewReport) {
  if (
    !report.matrix?.length ||
    report.findings.length ||
    report.resolved.length ||
    report.familyChecks ||
    report.boundaries ||
    report.finalCheck ||
    report.coverage
  )
    return 'independent design requires only review.matrix and empty findings and resolved';
  for (const row of report.matrix) {
    if (
      new Set([row.normal, row.negative, row.transition, row.recovery].map((s) => s.trim()))
        .size !== 4
    )
      return 'supply four distinct cases per invariant';
  }
  return null;
}

export function checkAudit(a: ReviewAssignment, report: ReviewReport, done: boolean) {
  const audit = a.audit!;
  if (report.matrix) return 'cannot replace the independent matrix';
  const proof = report.boundaries ?? [];
  if (
    !audit.matrix.length ||
    proof.length !== audit.matrix.length ||
    audit.matrix.some((x) => !proof.some((y) => x.id === y.id))
  )
    return 'review.boundaries must verify every independent invariant exactly once';
  for (const f of report.findings) {
    const old = audit.causes.find((c) => c.ids.includes(f.id));
    if (old && f.cause !== old.cause) return 'immutable cause for ' + f.id;
    if (blocksReview(f) && (!f.cause || !f.justification))
      return 'missing cause or justification for ' + f.id;
  }
  if (report.finalCheck?.result && report.finalCheck.result !== (done ? 'approve' : 'reject'))
    return 'review.finalCheck contradicts the verdict';
  if (done && !report.finalCheck)
    return 'review.finalCheck must independently verify the original contract and adjacent risks';
  return null;
}

export function checkStrategy(a: ReviewAssignment, s: StrategyReport) {
  const repeated = a.audit?.recurring ?? [];
  if (!repeated.length) return null;
  const changes = s.changes ?? [];
  if (
    changes.length !== repeated.length ||
    repeated.some(
      (key) => !changes.some((c) => c.cause === key && c.failed.trim() !== c.replacement.trim()),
    )
  )
    return 'strategy.changes must change method and verification for each recurring cause';
  return null;
}
