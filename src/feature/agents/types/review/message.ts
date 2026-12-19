import { auditInstructions, designInstructions } from './audit.ts';
import { caseInstructions, reviewerEvidence, reproductionPlan } from './cases.ts';
import type { ReviewAssignment } from './protocol.ts';
import type { StepInput } from '../step-input.ts';

/** Instructions accompany the data so even an installed custom specialist can use the protocol. */
export function reviewMessage(
  review: ReviewAssignment,
  continuation?: StepInput['continuation'],
  envelope = false,
): string {
  if (review.audit?.stage === 'design') return designInstructions;
  const common = [
    '## Managed review cycle',
    `Role: ${review.role}; reviewer step: ${review.reviewerStep}.`,
    'Stay within the original task and accepted decisions. Leave manual checks to the person. Report only when your role is complete; unfinished implementation is work to continue in this attempt, not a rejected report.',
  ];
  common.push(
    'Keep summary a short outcome without defect details. If feedback is required, use a short pointer to the structured report, not a duplicate findings list.',
  );
  if (review.revision)
    common.push(
      `Full attempt reports and earlier context remain available through \`swarm_run_show\` with run ${review.revision.run}, group ${review.revision.group}. Read them when needed; do not reconstruct missing finding IDs or content from memory.`,
    );
  if (continuation && review.role === 'implementation')
    common.push(
      'Address every blocking ID and the underlying invariant across affected paths, in sequential slices with acceptance criteria. Supply the full implementation report with files, resolutions and checks; run all required checks after the final edit before handoff.',
    );
  if (continuation && review.role === 'review')
    common.push(
      'Supply the full open findings list with stable IDs and confirm verified closures in resolved with evidence; implementation resolutions alone do not close IDs. Classify new findings as missed or regression with a reason; reopened IDs are regressions. Only blocker/major defects reject, not minor suggestions. Check repairs and possible regressions; give a concrete reason for a broader repeat audit or full gate.',
    );
  if (!continuation && review.role === 'review')
    common.push(
      'Supply review: {findings, resolved}. Return the full open list with stable IDs; never silently drop a previous ID. Each finding needs id, severity (blocker/major/minor), file, scenario, expected, evidence, origin (initial/missed/regression), reason. Each verified closure needs id and evidence.',
      'After the first review, classify new findings as missed or regression and explain why. Reopened IDs are regressions. Only blocker/major defects reject; minor suggestions do not block. Verify the repairs and regressions caused by the new changes. Implementation resolutions are claims, not closures: confirm each closure in resolved with evidence. A broader repeat audit or repeat of the full gate needs a concrete reason; use the supplied check evidence after the final edit and inspect relevant files. Investigate possible regressions; do not restrict review to the old findings.',
    );
  if (review.role === 'implementation' && (continuation || review.findings.length > 0))
    common.push(
      'Continue from the existing worktree and saved progress. Start with the latest question or open findings and the affected paths. Reuse prior investigation. Reopen broader context only for missing facts, changed assumptions or regression risk. Check current code before relying on notes.',
    );
  if (!continuation && review.role === 'implementation')
    common.push(
      'Supply implementation: {files, resolutions: [{id, change, tests}], checks: [{command, result: passed|failed, evidence}]}. Address every blocking ID. Fix the underlying invariant across affected paths, not just the reported example; use table-driven cases for neighboring values, types, missing keys and explicit edits.',
      'Work through remaining sequential slices with acceptance criteria. Run all required checks after the final edit before handoff in one permitted series. Leave daemon-owned checks to delivery. Diagnose failures from saved output and retest affected scenarios after a fix. Never cite an old gate for new code. Report a concrete external blocker through needs_human if independent work cannot continue.',
    );
  if (!continuation && review.role === 'recovery')
    common.push(
      'The implementation/review loop has stalled. Do not repeat the old continue instruction. Identify the root cause and change the approach. Supply strategy: {summary, slices: [{title, acceptance}]}; preserve all original requirements, decompose into sequential testable slices, and specify the invariant and regression checks for each. Do not create new queue jobs or change settings.',
    );
  if (review.protocol) common.push(caseInstructions(review));
  appendFamilyInstructions(review, common);
  if (review.audit) common.push(auditInstructions(review));
  // The canonical assignment remains intact for validation; projection is role-specific.
  const { implementation, strategy, ...assignment } = review;
  if (envelope && review.role === 'implementation' && implementation?.risks?.length)
    common.push(
      'Prior risk IDs requiring current evidence: ' +
        JSON.stringify(implementation.risks.map((r) => r.id)),
    );
  const handoff = {
    ...assignment,
    ...(review.protocol && review.role !== 'review'
      ? implementation?.risks
        ? {
            priorRisks: implementation.risks.map(({ id, scenario, expected }) => ({
              id,
              scenario,
              expected,
            })),
          }
        : {}
      : (review.role !== 'implementation' || !continuation) && implementation
        ? { implementation: review.protocol ? reviewerEvidence(implementation) : implementation }
        : {}),
    ...(!continuation || continuation.strategyChanged ? (strategy ? { strategy } : {}) : {}),
  };
  if (continuation)
    common.push(
      `Exact continuation of generation ${continuation.generation}, after attempt ${continuation.afterSeq}.`,
    );
  if (!envelope)
    common.push(
      `Current handoff data:\n${JSON.stringify(handoff, null, review.protocol ? undefined : 2)}`,
    );
  return common.join('\n\n');
}

function appendFamilyInstructions(review: ReviewAssignment, common: string[]) {
  if (review.role === 'implementation' && review.findings.length) {
    common.push(reproductionPlan);
    if (review.familyMatrix)
      common.push(
        'For every addressed ID including minor supply resolution.proof with before, neighbor and check (exact passed command or receiptId from implementation.checks). For plans or genuinely non-executable cases use staticReason instead, citing why and the exact trace. Group by identical cause within this unit, otherwise by finding ID. Exactly ONE resolution per group must also carry proof.matrix, an object with keys original, control, variant, transition, recovery. Each value is {test,before,after}: distinct named test with inputs, actual baseline observation, actual final observation. Original must change. Rows inherit proof.check; override with row.check for another passed command or receiptId. Keep short. Never invent execution.',
      );
  }
  if (review.role === 'review') {
    const owners = review.implementation?.resolutions
      .filter((r) => r.proof?.matrix)
      .map((r) => r.id);
    if (owners?.length)
      common.push(
        'Supply review.familyChecks [{id,evidence}] exactly once per proof.matrix owner ' +
          owners.join(', ') +
          '. Independently verify baseline failure, original fix, controls, every sibling route, transition and retry. Look for an omitted route per cause. Cite actual assertions or explicit gaps. Keep separate closures for every resolved ID.',
      );
  }
}
