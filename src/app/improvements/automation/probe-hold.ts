import type { DaemonServices } from '../../../presentation/ipc/services.ts';
import { automaticProbeHold } from '../../../feature/queue/services/index.ts';
import { takesTags } from '../../../feature/queue/types/index.ts';

type Services = Pick<
  DaemonServices,
  | 'improvementsEnabled'
  | 'improvements'
  | 'config'
  | 'providers'
  | 'registry'
  | 'queue'
  | 'runs'
  | 'tags'
>;

/** Live admission shared by pair creation and queued issuance; broken/unknown policy holds closed. */
export function improvementProbeHold(
  services: Services,
  repository: string,
  experimentId?: string,
  provider?: string | null,
  runId?: string,
  issuing?: readonly string[],
): string | null {
  if (services.improvementsEnabled !== true) return 'Improvements are disabled';
  try {
    if (experimentId === undefined || services.improvements.probes === undefined)
      return 'the owner of the automatic probe is unavailable';
    const owner = services.improvements.probes.hold(experimentId);
    if (owner !== null) return owner;
    if (provider != null) {
      const config = services.config.load(repository);
      const selected = config.providers.find((entry) => entry.slug === provider);
      if (selected === undefined) return `the probe provider ${provider} is no longer configured`;
      const state = services.providers.stateOf(config, selected);
      if (!state.enabled || state.status !== 'available')
        return `the probe provider ${provider} is disabled or unavailable`;
    }
    return automaticProbeHold(services.queue, services.registry, repository, {
      lookup: (id) => services.runs.states.lookup(id),
      all: () => services.runs.states.all(),
      candidate: runId,
      issuing,
      matches: (path, item) =>
        item.run !== null ||
        takesTags(services.queue.store.globalQueue().filter, item.tags, services.tags.of(path)),
    });
  } catch (error) {
    return `the live automatic probe policy is unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}
