import type { ReviewAssignment } from './protocol.ts';

export const designInstructions =
  'Independent risk matrix BEFORE implementation. This is a read-only design pass. Use the task and planner criteria, challenge omissions independently. Do not edit, review a solution, run a gate or delegate. Return done with review {findings:[],resolved:[],matrix:[{id,invariant,normal,negative,transition,recovery}]}. Give 1–8 critical invariants, each with four distinct concrete observable cases, including failure and recovery at the consumer. Use short strings. For plans use decision scenarios.';

export function auditInstructions(a: ReviewAssignment) {
  if (!a.audit) return '';
  if (a.audit.stage === 'design') return designInstructions;
  if (a.role === 'recovery')
    return 'For each audit.recurring cause supply strategy.changes [{cause,failed,replacement,test}]. Explain why the previous method failed, change it and specify a new discriminating regression check.';
  if (a.role === 'implementation')
    return 'Implement the independent audit.matrix across relevant units. Group fixes by cause. Reproduce failures on the prior version and verify fixes and controls on the current version. Keep every finding ID. Use deterministic targeted tests.';
  return [
    a.audit.stage === 'delta'
      ? 'Incremental review. Follow changed code to producers and consumers, replay prior failures and controls; reuse evidenced unchanged results. Expand on risk.'
      : 'First review. Audit the entire requested contract independently.',
    'Verify audit.matrix independently of coder claims. Supply review.boundaries [{id,evidence}] for every invariant covering normal, negative, transition and recovery. Trace real producers through consumers, including combinations that mocks hide.',
    'Every blocker/major needs cause (stable short root cause ID; reuse audit.causes even across recovery and different scenarios), justification {requirement,impact,baseline,control}, reachable scenario and evidence with reproduction or concrete static path. Compare prior and current versions; if unavailable explain and prove statically. relatedTo links scenarios, not necessarily causes. Do not reject speculative preferences. Never waive a demonstrated serious defect.',
    'Before done independently verify the whole original contract and critical adjacent paths including unchanged obligations; return review.finalCheck {evidence} on approval. Omit finalCheck on rejection. Keep required QA and delivery gates.',
  ].join(' ');
}
