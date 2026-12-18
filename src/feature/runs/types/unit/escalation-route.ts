import {
  firstCliAccess,
  modelIdProblem,
  type ResolvedConfig,
  type RuntimeChain,
  type Specialist,
} from '../../../swarm-config/types/index.ts';
import type { Attempt } from '../attempt.ts';
import { formatSelected, type SelectedRuntime } from '../chains/chain-select.ts';
import { selectAttemptRuntime } from '../limits.ts';

export interface EscalationSelection {
  attempts?: Attempt[];
  stepIndex?: number;
  seed?: number;
  sourceRuntime?: string;
  exact?: SelectedRuntime;
  holds?: Map<string, number>;
}

type RouteResult = { choice: SelectedRuntime } | { reason: string };

export function sameRoute(a: SelectedRuntime, b: SelectedRuntime) {
  return (
    a.runtime === b.runtime &&
    a.provider === b.provider &&
    a.model === b.model &&
    a.variant === b.variant &&
    a.reasoningEffort === b.reasoningEffort &&
    (a.chainIndex ?? null) === (b.chainIndex ?? null)
  );
}

function ambiguousClaudeAccess(config: Pick<ResolvedConfig, 'providers'>) {
  // Bounded Claude uses the runtime's ambient login, not the provider label or
  // model. Command/argv differences do not identify an account. Even disabling
  // a provider does not log the CLI out of its account; an explicitly disabled
  // access, unlike the provider flag, is no longer a configured CLI route.
  return (
    config.providers.filter((provider) =>
      provider.access.some(
        (access) =>
          access.kind === 'cli' &&
          access.runtime === 'claude' &&
          access.enabled &&
          !access.endpoint,
      ),
    ).length > 1
  );
}

/** Bind to configured access, including disabled owners so they cannot be bypassed. */
function authorized(
  route: SelectedRuntime,
  config: Pick<ResolvedConfig, 'providers' | 'runtimes'>,
  pin: string | null,
): RouteResult {
  if (route.runtime !== 'opencode' && route.runtime !== 'claude')
    return { reason: 'Unit escalation runtime cannot enforce bounded permissions' };
  const settings = config.runtimes[route.runtime];
  if (!settings || settings.enabled === false)
    return { reason: `Unit escalation runtime disabled: ${route.runtime}` };
  if (settings.args.length)
    return { reason: 'Unit escalation does not support extra runtime arguments' };
  const model = route.model;
  if (!model || modelIdProblem(route.runtime, model))
    return { reason: 'Unit escalation requires a valid explicit model' };
  const owners = config.providers.filter((p) =>
    // Claude does not encode the provider in --model. The chain is the only
    // source of a named binding, including after model_role resolution.
    route.runtime === 'claude'
      ? p.slug === route.provider
      : model.startsWith(`${p.slug}/`) ||
        p.access.some(
          (a) =>
            a.kind === 'cli' &&
            a.runtime === route.runtime &&
            a.modelPrefix &&
            model.startsWith(`${a.modelPrefix}/`),
        ),
  );
  const owner = owners[0];
  if (pin && owner?.slug !== pin) return noRoute(pin);
  if (owners.length > 1) return { reason: 'Unit escalation model has ambiguous provider access' };
  if (route.provider && owner?.slug !== route.provider)
    return { reason: 'Unit escalation model does not match its configured provider' };
  if (route.runtime === 'claude' && ambiguousClaudeAccess(config))
    return {
      reason:
        'Unit escalation has ambiguous Claude provider access: the CLI cannot distinguish the configured accounts',
    };
  if (!owner) return { choice: route };
  // Named chain items can be concrete model_role resolutions. Use exactly the
  // same preference as the role resolver, not any other matching CLI access.
  if (!owner.enabled) return { reason: `Unit escalation provider disabled: ${owner.slug}` };
  const access = firstCliAccess(owner, route.runtime);
  if (!access) return { reason: 'Unit escalation has no enabled CLI access for its provider' };
  if (
    route.runtime === 'claude'
      ? access.modelPrefix !== undefined
      : !model.startsWith(`${access.modelPrefix ?? owner.slug}/`)
  )
    return { reason: 'Unit escalation model does not match the selected CLI access' };
  if (access.command)
    return {
      reason: 'Unit escalation does not support command overrides on the selected CLI access',
    };
  if (access.endpoint)
    return {
      reason: 'Unit escalation does not support endpoint overrides on the selected CLI access',
    };
  if (access.args?.length)
    return {
      reason: 'Unit escalation does not support extra arguments on the selected CLI access',
    };
  return { choice: { ...route, provider: owner.slug } };
}

