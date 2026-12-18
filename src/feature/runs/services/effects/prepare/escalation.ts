import { isDeepStrictEqual } from 'node:util';
import { resolveAttemptProfile, isEscalationAttempt } from '../../../types/unit/attempt-profile.ts';
import {
  describeFailReason,
  isRepairGroup,
  sameUnitScope,
  type Attempt,
  type Group,
  type RunState,
} from '../../../types/index.ts';
import type { EffectDependencies, Prepared } from '../context.ts';
import { runtimeProblem } from '../runtime-check.ts';

export async function prepareProfile(
  deps: EffectDependencies,
  state: RunState,
  group: Group,
  attempt: Attempt,
  fail: (reason: NonNullable<Attempt['reason']>) => Promise<void>,
) {
  const specialist = launchProfile(deps, state, group, attempt);
  if (typeof specialist === 'string') {
    await fail({ kind: 'spawn', message: specialist });
    return undefined;
  }
  if (!specialist && isRepairGroup(group))
    await fail({ kind: 'spawn', message: 'the observer has no profile' });
  return specialist;
}

/** No network lookup, no credentials and no fallback. Refuse changes during async preparation. */
export function launchProfile(
  deps: EffectDependencies,
  state: RunState,
  group: Group,
  attempt: Attempt,
) {
  const profile = resolveAttemptProfile(state.run, group, attempt);
  if (!isEscalationAttempt(state.run, group, attempt)) return profile;
  if (typeof profile === 'string') return profile;
  const marker = attempt.input.review?.progressRecovery;
  const decision = group.attempts.find((a) => a.seq === marker?.sourceSeq)?.progressDecision;
  const grant = decision?.id === marker?.decisionId ? decision?.escalation : undefined;
  const writer = group.attempts.find((a) => a.seq === grant?.scope.attemptSeq);
  const authority = grant?.authority;
  if (
    !profile ||
    !authority ||
    profile.permissions !== authority.permissions ||
    !isDeepStrictEqual(profile.allowCommands, authority.allowCommands)
  )
    return 'Unit escalation refused: issued command or permission grant has changed';
  if (
    !grant ||
    !writer ||
    !sameUnitScope(grant.scope, writer.input.singleUnit) ||
    writer.runtime !== attempt.runtime ||
    attempt.generation !== attempt.seq ||
    attempt.resumeSession ||
    attempt.input.continuationEnvelope?.provenance.mode !== 'full'
  )
    return 'Unit escalation refused: a fresh generation and full input on the source runtime are required';
  try {
    if (!deps.escalationProjectEnabled?.(state.run.repository))
      return 'Unit escalation refused: project disabled or unavailable';
    const live = deps.config.load(state.run.repository);
    const current = resolveAttemptProfile(state.run, group, attempt, live);
    if (typeof current === 'string') return current;
    if (!isDeepStrictEqual(profile, current))
      return 'Unit escalation refused: live project permissions differ from the grant';
    return profile;
  } catch {
    return 'Unit escalation refused: project configuration unavailable';
  }
}

export function escalationLaunchOptions(deps: EffectDependencies, prepared: Prepared) {
  const { state, group, attempt } = prepared;
  if (!isEscalationAttempt(state.run, group, attempt)) return {};
  const profile = launchProfile(deps, state, group, attempt);
  if (typeof profile === 'string') throw new Error(profile);
  const settings = deps.config.runtimeSettings(state.run.repository);
  if (typeof settings === 'string')
    throw new Error('Unit escalation refused: runtime configuration unavailable');
  const problem = runtimeProblem(deps, state.run.repository, attempt.runtime, settings);
  if (problem) throw new Error(describeFailReason(problem));
  if (
    !profile ||
    attempt.runtime === 'command' ||
    !isDeepStrictEqual(settings[attempt.runtime], prepared.runtimeSettings?.[attempt.runtime]) ||
    !isDeepStrictEqual(settings[attempt.runtime], state.run.config.runtimes[attempt.runtime]) ||
    settings[attempt.runtime].args.length
  )
    throw new Error(
      'Unit escalation refused: runtime configuration changed or supplies extra arguments',
    );
  if (!isDeepStrictEqual(profile, prepared.escalationProfile))
    throw new Error('Unit escalation refused: prepared profile changed');
  return {
    boundedUnit: true,
    claudeEditMode: 'allowlist',
    claudeMcp: 'isolated',
    claudeSettings: 'isolated',
    opencodeMcp: 'isolated',
    overrides: { claude: {}, opencode: {}, agy: {} },
  } as const;
}
