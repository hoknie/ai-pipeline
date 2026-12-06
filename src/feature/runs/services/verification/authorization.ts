import { matchesPattern } from '../../../agents/types/index.ts';
import type { VerificationPolicyV1 } from '../../../swarm-config/types/index.ts';
import { rejected } from '../../../../platform/errors/index.ts';
import {
  specialistOfStep,
  stepsOf,
  type Attempt,
  type Group,
  type RunState,
} from '../../types/index.ts';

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
  if (check.scope === 'final' && !review.requiredChecks.includes(check.command))
    throw rejected('final check is not required by the frozen pipeline');
  const step = stepsOf(state.run, group)[attempt.stepIndex];
  const specialist = specialistOfStep(state.run, group, step ?? { specialist: attempt.specialist });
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
