import type { ResolvedConfig } from '../../../swarm-config/types/index.ts';
import type { Attempt } from '../attempt.ts';
import { type Group, stepsOf } from '../group.ts';
import { type Run, specialistOfStep } from '../run.ts';
import { resolveUnitEscalation } from './resolve-escalation.ts';

export function isEscalationAttempt(run: Run, group: Group, attempt: Attempt) {
  return Boolean(
    (run.unitEscalation && attempt.input.review?.progressRecovery) ||
    group.singleUnit?.admissions.find((a) => a.attemptSeq === attempt.seq)?.escalation,
  );
}

/** Shared by physical issuance and the worker-facing capability checks. No fallback to step. */
export function attemptProfile(run: Run, group: Group, attempt: Attempt, live?: ResolvedConfig) {
  const profile = resolveAttemptProfile(run, group, attempt, live);
  return typeof profile === 'string' ? undefined : profile;
}

export function resolveAttemptProfile(
  run: Run,
  group: Group,
  attempt: Attempt,
  live?: ResolvedConfig,
) {
  if (isEscalationAttempt(run, group, attempt)) {
    const grant = group.singleUnit?.admissions.find(
      (a) => a.attemptSeq === attempt.seq,
    )?.escalation;
    if (!grant || run.unitEscalation?.stepId !== attempt.stepId)
      return 'Escalation admission does not match this step';
    const selected = resolveUnitEscalation(run, grant.candidateIndex, live, { exact: attempt });
    if ('reason' in selected) return selected.reason;
    if (selected.specialist.slug !== attempt.specialist)
      return 'Escalation specialist does not match the admission';
    const { choice } = selected;
    if (
      choice.runtime !== attempt.runtime ||
      choice.provider !== attempt.provider ||
      choice.model !== attempt.model ||
      choice.variant !== attempt.variant ||
      choice.reasoningEffort !== attempt.reasoningEffort ||
      (choice.chainIndex ?? null) !== (attempt.chainIndex ?? null)
    )
      return 'Escalation route differs from the admitted route';
    const decision = group.attempts.find((a) => a.seq === grant.sourceSeq)?.progressDecision;
    const issued = decision?.escalation?.authority;
    if (!issued || decision?.id !== grant.decisionId)
      return 'Escalation decision has no matching authority';
    const profile = selected.specialist;
    if (issued.permissions === 'read' || profile.permissions === 'read')
      return { ...profile, permissions: 'read' as const, allowCommands: [] };
    return {
      ...profile,
      permissions: 'edit' as const,
      allowCommands: profile.allowCommands.filter((cmd) => issued.allowCommands.includes(cmd)),
    };
  }
  const step = stepsOf(run, group)[attempt.stepIndex];
  return specialistOfStep(run, group, step ?? { specialist: attempt.specialist });
}
