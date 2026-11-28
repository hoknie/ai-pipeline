import { useEffect, useMemo, useState } from 'react';

import type { Api } from '../../../shared/api/api.ts';
import type { GlobalQueueView, QueueView } from '../../../shared/api/types.ts';
import { isDeliveryMode } from '../../../shared/lib/pipeline/deliveryModes.ts';
import { lineOf } from '../global/asQueue.ts';

/**
 * The queues the form reads by project: those of the snapshot, or in the global mode the line of
 * every project in the global queue.
 */
export function useTargetQueues(
  queues: ReadonlyMap<string, QueueView>,
  globalQueue: GlobalQueueView | null,
  repositories: readonly string[],
): ReadonlyMap<string, QueueView> {
  return useMemo(
    () =>
      globalQueue === null
        ? queues
        : new Map(repositories.map((path) => [path, lineOf(globalQueue, path)])),
    [queues, globalQueue, repositories],
  );
}

/** Global queue lines have no project settings; read the selected project's merged settings. */
export function useGlobalDeliveryDefaults(
  api: Api,
  target: string,
  enabled: boolean,
): Pick<QueueView, 'autoDeliver' | 'deliveryMode'> | null {
  const [loaded, setLoaded] = useState<{
    target: string;
    values: Pick<QueueView, 'autoDeliver' | 'deliveryMode'>;
  } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setLoaded(null);
    api
      .config()
      .then((config) => {
        if (!active) return;
        const mode = config.settings.find((setting) => setting.path === 'delivery.mode')?.value;
        const auto = config.settings.find((setting) => setting.path === 'delivery.auto')?.value;
        setLoaded({
          target,
          values: {
            deliveryMode: typeof mode === 'string' && isDeliveryMode(mode) ? mode : null,
            autoDeliver: typeof auto === 'boolean' ? auto : null,
          },
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, target, enabled]);
  return enabled && loaded?.target === target ? loaded.values : null;
}

/** A repository without a queue in the snapshot: load it once. */
export function useTargetQueue(
  scoped: Api,
  queueKnown: boolean,
  onQueue: (queue: QueueView | GlobalQueueView) => void,
): void {
  useEffect(() => {
    if (queueKnown) return;
    let closed = false;
    scoped
      .queue()
      .then((view) => {
        if (!closed) onQueue(view);
      })
      .catch(() => undefined);
    return () => {
      closed = true;
    };
  }, [scoped, queueKnown, onQueue]);
}
