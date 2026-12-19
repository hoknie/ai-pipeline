import { checkFamilies, checkFamilyAudit } from './families.ts';
import {
  blocksReview,
  type ImplementationReport,
  type ReviewAssignment,
  type ReviewFinding,
  type ReviewReport,
} from '../../../agents/types/index.ts';
import type { Attempt } from '../attempt.ts';

export function caseContext(history: Attempt[], attempts: Attempt[], implementation?: Attempt) {
  const seq = history.at(-1)?.input.review?.revision?.implementationSeq;
  const base = attempts.find((a) => a.seq === seq)?.report?.reviewHead;
  const head = implementation?.report?.reviewHead;
  const closedIds = [
    ...new Set(history.flatMap((a) => a.report!.review!.resolved.map((r) => r.id))),
  ];
  return {
    ...(base && head ? { diff: { base, head } } : {}),
    ...(closedIds.length ? { closedIds } : {}),
  };
}

/** Only immutable fields of a risk in the assigned revision can be restored.
 * Current evidence and proofs always come from the reporting worker. */
export function inheritRiskFields(attempt: Attempt, implementation: ImplementationReport) {
  const review = attempt.input.review;
  const prior = review?.implementation?.risks;
  if (
    review?.role !== 'implementation' ||
    !review.protocol ||
    !prior?.length ||
    !Array.isArray(implementation.risks)
  )
    return implementation;
  const byId = new Map(prior.map((r) => [r.id, r]));
  return {
    ...implementation,
    risks: implementation.risks.map((r) => {
      const original = byId.get(r?.id);
      return original
        ? {
            ...r,
            scenario: r.scenario === '' ? original.scenario : r.scenario,
            expected: r.expected === '' ? original.expected : r.expected,
          }
        : r;
    }),
  };
}

export function checkRepairs(
  assignment: ReviewAssignment,
  findings: ReviewFinding[],
  report: ImplementationReport,
  unit: boolean,
) {
  if (!report.risks?.length)
    return 'supply implementation.risks with scenarios, expected outcomes and evidence';
  if (!unit)
    for (const old of assignment.implementation?.risks ?? []) {
      if (
        !report.risks.some(
          (r) => r.id === old.id && r.scenario === old.scenario && r.expected === old.expected,
        )
      )
        return `retain risk ${old.id} with its original scenario and expected outcome`;
    }
  for (const f of findings.filter(
    (f) =>
      blocksReview(f) || (assignment.familyMatrix && report.resolutions.some((r) => r.id === f.id)),
  )) {
    const proof = report.resolutions.find((r) => r.id === f.id)?.proof;
    if (!proof)
      return `missing repair proof for ${f.id}: before, neighbor and check or staticReason`;
    if (
      proof.check !== undefined &&
      !report.checks.some(
        (c) => c.receiptId === proof.check || (c.result === 'passed' && c.command === proof.check),
      )
    )
      return `repair proof for ${f.id} must reference a passed command or receipt in this implementation`;
  }
  return assignment.familyMatrix ? checkFamilies(findings, report) : null;
}

export function checkCases(history: Attempt[], assignment: ReviewAssignment, report: ReviewReport) {
  const familyProblem = checkFamilyAudit(assignment.implementation, report);
  if (familyProblem) return familyProblem;
  const matrix = assignment.implementation?.risks ?? [];
  const coverage = report.coverage ?? [];
  if (
    !matrix.length ||
    matrix.length !== coverage.length ||
    matrix.some((r) => !coverage.some((c) => c.id === r.id))
  )
    return 'review.coverage must verify every implementation risk ID exactly once';
  const known = new Map(
    history.flatMap((a) => a.report!.review!.findings.map((f) => [f.id, f] as const)),
  );
  const earlier = new Set(known.keys());
  for (const f of report.findings) {
    const original = known.get(f.id);
    if (original) {
      if (
        original.scenario !== f.scenario ||
        original.expected !== f.expected ||
        original.relatedTo !== f.relatedTo
      )
        return `immutable scenario, expected and relatedTo for ${f.id}: verify closure separately and link a new ID via relatedTo`;
      continue;
    }
    if (f.relatedTo && !earlier.has(f.relatedTo))
      return `unknown relatedTo for ${f.id}: link a prior finding`;
    if (assignment.audit) earlier.add(f.id);
    for (const prior of known.values()) {
      if (prior.scenario === f.scenario && prior.expected === f.expected && prior.file === f.file)
        return `reuse ${prior.id} for the same case`;
    }
  }
  return null;
}

/** Each linked family keeps its own streak, even when another blocker closes. */
export function repeatCases(history: Attempt[], resets: Attempt[], threshold: number) {
  const roots = new Map<string, string>();
  let streak = new Map<string, number>();
  let previous = 0;
  for (const attempt of history) {
    if (resets.some((a) => a.seq > previous && a.seq < attempt.seq)) streak.clear();
    const next = new Map<string, number>();
    for (const f of attempt.report!.review!.findings) {
      const root = (f.relatedTo && roots.get(f.relatedTo)) || f.id;
      roots.set(f.id, root);
      if (blocksReview(f)) next.set(root, (streak.get(root) ?? 0) + 1);
    }
    previous = attempt.seq;
    streak = next;
  }
  return [...streak].filter(([, count]) => count > threshold).map(([id]) => id);
}
