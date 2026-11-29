import type { AgentsService, ProvidersService } from '../../feature/agents/services/index.ts';
import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { ImprovementAvailability } from '../../feature/swarm-config/types/index.ts';
import { findExecutable } from '../../platform/process/index.ts';

interface Dependencies {
  config: ConfigService;
  agents: AgentsService;
  providers: ProvidersService;
  now: () => number;
}

/** Cache discovery, not consent: a missing, expired or changed catalog always fails closed. */
export function createImprovementAvailability({ config, agents, providers, now }: Dependencies) {
  const cache = new Map<string, { until: number; fingerprint: string; available: boolean }>();
  const key = (repository: string, selection: Parameters<ImprovementAvailability>[0]) =>
    JSON.stringify([repository, selection]);
  const fingerprint = (repository: string) => {
    const loaded = config.load(repository);
    return JSON.stringify({ runtimes: loaded.runtimes, providers: loaded.providers });
  };
  const cached =
    (repository: string): ImprovementAvailability =>
    (selection) => {
      try {
        const entry = cache.get(key(repository, selection));
        return (
          entry !== undefined &&
          entry.until > now() &&
          entry.fingerprint === fingerprint(repository) &&
          entry.available
        );
      } catch {
        return false;
      }
    };
  const read = async (repository: string): Promise<ImprovementAvailability> => {
    const policy = config.resolveImprovementPolicy(repository);
    if (policy.agent === null || policy.model === null) return cached(repository);
    if (policy.unavailableReason?.code !== 'model_unavailable') return cached(repository);
    const selection = { agent: policy.agent, provider: policy.provider, model: policy.model };
    try {
      const loaded = config.load(repository);
      const digest = fingerprint(repository);
      const old = cache.get(key(repository, selection));
      if (old && old.until > now() && old.fingerprint === digest) return cached(repository);
      let available = false;
      if (selection.provider !== null) {
        const provider = loaded.providers.find((item) => item.slug === selection.provider);
        if (provider) {
          const state = providers.stateOf(loaded, provider);
          const catalogs = await providers.models(repository, loaded, provider);
          available =
            state.enabled &&
            state.access.some(
              (route) =>
                route.available &&
                route.runtime === selection.agent &&
                catalogs.some(
                  (catalog) =>
                    catalog.index === route.index &&
                    catalog.error === null &&
                    catalog.models.some((model) => model.id === selection.model),
                ),
            );
        }
      } else if (
        agents.isEnabled(selection.agent, loaded.runtimes) &&
        findExecutable(
          agents.commandFor(selection.agent, loaded.runtimes),
          loaded.runtimes[selection.agent].env.PATH ?? agents.environment.PATH,
        ) !== null
      ) {
        const catalogs = await agents.models(repository, loaded.runtimes);
        const catalog = catalogs[selection.agent];
        available =
          catalog.error === null && catalog.models.some((model) => model.id === selection.model);
      }
      cache.set(key(repository, selection), {
        until: now() + 60_000,
        fingerprint: digest,
        available,
      });
    } catch {
      cache.delete(key(repository, selection));
    }
    return cached(repository);
  };
  return { read, cached };
}
