/** Creation template only; the planner supplies the executable plan revision. */
export interface ManagedImplementationTemplate {
  v: 1;
  mode: 'units';
  targetChecks: string[];
  criteria: string[];
  limits: ManagedImplementationLimits;
  escalation?: { candidates: string[]; maxPerUnit: number; maxPerStep: number };
}

export const MANAGED_LIMITS = [
  'attemptTimeoutMs',
  'minAttemptMs',
  'maxContinuations',
  'unitWallMs',
  'unitTokens',
  'stepWallMs',
  'stepAgentMs',
  'stepTokens',
] as const;

export type ManagedImplementationLimits = Record<(typeof MANAGED_LIMITS)[number], number>;

export function managedReviewOf(steps: readonly Step[], stepId: string) {
  return steps.find(
    (candidate) =>
      candidate.id !== stepId && candidate.onReject?.goto === stepId && candidate.onReject.review,
  );
}

export function templateProblem(
  config: ResolvedConfig,
  pipeline: Pipeline,
  step: Step,
  template: ManagedImplementationTemplate,
): { field: string; message: string } | null {
  const fail = (field: string, message: string) => ({ field, message });
  const review = managedReviewOf(pipeline.steps, step.id)?.onReject?.review;
  if (!review?.verification)
    return fail('', 'requires a managed reviewer with a verification catalog');
  if (
    !review.requiredChecks.includes('npm run check') ||
    review.requiredChecks.some(
      (command) =>
        review.verification!.checks.filter(
          (check) => check.scope === 'final' && check.command === command,
        ).length !== 1,
    )
  )
    return fail('', 'requires an unambiguous final catalog including npm run check');
  if (
    template.targetChecks.some(
      (id) => !review.verification!.checks.some((c) => c.id === id && c.scope === 'target'),
    )
  )
    return fail('targetChecks', 'select only target checks from the managed reviewer catalog');
  if (
    !pipeline.steps
      .slice(0, pipeline.steps.indexOf(step))
      .some((candidate) => findSpecialist(config, candidate.specialist)?.permissions === 'read')
  )
    return fail('', 'requires a preceding read-only planner');
  return null;
}

export function managedRuntimeProblem(
  config: ResolvedConfig,
  step: Step,
  provider: string | null,
  unavailable?: ReadonlySet<string>,
): string | null {
  const specialist = stepSpecialist(config, step);
  if (!specialist) return 'the implementation specialist is unavailable';
  const supported = (runtime: keyof ResolvedConfig['runtimes']) =>
    (runtime === 'claude' || runtime === 'opencode') && config.runtimes[runtime]?.enabled !== false;
  if (!specialist.runtimeChain) {
    if (!supported(specialist.runtime))
      return 'the implementation runtime does not support managed units';
    return unavailable?.has(specialist.runtime)
      ? `the implementation runtime ${specialist.runtime} is unavailable in current launch settings`
      : null;
  }
  const chain = config.chains.find(
    (candidate) => candidate.slug === specialist.runtimeChain && candidate.enabled,
  );
  const routes =
    chain?.runtimes.filter(
      (route) => route.enabled && (!provider || route.provider === provider),
    ) ?? [];
  if (routes.length === 0)
    return provider
      ? `the implementation chain has no route for provider ${provider}`
      : 'the implementation chain has no enabled route';
  if (routes.some((route) => !supported(route.runtime)))
    return 'an eligible implementation chain route does not support managed units';
  return routes.some((route) => unavailable?.has(route.runtime))
    ? 'an eligible implementation chain route is unavailable in current launch settings'
    : null;
}
import type { Pipeline, Step } from '../pipeline.ts';
import type { ResolvedConfig } from '../settings.ts';
import { findSpecialist } from '../lookups.ts';
import { stepSpecialist } from '../variants/apply.ts';
