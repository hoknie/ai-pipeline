import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sameUnitScope, singleUnitScope } from '../../../types/unit/scope.ts';
import type { EffectDependencies, Prepared } from '../context.ts';
import { withProxy } from '../runtime-check.ts';

type ConversationAttempt = Pick<Prepared, 'state' | 'group' | 'attempt'>;
type ProvenanceAttempt = ConversationAttempt &
  Pick<Prepared, 'runtime' | 'specialist' | 'runtimeSettings' | 'environment'>;

/** The opt-in does not change conversations of other steps or service-group observers. */
export function implementationConversation({
  state,
  group,
  attempt,
}: ConversationAttempt): boolean {
  return (
    !!state.run.implementationContinuation &&
    state.groups.includes(group) &&
    (state.run.singleUnit?.stepId ?? state.run.unitPlan?.stepId) === attempt.stepId
  );
}

function assignment(prepared: ConversationAttempt) {
  const { state, group, attempt } = prepared;
  const unit = state.run.unitPlan ? group.singleUnit : state.run.singleUnit;
  const scope = singleUnitScope(state, group, attempt);
  if (
    !unit ||
    !scope ||
    scope.generation !== attempt.generation ||
    !sameUnitScope(scope, attempt.input.singleUnit) ||
    !(['stepId', 'unitId', 'planRevision', 'unitRevision', 'inputRev'] as const).every(
      (field) => scope[field] === unit[field],
    )
  )
    throw new Error('Implementation conversation has no exact accepted unit scope');
  return {
    runId: scope.runId,
    groupId: scope.groupId,
    stepId: scope.stepId,
    unitId: scope.unitId,
    planRevision: scope.planRevision,
    unitRevision: scope.unitRevision,
    inputRev: scope.inputRev,
  };
}

/** Database round-trips and environment insertion order must not change otherwise identical proof. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

/** Private keyed fingerprints never publish settings, environment values or guessable secret hashes. */
function fingerprint(deps: EffectDependencies, prepared: ProvenanceAttempt, key: Buffer): string {
  const { state, attempt, specialist } = prepared;
  const settings =
    prepared.runtimeSettings ??
    (state.run.origin === 'experiment'
      ? state.run.config.runtimes
      : deps.config.runtimeSettings(state.run.repository));
  if (typeof settings === 'string') throw new Error('Runtime settings are unavailable');
  const selected = settings[attempt.runtime as keyof typeof settings];
  return createHmac('sha256', key)
    .update(
      canonical({
        assignment: assignment(prepared),
        generation: attempt.generation,
        runtime: attempt.runtime,
        adapter: prepared.runtime.name,
        model: attempt.model,
        provider: attempt.provider,
        variant: attempt.variant,
        reasoningEffort: attempt.reasoningEffort,
        specialist,
        settings: selected,
        executable: prepared.runtime.executable,
        environment: {
          ...(prepared.environment ?? withProxy(deps.environment, deps.network?.proxy() ?? null)),
          ...selected?.env,
        },
        claude: state.run.config.claude,
        opencode: state.run.config.opencode,
        agy: state.run.config.agy,
      }),
    )
    .digest('hex');
}

/** Written before the first spawn, never replaced to make an incompatible resume pass. */
export function saveProvenance(
  deps: EffectDependencies,
  prepared: ProvenanceAttempt,
  folder: string,
): void {
  if (!implementationConversation(prepared) || prepared.attempt.resumeSession) return;
  mkdirSync(folder, { recursive: true });
  const key = randomBytes(32);
  const proof = fingerprint(deps, prepared, key);
  try {
    writeFileSync(join(folder, '.aip-provenance-key'), key, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
      !preservedProvenance(deps, prepared, folder)
    )
      throw error;
    return;
  }
  writeFileSync(join(folder, '.aip-provenance'), proof, { mode: 0o600, flag: 'wx' });
}

export function preservedProvenance(
  deps: EffectDependencies,
  prepared: ProvenanceAttempt,
  folder: string,
): boolean {
  try {
    const key = readFileSync(join(folder, '.aip-provenance-key'));
    if (key.length !== 32) return false;
    const stored = readFileSync(join(folder, '.aip-provenance'));
    const current = Buffer.from(fingerprint(deps, prepared, key));
    return stored.length === current.length && timingSafeEqual(stored, current);
  } catch {
    return false;
  }
}
