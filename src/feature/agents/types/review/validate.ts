import {
  REPAIR_AXES,
  REVIEW_ID_LIMIT,
  REVIEW_ITEMS_LIMIT,
  REVIEW_ORIGINS,
  REVIEW_SEVERITIES,
  REVIEW_TEXT_LIMIT,
  type ImplementationReport,
  type ReviewReport,
  type StrategyReport,
} from './protocol.ts';

const text = (value: unknown, limit = REVIEW_TEXT_LIMIT): boolean =>
  typeof value === 'string' && value.trim().length > 0 && [...value].length <= limit;
const list = (value: unknown): value is unknown[] =>
  Array.isArray(value) && value.length <= REVIEW_ITEMS_LIMIT;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function rows(value: unknown, fields: string[], ids = false): boolean {
  if (!list(value)) return false;
  const seen = new Set<string>();
  return value.every((item) => {
    if (
      !object(item) ||
      fields.some(
        (field) => !text(item[field], field === 'id' ? REVIEW_ID_LIMIT : REVIEW_TEXT_LIMIT),
      )
    )
      return false;
    if (ids) {
      if (typeof item.id !== 'string' || seen.has(item.id)) return false;
      seen.add(item.id);
    }
    return true;
  });
}

export function validateReviewData(report: {
  review?: ReviewReport;
  implementation?: ImplementationReport;
  strategy?: StrategyReport;
}): string | null {
  const { review, implementation, strategy } = report;
  if (review !== undefined) {
    const problem = validateReview(review);
    if (problem) return problem;
  }
  if (implementation !== undefined) {
    if (
      !object(implementation) ||
      !list(implementation.files) ||
      implementation.files.some((file) => !text(file)) ||
      !rows(implementation.resolutions, ['id', 'change', 'tests'], true) ||
      !list(implementation.checks)
    )
      return 'implementation needs bounded files, resolutions and checks with non-empty evidence';
    if (
      implementation.risks !== undefined &&
      !rows(implementation.risks, ['id', 'scenario', 'expected', 'evidence'], true)
    )
      return 'invalid risk matrix';
    for (const { proof } of implementation.resolutions) {
      const issue = validateMatrix(proof?.matrix);
      if (issue) return issue;
      if (
        proof !== undefined &&
        (!object(proof) ||
          !text(proof.before) ||
          !text(proof.neighbor) ||
          (proof.check === undefined) === (proof.staticReason === undefined) ||
          !(proof.check !== undefined ? text(proof.check) : text(proof.staticReason)))
      )
        return 'repair proof needs before, neighbor and exactly one check or staticReason';
    }
    const seen = new Set<string>();
    for (const check of implementation.checks) {
      if (!object(check)) return 'invalid check';
      const reference = 'receiptId' in check;
      if (
        reference
          ? !text(check.receiptId, REVIEW_ID_LIMIT) ||
            Object.keys(check).some((key) => key !== 'receiptId')
          : !text(check.command) ||
            !text(check.evidence) ||
            !['passed', 'failed'].includes(check.result as string)
      )
        return 'invalid check result or receipt reference';
      const key = reference ? `receipt:${check.receiptId}` : `command:${check.command}`;
      if (seen.has(key)) return 'duplicate check command or receipt ID';
      seen.add(key);
    }
  }
  if (
    strategy !== undefined &&
    (!object(strategy) ||
      !text(strategy.summary) ||
      !rows(strategy.slices, ['title', 'acceptance']) ||
      strategy.slices.length === 0)
  )
    return 'strategy needs a summary and 1 to 50 slices with acceptance criteria';
  if (
    strategy?.changes !== undefined &&
    (!rows(strategy.changes, ['cause', 'failed', 'replacement', 'test']) ||
      strategy.changes.some((c) => !text(c.cause, REVIEW_ID_LIMIT)))
  )
    return 'invalid strategy changes';
  if ([review, implementation, strategy].filter((value) => value !== undefined).length > 1)
    return 'review, implementation and strategy are mutually exclusive';
  return null;
}

function validateReview(review: ReviewReport) {
  if (
    !object(review) ||
    !rows(review.findings, ['id', 'file', 'scenario', 'expected', 'evidence', 'reason'], true) ||
    !rows(review.resolved, ['id', 'evidence'], true)
  )
    return 'review needs bounded findings/resolved with unique IDs and non-empty evidence';
  if (review.familyChecks !== undefined && !rows(review.familyChecks, ['id', 'evidence'], true))
    return 'invalid familyChecks';
  if (review.coverage !== undefined && !rows(review.coverage, ['id', 'evidence'], true))
    return 'invalid risk coverage';
  if (
    review.matrix !== undefined &&
    (!rows(
      review.matrix,
      ['id', 'invariant', 'normal', 'negative', 'transition', 'recovery'],
      true,
    ) ||
      !review.matrix.length ||
      review.matrix.length > 8)
  )
    return 'invalid independent matrix';
  if (
    review.boundaries !== undefined &&
    (!rows(review.boundaries, ['id', 'evidence'], true) || review.boundaries.length > 8)
  )
    return 'invalid boundary evidence';
  if (
    review.finalCheck !== undefined &&
    (!object(review.finalCheck) ||
      !text(review.finalCheck.evidence) ||
      (review.finalCheck.result !== undefined &&
        !['approve', 'reject'].includes(review.finalCheck.result)))
  )
    return 'invalid final check';
  for (const finding of review.findings) {
    if (finding.cause !== undefined && !text(finding.cause, REVIEW_ID_LIMIT))
      return 'invalid cause';
    if (
      finding.justification !== undefined &&
      !rows([finding.justification], ['requirement', 'impact', 'baseline', 'control'])
    )
      return 'invalid justification';
    if (finding.relatedTo !== undefined && !text(finding.relatedTo, REVIEW_ID_LIMIT))
      return 'invalid related finding';
    if (!REVIEW_SEVERITIES.includes(finding.severity) || !REVIEW_ORIGINS.includes(finding.origin))
      return 'invalid finding severity or origin';
    if (review.resolved.some((item) => item.id === finding.id))
      return `finding ${finding.id} is both open and resolved`;
  }
  return null;
}

function validateMatrix(matrix: unknown) {
  if (matrix !== undefined) {
    if (
      !object(matrix) ||
      Object.keys(matrix).length !== REPAIR_AXES.length ||
      REPAIR_AXES.some((axis) => {
        const row = matrix[axis];
        return (
          !object(row) ||
          !rows([row], ['test', 'before', 'after']) ||
          (row.check !== undefined && !text(row.check)) ||
          Object.keys(row).some((k) => !['test', 'before', 'after', 'check'].includes(k))
        );
      })
    )
      return 'invalid proof.matrix: supply original, control, variant, transition and recovery with test, before and after';
  }
  return null;
}
