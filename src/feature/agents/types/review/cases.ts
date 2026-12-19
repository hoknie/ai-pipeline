import type { ImplementationReport, ReviewAssignment } from './protocol.ts';

export const riskPlan =
  'Plan a small risk matrix before changes. For each affected invariant give a stable case ID, scenario, expected observable result and test. Pair allowed and denied paths, current vs viewed state, retry after failure, single vs concurrent or boundary counts, unknown vs zero and the actual localized UI where relevant. Follow data across layers.';

export const reproductionPlan =
  'Before changing implementation, map each failure class to every affected producer, consumer, mode and lifecycle state. Start with targeted reproducing tests on the unchanged baseline. Cover original failure, valid inverse control, alternate path (parameterize all sibling routes), state transition and failure/retry recovery. Check actual assertions, not setup errors. Rerun the same cases after fixes. For plans use decision examples and section references. Reuse verified unchanged evidence; inspect only affected paths unless a new risk warrants more.';

export function caseInstructions(a: ReviewAssignment) {
  if (a.role === 'recovery')
    return (
      riskPlan +
      ' For each recurring family compare the failed approach with a different strategy on the original and neighboring cases.'
    );
  if (a.role === 'implementation')
    return [
      riskPlan,
      a.protocol === 'plan'
        ? 'Reviewable output is a plan. Use concrete document sections and static arguments. files may be empty.'
        : '',
      'Supply implementation.risks. For each prior risk send only {id,evidence} with current evidence. The daemon restores the original scenario and expected outcome by ID. For new risks supply {id,scenario,expected,evidence}. Use short IDs.',
      a.findings.some((f) => f.severity !== 'minor')
        ? 'For every blocker/major resolution add proof {before,neighbor,check}: original failing observation, nearest inverse or transition with actual outcome, exact passed command or receiptId from this report. Name the passing case and outcome in tests. For static-only evidence replace check with staticReason explaining why and tracing the path. Verify after the last edit.'
        : '',
    ].join(' ');
  return [
    a.diff
      ? 'Inspect git diff --stat between diff.base and diff.head, then targeted hunks. If unavailable inspect affected files directly. Verify every old case, changed dependencies, uncovered risks and regressions. Cite prior evidence only for demonstrably unaffected paths.'
      : 'Audit the full requested scope. Derive missing risks independently of the implementation.',
    riskPlan,
    'Return review.coverage [{id,evidence}] for every implementation.risks ID with observed outcome or concrete trace. For aggregated units verify each nested case and summarize the evidence per unit. Report gaps and defects. Verify closure of each original scenario separately. Keep scenario, expected and relatedTo verbatim for retained or reopened IDs. A different counterexample needs a fresh ID, relatedTo for a prior family, missed/regression and reason even if the cause is shared. This overrides grouping by cause.',
  ].join(' ');
}

/** Only the reviewer prompt uses local indexes. Stored proofs keep their exact references. */
export function reviewerEvidence(report: ImplementationReport) {
  return {
    ...report,
    resolutions: report.resolutions.map((row) => {
      if (!row.proof?.check) return row;
      const { check, ...details } = row.proof;
      const index = report.checks.findIndex((c) => (c.receiptId ?? c.command) === check);
      return index < 0 ? row : { ...row, proof: { ...details, checkRef: 'checks[' + index + ']' } };
    }),
  };
}