function noRoute(pin: string | null) {
  return {
    reason: pin
      ? `Unit escalation has no authorized route for provider ${pin}`
      : 'Unit escalation has no enabled route',
  };
}

/** Filter the existing executable role/chain matrix. Keep indices, modes and scheduler holds. */
export function escalationRoute(
  specialist: Specialist,
  frozen: RuntimeChain | undefined,
  availability: Pick<ResolvedConfig, 'providers' | 'runtimes'>,
  current: ResolvedConfig[],
  pin: string | null,
  selection: EscalationSelection,
): RouteResult {
  const choose = (chains: RuntimeChain[]) =>
    selectAttemptRuntime({
      specialist,
      chains,
      defaults: current[0]!.defaults,
      // Chain indices are local to the specialist's route. An earlier failure at
      // the same numeric index in the writer/reviewer's chain is not evidence
      // against this candidate. Keep the attempt boundaries for on_error.
      attempts: (selection.attempts ?? []).map((attempt) =>
        attempt.specialist === specialist.slug ? attempt : { ...attempt, chainIndex: null },
      ),
      stepIndex: selection.stepIndex ?? 0,
      round: 1,
      resume: false,
      seed: selection.seed,
      limitHolds: selection.holds ?? new Map(),
      provider: pin,
    });
  const allowed = (route: SelectedRuntime) =>
    authorizeRoute(route, availability, current, pin, selection);
  if (!specialist.runtimeChain) {
    const direct = choose([]);
    return direct ? allowed(direct) : noRoute(pin);
  }
  if (!frozen?.enabled) return { reason: 'Unit escalation runtime chain disabled or unavailable' };
  const chains = current.map((config) => config.chains.find((c) => c.slug === frozen.slug));
  if (chains.some((chain) => !chain?.enabled))
    return { reason: 'Unit escalation runtime chain disabled or unavailable' };
  let denial: { reason: string } | undefined;
  const runtimes = frozen.runtimes.map((item, index) => {
    const skip = { ...item, enabled: false };
    if ((pin && item.provider !== pin) || (selection.exact && selection.exact.chainIndex !== index))
      return skip;
    const itemUnavailable = { reason: 'Unit escalation chain item disabled or unavailable' };
    const route = item.enabled ? allowed(formatSelected({ item, index })) : itemUnavailable;
    if ('reason' in route) {
      denial ??= route;
      return skip;
    }
    if (!chains.every((chain) => hasConfiguredItem(chain!, item))) {
      denial ??= itemUnavailable;
      return skip;
    }
    return { ...item, provider: route.choice.provider, enabled: true };
  });
  // The ordinary selector deliberately falls back to defaults for an empty chain; P.8 must refuse.
  const choice = runtimes.some((r) => r.enabled) && choose([{ ...frozen, runtimes }]);
  return choice ? { choice } : (denial ?? noRoute(pin));
}

function hasConfiguredItem(chain: RuntimeChain, item: RuntimeChain['runtimes'][number]) {
  return chain.runtimes.some(
    (a) =>
      a.enabled &&
      a.runtime === item.runtime &&
      a.provider === item.provider &&
      a.model === item.model &&
      a.variant === item.variant &&
      a.reasoningEffort === item.reasoningEffort,
  );
}

function authorizeRoute(
  route: SelectedRuntime,
  availability: Pick<ResolvedConfig, 'providers' | 'runtimes'>,
  current: ResolvedConfig[],
  pin: string | null,
  selection: EscalationSelection,
): RouteResult {
  const bound = authorized(route, availability, pin);
  if ('reason' in bound) return bound;
  if (selection.sourceRuntime && bound.choice.runtime !== selection.sourceRuntime)
    return { reason: 'Unit escalation requires the source writer runtime' };
  if (selection.exact && !sameRoute(bound.choice, selection.exact))
    return { reason: 'Unit escalation route differs from the recorded assignment' };
  for (const config of current) {
    const live = authorized(route, config, pin);
    if ('reason' in live) return live;
    if (!sameRoute(live.choice, bound.choice))
      return { reason: 'Unit escalation provider binding changed since the snapshot' };
  }
  return bound;
}
