import { matchesPattern } from '../../../../agents/types/index.ts';
import type { VerificationPolicyV1 } from '../../../../swarm-config/types/index.ts';
import { rejected } from '../../../../../platform/errors/index.ts';
import { finalUnitContext } from '../../unit-plan/final.ts';
import type { Attempt } from '../../attempt.ts';
import type { Group } from '../../group.ts';
import type { RunState } from '../../run.ts';
import { attemptProfile } from '../../unit/attempt-profile.ts';

export function authorizeCheck(
  state: RunState,
  group: Group,
  attempt: Attempt,
  checkId: string,
): VerificationPolicyV1['checks'][number] {
  const review = attempt.input.review;
  const check = review?.verification?.checks.find((one) => one.id === checkId);
  if (!check || !review?.revision)
    throw rejected('managed check requires an approved snapshot catalog ID');
  if (state.run.unitPlan?.stepId === attempt.stepId) {
    const plan = group.unitPlan;
    const unit = plan?.revision.units[plan.cursor];
    const allowed = finalUnitContext(state, group, attempt)
      ? plan?.revision.finalCheckIds
      : unit?.checkIds;
    if (!allowed?.includes(checkId))
      throw rejected('unitPlan check is outside the active unit scope');
  }
  if (check.scope === 'final' && !review.requiredChecks.includes(check.command))
    throw rejected('final check is not required by the frozen pipeline');
  const specialist = attemptProfile(state.run, group, attempt);
  // No shell grammar translation: arguments must have one unambiguous literal spelling.
  if (
    !check.argv.length ||
    check.argv.some((arg) => !/^[a-zA-Z0-9_./:@=,+-]+$/.test(arg)) ||
    check.command !== check.argv.join(' ')
  )
    throw rejected('managed check command has no supported literal argv permission contract');
  if (
    !specialist ||
    specialist.permissions === 'read' ||
    (specialist.permissions !== 'full' &&
      !specialist.allowCommands.some((pattern) => matchesPattern(check.command, pattern)))
  )
    throw rejected(
      'managed check is outside the effective specialist shell permissions/allow_commands',
    );
  return check;
}
