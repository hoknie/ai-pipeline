import type { ConfigService } from '../../../swarm-config/services/index.ts';
import { defaultQueue } from '../../../swarm-config/types/index.ts';
import type { QueueAdvancePort } from '../../ports/index.ts';
import type { ProbeQueue } from '../../types/index.ts';
import type { RunEngine } from '../engine.ts';

export function queueLimit(config: ConfigService) {
  const queue = config.queueSettings();
  const settings = typeof queue === 'string' ? defaultQueue() : queue;
  return {
    kind: settings.scope === 'global' ? ('machine' as const) : ('repository' as const),
    max: settings.max,
    pools: settings.pools,
    defaultPool: settings.defaultPool,
  };
}

export function probeQueueOf(engine: RunEngine, queue: QueueAdvancePort): ProbeQueue {
  return {
    serial: (work) => engine.serial(work),
    get stopping() {
      return engine.stopping;
    },
    automaticProbeHold: (repository, experimentId, provider, runId, issuing) =>
      queue.automaticProbeHold === undefined
        ? 'automatic probe policy is unavailable'
        : queue.automaticProbeHold(repository, experimentId, provider, runId, issuing),
  };
}
